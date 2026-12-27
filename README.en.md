# AI Agent CLI Cockpit

[日本語](https://github.com/quest-stack/ai-agent-cli-cockpit/blob/main/README.md) · English

A desktop app that brings your Claude Code and Codex CLI sessions into one window, with tabs, split panes, and a preview beside your conversation.

**Free Windows editions (Japanese and English) and a Japanese-language Mac trial are available.**
[Download the latest release](https://github.com/quest-stack/ai-agent-cli-cockpit/releases/latest) ·
[Windows installation](#windows-editions) · [Mac installation](#mac-trial-japanese-only) · [Changelog](CHANGELOG.en.md)

### Try the document review workflow in 0.3.0

Double-click a file name in a reply to open it beside the conversation. Mark the area you want changed (alpha), check the destination session and send the request yourself. Compare the revised document with the saved view.

On Windows, installed desktop Office apps let you inspect Excel formulas, read Word text and tables, and view PowerPoint slides. Save supported edits as a new copy. PDF print view is optional. The Mac trial does not include Office preview.

[Watch five demos and read the implementation notes (Japanese)](https://llc-quest.com/blog/cli-cockpit-030-document-review) · [Release notes](https://github.com/quest-stack/ai-agent-cli-cockpit/releases/tag/v0.3.0)

Keep work on different projects separate, see which sessions need attention, and switch between them without hunting through terminal windows. Cockpit manages the workspace; you control the CLIs and their approvals.

## What you can do

| Task | How Cockpit helps |
| --- | --- |
| Work on several projects | Launch each CLI in its own folder and process |
| Keep tasks visible | Arrange sessions in tabs and split panes; use status dots and notifications to return to tasks needing attention |
| Show a screen to an AI | Paste a screenshot without saving and locating an attachment first |
| Review generated files | Open HTML, Markdown, images, PDF, MP4, or a localhost page beside the CLI |
| Review visual changes | Compare a saved baseline with the current result, with side-by-side pages and change highlighting |
| Check page sizes | Switch the web preview between desktop, tablet, and phone viewport sizes |
| Return to a workspace | Restore the tab layout, folders, and launch commands as new processes |

[Install](#download-and-install) · [Start a session](#start-a-session) · [Preview and comparison](#preview-and-visual-comparison) · [Shortcuts](#keyboard-shortcuts) · [Limitations](#known-limitations)

## When is Cockpit useful?

**Paste a screenshot and ask for a screen fix. Arrange Claude Code and Codex in one window.** Cockpit reduces the steps involved in working with several AI CLIs and reviewing their results.

Choose a folder and a CLI, then press the start button to begin working there. Split the window horizontally or vertically to see responses and progress without switching windows.

### Paste a screenshot and ask for a screen fix

Suppose a heading overlaps an image on your website. Open an AI session in that site's folder, then show it the part you want to fix.

1. Press Win + Shift + S to capture the affected area.
2. Click the AI's pane in Cockpit and press Ctrl + V.
3. Add a short request and send it.

On Mac, capture an area with **Control+Shift+Command+4**, then paste with **Command+V**.

> The heading overlaps the image as shown in this screenshot. Please adjust the spacing so the heading is readable without the overlap.

**You do not need to save the image first and then find a file to attach.** You can also show an error and ask the AI to investigate its cause. The screenshot shows both the location and the problem. After a change, use the [preview and comparison](#preview-and-visual-comparison) to review the result beside the conversation.

### Ask Claude Code and Codex the same question

For example, when drafting an announcement for an internal study session, open Claude Code on the left and Codex on the right. Send the same request to each:

> Suggest three short announcements for next week's internal study session. Use language that first-time participants can understand.

Read both responses side by side, then ask each AI follow-up questions: keep a promising opening, or request a shorter version.

Launching Claude Code and Codex from the same window and arranging them in the same tab is especially useful when you use both.

### Give the same AI two separate jobs

Using only Claude Code or only Codex is fine. Open two sessions of the same AI: turn meeting notes into minutes on the left while drafting a client email on the right.

While one session is working, check the other. Both remain visible, so you spend less time finding which window belongs to which job. Name the sessions “Minutes” and “Email draft” to make it easier to check where you are sending an instruction.

If a session asks for permission to change a file, use the status indicator or notification as a cue to return and respond.

### Use Cockpit alongside the official apps

Keep using the official apps for your usual conversations, and open Cockpit when you want to work with the Claude Code and Codex CLIs together. A CLI is the text-based version of an AI tool. Cockpit gives those CLIs a shared place to launch and manage separate tasks.

Start with one AI you already use, then split the window and add another task when needed. Install and sign in to Claude Code or Codex separately first.

## Download and install

For Codex shared-server startup in 0.2.13 and later, see [mobile access setup](docs/CODEX_REMOTE.md#english).

### Requirements

- Windows 11, ARM64 or x64; or the Mac trial on macOS 13 or later, Apple Silicon or Intel.
- The CLI you want to use, installed and working in PowerShell on Windows or Terminal on Mac. Check with `claude --version` or `codex --version`.

Cockpit does not bundle the AI CLIs or their subscriptions. Install and sign in to the CLI you want to use before starting it here; you do not need both. Packaged Cockpit includes its own Node.js runtime. Follow your chosen CLI's requirements if its installation needs a separate Node.js runtime. Building Cockpit from source requires Node.js 22.12.0 or later.


### Windows editions

Choose the English edition on the [Releases page](https://github.com/quest-stack/ai-agent-cli-cockpit/releases), then select the installer for your PC:

| Windows PC | English installer |
| --- | --- |
| Intel or AMD (x64) | `CLI-Cockpit-<version>-en-win-x64.exe` |
| ARM64 | `CLI-Cockpit-<version>-en-win-arm64.exe` |

Check **Settings → System → About → System type** if you are unsure. The Japanese edition is a separate download. There is no language switch inside the app.


Run the installer and follow the prompts. These installers are unsigned, so Windows SmartScreen may warn you. Only proceed if you trust the download's source. Compare its SHA-256 hash with the release checksums when available.

Windows checks for available updates after startup, but installation is manual. Close Cockpit, then run the newer installer for the **same language and CPU architecture**. Your saved workspace and settings are retained. The Japanese and English editions share the same application identity and settings; they are alternatives, not separate apps to run together.

See the [Code signing policy](docs/CODE_SIGNING_POLICY.md) for signing status
and the [Privacy policy](docs/PRIVACY.md) for data handling.

### Mac trial (Japanese only)

The trial targets **macOS 13 or later**, with separate Apple Silicon and Intel packages. There is no English Mac edition yet. Choose a file from the [latest release](https://github.com/quest-stack/ai-agent-cli-cockpit/releases/latest):

| Mac | DMG (usual installation) | ZIP (alternative) |
| --- | --- | --- |
| Apple Silicon (M-series) | `CLI-Cockpit-<version>-mac-trial-arm64.dmg` | `CLI-Cockpit-<version>-mac-trial-arm64.zip` |
| Intel | `CLI-Cockpit-<version>-mac-trial-x64.dmg` | `CLI-Cockpit-<version>-mac-trial-x64.zip` |

1. Check **Apple menu > About This Mac** for the chip or processor.
2. Open the DMG and drag CLI Cockpit to **Applications**. For a ZIP, extract it and move the app to Applications.
3. Make sure your chosen CLI runs in Terminal, then open Cockpit.

The trial is ad-hoc signed, **without Developer ID signing or Apple notarization**. Verify the source and the release's `SHA256SUMS.txt`. Only then use **System Settings > Privacy & Security** to allow this specific app if macOS blocks it. Do not disable system-wide protection.

Mac updates are manual replacements with a newer trial. The Mac app does not fetch or show the Windows update manifest. Automated tests run on Apple Silicon and Intel, but **human acceptance testing with real Japanese IME input and the actual AI services is still outstanding**. The [detailed trial guide](docs/MACOS_TRIAL.md) is in Japanese; installation and the essential Mac shortcuts are also covered here.

## Start a session

1. Choose **New Session**.
2. Select a project folder with **Browse**, enter its path, or choose a recent folder. Pin folders you use often.
3. Choose the **Claude Code**, **Codex**, or **PowerShell** button (Shell on Mac). Your selection is remembered for new tabs, panes and the next app launch.
4. For Claude Code or Codex, choose **Start a new session**, **Resume from history**, or **Continue the latest session** under **Session startup**. Each option explains what happens.
5. Optionally name the session after the task. The CLI name is used if you leave this blank.
6. Choose **Start Session** or press Enter.

Resume from history opens the CLI's history picker after launch. Continue the latest session resumes the selected folder's most recent session directly. Claude history reopens in Claude, and Codex history reopens in Codex.

Cards under Launch in a recent folder start a new session with the same folder and CLI. Their Resume from history button opens that folder's CLI history picker instead. Cockpit does not save the session ID selected in the picker. Custom-command history retains its original command.

Every session has its own process and working directory. The sidebar, tabs, and recent-session cards show the task name first and the folder name underneath or beside it. Double-click a session name in the sidebar to rename it.

Closing a running session or a tab containing running sessions asks for confirmation, including when a session is idle. Cancel or press Esc to keep working. Use ↻ beside an exited session to restart it with the same settings.

## Switch between Classic and New

In New, use **Ctrl+Shift+K** (⌘+Shift+K on Mac) to search sessions by name, AI, folder or short ID. Use the arrow keys and Enter to switch, or Esc to cancel. Times show how long Cockpit has observed the current status. The window title includes your session name, AI and short ID, which may be visible during screen sharing. Drag a tab or a sidebar session to reorder both lists. Split panes move together with their tab. A blue dot indicates an unseen change to waiting, error or idle after work. Select the corresponding pane to clear it. Focus mode hides the sidebar, session toolbar and tabs. It also collapses preview controls so you can read more of a document beside your conversation. Choose Show controls to switch or compare files. Toggle focus mode again to restore the normal layout.

Settings can also enable idle notifications while the bell is on. Idle is an estimate of completion. Click a notification to switch to its open session when no dialog is active. Reducing terminal scrollback immediately discards lines beyond the new 2,000-line limit. Copy important output first.

Double-click a file name in a reply to read it beside the conversation. If a numbered heading sits above a file path in parentheses, you can double-click the heading too.

Choose **Open files on screen** to find documents in the visible conversation. A single match in the work folder opens directly. If there are several, choose one from the list. If nothing matches, use the file picker.

For a file outside the work folder, such as an image in a temporary folder, double-click its full path or use **Open files on screen**. Check the location and select **Open file outside work folder**. These files never open automatically.

The plus menu lists the last eight closed documents for this tab until restart. Pin to pause automatic switching. Use the folder button to locate a local file. For web and text previews, use the search button, then Enter or Shift+Enter to navigate and Esc to close.


Open Settings (the gear icon) and select **Classic** or **New** under Interface.
Classic is the default. The selection is saved locally and switching keeps open terminals running.
New adds the Sessions panel, tab markers and a brief session label when you return.
If you switch back to Classic with a pinned tab, Sessions stays available so you can unpin it.

Both views support **Show Google CLIs**. Enable it to launch a separately installed
Antigravity CLI or Gemini CLI for one session. Google sessions stay stopped on restart. Resume the latest session in the selected folder or enter a full UUID to open a specific conversation. For the session list, start the CLI and type /resume.

## Tabs, panes, and search

Split a tab to keep multiple sessions visible. Use the pane's zoom button to temporarily show it alone; restore it to return to the original split sizes. Other sessions keep running while a pane is zoomed.

Search looks through the current scrollback of all open sessions. The workspace layout, session names, folders, and launch commands are saved locally. **Restoring a workspace starts new processes; it does not restore the old terminal output or conversation.** Use your CLI's own resume feature when you need to continue a conversation.

## Settings

Open the gear in the title bar to choose Interface, Notifications, Keys, AI & startup, or History & closing. Changes take effect immediately. Press Esc to close Settings.

Under **Interface**, adjust the default terminal text size from 10 to 24px. The default starts at 13px and is saved across restarts. In the new layout, right-click a session to change just that terminal while it is open. Click the number between A− and A+ to use the default again.

## What’s new

Choose **Try Sessions** in Release notes or in Sessions in the new layout. Pick **Review a quote** to practice pasting a draft, or **Analyze sales** to try queuing and cancelling a paste. You can also practice appending to another draft. The examples never reach your terminals. Press Esc to exit and discard the practice text.

Select **What’s new** in the title bar to see the latest changes. The button disappears once you open the notes. To read them again, select **Release notes** in Settings or Help (F1).

## Preview and visual comparison

Review generated files beside the conversation in the same work tab. Preview is shared by Claude Code, Codex, and PowerShell / Shell panes.

1. The first localhost URL or existing output file found in CLI output opens automatically. Once you explicitly close Preview, it stays closed until you open it again.
2. Choose **Candidates** to open local references from the CLI, including README files and UTF-8 TXT, CSV and TSV files. To browse for a file, choose **Preview** at the top right of the work tab.
3. Use **Choose a file**, **Open a site folder**, or **Enter a URL**. Once a target is open, use **+** to add more and switch between their tabs. You can also drop a file onto Preview.

For a static site, choose **Open a site folder** and select a folder containing `index.html`. Review its pages and shared assets before deployment, without starting a server. Page links open separate Preview tabs with their own updates, viewport controls and comparisons. Explicitly delivered site folders and `index.html` artifacts also use automatic discovery; dismissed previews stay closed. Apps requiring a development server still use that server's localhost URL.

| Target | Display and updates |
| --- | --- |
| HTML / localhost page | Display the page. Saved local HTML updates automatically; a development-server page follows that server's reload behavior |
| Markdown | Render the document and refresh when saved |
| PNG, JPEG, GIF, WebP, SVG | Display the image and refresh when saved |
| PDF | Use the page and zoom controls; choose **Show new version** after a file update |
| MP4 | Play, pause, and seek; choose **Show new version** after an update. Codec support determines playback |

For web targets, choose **Desktop**, **Tablet**, or **Phone**, or enter a width and height. These are viewport sizes, not device emulation; check device-specific behavior on a real device. At narrow window widths, use the **AI / Preview** switch. Hidden CLIs keep running.

For Web and Markdown, **Capture full page** copies an image including content below the viewport to the clipboard. Paste it into a terminal, or choose **Save PNG** to select a file destination. Capture retains the responsive width, input and scroll position. Pages over 32 megapixels or 32768 pixels on either side cannot be captured.

### Compare changes

HTML, localhost, and Markdown targets automatically save their first displayed state as a baseline. After editing, choose **Compare changes** to review the saved baseline and the current result side by side, with changed elements highlighted. Choose **Save baseline** to replace the baseline.

- **Full page** shows saved pages that can each be scrolled to review changes farther down. These are read-only snapshots. Test buttons, forms, and navigation in the normal preview, rather than the comparison.
- **Images** compares pixels in the visible area. Images and PDF use this mode too: choose **Save baseline** before editing. For PDF, compare the same page at the same zoom. Video comparison is not supported.
- HTML, localhost, and Markdown history keeps up to three versions per target, with a 100 MiB total comparison-data limit. It is temporary and removed on exit; it is not restored after restarting.

The Mac trial has Japanese controls: **プレビュー** (Preview), **ファイルを選ぶ** (Choose a file), **URLを指定** (Enter a URL), **基準を保存** (Save baseline), and **変更を比較** (Compare changes).

URL targets are limited to `localhost`, `127.0.0.1`, and `[::1]`. Only resources from the same local origin are allowed, so check pages using external APIs or CDNs in a normal browser too. Semantic document comparison is not supported.

Mark the visible area in Preview and add numbered instructions to a draft or paste them into an idle, empty terminal. Check the destination and send manually. The image path is temporary. Keep the tab open until the agent reads it. Compare the revised view with the marked image in the same tab. Optional local file history stores up to 60 references. Turning it off clears them.

On Windows, double-click a trusted .docx, .xlsx or .pptx and choose a view. The matching desktop Office app opens a temporary copy locally. Excel displays cells and formulas with simplified formatting (up to 32 visible sheets, 2,000 rows, 100 columns and 30,000 cells per sheet). Word shows body text and tables. PowerPoint shows slide images and text, up to 100 slides. Size limits may reduce these totals. Use Print view (PDF) for pagination and Excel ranges of up to 100 cells. Double-click Excel cells, Word text runs or text below PowerPoint slides and save a new copy. Reopen the copy to check calculations and layout. Closing discards unsaved edits. Open the original to edit formulas, dates or layout. Close PowerPoint before previewing slides. Protected files, macros, external links and files over 50 MiB are unsupported.

## Copy, paste, and multiline input

- Right-click a terminal to paste text or images. If text is selected, right-click copies it. Mouse-aware CLIs keep their clicks; use **Shift+right-click** for explicit paste. Right-clicking a link does not paste.
- **Ctrl+V** or **Ctrl+Shift+V** on Windows, or **Command+V** on Mac, pastes text or a screenshot. Images are saved as temporary PNG files and their paths are inserted into the CLI. The selected CLI must support image input.
- Dropping files onto a terminal inserts their paths.
- By default, **Ctrl+C interrupts the CLI**. Enable **Ctrl+C copies selected text** under **Settings > Keys** to change it. In Copy mode, Ctrl+C copies the selection; with nothing selected, it does nothing. This prevents accidental interruption, and your choice is saved.
- **Ctrl+Shift+C** copies selected text in either mode. On Mac, **Command+C** or **Command+Shift+C** copies; Control+C remains CLI input unless changed in Settings.
- **Ctrl+Shift+X** or the pane's **Cancel input** button sends Ctrl+C to the CLI while keeping Copy mode enabled. It cancels pending input or interrupts work in progress. On Mac, use **Command+Shift+X**.
- Normally, **Enter sends** and **Shift+Enter inserts a newline** in Claude Code and Codex. Enable **Enter inserts a newline** in Settings to reverse those two keys. This changes Cockpit's input handling, not your CLI configuration files.

Pasted text is passed through the terminal's bracketed-paste handling. How a multiline command is interpreted still depends on the receiving shell or CLI; review it before submitting.

## Status and notifications

| Dot | Meaning |
| --- | --- |
| Blue | Idle, ready for the next task |
| Yellow | Working |
| Red | Needs approval or attention |
| Gray | Exited |

These indicators are estimates. On Windows, standard Claude Code and independent Codex launches also track subagent and tool-call lifecycle hooks to remain yellow during quiet work. Direct calls from Claude Code to Codex, or the reverse, stay busy while the caller's tool waits for the result. Detached background work after that tool returns is not covered. If Codex asks to trust hooks, review them with its `/hooks` command. Cockpit does not bypass that review or change approval settings. Shared Codex, the Mac trial and unavailable hooks rely on terminal output, so quiet work can appear idle. The indicators do not approve requests or send responses. Use the bell icon to turn attention notifications on or off.

## Keyboard shortcuts

| Shortcut (Windows) | Action |
| --- | --- |
| Ctrl+Shift+T | New tab |
| Ctrl+Shift+W | Close the current tab |
| Ctrl+Shift+D | Split right |
| Ctrl+Shift+E | Split down |
| Ctrl+Shift+Enter | Zoom or restore the active pane |
| Ctrl+Tab / Ctrl+Shift+Tab | Next / previous tab |
| Alt+arrow keys | Focus an adjacent pane |
| Ctrl+Shift+F | Search all panes |
| Ctrl+V / Ctrl+Shift+V | Paste text or an image |
| Ctrl+C | Interrupt or copy, as selected in Settings > Keys |
| Ctrl+Shift+C | Copy selected text |
| Ctrl+Shift+X | Cancel pending input or interrupt work, retaining Copy mode |
| Shift+Enter | Insert a newline, unless swapped in Settings |
| Ctrl+Shift+R | Refresh the terminal display |
| F1 | Help and shortcuts |

**On Mac, use Command instead of Ctrl for app shortcuts.** For example, Command+Shift+D / E splits panes, Command+Shift+F searches, Command+Shift+Enter zooms a pane, and Command+Shift+R redraws. Paste with Command+V and copy with Command+C.

Tab switching remains **Control+Tab / Control+Shift+Tab**, and Option+arrow keys move between panes. Control+C interrupts the CLI unless changed to Copy mode; Shift+Enter inserts a newline. Help is F1, or fn+F1 depending on Mac settings.

## If the display glitches

Cockpit periodically redraws the display to attempt recovery from blank areas, missing glyphs, or misaligned borders; some rendering issues can persist. Press **Ctrl+Shift+R** on Windows or **Command+Shift+R** on Mac to redraw immediately. This sends no input to the CLI and does not restart its process.

GPU rendering falls back when needed. If an input or display problem persists, report the Cockpit version, CLI and version, the keys you pressed, and what you expected versus what happened. Do not include credentials or private project data in reports.

## Start sessions from incoming requests

This optional feature is **off by default**. In Settings, enable **Start sessions from incoming requests** and copy the inbox folder path. A JSON file placed there can start Claude Code or Codex. The inbox is `%APPDATA%\claude-cli-cockpit\inbox` on Windows and `~/Library/Application Support/claude-cli-cockpit/inbox/` on Mac:

```json
{
  "cwd": "C:\\work\\project",
  "cli": "codex",
  "title": "Review changes",
  "prompt": "Review the current changes and summarize your findings."
}
```

The folder must exist. Set `cli` to `claude` or `codex`; omitting it keeps the existing Claude Code default. Codex uses the same shared-server settings as a manual launch. The title and initial prompt are optional. Requests cannot supply an arbitrary executable or launch arguments. Use a `.json` filename. The request file is removed after processing.

Anyone who can write to the inbox can cause work to start on this PC. Cockpit does not open a network port for this feature. Arrange delivery yourself, and only enable it when that access is appropriate.

## Privacy and local storage

- Cockpit does not collect telemetry or upload session content. Settings and the workspace stay on this PC.
- Windows checks a release manifest on GitHub for available updates; the Mac trial skips this check. Downloads and links open in your browser when you choose them.
- Claude Code, Codex, and other commands you run retain their own network behavior, accounts, permissions, and data policies.
- Settings are stored in `%APPDATA%\claude-cli-cockpit` on Windows and `~/Library/Application Support/claude-cli-cockpit/` on Mac. These folder names are retained for compatibility. `session.json` holds the workspace; `preview.json` holds preview targets.
- Pasted images are written to the OS temporary folder. Treat them like the screenshots they contain.

Preview pages and comparison images are handled locally. Temporary comparison history is bounded and removed on exit. Localhost pages connect to the selected local server; third-party CLIs retain their own networking behavior.

The Windows update check sends ordinary HTTPS connection information to
GitHub. Local diagnostic logs may contain paths and limited character / output
details. See the full [Privacy policy](docs/PRIVACY.md), including third-party
service policies and local file retention.

## Known limitations

- Windows has Japanese and English editions; Mac has a Japanese-language trial. There is no Linux distribution. Use the package for your CPU architecture.
- The Mac trial lacks Developer ID signing and notarization. Human testing with real Japanese IME and actual AI services is still outstanding.
- Published versions through 0.2.15 retain compressed circled-number cases. The development fix uses bundled circular glyphs and shares sufficient trailing spaces to draw runs such as `①②　` at a larger size. Compact digit contours are also clearer. Terminal cells and copied text stay unchanged.
- Windows conversation restoration covers standard Claude Code/Codex launches whose conversation identity Cockpit has recorded. Older/unrecorded tabs use the CLI history picker first; custom commands run as stored. Independent Codex recording requires trusting the session hooks in the CLI. Actual provider restoration on Mac remains unverified.
- Display corruption can occur. Automatic redraw attempts recovery; it is not a guarantee. Use Ctrl+Shift+R on Windows or Command+Shift+R on Mac.
- Preview comparison uses read-only snapshots. It does not compare Word / Excel documents, document meaning, or video changes.
- The app's minimum supported window width is 760 px; it is not a mobile interface.
- Session status detection is approximate.
- IME and terminal rendering behavior may vary across CLI and Windows versions. Version 0.2.10 fixes input stopping after cancellation and duplicate full-width spaces. Native IME comparisons and user trials on Windows ARM64 confirmed recovery from the input-stopping case. Long sessions, heavy output, and other Windows IME setups still need validation.
- Restoring a workspace does not restore the previous process or terminal scrollback.
- Cockpit never makes approval decisions on a CLI's behalf.

## Development

Use Node.js 22.12.0 or later. The source is shared by Windows and the Mac trial.

```sh
npm ci
npm run typecheck
npm run lint
npm test
npm run build
npm run dev
```

Build both fixed-language editions without packaging:

```powershell
npm run build:editions
```

Build the four Windows installers (Japanese/English × ARM64/x64):

```powershell
npm run package:editions
```

For just one target, use `npm run package:editions -- --language=en --arch=x64`. Build outputs are isolated under `dist/editions/<language>`; installers are under `release/<version>/<language>`. Packaging requires the appropriate Electron/node-pty native binaries. No language-setting preference is stored in the workspace.

Build the Japanese Mac trial on a Mac matching the target architecture:

```sh
node scripts/build-macos-trial.mjs arm64
# Use x64 on an Intel Mac.
```

DMG / ZIP outputs are under `release/mac-trial/<arm64|x64>/`. The [Mac CI workflow](.github/workflows/macos-trial.yml) tests and packages both architectures.

## Code signing policy

SignPath Foundation integration is being prepared for Windows. Current Windows installers are
unsigned. The Mac trial is ad-hoc signed, without Developer ID signing or notarization. After acceptance, signing will use GitHub Actions artifacts and a
human approver. See the [Code signing policy](docs/CODE_SIGNING_POLICY.md) for
roles, release rules, and privacy information.

The [Windows build](.github/workflows/windows-build.yml) workflow builds both
languages for ARM64 and x64 and stores artifacts with SHA-256 checksums. It
does not sign installers or publish releases.

## License

[MIT](LICENSE). See [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) for dependency notices.

The bundled font files (`SarasaTermJ-Symbols-*.ttf`) are not MIT-licensed; they are distributed under the SIL Open Font License 1.1. See "Bundled fonts" in THIRD-PARTY-NOTICES.md.

## Bug reports and feature requests

Cockpit was built for our own work and is shared as-is. We welcome bug reports but cannot promise fixes or support. We generally do not accept feature requests. You are welcome to fork it under the MIT license.
