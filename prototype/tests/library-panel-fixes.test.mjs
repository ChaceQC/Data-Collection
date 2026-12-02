import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createElement, useRef, useState } from "react";
import { act, create } from "react-test-renderer";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { transformSync } from "esbuild";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "react-dom") {
      return { url: "test-mock:react-dom", shortCircuit: true };
    }
    if ((specifier.startsWith("./") || specifier.startsWith("../")) && !path.extname(specifier) && context.parentURL) {
      const parentDir = path.dirname(fileURLToPath(context.parentURL));
      for (const ext of [".jsx", ".js"]) {
        const candidate = path.resolve(parentDir, `${specifier}${ext}`);
        if (fs.existsSync(candidate)) {
          return { url: pathToFileURL(candidate).href, shortCircuit: true };
        }
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === "test-mock:react-dom") {
      return {
        format: "module",
        source: "export function createPortal(children) { return children; }",
        shortCircuit: true,
      };
    }
    if (url.endsWith(".jsx")) {
      const source = fs.readFileSync(fileURLToPath(url), "utf8");
      const { code } = transformSync(source, {
        loader: "jsx",
        jsx: "automatic",
        format: "esm",
        sourcefile: fileURLToPath(url),
      });
      return { format: "module", source: code, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const { LibraryPanel } = await import("../src/features/library/LibraryPanel.jsx");
const { LibraryRowActions } = await import("../src/features/library/LibraryRowActionMenu.jsx");
const { SEARCH_MODES } = await import("../src/features/library/libraryModel.js");
const { useLibraryReposition } = await import("../src/features/library/useLibraryReposition.js");
const { createLibraryFileActions } = await import("../src/features/library/useLibraryFileActions.js");
const { libraryRepository } = await import("../src/features/library/libraryRepository.js");
const { useIndexController } = await import("../src/features/library/useIndexController.js");
const { useLibraryNavigation } = await import("../src/features/library/useLibraryNavigation.js");

function installDomEnv() {
  const docListeners = new Map();
  const winListeners = new Map();
  let nextFrameId = 1;
  const addListener = (map, type, fn) => {
    if (!map.has(type)) map.set(type, new Set());
    map.get(type).add(fn);
  };
  const removeListener = (map, type, fn) => {
    map.get(type)?.delete(fn);
  };
  const dispatch = (map, type, event) => {
    for (const fn of [...(map.get(type) || [])]) fn(event);
  };
  const doc = {
    body: { nodeType: 1 },
    activeElement: null,
    addEventListener: (type, fn) => addListener(docListeners, type, fn),
    removeEventListener: (type, fn) => removeListener(docListeners, type, fn),
    dispatch: (type, event) => dispatch(docListeners, type, event),
    querySelectorAll: () => [],
  };
  const win = {
    innerWidth: 1280,
    innerHeight: 800,
    visualViewport: {
      width: 1280,
      height: 800,
      addEventListener: () => {},
      removeEventListener: () => {},
    },
    addEventListener: (type, fn) => addListener(winListeners, type, fn),
    removeEventListener: (type, fn) => removeListener(winListeners, type, fn),
    setTimeout: (...args) => setTimeout(...args),
    clearTimeout: (...args) => clearTimeout(...args),
    requestAnimationFrame: () => nextFrameId++,
    cancelAnimationFrame: () => {},
  };
  globalThis.document = doc;
  globalThis.window = win;
  return { doc, win };
}

function makeBaseProps(overrides = {}) {
  return {
    files: [
      {
        id: "folder-1",
        name: "项目目录",
        path: "C:\\资料\\项目目录",
        kind: "folder",
        type: "文件夹",
        status: "已登记",
        size: 0,
        modifiedAt: 1700000100,
        addedAt: 1700000100,
        lastOpenedAt: 1700000100000,
        favorite: false,
        tags: ["重点"],
        groupId: "group-a",
        invalid: false,
      },
      {
        id: "file-1",
        name: "年度报告.md",
        path: "C:\\资料\\年度报告.md",
        kind: "markdown",
        type: "Markdown",
        status: "已登记",
        size: 2048,
        modifiedAt: 1700000200,
        addedAt: 1700000200,
        lastOpenedAt: 1700000300000,
        favorite: true,
        tags: ["重点"],
        groupId: "group-a",
        invalid: false,
      },
    ],
    groups: [{ id: "group-a", name: "研究项目" }],
    filters: { type: "", tags: [], groupIds: [] },
    onFiltersChange: () => {},
    activeNav: "library",
    searchQuery: "",
    onSearchQueryChange: () => {},
    searchMode: SEARCH_MODES.metadata,
    onSearchModeChange: () => {},
    useRegex: false,
    onUseRegexChange: () => {},
    sort: { key: "addedAt", direction: "desc" },
    onSortChange: () => {},
    selectedId: "",
    selectedIds: [],
    onSelectionChange: () => {},
    directoryView: null,
    directoryError: null,
    directoryLoading: false,
    indexReady: true,
    refreshing: false,
    refreshError: "",
    onRowClick: () => {},
    onRowKeyDown: () => {},
    onOpenBreadcrumb: () => {},
    onRetryDirectory: () => {},
    onReposition: () => {},
    onFavorite: () => {},
    onRemove: () => {},
    onCopy: () => {},
    onRename: () => {},
    onDelete: () => {},
    onOpenDefault: () => {},
    onReveal: () => {},
    onDetails: () => {},
    onEditTags: () => {},
    onSetGroup: () => {},
    ...overrides,
  };
}

function getButtonText(node) {
  return node.findAll(() => true)
    .flatMap((child) => child.children || [])
    .filter((item) => typeof item === "string")
    .join("");
}

test("F05: entering a folder from a group/tag/folder-type filter shows children and isolates directory type filter", async (t) => {
  installDomEnv();
  const mainFilterUpdates = [];
  let mainFilters = { type: "文件夹", tags: ["重点"], groupIds: ["group-a"] };
  const dirChildren = [
    {
      id: "child-md",
      name: "子报告.md",
      kind: "markdown",
      type: "Markdown",
      status: "已登记",
      size: 512,
      modifiedAt: 1700000500,
      directoryId: "folder-1",
      relativePath: ["子报告.md"],
    },
    {
      id: "child-txt",
      name: "记录.txt",
      kind: "text",
      type: "文本文件",
      status: "已登记",
      size: 256,
      modifiedAt: 1700000400,
      directoryId: "folder-1",
      relativePath: ["记录.txt"],
    },
  ];
  const directoryView = {
    trail: [{ id: "folder-1", name: "项目目录", path: "C:\\资料\\项目目录", kind: "folder" }],
    entries: dirChildren,
    contextKey: JSON.stringify(["folder-1", []]),
  };

  const searchRequests = [];
  mockIPC((command, args) => {
    if (command === "search_metadata") {
      searchRequests.push(args.query);
      return { revision: 1, matchedIds: ["child-md"], hits: [{ fileId: "child-md", field: "name", ranges: [{ start: 0, end: 2 }] }], total: 1, truncated: false };
    }
    throw new Error(`unexpected command: ${command}`);
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });

  const onFiltersChange = (next) => {
    const resolved = typeof next === "function" ? next(mainFilters) : next;
    if (resolved !== mainFilters) {
      mainFilters = resolved;
      mainFilterUpdates.push(mainFilters);
    }
  };
  const renderPanel = (extra = {}) => createElement(LibraryPanel, makeBaseProps({
    filters: mainFilters,
    onFiltersChange,
    directoryView,
    ...extra,
  }));

  let renderer;
  await act(async () => { renderer = create(renderPanel()); });
  t.after(async () => { await act(async () => renderer.unmount()); clearMocks(); });

  // Both directory children are visible despite main library having type="文件夹", tags=["重点"], groupIds=["group-a"].
  const rows = renderer.root.findAll((node) => node.type === "tr" && node.props["data-entry-id"]);
  assert.deepEqual(rows.map((row) => row.props["data-entry-id"]), ["child-txt", "child-md"]);

  // No group/tag filter chips or group/tag checkbox legends rendered in directory view.
  assert.equal(renderer.root.findAll((node) => node.props?.className === "active-filter-chip").length, 0);
  const legends = renderer.root.findAll((node) => node.type === "legend").map((node) => node.children.join(""));
  assert.deepEqual(legends, []);

  // Desktop metadata search inside directory sends cleared groupIds/tags/folder filter.
  await act(async () => {
    renderer.update(renderPanel({ isTauriRuntime: true, indexRevision: 1, searchQuery: "子报告" }));
  });
  await act(async () => { t.mock.timers.tick(150); });
  assert.equal(searchRequests.length, 1);
  assert.deepEqual(searchRequests[0].groupIds, []);
  assert.deepEqual(searchRequests[0].tags, []);
  assert.equal(searchRequests[0].filter, "");

  // Non-folder type filter carries into directory, and clearing it inside directory does NOT mutate main library filters.
  mainFilters = { type: "Markdown", tags: ["重点"], groupIds: ["group-a"] };
  mainFilterUpdates.length = 0;
  await act(async () => { renderer.update(renderPanel({ isTauriRuntime: false, searchQuery: "" })); });
  const chipsBeforeClear = renderer.root.findAll((node) => node.props?.className === "active-filter-chip").map(getButtonText);
  assert.deepEqual(chipsBeforeClear, ["类型：Markdown"]);
  assert.deepEqual(
    renderer.root.findAll((node) => node.type === "tr" && node.props["data-entry-id"]).map((row) => row.props["data-entry-id"]),
    ["child-md"],
  );

  // Click clear chip in directory view -> directory shows both children, mainFilters untouched!
  const clearBtn = renderer.root.find((node) => node.type === "button" && node.props.className?.includes("active-filter-clear"));
  await act(async () => { clearBtn.props.onClick(); });
  assert.equal(mainFilterUpdates.length, 0);
  assert.deepEqual(mainFilters, { type: "Markdown", tags: ["重点"], groupIds: ["group-a"] });
  assert.deepEqual(
    renderer.root.findAll((node) => node.type === "tr" && node.props["data-entry-id"]).map((row) => row.props["data-entry-id"]),
    ["child-txt", "child-md"],
  );

  // Changing type in LibraryFilterMenu inside directory filters to non-matching type -> EmptyState clear only clears directory override!
  const filterSelect = renderer.root.find((node) => node.type === "select" && node.props["aria-label"] !== "排序字段");
  await act(async () => { filterSelect.props.onChange({ target: { value: "PDF 文档" } }); });
  assert.equal(mainFilterUpdates.length, 0);
  assert.equal(renderer.root.findAll((node) => node.type === "tr" && node.props["data-entry-id"]).length, 0);
  const emptyActions = renderer.root.find((node) => node.type === "div" && node.props.className === "empty-state-actions");
  const emptyClearBtn = emptyActions.find((node) => node.type === "button");
  assert.equal(getButtonText(emptyClearBtn), "清除筛选");
  await act(async () => { emptyClearBtn.props.onClick(); });
  assert.equal(mainFilterUpdates.length, 0);
  assert.equal(renderer.root.findAll((node) => node.type === "tr" && node.props["data-entry-id"]).length, 2);

  // Exit directory -> main library filters are restored intact.
  await act(async () => { renderer.update(renderPanel({ directoryView: null })); });
  const mainChips = renderer.root.findAll((node) => node.props?.className === "active-filter-chip").map(getButtonText);
  assert.deepEqual(mainChips, ["类型：Markdown", "标签：重点", "分组：研究项目"]);
});

test("F06: row action menu stays open across unrelated parent rerenders and closes on context change, Esc, Tab, outside click, or busy", async (t) => {
  const { doc } = installDomEnv();
  const triggerEl = {
    getBoundingClientRect: () => ({ left: 200, right: 230, top: 100, bottom: 130 }),
    contains: (target) => target === triggerEl,
    focus: () => {},
    setAttribute: () => {},
  };
  const menuEl = {
    offsetWidth: 248,
    scrollHeight: 300,
    contains: (target) => target === menuEl,
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const createNodeMock = (element) => {
    if (element.type === "button" && String(element.props.className || "").includes("row-action-menu-trigger")) return triggerEl;
    if (element.type === "div" && element.props.role === "menu") return menuEl;
    return null;
  };

  let renderer;
  await act(async () => {
    renderer = create(createElement(LibraryPanel, makeBaseProps({ refreshError: "" })), { createNodeMock });
  });
  t.after(async () => { await act(async () => renderer.unmount()); });

  // Open via trigger button
  const triggerBtn = renderer.root.findAll((node) => node.type === "button" && String(node.props.className || "").includes("row-action-menu-trigger"))[0];
  await act(async () => { triggerBtn.props.onClick(); });
  assert.equal(renderer.root.findAll((node) => node.type === "div" && node.props.role === "menu").length, 1);

  // Unrelated parent re-render (e.g. toast appears/disappears causing fresh parent render) -> menu MUST stay open!
  await act(async () => {
    renderer.update(createElement(LibraryPanel, makeBaseProps({ refreshError: "临时提示" })));
  });
  await act(async () => {
    renderer.update(createElement(LibraryPanel, makeBaseProps({ refreshError: "" })));
  });
  assert.equal(renderer.root.findAll((node) => node.type === "div" && node.props.role === "menu").length, 1);

  // Document-level Escape closes menu and calls preventDefault + stopPropagation
  let prevented = false;
  let stopped = false;
  await act(async () => {
    doc.dispatch("keydown", {
      key: "Escape",
      defaultPrevented: false,
      preventDefault: () => { prevented = true; },
      stopPropagation: () => { stopped = true; },
    });
  });
  assert.equal(prevented, true);
  assert.equal(stopped, true);
  assert.equal(renderer.root.findAll((node) => node.type === "div" && node.props.role === "menu").length, 0);

  // Open via right-click, survive unrelated re-render, then close on outside pointerdown
  const firstRow = renderer.root.findAll((node) => node.type === "tr" && node.props["data-entry-id"])[0];
  await act(async () => {
    firstRow.props.onContextMenu({ preventDefault: () => {}, clientX: 300, clientY: 200 });
  });
  assert.equal(renderer.root.findAll((node) => node.type === "div" && node.props.role === "menu").length, 1);
  await act(async () => {
    renderer.update(createElement(LibraryPanel, makeBaseProps({ refreshError: "变化" })));
  });
  assert.equal(renderer.root.findAll((node) => node.type === "div" && node.props.role === "menu").length, 1);
  await act(async () => {
    doc.dispatch("pointerdown", { target: { outside: true } });
  });
  assert.equal(renderer.root.findAll((node) => node.type === "div" && node.props.role === "menu").length, 0);

  // Open again, verify contextKey change closes menu
  await act(async () => { triggerBtn.props.onClick(); });
  assert.equal(renderer.root.findAll((node) => node.type === "div" && node.props.role === "menu").length, 1);
  await act(async () => {
    renderer.update(createElement(LibraryPanel, makeBaseProps({ activeNav: "favorites" })));
  });
  assert.equal(renderer.root.findAll((node) => node.type === "div" && node.props.role === "menu").length, 0);

  // Test LibraryRowActions directly for Tab, busy, and persistent=false
  let closedIds = [];
  let rowRenderer;
  const rowFile = makeBaseProps().files[0];
  await act(async () => {
    rowRenderer = create(createElement(LibraryRowActions, {
      file: rowFile,
      persistent: true,
      contextKey: "ctx-1",
      busy: false,
      onContextMenuClosed: (id) => closedIds.push(id),
      onFavorite: () => {},
    }), { createNodeMock });
  });
  t.after(async () => { await act(async () => rowRenderer.unmount()); });

  const rowTrigger = rowRenderer.root.find((node) => node.type === "button" && String(node.props.className || "").includes("row-action-menu-trigger"));
  await act(async () => { rowTrigger.props.onClick(); });
  const menuNode = rowRenderer.root.find((node) => node.type === "div" && node.props.role === "menu");
  await act(async () => { menuNode.props.onKeyDown({ key: "Tab", preventDefault: () => {} }); });
  assert.equal(rowRenderer.root.findAll((node) => node.type === "div" && node.props.role === "menu").length, 0);
  assert.deepEqual(closedIds, [rowFile.id]);

  // Open then mark busy -> closes
  await act(async () => { rowTrigger.props.onClick(); });
  assert.equal(rowRenderer.root.findAll((node) => node.type === "div" && node.props.role === "menu").length, 1);
  await act(async () => {
    rowRenderer.update(createElement(LibraryRowActions, {
      file: rowFile,
      persistent: true,
      contextKey: "ctx-1",
      busy: true,
      onContextMenuClosed: (id) => closedIds.push(id),
      onFavorite: () => {},
    }));
  });
  assert.equal(rowRenderer.root.findAll((node) => node.type === "div" && node.props.role === "menu").length, 0);

  // Re-enable, open, press Escape directly on menu -> preventDefault + stopPropagation + close
  await act(async () => {
    rowRenderer.update(createElement(LibraryRowActions, {
      file: rowFile,
      persistent: true,
      contextKey: "ctx-1",
      busy: false,
      onContextMenuClosed: (id) => closedIds.push(id),
      onFavorite: () => {},
    }));
  });
  await act(async () => { rowTrigger.props.onClick(); });
  const menuForEsc = rowRenderer.root.find((node) => node.type === "div" && node.props.role === "menu");
  let menuEscPrevented = false;
  let menuEscStopped = false;
  await act(async () => {
    menuForEsc.props.onKeyDown({
      key: "Escape",
      preventDefault: () => { menuEscPrevented = true; },
      stopPropagation: () => { menuEscStopped = true; },
    });
  });
  assert.equal(menuEscPrevented, true);
  assert.equal(menuEscStopped, true);
  assert.equal(rowRenderer.root.findAll((node) => node.type === "div" && node.props.role === "menu").length, 0);

  // Open then switch persistent=false -> closes and calls onContextMenuClosed
  await act(async () => { rowTrigger.props.onClick(); });
  assert.equal(rowRenderer.root.findAll((node) => node.type === "div" && node.props.role === "menu").length, 1);
  const closedCountBefore = closedIds.length;
  await act(async () => {
    rowRenderer.update(createElement(LibraryRowActions, {
      file: rowFile,
      persistent: false,
      contextKey: "ctx-1",
      busy: false,
      onContextMenuClosed: (id) => closedIds.push(id),
      onFavorite: () => {},
    }));
  });
  assert.equal(rowRenderer.root.findAll((node) => node.type === "div" && node.props.role === "menu").length, 0);
  assert.equal(closedIds.length, closedCountBefore + 1);
});

test("F07: directory error view renders reposition button only when directoryError.canReposition is true", async (t) => {
  installDomEnv();
  const folder = makeBaseProps().files[0];
  const repositionCalls = [];
  let renderer;
  await act(async () => {
    renderer = create(createElement(LibraryPanel, makeBaseProps({
      directoryError: {
        code: "directory-permission-denied",
        message: "没有访问该文件夹的权限",
        folder,
        trail: [folder],
        retryable: true,
        canReposition: false,
      },
      onReposition: (target) => repositionCalls.push(target),
    })));
  });
  t.after(async () => { await act(async () => renderer.unmount()); });

  const emptyActionsDenied = renderer.root.find((node) => node.type === "div" && node.props.className === "empty-state-actions");
  const actionLabelsDenied = emptyActionsDenied
    .findAll((node) => node.type === "button" && node.props.className === "text-button")
    .map(getButtonText);
  assert.deepEqual(actionLabelsDenied, ["重新读取", "返回资料库"]);

  await act(async () => {
    renderer.update(createElement(LibraryPanel, makeBaseProps({
      directoryError: {
        code: "directory-missing",
        message: "原文件夹路径已不存在",
        folder,
        trail: [folder],
        retryable: false,
        canReposition: true,
      },
      onReposition: (target) => repositionCalls.push(target),
    })));
  });
  const emptyActionsMissing = renderer.root.find((node) => node.type === "div" && node.props.className === "empty-state-actions");
  const actionButtonsMissing = emptyActionsMissing
    .findAll((node) => node.type === "button" && node.props.className === "text-button");
  assert.deepEqual(actionButtonsMissing.map(getButtonText), ["重新定位", "返回资料库"]);
  await act(async () => { actionButtonsMissing[0].props.onClick(); });
  assert.deepEqual(repositionCalls, [folder]);
});

test("F08: recent-opened view disables sort controls and renders static table headers while keeping other views sortable", async (t) => {
  installDomEnv();
  const sortChanges = [];
  let renderer;
  await act(async () => {
    renderer = create(createElement(LibraryPanel, makeBaseProps({
      activeNav: "recent-opened",
      onSortChange: (next) => sortChanges.push(next),
    })));
  });
  t.after(async () => { await act(async () => renderer.unmount()); });

  const select = renderer.root.find((node) => node.type === "select" && node.props["aria-label"] === "排序字段");
  assert.equal(select.props.disabled, true);
  assert.equal(select.props.value, "lastOpenedAt");
  assert.equal(select.props.title, "最近打开固定按打开时间倒序排列");
  assert.deepEqual(select.findAll((node) => node.type === "option").map((opt) => opt.children.join("")), ["按打开时间倒序"]);

  const dirBtn = renderer.root.find((node) => node.type === "button" && node.props.className === "sort-direction-button");
  assert.equal(dirBtn.props.disabled, true);
  assert.equal(dirBtn.props["aria-label"], "按打开时间倒序（固定）");

  // No clickable table-sort-button in recent-opened view; static headers used instead.
  assert.equal(renderer.root.findAll((node) => node.type === "button" && String(node.props.className || "").includes("table-sort-button")).length, 0);
  const staticHeaders = renderer.root.findAll((node) => node.type === "span" && node.props.className === "table-header-static").map((n) => n.children.join(""));
  assert.deepEqual(staticHeaders, ["名称", "大小", "修改时间"]);

  // Direct handler invocations still do nothing when guarded.
  await act(async () => {
    select.props.onChange({ target: { value: "name" } });
    dirBtn.props.onClick();
  });
  assert.equal(sortChanges.length, 0);

  // Entering a directory while activeNav="recent-opened" re-enables sorting controls.
  await act(async () => {
    renderer.update(createElement(LibraryPanel, makeBaseProps({
      activeNav: "recent-opened",
      directoryView: {
        trail: [makeBaseProps().files[0]],
        entries: [{ ...makeBaseProps().files[1], directoryId: "folder-1", relativePath: ["年度报告.md"] }],
        contextKey: JSON.stringify(["folder-1", []]),
      },
      onSortChange: (next) => sortChanges.push(next),
    })));
  });
  const dirSelect = renderer.root.find((node) => node.type === "select" && node.props["aria-label"] === "排序字段");
  assert.equal(dirSelect.props.disabled, false);
  assert.equal(renderer.root.findAll((node) => node.type === "button" && String(node.props.className || "").includes("table-sort-button")).length, 3);

  // Switching to library view restores full sorting controls.
  await act(async () => {
    renderer.update(createElement(LibraryPanel, makeBaseProps({
      activeNav: "library",
      onSortChange: (next) => sortChanges.push(next),
    })));
  });
  const librarySelect = renderer.root.find((node) => node.type === "select" && node.props["aria-label"] === "排序字段");
  assert.equal(librarySelect.props.disabled, false);
  const sortHeaderButtons = renderer.root.findAll((node) => node.type === "button" && String(node.props.className || "").includes("table-sort-button"));
  assert.equal(sortHeaderButtons.length, 3);
  await act(async () => { sortHeaderButtons[0].props.onClick(); });
  assert.deepEqual(sortChanges, [{ key: "name", direction: "asc" }]);
});

test("F09: desktop metadata search refresh restores scrollTop once after new-revision results remount and discards on context change", async (t) => {
  installDomEnv();
  const scrollToCalls = [];
  let scrollNode = {
    scrollTop: 0,
    scrollTo: (opts) => {
      scrollToCalls.push(opts);
      scrollNode.scrollTop = opts.top;
    },
  };
  const createNodeMock = (element) => {
    if (element.type === "div" && element.props["data-testid"] === "recent-list") {
      // Simulate fresh DOM node mount with scrollTop reset to 0 on remount
      scrollNode = {
        scrollTop: 0,
        scrollTo: (opts) => {
          scrollToCalls.push(opts);
          scrollNode.scrollTop = opts.top;
        },
      };
      return scrollNode;
    }
    return null;
  };

  let pendingSearchResolve = null;
  let currentRevision = 1;
  mockIPC((command) => {
    if (command === "search_metadata") {
      return new Promise((resolve) => {
        pendingSearchResolve = () => resolve({
          revision: currentRevision,
          matchedIds: ["file-1"],
          hits: [{ fileId: "file-1", field: "name", ranges: [{ start: 0, end: 4 }] }],
          total: 1,
          truncated: false,
        });
      });
    }
    throw new Error(`unexpected command: ${command}`);
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });

  const stableFilters = { type: "", tags: [], groupIds: [] };
  const stableSort = { key: "addedAt", direction: "desc" };
  const panelProps = (overrides = {}) => makeBaseProps({
    isTauriRuntime: true,
    indexRevision: currentRevision,
    filters: stableFilters,
    sort: stableSort,
    searchMode: SEARCH_MODES.metadata,
    searchQuery: "年度报告",
    refreshing: false,
    ...overrides,
  });

  let renderer;
  await act(async () => {
    renderer = create(createElement(LibraryPanel, panelProps()), { createNodeMock });
  });
  t.after(async () => { await act(async () => renderer.unmount()); clearMocks(); });

  // Initial metadata search finishes for revision 1
  await act(async () => { t.mock.timers.tick(150); });
  await act(async () => { pendingSearchResolve(); });
  assert.equal(renderer.root.findAll((node) => node.props?.["data-testid"] === "recent-list").length, 1);

  // User scrolls down to 360px
  scrollNode.scrollTop = 360;
  scrollToCalls.length = 0;

  // Refresh starts -> captures 360px
  await act(async () => { renderer.update(createElement(LibraryPanel, panelProps({ refreshing: true }))); });

  // Refresh finishes with new revision 2 -> table unmounts while metadata search re-runs
  currentRevision = 2;
  await act(async () => { renderer.update(createElement(LibraryPanel, panelProps({ refreshing: false, indexRevision: 2 }))); });
  assert.equal(scrollToCalls.length, 0);
  assert.equal(renderer.root.findAll((node) => node.props?.["data-testid"] === "recent-list").length, 0);

  // New-revision metadata search resolves -> table remounts and restores 360px ONCE!
  await act(async () => { t.mock.timers.tick(150); });
  await act(async () => { pendingSearchResolve(); });
  assert.equal(renderer.root.findAll((node) => node.props?.["data-testid"] === "recent-list").length, 1);
  assert.deepEqual(scrollToCalls, [{ top: 360, left: 0, behavior: "auto" }]);
  assert.equal(scrollNode.scrollTop, 360);

  // Unrelated re-render does NOT restore again
  scrollNode.scrollTop = 40;
  await act(async () => { renderer.update(createElement(LibraryPanel, panelProps({ refreshing: false, indexRevision: 2, refreshError: "noop" }))); });
  assert.equal(scrollToCalls.length, 1);

  // Context change during refresh discards pending scroll restore
  scrollNode.scrollTop = 280;
  scrollToCalls.length = 0;
  await act(async () => { renderer.update(createElement(LibraryPanel, panelProps({ refreshing: true, indexRevision: 2 }))); });
  currentRevision = 3;
  await act(async () => {
    renderer.update(createElement(LibraryPanel, panelProps({
      refreshing: false,
      indexRevision: 3,
      sort: { key: "name", direction: "asc" },
    })));
  });
  await act(async () => { t.mock.timers.tick(150); });
  await act(async () => { pendingSearchResolve(); });
  assert.equal(scrollToCalls.length, 0);

  // Fallback when scroll container lacks scrollTo(): sets scrollTop directly after refresh.
  let plainScrollNode = { scrollTop: 0 };
  let plainRenderer;
  await act(async () => {
    plainRenderer = create(createElement(LibraryPanel, makeBaseProps({ refreshing: false })), {
      createNodeMock: (element) => {
        if (element.type === "div" && element.props["data-testid"] === "recent-list") {
          plainScrollNode = { scrollTop: 0 };
          return plainScrollNode;
        }
        return null;
      },
    });
  });
  t.after(async () => { await act(async () => plainRenderer.unmount()); });
  plainScrollNode.scrollTop = 180;
  await act(async () => { plainRenderer.update(createElement(LibraryPanel, makeBaseProps({ refreshing: true }))); });
  plainScrollNode.scrollTop = 0;
  await act(async () => { plainRenderer.update(createElement(LibraryPanel, makeBaseProps({ refreshing: false }))); });
  assert.equal(plainScrollNode.scrollTop, 180);
});

test("F09 regression: changing search query or switching nav during refresh discards old scrollTop while same-revision refresh restores it", async (t) => {
  installDomEnv();
  const scrollToCalls = [];
  let scrollNode = {
    scrollTop: 0,
    scrollTo: (opts) => {
      scrollToCalls.push(opts);
      scrollNode.scrollTop = opts.top;
    },
  };
  const createNodeMock = (element) => {
    if (element.type === "div" && element.props["data-testid"] === "recent-list") {
      scrollNode = {
        scrollTop: 0,
        scrollTo: (opts) => {
          scrollToCalls.push(opts);
          scrollNode.scrollTop = opts.top;
        },
      };
      return scrollNode;
    }
    return null;
  };

  let pendingSearchResolve = null;
  let currentRevision = 1;
  mockIPC((command, args) => {
    if (command === "search_metadata") {
      const matchedId = args.query.query.includes("项目") ? "folder-1" : "file-1";
      return new Promise((resolve) => {
        pendingSearchResolve = () => resolve({
          revision: currentRevision,
          matchedIds: [matchedId],
          hits: [{ fileId: matchedId, field: "name", ranges: [{ start: 0, end: 2 }] }],
          total: 1,
          truncated: false,
        });
      });
    }
    throw new Error(`unexpected command: ${command}`);
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });

  const stableFilters = { type: "", tags: [], groupIds: [] };
  const stableSort = { key: "addedAt", direction: "desc" };
  const panelProps = (overrides = {}) => makeBaseProps({
    isTauriRuntime: true,
    indexRevision: currentRevision,
    filters: stableFilters,
    sort: stableSort,
    searchMode: SEARCH_MODES.metadata,
    searchQuery: "年度报告",
    refreshing: false,
    ...overrides,
  });

  let renderer;
  await act(async () => {
    renderer = create(createElement(LibraryPanel, panelProps()), { createNodeMock });
  });
  t.after(async () => { await act(async () => renderer.unmount()); clearMocks(); });

  await act(async () => { t.mock.timers.tick(150); });
  await act(async () => { pendingSearchResolve(); });

  // 1. 同一修订号刷新（无索引变更）也保留滚动位置。
  scrollNode.scrollTop = 240;
  scrollToCalls.length = 0;
  await act(async () => { renderer.update(createElement(LibraryPanel, panelProps({ refreshing: true }))); });
  scrollNode.scrollTop = 0;
  await act(async () => { renderer.update(createElement(LibraryPanel, panelProps({ refreshing: false }))); });
  assert.deepEqual(scrollToCalls, [{ top: 240, left: 0, behavior: "auto" }]);
  assert.equal(scrollNode.scrollTop, 240);

  // 2. 刷新期间换搜索词 -> 丢弃旧滚动位置，新搜索结果渲染后保持在顶部（不跳到 240px）。
  scrollNode.scrollTop = 240;
  scrollToCalls.length = 0;
  await act(async () => { renderer.update(createElement(LibraryPanel, panelProps({ refreshing: true }))); });
  currentRevision = 2;
  await act(async () => {
    renderer.update(createElement(LibraryPanel, panelProps({
      refreshing: false,
      indexRevision: 2,
      searchQuery: "项目目录",
    })));
  });
  await act(async () => { t.mock.timers.tick(150); });
  await act(async () => { pendingSearchResolve(); });
  assert.equal(scrollNode.scrollTop, 0);
  assert.equal(scrollToCalls.some((call) => call.top === 240), false);

  // 3. 刷新期间切换视图（library -> favorites）-> 丢弃旧滚动位置，新视图渲染后不恢复旧位置。
  scrollNode.scrollTop = 310;
  scrollToCalls.length = 0;
  await act(async () => {
    renderer.update(createElement(LibraryPanel, panelProps({
      refreshing: true,
      indexRevision: 2,
      searchQuery: "年度报告",
      activeNav: "library",
    })));
  });
  currentRevision = 3;
  await act(async () => {
    renderer.update(createElement(LibraryPanel, panelProps({
      refreshing: false,
      indexRevision: 3,
      searchQuery: "年度报告",
      activeNav: "favorites",
    })));
  });
  await act(async () => { t.mock.timers.tick(150); });
  await act(async () => { pendingSearchResolve(); });
  assert.equal(scrollNode.scrollTop, 0);
  assert.equal(scrollToCalls.some((call) => call.top === 310), false);
});

test("F07 regression: repositioning from recent-opened or recent preview/directory errors survives auto-selection removal and commits new path", async (t) => {
  installDomEnv();
  const baseFiles = [
    {
      id: "file-a",
      name: "计划A.md",
      path: "C:\\资料\\计划A.md",
      kind: "markdown",
      type: "Markdown",
      status: "已登记",
      size: 1024,
      modifiedAt: 1700000100,
      addedAt: 1700000200,
      lastOpenedAt: 1700000400000,
      favorite: false,
      tags: [],
      groupId: null,
      invalid: false,
    },
    {
      id: "file-b",
      name: "笔记B.md",
      path: "C:\\资料\\笔记B.md",
      kind: "markdown",
      type: "Markdown",
      status: "已登记",
      size: 2048,
      modifiedAt: 1700000150,
      addedAt: 1700000150,
      lastOpenedAt: 1700000300000,
      favorite: false,
      tags: [],
      groupId: null,
      invalid: false,
    },
  ];
  let currentRevision = 1;
  let storeEntries = baseFiles.map((entry) => ({ ...entry }));
  const repositionMutations = [];
  const toasts = [];
  let pickerDeferred = null;

  mockIPC((command, args) => {
    if (command === "load_file_index") {
      return { revision: currentRevision, entries: storeEntries.map((entry) => ({ ...entry })), groups: [], recovery: null, undo: null };
    }
    if (command === "refresh_index") {
      currentRevision += 1;
      storeEntries = storeEntries.map((entry) => entry.id === "file-a"
        ? { ...entry, invalid: true, status: "路径失效" }
        : entry);
      return { revision: currentRevision, changedIds: ["file-a"], changedCount: 1, invalidCount: 1, recoveredCount: 0 };
    }
    if (command === "plugin:dialog|open") {
      return new Promise((resolve) => {
        pickerDeferred = { resolve };
      });
    }
    if (command === "reposition_file") {
      repositionMutations.push(args);
      currentRevision += 1;
      const updated = {
        ...storeEntries.find((entry) => entry.id === args.fileId),
        path: args.newPath,
        invalid: false,
        status: "已登记",
      };
      storeEntries = storeEntries.map((entry) => entry.id === args.fileId ? updated : entry);
      return { revision: currentRevision, changedIds: [args.fileId], entry: updated };
    }
    throw new Error(`unexpected command: ${command}`);
  });

  let latestHandle = null;
  const fileActions = createLibraryFileActions(libraryRepository);
  function IntegratedHarness() {
    const filesRef = useRef([]);
    const showToast = (message) => toasts.push(message);
    const navigation = useLibraryNavigation({ filesRef, showToast });
    const index = useIndexController({
      isTauriRuntime: true,
      initialFiles: [],
      directoryView: navigation.directoryView,
      refreshDirectory: navigation.refreshDirectory,
      setSelectedId: navigation.setSelectedId,
      setPreviewEntryId: navigation.setPreviewEntryId,
      showToast,
    });
    filesRef.current = index.files;
    const navigationContext = JSON.stringify([
      navigation.activeNav,
      navigation.directoryView?.contextKey,
      navigation.selectedId,
      navigation.previewEntryId,
    ]);
    const reposition = useLibraryReposition({
      files: index.files,
      getLatestFiles: index.getLatestFiles,
      navigationContext,
      isTauriRuntime: true,
      fileActions,
      refreshIndex: libraryRepository.refreshIndex,
      reloadIndexPreservingState: index.reloadIndexPreservingState,
      invalidateDirectoryRequest: navigation.invalidateDirectoryRequest,
      setPreviewEntryId: navigation.setPreviewEntryId,
      setSelectedId: navigation.setSelectedId,
      setDirectoryError: navigation.setDirectoryError,
      showToast,
    });
    latestHandle = { navigation, index, reposition };
    return createElement(LibraryPanel, makeBaseProps({
      files: index.files,
      isTauriRuntime: true,
      indexRevision: index.latestRevision,
      activeNav: navigation.activeNav,
      selectedId: navigation.selectedId,
      onSelectionChange: navigation.setSelectedId,
      directoryView: navigation.directoryView,
      directoryError: navigation.directoryError,
      directoryLoading: navigation.directoryLoading,
      indexReady: index.indexReady,
      onReposition: reposition.openRepositionPicker,
      repositioningId: reposition.repositioningId,
    }));
  }

  let renderer;
  await act(async () => { renderer = create(createElement(IntegratedHarness)); });
  t.after(async () => { await act(async () => renderer.unmount()); clearMocks(); });

  // 1. 「最近打开」中打开预览错误页并点「重新定位」：刷新移除失效项后，选择新路径应成功提交而不是被静默丢弃。
  await act(async () => {
    latestHandle.navigation.selectNav("recent-opened");
  });
  await act(async () => {
    latestHandle.navigation.handleRowClick(latestHandle.index.files[0]);
  });
  assert.equal(latestHandle.navigation.selectedId, "file-a");
  assert.equal(latestHandle.navigation.previewEntryId, "file-a");

  let pendingReposition;
  await act(async () => {
    pendingReposition = latestHandle.reposition.openRepositionPicker(latestHandle.index.files[0]);
    await Promise.resolve();
  });
  // 等待 refresh_index + load_file_index 完成且选择器打开、React 刷新完成
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  assert.ok(pickerDeferred);
  // 「最近打开」列表中 file-a 已因失效移出，但 selectedId 在重新定位期间保持为 file-a
  assert.deepEqual(
    renderer.root.findAll((node) => node.type === "tr" && node.props["data-entry-id"]).map((row) => row.props["data-entry-id"]),
    ["file-b"],
  );
  assert.equal(latestHandle.navigation.selectedId, "file-a");

  await act(async () => {
    pickerDeferred.resolve("C:\\新目录\\计划A.md");
    await pendingReposition;
  });
  assert.deepEqual(repositionMutations, [{ fileId: "file-a", newPath: "C:\\新目录\\计划A.md" }]);
  assert.equal(toasts.at(-1), "路径已更新");
  assert.equal(latestHandle.navigation.selectedId, "file-a");
  assert.deepEqual(
    renderer.root.findAll((node) => node.type === "tr" && node.props["data-entry-id"]).map((row) => row.props["data-entry-id"]),
    ["file-a", "file-b"],
  );

  // 2. 「最近添加」里取消选择器后，repositioningId 清空，列表随即自动回退选中剩余项。
  pickerDeferred = null;
  await act(async () => {
    latestHandle.navigation.selectNav("recent");
    latestHandle.navigation.setSelectedId("file-a");
    latestHandle.navigation.setPreviewEntryId("file-a");
  });
  await act(async () => {
    pendingReposition = latestHandle.reposition.openRepositionPicker(latestHandle.index.files[0]);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  assert.ok(pickerDeferred);
  assert.equal(latestHandle.navigation.selectedId, "file-a");
  await act(async () => {
    pickerDeferred.resolve(null);
    await pendingReposition;
  });
  assert.equal(repositionMutations.length, 1);
  assert.equal(latestHandle.reposition.repositioningId, "");
  assert.equal(latestHandle.navigation.selectedId, "file-b");
});

test("F09 + B07 regression: tray refresh (indexRevision bump without refreshing=true) preserves desktop metadata search scrollTop", async (t) => {
  installDomEnv();
  const scrollToCalls = [];
  let scrollNode = null;
  const createNodeMock = (element) => {
    if (element.type === "div" && element.props["data-testid"] === "recent-list") {
      scrollNode = {
        scrollTop: 0,
        isConnected: true,
        scrollTo: (opts) => {
          scrollToCalls.push(opts);
          scrollNode.scrollTop = opts.top;
        },
      };
      return scrollNode;
    }
    return null;
  };

  let pendingSearchResolve = null;
  let currentRevision = 1;
  mockIPC((command, args) => {
    if (command === "search_metadata") {
      const matchedId = args.query.query.includes("项目") ? "folder-1" : "file-1";
      return new Promise((resolve) => {
        pendingSearchResolve = () => resolve({
          revision: currentRevision,
          matchedIds: [matchedId],
          hits: [{ fileId: matchedId, field: "name", ranges: [{ start: 0, end: 2 }] }],
          total: 1,
          truncated: false,
        });
      });
    }
    throw new Error(`unexpected command: ${command}`);
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });

  const stableFilters = { type: "", tags: [], groupIds: [] };
  const stableSort = { key: "addedAt", direction: "desc" };
  const panelProps = (overrides = {}) => makeBaseProps({
    isTauriRuntime: true,
    indexRevision: currentRevision,
    filters: stableFilters,
    sort: stableSort,
    searchMode: SEARCH_MODES.metadata,
    searchQuery: "年度报告",
    refreshing: false,
    ...overrides,
  });

  let renderer;
  await act(async () => {
    renderer = create(createElement(LibraryPanel, panelProps()), { createNodeMock });
  });
  t.after(async () => { await act(async () => renderer.unmount()); clearMocks(); });

  await act(async () => { t.mock.timers.tick(150); });
  await act(async () => { pendingSearchResolve(); });
  assert.equal(renderer.root.findAll((node) => node.props?.["data-testid"] === "recent-list").length, 1);

  // 1. 托盘刷新：refreshing 保持 false，indexRevision 1 -> 2，列表卸载重挂载后恢复 360px。
  scrollNode.scrollTop = 360;
  scrollToCalls.length = 0;
  currentRevision = 2;
  await act(async () => {
    renderer.update(createElement(LibraryPanel, panelProps({ indexRevision: 2 })));
  });
  assert.equal(renderer.root.findAll((node) => node.props?.["data-testid"] === "recent-list").length, 0);
  await act(async () => { t.mock.timers.tick(150); });
  await act(async () => { pendingSearchResolve(); });
  assert.equal(renderer.root.findAll((node) => node.props?.["data-testid"] === "recent-list").length, 1);
  assert.deepEqual(scrollToCalls, [{ top: 360, left: 0, behavior: "auto" }]);
  assert.equal(scrollNode.scrollTop, 360);

  // 2. 连续两次托盘刷新（2 -> 3 -> 4），且模拟节点先通过 onScroll 记录 420px 后脱离 DOM（isConnected=false）。
  scrollNode.scrollTop = 420;
  const scrollContainer = renderer.root.find((node) => node.props?.["data-testid"] === "recent-list");
  await act(async () => {
    scrollContainer.props.onScroll({ currentTarget: scrollNode });
  });
  scrollNode.isConnected = false;
  scrollNode.scrollTop = 0;
  scrollToCalls.length = 0;

  currentRevision = 3;
  await act(async () => { renderer.update(createElement(LibraryPanel, panelProps({ indexRevision: 3 }))); });
  currentRevision = 4;
  await act(async () => { renderer.update(createElement(LibraryPanel, panelProps({ indexRevision: 4 }))); });
  await act(async () => { t.mock.timers.tick(150); });
  await act(async () => { pendingSearchResolve(); });
  assert.deepEqual(scrollToCalls, [{ top: 420, left: 0, behavior: "auto" }]);
  assert.equal(scrollNode.scrollTop, 420);

  // 3. 托盘刷新期间切换搜索词 -> 丢弃旧位置 420px，新结果停留在 0。
  scrollToCalls.length = 0;
  currentRevision = 5;
  await act(async () => { renderer.update(createElement(LibraryPanel, panelProps({ indexRevision: 5 }))); });
  await act(async () => {
    renderer.update(createElement(LibraryPanel, panelProps({ indexRevision: 5, searchQuery: "项目目录" })));
  });
  await act(async () => { t.mock.timers.tick(150); });
  await act(async () => { pendingSearchResolve(); });
  assert.equal(scrollNode.scrollTop, 0);
  assert.equal(scrollToCalls.some((call) => call.top === 420), false);
});

test("F08 adjacent regression: directory view displays effective name-asc sort and direction/header toggles actually reverse order", async (t) => {
  installDomEnv();
  const dirChildren = [
    {
      id: "child-b",
      name: "乙报告.md",
      kind: "markdown",
      type: "Markdown",
      status: "已登记",
      size: 2048,
      modifiedAt: 1700000100,
      addedAt: 1700000900,
      directoryId: "folder-1",
      relativePath: ["乙报告.md"],
    },
    {
      id: "child-a",
      name: "甲记录.txt",
      kind: "text",
      type: "文本文件",
      status: "已登记",
      size: 512,
      modifiedAt: 1700000200,
      addedAt: 1700000900,
      directoryId: "folder-1",
      relativePath: ["甲记录.txt"],
    },
  ];
  const directoryView = {
    trail: [makeBaseProps().files[0]],
    entries: dirChildren,
    contextKey: JSON.stringify(["folder-1", []]),
  };

  let currentSort = { key: "addedAt", direction: "desc" };
  let inDirectory = true;
  function ControlledSortHarness() {
    const [sort, setSort] = useState(currentSort);
    currentSort = sort;
    return createElement(LibraryPanel, makeBaseProps({
      directoryView: inDirectory ? directoryView : null,
      sort,
      onSortChange: setSort,
    }));
  }

  let renderer;
  await act(async () => { renderer = create(createElement(ControlledSortHarness)); });
  t.after(async () => { await act(async () => renderer.unmount()); });

  // 进入目录保留默认 addedAt desc 时：控件实际显示「名称」「升序」，且下拉框不含无效的「添加时间」选项。
  const select = renderer.root.find((node) => node.type === "select" && node.props["aria-label"] === "排序字段");
  assert.equal(select.props.value, "name");
  assert.deepEqual(select.findAll((node) => node.type === "option").map((opt) => opt.props.value), ["modifiedAt", "name", "size"]);

  const dirBtn = renderer.root.find((node) => node.type === "button" && node.props.className === "sort-direction-button");
  assert.equal(dirBtn.props["aria-label"], "升序");

  const nameHeader = renderer.root.findAll((node) => node.type === "button" && String(node.props.className || "").includes("table-sort-button"))[0];
  assert.ok(nameHeader.props.className.includes("is-active"));
  assert.equal(nameHeader.props["aria-label"], "按名称降序");
  assert.deepEqual(
    renderer.root.findAll((node) => node.type === "tr" && node.props["data-entry-id"]).map((row) => row.props["data-entry-id"]),
    ["child-a", "child-b"],
  );

  // 点击方向按钮 -> 切为名称降序，列表实际反转！
  await act(async () => { dirBtn.props.onClick(); });
  assert.deepEqual(currentSort, { key: "name", direction: "desc" });
  assert.equal(
    renderer.root.find((node) => node.type === "button" && node.props.className === "sort-direction-button").props["aria-label"],
    "降序",
  );
  assert.deepEqual(
    renderer.root.findAll((node) => node.type === "tr" && node.props["data-entry-id"]).map((row) => row.props["data-entry-id"]),
    ["child-b", "child-a"],
  );

  // 再从表头点击「名称」 -> 切回名称升序，列表立即恢复！
  const activeNameHeader = renderer.root.findAll((node) => node.type === "button" && String(node.props.className || "").includes("table-sort-button"))[0];
  await act(async () => { activeNameHeader.props.onClick(); });
  assert.deepEqual(currentSort, { key: "name", direction: "asc" });
  assert.deepEqual(
    renderer.root.findAll((node) => node.type === "tr" && node.props["data-entry-id"]).map((row) => row.props["data-entry-id"]),
    ["child-a", "child-b"],
  );

  // 离开目录回到资料库时恢复「添加时间」选项。
  inDirectory = false;
  await act(async () => { renderer.update(createElement(ControlledSortHarness)); });
  const mainSelect = renderer.root.find((node) => node.type === "select" && node.props["aria-label"] === "排序字段");
  assert.deepEqual(mainSelect.findAll((node) => node.type === "option").map((opt) => opt.props.value), ["addedAt", "modifiedAt", "name", "size"]);
});
