// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";

const ipcStub = vi.hoisted(() => ({
  readFile: vi.fn(async () => ({ content: "# doc\n", hash: "h1" })),
  saveFile: vi.fn(async () => "h1"),
  createFile: vi.fn(async () => true),
  addRecent: vi.fn(async () => {}),
  getRecents: vi.fn(async () => [] as string[]),
  listDir: vi.fn(async () => [] as unknown[]),
  takePendingOpen: vi.fn(async () => [] as string[]),
  watchFile: vi.fn(async () => {}),
  unwatchFile: vi.fn(async () => {}),
  writeRecovery: vi.fn(async () => "/tmp/recovery.md"),
  onMenu: vi.fn(async () => () => {}),
  onOpenRequest: vi.fn(async () => () => {}),
  onFileChanged: vi.fn(async () => () => {}),
  setTitle: vi.fn(async () => {}),
  openExternal: vi.fn(async () => {}),
  openWithDefaultApp: vi.fn(async () => {}),
  resolveLink: vi.fn(async () => ({ path: "", exists: false, is_md: false })),
  showFormatMenu: vi.fn(async () => {}),
  log: vi.fn(() => {}),
  trace: vi.fn(() => {}),
  pickMarkdownFile: vi.fn(async () => null),
  pickSavePath: vi.fn(async () => null),
  pickFolder: vi.fn(async () => null),
  confirmDiscard: vi.fn(async () => true),
  gitInfo: vi.fn(async () => ({ branch: null as string | null, entries: [] })),
  newWindow: vi.fn(async () => "win-2"),
  takeHandoff: vi.fn(async () => null as null | { path: string | null; text: string; dirty: boolean }),
  setSession: vi.fn(async () => {}),
  takeRestore: vi.fn(async () => null as null | { paths: string[]; active: string | null }),
  takePendingMenu: vi.fn(async () => [] as string[]),
}));
vi.mock("../src/ipc", () => ipcStub);
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }),
}));

import { searchPanelOpen, setSearchQuery, SearchQuery } from "@codemirror/search";
import { App } from "../src/app";

/** The chrome is the part of App with no pure core to test separately, so it is
 *  driven through the real DOM the app builds. */
describe("window chrome", () => {
  let root: HTMLElement;
  let app: App;

  beforeEach(async () => {
    // Call counts must not leak between tests; implementations stay.
    vi.clearAllMocks();
    vi.stubGlobal("localStorage", {
      getItem: () => null,
      setItem: () => {},
    });
    root = document.createElement("div");
    document.body.replaceChildren(root);
    ipcStub.takePendingOpen.mockResolvedValueOnce([]);
    app = new App(root);
    await app.init();
  });

  const browserToggle = () => root.querySelector<HTMLButtonElement>(".browser-toggle")!;
  const previewToggle = () => root.querySelector<HTMLButtonElement>(".preview-toggle")!;

  it("opens the find panel from the menu and steps matches (#6)", async () => {
    ipcStub.readFile.mockResolvedValueOnce({
      content: "alpha beta\nalpha gamma\n",
      hash: "h1",
    });
    await app.openPath("/docs/plan.md");
    expect(searchPanelOpen(app.view.state)).toBe(false);

    await app.handleMenu("find");
    expect(searchPanelOpen(app.view.state)).toBe(true);
    const input = root.querySelector<HTMLInputElement>(".find-pop .find-input")!;
    expect(input).not.toBeNull();

    app.view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: "alpha" })) });
    await app.handleMenu("find-next");
    const first = app.view.state.selection.main;
    expect(app.view.state.doc.sliceString(first.from, first.to)).toBe("alpha");
    await app.handleMenu("find-next");
    expect(app.view.state.selection.main.from).toBeGreaterThan(first.from);
    await app.handleMenu("find-prev");
    expect(app.view.state.selection.main.from).toBe(first.from);
  });

  it("Format ▸ Bold with a table cell open bolds the cell, nothing else (#18)", async () => {
    const content = "text\n\n| a | b |\n|---|---|\n| one | two |\n";
    ipcStub.readFile.mockResolvedValueOnce({ content, hash: "h1" });
    await app.openPath("/docs/plan.md");
    const cell = [...root.querySelectorAll<HTMLElement>(".lp-table td")].find(
      (c) => c.textContent === "two",
    )!;
    cell.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    document.getSelection()!.selectAllChildren(cell);

    await app.handleMenu("fmt:bold");
    expect(app.view.state.doc.toString()).toBe(content.replace("two", "**two**"));
    expect(root.querySelector(".lp-cell-edit")).toBe(cell);
  });

  it("searches the source, markdown syntax included (#6)", async () => {
    ipcStub.readFile.mockResolvedValueOnce({ content: "# Heading\n\ntext\n", hash: "h1" });
    await app.openPath("/docs/plan.md");
    await app.handleMenu("find");
    app.view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: "# Head" })) });
    await app.handleMenu("find-next");
    const sel = app.view.state.selection.main;
    expect(app.view.state.doc.sliceString(sel.from, sel.to)).toBe("# Head");
  });

  it("creates a file on disk and opens it, seeded with the active folder (#7)", async () => {
    await app.openPath("/work/simplemd/plan.md");
    ipcStub.pickSavePath.mockResolvedValueOnce("/work/simplemd/notes.md");

    await app.handleMenu("new-file");

    expect(ipcStub.pickSavePath).toHaveBeenCalledWith("/work/simplemd/Untitled.md");
    expect(ipcStub.createFile).toHaveBeenCalledWith("/work/simplemd/notes.md");
    expect(app.tabs.map((t) => t.path)).toEqual([
      "/work/simplemd/plan.md",
      "/work/simplemd/notes.md",
    ]);
  });

  it("appends .md to a name typed without one (#7)", async () => {
    ipcStub.pickSavePath.mockResolvedValueOnce("/work/notes");
    await app.newFile("/work");
    expect(ipcStub.createFile).toHaveBeenCalledWith("/work/notes.md");
  });

  it("does nothing when the save panel is cancelled (#7)", async () => {
    ipcStub.pickSavePath.mockResolvedValueOnce(null);
    await app.newFile("/work");
    expect(ipcStub.createFile).not.toHaveBeenCalled();
    expect(app.tabs).toHaveLength(0);
  });

  it("still opens the file when it was already there (#7)", async () => {
    // create_file reports false for an existing file and leaves it alone.
    ipcStub.pickSavePath.mockResolvedValueOnce("/work/plan.md");
    ipcStub.createFile.mockResolvedValueOnce(false);
    ipcStub.readFile.mockResolvedValueOnce({ content: "# real content\n", hash: "h9" });

    await app.newFile("/work");

    expect(app.tabs.map((t) => t.path)).toEqual(["/work/plan.md"]);
    expect(app.view.state.doc.toString()).toBe("# real content\n");
  });

  it("reopens the tabs the last window had, front tab included (#10)", async () => {
    // A fresh app, told what was open when the last one went away.
    ipcStub.takeRestore.mockResolvedValueOnce({
      paths: ["/work/plan.md", "/work/notes.md"],
      active: "/work/plan.md",
    });
    const restored = new App(document.createElement("div"));
    await restored.init();

    expect(restored.tabs.map((t) => t.path)).toEqual(["/work/plan.md", "/work/notes.md"]);
    expect(restored.tabs[restored.active].path).toBe("/work/plan.md");
  });

  it("skips a restored file that is gone from disk (#10)", async () => {
    ipcStub.takeRestore.mockResolvedValueOnce({
      paths: ["/work/gone.md", "/work/notes.md"],
      active: null,
    });
    ipcStub.readFile.mockRejectedValueOnce(new Error("No such file"));
    const restored = new App(document.createElement("div"));
    await restored.init();

    expect(restored.tabs.map((t) => t.path)).toEqual(["/work/notes.md"]);
  });

  it("reports the open tabs, coalesced (#10)", async () => {
    vi.useFakeTimers();
    try {
      await app.openPath("/work/plan.md");
      await app.openPath("/work/notes.md");
      expect(ipcStub.setSession).not.toHaveBeenCalled(); // not on every render
      await vi.advanceTimersByTimeAsync(500);
      expect(ipcStub.setSession).toHaveBeenCalledTimes(1);
      expect(ipcStub.setSession).toHaveBeenLastCalledWith(
        ["/work/plan.md", "/work/notes.md"],
        "/work/notes.md",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("remembers that the last tab was closed (#10)", async () => {
    vi.useFakeTimers();
    try {
      await app.openPath("/work/plan.md");
      await vi.advanceTimersByTimeAsync(500);
      expect(ipcStub.setSession).toHaveBeenLastCalledWith(["/work/plan.md"], "/work/plan.md");

      await app.closeTab(0);
      await vi.advanceTimersByTimeAsync(500);
      // A tab the reader closed must not come back on the next launch.
      expect(ipcStub.setSession).toHaveBeenLastCalledWith([], null);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a window that never held a tab does not wipe the session (#10)", async () => {
    vi.useFakeTimers();
    try {
      const empty = new App(document.createElement("div"));
      await empty.init(); // ⌘N: no restore, no files
      empty.renderChrome();
      await vi.advanceTimersByTimeAsync(500);
      expect(ipcStub.setSession).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("runs a menu command that was queued while no window was open (#11)", async () => {
    ipcStub.takePendingMenu.mockResolvedValueOnce(["new-tab"]);
    const woken = new App(document.createElement("div"));
    await woken.init();
    expect(woken.tabs.map((t) => t.path)).toEqual([null]); // ⌘T got its tab
  });

  it("opens a link on ⌘-click and not on a plain one (#14)", async () => {
    ipcStub.readFile.mockResolvedValueOnce({
      content: "see [docs](https://example.com) for more\n",
      hash: "h1",
    });
    await app.openPath("/work/plan.md");
    const host = root.querySelector<HTMLElement>(".editor-host")!;
    // Coordinates mean nothing under jsdom; point the hit test at the link.
    vi.spyOn(app.view, "posAtCoords").mockReturnValue(
      app.view.state.doc.toString().indexOf("docs") + 1,
    );

    host.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    expect(ipcStub.openExternal).not.toHaveBeenCalled(); // plain click = cursor

    host.dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true, button: 0, metaKey: true }),
    );
    expect(ipcStub.openExternal).toHaveBeenCalledWith("https://example.com");

    // Raw mode too: the URL is sitting there as text and ⌘-click means the
    // same thing (reported: "links are not opening").
    ipcStub.openExternal.mockClear();
    app.togglePreview();
    host.dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true, button: 0, metaKey: true }),
    );
    expect(ipcStub.openExternal).toHaveBeenCalledWith("https://example.com");
  });

  it("shows links as clickable only while ⌘ is held (#14)", () => {
    const row = root.querySelector(".main-row")!;
    expect(row.classList.contains("meta-held")).toBe(false);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Meta" }));
    expect(row.classList.contains("meta-held")).toBe(true);
    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Meta" }));
    expect(row.classList.contains("meta-held")).toBe(false);

    // ⌘-tab away with the key down: the class must not stick.
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Meta" }));
    window.dispatchEvent(new Event("blur"));
    expect(row.classList.contains("meta-held")).toBe(false);
  });

  it("tells same-named tabs apart with a folder tail (#8)", async () => {
    await app.openPath("/work/simplemd/plan.md");
    await app.openPath("/work/other/plan.md");
    await app.openPath("/work/simplemd/readme.md");

    const names = [...root.querySelectorAll(".tab .tab-name")].map((e) => e.textContent);
    expect(names).toEqual(["plan.md", "plan.md", "readme.md"]);
    const tabs = [...root.querySelectorAll(".tab")];
    expect(tabs.map((t) => t.querySelector(".tab-hint")?.textContent ?? "")).toEqual([
      "simplemd",
      "other",
      "", // unique name, nothing to disambiguate
    ]);
  });

  it("anchors the browser toggle to the window, not to the tab strip", () => {
    const btn = browserToggle();
    expect(btn).not.toBeNull();
    // the regression this fixes: riding in the strip moved it by the panel width
    expect(btn.closest(".tab-strip")).toBeNull();
    expect(btn.parentElement?.classList.contains("main-row")).toBe(true);
  });

  it("keeps the toggle in place when the browser opens, and lights it", async () => {
    const btn = browserToggle();
    const row = root.querySelector(".main-row")!;
    expect(row.classList.contains("browser-open")).toBe(false);
    expect(btn.getAttribute("aria-pressed")).toBe("false");

    await app.toggleBrowser();
    expect(row.classList.contains("browser-open")).toBe(true);
    expect(btn.classList.contains("chrome-btn-on")).toBe(true);
    expect(btn.getAttribute("aria-pressed")).toBe("true");
    // still the same element in the same parent — it did not move into the strip
    expect(browserToggle()).toBe(btn);
    expect(btn.parentElement?.classList.contains("main-row")).toBe(true);

    await app.toggleBrowser();
    expect(row.classList.contains("browser-open")).toBe(false);
    expect(btn.classList.contains("chrome-btn-on")).toBe(false);
  });

  it("offers the raw/rendered switch only once a document is open", async () => {
    expect(previewToggle().hidden).toBe(true);
    await app.openPath("/docs/plan.md");
    expect(previewToggle().hidden).toBe(false);
    expect(previewToggle().closest(".tab-strip")).not.toBeNull();
  });

  it("lights the raw/rendered switch in raw mode, from either entry point", async () => {
    await app.openPath("/docs/plan.md");
    const btn = previewToggle();
    expect(btn.classList.contains("chrome-btn-on")).toBe(false);

    btn.click(); // the button
    expect(btn.classList.contains("chrome-btn-on")).toBe(true);
    expect(btn.getAttribute("aria-pressed")).toBe("true");

    app.togglePreview(); // ⌘E / the menu
    expect(btn.classList.contains("chrome-btn-on")).toBe(false);
  });

  it("shows the branch in the status bar, and only the stats without one", async () => {
    const bar = () => root.querySelector<HTMLElement>(".status-bar")!;
    ipcStub.gitInfo.mockResolvedValue({ branch: "v1.5-visual", entries: [] });
    await app.openPath("/repo/plan.md");
    await vi.waitFor(() => expect(bar().textContent).toContain("v1.5-visual"));
    expect(bar().textContent).toContain("words");
    expect(bar().hidden).toBe(false);

    ipcStub.gitInfo.mockResolvedValue({ branch: null, entries: [] });
    await app.openPath("/elsewhere/notes.md");
    await vi.waitFor(() => expect(bar().textContent).not.toContain("v1.5-visual"));
    expect(bar().textContent).toContain("words");
  });

  it("asks git about the directory of the active file only", async () => {
    ipcStub.gitInfo.mockClear();
    await app.openPath("/repo/deep/plan.md");
    await vi.waitFor(() => expect(ipcStub.gitInfo).toHaveBeenCalled());
    expect(ipcStub.gitInfo).toHaveBeenCalledWith("/repo/deep");
  });

  it("outlines the open document, right of the editor column", async () => {
    ipcStub.readFile.mockResolvedValueOnce({
      content: "# Title\n\ntext\n\n## Section\n\nmore\n",
      hash: "h1",
    });
    await app.openPath("/docs/plan.md");
    const toggle = root.querySelector<HTMLButtonElement>(".toc-toggle")!;
    expect(toggle.hidden).toBe(false);
    expect(root.querySelector<HTMLElement>(".toc")!.hidden).toBe(true);

    toggle.click();
    const panel = root.querySelector<HTMLElement>(".toc")!;
    expect(panel.hidden).toBe(false);
    expect(toggle.classList.contains("chrome-btn-on")).toBe(true);
    // right of the editor column, so the tab strip still spans the editor only
    expect(panel.previousElementSibling?.classList.contains("editor-column")).toBe(true);
    expect([...panel.querySelectorAll(".toc-row")].map((r) => r.textContent)).toEqual([
      "Title",
      "Section",
    ]);
  });

  it("jumps the cursor to the heading that was clicked", async () => {
    const doc = "# Title\n\ntext\n\n## Section\n\nmore\n";
    ipcStub.readFile.mockResolvedValueOnce({ content: doc, hash: "h1" });
    await app.openPath("/docs/plan.md");
    app.toggleToc();
    const rows = root.querySelectorAll<HTMLElement>(".toc-row");
    rows[1].click();
    expect(app.view.state.selection.main.head).toBe(doc.indexOf("## Section"));
  });

  it("follows the cursor without rebuilding the list", async () => {
    const doc = "# Title\n\ntext\n\n## Section\n\nmore\n";
    ipcStub.readFile.mockResolvedValueOnce({ content: doc, hash: "h1" });
    await app.openPath("/docs/plan.md");
    app.toggleToc();
    const rowsBefore = [...root.querySelectorAll(".toc-row")];
    expect(rowsBefore[0].classList.contains("toc-active")).toBe(true);

    app.view.dispatch({ selection: { anchor: doc.length - 1 } });
    const rowsAfter = [...root.querySelectorAll(".toc-row")];
    expect(rowsAfter[0]).toBe(rowsBefore[0]); // same elements
    expect(rowsAfter[1].classList.contains("toc-active")).toBe(true);
  });

  it("keeps the outline closed until asked, and hides its button with no document", () => {
    expect(root.querySelector<HTMLButtonElement>(".toc-toggle")!.hidden).toBe(true);
    expect(root.querySelector<HTMLElement>(".toc")!.hidden).toBe(true);
  });

  // --- tab dragging ---------------------------------------------------------

  /** jsdom has no layout, so the strip's geometry is stated explicitly:
   *  three 100px tabs starting at x=0, strip 28px tall. */
  const layOutTabs = () => {
    const strip = root.querySelector<HTMLElement>(".tab-strip")!;
    strip.getBoundingClientRect = () =>
      ({ left: 0, right: 900, top: 0, bottom: 28, width: 900, height: 28 }) as DOMRect;
    root.querySelectorAll<HTMLElement>(".tab").forEach((el, i) => {
      el.getBoundingClientRect = () =>
        ({
          left: i * 100,
          right: i * 100 + 100,
          top: 0,
          bottom: 28,
          width: 100,
          height: 28,
        }) as DOMRect;
    });
  };

  const openThree = async () => {
    for (const name of ["a", "b", "c"]) {
      ipcStub.readFile.mockResolvedValueOnce({ content: `# ${name}\n`, hash: `h-${name}` });
      await app.openPath(`/docs/${name}.md`);
    }
    layOutTabs();
  };

  const drag = (tabIndex: number, from: number, to: { x: number; y: number }) => {
    const tab = root.querySelectorAll<HTMLElement>(".tab")[tabIndex];
    tab.dispatchEvent(new MouseEvent("mousedown", { button: 0, clientX: from, clientY: 14, bubbles: true }));
    document.dispatchEvent(new MouseEvent("mousemove", { clientX: to.x, clientY: to.y }));
    document.dispatchEvent(new MouseEvent("mouseup", { clientX: to.x, clientY: to.y }));
    tab.dispatchEvent(new MouseEvent("click", { bubbles: true })); // the click a drag leaves behind
  };

  const paths = () => app.tabs.map((t) => t.path);

  it("reorders a tab within the strip and keeps the same tab active", async () => {
    await openThree();
    expect(paths()).toEqual(["/docs/a.md", "/docs/b.md", "/docs/c.md"]);
    expect(app.active).toBe(2); // c, the last opened

    drag(0, 50, { x: 260, y: 14 }); // a, dropped past c's midpoint
    expect(paths()).toEqual(["/docs/b.md", "/docs/c.md", "/docs/a.md"]);
    expect(app.tabs[app.active].path).toBe("/docs/c.md"); // still c
  });

  it("a click with a twitch still switches tabs", async () => {
    await openThree();
    const tab = root.querySelectorAll<HTMLElement>(".tab")[0];
    tab.dispatchEvent(new MouseEvent("mousedown", { button: 0, clientX: 50, clientY: 14, bubbles: true }));
    document.dispatchEvent(new MouseEvent("mousemove", { clientX: 52, clientY: 15 })); // under threshold
    document.dispatchEvent(new MouseEvent("mouseup", { clientX: 52, clientY: 15 }));
    tab.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(app.active).toBe(0);
    expect(paths()).toEqual(["/docs/a.md", "/docs/b.md", "/docs/c.md"]); // nothing moved
  });

  it("tears a tab off into a new window, carrying the unsaved buffer", async () => {
    await openThree();
    app.view.dispatch({ changes: { from: 0, insert: "edited " } }); // c is active and now dirty
    expect(app.tabs[2].dirty).toBe(true);
    ipcStub.newWindow.mockClear();

    drag(2, 250, { x: 250, y: 300 }); // well below the strip
    await vi.waitFor(() => expect(ipcStub.newWindow).toHaveBeenCalled());

    const [handoff] = ipcStub.newWindow.mock.calls[0];
    expect(handoff.path).toBe("/docs/c.md");
    expect(handoff.dirty).toBe(true);
    expect(handoff.text).toContain("edited"); // the buffer, not the file on disk
    await vi.waitFor(() => expect(paths()).toEqual(["/docs/a.md", "/docs/b.md"]));
    expect(ipcStub.confirmDiscard).not.toHaveBeenCalled(); // nothing is being discarded
  });

  it("keeps the tab when the new window fails to open", async () => {
    await openThree();
    ipcStub.newWindow.mockRejectedValueOnce(new Error("no window"));
    drag(1, 150, { x: 150, y: 300 });
    await vi.waitFor(() => expect(ipcStub.newWindow).toHaveBeenCalled());
    expect(paths()).toEqual(["/docs/a.md", "/docs/b.md", "/docs/c.md"]);
  });

  it("adopts a handed-off tab on startup, dirty flag and all", async () => {
    ipcStub.takeHandoff.mockResolvedValueOnce({
      path: "/docs/torn.md",
      text: "# torn\nwith edits",
      dirty: true,
    });
    ipcStub.readFile.mockResolvedValueOnce({ content: "# torn\n", hash: "disk" });
    const other = new App(document.createElement("div"));
    await other.init();
    expect(other.tabs).toHaveLength(1);
    expect(other.tabs[0].path).toBe("/docs/torn.md");
    expect(other.tabs[0].dirty).toBe(true);
    expect(other.view.state.doc.toString()).toBe("# torn\nwith edits"); // buffer, not disk
    expect(ipcStub.watchFile).toHaveBeenCalledWith("/docs/torn.md");
  });

  it("survives a tab re-render without losing either button", async () => {
    await app.openPath("/docs/plan.md");
    await app.toggleBrowser();
    const before = { b: browserToggle(), p: previewToggle() };
    app.renderChrome();
    expect(browserToggle()).toBe(before.b);
    expect(previewToggle()).toBe(before.p);
    expect(previewToggle().hidden).toBe(false);
  });
});
