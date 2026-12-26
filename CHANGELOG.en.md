# Changelog

## 0.3.0

- Zoom images with Ctrl + scroll (Command + scroll on Mac), or use the zoom controls and Fit.

- Double-click wrapped paths to open files. For Claude Code [image] entries, Cockpit checks the recorded local attachment path first.
- Move Preview to a separate window. Reopen a PDF in the same tab to resume at the last page viewed.
- Resume a recorded conversation directly or open the CLI history picker.
- When inbox requests are enabled, a request can launch Claude Code or Codex in Cockpit.

- Annotate previews (alpha), draft a request and compare the result. Inspect Excel sheets, ranges and formulas. Optionally remember recent local files.
- Read Excel cells and formulas, Word text and tables, and PowerPoint slides with desktop Office on Windows. Double-click Excel cells, Word text runs or text below PowerPoint slides and save a new copy. Reopen the copy to check calculations and layout. Closing discards unsaved edits. Print view (PDF) is optional. Confirm the location to open files outside the work folder.

- **Try Sessions** offers a four-step practice tour with sample drafts, paste and queue controls, and a handoff to another sample session.
- **Focus mode gives conversations and documents more vertical space.** Tabs and preview controls collapse. Choose Show controls to switch or compare files.
- **Choose a default terminal text size** from 10 to 24px under Interface. Illustrated release notes now include shortcuts to the relevant settings.
- **Settings now has five tabs.** Open the gear to adjust the interface, notifications, keys, AI and startup, or history and closing.
- **Open files from replies.** Double-click a file name or choose Open files on screen to pick a document.
- **Switch layouts in Settings.** The new layout shows the active session briefly when you return to Cockpit. Drag sessions in the sidebar to reorder their tabs.
- **Prepare a draft while you wait.** In the new layout, you can queue a draft to be pasted when work finishes. You decide when to send it. You can also find documents opened in other sessions.
- **Choose an installed Gemini CLI or Antigravity CLI** by enabling Show Google CLIs in Settings.
- **Read about changes in the app.** Select What’s new in the title bar or revisit Release notes in Settings or Help.

## 0.2.17

- **Close a split pane and its session together.** On Windows, closing a pane or tab also ends its local child processes, even if the shell has already exited. Work inside a shared Codex server is managed by that server.
- **Optionally stop background work when a Windows PowerShell session exits.** The option also covers child processes whose launcher has already exited.

## 0.2.16 — 2026-11-07

- **Restore each Windows tab's previous conversation.** Standard Claude Code and Codex launches retain their exact conversation IDs. Legacy tabs without an ID open history selection instead of silently starting a new conversation. The launcher distinguishes new sessions, history selection and the most recent session.
- **Select Codex history with Enter even when Enter normally inserts a newline.** The composer keeps the configured newline behavior after selection.
- **Make circled numbers readable in the Codex composer.** Adjacent numbers, mixed Japanese, line breaks, wrapping and moving the cursor to another row are covered. Unconfirmed IME text uses the same large circles without changing committed, canceled, selected or copied text. General terminal output keeps round glyphs across styling and adjacent whitespace. Extremely dense composer rows retain the previous rendering.
- **Open delivered artifacts in Preview.** Recognize generated PDFs/images, explicit file labels, spaced Japanese paths, wrapped links, Claude's [image] path (size) and home prefixes. Delivered image links open another target tab while retaining the previous document. Incidental reads, explicit dismissal and other work tabs keep their existing behavior.
- **Fix every detected candidate failing to open when stale tabs consume preview capacity.** Release previews belonging to closed work tabs while preserving current targets.
- **Preview static sites before deployment.** Open a folder containing index.html and shared assets, then open directions in separate target tabs. Saved changes, responsive widths, baselines and comparisons work without a helper server or deployment. Applications requiring a development server still use localhost Preview.
- **Reduce false differences from unedited animations.** Align animation phases during comparison capture and restore live playback afterward.
- **Capture complete Web/Markdown pages and save PNGs.** Preserve viewport width, input and scroll position; retry temporary Windows replacement failures. Also fix the terminal composer falling outside the viewport after changing renderers.
- **Start Codex from local inbox requests.** Set cli to codex; claude or omission keeps Claude Code. Arbitrary shell commands remain unavailable. Initial instructions no longer reach PowerShell before the CLI bootstrap is written, and a quiet Codex loading screen is no longer mistaken for input readiness. If an update, authentication or other screen prevents readiness confirmation, Cockpit reports that the instruction was not sent.
- **Preserve Claude's configured history/settings directory.** Keep CLAUDE_CONFIG_DIR when filtering parent-session metadata.
- **Route right-click and Shift+right-click through image-aware paste.** Selected text still copies and mouse-aware CLIs retain their behavior. Clearing the launcher's folder field no longer restores the previous path.

Automatic discovery requires recognizable CLI output; use the file picker for other forms. The Release page records the verified CPU/language packages and acceptance scope. Actual conversation restoration on Mac remains unverified.

## 0.2.15 — 2026-10-24

- **Fixed automatic Preview opening for generated PDFs and images.** Completed generation/save messages and delivered artifact links are recognized. Reading existing material or startup documents such as AGENTS.md and README no longer opens them automatically.
- **Automatic previews follow newly generated artifacts.** Manual selections, explicitly closed previews and active comparisons are retained. Links with spaces, Japanese completion messages and terminal file hyperlinks are supported.
- **Fixed unchanged paragraphs being highlighted as changes.** Insertions, deletions and reflow no longer mark every displaced element. Comparison checks text, specified CSS, reordered elements, SVG shapes/colors, long text and meaningful whitespace.
- **Fixed capturing a comparison baseline before the preview finished loading.** Refreshing during navigation waits for the newer revision. PDF highlighting requires matching displayed pages and zoom levels.
- **Markdown headings retain their formatting with one to three leading ASCII spaces.** That indentation alone no longer changes the rendered heading or produces a comparison difference.
- **Image viewer controls are omitted from comparison captures.** Hover and focus colors on the Fit button no longer appear as artifact differences.
- **Updated existing runtime dependencies for published security fixes.** Electron is now 42.11.18 and Zod is 4.6.7.
- **Fixed the yellow busy indicator remaining after task completion.** Cursor/title control updates no longer count as work, including split PTY sequences; child completion releases only that child's active turn.

Automatic discovery relies on CLI wording; use the file picker when an output is not recognized. Comparison uses the saved baseline and the current view, rather than all PDF pages or document semantics.

## 0.2.14 — 2026-10-19

- **CLI selection uses buttons and remembers your choice.** Pick Claude Code, Codex or PowerShell (Shell on Mac) with one click. New tabs, panes and app restarts retain the selection.
- **Added Cancel input and Ctrl+Shift+X.** Send Ctrl+C explicitly while keeping Copy mode enabled. This cancels pending input or interrupts work in progress. Use Command+Shift+X on Mac.
- **Added a Japanese Mac trial for Apple Silicon and Intel.** Command shortcuts, pane splits, copying and screenshot paste are supported. See [the trial guide](docs/MACOS_TRIAL.md) for installation and limitations.
- **Improved circled numbers followed by a space.** The glyph uses the existing two terminal cells without changing text, cursor position or copied content. Adjacent circled numbers retain their compact width.
- **Windows activity indicators can stay busy while subagents work silently.** Supported for standard Claude Code and independent Codex launches with hooks enabled and any required Codex trust review complete. Approval prompts take priority. Shared Codex, Mac and unavailable hooks retain terminal-output detection.
- **Direct Claude Code / Codex calls stay yellow while waiting for results.** Uses the same supported Windows hooks, tracks parallel tool calls separately, and releases them on completion or failure. Explicit input cancellation returns to output-based detection. Detached background work after the launching tool returns is not covered.
- **Added concrete README examples for screenshot requests and parallel work with the same or different AI CLIs.**

Includes the update-notice encoding fix published on October 16. This does not imply that every display issue or unexpected character in an AI CLI's own output is resolved.

## 0.2.13 — 2026-10-16

- **Codex sessions now automatically attach to the shared server when CLI remote control is already enabled.** Standard launches and pane restarts preserve the working directory. PCs without that existing opt-in keep their previous startup behavior. See `docs/CODEX_REMOTE.md` for setup.

## 0.2.12 — 2026-10-08

- **Fixed divider lines shifting on rows that contain emoji.** Emoji such as ⏳✅📌 are now measured as two cells wide, matching how Claude Code and Codex lay out the screen. Vertical dividers beside side panels and table borders now line up.
- **Fixed symbols such as ①②③, ◔◑◕ and → being squashed and unreadable.** These symbols now use glyphs designed to fit a single cell. Only the symbol range of Sarasa Term J (SIL Open Font License 1.1) is bundled; see THIRD-PARTY-NOTICES.md for the license.

## 0.2.11 — 2026-09-30

- **Fixed terminal links opening twice from one click.** Cockpit now handles link clicks without forwarding the same gesture to the CLI. Ordinary mouse input, dragging, and Shift text selection remain available.
- Includes the 0.2.10 Japanese IME, full-width space, and Ctrl+C copy setting fixes, along with the existing Codex duplicate-screenshot fix.

## 0.2.10 — 2026-09-30

- **Japanese input after cancellation:** fixed input stopping after cancelling IME composition. You can continue typing Japanese without switching to alphanumeric mode. Empty commit events now use the change in the input field to deliver committed text.
- **Full-width spaces:** fixed a path that sent the same space twice when pressing Space with IME enabled after a Japanese commit.
- **Ctrl+C copy setting:** moved to **Settings > KEYS**. Copy mode still does nothing when no text is selected, and your existing setting is retained.
- **Terminal links:** clicking an HTTP/HTTPS link opens it directly in the default browser.
- **Diagnostic logs:** new input diagnostics record lengths and types rather than typed text or CLI output fragments. Existing logs are unchanged.

Native IME comparisons and user trials on Windows ARM64 confirmed recovery from the input-stopping case. Automated regression tests cover Claude and Codex input, cancellation, full-width spaces, copy, and paste.

## 0.2.9 — 2026-09-25

- **Japanese input on Windows:** fixed cases where the IME composition appeared away from the input field or committed text did not reach the CLI. Native IME candidate selection, consecutive input, and input after switching tabs were checked with Claude and Codex.
- **Includes the 0.2.8 copy and paste fixes:** the Ctrl+C Interrupt / Copy toggle, the duplicate screenshot paste fix in Codex, and multiline paste remain available.

Validation on long sessions, heavy terminal output, and other Windows IME setups is ongoing.

## 0.2.8 — 2026-09-24

- **English edition:** separate English installers for Windows ARM64 and x64. The UI, help, tour, dialogs, and notifications are translated. Update downloads stay in the same language. There is no in-app language switch.
- **Recent sessions:** task names now take priority over folder names on the launcher cards.
- **Screenshot paste:** fixed an input path that could attach the same screenshot twice in Codex. Cockpit now intercepts Ctrl+V before it reaches the CLI, then pastes the image path once.
- **Command paste:** removed the same extra Ctrl+V input that preceded pasted text. Clipboard failures now show a message. A tester's broader report of command-paste failures still needs confirmation because the original steps are unknown.
- **Safer copying:** a title-bar button switches Ctrl+C between Interrupt and Copy. Copy mode never interrupts a CLI, even when nothing is selected, and the setting is saved.
- **Terminal links:** confirmed HTTP/HTTPS links open through the default browser, with a visible error if opening fails.

## Earlier releases

The English edition starts with 0.2.8. Earlier release history is available in the [Japanese changelog](https://github.com/quest-stack/ai-agent-cli-cockpit/blob/main/CHANGELOG.md).
