# simplemd

A deliberately small, opinionated macOS Markdown viewer/editor.

## The one job

**simplemd is the human review surface in an agent loop.**

Coding agents (Claude Code, Codex, Warp CLIs) dump their thinking onto disk as
`.md` files: plans, specs, task lists, reports, reviews. Today reading and
correcting those files is the worst part of the loop. simplemd exists to make
that one thing fast and pleasant:

> An agent writes a plan → I read it rendered → I fix the two wrong
> assumptions in place → the agent picks it up.

Everything in this repo is judged against that loop. If a feature does not make
that loop faster, it does not ship.

## Non-goals (read this before adding anything)

simplemd is **not**:

- a note-taking system, PKM, wiki, or knowledge graph
- a project/vault/workspace manager — there is no "create a project" step, ever
- a plugin platform
- a general-purpose code editor (Sublime already does that job here)
- a git client
- an AI chat window — the agents live in the terminal, simplemd only shows and
  edits their files

The failure mode of every editor evaluated below is **doing more than this**.
When in doubt, cut the feature.

## Design principles (earned from tools already tried)

| Tried | Kept | Rejected |
|---|---|---|
| **Sublime** | lean, instant, no ceremony | extension surface you must remember how to configure — simplemd ships opinionated defaults, nothing to install |
| **Typora** | elegant, seamless inline rendering | typewriter feel — simplemd is for **code-adjacent** documents: fenced code, tables, task lists must be first-class |
| **Obsidian** | live preview, tabs, quick switcher | vault requirement, bloat — **open a file, edit, save. That is the whole onboarding.** |
| **Codex built-in md viewer** | in-place editing, rendering, **diff when the agent edits** | buggy, no CLI, weak file navigation — simplemd must be reachable from the terminal and from Finder |

Distilled:

1. **Zero ceremony.** Launch to editable file in one step. No setup, no project.
2. **Opinionated.** One good default beats a settings pane. Config surface stays near zero.
3. **Code-centric, not prose-centric.** The documents are specs, not essays.
4. **Agent-aware.** Files change under you constantly. That is normal operation,
   not an error case.
5. **Small enough to keep.** Feature creep is the thing that killed every
   alternative.

## Core UX model

### Two modes, one document

- **View mode (default):** rendered Markdown.
- **Edit mode:** raw Markdown source.
- **The bridge:** in view mode, the block under the cursor reveals its raw
  source while everything else stays rendered. Editing never means "switch to
  the other pane" — you click and type. (Obsidian Live Preview / Typora are the
  reference implementations to study.)
- A hard toggle to full-raw view stays available for whole-file edits.

### Tabs

Multiple files open at once. Tab strip, `⌘T` new, `⌘W` close, `⌘P` quick-switch
by fuzzy name.

### File browser

A toggleable side panel rooted at the current file's directory (or a folder you
point it at). It is a browser, **not an index** — no vault, no cache, no
"add folder to workspace" modal.

### Formatting menu

Menu bar + hotkeys for the basics only: headings, bold, italic, code, code
fence, link, list, task list, table. Enough to never hand-type syntax; not a
word processor.

### Hotkeys

First-class and discoverable. All bindings carry a modifier (`⌘S`, `⌘T`, `⌘P`,
`⌘E` mode toggle, `⌘B`/`⌘I`, `⌘1..6` headings) — bare letters are impossible in
an editor. A leader-chord layer may be added later if the `⌘` space runs out.

### Dark mode

Both themes, following the system by default. Dark is the primary design target.

## Agent-integration requirements (the differentiator)

These are the requirements no existing editor got right, and the reason this
project exists.

1. **Just-in-time reload.** External writes appear immediately, without a
   "file changed on disk, reload?" modal stealing focus. Scroll position and
   cursor survive the reload.
2. **Show what the agent changed.** When a file changes underneath an open tab,
   surface the diff — at minimum a change highlight, ideally "what changed since
   I last looked at this."
3. **Never lose an edit.** Concurrent edit (me typing while an agent rewrites)
   is not the primary use case but *will* happen. It must degrade safely:
   detect, preserve both sides, never silently clobber. Data loss is the one
   unacceptable bug class.
4. **Agents write atomically.** Most tools write temp-file-then-rename. The file
   watcher must handle rename-based writes, rapid bursts, and partial writes
   without flicker or corruption.
5. **CLI entrypoint.** `simplemd path/to/plan.md` opens in the running instance,
   in a new tab. This is how files get opened in practice — agents print paths,
   and those paths must be one command (or one click) away.
6. **Finder integration.** Register as a `.md` handler; "Open With" and
   double-click must work.
7. **Git-aware, read-only.** Knowing a file is modified/untracked is useful
   review context. Committing is not simplemd's job.

## Technical constraints

- **Target:** macOS desktop app, Apple Silicon native.
- **Startup must be fast.** This is a side tool opened dozens of times a day;
  a slow launch kills the loop. (Editorio proves ~100 ms / 40 MB is achievable.)
- **Application shell: Tauri v2.** Decided 2026-08-30.

### Why Tauri v2

Chosen over Electron and a native AppKit shell for two reasons:

1. **Size and startup.** simplemd is opened dozens of times a day; Electron's
   ~150 MB bundle and cold-start cost work directly against the one job.
2. **The preview can be isolated.** Tauri can run the rendered preview in its own
   webview with `permissions: []`. This matters because the threat model is real:
   *an agent summarizes an untrusted README and it lands in a file you open.*
   `window.__TAURI_INTERNALS__.invoke` is defined unconditionally in every
   webview, so any script that executes can call any command that webview is
   permitted — the zero-permission preview webview is what makes that safe.
   Electron cannot express this boundary as cleanly.

**Accepted trade-offs, stated honestly:**

- **Tauri v2 ships no CSP by default** (`csp: Option<Csp>`, no default value).
  One must be written explicitly. This is the most commonly-missed Tauri setting.
- `RETURN_TRUSTED_TYPE` is a no-op on WKWebView (Trusted Types is Chromium-only)
  — a genuine security regression versus Electron.
- **Runtime is JavaScriptCore, not V8.** Every benchmark in `docs/research/` was
  measured in Node. Re-measure in the real webview before designing around any
  of those numbers.
- **macOS UI automation is the weak spot** — see the testing note below.

### Testing strategy (consequence of the shell choice)

The agentic-first goal requires agents to verify their own work headlessly, and
Tauri's macOS UI-automation story is its weakest area. So the testing weight goes
on layers that do not need a running app:

- **Editor logic is tested headless in Node** (vitest). CM6 state, decorations,
  the `shouldShowSource` predicate, commands and keymaps are all pure functions
  over `EditorState` — this is the bulk of the product and needs no window.
- **Markdown pipeline is tested on fixtures**, byte-for-byte, including the
  round-trip invariant: parse + decorate + copy + save must equal input exactly.
- **Watcher and conflict logic is tested in Rust** against a temp directory with
  real atomic writes (write-temp + rename), which is what agents actually do.
- **UI automation is the fallback, not the foundation.** Verify whether
  `tauri-driver` supports macOS before relying on it for anything.

If this testing story fails in practice, that is grounds to revisit the shell —
it was the deciding trade-off, not an afterthought.

## Settled technical decisions

Derived from research on 2026-08-30; evidence in `docs/research/`.

### The core invariant

> **The buffer is the source text. Rendering is view-only decoration over it.
> Nothing ever re-serializes the document.**

This is the most important technical rule in the project. Editors that parse
Markdown to a tree and serialize back **rewrite the whole file** — renumbered
lists, changed link syntax, altered fences. GitLab documented exactly this in
their WYSIWYG rollout. For simplemd that is fatal: a reformatted plan file turns
every subsequent agent diff into noise.

Consequence: **copy, save, and round-trip must be byte-for-byte identical to a
plain textarea.**

### Editor core: CodeMirror 6

The invariant above disqualifies the whole block-editor family — ProseMirror,
Tiptap, Lexical, BlockNote, Milkdown — because they all round-trip through a
document model. CM6 satisfies it natively, is the only battle-tested live-preview
implementation (Obsidian), has documented failure modes with known fixes, and its
logic is headless-testable, which this project weights heavily.

**Live-preview rules, each one earned from a documented bug:**

- **Fenced code renders in place, never as widgets** (decided from spike data,
  v1c): in-place beats widgets on both axes (sync p95 8 ms vs 13 ms at 50k
  lines; 0 px vs ~2-4k px cursor-travel height drift) and is better product —
  code stays directly editable with nested-language highlighting, matching the
  code-centric positioning. Widgets are reserved for tables (raw pipe syntax is
  unreadable). GFM requires `base: markdownLanguage` explicitly — the
  `markdown()` default is commonmark-only, silently dropping tables/task lists.
- **Reveal raw source per *line*, not per block.** A 40-line fenced block or a
  wide table is one block; revealing it wholesale is a huge visual jump. Per-line
  also kills the layout-shift bug class. Invariant to hold: *every line has a
  stable height regardless of cursor position, and lines never reflow when
  clicked into.*
- **Never use `atomicRanges`** to hide syntax — one backspace deletes an entire
  decorated span. Use `Decoration.widget` + `WidgetType`.
- **Never use `display:none`** to hide markers — it breaks cursor placement. Use
  `font-size: 0.01em` (block markers) or `max-width: 0` + opacity (inline).
- **Freeze decoration rebuilds during drag-selection** (capture-phase
  `pointerdown`, release ~100 ms after `pointerup`), or text jumps under the
  mouse mid-drag.
- **Viewport-scope syntax highlighting.** Whole-document highlighting of a
  code-heavy file costs seconds; one viewport costs <20 ms.
- ~~Expect a performance cliff around 10K+ lines~~ **Spike-verified 2026-08-30**
  (`docs/research/spike-results.md`): full live preview with block widgets and
  naive full-document rebuilds passes at 50k lines / 2,434 fences in WKWebView
  (typing sync p95 13 ms; paints within one frame at every size). Viewport
  scoping is optimization headroom, not a prerequisite. markdown-it under JSC:
  1.7 MB in 43 ms — render performance is a non-issue.

### Markdown rendering

- **markdown-it** for the preview path. **remark/unified is disqualified** —
  18-29x slower and degrading superlinearly (6.3 s on a 1.76 MB file), because
  un-disableable `position` objects blow the AST up ~17x. Keep remark for offline
  transforms only.
- Derive block boundaries from the **lezer tree**, never from blank lines —
  blank-line splitting is silently wrong (a loose list becomes three tight ones,
  reference links break). Correct splitting took a full re-render 67 ms -> 6.9 ms.
- If rendering moves to a worker, **ship HTML strings, never ASTs** — cloning a
  token array costs 4x more than re-parsing.
- **Diff the preview DOM (morphdom-style), do not virtualize it.** That preserves
  scroll, `<details>` state and already-rendered diagrams across the constant
  re-renders agent files cause. Virtualizing breaks find-in-page and anchors.
- Sanitize with a **string-in/string-out** call and no hooks; port a GitHub-shaped
  allow-list rather than trusting a general-purpose default.

### File watching (requirement #1, and the easiest thing to get fatally wrong)

Verified: **Claude Code writes atomically** — `Edit` and `Write` both change the
inode (write-to-temp then `rename()`). No partial reads were ever observable.

Therefore:

- **Never hold a file descriptor.** A kqueue/`DispatchSource` watch binds to the
  *inode*; after the first agent write it points at an orphan and goes
  **permanently silent — no events, no error.** It passes every manual test, then
  dies in real use. This is Zed's bug.
- **Watch the parent directory**, filter by filename, re-`open()` by path, track
  identity by `(dev, inode)`.
- **`NSFilePresenter` is useless here** — Apple: it is not notified about changes
  made with low-level read/write calls, only those through a file coordinator.
  No agent, no `git`, no `sed` uses `NSFileCoordinator`.

Target algorithm: watch directory -> ~120 ms debounce -> stat, then
**hash-compare before reloading** (kills self-save echo and touch-only churn) ->
if buffer is clean, replace it and restore scroll/cursor **anchored to the
nearest heading, not a line number**, and **never activate the window** -> if
dirty, show a non-modal bar (*View diff / Keep mine / Take theirs*) and
immediately write a sidecar recovery copy.

Focus stealing is a shipped-product killer, verbatim from a Typora issue:
*"This makes working with AI agents that are modifying plan files impossible, as
the focus jumps between Typora windows."*

### Diff / review UX

- **Never line-diff prose.** Agents reflow paragraphs, so a line diff reads as
  "everything deleted, everything re-added." Use **word-level** diffing.
- **Baseline is "since I last looked", not "since last save."** Snapshot on tab
  focus-loss. No incumbent does this; Marked's baseline is the last save, which
  is the wrong reference point for an agent loop.
- **Scroll to the first change on reload.** Cheapest high-value feature found.
- **Never store review state inside the `.md` file.** iA Writer writes authorship
  metadata into the document and it leaks into every other editor. Use a sidecar
  keyed by path + hash.
- **Do not use a git commit as the baseline** — agent plans are often untracked,
  and the interesting delta is "since 30 seconds ago."

### CLI and distribution

- **The CLI must route through Launch Services**, i.e. the shape
  `open -a simplemd file.md` -> `application(_:open:)`. Command-line arguments
  grant **no** file access under sandboxing (Apple DTS is explicit), and neither
  `--args` nor a private-IPC design (Zed's) issues a sandbox extension. Marked 2
  — sandboxed, on the App Store, the closest analogue to simplemd — ships a
  five-line `open -a` shell script.
  Designing this shape now keeps sandboxing a later option instead of a rewrite.
- **The app must accept bare file paths** from Launch Services. Dropping them is
  Obsidian's fatal bug.
- **Distribution:** Developer ID + hardened runtime + notarize + staple,
  unsandboxed to start, Homebrew cask for the symlink. Notarization **cannot
  staple a standalone binary**, so the CLI lives *inside* the `.app` bundle
  (BBEdit's cask is the template).
- App Store review has historically rejected exactly this CLI feature
  (Guideline 2.3); Panic removed Transmit's "Open In Terminal" at Apple's request.

## Status (2026-09-01)

**v1.1 shipped** (on top of the v1 core loop): tabs with per-tab watches and
background-tab silent reload, ⌘P fuzzy quick-switch (open tabs + recents),
formatting menu/hotkeys (⌘B/I/K, ⌘0-6 headings, lists/task/fence/table).
**v1.2 merged**: the differentiator — "since I last looked"
word-level diff. Baseline snapshots on focus-loss (window blur / tab switch),
external reloads highlight added words + deletion carets as view-only
decorations, scroll-to-first-change, floating pill with count + ↑/↓ + dismiss
(dismiss = new baseline). Own saves reset the baseline. 69 vitest + 8 cargo.
**v1.3**: file browser (⌘⇧B) — lazy per-level listing, no index/vault.
**v1.5**: visual batch (`docs/plans/v1.5-visual-batch.md`) — code font reads as
code (Menlo stack; the 0.92em on the line was compounding with the 0.92em on
the span, because @lezer/markdown gives InlineCode and CodeText the same tag),
text scales with the window (`clamp` on `.cm-content`; the `76ch` measure
widens with it), file browser gets SVG icons, a real tree with guide rules, and
a toggle pinned to the tab strip sharing one path with ⌘⇧B.
**v1.5.1** (usage feedback): inline code renders as a chip (a decoration, not a
highlight rule — same lezer tag as fenced code), the browser is drag-resizable
with the width remembered in localStorage (guarded: unavailable storage just
means the default), and the layout moved tabs/conflict bar/pill/status into an
editor column right of the browser, so tabs no longer span the panel.
**v1.6**: reader-controlled text size. Default ramp lowered ~1.5px (13.5px at an
800px window, 16.5px at 1600px); ⌘= / ⌘- step a fixed ladder (60-200%) shown for
1.4s in a corner pill; remembered in localStorage. ⌘0 could not be the reset —
it is Paragraph in the Format menu. muda cannot express a main-row "+", so the
menu carries ⌘= and a capture-phase keydown catches ⌘+ on layouts that have that
key (AppKit consumes matched equivalents, so the two cannot double-step).
**v1.6.1**: browser toggle anchored to the window's left edge (it used to ride
in the tab strip and slide right by the panel width); raw/rendered switch as a
button at the right of the strip, lit in raw mode. `tests/app.test.ts` exists
now — mock `../src/ipc` + `@tauri-apps/api/webview` and CM6 runs under jsdom, so
App-level chrome IS headlessly testable; put App changes there from the start.
**v1.7**: read-only git context — branch (or short sha when detached) in the
status bar, change markers in the explorer. One Rust command shelling out to
`git`; status scoped to one directory with `--untracked-files=normal` so an
untracked subtree collapses instead of being walked. Refreshed on save and
external writes only — never polled, and a tab switch refreshes the branch alone.
**v1.8**: outline panel (⌘⇧O) right of the editor column. Headings come from the
lezer tree, never a `^#+` scan — a "#" inside a fence is code. Rebuilt on a
300ms doc debounce; cursor tracking only moves a class.
**v1.9**: packaging (`docs/decisions/2026-09-15-signing-and-distribution.md`).
Repo is live at github.com/fabianmax/simplemd. The CLI now ships inside
the bundle at `Contents/Helpers/simplemd` via `bundle.macOS.files` — it resolves
`$0` through symlinks (Homebrew links it onto PATH) and `open -a`s its own
bundle by path, so it works before Launch Services has ever seen the app.
Verified: routes into the running instance rather than launching a second copy.
DMG target on, and the Finder-automation debt is closed — Tauri passes
`--skip-jenkins` to `bundle_dmg.sh` when `CI` is set, so `CI=true npm run tauri
build` styles nothing and prompts for nothing. `minimumSystemVersion` 11.0
(Tauri's 10.13 default predates Apple Silicon). Tag-triggered release workflow
refuses to build without the six signing secrets rather than shipping something
Gatekeeper blocks, and verifies with `spctl`/`stapler` over the artifact.

**Signing and notarization remain unexecuted** — no Apple Developer Program
membership, so no Developer ID certificate exists. The config is done; only the
cert is missing. Homebrew cask is scaffolded at `packaging/homebrew/` and
deliberately not published: a cask fetches a release asset, and on a private
repo that asset is private too. It needs a public repo *and* a notarized DMG.

Version settled at **0.1.9** (2026-09-15) — aligned across
package.json, Cargo.toml, tauri.conf.json and both lockfiles. The v1.x numbers
throughout this file are feature milestones, not releases; the release series is
0.x and the v1.9 milestone ships as 0.1.9. The DMG name and release tag both
derive from tauri.conf.json, so bump it there first and the rest follow.

**Usage round (2026-09-16)** — five roadmap items, one branch, issues #2-#6:

- **Rendered tables are editable** (#2). `WidgetType.ignoreEvent` defaults to
  *true*, so a block widget swallows its own events: clicking a table did
  nothing at all, the cursor never entered it, and the reveal predicate never
  fired. Clicks are now mapped back to the source by hand and cell-precise —
  `live-preview/table.ts` does it with line arithmetic, since a GFM cell cannot
  contain a newline and body rows are offset by one for the delimiter row.
- **The live preview no longer sticks** (#3). Two ways a stale decoration set
  survived: the drag freeze never thawed (the transaction clearing the flag
  carries neither doc change nor selection, so `update` fell through to
  `map`), and an `ensureSyntaxTree` miss answered `Decoration.none` for the
  whole document with nothing scheduled to retry. Both now rebuild — the second
  off a partial tree plus a `parseWatcher` effect when the parse completes.
  **Trap:** a reconfiguring transaction runs `update()` on the field it has
  just created, against a `startState` that never had it, so reading another
  field there needs `state.field(f, false)`; the required form throws.
- **⌘E holds the viewport** (#4). Keeping the pixel offset moved the text,
  because the modes have different line heights. `viewport.ts` anchors on the
  top line plus the offset inside its block, restored in the measure cycle.
- **Rendered tables take the measure** (#5), with a floor and a ceiling per
  column so neither a short column collapses nor a prose column takes the lot.
- **Find (⌘F)** (#6) via `@codemirror/search`, searching the buffer, so it
  matches markdown syntax too. Accelerators are native menu items — AppKit eats
  matched equivalents before the webview sees them. No project-wide search.
  CM's stock bar (replace field, three checkboxes, five buttons) read as
  furniture, so `find-ui.ts` supplies its own panel through
  `search({ createPanel })`: a translucent pill at the top right — query, count,
  ▲ ▼ ✕ — floated by taking `.cm-panels-top` out of the editor's flex column.
  It has to stay a CM *panel*: `searchHighlighter` paints nothing while the
  panel is null, so a free-floating div would highlight no matches. No
  case/regexp/word toggles — the query is smart-cased (a capital letter means
  case-sensitive), and no replace: bulk-rewriting an agent's plan is not the
  job of this window.

**Usage round 2 (2026-09-21)** — issues #7-#9:

- **New file** (#7): File ▸ New File… (⌘⇧N) and a `+` in the browser header.
  `create_file` uses `create_new`, so an existing file is opened, never
  truncated — the save panel's "Replace" would otherwise mean deleting a
  document to make an empty one. The browser slots the new row into the level
  it already has on screen; a refresh would collapse what the reader expanded.
- **Same-named tabs** (#8): `tabname.ts` gives colliding tabs the shortest
  directory tail that tells them apart (`docs`, then `simplemd/docs`), in
  smaller dimmer type. A unique name stays undecorated.
- **Speed** (#9) — and the ruler that came with it. `SIMPLEMD_TRACE=1` makes
  the Rust side stamp setup and page-load and the frontend flush one line per
  startup and per open. **Measure before touching anything here.**

  Release build, median of 6, process start -> document on screen: 25KB plan
  **549 -> 532ms**, 500KB plan **628 -> 537ms**. Where a 25KB startup goes:
  258ms process/dyld/context (not ours), 9ms recents+menu, ~210ms window +
  webview + page load (Tauri/WebKit), ~35ms bundle parse, ~55ms our JS. Two
  thirds of launch is the shell coming up; the JS half is the only part worth
  arguing about.

  Fixed: `init()` no longer waits on four IPC round trips before asking for
  the file; the first decoration build has a 30ms parse budget instead of 5s
  and the field rebuilds **on syntax-tree identity** as the background parse
  advances (this replaced #3's parseWatcher plugin). The window is painted in
  the app's background before the webview has CSS — it is on screen ~100ms
  before the frontend paints.

  **Rejected with numbers, do not retry blind:** a size-optimized release
  profile (binary 11.6 -> 5.3MB) made process -> setup *slower*, 258 -> 289ms;
  splitting markdown-it + DOMPurify (144KB of a 765KB bundle) buys ~7ms and
  costs asynchronous table rendering.

**Session + residency (2026-09-21)** — issues #10, #11, the other half of #9:

- **The app no longer quits with its last window.** `RunEvent::ExitRequested`
  carries `code: None` for "user interaction", which covers *both* "the last
  window closed" and what ⌘Q looks like — so None is always prevented and Quit
  is our own menu item calling `app.exit(0)`, the programmatic exit the run
  loop lets through. An AppleScript/Dock quit still terminates normally
  (verified — an app that cannot be quit from the Dock is worse than a slow
  one). Reopening into the warm process puts the document on screen ~140ms
  after the click, against ~530ms cold.
- With no window left, all three ways in open one: Dock icon (`Reopen`),
  Launch Services open (otherwise the file lands in a queue nobody reads), and
  a menu command, which waits in `PendingMenu` for the new window to drain —
  the same shape as `PendingOpen` and `PendingHandoff`.
- **Session** (`session.rs`) is paths + which was in front, nothing else. Only
  the window that last had FOCUS writes it. An empty report IS written —
  closing the last tab is a decision, and a closed tab must not come back
  (found in use: it did). The case that would wipe the session by accident is
  a window that never held a tab (⌘N, or one still restoring), and that is
  filtered in the FRONTEND, the only side that can tell the two apart: a
  closed window sends nothing at all, so it can never clear anything.
  Restored one window, not N.

**Editing batch (2026-09-29)** — issues #13-#15, plan in
`docs/plans/v2.2-editing-batch.md`:

- **A table cell is edited in place** (#13). Clicking a table no longer flips
  it to pipe syntax: the clicked cell alone shows its SOURCE and takes the
  keystrokes, the rest stays rendered — the per-line reveal rule applied one
  level down. Source rather than rendered HTML because editing HTML back into
  markdown would re-serialize inline markup, which the core invariant forbids.
  Three things make it hold: CM's DOM observer drops mutations inside widgets
  (`readMutation` returns null for a widget tile), so an editable island cannot
  corrupt the document; `ignoreEvent()` now returns true for *everything* (it
  used to answer true only for mousedown, meaning CM handled every other event
  from inside the widget — Tab would have indented the document); and
  `updateDOM()` leaves the DOM alone while a cell is being edited, or our own
  write would replace the element the caret lives in and typing would break
  after one character. The CM selection is never moved into the table — moving
  it is what reveals the whole table as source.
- **⌘-click opens a link** (#14); a plain click puts the cursor. Links only
  look clickable while ⌘ is held (class dropped on window blur, or ⌘-tab would
  leave them lit), and the decoration carries a title that says so on hover.
- **Tab** (#15): two spaces — not a tab (CommonMark advances it to a
  four-column stop and renderers disagree), not four (two is the width of
  "- "). On a list line it is a LEVEL change, re-indenting to the content
  offset of the item above at the same level; numbers are never rewritten.

Verifying #13 needed a real click: `System Events`' `click at` cannot reach
inside a webview (error -25208), so a 20-line Swift helper posting CGEvents is
what drives the release build. Worth knowing the next time something has to be
proven in the real window.

**Table batch (2026-12-06)** — issue #18, the spec is the issue:

- **Rows and columns can be added and removed** — this REVERSES the v2.2 plan's
  "that is a table editor" ruling. Adding the row an agent forgot is a
  fix-in-place correction, and ⌘E to pipe syntax for it is exactly what the
  table widget exists to avoid. Scope held at four operations (add below, add
  right, delete row, delete column), as controls on the open cell, no menu
  items. Pure functions in `table.ts`; existing cells are never re-padded.
  Tables without outer pipes are where it bites: a blank row needs its outer
  pipes (`  |  ` is one empty cell), a column appended to a row with no closing
  pipe brings one (a trailing blank cell is trimmed, and the header stops
  matching the delimiter row), and deleting down to one column keeps a pipe —
  `a` over `--` is a setext heading.
- **The open cell is a state object** (`OpenCell`) whose text equals its source
  byte for byte — a typed `|` is written back into the cell as `\|`. Its
  `range` and `text` are updated BEFORE every change the cell dispatches, so a
  mismatch means somebody else changed the buffer (an agent's reload, a tab
  switch's `setState`), and the edit ends instead of writing at offsets that
  now hold their text. Found in review, not by a test: nothing fires blur when
  a focused element is removed, so the open cell outlived its DOM.
- **Format menu in a cell**: inline commands run the unchanged pure specs on a
  throwaway `EditorState` of the cell; block commands do nothing.
  `isolateHistory`, because an untyped dispatch JOINS adjacent typing in CM's
  history (`joinableUserEvent` accepts a missing userEvent).
- **⌘Z / ⇧⌘Z / ⌘A in a cell**: CM's history commands with a custom dispatch —
  one undo stack; a step confined to the cell reloads it, any other closes it.
  History scrolls to the editor's own cursor, which is outside the table, so
  the cell path restores a `scrollSnapshot`. Row/column edits park the cursor
  on the line below the table first, so undoing one lands there.
- **`<br>`** (exactly `<br>`, `<br/>`, `<br />`) renders in table cells only:
  a markdown-it inline rule, html stays off. Not a replace over the rendered
  string — inside a code span the tag is escaped the same way and must stay
  text. Every other tag stays visible: a review surface must not hide what an
  agent wrote.
- `.lp-table` carries a constant 9px of padding (−9px margin) as room for the
  controls to straddle its borders; `overflow-x` clips both axes.

Open polish debt: diff visuals — colors, deletion carets and the pill are
functional but not yet visually resolved.

App icon: done (v1.9). `assets/icon.svg` is the master — a Markdown heading
with the caret parked after it, ink #1d1d1f on white with the accent as the
caret. White squircle 824x824 on Apple's macOS grid (r = 185.4). Chosen from
six directions on the criterion that it had to survive a 16pt Finder row.
Regenerate the bundle with `npx tauri icon assets/icon-1024.png`, then delete
the icons/android and icons/ios output — this is a macOS-only app.

### Multi-window (v2) — three Tauri traps, all verified the hard way

Each of these reads as window-scoped and is not. None is catchable by the test
suite; all three were found by opening two real windows.

- **Capabilities are keyed by window label.** A window opened as `win-N` gets
  *no* permissions unless its label is listed in `capabilities/default.json`
  (`"windows": ["main", "win-*"]`) — not even `event.listen`, so it comes up
  silently inert.
- **`Emitter::emit` is app-wide even on a `Window`**, and the JS `listen()`
  receives events sent to any target. Routing needs both halves:
  `app.emit_to(label, …)` in Rust **and** `getCurrentWindow().listen(…)` in the
  frontend. `file-changed` stays a deliberate broadcast.
- **Focus must be remembered, not queried.** While a macOS menu is tracking,
  every window reports `is_focused() == false`, so a "route to the focused
  window" lookup falls through to a broadcast. `window::LastFocused` records
  `WindowEvent::Focused(true)`; `new_window` also sets it, because a freshly
  built window does not reliably raise that event.

Also multi-window: the watch registry is refcounted by window label
(`ActiveWatch`), because keying by path alone let one window's `unwatch_file`
kill another window's watch — a silently dead watch, the failure this whole
watcher design exists to avoid.

## How we build this: agentic-first

This project is an experiment in **agent-first software creation**. The codebase
is written primarily by coding agents, so it is optimized for agents to work in:

- **Small, verifiable slices.** Every change ends in something runnable and
  checkable, not a half-wired refactor.
- **Tests an agent can run headlessly.** A change is not done until an agent can
  prove it works without a human looking at a screen. Stack choice is weighted
  heavily on this.
- **Decisions get written down.** Architectural choices land in this file or in
  `docs/decisions/`, because the next agent has no memory of the conversation
  that produced them.
- **The non-goals list is load-bearing.** Agents are eager. This file is the
  brake. Adding a feature means arguing against the non-goals first.
- **Read before writing.** Match the surrounding code's idiom; this codebase
  should read as if one author wrote it.
