import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createElement, useCallback, useState } from "react";
import { act, create } from "react-test-renderer";
import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { emit } from "@tauri-apps/api/event";
import { transformSync } from "esbuild";
import {
  canUndoToast,
  createDialogStack,
  createDialogTrapHandlers,
  getCommittedUndoRevision,
  getNextSidebarGroupIds,
  normalizeToastUndoRevision,
  resolveTopClosableLayer,
  resolveTrayOpenSettingsAction,
  resolveUndoRequest,
} from "../src/features/appInteractionModel.js";
import {
  isNavigablePreviewEntry,
  resolvePreviewNavigationState,
} from "../src/features/preview/previewTypes.js";
import {
  buildMetadataSearchQuery,
  filterEntries,
  getEffectiveLibraryFilters,
} from "../src/features/library/libraryModel.js";
import { DEFAULT_SETTINGS, normalizeSettings } from "../src/features/settings/settingsModel.js";

// settingsApi.js 使用了无后缀相对导入 "./settingsModel"（由 Vite 解析），在 Node 单测里补全 .js，并编译 .jsx 组件。
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "./settingsModel" && context.parentURL?.endsWith("/settingsApi.js")) {
      return nextResolve("./settingsModel.js", context);
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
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

const { useSettingsController } = await import("../src/features/settings/useSettingsController.js");
const { useIndexController } = await import("../src/features/library/useIndexController.js");
const { useLibraryActions } = await import("../src/features/library/useLibraryActions.js");
const { getImportProgressView } = await import("../src/features/library/recursiveImportModel.js");
const { EmptyImportProgress, ImportProgressBanner } = await import("../src/features/library/ImportProgressNotice.jsx");

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.window = { crypto: globalThis.crypto };

// ============================================================================
// F04：侧栏分组切换误清筛选
// ============================================================================

test("F04: clicking the same sidebar group from non-library-root views keeps the group selected", () => {
  for (const activeNav of ["favorites", "recent", "recent-opened", "invalid"]) {
    assert.deepEqual(
      getNextSidebarGroupIds({
        activeNav,
        directoryView: null,
        currentGroupIds: ["group-a"],
        targetGroupId: "group-a",
      }),
      ["group-a"],
      `expected group-a to remain selected when switching from ${activeNav}`,
    );
  }

  assert.deepEqual(
    getNextSidebarGroupIds({
      activeNav: "library",
      directoryView: { contextKey: "dir-1", entries: [], trail: [] },
      currentGroupIds: ["group-a"],
      targetGroupId: "group-a",
    }),
    ["group-a"],
    "expected group-a to remain selected when leaving directoryView",
  );
});

test("F04: clicking the sole active sidebar group in library root toggles it off", () => {
  assert.deepEqual(
    getNextSidebarGroupIds({
      activeNav: "library",
      directoryView: null,
      currentGroupIds: ["group-a"],
      targetGroupId: "group-a",
    }),
    [],
  );

  // 多选筛选 [A, B] 时点击 A，收窄为仅查看 A。
  assert.deepEqual(
    getNextSidebarGroupIds({
      activeNav: "library",
      directoryView: null,
      currentGroupIds: ["group-a", "group-b"],
      targetGroupId: "group-a",
    }),
    ["group-a"],
  );

  // 从未筛选或另一个分组切换，直接选中目标分组。
  assert.deepEqual(
    getNextSidebarGroupIds({
      activeNav: "library",
      directoryView: null,
      currentGroupIds: [],
      targetGroupId: "group-a",
    }),
    ["group-a"],
  );
  assert.deepEqual(
    getNextSidebarGroupIds({
      activeNav: "library",
      directoryView: null,
      currentGroupIds: ["group-b"],
      targetGroupId: "group-a",
    }),
    ["group-a"],
  );
  assert.deepEqual(
    getNextSidebarGroupIds({
      activeNav: "library",
      directoryView: null,
      currentGroupIds: ["group-a"],
      targetGroupId: "",
    }),
    [],
  );
});

// ============================================================================
// F10：托盘打开设置决策与多层弹窗栈 Escape / 焦点陷阱
// ============================================================================

test("F10: resolves tray open-settings action for preview, details, blocking modals, busy and already-open states", () => {
  assert.deepEqual(
    resolveTrayOpenSettingsAction({ settingsOpen: true, previewOpen: true }),
    { action: "noop" },
  );

  assert.deepEqual(
    resolveTrayOpenSettingsAction({ settingsLoading: true }),
    { action: "busy", message: "正在读取设置，请稍候" },
  );

  assert.deepEqual(
    resolveTrayOpenSettingsAction({ hasBlockingModal: true, previewOpen: false }),
    { action: "blocked", message: "请先完成或关闭当前操作后再打开设置" },
  );

  assert.deepEqual(
    resolveTrayOpenSettingsAction({ previewOpen: true, detailsOpen: false }),
    { action: "open", closePreview: true, closeDetails: false },
  );

  assert.deepEqual(
    resolveTrayOpenSettingsAction({ previewOpen: false, detailsOpen: true }),
    { action: "open", closePreview: false, closeDetails: true },
  );

  assert.deepEqual(
    resolveTrayOpenSettingsAction({ previewOpen: true, detailsOpen: true }),
    { action: "open", closePreview: true, closeDetails: true },
  );

  assert.deepEqual(
    resolveTrayOpenSettingsAction({}),
    { action: "open", closePreview: false, closeDetails: false },
  );
});

function createMockDialogNode(name) {
  let focused = false;
  const focusCalls = [];
  const firstBtn = {
    name: `${name}:first`,
    focus() { focusCalls.push(this.name); docState.activeElement = this; },
  };
  const lastBtn = {
    name: `${name}:last`,
    focus() { focusCalls.push(this.name); docState.activeElement = this; },
  };
  const docState = { activeElement: firstBtn };
  const dialog = {
    name,
    focusCalls,
    firstBtn,
    lastBtn,
    docState,
    contains(target) {
      return target === dialog || target === firstBtn || target === lastBtn;
    },
    querySelectorAll() {
      return [firstBtn, lastBtn];
    },
    querySelector() {
      return firstBtn;
    },
    focus() {
      focused = true;
      focusCalls.push(name);
      docState.activeElement = dialog;
    },
    get wasFocused() {
      return focused;
    },
  };
  return dialog;
}

function dispatchCaptureKeydown(listeners, key, extra = {}) {
  let prevented = false;
  let stopped = false;
  let stoppedImmediate = false;
  const event = {
    key,
    shiftKey: false,
    ...extra,
    preventDefault() { prevented = true; },
    stopPropagation() { stopped = true; },
    stopImmediatePropagation() { stoppedImmediate = true; },
  };
  for (const listener of [...listeners]) {
    listener(event);
    if (stoppedImmediate) break;
  }
  return { prevented, stopped, stoppedImmediate };
}

test("F10: stacked dialogs only close the top dialog on Escape and isolate focus trap to top layer", () => {
  const stack = createDialogStack();
  const bottom = createMockDialogNode("bottom");
  const top = createMockDialogNode("top");
  const sharedDoc = { activeElement: top.firstBtn };
  let bottomClosed = 0;
  let topClosed = 0;
  let topBusy = false;

  stack.push(bottom);
  stack.push(top);

  const bottomTrap = createDialogTrapHandlers({
    dialog: bottom,
    stack,
    onClose: () => { bottomClosed += 1; },
    isBusy: () => false,
    focusableSelector: "button",
    getDocument: () => sharedDoc,
  });
  const topTrap = createDialogTrapHandlers({
    dialog: top,
    stack,
    onClose: () => { topClosed += 1; },
    isBusy: () => topBusy,
    focusableSelector: "button",
    getDocument: () => sharedDoc,
  });

  // 底层先注册、顶层后注册，同时挂载在同一个 document 的 capture 阶段。
  const keydownListeners = [bottomTrap.handleKeyDown, topTrap.handleKeyDown];

  // 顶层处于 busy 时按 Esc：阻止冒泡与立即传播，但既不关闭顶层也不穿透到底层。
  topBusy = true;
  const busyResult = dispatchCaptureKeydown(keydownListeners, "Escape");
  assert.equal(busyResult.prevented, true);
  assert.equal(busyResult.stopped, true);
  assert.equal(busyResult.stoppedImmediate, true);
  assert.equal(topClosed, 0);
  assert.equal(bottomClosed, 0);

  // 顶层非 busy 时按一次 Esc：只关闭顶层，底层保持打开。
  topBusy = false;
  const firstEsc = dispatchCaptureKeydown(keydownListeners, "Escape");
  assert.equal(firstEsc.prevented, true);
  assert.equal(firstEsc.stopped, true);
  assert.equal(firstEsc.stoppedImmediate, true);
  assert.equal(topClosed, 1);
  assert.equal(bottomClosed, 0);

  // 焦点位于顶层弹窗内部时，底层 focusin 监听器不得抢走焦点。
  let bottomFocusPrevented = false;
  bottomTrap.handleFocusIn({
    target: top.firstBtn,
    preventDefault() { bottomFocusPrevented = true; },
  });
  assert.equal(bottomFocusPrevented, false);
  assert.deepEqual(bottom.focusCalls, []);

  // 焦点落到所有弹窗外部时，仅顶层拉回焦点。
  let topFocusPrevented = false;
  const outsideTarget = { name: "outside" };
  bottomTrap.handleFocusIn({ target: outsideTarget, preventDefault() { bottomFocusPrevented = true; } });
  topTrap.handleFocusIn({ target: outsideTarget, preventDefault() { topFocusPrevented = true; } });
  assert.equal(bottomFocusPrevented, false);
  assert.equal(topFocusPrevented, true);
  assert.deepEqual(top.focusCalls, ["top:first"]);

  // 顶层卸载后，下一次 Esc 才关闭原来的底层弹窗。
  stack.remove(top);
  keydownListeners.splice(1, 1);
  const secondEsc = dispatchCaptureKeydown(keydownListeners, "Escape");
  assert.equal(secondEsc.prevented, true);
  assert.equal(bottomClosed, 1);
});

test("F10: resolveTopClosableLayer covers previewEntryId, resetConfirmationOpen and busy states", () => {
  assert.deepEqual(
    resolveTopClosableLayer({
      previewEntryId: "file-1",
      resetConfirmationOpen: true,
      resetConfirmationBusy: false,
    }),
    { layer: "reset-confirmation", close: true },
  );
  assert.deepEqual(
    resolveTopClosableLayer({
      previewEntryId: "file-1",
      resetConfirmationOpen: true,
      resetConfirmationBusy: true,
    }),
    { layer: "reset-confirmation", close: false },
  );
  assert.deepEqual(
    resolveTopClosableLayer({
      previewEntryId: "file-1",
      pendingAction: { type: "rename" },
    }),
    { layer: "pending-action", close: true },
  );
  assert.deepEqual(
    resolveTopClosableLayer({ previewEntryId: "file-1" }),
    { layer: "preview", close: true },
  );
  assert.equal(resolveTopClosableLayer({}), null);
});

// ============================================================================
// F11：改无关设置不重置列表排序和页码（含 useSettingsController 实测）
// ============================================================================

async function mountSettingsHarness(t, ipcHandler) {
  const previousIsTauri = globalThis.isTauri;
  globalThis.isTauri = true;
  mockIPC(ipcHandler);
  let state;
  const sortCalls = [];
  const pageSizeCalls = [];
  const toasts = [];

  function Harness() {
    const [sort, setSort] = useState({ key: "addedAt", direction: "desc" });
    const [pageSize, setPageSize] = useState(DEFAULT_SETTINGS.pageSize);
    const [currentPage, setCurrentPage] = useState(1);

    const handleApplyDefaultSort = useCallback((nextSort) => {
      sortCalls.push(nextSort);
      setSort((current) => {
        if (current.key === nextSort.key && current.direction === nextSort.direction) return current;
        setCurrentPage(1);
        return nextSort;
      });
    }, []);

    const handleApplyDefaultPageSize = useCallback((nextPageSize) => {
      pageSizeCalls.push(nextPageSize);
      setPageSize((current) => {
        if (current === nextPageSize) return current;
        setCurrentPage(1);
        return nextPageSize;
      });
    }, []);

    const showToast = useCallback((message) => {
      toasts.push(message);
    }, []);

    const controller = useSettingsController({
      isTauriRuntime: true,
      showToast,
      onSortChange: handleApplyDefaultSort,
      onPageSizeChange: handleApplyDefaultPageSize,
    });

    state = {
      controller,
      sort,
      pageSize,
      currentPage,
      setSort,
      setCurrentPage,
    };
    return null;
  }

  let renderer;
  await act(async () => {
    renderer = create(createElement(Harness));
  });
  t.after(async () => {
    await act(async () => renderer.unmount());
    clearMocks();
    if (previousIsTauri === undefined) delete globalThis.isTauri;
    else globalThis.isTauri = previousIsTauri;
  });

  return {
    get value() { return state; },
    sortCalls,
    pageSizeCalls,
    toasts,
  };
}

test("F11: toggling floating window or saving unrelated settings preserves ad-hoc sort and page", async (t) => {
  let persisted = normalizeSettings({
    revision: 1,
    defaultSort: { key: "addedAt", direction: "desc" },
    pageSize: 20,
    confirmBeforeRemove: true,
    hideToTray: false,
    showFloatingWindow: true,
  });

  const harness = await mountSettingsHarness(t, (command, args) => {
    if (command === "load_settings") return persisted;
    if (command === "update_settings") {
      persisted = normalizeSettings({
        ...persisted,
        ...args.settings,
        revision: persisted.revision + 1,
      });
      return persisted;
    }
    throw new Error(`unexpected command: ${command}`);
  });

  // 首次加载完成。
  assert.equal(harness.value.controller.settingsLoading, false);
  assert.equal(harness.sortCalls.length, 1);
  assert.equal(harness.pageSizeCalls.length, 1);

  // 用户在列表临时切为按名称升序，并翻到第 2 页。
  await act(async () => {
    harness.value.setSort({ key: "name", direction: "asc" });
    harness.value.setCurrentPage(2);
  });
  assert.deepEqual(harness.value.sort, { key: "name", direction: "asc" });
  assert.equal(harness.value.currentPage, 2);

  // 场景 1：托盘切换悬浮窗触发 settings-changed（defaultSort 与 pageSize 未变化）。
  await act(async () => {
    persisted = { ...persisted, revision: 2, showFloatingWindow: false };
    harness.value.controller.applySettings(persisted);
  });
  assert.equal(harness.sortCalls.length, 1);
  assert.equal(harness.pageSizeCalls.length, 1);
  assert.deepEqual(harness.value.sort, { key: "name", direction: "asc" });
  assert.equal(harness.value.currentPage, 2);
  assert.equal(harness.value.controller.settings.showFloatingWindow, false);

  // 场景 2：在设置面板只修改 hideToTray 并保存。
  await act(async () => {
    await harness.value.controller.handleSettingsSave(
      { ...harness.value.controller.settings, hideToTray: true },
      ["hideToTray"],
    );
  });
  assert.equal(harness.sortCalls.length, 1);
  assert.equal(harness.pageSizeCalls.length, 1);
  assert.deepEqual(harness.value.sort, { key: "name", direction: "asc" });
  assert.equal(harness.value.currentPage, 2);
  assert.equal(harness.value.controller.settings.hideToTray, true);

  // 场景 3：真正修改默认排序并保存，仅更新排序，不触发每页数量变更。
  await act(async () => {
    await harness.value.controller.handleSettingsSave(
      { ...harness.value.controller.settings, defaultSort: { key: "size", direction: "desc" } },
      ["defaultSort"],
    );
  });
  assert.equal(harness.sortCalls.length, 2);
  assert.equal(harness.pageSizeCalls.length, 1);
  assert.deepEqual(harness.value.sort, { key: "size", direction: "desc" });
  assert.equal(harness.value.currentPage, 1);

  // 场景 4：真正修改每页数量并保存，仅更新每页数量。
  await act(async () => {
    harness.value.setCurrentPage(3);
  });
  await act(async () => {
    await harness.value.controller.handleSettingsSave(
      { ...harness.value.controller.settings, pageSize: 50 },
      ["pageSize"],
    );
  });
  assert.equal(harness.sortCalls.length, 2);
  assert.equal(harness.pageSizeCalls.length, 2);
  assert.equal(harness.value.pageSize, 50);
  assert.equal(harness.value.currentPage, 1);
});

test("F11: failed initial load marks controller initialized so later unrelated updates do not reset list state", async (t) => {
  const harness = await mountSettingsHarness(t, (command) => {
    if (command === "load_settings") {
      throw { code: "storage-unavailable", message: "boom", retryable: true, state: "unknown" };
    }
    throw new Error(`unexpected command: ${command}`);
  });

  assert.equal(harness.value.controller.settingsLoading, false);
  assert.equal(harness.sortCalls.length, 0);
  assert.equal(harness.pageSizeCalls.length, 0);
  assert.equal(harness.toasts.length, 1);

  await act(async () => {
    harness.value.setSort({ key: "name", direction: "asc" });
    harness.value.setCurrentPage(2);
  });

  await act(async () => {
    harness.value.controller.applySettings({
      ...DEFAULT_SETTINGS,
      revision: 2,
      showFloatingWindow: false,
    });
  });

  assert.equal(harness.sortCalls.length, 0);
  assert.equal(harness.pageSizeCalls.length, 0);
  assert.deepEqual(harness.value.sort, { key: "name", direction: "asc" });
  assert.equal(harness.value.currentPage, 2);
});

test("F11: settings-conflict reload keeps ad-hoc sort/page when remote change only touched unrelated fields", async (t) => {
  let persisted = normalizeSettings({
    revision: 1,
    defaultSort: { key: "addedAt", direction: "desc" },
    pageSize: 20,
    hideToTray: false,
    showFloatingWindow: true,
  });

  const harness = await mountSettingsHarness(t, (command) => {
    if (command === "load_settings") return persisted;
    if (command === "update_settings") {
      persisted = { ...persisted, revision: 2, showFloatingWindow: false };
      throw { code: "settings-conflict", message: "conflict", retryable: true, state: "unchanged" };
    }
    throw new Error(`unexpected command: ${command}`);
  });

  await act(async () => {
    harness.value.setSort({ key: "name", direction: "asc" });
    harness.value.setCurrentPage(2);
  });

  await act(async () => {
    await harness.value.controller.handleSettingsSave(
      { ...harness.value.controller.settings, hideToTray: true },
      ["hideToTray"],
    );
  });

  assert.equal(harness.sortCalls.length, 1);
  assert.equal(harness.pageSizeCalls.length, 1);
  assert.deepEqual(harness.value.sort, { key: "name", direction: "asc" });
  assert.equal(harness.value.currentPage, 2);
  assert.equal(harness.value.controller.settings.showFloatingWindow, false);
  assert.match(harness.toasts.at(-1), /设置已在其他窗口更新/);
});

// ============================================================================
// F12：取消收藏后，相邻预览按钮与导航保持一致可用
// ============================================================================

function createPreviewSession(initialFiles) {
  let files = initialFiles.map((file) => ({ ...file }));
  let previewEntryId = null;
  let selectedId = "";
  let anchor = null;
  let adjacent = { previous: null, next: null, inList: false };

  function visibleFavorites() {
    return files.filter((file) => file.favorite);
  }

  function sync() {
    const previewEntry = previewEntryId
      ? files.find((file) => file.id === previewEntryId) || null
      : null;
    const state = resolvePreviewNavigationState(
      visibleFavorites(),
      previewEntry ? previewEntryId : null,
      anchor,
    );
    anchor = state.anchor;
    adjacent = state.adjacent;
    return { previewEntry, adjacent };
  }

  function open(id) {
    selectedId = id;
    previewEntryId = id;
    return sync();
  }

  function toggleFavorite(id) {
    files = files.map((file) => file.id === id ? { ...file, favorite: !file.favorite } : file);
    return sync();
  }

  function navigate(target) {
    if (!isNavigablePreviewEntry(target)) return false;
    if (target.id !== adjacent.previous?.id && target.id !== adjacent.next?.id) return false;
    selectedId = target.id;
    previewEntryId = target.id;
    sync();
    return true;
  }

  function close() {
    anchor = null;
    adjacent = { previous: null, next: null, inList: false };
    previewEntryId = null;
  }

  return {
    open,
    toggleFavorite,
    navigate,
    close,
    get state() {
      return {
        previewEntryId,
        selectedId,
        previewEntry: previewEntryId ? files.find((file) => file.id === previewEntryId) || null : null,
        adjacent,
        anchor,
      };
    },
  };
}

test("F12: unfavoriting middle favorite keeps previous/next clickable and updates live favorite state", () => {
  const session = createPreviewSession([
    { id: "non-fav-before", kind: "text", invalid: false, favorite: false },
    { id: "fav-a", kind: "markdown", invalid: false, favorite: true },
    { id: "fav-b", kind: "docx", invalid: false, favorite: true },
    { id: "non-fav-between", kind: "pdf", invalid: false, favorite: false },
    { id: "fav-c", kind: "xlsx", invalid: false, favorite: true },
    { id: "non-fav-after", kind: "image", invalid: false, favorite: false },
  ]);

  session.open("fav-b");
  assert.equal(session.state.adjacent.previous?.id, "fav-a");
  assert.equal(session.state.adjacent.next?.id, "fav-c");
  assert.equal(session.state.adjacent.inList, true);

  // 取消收藏 fav-b：顶栏立即反映 favorite=false，按钮仍然指向 fav-a 与 fav-c，绝不落到非收藏文件。
  session.toggleFavorite("fav-b");
  assert.equal(session.state.previewEntry?.favorite, false);
  assert.equal(session.state.adjacent.inList, false);
  assert.equal(session.state.adjacent.previous?.id, "fav-a");
  assert.equal(session.state.adjacent.next?.id, "fav-c");

  // 禁止跳转到非收藏文件。
  assert.equal(session.navigate({ id: "non-fav-between", kind: "pdf", invalid: false }), false);

  // 点击下一项成功跳到 fav-c，并重建新锚点。
  assert.equal(session.navigate(session.state.adjacent.next), true);
  assert.equal(session.state.previewEntryId, "fav-c");
  assert.equal(session.state.selectedId, "fav-c");
  assert.equal(session.state.adjacent.inList, true);
  assert.equal(session.state.adjacent.previous?.id, "fav-a");
  assert.equal(session.state.adjacent.next, null);

  // 连续向前跳到 fav-a。
  assert.equal(session.navigate(session.state.adjacent.previous), true);
  assert.equal(session.state.previewEntryId, "fav-a");
  assert.equal(session.state.adjacent.previous, null);
  assert.equal(session.state.adjacent.next?.id, "fav-c");
});

test("F12: unfavoriting first, last, single favorite and re-favoriting work across every boundary", () => {
  // 首项取消收藏
  const firstCase = createPreviewSession([
    { id: "fav-a", kind: "markdown", invalid: false, favorite: true },
    { id: "fav-b", kind: "docx", invalid: false, favorite: true },
    { id: "fav-c", kind: "pdf", invalid: false, favorite: true },
    { id: "other", kind: "text", invalid: false, favorite: false },
  ]);
  firstCase.open("fav-a");
  firstCase.toggleFavorite("fav-a");
  assert.equal(firstCase.state.adjacent.previous, null);
  assert.equal(firstCase.state.adjacent.next?.id, "fav-b");
  assert.equal(firstCase.navigate(firstCase.state.adjacent.next), true);
  assert.equal(firstCase.state.previewEntryId, "fav-b");

  // 尾项取消收藏
  const lastCase = createPreviewSession([
    { id: "fav-a", kind: "markdown", invalid: false, favorite: true },
    { id: "fav-b", kind: "docx", invalid: false, favorite: true },
    { id: "fav-c", kind: "pdf", invalid: false, favorite: true },
    { id: "other", kind: "text", invalid: false, favorite: false },
  ]);
  lastCase.open("fav-c");
  lastCase.toggleFavorite("fav-c");
  assert.equal(lastCase.state.adjacent.previous?.id, "fav-b");
  assert.equal(lastCase.state.adjacent.next, null);
  assert.equal(lastCase.navigate(lastCase.state.adjacent.previous), true);
  assert.equal(lastCase.state.previewEntryId, "fav-b");

  // 唯一收藏项取消收藏后：上下按钮均禁用，且非收藏文件不会泄漏成相邻项。
  const singleCase = createPreviewSession([
    { id: "other-1", kind: "text", invalid: false, favorite: false },
    { id: "only-fav", kind: "markdown", invalid: false, favorite: true },
    { id: "other-2", kind: "text", invalid: false, favorite: false },
  ]);
  singleCase.open("only-fav");
  singleCase.toggleFavorite("only-fav");
  assert.equal(singleCase.state.previewEntry?.favorite, false);
  assert.equal(singleCase.state.adjacent.previous, null);
  assert.equal(singleCase.state.adjacent.next, null);
  assert.equal(singleCase.navigate({ id: "other-2", kind: "text", invalid: false }), false);

  // 取消收藏后再次重新收藏：恢复为 inList=true 并保持准确位置。
  const reFavoriteCase = createPreviewSession([
    { id: "fav-a", kind: "markdown", invalid: false, favorite: true },
    { id: "fav-b", kind: "docx", invalid: false, favorite: true },
    { id: "fav-c", kind: "pdf", invalid: false, favorite: true },
  ]);
  reFavoriteCase.open("fav-b");
  reFavoriteCase.toggleFavorite("fav-b");
  assert.equal(reFavoriteCase.state.adjacent.inList, false);
  reFavoriteCase.toggleFavorite("fav-b");
  assert.equal(reFavoriteCase.state.previewEntry?.favorite, true);
  assert.equal(reFavoriteCase.state.adjacent.inList, true);
  assert.equal(reFavoriteCase.state.adjacent.previous?.id, "fav-a");
  assert.equal(reFavoriteCase.state.adjacent.next?.id, "fav-c");
});

test("F04 + F05: favorites group A -> sidebar group A -> open folder -> return preserves group A and shows folder children", () => {
  // 1. 收藏视图下已筛分组 A（同时带有类型=文件夹与标签），点击侧栏分组 A
  const filtersAfterSidebarClick = {
    type: "文件夹",
    tags: ["重点"],
    groupIds: getNextSidebarGroupIds({
      activeNav: "favorites",
      directoryView: null,
      currentGroupIds: ["group-a"],
      targetGroupId: "group-a",
    }),
  };
  assert.deepEqual(filtersAfterSidebarClick.groupIds, ["group-a"]);

  // 2. 在资料库分组 A 下进入文件夹，目录子项无 groupId / tags 且不是文件夹类型
  const folder = { id: "folder-a", name: "研究目录", kind: "folder", type: "文件夹", groupId: "group-a", tags: ["重点"] };
  const directoryView = {
    trail: [folder],
    entries: [
      { id: "child-1", name: "纪要.md", kind: "markdown", type: "Markdown", directoryId: "folder-a", relativePath: ["纪要.md"], groupId: null, tags: [] },
      { id: "child-2", name: "报告.pdf", kind: "pdf", type: "PDF 文档", directoryId: "folder-a", relativePath: ["报告.pdf"], groupId: null, tags: [] },
    ],
  };
  const directoryEffectiveFilters = getEffectiveLibraryFilters(filtersAfterSidebarClick, true, null);
  assert.deepEqual(directoryEffectiveFilters, { type: "", tags: [], groupIds: [] });

  const visibleChildren = filterEntries(directoryView.entries, {
    activeNav: "library",
    directory: true,
    directoryView,
    types: directoryEffectiveFilters.type ? [directoryEffectiveFilters.type] : [],
    tags: directoryEffectiveFilters.tags,
    groupIds: directoryEffectiveFilters.groupIds,
  });
  assert.deepEqual(visibleChildren.map((item) => item.id), ["child-1", "child-2"]);

  const directorySearchRequest = buildMetadataSearchQuery({
    activeNav: "library",
    searchQuery: "纪要",
    filters: directoryEffectiveFilters,
    directoryView,
  });
  assert.equal(directorySearchRequest.filter, "");
  assert.deepEqual(directorySearchRequest.groupIds, []);
  assert.deepEqual(directorySearchRequest.tags, []);
  assert.deepEqual(directorySearchRequest.targetDirectory, { directoryId: "folder-a", relativePath: [] });

  // 3. 返回主库后，原筛选仍完整保留
  const rootEffectiveFilters = getEffectiveLibraryFilters(filtersAfterSidebarClick, false, null);
  assert.deepEqual(rootEffectiveFilters, {
    type: "文件夹",
    tags: ["重点"],
    groupIds: ["group-a"],
  });
});

// ============================================================================
// F01：通知撤销严格绑定修订号并对接 B01 expectedRevision
// ============================================================================

test("F01: toast undo model binds only committed undo revisions and rejects non-undo or stale toasts", () => {
  assert.equal(normalizeToastUndoRevision(4), 4);
  assert.equal(normalizeToastUndoRevision(0), null);
  assert.equal(normalizeToastUndoRevision(-1), null);
  assert.equal(normalizeToastUndoRevision(1.5), null);
  assert.equal(normalizeToastUndoRevision("4"), null);

  assert.equal(getCommittedUndoRevision({ revision: 5, changedIds: ["file-1"] }), 5);
  assert.equal(getCommittedUndoRevision({ revision: 5, changedIds: [] }), null);
  assert.equal(getCommittedUndoRevision({ revision: 0, changedIds: ["file-1"] }), null);
  assert.equal(getCommittedUndoRevision(null), null);

  const undoStatus = { id: "undo-5", operation: "tags", count: 1 };
  assert.equal(
    canUndoToast({
      toast: { message: "标签已更新", tone: "success", undoRevision: 5 },
      undoStatus,
      currentRevision: 5,
    }),
    true,
  );
  // 批量操作部分成功（含跳过，warning 语义）只要实际产生了撤销记录且修订号一致，仍可撤销本次提交。
  assert.equal(
    canUndoToast({
      toast: { message: "批量添加标签完成：成功 2 项，跳过 1 项", tone: "warning", undoRevision: 5 },
      undoStatus,
      currentRevision: 5,
    }),
    true,
  );
  // 复制位置 / 保存设置等未产生撤销记录的新通知，即使当前 undoStatus 仍存在，也不显示撤销按钮。
  assert.equal(
    canUndoToast({
      toast: { message: "资料位置已复制", tone: "success", undoRevision: null },
      undoStatus,
      currentRevision: 5,
    }),
    false,
  );
  assert.equal(
    canUndoToast({
      toast: { message: "设置已保存", tone: "success", undoRevision: null },
      undoStatus,
      currentRevision: 5,
    }),
    false,
  );
  // 后续操作推进修订号后，旧通知不再匹配当前撤销项。
  assert.equal(
    canUndoToast({
      toast: { message: "标签已更新", tone: "success", undoRevision: 5 },
      undoStatus: { id: "undo-6", operation: "favorite", count: 1 },
      currentRevision: 6,
    }),
    false,
  );
  assert.equal(
    canUndoToast({
      toast: { message: "标签已更新", tone: "success", undoRevision: 5 },
      undoStatus: null,
      currentRevision: 5,
    }),
    false,
  );

  // 全局撤销与定向撤销参数解析：普通点击事件按全局撤销处理，显式但无效的 expectedRevision 绝不降级为全局撤销。
  assert.deepEqual(resolveUndoRequest(undefined), { targeted: false, expectedRevision: undefined });
  assert.deepEqual(resolveUndoRequest({ type: "click", target: {} }), { targeted: false, expectedRevision: undefined });
  assert.deepEqual(resolveUndoRequest({ expectedRevision: 5 }), { targeted: true, expectedRevision: 5 });
  assert.deepEqual(resolveUndoRequest(5), { targeted: true, expectedRevision: 5 });
  assert.deepEqual(resolveUndoRequest({ expectedRevision: null }), { targeted: true, expectedRevision: null });
  assert.deepEqual(resolveUndoRequest({ expectedRevision: 0 }), { targeted: true, expectedRevision: null });
  assert.deepEqual(resolveUndoRequest(Number.NaN), { targeted: true, expectedRevision: null });
});

async function mountUndoActionsHarness(t, ipcHandler) {
  const previousIsTauri = globalThis.isTauri;
  const previousNavigator = globalThis.navigator;
  globalThis.isTauri = true;
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      clipboard: {
        async writeText() {},
      },
    },
  });
  mockWindows("main");
  mockIPC((command, args) => {
    if (command === "plugin:event|listen" || command === "plugin:event|unlisten") return 1;
    return ipcHandler(command, args);
  });

  let state;
  const toasts = [];

  function Harness() {
    const [, setActiveNav] = useState("library");
    const [, setSelectedId] = useState("");
    const [, setSelectedIds] = useState([]);
    const [directoryView, setDirectoryView] = useState(null);
    const [, setDirectoryError] = useState(null);
    const [previewEntryId, setPreviewEntryId] = useState(null);

    const showToast = useCallback((message, options = {}) => {
      toasts.push({
        message,
        undoRevision: normalizeToastUndoRevision(options?.undoRevision),
      });
    }, []);

    const index = useIndexController({
      isTauriRuntime: true,
      initialFiles: [],
      setSelectedId,
      setPreviewEntryId,
      directoryView,
      refreshDirectory: async () => {},
      showToast,
    });

    const actions = useLibraryActions({
      isTauriRuntime: true,
      navigationContext: "library",
      files: index.files,
      getLatestFiles: index.getLatestFiles,
      setFiles: index.setFiles,
      settings: DEFAULT_SETTINGS,
      setActiveNav,
      setSelectedId,
      directoryView,
      setDirectoryView,
      setDirectoryError,
      previewEntryId,
      setPreviewEntryId,
      focusEntry: () => {},
      resetToLibrary: () => {},
      openDirectory: async () => true,
      invalidateDirectoryRequest: () => {},
      applyIndexSnapshot: index.applyIndexSnapshot,
      reloadIndexPreservingState: index.reloadIndexPreservingState,
      setSelectedIds,
      setIndexing: index.setIndexing,
      showToast,
    });

    state = { index, actions };
    return null;
  }

  let renderer;
  await act(async () => {
    renderer = create(createElement(Harness));
  });
  t.after(async () => {
    await act(async () => renderer.unmount());
    clearMocks();
    if (previousIsTauri === undefined) delete globalThis.isTauri;
    else globalThis.isTauri = previousIsTauri;
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: previousNavigator,
    });
  });

  return {
    get value() { return state; },
    toasts,
  };
}

test("F01: binds undo revision only to undo-producing mutations, blocks stale toast undo via B01, and keeps global undo", async (t) => {
  let revision = 1;
  let undoRecord = null;
  let files = [
    {
      id: "file-1",
      path: "C:\\资料\\方案.md",
      name: "方案.md",
      kind: "markdown",
      type: "Markdown",
      status: "已登记",
      size: 64,
      modifiedAt: 100,
      addedAt: 100,
      favorite: false,
      invalid: false,
      tags: ["初稿"],
      groupId: null,
    },
  ];
  const undoCalls = [];

  const harness = await mountUndoActionsHarness(t, (command, args) => {
    if (command === "load_file_index") {
      return {
        entries: files.map((item) => ({ ...item, tags: [...item.tags] })),
        groups: [],
        revision,
        recovery: null,
        undo: undoRecord && undoRecord.revision === revision
          ? { id: undoRecord.id, operation: undoRecord.operation, count: 1 }
          : null,
      };
    }
    if (command === "set_entry_tags") {
      const target = files.find((item) => item.id === args.fileId);
      const changed = JSON.stringify(target.tags) !== JSON.stringify(args.tags);
      if (changed) {
        const before = files.map((item) => ({ ...item, tags: [...item.tags] }));
        files = files.map((item) => item.id === args.fileId ? { ...item, tags: [...args.tags] } : item);
        revision += 1;
        undoRecord = { id: `undo-${revision}`, operation: "tags", revision, before };
      }
      const entry = files.find((item) => item.id === args.fileId);
      return { revision, changedIds: changed ? [args.fileId] : [], entry };
    }
    if (command === "set_favorite") {
      const target = files.find((item) => item.id === args.fileId);
      const changed = target.favorite !== args.favorite;
      if (changed) {
        const before = files.map((item) => ({ ...item, tags: [...item.tags] }));
        files = files.map((item) => item.id === args.fileId ? { ...item, favorite: args.favorite } : item);
        revision += 1;
        undoRecord = { id: `undo-${revision}`, operation: "favorite", revision, before };
      }
      const entry = files.find((item) => item.id === args.fileId);
      return { revision, changedIds: changed ? [args.fileId] : [], entry };
    }
    if (command === "undo_last") {
      undoCalls.push(args);
      if (!undoRecord || undoRecord.revision !== revision) {
        throw { code: "undo-unavailable", message: "撤销不可用", retryable: false, state: "unchanged" };
      }
      if (args?.expectedRevision !== undefined && args.expectedRevision !== undoRecord.revision) {
        throw { code: "undo-conflict", message: "撤销目标已发生变化", retryable: false, state: "unchanged" };
      }
      files = undoRecord.before;
      revision += 1;
      undoRecord = null;
      return { revision, changedIds: ["file-1"], entry: null };
    }
    throw new Error(`unexpected command: ${command}`);
  });

  // 1. 修改标签 -> 提交 rev 2，通知绑定 undoRevision=2 且匹配当前撤销项。
  await act(async () => {
    harness.value.actions.requestEditTags(harness.value.index.files[0]);
  });
  await act(async () => {
    harness.value.actions.setTagInput("重点");
  });
  await act(async () => {
    harness.value.actions.addTag();
  });
  await act(async () => {
    await harness.value.actions.confirmTags();
  });
  const tagToast = harness.toasts.at(-1);
  assert.equal(tagToast.message, "标签已更新");
  assert.equal(tagToast.undoRevision, 2);
  assert.equal(
    canUndoToast({
      toast: tagToast,
      undoStatus: harness.value.index.undoStatus,
      currentRevision: harness.value.index.latestRevision,
    }),
    true,
  );

  // 2. 复制位置 -> 新通知不带 undoRevision，即使 undoStatus 仍存在也不能显示撤销按钮。
  await act(async () => {
    await harness.value.actions.handleCopyLocation(harness.value.index.files[0], null);
  });
  const copyToast = harness.toasts.at(-1);
  assert.equal(copyToast.message, "资料位置已复制");
  assert.equal(copyToast.undoRevision, null);
  assert.equal(
    canUndoToast({
      toast: copyToast,
      undoStatus: harness.value.index.undoStatus,
      currentRevision: harness.value.index.latestRevision,
    }),
    false,
  );

  // 3. 无变化地重新保存标签 -> changedIds 为空，不绑定任何撤销修订号。
  await act(async () => {
    harness.value.actions.requestEditTags(harness.value.index.files[0]);
  });
  await act(async () => {
    await harness.value.actions.confirmTags();
  });
  assert.equal(harness.toasts.at(-1).undoRevision, null);

  // 4. 再执行收藏 -> 提交 rev 3；此时旧标签通知 rev 2 已不匹配，点击旧通知定向撤销会被 B01 拒绝且不回滚 rev 3。
  await act(async () => {
    await harness.value.actions.handleFavorite(harness.value.index.files[0]);
  });
  const favToast = harness.toasts.at(-1);
  assert.equal(favToast.message, "已加入收藏");
  assert.equal(favToast.undoRevision, 3);
  assert.equal(
    canUndoToast({
      toast: tagToast,
      undoStatus: harness.value.index.undoStatus,
      currentRevision: harness.value.index.latestRevision,
    }),
    false,
  );

  await act(async () => {
    await harness.value.actions.handleUndo({ expectedRevision: tagToast.undoRevision });
  });
  assert.deepEqual(undoCalls.at(-1), { expectedRevision: 2 });
  assert.equal(harness.value.index.files[0].favorite, true);
  assert.equal(harness.value.index.latestRevision, 3);
  assert.match(harness.toasts.at(-1).message, /撤销目标已经发生变化/);

  // 5. 对当前匹配的 rev 3 点击通知撤销 -> 传入 expectedRevision=3 并成功回滚收藏。
  await act(async () => {
    await harness.value.actions.handleUndo({ expectedRevision: favToast.undoRevision });
  });
  assert.deepEqual(undoCalls.at(-1), { expectedRevision: 3 });
  assert.equal(harness.value.index.files[0].favorite, false);
  assert.equal(harness.value.index.latestRevision, 4);
  assert.equal(harness.toasts.at(-1).undoRevision, null);

  // 6. 再次收藏（rev 5），通过不带参数的全局撤销（含误传点击事件）保留原语义，不传 expectedRevision。
  await act(async () => {
    await harness.value.actions.handleFavorite(harness.value.index.files[0]);
  });
  assert.equal(harness.value.index.latestRevision, 5);
  await act(async () => {
    await harness.value.actions.handleUndo({ type: "click", target: {} });
  });
  assert.deepEqual(undoCalls.at(-1), {});
  assert.equal(harness.value.index.files[0].favorite, false);
  assert.equal(harness.value.index.latestRevision, 6);
});

// ============================================================================
// F03：空库与有资料两处导入提示按阶段展示，并接入 B04 requested 回执
// ============================================================================

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

test("F03: empty-library and non-empty import notices render scanning cancel button and remove it during merging", async (t) => {
  const scanningProgress = {
    operationId: "recursive-import-1",
    phase: "scanning",
    scannedCount: 8,
    candidateCount: 5,
    acceptedCount: 4,
    skippedCount: 1,
    currentName: "报告.pdf",
    truncated: false,
    cancelled: false,
    timedOut: false,
  };
  const mergingProgress = {
    ...scanningProgress,
    phase: "merging",
    scannedCount: 15,
    candidateCount: 10,
    acceptedCount: 9,
    skippedCount: 1,
    currentName: null,
  };

  let cancelClicks = 0;
  const onCancel = () => { cancelClicks += 1; };

  function DualImportNoticeHarness({ recursiveImportProgress, indexing, cancelState }) {
    const view = getImportProgressView({ recursiveImportProgress, indexing, cancelState });
    return createElement(
      "div",
      null,
      createElement("div", { "data-testid": "non-empty-slot" }, createElement(ImportProgressBanner, { view, onCancel })),
      createElement(
        "div",
        { "data-testid": "empty-slot" },
        createElement("h2", null, view ? view.title : "把资料放进一个可检索的本地库"),
        createElement(EmptyImportProgress, { view, onCancel }),
      ),
    );
  }

  let renderer;
  await act(async () => {
    renderer = create(createElement(DualImportNoticeHarness, {
      recursiveImportProgress: scanningProgress,
      indexing: true,
      cancelState: "idle",
    }));
  });
  t.after(async () => { await act(async () => renderer.unmount()); });

  // 1. scanning 阶段：两处都显示「正在扫描文件夹...」与可点击的「取消扫描」按钮。
  const nonEmptySlot = () => renderer.root.find((node) => node.props?.["data-testid"] === "non-empty-slot");
  const emptySlot = () => renderer.root.find((node) => node.props?.["data-testid"] === "empty-slot");

  assert.equal(nonEmptySlot().find((node) => node.type === "strong").children.join(""), "正在扫描文件夹...");
  assert.equal(emptySlot().find((node) => node.type === "h2").children.join(""), "正在扫描文件夹...");
  const nonEmptyCancelBtn = nonEmptySlot().find((node) => node.type === "button");
  const emptyCancelBtn = emptySlot().find((node) => node.type === "button");
  assert.equal(nonEmptyCancelBtn.props.disabled, false);
  assert.equal(emptyCancelBtn.props.disabled, false);
  assert.equal(nonEmptyCancelBtn.children.join(""), "取消扫描");
  assert.equal(emptyCancelBtn.children.join(""), "取消扫描");
  await act(async () => {
    nonEmptyCancelBtn.props.onClick();
    emptyCancelBtn.props.onClick();
  });
  assert.equal(cancelClicks, 2);

  // 2. scanning 提交中 / 已受理取消：按钮禁用，防止重复点击。
  await act(async () => {
    renderer.update(createElement(DualImportNoticeHarness, {
      recursiveImportProgress: scanningProgress,
      indexing: true,
      cancelState: "requested",
    }));
  });
  assert.equal(nonEmptySlot().find((node) => node.type === "button").props.disabled, true);
  assert.equal(emptySlot().find((node) => node.type === "button").props.disabled, true);
  assert.equal(nonEmptySlot().find((node) => node.type === "button").children.join(""), "已请求取消");

  // 3. merging 阶段：两处都显示「正在写入索引...」，且均没有任何可点的取消按钮。
  await act(async () => {
    renderer.update(createElement(DualImportNoticeHarness, {
      recursiveImportProgress: mergingProgress,
      indexing: true,
      cancelState: "idle",
    }));
  });
  assert.equal(nonEmptySlot().find((node) => node.type === "strong").children.join(""), "正在写入索引...");
  assert.equal(emptySlot().find((node) => node.type === "h2").children.join(""), "正在写入索引...");
  assert.equal(nonEmptySlot().findAll((node) => node.type === "button").length, 0);
  assert.equal(emptySlot().findAll((node) => node.type === "button").length, 0);

  // 4. 普通非递归索引阶段：显示「正在建立本地索引...」，没有取消按钮。
  await act(async () => {
    renderer.update(createElement(DualImportNoticeHarness, {
      recursiveImportProgress: null,
      indexing: true,
      cancelState: "idle",
    }));
  });
  assert.equal(nonEmptySlot().find((node) => node.type === "strong").children.join(""), "正在建立本地索引...");
  assert.equal(emptySlot().find((node) => node.type === "h2").children.join(""), "正在建立本地索引...");
  assert.equal(nonEmptySlot().findAll((node) => node.type === "button").length, 0);
  assert.equal(emptySlot().findAll((node) => node.type === "button").length, 0);
});

async function mountRecursiveImportHarness(t, ipcHandler) {
  const previousIsTauri = globalThis.isTauri;
  globalThis.isTauri = true;
  mockWindows("main");
  mockIPC(ipcHandler, { shouldMockEvents: true });

  let state;
  const toasts = [];

  function Harness() {
    const [, setActiveNav] = useState("library");
    const [, setSelectedId] = useState("");
    const [, setSelectedIds] = useState([]);
    const [directoryView, setDirectoryView] = useState(null);
    const [, setDirectoryError] = useState(null);
    const [previewEntryId, setPreviewEntryId] = useState(null);

    const showToast = useCallback((message, options = {}) => {
      toasts.push({ message, tone: options?.tone ?? null });
    }, []);

    const index = useIndexController({
      isTauriRuntime: true,
      initialFiles: [],
      setSelectedId,
      setPreviewEntryId,
      directoryView,
      refreshDirectory: async () => {},
      showToast,
    });

    const actions = useLibraryActions({
      isTauriRuntime: true,
      navigationContext: "library",
      files: index.files,
      getLatestFiles: index.getLatestFiles,
      setFiles: index.setFiles,
      settings: DEFAULT_SETTINGS,
      setActiveNav,
      setSelectedId,
      directoryView,
      setDirectoryView,
      setDirectoryError,
      previewEntryId,
      setPreviewEntryId,
      focusEntry: () => {},
      resetToLibrary: () => {},
      openDirectory: async () => true,
      invalidateDirectoryRequest: () => {},
      applyIndexSnapshot: index.applyIndexSnapshot,
      reloadIndexPreservingState: index.reloadIndexPreservingState,
      setSelectedIds,
      setIndexing: index.setIndexing,
      showToast,
    });

    state = { index, actions };
    return null;
  }

  let renderer;
  await act(async () => {
    renderer = create(createElement(Harness));
  });
  t.after(async () => {
    await act(async () => renderer.unmount());
    clearMocks();
    if (previousIsTauri === undefined) delete globalThis.isTauri;
    else globalThis.isTauri = previousIsTauri;
  });

  return {
    get value() { return state; },
    toasts,
  };
}

test("F03: handles scanning cancellation, merging phase transition, late scanning events, and requested=false boundary clicks", async (t) => {
  let revision = 1;
  let importDeferred = null;
  let activeOpId = "";
  let cancelReply = { requested: true };
  let cancelDeferred = null;
  const cancelCalls = [];

  const sampleEntry = {
    id: "file-1",
    path: "C:\\资料\\方案.md",
    name: "方案.md",
    kind: "markdown",
    type: "Markdown",
    status: "已登记",
    size: 64,
    modifiedAt: 100,
    addedAt: 100,
    favorite: false,
    invalid: false,
    tags: [],
    groupId: null,
  };

  const harness = await mountRecursiveImportHarness(t, (command, args) => {
    if (command === "plugin:dialog|open") return ["C:\\资料\\研究目录"];
    if (command === "load_file_index") {
      return { entries: [sampleEntry], groups: [], revision, recovery: null, undo: null };
    }
    if (command === "import_folders_recursive") {
      activeOpId = args.operationId;
      importDeferred = deferred();
      return importDeferred.promise;
    }
    if (command === "cancel_batch_operation") {
      cancelCalls.push(args.operationId);
      if (cancelDeferred) return cancelDeferred.promise;
      return cancelReply;
    }
    if (command === "batch_set_favorite") {
      activeOpId = args.operationId;
      importDeferred = deferred();
      return importDeferred.promise;
    }
    throw new Error(`unexpected command: ${command}`);
  });

  // 场景 1：scanning 阶段发起取消，B04 返回 requested=true -> 标记已请求取消并提示；重复点击不重发 IPC；进入 merging 后忽略过期 scanning 事件。
  await act(async () => { await harness.value.actions.choosePaths("folder"); });
  let importPromise;
  await act(async () => {
    importPromise = harness.value.actions.confirmFolderImport("recursive");
  });
  assert.ok(activeOpId);
  assert.equal(harness.value.actions.recursiveImportProgress?.phase, "scanning");
  assert.equal(harness.value.actions.importCancelState, "idle");

  // 正常扫描中点击取消（requested=true）
  cancelReply = { requested: true };
  await act(async () => { await harness.value.actions.handleCancelImport(); });
  assert.deepEqual(cancelCalls, [activeOpId]);
  assert.equal(harness.value.actions.importCancelState, "requested");
  assert.match(harness.toasts.at(-1).message, /已请求取消扫描/);

  // 已受理后再次点击不重发 IPC
  await act(async () => { await harness.value.actions.handleCancelImport(); });
  assert.equal(cancelCalls.length, 1);

  // 后端发出 merging 进度事件 -> 前端切换至 merging 阶段
  await act(async () => {
    await emit("recursive-import-progress", {
      operationId: activeOpId,
      phase: "merging",
      scannedCount: 10,
      candidateCount: 6,
      acceptedCount: 4,
      skippedCount: 2,
      currentName: null,
      truncated: false,
      cancelled: true,
      timedOut: false,
    });
  });
  assert.equal(harness.value.actions.recursiveImportProgress?.phase, "merging");
  assert.equal(getImportProgressView({
    recursiveImportProgress: harness.value.actions.recursiveImportProgress,
    indexing: harness.value.index.indexing,
    cancelState: harness.value.actions.importCancelState,
  }).showCancel, false);

  // 迟到/乱序的旧 scanning 事件不能把 merging 退回 scanning
  await act(async () => {
    await emit("recursive-import-progress", {
      operationId: activeOpId,
      phase: "scanning",
      scannedCount: 9,
      candidateCount: 5,
      acceptedCount: 3,
      skippedCount: 2,
      currentName: "旧文件.md",
      truncated: false,
      cancelled: false,
      timedOut: false,
    });
  });
  assert.equal(harness.value.actions.recursiveImportProgress?.phase, "merging");

  // 结束第一次导入
  revision = 2;
  await act(async () => {
    importDeferred.resolve({
      operationId: activeOpId,
      revision: 2,
      scannedCount: 10,
      candidateCount: 6,
      indexedCount: 4,
      refreshedCount: 0,
      skippedCount: 2,
      skippedReasons: ["用户已取消"],
      truncated: false,
      cancelled: true,
      timedOut: false,
      addedIds: ["file-1"],
    });
    await importPromise;
  });
  assert.equal(harness.value.actions.recursiveImportProgress, null);
  assert.equal(harness.value.actions.importCancelState, "idle");

  // 场景 2：临界点击（scanning 刚结束、merging 事件尚未到达时点击取消）-> B04 返回 requested=false，绝不误报成功。
  cancelCalls.length = 0;
  await act(async () => { await harness.value.actions.choosePaths("folder"); });
  await act(async () => {
    importPromise = harness.value.actions.confirmFolderImport("recursive");
  });
  cancelDeferred = deferred();
  let cancelPromise;
  await act(async () => {
    cancelPromise = harness.value.actions.handleCancelImport();
  });
  assert.equal(harness.value.actions.importCancelState, "requesting");
  await act(async () => {
    cancelDeferred.resolve({ requested: false });
    await cancelPromise;
  });
  cancelDeferred = null;
  assert.deepEqual(cancelCalls, [activeOpId]);
  assert.equal(harness.value.actions.importCancelState, "idle");
  assert.doesNotMatch(harness.toasts.at(-1).message, /已请求取消扫描/);
  assert.match(harness.toasts.at(-1).message, /未被受理/);

  // 进入 merging 后直接调用 handleCancelImport 不会再发 IPC，并提示正在写入索引未受理。
  await act(async () => {
    await emit("recursive-import-progress", {
      operationId: activeOpId,
      phase: "merging",
      scannedCount: 12,
      candidateCount: 8,
      acceptedCount: 8,
      skippedCount: 0,
      currentName: null,
      truncated: false,
      cancelled: false,
      timedOut: false,
    });
  });
  await act(async () => { await harness.value.actions.handleCancelImport(); });
  assert.equal(cancelCalls.length, 1);
  assert.match(harness.toasts.at(-1).message, /正在写入索引.*未被受理/);

  revision = 3;
  await act(async () => {
    importDeferred.resolve({
      operationId: activeOpId,
      revision: 3,
      scannedCount: 12,
      candidateCount: 8,
      indexedCount: 8,
      refreshedCount: 0,
      skippedCount: 0,
      skippedReasons: [],
      truncated: false,
      cancelled: false,
      timedOut: false,
      addedIds: ["file-1"],
    });
    await importPromise;
  });

  // 场景 3：批量操作取消也接入 B04 requested 回执，requested=false 不误报成功。
  cancelCalls.length = 0;
  let batchPromise;
  await act(async () => {
    batchPromise = harness.value.actions.handleBatchFavorite(["file-1"], true);
  });
  cancelReply = { requested: false };
  await act(async () => { await harness.value.actions.handleCancelBatch(); });
  assert.equal(cancelCalls.length, 1);
  assert.doesNotMatch(harness.toasts.at(-1).message, /已请求取消批量操作/);
  assert.match(harness.toasts.at(-1).message, /未被受理/);

  cancelReply = { requested: true };
  await act(async () => { await harness.value.actions.handleCancelBatch(); });
  assert.equal(cancelCalls.length, 2);
  assert.match(harness.toasts.at(-1).message, /已请求取消批量操作/);

  revision = 4;
  await act(async () => {
    importDeferred.resolve({
      operationId: activeOpId,
      revision: 4,
      changedIds: ["file-1"],
      operation: "batch-favorite",
      results: [{ id: "file-1", status: "success", reason: null }],
      cancelled: false,
      timedOut: false,
    });
    await batchPromise;
  });
});
