import assert from "node:assert/strict";
import test from "node:test";
import { createElement, useCallback } from "react";
import { act, create } from "react-test-renderer";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import {
  completeOperationRecord,
  createOperationRecord,
  getOperationStatus,
  getOperationSummary,
  isOperationInProgress,
  removeClearedFinishedOperations,
  retainInProgressOperations,
  summarizeOperationItems,
  upsertOperationRecord,
} from "../src/features/operations/operationModel.js";
import { useOperationController } from "../src/features/operations/useOperationController.js";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.window = { crypto: globalThis.crypto };

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

async function mountOperationController(t, ipcHandler, { isTauriRuntime = true } = {}) {
  const previousIsTauri = globalThis.isTauri;
  globalThis.isTauri = isTauriRuntime;
  mockIPC(ipcHandler);
  let controller;
  const toasts = [];

  function Harness() {
    const showToast = useCallback((message) => {
      toasts.push(message);
    }, []);
    controller = useOperationController({ isTauriRuntime, showToast });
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
    get value() { return controller; },
    toasts,
    unmount: () => act(async () => renderer.unmount()),
  };
}

test("keeps partial, cancelled, and timed-out operation states explainable", () => {
  const started = createOperationRecord({ id: "batch-a", operation: "batch-tags", totalCount: 3, startedAt: 10 });
  const result = completeOperationRecord(started, {
    results: [
      { id: "file-a", status: "success", reason: null },
      { id: "file-b", status: "skipped", reason: "标签数量已达上限" },
      { id: "file-c", status: "failed", reason: "没有访问权限" },
    ],
    successCount: 1,
    skippedCount: 1,
    failedCount: 1,
    retryableIds: ["file-c"],
  });

  assert.equal(result.status, "partial-success");
  assert.equal(getOperationStatus(result), "partial-success");
  assert.equal(getOperationSummary(result), "成功 1 项，跳过 1 项，失败 1 项");
  assert.deepEqual(summarizeOperationItems(result.results), {
    totalCount: 3,
    successCount: 1,
    skippedCount: 1,
    failedCount: 1,
    retryableIds: ["file-c"],
  });
  assert.equal(getOperationStatus({ cancelled: true }), "cancelled");
  assert.equal(getOperationStatus({ timedOut: true }), "timed-out");
});

test("summarizes import limits and retains only the newest records", () => {
  const first = completeOperationRecord(
    createOperationRecord({ id: "import-a", operation: "import", startedAt: 1 }),
    { addedCount: 2, updatedCount: 1, successCount: 3, skippedCount: 2, truncated: true, skippedReasons: ["无法访问"] },
  );
  assert.equal(first.status, "partial-success");
  assert.equal(getOperationSummary(first), "新增 2 项，更新 1 项，跳过 2 项，达到本次上限");

  const records = upsertOperationRecord(upsertOperationRecord([], first), createOperationRecord({ id: "import-b", operation: "import", startedAt: 2 }));
  assert.deepEqual(records.map((record) => record.id), ["import-b", "import-a"]);
});

test("summarizes recursive import operations as index-only work", () => {
  const record = completeOperationRecord(
    createOperationRecord({ id: "recursive-import-a", operation: "recursive-import" }),
    {
      totalCount: 8,
      addedCount: 3,
      updatedCount: 1,
      successCount: 4,
      skippedCount: 2,
      skippedReasons: ["文件类型不在导入范围"],
      retryableIds: ["recursive-import-a"],
      message: "策略：已支持预览格式；扫描 8 项，发现 6 个普通文件。",
    },
  );
  assert.equal(getOperationSummary(record), "新增 3 项，更新 1 项，跳过 2 项");
  assert.equal(record.retryableIds[0], "recursive-import-a");
});

test("F02: finished-only clear helpers keep active, newly finished, and retried operations", () => {
  const active = createOperationRecord({ id: "scan-1", operation: "recursive-import", startedAt: 30 });
  const oldDone = completeOperationRecord(
    createOperationRecord({ id: "old-1", operation: "import", startedAt: 10 }),
    { status: "success", finishedAt: 15 },
  );
  const retriedBefore = completeOperationRecord(
    createOperationRecord({ id: "scan-retry", operation: "recursive-import", startedAt: 20 }),
    { status: "partial-success", finishedAt: 25, retryableIds: ["scan-retry"] },
  );
  const retriedAfter = completeOperationRecord(
    createOperationRecord({ id: "scan-retry", operation: "recursive-import", startedAt: 40 }),
    { status: "success", finishedAt: 45 },
  );

  assert.equal(isOperationInProgress(active), true);
  assert.equal(isOperationInProgress(oldDone), false);
  assert.deepEqual(retainInProgressOperations([active, oldDone]).map((item) => item.id), ["scan-1"]);

  const clearable = new Map([
    [oldDone.id, { startedAt: oldDone.startedAt, finishedAt: oldDone.finishedAt }],
    [retriedBefore.id, { startedAt: retriedBefore.startedAt, finishedAt: retriedBefore.finishedAt }],
  ]);
  const completedDuringClear = completeOperationRecord(active, { status: "partial-success", finishedAt: 35, retryableIds: ["scan-1"] });

  assert.deepEqual(
    removeClearedFinishedOperations([retriedAfter, completedDuringClear, oldDone], clearable).map((item) => item.id),
    ["scan-retry", "scan-1"],
  );
});

test("F02: clearing history during an active scan keeps the same ID, writes back results, and survives reload", async (t) => {
  let persistedRecords = [
    completeOperationRecord(
      createOperationRecord({ id: "old-finished", operation: "import", startedAt: 10 }),
      { status: "success", addedCount: 2, successCount: 2, finishedAt: 11 },
    ),
    completeOperationRecord(
      createOperationRecord({ id: "old-interrupted", operation: "recursive-import", startedAt: 12 }),
      { status: "timed-out", timedOut: true, finishedAt: 13, message: "应用退出前操作未完成，请重试" },
    ),
  ];
  const ipcTrace = [];

  const handleIpc = (command, args) => {
    if (command === "load_operation_history") {
      ipcTrace.push(["load"]);
      return { records: persistedRecords.map((item) => ({ ...item })), warning: null };
    }
    if (command === "save_operation_record") {
      ipcTrace.push(["save", args.record.id, args.record.status]);
      persistedRecords = upsertOperationRecord(persistedRecords, args.record);
      return args.record;
    }
    if (command === "clear_operation_history") {
      ipcTrace.push(["clear"]);
      persistedRecords = persistedRecords.filter((record) => record.status === "in-progress");
      return null;
    }
    throw new Error(`unexpected command: ${command}`);
  };

  const harness = await mountOperationController(t, handleIpc);
  assert.deepEqual(harness.value.records.map((record) => record.id), ["old-interrupted", "old-finished"]);

  await act(async () => {
    harness.value.startOperation({ id: "scan-1", operation: "recursive-import" });
  });
  assert.equal(harness.value.records[0].id, "scan-1");
  assert.equal(harness.value.records[0].status, "in-progress");

  // 扫描进行中清除历史：只清除已完结记录，保留进行中任务及原 ID。
  await act(async () => {
    await harness.value.clearHistory();
  });
  assert.deepEqual(harness.value.records.map((record) => [record.id, record.status]), [["scan-1", "in-progress"]]);
  assert.deepEqual(persistedRecords.map((record) => [record.id, record.status]), [["scan-1", "in-progress"]]);
  assert.match(harness.toasts.at(-1), /进行中任务将继续保留/);

  // 扫描完成后写回最终结果与重试入口。
  await act(async () => {
    harness.value.finishOperation("scan-1", {
      status: "partial-success",
      totalCount: 5,
      addedCount: 3,
      successCount: 3,
      skippedCount: 2,
      skippedReasons: ["文件类型不在导入范围"],
      retryableIds: ["scan-1"],
      message: "扫描完成，部分项已跳过",
    });
  });
  assert.equal(harness.value.records.length, 1);
  assert.equal(harness.value.records[0].id, "scan-1");
  assert.equal(harness.value.records[0].status, "partial-success");
  assert.deepEqual(harness.value.records[0].retryableIds, ["scan-1"]);
  assert.deepEqual(persistedRecords.map((record) => [record.id, record.status]), [["scan-1", "partial-success"]]);
  assert.deepEqual(ipcTrace, [
    ["load"],
    ["save", "scan-1", "in-progress"],
    ["clear"],
    ["save", "scan-1", "partial-success"],
  ]);

  // 重新读取历史仍有扫描最终结果。
  await harness.unmount();
  const reloaded = await mountOperationController(t, handleIpc);
  assert.deepEqual(reloaded.value.records.map((record) => [record.id, record.status]), [["scan-1", "partial-success"]]);
  assert.deepEqual(reloaded.value.records[0].retryableIds, ["scan-1"]);
});

test("F02: serializes clearHistory in the persist queue when an active task finishes mid-clear", async (t) => {
  let persistedRecords = [
    completeOperationRecord(
      createOperationRecord({ id: "old-1", operation: "import", startedAt: 10 }),
      { status: "success", finishedAt: 11 },
    ),
  ];
  const clearGate = deferred();
  const ipcTrace = [];

  const harness = await mountOperationController(t, (command, args) => {
    if (command === "load_operation_history") {
      return { records: persistedRecords.map((item) => ({ ...item })), warning: null };
    }
    if (command === "save_operation_record") {
      ipcTrace.push(["save", args.record.id, args.record.status]);
      persistedRecords = upsertOperationRecord(persistedRecords, args.record);
      return args.record;
    }
    if (command === "clear_operation_history") {
      ipcTrace.push(["clear-start"]);
      return clearGate.promise.then(() => {
        persistedRecords = persistedRecords.filter((record) => record.status === "in-progress");
        ipcTrace.push(["clear-done"]);
        return null;
      });
    }
    throw new Error(`unexpected command: ${command}`);
  });

  await act(async () => {
    harness.value.startOperation({ id: "scan-race", operation: "recursive-import" });
  });

  let clearPromise;
  await act(async () => {
    clearPromise = harness.value.clearHistory();
  });
  assert.deepEqual(ipcTrace, [["save", "scan-race", "in-progress"], ["clear-start"]]);

  // 在 clear_operation_history 尚未返回时，扫描任务完成。
  await act(async () => {
    harness.value.finishOperation("scan-race", {
      status: "partial-success",
      addedCount: 2,
      successCount: 2,
      skippedCount: 1,
      retryableIds: ["scan-race"],
    });
  });
  // 因为清理与写入共享队列，完成态写入必须排在清理之后。
  assert.deepEqual(ipcTrace, [["save", "scan-race", "in-progress"], ["clear-start"]]);

  await act(async () => {
    clearGate.resolve();
    await clearPromise;
  });
  assert.deepEqual(ipcTrace, [
    ["save", "scan-race", "in-progress"],
    ["clear-start"],
    ["clear-done"],
    ["save", "scan-race", "partial-success"],
  ]);
  assert.deepEqual(harness.value.records.map((record) => [record.id, record.status]), [["scan-race", "partial-success"]]);
  assert.deepEqual(persistedRecords.map((record) => [record.id, record.status]), [["scan-race", "partial-success"]]);
});

test("F02: failed clear keeps state intact and stale in-progress save never reverts completed record", async (t) => {
  let persistedRecords = [
    completeOperationRecord(
      createOperationRecord({ id: "old-1", operation: "import", startedAt: 10 }),
      { status: "success", finishedAt: 11 },
    ),
  ];
  const firstStartSave = deferred();
  let saveCalls = 0;

  const harness = await mountOperationController(t, (command, args) => {
    if (command === "load_operation_history") {
      return { records: persistedRecords.map((item) => ({ ...item })), warning: null };
    }
    if (command === "save_operation_record") {
      saveCalls += 1;
      if (saveCalls === 1) {
        return firstStartSave.promise.then(() => {
          persistedRecords = upsertOperationRecord(persistedRecords, args.record);
          return args.record;
        });
      }
      persistedRecords = upsertOperationRecord(persistedRecords, args.record);
      return args.record;
    }
    if (command === "clear_operation_history") {
      throw { code: "storage-write", message: "磁盘写入失败", retryable: true, state: "unchanged" };
    }
    throw new Error(`unexpected command: ${command}`);
  });

  // 1. 起始保存挂起期间操作已完成：旧 in-progress 保存返回后不得把内存回退为 in-progress。
  await act(async () => {
    harness.value.startOperation({ id: "fast-1", operation: "favorite", totalCount: 1 });
    harness.value.finishOperation("fast-1", { status: "success", totalCount: 1, successCount: 1 });
  });
  assert.equal(harness.value.records[0].status, "success");

  await act(async () => {
    firstStartSave.resolve();
  });
  assert.equal(harness.value.records[0].status, "success");

  // 2. 清除失败时不清空内存，也不阻塞后续任务落盘。
  await act(async () => {
    harness.value.startOperation({ id: "scan-2", operation: "recursive-import" });
  });
  await act(async () => {
    await harness.value.clearHistory();
  });
  assert.equal(harness.value.records.some((record) => record.id === "old-1"), true);
  assert.equal(harness.value.records.some((record) => record.id === "scan-2"), true);
  assert.ok(harness.value.historyWarning);

  await act(async () => {
    harness.value.finishOperation("scan-2", { status: "success", addedCount: 1, successCount: 1 });
  });
  assert.equal(harness.value.records.find((record) => record.id === "scan-2")?.status, "success");
  assert.equal(persistedRecords.find((record) => record.id === "scan-2")?.status, "success");
});
