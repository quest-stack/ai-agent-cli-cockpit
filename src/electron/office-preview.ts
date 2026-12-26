import { execFile } from "node:child_process";
import { writeFile, copyFile, realpath, stat, unlink } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname, extname, join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { validExcelRange } from "../shared/preview";

const text=z.string().max(4096).refine(v=>!/\p{Cc}/u.test(v));
export const officeEdits=z.array(z.discriminatedUnion("kind",[
  z.object({kind:z.literal("excel"),sheet:z.string().min(1).max(31),cell:z.string().regex(/^[A-Z]{1,2}[1-9]\d{0,3}$/u).refine(validExcelRange),value:text.refine(v=>!/^\s*[=+@]/u.test(v) && (!/^\s*-/u.test(v)||/^-\d+(\.\d+)?$/u.test(v)))}).strict(),
  z.object({kind:z.literal("word"),index:z.number().int().min(0).max(500000),before:text.min(1),value:text}).strict(),
  z.object({kind:z.literal("slides"),slide:z.number().int().min(1).max(100),shape:z.number().int().positive(),before:text.min(1),value:text}).strict()
])).min(1).max(100);

const run = promisify(execFile);
let converting = false;
export class OfficePreviewError extends Error {
  constructor(readonly reason: "office-unavailable" | "office-busy" | "office-blocked" | "office-failed") { super(reason); }
}

// Fixed script only. Paths travel as environment values, never as PowerShell source.
const worker = String.raw`
$ErrorActionPreference = 'Stop'
$src = $env:COCKPIT_OFFICE_INPUT
$pdf = $env:COCKPIT_OFFICE_PDF
$ext = [IO.Path]::GetExtension($src)
$reading = $env:COCKPIT_OFFICE_VIEW -eq 'read'
$editing = $env:COCKPIT_OFFICE_VIEW -eq 'edit'
function Save-View($data) {
  $json = ConvertTo-Json -InputObject $data -Depth 6 -Compress
  if ($json.Length -gt 24000000) {throw 'size'}
  [IO.File]::WriteAllText($pdf,$json,[Text.UTF8Encoding]::new($false))
}
$app = $null
$doc = $null
$owned = $false
$code = 13
try {
  switch ($ext) {
    '.docx' { $name='Word'; $part='word/document.xml'; $proc='WINWORD' }
    '.xlsx' { $name='Excel'; $part='xl/workbook.xml'; $proc='EXCEL' }
    '.pptx' { $name='PowerPoint'; $part='ppt/presentation.xml'; $proc='POWERPNT' }
    default { throw 'type' }
  }
  $code = 11
  $type = [type]::GetTypeFromProgID("$name.Application")
  if (!$type) { throw 'unavailable' }
  $code = 13
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $zip = [IO.Compression.ZipFile]::OpenRead($src)
  try {
    if (!$zip.GetEntry($part) -or $zip.Entries.Count -gt 10000) { throw 'invalid' }
    $total = 0L
    foreach ($entry in $zip.Entries) {
      $total += $entry.Length
      if ($total -gt 268435456 -or $entry.FullName -match 'vbaProject|activeX/|embeddings/|macrosheets/|externalLinks/|connections\.xml|queryTables/') { throw 'active' }
      if ($entry.FullName -match '\.rels$|^\[Content_Types\]\.xml$') {
        if ($entry.Length -gt 4194304) { throw 'metadata' }
        $reader = [Xml.XmlReader]::Create($entry.Open(),[Xml.XmlReaderSettings]@{CloseInput=$true;DtdProcessing='Prohibit'})
        try {
          while ($reader.Read()) {
            if ($reader.NodeType -ne 'Element') { continue }
            if ($reader.GetAttribute('ContentType') -match 'macroEnabled|vbaProject|macrosheet') { throw 'macro' }
            if ($reader.GetAttribute('TargetMode') -eq 'External' -and $reader.GetAttribute('Type') -notmatch '/hyperlink$') { throw 'external' }
          }
        } finally { $reader.Dispose() }
      }
    }
  } finally { $zip.Dispose() }
  if ($editing) {
    $edits=ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($env:COCKPIT_OFFICE_EDITS))
    if ($name -eq 'Word') {
      $zip=[IO.Compression.ZipFile]::Open($src,[IO.Compression.ZipArchiveMode]::Update)
      try {
        if ($zip.GetEntry('word/settings.xml')) {
          $settings=$zip.GetEntry('word/settings.xml')
          if ($settings.Length -gt 4194304) {throw 'settings'}
          $r=[IO.StreamReader]::new($settings.Open())
          try { if ($r.ReadToEnd() -match 'documentProtection|trackRevisions|writeProtection') {throw 'protected'} } finally {$r.Dispose()}
        }
        $entry=$zip.GetEntry('word/document.xml')
        if ($entry.Length -gt 8388608) {throw 'size'}
        $xml=[Xml.XmlDocument]::new()
        $xml.PreserveWhitespace=$true
        $xml.XmlResolver=$null
        $r=[Xml.XmlReader]::Create($entry.Open(),[Xml.XmlReaderSettings]@{CloseInput=$true;DtdProcessing='Prohibit'})
        try {$xml.Load($r)} finally {$r.Dispose()}
        $nodes=$xml.SelectNodes("//*[local-name()='body']//*[local-name()='t']")
        foreach ($edit in $edits) {
          $node=$nodes.Item([int]$edit.index)
          if (!$node -or $node.LocalName -ne 't' -or $node.ParentNode.LocalName -ne 'r' -or $node.InnerText -cne $edit.before) {throw 'stale'}
          $node.InnerText=[string]$edit.value
          [void]$node.SetAttribute('xml:space','preserve')
        }
        $stream=$entry.Open()
        try { $stream.SetLength(0);$xml.Save($stream) } finally { $stream.Dispose() }
      } finally {$zip.Dispose()}
      $check=[IO.Compression.ZipFile]::OpenRead($src)
      try {
        $r=[Xml.XmlReader]::Create($check.GetEntry('word/document.xml').Open(),[Xml.XmlReaderSettings]@{CloseInput=$true;DtdProcessing='Prohibit'})
        try {while ($r.Read()) {}} finally {$r.Dispose()}
      } finally {$check.Dispose()}
      $code=0
      return
    }
  }
  $code = 12
  # PowerPoint may share an application instance with the desktop user.
  if ($name -eq 'PowerPoint') {
    for ($i=0;$i -lt 60;$i++) {
      $running=Get-Process -Name $proc -ErrorAction SilentlyContinue
      if (!$running) { break }
      if (@($running).Count -gt 1 -or $running.MainWindowHandle -ne [IntPtr]::Zero) { throw 'busy' }
      Start-Sleep -Milliseconds 250
    }
  }
  if ($name -eq 'PowerPoint' -and (Get-Process -Name $proc -ErrorAction SilentlyContinue)) { throw 'busy' }
  $code = 14
  $app = [Activator]::CreateInstance($type)
  $items = switch ($name) {
    'Word' { $app.Documents.Count }
    'Excel' { $app.Workbooks.Count }
    'PowerPoint' { $app.Presentations.Count }
  }
  if ($items -ne 0 -or $app.Visible) { $code=12; throw 'busy' }
  $owned=$true
  $security=$app.AutomationSecurity
  $app.AutomationSecurity=3
  switch ($name) {
    'Word' {
      $app.DisplayAlerts=0
      $doc=$app.Documents.Open($src,$false,$true,$false)
      if ($reading) {
        $package=[IO.Compression.ZipFile]::OpenRead($src)
        try {
          $entry=$package.GetEntry('word/document.xml')
          if ($entry.Length -gt 8388608) {throw 'size'}
          $reader=[IO.StreamReader]::new($entry.Open())
          try { $xml=$reader.ReadToEnd() } finally { $reader.Dispose() }
          Save-View @{kind='word';xml=$xml}
        } finally { $package.Dispose() }
      } else { $doc.ExportAsFixedFormat($pdf,17) }
    }
    'Excel' {
      $app.DisplayAlerts=$false
      $app.EnableEvents=$false
      $doc=$app.Workbooks.Open($src,0,(!$editing))
      if ($editing) {
        if ($doc.ReadOnly -or $doc.ProtectStructure) {throw 'protected'}
        foreach ($edit in $edits) {
          $ws=$doc.Worksheets.Item([string]$edit.sheet)
          if ($ws.Visible -ne -1 -or $ws.ProtectContents) {throw 'sheet'}
          $cell=$ws.Range([string]$edit.cell)
          if ($cell.HasFormula -or $cell.HasArray -or $cell.CountLarge -ne 1 -or $cell.Row -gt 2000 -or $cell.Column -gt 100) {throw 'formula'}
          $v=[string]$edit.value
          if (!$v.Length) { [void]$cell.ClearContents() }
          elseif ($cell.NumberFormat -ne '@' -and $v -match '^-?(0|[1-9]\d*)(\.\d+)?$' -and ($v -replace '[^0-9]','').Length -le 15) {
            $cell.Value2=[double]::Parse($v,[Globalization.CultureInfo]::InvariantCulture)
          } else { $cell.Value2="'"+$v }
          if ($cell.HasFormula) {throw 'formula'}
        }
        $app.CalculateFull()
        $doc.Save()
        $code=0
        return
      }
      $names = @()
      $selected = $null
      foreach ($ws in $doc.Worksheets) {
        if ($ws.Visible -ne -1) { continue }
        $names += [string]$ws.Name
        if ($ws.Name -ceq $env:COCKPIT_OFFICE_SHEET) { $selected = $ws }
        if ($names.Count -ge 128) { break }
      }
      $formulas = @()
      if ($reading) {
        $pages=[Collections.Generic.List[object]]::new()
        $budget=0
        foreach ($ws in $doc.Worksheets) {
          if ($ws.Visible -ne -1) {continue}
          if ($pages.Count -ge 32) {break}
          $used=$ws.UsedRange
          $lastRow=$used.Row+$used.Rows.Count-1
          $lastCol=$used.Column+$used.Columns.Count-1
          $cols=[Math]::Min([int]$lastCol,100)
          $rows=[Math]::Min([int]$lastRow,[int][Math]::Min(2000,[Math]::Floor(30000/$cols)))
          $area=$ws.Range($ws.Cells.Item(1,1),$ws.Cells.Item($rows,$cols))
          $xml=[string]$area.Value(11)
          $budget+=$xml.Length
          if ($budget -gt 12000000) {break}
          $form=$area.Formula
          $fx=@{}
          if ($form -is [array]) {
            for ($i=1;$i -le $rows;$i++) {
              for ($j=1;$j -le $cols;$j++) {
                $v=$form[$i,$j]
                if ($v -is [string] -and $v.StartsWith('=')) { $fx["$i,$j"]=$v }
              }
            }
          } elseif ([string]$form -like '=*') { $fx['1,1']=[string]$form }
          $pages.Add(@{name=[string]$ws.Name;first=[int]$used.Row;xml=$xml;fx=$fx;rows=$rows;cols=$cols;partial=($rows -lt $lastRow -or $cols -lt $lastCol)})
        }
        if (!$pages.Count) {throw 'empty'}
        Save-View @{kind='excel';pages=$pages;partial=($doc.Worksheets.Count -gt $pages.Count -and $pages.Count -lt $names.Count)}
      } elseif ($env:COCKPIT_OFFICE_SHEET) {
        if (!$selected) { throw 'sheet' }
        if ($env:COCKPIT_OFFICE_RANGE) {
          $area=$selected.Range($env:COCKPIT_OFFICE_RANGE)
          if ($area.CountLarge -gt 100) { throw 'range' }
          foreach ($cell in $area.Cells) {
            if ($cell.HasFormula) {
              $formula=[string]$cell.Formula
              if ($formula.Length -gt 240) { $formula=$formula.Substring(0,240)+'...' }
              $formulas+=$cell.Address($false,$false)+' '+$formula
            }
          }
          $area.ExportAsFixedFormat(0,$pdf,0,$false,$true)
        } else { $selected.ExportAsFixedFormat(0,$pdf) }
      } else { $doc.ExportAsFixedFormat(0,$pdf) }
      $json=ConvertTo-Json -Compress -InputObject @{sheets=$names;formulas=$formulas}
      [Console]::WriteLine([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($json)))
    }
    'PowerPoint' {
      $doc=$app.Presentations.Open($src,$(if ($editing) {0} else {-1}),0,0)
      if ($editing) {
        if ($doc.ReadOnly -eq -1) {throw 'protected'}
        foreach ($edit in $edits) {
          $shape=$doc.Slides.Item([int]$edit.slide).Shapes.Item([int]$edit.shape)
          if ($shape.HasTextFrame -ne -1 -or $shape.TextFrame.TextRange.Text -cne $edit.before) {throw 'stale'}
          $shape.TextFrame.TextRange.Text=[string]$edit.value
        }
        $doc.Save()
        $code=0
        return
      }
      if ($reading) {
        $pages=[Collections.Generic.List[object]]::new()
        $budget=0
        $tmp=[IO.Path]::ChangeExtension($pdf,'png')
        try {
          foreach ($slide in $doc.Slides) {
            if ($pages.Count -ge 100) {break}
            $slide.Export($tmp,'PNG',1500,[int](1500*$doc.PageSetup.SlideHeight/$doc.PageSetup.SlideWidth))
            $bytes=[IO.File]::ReadAllBytes($tmp)
            $budget+=$bytes.Length
            if ($budget -gt 16000000) {break}
            $shapes=@()
            for ($k=1;$k -le $slide.Shapes.Count;$k++) {
              $shape=$slide.Shapes.Item($k)
              if ($shape.HasTextFrame -eq -1 -and $shape.TextFrame.HasText -eq -1) {
                $shapes+=@{shape=$k;text=[string]$shape.TextFrame.TextRange.Text}
              }
            }
            $pages.Add(@{shapes=$shapes;image=[Convert]::ToBase64String($bytes);text=[string](($slide.Shapes | ForEach-Object {if ($_.HasTextFrame -eq -1) {$_.TextFrame.TextRange.Text}}) -join [Environment]::NewLine)})
          }
        } finally { [IO.File]::Delete($tmp) }
        if (!$pages.Count) {throw 'empty'}
        Save-View @{kind='slides';pages=$pages;total=$doc.Slides.Count;partial=($pages.Count -lt $doc.Slides.Count)}
      } else { $doc.SaveAs($pdf,32) }
    }
  }
  $code=0
} catch {
  # Return a stable status only, without document names or contents.
} finally {
  if ($null -ne $doc) {
    try { if ($name -eq 'PowerPoint') { $doc.Close() } elseif ($name -eq 'Word') { $doc.Close(0) } else { $doc.Close($false) } } catch {}
    [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($doc)
  }
  if ($null -ne $app) {
    if ($owned) {
      try { $app.AutomationSecurity=$security } catch {}
      try {
        switch ($name) {
          'Word' { if ($app.Documents.Count -eq 0) { $app.Quit(0) } }
          'Excel' { if ($app.Workbooks.Count -eq 0) { $app.Quit() } }
          'PowerPoint' { if ($app.Presentations.Count -eq 0 -and !$app.Visible) { $app.Quit() } }
        }
      } catch {}
    }
    [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($app)
  }
}
exit $code
`;

export async function renderOffice(source: string, pdf: string, sheet = "", range = "", reading = false, changes?:z.infer<typeof officeEdits>): Promise<{sheets:string[];formulas:string[]} | undefined> {
  if(range && (!sheet || !validExcelRange(range))) throw new OfficePreviewError("office-blocked");
  if (process.platform !== "win32") throw new OfficePreviewError("office-unavailable");
  if (converting) throw new OfficePreviewError("office-busy");
  converting = true;
  const input = changes ? pdf : pdf.slice(0,-4) + extname(source).toLowerCase();
  const editsPath=join(dirname(pdf),randomUUID()+".txt");
  try {
    if (!/^[a-z]:[\\/][^:]+\.(docx|xlsx|pptx)$/iu.test(source) || await realpath(source) !== source ||
        (await stat(source)).size > 50 * 1024 * 1024) throw new OfficePreviewError("office-blocked");
    try {
      await stat(source + ":Zone.Identifier");
      throw new OfficePreviewError("office-blocked");
    } catch (e) {
      if ((e as {code?:string}).code !== "ENOENT") throw new OfficePreviewError("office-blocked");
    }
    if(changes){
      const kind=source.toLowerCase().endsWith(".docx")?"word":source.toLowerCase().endsWith(".xlsx")?"excel":"slides";
      if(officeEdits.parse(changes).some(edit=>edit.kind!==kind)) throw new OfficePreviewError("office-blocked");
      await writeFile(editsPath,JSON.stringify(changes),{flag:"wx"});
    }
    await copyFile(source,input);
    const {stdout}=await run(join(process.env.SystemRoot ?? "C:\\Windows","System32","WindowsPowerShell","v1.0","powershell.exe"),
      ["-NoLogo","-NoProfile","-NonInteractive","-STA","-EncodedCommand",Buffer.from(worker.replaceAll("\r\n","\n"),"utf16le").toString("base64")],
      {windowsHide:true,timeout:60000,maxBuffer:262144,env:{...process.env,COCKPIT_OFFICE_EDITS:editsPath,COCKPIT_OFFICE_VIEW:changes?"edit":reading?"read":"print",COCKPIT_OFFICE_INPUT:input,COCKPIT_OFFICE_PDF:pdf,COCKPIT_OFFICE_SHEET:sheet,COCKPIT_OFFICE_RANGE:range}});
    const size=(await stat(pdf)).size;
    if (!size || size>512*1024*1024) throw new OfficePreviewError("office-failed");
    if (changes || reading) return undefined;
    if (/\.xlsx$/iu.test(source)) {
      const {sheets,formulas}=JSON.parse(Buffer.from(stdout.trim(),"base64").toString("utf8")) as {sheets:unknown;formulas:unknown};
      if(Array.isArray(sheets) && sheets.length<=128 && sheets.every(n=>typeof n==="string" && n.length<=31)
        && Array.isArray(formulas) && formulas.length<=100 && formulas.every(v=>typeof v==="string"&&v.length<=280)) return {sheets,formulas};
      throw new OfficePreviewError("office-failed");
    }
    return undefined;
  } catch (e) {
    if (e instanceof OfficePreviewError) throw e;
    const code=(e as {code?:number}).code;
    throw new OfficePreviewError(code===11?"office-unavailable":code===12?"office-busy":code===13?"office-blocked":"office-failed");
  } finally {
    await unlink(changes?editsPath:input).catch(()=>undefined);
    converting=false;
  }
}
