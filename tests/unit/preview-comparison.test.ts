import assert from "node:assert/strict";
import test from "node:test";

import { previewRequestSchema } from "../../src/shared/preview";
import { screenDocuments, previewArtifactPaths, previewDeliveredPaths, previewPaths, previewUrls } from "../../src/shared/preview-paths";

test("PTY newline expansion preserves wrapped delivered paths without crossing blank lines", () => {
  const path = "clients/Sample Leaf Japan/01_編集元/確認依頼.md";
  const output = "ファイル: clients/Sample Leaf\r\r\n Japan/01_編集元/確認依頼.md\r\r\n";
  assert.deepEqual(previewPaths(output), [path]);
  assert.deepEqual(previewDeliveredPaths(output), [path]);
  assert.deepEqual(previewArtifactPaths(output), [path]);
  assert.deepEqual(previewDeliveredPaths(output.replace("Leaf\r\r\n", "Leaf\r\r\n\r\r\n")), []);
  assert.deepEqual(previewArtifactPaths("Reading clients/report.md\r\r\n"), []);
  assert.deepEqual(previewDeliveredPaths("ファイル: clients/partial\r Japan/report.md\n"), []);
});

test("Claude image delivery labels with a byte size are explicit artifacts", () => {
  for (const path of ["proof/icon sample.png", "~\\my-project\\proof\\icon.png", "~/my-project/proof/icon.png"]) {
    const output = `› [image] ${path} (258.1KB)\r\n`;
    assert.deepEqual(previewPaths(output), [path]);
    assert.deepEqual(previewDeliveredPaths(output), [path]);
    assert.deepEqual(previewArtifactPaths(output), [path]);
  }
  assert.deepEqual(previewDeliveredPaths("Reading [image] proof/input.png (24KB)\r\n"), []);
  assert.deepEqual(previewDeliveredPaths("[image] proof/incomplete.png (258.1K"), []);
});
import { visualChanges } from "../../src/renderer/preview/visual-diff";

test("artifact extraction accepts CLI-relative paths and quoted spaces but excludes source code and URLs", () => {
  const paths = previewPaths('Saved: output/report.pdf\n`preview/index.html`\n[article](docs/article.md)\n"output/cover image.png"\nclips/demo.mp4\nsrc/electron/preview-files.ts\nhttps://example.com/image.png\nhttp://localhost:3000/page.html\nstyles/app.css');
  assert.deepEqual(new Set(paths), new Set(["output/report.pdf", "preview/index.html", "docs/article.md", "output/cover image.png", "clips/demo.mp4"]));
  assert.deepEqual(previewPaths(`${String.fromCharCode(27)}[32moutput/report.pdf${String.fromCharCode(27)}[0m\npreview\\index.html:12:3`), ["output/report.pdf", "preview\\index.html"]);
  assert.deepEqual(previewPaths("output/re" + "port.pdf"), ["output/report.pdf"]);
});

test("streamed localhost URLs wait for the full port and path instead of opening partial tokens", () => {
  const output = "Local: http://127.0.0.1:4318/preview\r\n";
  for (let length = 0; length < output.indexOf("\r"); length++) {
    assert.deepEqual(previewUrls(output.slice(0, length)), []);
  }
  assert.deepEqual(previewUrls(output), ["http://127.0.0.1:4318/preview"]);
  assert.deepEqual(previewUrls("http://localhost\nhttp://localhost:3000\n"), ["http://localhost:3000/", "http://localhost/"]);
  const escape = String.fromCharCode(27);
  assert.deepEqual(previewUrls(`http://127.0.0.1${escape}[32m:4318/${escape}[0m\n`), ["http://127.0.0.1:4318/"]);
  assert.deepEqual(previewUrls("http://localhost.evil.test:3000/\nhttps://example.com/\n"), []);
});

test("artifact links decode local image paths and exclude remote links", () => {
  assert.deepEqual(previewPaths('![Cover](output/cover%20image.png)\n[Open](<output/second image.svg>)\n[Image](file:///C:/work/output/third%20image.jpg)\n![Remote](https://example.com/private.png)'),
    ["output/cover image.png", "output/second image.svg", "C:/work/output/third image.jpg"]);
  assert.deepEqual(previewPaths('first.png\n[Middle](middle.svg)\n"last image.png"'), ["first.png", "middle.svg", "last image.png"]);
  assert.deepEqual(previewPaths('![Remote](file://server/private.png)\n![Invalid](output/%zz.png)\n![Null](output/%00.png)'), []);
});

test("explicit file deliveries retain unquoted spaces and wrapped Japanese paths", () => {
  const path = "clients/20261029_Sample Leaf Japan/01_編集元/記事取込/確認依頼_20261029.md";
  const messages = [
    `ファイル: ${path}\r\n`,
    `- ファイル：${path}\n`,
    `File: C:/work/${path}\n`,
    `ファイル: clients/20261029_Sample Leaf\r\n Japan/01_編集元/記事取込/確認依頼_20261029.md\r\n`,
    `ファイル:\n${path}\n`,
    `ファイル: \u001b[36m${path}\u001b[0m\r\n`,
  ];
  for (const message of messages) {
    const expected = message.startsWith("File:") ? `C:/work/${path}` : path;
    assert.deepEqual(previewPaths(message), [expected], message);
    assert.deepEqual(previewArtifactPaths(message), [expected], message);
  }
});

test("terminal-rendered delivery links preserve wrapped paths and OSC link destinations", () => {
  const path = "scratchpad/preview-proof/reported-file-preview.png";
  for (const text of [
    `目視した表示画像 (${path})\r\n`,
    "  目視した表示画像 (scratchpad/preview-proof/reported-file-\r\n  preview.png)\r\n",
  ]) {
    assert.deepEqual(previewPaths(text), [path], text);
    assert.deepEqual(previewArtifactPaths(text), [path], text);
  }
  const escape = String.fromCharCode(27), bell = String.fromCharCode(7);
  const osc = `${escape}]8;;file:///C:/work/${path}${bell}目視した表示画像\r\n (${path})${escape}]8;;${bell}\r\n`;
  assert.deepEqual(previewPaths(osc), [`C:/work/${path}`]);
  assert.deepEqual(previewArtifactPaths(osc), [`C:/work/${path}`]);
  assert.deepEqual(previewArtifactPaths(osc.replaceAll(bell, `${escape}\\`)), [`C:/work/${path}`]);
  for (const text of [`Reading (${path})\n`, `参照元 (${path})\n`, `目視した表示画像 (https://example.com/proof.png)\n`]) assert.deepEqual(previewArtifactPaths(text), [], text);
});

test("explicit deliveries are distinct from generation messages and incidental references", () => {
  assert.deepEqual(previewDeliveredPaths("Created output/first.png\n[View image](output/second.png)\nFile: output/third image.png\nReading [Reference](output/fourth.png)\n"),
    ["output/second.png", "output/third image.png"]);
});

test("delivery labels do not combine unrelated lines or promote read output and commands", () => {
  for (const text of [
    "参照ファイル: output/old report.pdf\n",
    "入力ファイル: output/old report.pdf\n",
    "Reading File: output/old report.pdf\n",
    'echo "File: output/old report.pdf"\n',
    "ファイル: output/incomplete\n\noutput/unrelated.pdf\n",
    "ファイル: output/incomplete\nReading output/reference.pdf\n",
    "ファイル: output/incomplete\n- output/unrelated.pdf\n",
    "ファイル: https://example.com/private.pdf\n",
    "ファイル: AGENTS.md\n",
  ]) assert.deepEqual(previewArtifactPaths(text), [], text);
  const text = "ファイル: output/incomplete\n\noutput/unrelated.pdf\n";
  assert.ok(!previewPaths(text).some((path) => path.includes("incomplete")));
  assert.deepEqual(previewArtifactPaths("File: output/first report.pdf\nCreated output/second.png\nファイル: output/last report.md\n"),
    ["output/first report.pdf", "output/second.png", "output/last report.md"]);
});

test("automatic previews require generated or delivered artifacts instead of incidental paths", () => {
  assert.deepEqual(previewArtifactPaths('Reading docs/reference.pdf\nview_image assets/logo.png\nGet-Content notes.md\nassets/old.png\nCreated output/cover.png\nSaved output/report.pdf\n[Result](output/final.pdf)\n![Image](output/final%20image.svg)\n生成しました: output/result.html'),
    ["output/cover.png", "output/report.pdf", "output/final.pdf", "output/final image.svg", "output/result.html"]);
  assert.deepEqual(previewArtifactPaths('Reading output/generated.png\n参照元: output/saved.pdf\nCreated AGENTS.md\nReading [Result](output/report.pdf)\noutput/report.pdf\nassets/created.png'), []);
});

test("generation progress and echoed shell commands never select an existing artifact", () => {
  for (const line of ['Creating output/cover.png', 'Generating output/cover.png', 'Saving output/report.pdf', "PS C:\\work> Write-Output 'Saved output/report.pdf'", "echo 'Created output/cover.png'", "printf 'Generated output/report.pdf'", 'python render.py --message "Saved output/cover.png"']) {
    assert.deepEqual(previewArtifactPaths(line), [], line);
  }
});

test("Japanese completion messages and terminal hyperlinks identify the actual delivered file", () => {
  assert.deepEqual(previewArtifactPaths('PDFを書き出しました: output/report.pdf\n画像を保存しました: output/cover.png'), ['output/report.pdf', 'output/cover.png']);
  const escape = String.fromCharCode(27), bell = String.fromCharCode(7);
  const linked = `Created ${escape}]8;;file:///C:/work/output/report%20final.pdf${bell}View PDF${escape}]8;;${bell}`;
  assert.deepEqual(previewArtifactPaths(linked), ['C:/work/output/report final.pdf']);
  assert.deepEqual(previewArtifactPaths(linked.replaceAll(bell, `${escape}\\`)), ['C:/work/output/report final.pdf']);
  assert.deepEqual(previewArtifactPaths(linked.replace('Created', 'Reading')), []);
  assert.deepEqual(previewArtifactPaths(linked.replace('file:///C:/work/output/report%20final.pdf', 'https://example.com/report.pdf')), []);
});

test("project context documents are not extracted as generated preview artifacts", () => {
  const context = ["AGENTS.md", "Claude.md", "docs/DESIGN.md", "C:\\work\\README.en.md", "/work/SKILL.md", "CLAUDE.local.md", "AGENTS.override.md", "CURRENT_STATUS.md", "HANDOFF_20261021.md"];
  assert.deepEqual(previewPaths(context.join("\n")), []);
  assert.deepEqual(previewPaths(`output/report.pdf\n${Array.from({ length: 20 }, (_, index) => `project-${index}/AGENTS.md`).join("\n")}`), ["output/report.pdf"]);
  assert.deepEqual(previewPaths("docs/design-proposal.md\noutput/report.md\noutput/design.png"), ["docs/design-proposal.md", "output/report.md", "output/design.png"]);
});

test("capture and discovery requests bound scroll positions, candidate counts and session IDs", () => {
  assert.equal(previewRequestSchema.safeParse({ action: "capture", tabId: "a", targetId: "b", position: { x: 0, y: 1000 } }).success, true);
  assert.equal(previewRequestSchema.safeParse({ action: "capture", tabId: "a", targetId: "b", position: { x: 0, y: -1 } }).success, false);
  assert.equal(previewRequestSchema.safeParse({ action: "discover", tabId: "a", sessionId: "b", paths: ["output/a.pdf"] }).success, true);
  assert.equal(previewRequestSchema.safeParse({ action: "discover", tabId: "a", sessionId: "../b", paths: ["output/a.pdf"] }).success, false);
  assert.equal(previewRequestSchema.safeParse({ action: "discover", tabId: "a", sessionId: "b", paths: Array(13).fill("a.pdf") }).success, false);
});

test("visual differences group nearby changed pixels and ignore small raster color noise", () => {
  const width = 80; const height = 64; const before = new Uint8ClampedArray(width * height * 4).fill(255); const after = before.slice();
  after[0] = 240;
  assert.deepEqual(visualChanges(before, after, width, height), []);
  for (const [x, y] of [[2, 2], [3, 3], [18, 2], [19, 3], [65, 50], [66, 51]]) after[(y * width + x) * 4] = 0;
  assert.deepEqual(visualChanges(before, after, width, height), [{ x: 0, y: 0, width: 32, height: 16 }, { x: 64, y: 48, width: 16, height: 16 }]);
  assert.deepEqual(visualChanges(before, after, width, height, 16), [{ x: 64, y: 48, width: 16, height: 16 }]);
  assert.throws(() => visualChanges(before, new Uint8ClampedArray(10), width, height), /Invalid/u);
});

test("CLI deliveries recognize labels and punctuation without opening incidental files",()=>{
  assert.deepEqual(previewUrls("[画面](http://localhost:5173)"),["http://localhost:5173/"]);
  assert.deepEqual(previewUrls("http://localhost:5173。"),["http://localhost:5173/"]);
  assert.deepEqual(previewDeliveredPaths("[確認](/C:/work/page.html)"),["C:/work/page.html"]);
  assert.deepEqual(previewDeliveredPaths("成果物：[完成版](docs/index.html)"),["docs/index.html"]);
  assert.deepEqual(previewDeliveredPaths("確認用です → [完成版](docs/index.html)。"),["docs/index.html"]);
  assert.deepEqual(previewDeliveredPaths("開きました file:///C:/work/my%20page.html"),["C:/work/my page.html"]);
  assert.deepEqual(previewDeliveredPaths("report.pdfを開きました。"),["report.pdf"]);
  assert.deepEqual(previewPaths("Reading README.md\nnotes.txt\nsales.csv",true),["README.md","notes.txt","sales.csv"]);
  assert.deepEqual(previewArtifactPaths("Reading README.md\nnotes.txt\nsales.csv"),[]);
});

test("bare Windows paths span Codex hard wraps without opening the basename alone", () => {
  const prefix = "C:\\Users\\demo1\\sample-workspace\\company\\営業・広報\\07_作業記録\\DEMO1下書き_修正依頼を漏らさない";
  const suffix = "仕組み_20261223";
  const text = "  " + prefix + "\n  " + suffix + ".html\n\n  " + prefix + "\n  " + suffix + ".md";
  const docs = screenDocuments(text);
  assert.deepEqual(docs.map(d => d.path), [prefix + suffix + ".html", prefix + suffix + ".md"]);
  for (const [i, doc] of docs.entries()) {
    assert.equal(text.slice(doc.start, doc.end).replaceAll("\n  ", ""), doc.path);
    assert.ok(doc.start <= (i ? text.lastIndexOf(prefix) : text.indexOf(prefix)));
  }
  assert.deepEqual(screenDocuments("  D:/My Work/企\n  画書.xl\n  sx").map(d => d.path), ["D:/My Work/企画書.xlsx"]);
  for (const boundary of ["\n", "  \n", "• ", "D:\\別\\", "https://host/"]) {
    assert.ok(!screenDocuments(prefix + "\n" + boundary + "other.html").some(d => d.path.startsWith(prefix)));
  }
  assert.deepEqual(screenDocuments("C:\\a.html\nD:\\b.md").map(d => d.path), ["C:\\a.html", "D:\\b.md"]);
});

test("double click selects the correct title or path across hard wraps",()=>{
  const text="① 提案書（68ページ）\n  (clients/20260418_企画/04_納品物/提\n  案書 2026.html)\n\n② 費用の相談（1ページ）\n  (clients/20260418_企画/07_作業記録/費用\n  について.pdf)\n普通の文章";
  const docs=screenDocuments(text);
  assert.deepEqual(docs.map(r=>r.path),["clients/20260418_企画/04_納品物/提案書 2026.html","clients/20260418_企画/07_作業記録/費用について.pdf"]);
  for(const [word,index] of [["提案書",0],["納品物",0],["2026.html",0],["費用の相談",1],["について.pdf",1]] as const)
    assert.equal(docs.find(r=>text.indexOf(word)>=r.start && text.indexOf(word)<r.end),docs[index]);
  assert.ok(docs[1].end<text.indexOf("普通の文章"));
  assert.equal(screenDocuments("普通の文章\nhttps://example.com/a.html\n[link](https://example.org/path.pdf)").length,0);
  assert.deepEqual(screenDocuments("[表示](docs/test%20file.html)").map(r=>r.path),["docs/test file.html"]);
});
