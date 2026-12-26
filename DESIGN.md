# Cockpit build and signing boundaries

## Incoming request CLI selection

The local inbox request accepts `cli: "claude" | "codex"`; omission defaults to
Claude Code for compatibility. Provider selection goes through the normal pane
startup, including the existing opt-in Codex shared server and conversation
observation. The inbox cannot specify an arbitrary executable, shell or launch
arguments. Invalid selectors are rejected before any tab is created. Existing
opt-in, cwd validation, size/rate limits and control-character rejection remain
in place. Initial prompt delivery requires output after the PTY has actually
written the CLI bootstrap command, followed by the existing quiet interval;
the parent shell's early prompt cannot satisfy this condition. Codex additionally
requires its live composer and idle footer, bounded to the bottom 200 current
screen rows; loading, update, trust and history-selection screens do not receive
the initial task. A quiet Codex loading interval is not readiness. This remains
screen recognition rather than a provider readiness protocol; unrecognized
screens time out visibly without sending the task. Other providers retain their
existing output-settle heuristic, which is not proof of completed login/trust.
A dismissed Codex update offer's known informational banner may remain above
an idle composer. It does not block delivery; an active update-choice menu or
an unrecognized update screen still does.
No new network listener is created by inbox
delivery. This selects the CLI only; it does not repair provider browser access.

## Native file and localhost previews

Claude's standalone `› [image] path (258.1KB)` deliveries are normalized as
explicit image links only when their complete byte-size terminator is present.
Home prefixes `~/` and `~\` expand in the main process before canonical path
validation. They still require a valid source CLI directory, and files outside
that directory or through escaping links remain rejected. Existing explicit
dismissal, incidental read-output and tab-ownership rules remain in force.

### Static site folders before deployment

Preview's **Open a site folder** picker grants a chosen directory containing
`index.html`. Cockpit serves it directly through its isolated custom protocol;
there is no helper server, listening port, package install, command execution or
deployment. Absolute site paths, directory/index routes, clean `.html` routes
and shared sibling assets resolve within that canonical root. Internal page
links, including `target=_blank`, open distinct named Preview targets so each
direction retains its own baseline and history. Root grants persist with targets
and are validated again on restore. Requested pages/assets participate in the
existing bounded change watcher; editing a direction reloads that direction.

Explicit CLI deliveries such as `Site: /project/output/` or
`サイト: ./output/` enter the existing artifact discovery/auto-open flow. A
delivered `index.html` grants its containing folder, or its immediate parent
when that parent also has an index within the source CLI directory. This handles
`d1/index.html` using `../images/` in a static gallery without widening access to
the entire workspace. Incidental directory mentions do not auto-open anything;
the existing ownership, pinning and dismissal rules remain in force.

All requests remain read-only and root-bounded; hidden paths, hidden aliases,
symlink escapes, remote requests, forms and new external windows remain blocked.
Folders requiring a framework dev server still use the existing localhost URL
flow. A directory without a static index is not executed or built automatically.
Windows ARM64 is the verified implementation target for this change; other
platform packages need their own verification.

Comparison capture temporarily pauses running document-timeline animations at
a deterministic phase (finite effects just before completion; infinite effects
at their start), then restores their times and running state even on failure.
Already paused/finished animations are left alone. Isolated script state never
appears in the page's namespace. Read-only comparison archives keep animations
paused, so pulse timing does not become an edited-element highlight. This does
not compare animation behavior over time or normalize arbitrary JavaScript timers.

The renderer now exposes previews through the existing right-hand layout when
the restricted native preview API is available. New work tabs start closed;
visibility, explicit dismissal, width and selection are remembered separately
from terminal state. The first detected localhost URL or verified artifact in
the active work tab opens an empty preview automatically. An explicit close is
remembered and prevents automatic reopening, including after reload. Existing
manually chosen or restored ordinary preview selections remain pinned against
generation messages and incidental references. A newly delivered artifact link
or explicit File label opens and selects a separate Preview tab, retaining the
previous target tab even when it was manually selected. While following automatic selections, generation/save
messages, standalone delivered artifact links, or explicit `File:` / `ファイル:`
delivery lines may select a file; incidental
file references and read-tool output remain manual candidates. The latest
verified generated artifact (including PDF and images) is shown; older artifacts
from the same batch remain candidates rather than replacing it in reverse order. Choosing or
closing a target pins the selection against passive generation output; an explicit-choice flag is kept per tab in
localStorage so requested context documents stay selected after reload until a new explicit delivery. Legacy
restored context documents without that flag remain available as tabs but may
yield to a newly generated artifact. Ordinary restored artifacts remain pinned against generation output.
Dismissal, inactive
tabs, comparison dialogs and the file chooser still prevent automatic display.
URL extraction waits for a complete token and a short quiet interval; ANSI
rendering and streamed ports cannot select a half-written URL. Automatic adds
are serialized so repeated CLI output cannot race to select multiple targets.
`preview.json` stores selected file/URL targets by work-tab ID. Closing a work
tab clears its preview targets without changing CLI preferences, including tabs
closed before their first debounced workspace save. The main-process workspace
save also clears previews for explicitly removed previously saved tabs. Startup
loads previews only for tabs still in the persisted workspace and rewrites any
orphaned preview records; closed tabs must not exhaust the 32-tab preview limit.
New tabs not yet persisted are not pruned during unrelated workspace saves.
No new package
dependency, workspace-schema migration, port scanner or CLI hook is required.

`PreviewManager` owns sandboxed `WebContentsView` instances with no preload or
Node integration. All terminal IPC checks the exact main-window WebContents,
top frame and expected document URL. General preview pages have a separate
in-memory session; only the built-in PDF viewer uses a dedicated persistent
partition because Electron 42 blocks its extension modules in in-memory
partitions. PDF uses an immutable temporary file with an exact URL grant, not
unrestricted file access. Neither partition shares the terminal renderer's API.

Local HTML and its relative assets are limited to the selected file's real
parent folder, with extension, traversal, hidden-file and symlink checks.
Markdown escapes raw HTML; SVG is displayed as an image. Remote assets are
blocked. HTTP(S) and WebSocket requests for a localhost preview stay on that
target's exact loopback origin; redirects, popups and arbitrary file navigation
are denied. Permissions remain denied except fullscreen for the active preview.

Selected files and actually requested assets are polled without scanning the
project tree. Two matching change observations precede updates. HTML/Markdown/
images update while visible; closed views retain an update flag until reopened.
When a static text or image preview is hidden, retain at most the two most
recent hidden readers for 60 seconds. Reuse the file cache, target and scroll
state on return. Keep active views, HTML forms, localhost, PDF and video views
intact. Reuse the existing poll cycle and skip eviction during captures.
PDF/MP4 require explicit application. Files are copied to immutable temporary
versions so the original can be regenerated; two recent versions are retained
and older unlocked cache files are removed. Videos pause and mute when hidden,
retain position on explicit replacement, and never automatically resume.

Initial limits are 20 targets per work tab, 10 MiB for HTML/Markdown, 100 MiB for
images and 512 MiB for PDF/MP4. Markdown supports headings, lists, tables, code,
emphasis and safe relative image/link syntax; it is not a full Markdown dialect.
PDF tab switching preserves the existing viewer; applying a new PDF does not yet
restore the viewer's page/zoom. Native Mac and packaged-app checks remain release
gates, separate from the Windows source-app verification.

`node scripts/run-preview-trial.mjs` launches the built native app with a new
temporary profile, no scan roots and no CLI sessions. It does not reuse or
modify the installed application's settings. See [scope](docs/PREVIEW_SCOPE.md).

### Responsive website checks

HTML and localhost targets offer Auto, Desktop (1440 x 900), Tablet
(768 x 1024), Phone (390 x 844), custom dimensions and orientation swapping.
Auto uses the pane's actual viewport. Fixed sizes keep the requested CSS
viewport and scale the presentation down to fit both dimensions without
enlarging it. Chromium's [device emulation API](https://www.electronjs.org/docs/latest/api/web-contents#contentsenabledeviceemulationparameters)
sets the view size and presentation scale; changing sizes does not reload the
document, and normal mouse input is mapped through the scaled view. Fullscreen
temporarily disables emulation and restores it on exit.

Sizes are bounded to integer 240..3840 CSS pixels in both dimensions and checked
at the IPC boundary. Target-specific sizes use a separately validated localStorage
record per work tab; existing preview targets and workspace settings need no
migration. Only web targets can enable emulation, so PDF, image and video controls
retain their original behavior. This checks Chromium viewport layouts, not
Safari rendering, touch behavior, mobile user agents or physical device metrics.

### Artifact discovery and visual comparison

Web and Markdown also expose a separate full-page PNG export: one click copies
the image to the clipboard, or an OS Save dialog chooses its destination. The
renderer supplies only a validated target ID and destination enum. The main
process requires the selected, ready target in the same work tab. Capture shares
a lock with comparison capture, never disconnects an existing debugger, and owns
and releases its temporary CDP attachment with a five-second deadline.

Capture mirrors the current CSS viewport and DPR into CDP before rendering;
Chromium's screenshot restoration would otherwise discard Electron's responsive
emulation and render at the scaled native pane width. Electron's current view
settings are reapplied after rendering and detach, including late timeout results.
Tests check full-page pixels and the retained viewport, input and scroll state at
normal and 2x DPI. Geometry/revision changes abort output. Limits are 32 million
pixels, 32768 per side and 24 MiB encoded PNG. Save writes an exclusive temporary
sibling and renames to the OS-selected path, cleaning up on failure. Cancel leaves
files and clipboard alone. No automatic capture, network upload or desktop-wide
capture is involved.
An actual Windows overwrite failure was traced to `rename` returning `EPERM`
after successful capture with an unchanged revision. Windows `EPERM`, `EACCES`
and `EBUSY` replacements receive at most five retries (775 ms total backoff),
rechecking the selected revision before every attempt. Persistent refusal leaves
the destination intact and removes only the owned temporary file; no unlink of
the existing destination or fallback non-atomic overwrite is used.

HTML, localhost and Markdown comparisons now default to two saved, scrollable
complete pages. Electron's [MHTML save API](https://www.electronjs.org/docs/latest/api/web-contents#contentssavepagefullpath-savetype)
keeps loaded document resources with the old version. These are saved documents,
not two running application instances: archive scripts are not executed and
navigation, popups, downloads, permissions and network access are blocked.
The terminal API is never exposed to either archive view.

Automatic CLI-output discovery excludes project instructions and housekeeping
documents by case-insensitive filename: AGENTS (including .override), CLAUDE
(including .local), DESIGN, README (including language editions), SKILL,
CURRENT_STATUS and HANDOFF files. This filter runs before the extraction limit
and again at main-process resolution, so startup instructions cannot consume the
artifact candidate budget or trigger a missing-artifact warning. Normal generated
Markdown remains eligible. Explicit file/URL selection and existing saved targets
retain their behavior; reading instructions does not prevent manually previewing
them. Discovery does not infer file purpose from the document body or scan folders.

Explicit delivery labels preserve an entire unquoted path rather than splitting
at spaces. Up to four adjacent output lines may form that path; actual spaces
are retained and none are guessed. Blank lines, list items and new read/output
blocks stop continuation. ANSI styling and streamed chunks retain this behavior.
Only an existing supported file under the source session's canonical directory
can open; relative paths never fall back to Cockpit's own directory. Incomplete,
outside, hidden or symlink-escaped paths keep the existing discovery boundaries.

Standalone CLI-rendered links of the form `label (path)` and OSC 8 link labels
may wrap across output lines. Recognition preserves the link destination, strips
only repeated paragraph indentation from wrapped destinations, and never guesses
missing spaces. Explicit deliveries and ordinary generation messages retain
distinct local flags: the former may select a new target while a document is
pinned; the latter cannot. Read output, remote URLs and context documents remain
excluded. Explicit dismissal, inactive work tabs, the chooser and comparison
still prevent automatic display. A successful new add clears an earlier add error.
When relative and absolute output paths resolve to one canonical file, discovery
retains all validated labels in the bounded candidate. Delivery flags from any
of those labels survive deduplication; an earlier read reference cannot downgrade
a later explicit terminal hyperlink to a manual-only candidate.

Submitted input from Cockpit may explicitly request checking, editing or displaying
a named context document. A bounded local input recognizer handles common Japanese
and English requests, quoted paths, paste framing and multiline submission. It
does not inspect CLI output for user intent. Negative requests, cancelled input and
cursor edits that cannot be reconstructed do not trigger a preview. Partial input
is held only in memory (4096 characters per session, at most 128 sessions) and is
cleared on submission or session exit; this recognizer does not log, persist or
send it to AI. The CLI's existing input delivery is unchanged.
Up to 16 opening requests are queued. The same session-cwd, realpath, hidden-file
and symlink checks apply before opening an existing requested document. It becomes
selected and can reopen a dismissed preview only in the active work tab. This
explicit opening does not remove the default startup exclusion or change normal
artifact discovery. Input submitted outside Cockpit, such as another shared-server
client, is not observed; manual file selection remains available. This is a local
heuristic, not a general natural-language understanding feature.

The first successful presentation of HTML, localhost or Markdown automatically
saves a comparison baseline after the native load/presentation finishes. The UI
identifies the automatic save. Later file reloads, in-place development-server
updates, resizing and reopening the preview keep that baseline. The comparison
button is then available without a manual baseline step; it does not open a
dialog automatically or infer a code-edit boundary from live DOM changes.
The user can replace the baseline with Save baseline. Baselines last for this
renderer session; app reload/restart establishes a new initial baseline.
Transient initial capture failures receive two bounded retries while the same
target is active. Automatic saves use the same ownership and isolation checks.

Markdown link destinations decode URL escapes, angle-bracket paths and local
file URLs before the existing cwd/realpath checks. Remote URLs and file hosts
receive no new grants. Raw quoted filesystem paths retain literal percent signs.
Completed OSC 8 hyperlinks retain their local destination even when the visible
label is only "View PDF". Generation progress and echoed shell commands do not
select artifacts. Japanese completion messages include writing/exporting files.

The pages use two isolated WebContentsViews at matching widths. They can be
scrolled independently. Text and selected computed styles including SVG
stroke/fill are matched by tag and signature occurrence, independently of sibling
indices. Each side's own selectors locate its changed elements. Absolute
coordinates and rendered dimensions are excluded, so inserted paragraphs,
wrapping and downstream reflow do not turn unchanged content into differences.
CSS Typed OM retains declared sizing and offsets (including auto/percent values)
instead of resolving ordinary flow boxes to used pixel dimensions. Actual CSS
width/height/offset changes are therefore marked without flagging all displaced
siblings. A longest ordered sequence of equal elements detects reorders while
keeping insertions and deletions local. This is an
element comparison, not a semantic document diff. Analysis is bounded to 5,000
elements. ASCII whitespace collapses only in normal rendered text; preformatted
spacing, line breaks, Japanese full-width spaces and non-breaking spaces remain
part of the comparison. Highlighting is limited to 500 selectors
per side. An unchanged image URL with replaced pixels may require Images mode.
Full direct text and SVG geometry attributes are hashed in the main process;
long paragraphs are not compared by a truncated prefix. DOM markup remains
limited to 10,485,760 characters and the UTF-8 metadata strings to 32 MiB total.
Archives are limited to 32 MiB each. Initial automatic capture, Save baseline
and Compare changes record up to three distinct versions per target. Ordinary
file saves and DOM updates do not create continuous background history. A
100 MiB per-instance history budget includes MHTML and PNG data; oldest versions
across targets are evicted when necessary. If the original baseline has been
evicted, comparison uses the most recent retained earlier version. If no older
complete page remains, the existing image fallback is used. Identical
archives/element metadata reuse the existing version: generated MIME dates,
boundaries and Blink resource IDs do not create duplicates. Changed embedded
resources still participate in the fingerprint. Deduplication also requires the
same capture viewport, scroll position and raster dimensions, so an unchanged
archive cannot substitute a screenshot from different display conditions.

Only the selected pair's PNGs are read into the comparison UI. Archive views are
created for the chosen two versions and destroyed when hidden, closed or changed.
Left/right selectors expose only version numbers and capture times. This is
temporary visual review within the running app, with no code diff, restore,
permanent version library, export, Git storage or external upload.

Preview caches live under the dedicated OS-temporary `cli-cockpit-preview-v1`
root. Each instance directory has a validated PID/nonce ownership marker.
Startup removes only known generated files from marked, dead instances; live
processes, unmarked legacy caches, unknown files and symlinks are preserved.
Normal disposal also attempts exact-file cleanup, and a later startup retries
crash/locked-file remnants. No recursive or broad temporary-folder deletion is
used. The history budget covers comparison data, not the live PDF/video caches.

Images mode retains the previous pixel comparison for all supported kinds.
For web captures, comparison temporarily restores the baseline CSS viewport so
changing the preview preset does not disable highlighting. Closing comparison
restores the user's selected preview size. PDF and images retain their prior
display-condition checks. If a full page cannot be saved, the UI explicitly
identifies the image fallback.

CLI text is parsed for a bounded list of supported artifact paths. Discovery
IPC checks tab/session ownership against the saved workspace and resolves only
from that session's recorded launch cwd. Existing files inside the real cwd are
returned as candidates; unsupported source extensions, hidden files and symlink
escapes are excluded. Only manual screen discovery may also offer an existing
absolute local file outside the cwd. Show its canonical path for explicit selection
before adding it, even for one result. Do not infer an external site root or put
it into automatic delivery. Unknown cwd and missing files lead to the manual
picker. No filesystem scan, output logging or cwd guess is added.
The first verified artifact may fill an empty preview automatically; later
candidates remain selectable. Runtime directory changes inside a CLI are not observed.

Capture IPC accepts only the active target in its owning work tab, excludes
video, bounds scroll requests, and waits for paint with a timeout. It captures
the isolated guest view itself, not the terminal or desktop. PNGs are limited
to 1600 pixels on either side and 12 MiB, returned only to the trusted main
renderer. The current baseline and comparison are held in renderer memory;
historical PNGs stay in the bounded temporary store until selected or evicted.
Capture controls remain disabled until the selected revision finishes native
presentation. PDF capture waits within a bounded deadline for the built-in
viewer frame and completed load; an incomplete PDF cannot become a baseline.
Ready PDFs with unavailable page/zoom metadata retain side-by-side review with
highlighting disabled.
Concurrent presentations share the navigation operation. A refresh during that
operation queues the newer revision before any joined caller reports success;
an older response cannot be stamped with the newer revision number.
Image presentation also waits for decoding, and failed/undecodable images are
unavailable for baseline capture. Pixel-oracle geometry is measured only after
the same ready state that enables the user-facing capture button.
Failed previews retain their error through passive bounds/presentation updates;
only an explicit refresh or a newly prepared source clears it for another load.
Image decoding failures are `unsupported`, distinct from missing source files:
the file watcher's existence check must not clear a format/decoding failure.
Image captures omit the native viewer's Fit control using temporary visibility
CSS that preserves layout and is removed in finally. Hover/focus color changes
in that control must not become artifact differences; actual image pixels remain
subject to the unchanged comparison thresholds and independent patch oracle.
Markdown ATX headings accept zero to three leading ASCII spaces, so inserting
one leading space does not change the heading into a paragraph or create a diff.
This follows [CommonMark heading indentation](https://spec.commonmark.org/0.31.2/#atx-headings)
without stripping meaningful indentation inside fenced code.
The native comparison dialog hides the live guest and makes the rest of the
renderer inert. Pixel captures remain in memory. The complete-page mode uses
the temporary archives described above. No AI, external upload, user-facing
disk export or dependency is involved.

RGBA differences above a small raster-noise threshold are grouped into nearby
16-pixel regions. Highlighting is available only when CSS viewport and root
scroll positions match; differently sized images can still be reviewed side
by side. The built-in PDF viewer's page/zoom are checked when available, and its
toolbar is excluded from highlighting. This uses the [Chromium viewer toolbar](https://chromium.googlesource.com/chromium/src.git/+/HEAD/chrome/browser/resources/pdf/pdf_viewer.html)
in the restricted extension frame. Missing or mismatched PDF page/zoom disables
highlighting and retains side-by-side review; navigation remains user-controlled.
Images mode compares the visible area, not the full document or semantic text.
Word text comparison is a separate requested follow-up.

## Retained browser-only UI trial

The next preview scope covers local HTML / development pages, Markdown, images,
PDF and MP4 video. The proposed UI adds a right-hand preview within each work
tab, with its own target tabs and a narrow-window AI / Preview switch. These
previews start closed for new work tabs and remember explicit visibility choices.
The native implementation opens on the first discovered artifact, but never
reopens after the user explicitly closes it. The browser-only sample retains
manual opening. Preview is shared by
Claude Code and Codex (including shared-server connections); PowerShell / Shell
also retains a manual entry point. The earlier fixed-sample browser UI trial
is still available through `node scripts/preview-prototype.mjs`
at `http://127.0.0.1:4174/?preview=prototype`. It is explicitly disabled whenever
the Electron preload API exists; native applications use the real file/URL
panel described above. The trial uses fixed, fictional sample targets and a separate browser
storage namespace; it never launches a real AI or reads generated user files.
The dev script generates its two-page PDF and H.264/AAC MP4 in an OS temporary
directory, serves only those two fixed sample endpoints, and supports video
range requests. MP4 fixture generation uses an optional existing local ffmpeg;
it installs no dependencies. HTML/Markdown/image samples are trusted React/SVG
content, not untrusted document renderers. See
[preview scope and interaction design](docs/PREVIEW_SCOPE.md), including update
rules, video playback, isolated rendering and open implementation questions.

## Launcher preference and explicit input cancellation

The resume picker is labelled "choose from history and resume"; it is not an
exact recorded-conversation shortcut. In Codex's full-screen history picker,
Enter/Shift+Enter confirm a selection even when Enter inserts newlines in the
composer. Detection uses three live-screen landmarks (header, filter/status,
footer actions) from bounded first/last rows. It never reads scrollback/logs.
IME commit suppression runs first; Ctrl/Alt/Meta combinations retain their own
behavior. Once the picker disappears, the configured composer mapping applies
again. No conversation selection is automated and no latest thread is guessed.

Claude Code and Codex launchers offer new, history-picker and latest modes.
The selected provider owns the history: Claude uses `--resume` / `--continue`,
Codex uses `resume` / `resume --last`. The latter is scoped to the chosen cwd
with explicit `--cd`, including when the existing opt-in shared daemon is used.
Known invocation strings retain base-CLI labels, newline handling and independent
Windows lifecycle hooks. No provider history is parsed, copied or converted by
Cockpit. CLI choice remains persisted separately from the launcher's local mode.
The launcher labels the options as a new session, resume from history, or
continuing the most recent session. All three descriptions remain visible, with
accessible radio names and descriptions. Recent rows separate starting
a new session from opening the CLI's resume picker; a saved resume/continue
command cannot accidentally turn their new-session action into a history resume.
An observed provider ID enables a separate direct resume action. An open
conversation with the same provider and ID is focused without spawning a CLI.
The folder, provider and title only group rows for display. They never establish
conversation identity. Codex's full and compact history pickers both use Enter
to confirm, including when the terminal normally maps Enter to a newline.
Custom commands retain their exact invocation. Provider UUIDs are now stored per
Cockpit session, separately from the command/cwd. Startup resumes that exact UUID;
legacy sessions without an identity open the CLI picker instead of guessing the
latest thread in the folder.
Both absent and explicit null identities use the picker during restoration;
null must not silently turn startup into a new conversation. The sidebar restart
action also carries the saved identity and restore intent. Explicit new sessions
are launched through the launcher without restore intent. Provider acceptance
tests create their initial conversations through that real launcher rather than
seeding null identities as a shortcut to fresh startup.

Claude parent SessionStart/UserPromptSubmit hooks
record its current conversation. Independent Codex uses the existing trusted
hooks. Shared Codex observes only successful own-client thread RPC responses via
a pane-scoped authenticated loopback relay to its existing control socket.
Temporary (`ephemeral`) forks are excluded; actual TUI warm-up forks have no
rollout and cannot survive client exit. The relay forwards the original bytes,
does not start turns or change approvals, and records no prompts, output or
account credentials. Its per-pane capability is passed only through the TUI's
environment, rejected for browser origins, and never forwarded upstream.
Up to four authenticated TUI connections may overlap within that pane: the real
Codex history picker retains its connection while opening the selected thread.
The relay does not create additional clients or issue RPC on their behalf.
Observation is bounded and independent of transport forwarding. Backend identity
observations survive stale renderer saves; shutdown flushes them before exit.
Actual provider acceptance is opt-in and uses owned temporary conversations.

The PTY preserves `CLAUDE_CONFIG_DIR`: this user-selected settings/history root
must not be treated as inherited parent-session metadata. The exact exception
retains the existing filtering of session IDs and parent credentials. Real-PTY
fixtures check both resume and continue, with private synthetic configuration
and no user-profile or provider-account changes. See Claude's
[configuration directory reference](https://code.claude.com/docs/en/claude-directory).

Terminal right-click shares the keyboard's image-aware clipboard path. A selection
is copied and cleared only after successful copy. Unmodified clicks in mouse-aware
TUIs pass through; Shift requests explicit clipboard handling. Link context clicks
are excluded, and capture listeners follow terminal reattachment/disposal.

Preview button resets and hover styles are scoped to the preview toolbar and
region. The shared workspace also contains CLI controls; styling its descendant
buttons would override the launcher's primary action and other CLI buttons.

The launcher's three native radio controls are styled as buttons. Selection is
controlled by the existing persisted `settings.defaultCommand`; every launcher,
new tab and split reads that same value. Reopening a standard recent CLI updates
it too. Remote requests and restored sessions retain their own commands and do
not change the user's selection. Legacy PowerShell/Shell values are normalized
for the host platform without changing the workspace schema.

The project field may hydrate from recent projects when startup data first
arrives. Typing, choosing a project or browsing for a folder marks the field as
edited. After that, clearing it remains an explicit empty value across CLI
selection changes and rescans; history must not refill it while Backspace is
held. An empty field keeps Start Session disabled. This state is local to each
launcher and does not change saved history or the initial default on reopening.

The pane's Cancel input button and Control+Shift+X (Command+Shift+X on Mac)
send exactly one ETX byte through the existing PTY input IPC. Key repeats and
IME composition do not trigger additional cancellation. The CLI decides how
to handle ETX: pending input may be cancelled and running work interrupted.
The existing Ctrl+C copy preference remains in effect. No process is killed
or restarted by this control, and it is disabled for closed/error sessions.

## macOS trial

The Mac trial reuses the renderer, workspace format and Electron IPC boundary.
`shell-launch.ts` selects an interactive login zsh/bash and adds common local
CLI locations for Finder/Dock launches. POSIX bootstrap commands preserve the
pane directory and Codex's existing opt-in behavior; Windows retains PowerShell,
UTF-8 initialization and ConPTY settings. No shell profiles or CLI settings change.
The legacy `powershell` workspace command remains readable; Mac launchers offer
`shell` for an empty terminal instead.

The sandboxed preload exposes only the host platform alongside the existing
restricted API. Mac app shortcuts use Command; Control+C remains terminal input
unless the existing user setting explicitly changes it, and Control+Tab stays
Control+Tab because Command+Tab belongs to macOS. Native Edit-menu clipboard
events and keyboard paste converge on one image-aware paste path. POSIX dropped
paths are single-quoted, including literal shell metacharacters.

Mac windows reserve room for native traffic lights and provide native app/edit/
window menus. As on Windows, closing the last window quits the app and its CLIs.
Mac trials skip the Windows-only public update manifest entirely. The Windows
release, version, manifest, app-data location and dependencies are unchanged.

`macos-trial.yml` runs on native Apple Silicon and Intel GitHub runners. It checks
types/lint/unit tests, rebuilds node-pty for Electron, tests real shell startup,
Command+V/native-menu image paste, pane restoration and opted-in Codex bootstrap,
then packages and repeats those checks in the packaged app. `build-macos-trial.mjs`
generates an ICNS icon from the committed ICO and builds Japanese DMG/ZIP packages
with `--publish never`. They use ad-hoc signing, without Developer ID credentials
or notarization. `collect-macos-trial.mjs` collects only packages, user guidance,
license/privacy documents, checksums and source metadata into CI artifacts.
There is no automatic GitHub release, signing-secret addition or public update.
The trial must still be checked with real Japanese IME and the actual AI CLIs on
the recipient's Mac; stub tests do not claim to cover those providers' behavior.

The native-preview suite also runs on both Mac architectures, before packaging
and against the packaged Japanese app through `COCKPIT_PACKAGED_EXECUTABLE`.
It checks the actual preview guest, sandbox boundaries, automatic baseline,
saved-page scrolling, element/SVG highlighting, bounded history and cleanup.
FFmpeg must be available so the unsupported-codec fixture is not silently skipped.
Windows CI includes the same source and packaged-app preview suite. These jobs
use the existing standard hosted runners; they do not publish a Release or
change billing settings. A configured job is not evidence that it has passed.

## Terminal shutdown

A pending Windows PTY close can outlive the native process. Ignore late input
and layout messages once shutdown starts. Cancel queued redraws and only redraw
the same terminal instance. A resize failure during natural exit is logged
locally without throwing through the one-way Electron IPC handler.

## Session navigation and local recovery

In New, the sidebar follows the saved tab order. Dragging a session moves its whole tab and keeps the active pane and split layout intact. Unattached sessions remain accessible at the end.

Quick switching uses the existing session ID and pane selection path. Ctrl+K
remains available to the CLI. Notifications carry an ID, never terminal input.
Do not recreate a closed tab on notification clicks. Unread badges reflect
status transitions, not transcript analysis. The elapsed-time timer runs only
while the quick switcher is open. Short scrollback is opt-in and truncates
existing history. Diagnostic clipboard summaries use an allowlist of aggregate
counts and availability flags.

Terminal file links use the project-scoped discovery check on click. Local
folder reveal accepts an existing preview ID only. Search runs in the active
guest. Recent closed items stay in memory for the lifetime of that tab.
A stale process marker is advisory. Only validated workspace snapshots can
be recovered. Both previous and pre-update fallbacks disable automatic session
execution and the remote inbox.

## Windows build

The standard and language-edition builds share the dependency filters in
`package.json`. Vite bundles the renderer imports. Keep the original dependencies
in the license inventory, but omit their duplicate renderer packages from ASAR.
The main process uses Zod's CommonJS entry and node-pty's upstream prebuild
for the target architecture, including its matching ConPTY files. When updating
these dependencies, verify both packaged PTY startup and Preview. Windows ships
Japanese and US/UK English Chromium UI resources. Other system locales may use
English for Chromium controls. Keep ICU data, graphics fallbacks and notices.

`.github/workflows/windows-build.yml` builds Japanese and English installers
on GitHub-hosted x64 and ARM64 Windows runners. Each target uses native Node.js
and the committed dependency lockfile, including node-pty's upstream Windows
prebuilds. Type checks, lint, unit tests, and the existing PowerShell / language
edition E2E checks must pass before collecting artifacts.
Shared Codex startup is tested through the real PowerShell PTY and again in the
packaged application on each native architecture before uploading installers.
Electron 42's lazy runtime download is performed in a separate setup step
before timed Playwright tests. The test timeout remains unchanged.
Edition packaging explicitly passes `--publish never` to electron-builder so
main-branch CI cannot trigger its implicit GitHub release publishing.

`scripts/collect-ci-artifacts.mjs` accepts only the runner's native Windows
architecture. It collects exactly the two expected installer names, checks
their executable headers, and writes SHA-256 checksums and source / run metadata.
Outputs are under the ignored `release/ci/<architecture>` directory. GitHub's
artifact ID and origin metadata, rather than the JSON file alone, will be the
source of SignPath provenance verification.

The workflow has read-only repository permissions, no persisted checkout
credentials, no signing secrets, and no release-publishing step. GitHub Actions
files use pinned upstream commits. Artifact retention is 14 days.

## SignPath preparation

The public policy documents clearly identify the current unsigned state.
Both language-edition packages include the policy and privacy documents under
`resources/docs`, so the bundled README's relative links have local targets.
Foundation acceptance and installation of its GitHub App are separate account
operations. Production signing will be added after onboarding, with explicit
human approval and verification of signed outputs. Signed hashes differ from
the unsigned build hashes and must be calculated after signing.

The NSIS installer includes upstream Electron / node-pty binaries. Signing the
outer installer does not also sign its payload or uninstaller. Confirm the
required signing phases and artifact configuration with SignPath before the
first production signed release.

## Privacy

The policy documents the existing automatic GitHub update request accurately;
it does not claim that all network access is user-initiated. Session content and
diagnostics are not automatically uploaded to the maintainer. Third-party CLI
processes have their own network behavior and data policies.

Signing preparation does not change saved settings, dependency versions,
the update manifest, or existing releases.

## Circled-number rendering

Unconfirmed IME text has its own DOM composition view, independent from the
committed terminal buffer. It wraps each circled number in a two-cell inline
box; CSS generated content selects the same large variation glyph at 1.2 times
the normal size. DOM textContent, textarea values and PTY commits keep the exact
original characters. Natural-width measurement uses the same decorated DOM and
metrics, preserving wrapping, overlay placement and cancellation. Tests inspect
unconfirmed glyph ink before committing and verify exact-once commit/no cancel
output in DOM/WebGL at normal and doubled display scale. Chromium composition
events on actual Codex are checked separately; Windows candidate-window UI is
not driven by these isolated tests.

The Codex composer additionally mirrors circle-containing rows within its
colored input block, including indented continuation rows and rows other than
the current cursor row. Discovery is bounded to 32 visible rows with the same
non-default background and a recognized prompt. Display-only boundaries expand
each circle to two cells, including adjacent numbers without trailing blanks,
at 1.2 times the configured font size (capped at the native row height).
The buffer, copied text and PTY bytes stay unchanged. Mouse selection/reporting
maps back to logical columns; the caret and IME helpers follow visual columns.
The mirror is aria-hidden and does not intercept input. Rows keep their original
height and bounds. Full prose rows fit by scaling ordinary glyphs horizontally,
never below 80%; exceptionally dense symbol rows retain native rendering rather
than overlapping neighboring rows. Mouse mapping uses each row's boundaries;
caret and IME adjustments apply only when the current row is mirrored. Private
xterm mouse/render APIs are guarded and restored on disposal.
Regression tests cover both DOM and WebGL rendering, cursor visibility, logical
DSR reports, mouse selection/copy and Japanese composition. Actual Codex draft
editing is checked separately without submitting prompts.

After renderer changes, fitting rechecks cell metrics for at most two additional
passes before reporting PTY dimensions. WebGL can update cell height during the
first resize; retaining the earlier row count would place the bottom composer
outside its host. Actual-provider checks assert that input symbols are inside
the visible host, rather than accepting only the presence of a mirror element.
Terminal padding belongs to `.xterm`, not its `.terminal-host` parent:
FitAddon subtracts the terminal's own padding from the parent's dimensions.
Putting padding on the parent overestimates the usable row/column count and
clips the bottom composer at particular font metrics.

A circled number followed by an explicit ASCII/fullwidth blank can be drawn
within its existing two/three cells. xterm 6.0.0 normally refuses to join across
SGR foreground/bold changes. A guarded adapter to its shared character-joiner
service extends ranges only across a real blank with the same background and
no visible decorations. Existing selection/cursor exclusions still apply.
The terminal buffer, Unicode widths, cursor reports and copied text are unchanged.
Runs of up to eight numbers also share sufficient real trailing blanks: `①②　`
has four existing cells and can draw two large circles. All numbers in the run
must have matching visible styles; differently colored numbers and insufficient
blank space retain compact glyphs. Only the required complete blank characters
are consumed. DOM contextual shaping and Canvas drawing-only variation glyphs
use the same total advance. Compact digit contours are larger for legibility.

Two bundled OFL-derived fonts provide circular outlines: small one-cell numbers
when no blank is available, larger ligatures when a blank can be used. Original
Sarasa digit contours are retained inside mathematical circular rings. Font
generation is reproducible with `python scripts/build-circled-fonts.py` using
the existing Sarasa symbol fonts and fontTools 4.66.1. No OS font is required.
Chromium Canvas does not shape the ASCII-space ligature like DOM does. A
reference-counted fillText adapter selects a bundled variation glyph only for
the exact joined drawing string and the owned circled-number font. It never
rewrites buffer text or copy results; ordinary canvas fonts/text are untouched.
Dingbats retain the previous behavior. Changing backgrounds or decorations
keeps the compact form rather than painting over neighboring cells.
DOM spans use screen-grid measurements rather than xterm's shared character
measurement element, which can contain an arbitrary cached glyph. Tests cover
DOM/WebGL raster width and aspect ratio, distinct digit ink, SGR boundaries,
compact numbers, resizing, cursor reporting and copied text. Native Mac and
Windows x64 checks remain separate release gates for this new candidate.
The Intel macOS hosted VM's WebGL fixture explicitly uses SwiftShader because
that VM has no hardware WebGL. This is limited to the trusted test process;
normal app launches retain the existing automatic DOM fallback.

## CLI activity detection

On Windows, standard Claude and independent Codex launches receive per-invocation
observational hooks. The PowerShell hook saves only validated lifecycle IDs and
event types locally, never stdin text, prompts, paths or transcripts. Atomic
files, session directories, ownership locks and bounded polling isolate sessions.
Hooks stay silent and never change approval, sandbox or trust settings; Codex's
own hook review remains required.

Active child IDs and in-flight tool-call IDs keep an otherwise idle terminal
busy. Direct Claude-to-Codex or Codex-to-Claude calls do not require a Subagent:
the caller's PreToolUse/PostToolUse lifecycle holds the indicator until the
call returns. IDs are scoped by session and agent so parallel calls cannot
clear each other. Claude additionally reports PostToolUseFailure and StopFailure;
Codex reports nonzero shell exits through PostToolUse. Only supported events
are configured for each provider. Tool IDs are validated and saved locally;
commands, arguments, outputs and error messages are never saved by this bridge.
The hook's storage root is inherited through a pane-local environment variable;
only a bounded relative path is repeated in the encoded hook command. Long
storage paths therefore cannot push the Codex .cmd launcher over cmd.exe's
command-line limit. The environment is not written to the OS or CLI settings.

Approval prompts take priority. A child's lifecycle cannot clear siblings or
the parent's tools. Stop, session end, a new turn and explicit Ctrl+C/Escape
input recover missing tool endings. Ctrl+C/Escape only release the tool
observation and return to output detection: the CLI decides what it interrupts,
and existing Subagent observations remain. Exit and disposal reject late events.
Stop/StopFailure for an identified child also ends that child's active turn;
parent tools and sibling agents remain independent. Terminal-control framing is
tracked across PTY chunks without retaining control payloads. Cursor, title and
other control-only redraws neither start work nor postpone output settling;
visible output and observed active tools/agents still drive the indicator.
Queued hook files are read before an explicit Ctrl+C/Escape releases tool
observations, preventing a delayed poll from restoring an already observed call.
Detached background work whose launching tool has already returned is not
covered unless its CLI reports the running call through completion (such as
Codex unified-exec polling). No process existence or transcript scraping is
used to infer completion. Output heuristics remain the fallback
when hooks are disabled, untrusted or unavailable. Mac does not run PowerShell
hooks. Shared Codex also keeps output detection: its existing daemon owns server
configuration, and client overrides are not assumed to reconfigure that daemon.
Shared startup and phone opt-in are preserved.

## Returning to a session

The active pane displays a non-modal, pointer-transparent name on mount and
window focus. The previous session ID survives window blur in memory only.
Only the explicit return button is interactive. Never intercept a submit
keystroke, change a conversation, or write to the terminal to display a name.

The sessions dialog keeps drafts separate by session ID. Plain-text storage
and naming from drafts/inbox requests are opt-in. Handoff appends to the
recipient draft. Queueing expires after one hour, binds to the running session
and conversation and inserts text only on a recognized, quiet input surface.
The user submits in the CLI. Queues do not survive a restart.

Only the trusted renderer can request process statistics or Git output.
The main process supplies cwd from the managed PTY. Relative CLI edit hints
are bounded in memory and never used as arguments. They cannot prove authorship.
A validated session snapshot is retained at startup and before a version change.
Recovery disables the launch inbox and leaves terminals stopped.

## Local diagnostic retention and relay lifetime

Standard builds omit per-key, composition and fit diagnostics. Startup, errors,
remote launch and process events still go to the local diagnostic log. The
writer batches up to 64 KiB, bounds queued UTF-8 data to 1 MiB and records an
overflow count. The active file and one previous generation each hold up to
8 MiB. Oversized pre-upgrade files are renamed once to diagnostic.log.legacy-*
without reading their contents. Existing backups are outside this rotation.

Observation is passive. With no matching thread request pending, the observer
skips response payloads. Forwarding still uses the original bytes. Shutdown
targets only the relay belonging to a disconnected client. Never sweep by
process name or stop the managed daemon, Chrome or its native messaging hosts.

## Codex shared-server startup

For the standard `codex` session command, Cockpit reads the existing boolean
`remoteControlEnabled` from the user's Codex managed-daemon settings. An explicit
true value selects shared startup; missing, disabled or malformed settings retain
the existing independent CLI startup. Cockpit does not enable remote access,
create pairings, read credentials, or write Codex configuration.

Shared startup first starts the existing managed daemon, then runs the terminal
client with `--remote unix://` and the pane's explicit current directory. A failed
daemon start leaves an actionable error in the shell and does not fall back to an
independent writer. This selection happens for new or restarted panes; existing
processes are not migrated or interrupted. Claude, PowerShell and custom commands
retain their existing startup behavior.

## Local worksets and optional Google terminals

Workset restoration adds stopped panes and skips tabs overlapping an open session
or provider-scoped conversation. It launches no shells. Templates and worksets
stay in local storage. Process sampling requires an explicit request in the open
desk, skips hidden windows and allows only one outstanding probe per monitor.
Google commands are local, single-launch selections. Resolve executables
asynchronously at launch. Keep the default CLI, remote launch allowlist, provider
conversation mapping and Codex browser transport independent of this selection.

## Interface preferences

Absent modernUI and showGoogle settings both mean off. Views share the workspace,
terminal registry and pane tree. Switching views must preserve terminal hosts and
pending input. Keep Desk mounted for drafts and leave its trigger available in
Classic while a pin needs an unlock path. The Google visibility preference filters
launcher choices and recent shortcuts independently of the selected view.

## Preview candidates and Google resume

Explicit deliveries may include a labeled link or a local file URL. Unverified
files stay outside automatic selection. Retry an unresolved generated file once
after 900 ms. Project context and UTF-8 plain-text references can appear as manual
candidates without taking over the selected preview. Discovery uses the existing
session root and real-path checks. Text and delimited files use escaped preformatted
text. Explicit local file requests can reopen a closed panel.

The Google launcher accepts a full UUID or the current folder's latest session.
It does not submit slash commands on behalf of a user or auto-start on reload.

## Office reading and print previews

Windows desktop Office converts explicitly selected local DOCX, XLSX and PPTX files only. Use a single on-demand PowerShell worker, a read-only copy in the managed preview cache, and a sandboxed reader or the existing PDF viewer on explicit print request. The reader uses SpreadsheetML with A1 formulas, Word body text/tables, or PowerPoint PNG slides and text. Cap visible Excel content at 32 sheets and 30,000 cells per sheet (2,000 rows and 100 columns maximum), slide output at 100 slides and 16 MB of images. Report partial output. Never auto-deliver, restore or silently reconvert these files. Keep the original path for reveal and change detection. Reject macro-enabled formats and restricted inputs. The source limit is 50 MiB. No bundled converter or remote rendering service. Excel range requests require a visible sheet and a bounded A1 rectangle of at most 100 cells. Export only on explicit action. Double-click Excel cells, Word text runs or text below PowerPoint slides and save a new copy. Reopen the copy to check calculations and layout. Closing discards unsaved edits. Limit each batch to 100 changes, revalidate source and edit payload, write to an isolated copy and require exclusive creation at the destination.

## Preview review

Load the annotation editor on demand. Keep marked screenshots in the owner’s temporary cache. Pass only the path in a draft or guarded paste. Revalidate the destination after asynchronous capture and never submit the request. Comparison state is transient. Local file history is opt-in, capped at 60 references and cleared when disabled.

## Session coordination and preview lifetime

The modern sidebar reads the terminal's existing pending-input signal. The artifact
index references only mounted preview tabs and their bounded file candidates and
recent targets. Searching this index never scans directories or reads file bodies.
An explicit selection goes through the normal preview add request. Cross-tab display
borrows the source tab's existing target and grant. Only the visible panel presents
it. The responsive comparison takes two successive snapshots of one view on demand.

A workset pause starts with no checked sessions. It requires a matching saved
conversation, working folder and session ID. Recheck pending terminal input, queue
state, pins and idle status for each selection. The PTY owner polls activity and
checks the expected conversation and idle state immediately before stopping.
Stop on the first failed validation. Keep the layout and never restart unrelated
shell commands. Reported edit paths are hints for a human-reviewed draft only.

## Claude image attachments

Only a user gesture on an [image] row (including the visible documents picker) can look up local originals. The main process resolves the Claude conversation ID from the saved pane and rechecks it after lookup. Read at most the last 16 MiB of that project's corresponding local JSONL, matching only validated image attachment metadata on exact filenames. No transcript content or thumbnails are persisted or sent to the renderer. Local files can differ from transmitted images. Preserve explicit selection outside the workspace. Missing history uses ordinary discovery. No extra hooks or polling.

## Local workflow and resource limits

A review handoff appends instructions and an optional local path to a draft. The recipient gets no automatic submission or conversation transcript. Inactivity and visible warnings are clues only. They cannot authorize termination, retries or browser changes.

The detached reader transfers the existing view. Position history stays in memory (40 entries). Filename lookup uses at most 11 validated paths per session and rechecks them through discovery. Explicit bare image requests can additionally match exact filenames in common output folders and up to 48 scratchpad task folders (including img and images). This lookup skips redirected folders, visits at most 256 entries per folder, and never runs on passive terminal output. Keep three automatic comparison baselines per panel, protecting explicit user baselines. Hidden terminals can release GPU resources while the CLI continues running.

## In-app release notes

Keep the short, localized reader guide in ReleaseNotes.tsx aligned with the user-facing changelog. Change its edition identifier when the guide changes for a release. The title bar shows an unread indicator until the guide is opened. Settings and Help remain available in both layouts. Reading the guide uses local storage only. It does not depend on the update feed or a network connection.

The saved terminalFontSize is an optional integer from 10 to 24, with 13 as the fallback. A per-terminal override lasts for the lifetime of its terminal controller. Applying a new default updates existing non-overridden controllers and future terminals. Resetting a terminal to its default opts it back into global changes.

The optional Sessions practice dialog is mounted only on demand from Sessions or Release notes. Its two examples use component-local state. It must never dispatch PTY input, change real drafts, use the clipboard or schedule a real paste. Escape dismisses only the practice dialog and restores focus to the originating button.
