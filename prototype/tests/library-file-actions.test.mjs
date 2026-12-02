import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { act, create } from "react-test-renderer";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import {
  getNavigationViewKey,
  isSameRepositionContext,
  useLibraryReposition,
} from "../src/features/library/useLibraryReposition.js";
import { createLibraryFileActions } from "../src/features/library/useLibraryFileActions.js";
import { libraryRepository } from "../src/features/library/libraryRepository.js";
import { parseIndexSnapshot, parseTargetMutationResult } from "../src/lib/ipcContracts.js";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.window = {};
const entry = (id, kind = "text") => ({ id, name: `${id}.txt`, path: `C:\\fixtures\\${id}`, kind, type: "TXT", size: 1, modifiedAt: 1, addedAt: 1, status: "路径失效", invalid: true });
const deferred = () => { let resolve; const promise = new Promise((yes) => { resolve = yes; }); return { promise, resolve }; };

async function mount(t, handler, initialOptions = {}) {
  const calls = [];
  let actions;
  let options = {
    files: [entry("file"), entry("folder", "folder")],
    navigationContext: "library",
    ...initialOptions,
  };
  mockIPC(handler);
  function Harness() {
    actions = useLibraryReposition({
      isTauriRuntime: true,
      fileActions: createLibraryFileActions(libraryRepository),
      reloadIndexPreservingState: async (revision, reloadOptions) => {
        calls.push(["reload", revision, reloadOptions]);
        return true;
      },
      invalidateDirectoryRequest: () => calls.push(["invalidate"]),
      setPreviewEntryId: () => calls.push(["preview"]),
      setSelectedId: (id) => calls.push(["select", id]),
      setDirectoryError: (value) => calls.push(["directoryError", value]),
      showToast: (message) => calls.push(["toast", message]),
      ...options,
    });
    return null;
  }
  let renderer; await act(async () => { renderer = create(createElement(Harness)); });
  t.after(async () => { await act(async () => renderer.unmount()); clearMocks(); });
  return { calls, get actions() { return actions; }, update: async (next) => { options = { ...options, ...next }; await act(async () => renderer.update(createElement(Harness))); } };
}

test("reposition picker selects file or folder mode and cancellation leaves state unchanged", async (t) => {
  const pickers = [], mutations = [];
  const app = await mount(t, (command, args) => {
    if (command === "plugin:dialog|open") { pickers.push(args.options); return pickers.length === 3 ? null : "C:\\fixtures\\new"; }
    mutations.push(args); return { revision: 4, changedIds: [args.fileId], entry: { ...entry(args.fileId), invalid: false } };
  });
  await act(async () => app.actions.openRepositionPicker(entry("file")));
  await act(async () => app.actions.openRepositionPicker(entry("folder", "folder")));
  const before = app.calls.length;
  await act(async () => app.actions.openRepositionPicker(entry("file")));
  assert.deepEqual(pickers.map((value) => [value.directory, value.multiple]), [[false, false], [true, false], [false, false]]);
  assert.deepEqual(mutations.map((value) => value.fileId), ["file", "folder"]);
  assert.equal(app.calls.length, before);
  assert.ok(app.calls.find(([name, revision]) => name === "reload" && revision === 4));
});

test("late picker results cannot target another record or replace a newer navigation context", async (t) => {
  const pickers = [], mutations = [];
  const app = await mount(t, (command, args) => {
    if (command === "plugin:dialog|open") { const request = deferred(); pickers.push(request); return request.promise; }
    mutations.push(args); return { revision: 3, changedIds: [args.fileId], entry: entry(args.fileId) };
  });
  let first, second;
  await act(async () => { first = app.actions.openRepositionPicker(entry("file")); second = app.actions.openRepositionPicker(entry("folder", "folder")); });
  await act(async () => { pickers[0].resolve("C:\\fixtures\\old"); await first; });
  assert.equal(mutations.length, 0);
  await app.update({ navigationContext: "favorites" });
  await act(async () => { pickers[1].resolve("C:\\fixtures\\late"); await second; });
  assert.equal(mutations.length, 0); assert.equal(app.calls.length, 0);
  await act(async () => { first = app.actions.openRepositionPicker(entry("file")); });
  await app.update({ files: [{ ...entry("file"), invalid: false }] });
  await act(async () => { pickers[2].resolve("C:\\fixtures\\unneeded"); await first; });
  assert.equal(mutations.length, 0);
});

test("wrong mutation identity is rejected before applying a file action", async (t) => {
  const app = await mount(t, (command) => command === "plugin:dialog|open" ? "C:\\fixtures\\new" : { revision: 3, changedIds: ["file"], entry: entry("wrong") });
  await act(async () => app.actions.openRepositionPicker(entry("file")));
  assert.equal(app.calls.filter(([name]) => name !== "toast").length, 0);
  assert.throws(() => parseTargetMutationResult({ revision: 1, entry: entry("file"), changedIds: ["wrong"] }, "file", "rename_indexed_file"));
});

test("pending recovery exposes controlled target IDs separately from a blocked index", () => {
  const recovery = { required: true, issue: "请核对", backupCreated: false, pendingOperations: 1, pendingFileIds: ["file"], indexBlocked: false };
  const result = parseIndexSnapshot({ revision: 1, entries: [entry("file")], groups: [], recovery });
  assert.equal(result.recovery.indexBlocked, false);
  assert.deepEqual(result.recovery.pendingFileIds, ["file"]);
  assert.throws(() => parseIndexSnapshot({ revision: 1, entries: [], recovery: { ...recovery, pendingOperations: 0 } }));
});

test("reposition refreshes a stale valid registered folder first and opens picker once confirmed invalid", async (t) => {
  const staleFolder = { ...entry("folder", "folder"), invalid: false, status: "已登记" };
  let latestFiles = [staleFolder];
  const events = [];
  const app = await mount(t, (command, args) => {
    events.push(command);
    if (command === "refresh_index") {
      return { revision: 5, changedIds: ["folder"], changedCount: 1, invalidCount: 1, recoveredCount: 0 };
    }
    if (command === "plugin:dialog|open") {
      assert.equal(args.options.directory, true);
      return "C:\\fixtures\\moved-folder";
    }
    if (command === "reposition_file") {
      return { revision: 6, changedIds: ["folder"], entry: { ...staleFolder, path: args.newPath, invalid: false } };
    }
    throw new Error(`unexpected command: ${command}`);
  }, {
    files: [staleFolder],
    getLatestFiles: () => latestFiles,
    navigationContext: JSON.stringify(["library", null, "folder", "folder"]),
    reloadIndexPreservingState: async (revision, reloadOptions) => {
      events.push(["reload", revision, Boolean(reloadOptions?.restart)]);
      if (revision === 5) latestFiles = [{ ...staleFolder, invalid: true, status: "路径失效" }];
      if (revision === 6) latestFiles = [{ ...staleFolder, path: "C:\\fixtures\\moved-folder", invalid: false }];
      return true;
    },
  });

  await act(async () => app.actions.openRepositionPicker(staleFolder));
  assert.deepEqual(events, [
    "refresh_index",
    ["reload", 5, true],
    "plugin:dialog|open",
    "reposition_file",
    ["reload", 6, false],
  ]);
  assert.ok(app.calls.some(([name, message]) => name === "toast" && message === "路径已更新"));
  assert.ok(app.calls.some(([name, value]) => name === "directoryError" && value === null));
});

test("reposition skips picker when refresh confirms folder is accessible, rejects unregistered children, and aborts on nav change during refresh", async (t) => {
  const validFolder = { ...entry("folder", "folder"), invalid: false, status: "已登记" };
  let latestFiles = [validFolder];
  let openCalls = 0;
  let refreshDeferred = null;
  const app = await mount(t, (command) => {
    if (command === "refresh_index") {
      if (refreshDeferred) return refreshDeferred.promise;
      return { revision: 2, changedIds: [], changedCount: 0, invalidCount: 0, recoveredCount: 0 };
    }
    if (command === "plugin:dialog|open") {
      openCalls += 1;
      return "C:\\fixtures\\should-not-open";
    }
    throw new Error(`unexpected command: ${command}`);
  }, {
    files: [validFolder],
    getLatestFiles: () => latestFiles,
    navigationContext: JSON.stringify(["library", null, "folder", null]),
    reloadIndexPreservingState: async () => true,
  });

  // 1. Unregistered directory child is rejected immediately.
  await act(async () => app.actions.openRepositionPicker({
    ...entry("sub", "folder"),
    directoryId: "folder",
    relativePath: ["sub"],
  }));
  assert.equal(openCalls, 0);
  assert.equal(app.calls.length, 0);

  // 2. Folder is still accessible after refresh -> clears directoryError and toasts without opening picker.
  await act(async () => app.actions.openRepositionPicker(validFolder));
  assert.equal(openCalls, 0);
  assert.ok(app.calls.some(([name, value]) => name === "directoryError" && value === null));
  assert.ok(app.calls.some(([name, message]) => name === "toast" && message === "原路径当前可访问，无需重新定位"));

  // 3. Entry removed after refresh -> toasts missing entry and does not open picker.
  latestFiles = [];
  await act(async () => app.actions.openRepositionPicker(validFolder));
  assert.equal(openCalls, 0);
  assert.ok(app.calls.some(([name, message]) => name === "toast" && message === "资料已不存在，请刷新索引"));

  // 4. Switching navigation view while refresh is in flight aborts picker opening.
  latestFiles = [{ ...validFolder, invalid: false }];
  refreshDeferred = deferred();
  let pending;
  await act(async () => { pending = app.actions.openRepositionPicker(validFolder); });
  await app.update({ navigationContext: JSON.stringify(["favorites", null, "folder", null]) });
  latestFiles = [{ ...validFolder, invalid: true }];
  await act(async () => {
    refreshDeferred.resolve({ revision: 3, changedIds: ["folder"], changedCount: 1, invalidCount: 1, recoveredCount: 0 });
    await pending;
  });
  assert.equal(openCalls, 0);
});

test("reposition navigation helpers distinguish view switches from clearing the target entry preview", () => {
  const before = JSON.stringify(["library", null, "file-1", "file-1"]);
  const afterPreviewClosed = JSON.stringify(["library", null, "file-1", null]);
  const afterNavSwitch = JSON.stringify(["favorites", null, "file-1", null]);
  const afterDirOpen = JSON.stringify(["library", "[\"dir\",[]]", "file-1", null]);
  const afterSelectionSwitch = JSON.stringify(["library", null, "file-2", null]);

  assert.equal(getNavigationViewKey(before), getNavigationViewKey(afterPreviewClosed));
  assert.notEqual(getNavigationViewKey(before), getNavigationViewKey(afterNavSwitch));
  assert.notEqual(getNavigationViewKey(before), getNavigationViewKey(afterDirOpen));
  assert.equal(isSameRepositionContext(before, afterPreviewClosed, "file-1"), true);
  assert.equal(isSameRepositionContext(before, afterNavSwitch, "file-1"), false);
  assert.equal(isSameRepositionContext(before, afterDirOpen, "file-1"), false);
  assert.equal(isSameRepositionContext(before, afterSelectionSwitch, "file-1"), false);
  assert.equal(isSameRepositionContext("library", "favorites", "file-1"), false);
});

test("newer reposition request supersedes an in-flight refresh preparation and tolerates own preview closing during picker", async (t) => {
  const staleFolder = { ...entry("folder", "folder"), invalid: false, status: "已登记" };
  const invalidFile = entry("file");
  let latestFiles = [staleFolder, invalidFile];
  const refreshFirst = deferred();
  const pickerSecond = deferred();
  const pickers = [];
  const mutations = [];
  const app = await mount(t, (command, args) => {
    if (command === "refresh_index") return refreshFirst.promise;
    if (command === "plugin:dialog|open") {
      pickers.push(args.options);
      return pickerSecond.promise;
    }
    if (command === "reposition_file") {
      mutations.push(args);
      return { revision: 8, changedIds: [args.fileId], entry: { ...entry(args.fileId), invalid: false } };
    }
    throw new Error(`unexpected command: ${command}`);
  }, {
    files: latestFiles,
    getLatestFiles: () => latestFiles,
    navigationContext: JSON.stringify(["library", null, "file", "file"]),
    reloadIndexPreservingState: async () => true,
  });

  let firstCall, secondCall;
  await act(async () => {
    firstCall = app.actions.openRepositionPicker(staleFolder);
    secondCall = app.actions.openRepositionPicker(invalidFile);
  });
  latestFiles = [{ ...staleFolder, invalid: true }, invalidFile];
  await act(async () => {
    refreshFirst.resolve({ revision: 7, changedIds: ["folder"], changedCount: 1, invalidCount: 2, recoveredCount: 0 });
    await firstCall;
  });
  // First call's refresh finished after secondCall started -> must NOT open a second picker!
  assert.equal(pickers.length, 1);
  assert.equal(pickers[0].directory, false);

  // Own preview closes while picker is open -> reposition still succeeds.
  await app.update({ navigationContext: JSON.stringify(["library", null, "file", null]) });
  await act(async () => {
    pickerSecond.resolve("C:\\fixtures\\file-relocated.txt");
    await secondCall;
  });
  assert.deepEqual(mutations.map((m) => [m.fileId, m.newPath]), [["file", "C:\\fixtures\\file-relocated.txt"]]);
});
