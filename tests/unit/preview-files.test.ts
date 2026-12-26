import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, realpath, symlink, unlink, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { homedir, tmpdir } from "node:os";
import test from "node:test";
import { officeEdits } from "../../src/electron/office-preview";

import { attachmentPaths } from "../../src/electron/claude-attachments";
import { cacheGrant, createGrant, createPreviewCache, fileResponse, previewKind, previewRange, renderMarkdown, resolvePreviewAsset, resolvePreviewCandidates } from "../../src/electron/preview-files";
import { previewPaths, screenDocuments } from "../../src/shared/preview-paths";
import { validExcelRange, localPreviewUrl, previewFrame, previewRequestSchema, previewSavedSchema } from "../../src/shared/preview";

test("Excel range is a bounded A1 reference, never a formula or another sheet",()=>{
  for(const range of ["D15:D28","XFD1048576","A1:J10"]) assert.ok(validExcelRange(range));
  for(const range of ["A1:B100","A0","D2:A1","=A1","A1,B4","A1:A101","A1048577","XFE1","Sheet1!A1"]) assert.ok(!validExcelRange(range));
});

test("a shorter path never captures the suffix of a longer path on the same row",()=>{
  for(const text of ["docs/a.md → old/docs/a.md","old/docs/a.md → docs/a.md","資料/a.pdf → 旧/資料/a.pdf"]){
    const links=screenDocuments(text);
    assert.deepEqual(links.map(link=>link.path),text.split(" → "));
    for(const link of links) assert.equal(text.slice(link.start,link.end),link.path);
  }
});

test("Claude image lookup uses only validated attachment records for the selected conversation",async()=>{
  // CI temp paths can use Windows short names or macOS /var aliases.
  // The transcript reader intentionally rejects redirected history files.
  const root=await realpath(await mkdtemp(join(tmpdir(),"attachment-")));
  const id="11111111-1111-4111-8111-111111111111";
  const project=join(root,root.replace(/[^a-z0-9]/giu,"-"));
  await mkdir(project,{recursive:true});
  const name="確認.jpg";
  const row=(folder:string,sessionId=id,pathValidated=true,isImage=true)=>JSON.stringify({
    type:"user",sessionId,toolUseResult:{attachments:[{path:join(root,folder,name),pathValidated,isImage}]}
  });
  await writeFile(join(project,id+".jsonl"),[row("one"),row("two"),row("one"),row("other","wrong"),row("bad",id,false),row("nonimage",id,true,false),'{"attachments":'].join("\n"));
  const found=await attachmentPaths(root,id,[name],root);
  assert.deepEqual([...(found.get(name)??[])].sort(),[join(root,"one",name),join(root,"two",name)]);
  const label="one\\確認.jpg";
  const similar=await attachmentPaths(root,id,[label,"two/確認.jpg","ne/確認.jpg","../one/確認.jpg","/one/確認.jpg","bad/確認.jpg"],root);
  assert.equal(similar.size,2);
  assert.deepEqual([...similar.get(label)!],[join(root,"one",name)]);
  assert.deepEqual([...similar.get("two/確認.jpg")!],[join(root,"two",name)]);
  assert.equal(screenDocuments(" › [image] sumaho\\h.jpg (230.3KB)    │ メモ")[0]?.attachment,true);
  assert.equal((await attachmentPaths(root,"../invalid",[name],root)).size,0);
  assert.equal((await attachmentPaths(root,id,["another.jpg"],root)).size,0);
  assert.equal(screenDocuments("› [image] 確認.jpg (1.2MB)")[0]?.attachment,true);
});

test("Claude attachments match exact local images only on demand and preserve duplicate choices",async()=>{
  const root=await mkdtemp(join(tmpdir(),"cockpit-names-"));
  const name="4案 の比較.jpg";
  const row=" › [image] "+name+" (3MB)   │ https://example.invalid";
  const links=screenDocuments(row);
  assert.deepEqual(links.map(link=>link.path),[name]);
  assert.equal(links[0].start,0);
  const full=join(root,"home_calf_m.webp");
  assert.equal(screenDocuments(full+"│ https://example.invalid")[0]?.path,full);
  for(const task of ["clinic","another",".private"]){
    const dir=join(root,"scratchpad",task,"img");
    await mkdir(dir,{recursive:true});
    await writeFile(join(dir,name),"fixture");
    await writeFile(join(dir,"a.md"),"text");
  }
  assert.equal((await resolvePreviewCandidates(root,[name],true)).files.length,0);
  const result=await resolvePreviewCandidates(root,[name,"a.md"],true,true);
  assert.equal(result.files.length,2);
  assert.equal((await resolvePreviewCandidates(root,[name],true,true)).unresolved,false);
  assert.ok(result.files.every(file=>file.kind==="image" && file.label.endsWith(name) && !file.outsideWorkspace));
});

test("Office originals stay out of automatic discovery and require explicit selection",async()=>{
  const dir=await mkdtemp(join(tmpdir(),"cockpit-office-"));
  for(const name of ["見積.docx","決算.XLSX","提案.pptx"]){
    await writeFile(join(dir,name),"fixture");
    assert.deepEqual(previewPaths(name),[]);
    assert.equal(screenDocuments(name)[0]?.path,name);
    assert.equal((await resolvePreviewCandidates(dir,[name],true)).files.length,0);
    const manual=await resolvePreviewCandidates(dir,[name],true,true);
    assert.equal(manual.files[0]?.kind,"office");
  }
  for(const name of ["old.doc","book.xls","old.ppt","macro.docm","macro.xlsm","macro.pptm"]){
    assert.equal(previewKind(name),null);
    assert.deepEqual(screenDocuments(name),[]);
  }
});

test("preview URLs accept only loopback HTTP(S), reject credentials and other schemes", () => {
  for (const value of ["http://localhost:3000", "https://127.0.0.1:8443/a", "http://[::1]:4000"]) assert.ok(localPreviewUrl(value));
  for (const value of ["http://localhost.evil.test", "https://example.com", "file:///tmp/test.html", "javascript:alert(1)", "http://user:pass@localhost:3000", "http://0.0.0.0:3000", "http://192.168.1.1:3000"]) assert.equal(localPreviewUrl(value), null);
});

test("preview IPC validates bounded view geometry and tab/target ownership identifiers", () => {
  assert.equal(previewRequestSchema.safeParse({ action: "present", tabId: "tab-1", targetId: "preview-1", bounds: { x: -1, y: 0, width: 800, height: 600 } }).success, false);
  assert.equal(previewRequestSchema.safeParse({ action: "add", tabId: "../other", source: "C:/work/index.html" }).success, false);
  assert.equal(previewSavedSchema.safeParse([{ tabId: "tab-1", targets: [{ id: "target-1", source: "C:/work/index.html" }] }]).success, true);
  assert.equal(previewKind("movie.MP4"), "video"); assert.equal(previewKind(".env"), null);
});

test("responsive preview accepts bounded CSS viewport sizes and fits without changing their aspect ratio", () => {
  const request = { action: "present", tabId: "tab-1", targetId: "preview-1", bounds: { x: 100, y: 100, width: 500, height: 600 }, viewport: { width: 390, height: 844 } };
  assert.equal(previewRequestSchema.safeParse(request).success, true);
  for (const width of [0, 239, 3841, 390.5, Infinity]) assert.equal(previewRequestSchema.safeParse({ ...request, viewport: { width, height: 844 } }).success, false);
  const frame = previewFrame(request.bounds, request.viewport);
  assert.ok(frame.scale < 1);
  assert.ok(frame.bounds.x >= request.bounds.x && frame.bounds.y >= request.bounds.y);
  assert.ok(frame.bounds.x + frame.bounds.width <= request.bounds.x + request.bounds.width);
  assert.ok(frame.bounds.y + frame.bounds.height <= request.bounds.y + request.bounds.height);
  assert.ok(Math.abs(frame.bounds.width / frame.bounds.height - 390 / 844) < 0.002);
  assert.deepEqual(previewFrame(request.bounds), { bounds: request.bounds, scale: 1 });
});

test("Markdown escapes raw HTML and unsafe links while rendering common document elements", () => {
  const html = renderMarkdown('# Heading\n<script>alert(1)</script>\n[bad](javascript:alert(1))\n![image](cover.png)\n| Name | Value |\n| --- | --- |\n| A | **B** |\n```html\n<img onerror=alert(1)>\n```');
  assert.match(html, /<h1>Heading<\/h1>/u); assert.match(html, /<table>/u); assert.match(html, /<strong>B<\/strong>/u);
  assert.doesNotMatch(html, /<script|href="javascript:|<img onerror/iu);
  assert.match(html, /&lt;script&gt;/u); assert.match(html, /src="cover.png"/u);
});

test("up to three leading ASCII spaces preserve Markdown headings and following paragraphs", () => {
  for (let level = 1; level <= 6; level++) {
    const source = `${"#".repeat(level)} Heading\n\nUnchanged paragraph.\n\nSecond paragraph.`;
    for (let spaces = 1; spaces <= 3; spaces++) assert.equal(renderMarkdown(" ".repeat(spaces) + source), renderMarkdown(source));
  }
  assert.doesNotMatch(renderMarkdown("    # Heading"), /<h1>/u);
});

test("asset grants deny traversal, hidden files and symlinks outside the selected folder", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cockpit-preview-assets-"));
  const root = join(directory, "site"); const outside = join(directory, "outside");
  await mkdir(root); await mkdir(outside);
  await writeFile(join(root, "index.html"), "<h1>Safe</h1>"); await writeFile(join(root, "style.css"), "body{color:green}");
  await writeFile(join(root, ".secret.json"), "{}"); await writeFile(join(outside, "secret.json"), "{}");
  await symlink(outside, join(root, "linked"), process.platform === "win32" ? "junction" : "dir");
  const grant = await createGrant("asset-test", join(root, "index.html"));
  assert.equal(await resolvePreviewAsset(grant, "/style.css"), await realpath(join(root, "style.css")));
  for (const path of ["/%2e%2e/outside/secret.json", "/.secret.json", "/linked/secret.json", "/..%5coutside/secret.json"]) assert.equal(await resolvePreviewAsset(grant, path), null);
});

test("media ranges support seeking and reject malformed or out-of-bounds requests", async () => {
  assert.deepEqual(previewRange("bytes=3-5", 10), { start: 3, end: 5 });
  assert.deepEqual(previewRange("bytes=-3", 10), { start: 7, end: 9 });
  for (const value of ["bytes=10-", "bytes=8-2", "bytes=0-2,4-5", "bytes=-"]) assert.equal(previewRange(value, 10), false);
  const directory = await mkdtemp(join(tmpdir(), "cockpit-preview-range-")); const path = join(directory, "data.mp4");
  await writeFile(path, "0123456789");
  const response = await fileResponse(path, new globalThis.Request("https://example.test", { headers: { range: "bytes=3-5" } }));
  assert.equal(response.status, 206); assert.equal(response.headers.get("content-range"), "bytes 3-5/10"); assert.equal(await response.text(), "345");
  assert.equal((await fileResponse(path, new globalThis.Request("https://example.test", { headers: { range: "bytes=50-" } }))).status, 416);
});

test("immutable snapshots remain readable after the original is replaced or deleted", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cockpit-preview-copy-")); const source = join(directory, "report.pdf");
  await writeFile(source, "%PDF-1.4\nfirst");
  const grant = await createGrant("copy-test", source); const cache = await createPreviewCache();
  await cacheGrant(grant, cache); const first = grant.cached!;
  await writeFile(source, "%PDF-1.4\nsecond"); await cacheGrant(grant, cache); await unlink(source);
  assert.equal(await readFile(first, "utf8"), "%PDF-1.4\nfirst");
  assert.equal(await readFile(grant.cached!, "utf8"), "%PDF-1.4\nsecond"); assert.equal(grant.revision, 2);
});

test("relative artifacts resolve only from the source CLI directory and require an existing supported file", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cockpit-preview-discover-"));
  const project = join(directory, "project"); const other = join(directory, "other");
  await mkdir(join(project, "output"), { recursive: true }); await mkdir(other);
  await writeFile(join(project, "output", "report.pdf"), "%PDF-1.4\nreport");
  await writeFile(join(project, "source.ts"), "export {};");
  await writeFile(join(other, "private.pdf"), "%PDF-1.4\nprivate");
  await symlink(other, join(project, "linked"), process.platform === "win32" ? "junction" : "dir");
  const resolved = await resolvePreviewCandidates(project, ["output/report.pdf", "source.ts"]);
  assert.equal(resolved.files.length, 1); assert.equal(resolved.files[0].source, await realpath(join(project, "output", "report.pdf")));
  assert.equal(resolved.unresolved, false);
  const unknown = await resolvePreviewCandidates(undefined, ["output/report.pdf"]);
  assert.deepEqual(unknown, { files: [], unresolved: true });
  const rejected = await resolvePreviewCandidates(project, ["missing.pdf", "../other/private.pdf", "linked/private.pdf"]);
  assert.deepEqual(rejected, { files: [], unresolved: true });
  const external = await realpath(join(other, "private.pdf"));
  assert.deepEqual(await resolvePreviewCandidates(project, [external], true), {files:[], unresolved:true});
  const homePath=relative(homedir(),external);
  if(homePath && !homePath.startsWith("..") && !homePath.includes(":")){
    const label="~/"+homePath.replaceAll("\\","/");
    assert.deepEqual(await resolvePreviewCandidates(project,[label],true),{files:[],unresolved:true});
    assert.deepEqual((await resolvePreviewCandidates(project,[label],true,true)).files,
      [{source:external,label,kind:"pdf",outsideWorkspace:true}]);
    assert.deepEqual((await resolvePreviewCandidates(project,[label.replace("~/","~/nested/../")],true,true)).files,[]);
  }
  const manual = await resolvePreviewCandidates(project, [external, external, "../other/private.pdf",
    join(project,"linked","private.pdf"), other, join(other,"gone.jpg")], true, true);
  assert.deepEqual(manual, {files:[{source:external,label:external,kind:"pdf",outsideWorkspace:true}],unresolved:true});
  await writeFile(join(other,"index.html"),"<p>External</p>");
  const index = await realpath(join(other,"index.html"));
  assert.deepEqual((await resolvePreviewCandidates(project,[index],true,true)).files,
    [{source:index,label:index,kind:"web",outsideWorkspace:true}]);
});

test("home-prefixed artifacts resolve inside the CLI directory without widening its boundary", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cockpit-home-preview-")), project = join(directory, "project");
  await mkdir(project); const image = join(project, "image.png"), other = join(directory, "outside.png");
  await writeFile(image, "owned image"); await writeFile(other, "outside CLI boundary");
  const homePath = (file: string, separator: string): string => `~${separator}${relative(homedir(), file).split(/[\\/]/u).join(separator)}`;
  const resolved = await resolvePreviewCandidates(project, [homePath(image, "\\"), homePath(image, "/")]);
  assert.equal(resolved.files.length, 1); assert.equal(resolved.files[0].source, await realpath(image));
  assert.equal(resolved.unresolved, false);
  assert.deepEqual(await resolvePreviewCandidates(project, [homePath(other, "\\")]), { files: [], unresolved: true });
});

test("project context documents are ignored by discovery without reporting missing artifacts", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cockpit-preview-context-"));
  for (const name of ["AGENTS.md", "Claude.md", "DESIGN.md", "README.md", "SKILL.md"]) await writeFile(join(directory, name), "# Project instructions");
  const names = ["AGENTS.md", "Claude.md", "DESIGN.md", "README.md", "SKILL.md", "CURRENT_STATUS.md", "HANDOFF_20261021.md"];
  assert.deepEqual(await resolvePreviewCandidates(directory, names), { files: [], unresolved: false });
  assert.deepEqual(await resolvePreviewCandidates(undefined, names), { files: [], unresolved: false });
});

test("discovery retains every output label when relative and absolute paths identify one file", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cockpit-preview-aliases-"));
  const source = join(directory, "report.png"); await writeFile(source, "image fixture");
  const result = await resolvePreviewCandidates(directory, ["report.png", source]);
  assert.equal(result.files.length, 1);
  assert.deepEqual(result.files[0].labels, ["report.png", source]);
  assert.equal(result.unresolved, false);
});

test("project context documents can still be opened explicitly", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cockpit-preview-manual-context-"));
  const source = join(directory, "AGENTS.md"); await writeFile(source, "# Project instructions");
  const grant = await createGrant("manual-context", source);
  assert.equal(grant.kind, "markdown");
  assert.equal(grant.source, await realpath(source));
});

test("a requested context preview keeps the session directory, hidden-file and symlink boundaries", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cockpit-preview-requested-context-"));
  const project = join(directory, "project"); const other = join(directory, "other");
  await mkdir(project); await mkdir(other); await mkdir(join(project, ".private"));
  await writeFile(join(project, "AGENTS.md"), "# Requested instructions");
  await writeFile(join(other, "CLAUDE.md"), "# Outside instructions");
  await writeFile(join(project, ".private", "DESIGN.md"), "# Hidden instructions");
  await symlink(other, join(project, "linked"), process.platform === "win32" ? "junction" : "dir");
  const result = await resolvePreviewCandidates(project, ["AGENTS.md"], true);
  assert.deepEqual(result.files.map((file) => file.source), [await realpath(join(project, "AGENTS.md"))]);
  assert.deepEqual(await resolvePreviewCandidates(project, ["../other/CLAUDE.md", "linked/CLAUDE.md", ".private/DESIGN.md"], true), { files: [], unresolved: true });
  assert.deepEqual(await resolvePreviewCandidates(undefined, ["AGENTS.md"], true), { files: [], unresolved: true });
});

test("Office edits accept bounded literal replacements only",()=>{
  const entry={kind:"excel",sheet:"Data",cell:"B1",value:"-2.5"};
  assert.ok(officeEdits.safeParse([entry]).success);
  for(const patch of [{value:" =A1"},{value:"+1"},{value:"@x"},{value:"-A1"},{cell:"B1:C2"},{cell:"A0"},{path:"out"}]){
    assert.equal(officeEdits.safeParse([{...entry,...patch}]).success,false);
  }
  assert.equal(officeEdits.safeParse(Array(101).fill(entry)).success,false);
  assert.equal(officeEdits.safeParse([{kind:"word",index:-1,before:"x",value:"y"}]).success,false);
  assert.equal(officeEdits.safeParse([{kind:"slides",slide:1,shape:1,before:"x",value:"a\nb"}]).success,false);
});
