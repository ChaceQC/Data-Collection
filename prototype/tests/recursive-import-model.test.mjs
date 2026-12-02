import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_RECURSIVE_IMPORT_POLICY,
  describeRecursiveImportPolicy,
  getImportProgressView,
  getRecursiveImportFolderName,
  isRecursiveImportCancellable,
  mergeRecursiveImportProgress,
  normalizeRecursiveImportPolicy,
  resolveCancelOperationFeedback,
} from "../src/features/library/recursiveImportModel.js";

test("normalizes recursive import policy at the frontend boundary", () => {
  assert.deepEqual(normalizeRecursiveImportPolicy({ maxDepth: 999, maxEntries: 0, skipHidden: false, includeUnsupported: true }), {
    maxDepth: 64,
    maxEntries: 1,
    skipHidden: false,
    includeUnsupported: true,
  });
  assert.deepEqual(normalizeRecursiveImportPolicy(), DEFAULT_RECURSIVE_IMPORT_POLICY);
  assert.match(describeRecursiveImportPolicy(DEFAULT_RECURSIVE_IMPORT_POLICY), /已支持预览格式/);
});

test("shows only a folder name in the import strategy dialog", () => {
  assert.equal(getRecursiveImportFolderName("C:\\资料\\研究 计划\\"), "研究 计划");
  assert.equal(getRecursiveImportFolderName("\\\\server\\share\\资料"), "资料");
  assert.equal(getRecursiveImportFolderName(""), "所选文件夹");
});

test("F03: models recursive import phases, monotonic progress merges, and cancel feedback", () => {
  const scanning = {
    operationId: "op-1",
    phase: "scanning",
    scannedCount: 12,
    candidateCount: 8,
    acceptedCount: 5,
    skippedCount: 3,
    currentName: "方案.md",
    truncated: false,
    cancelled: false,
    timedOut: false,
  };
  const merging = {
    ...scanning,
    phase: "merging",
    scannedCount: 20,
    candidateCount: 14,
    acceptedCount: 10,
    skippedCount: 4,
    currentName: null,
  };

  assert.equal(isRecursiveImportCancellable(scanning), true);
  assert.equal(isRecursiveImportCancellable(merging), false);
  assert.equal(isRecursiveImportCancellable({ ...merging, phase: "completed" }), false);
  assert.equal(isRecursiveImportCancellable({ ...merging, phase: "failed" }), false);
  assert.equal(isRecursiveImportCancellable(null), false);

  // 同一任务的阶段单调推进，延迟的 scanning 事件不会回退 merging。
  const merged = mergeRecursiveImportProgress(scanning, merging);
  assert.equal(merged.phase, "merging");
  assert.equal(mergeRecursiveImportProgress(merged, scanning), merged);
  // 新任务允许重新从 scanning 开始。
  const nextTask = mergeRecursiveImportProgress(merged, { ...scanning, operationId: "op-2" });
  assert.equal(nextTask.operationId, "op-2");
  assert.equal(nextTask.phase, "scanning");

  // 统一视图模型覆盖空闲、普通索引、扫描中（可取消/提交中/已受理）和合并中（无取消按钮）。
  assert.equal(getImportProgressView({ recursiveImportProgress: null, indexing: false }), null);
  const plainIndexView = getImportProgressView({ recursiveImportProgress: null, indexing: true });
  assert.equal(plainIndexView.title, "正在建立本地索引...");
  assert.equal(plainIndexView.showDetails, false);
  assert.equal(plainIndexView.showCancel, false);

  const scanView = getImportProgressView({ recursiveImportProgress: scanning, indexing: true, cancelState: "idle" });
  assert.equal(scanView.title, "正在扫描文件夹...");
  assert.match(scanView.detail, /已检查 12 项.*方案\.md/);
  assert.equal(scanView.showCancel, true);
  assert.equal(scanView.cancelDisabled, false);
  assert.equal(scanView.cancelLabel, "取消扫描");

  const requestingView = getImportProgressView({ recursiveImportProgress: scanning, indexing: true, cancelState: "requesting" });
  assert.equal(requestingView.showCancel, true);
  assert.equal(requestingView.cancelDisabled, true);
  assert.equal(requestingView.cancelLabel, "正在取消...");

  const requestedView = getImportProgressView({ recursiveImportProgress: scanning, indexing: true, cancelState: "requested" });
  assert.equal(requestedView.showCancel, true);
  assert.equal(requestedView.cancelDisabled, true);
  assert.equal(requestedView.cancelLabel, "已请求取消");

  const mergeView = getImportProgressView({ recursiveImportProgress: merging, indexing: true, cancelState: "idle" });
  assert.equal(mergeView.title, "正在写入索引...");
  assert.match(mergeView.detail, /正在写入 10 项/);
  assert.equal(mergeView.showCancel, false);
  assert.equal(mergeView.cancelDisabled, true);

  const cancelledMergeView = getImportProgressView({
    recursiveImportProgress: { ...merging, cancelled: true },
    indexing: true,
    cancelState: "requested",
  });
  assert.equal(cancelledMergeView.title, "正在写入索引...");
  assert.match(cancelledMergeView.detail, /已停止扫描，正在写入 10 项/);
  assert.equal(cancelledMergeView.showCancel, false);

  // 取消回执文案准确区分已受理与未受理。
  assert.equal(resolveCancelOperationFeedback({ kind: "import", requested: true, phase: "scanning" }).accepted, true);
  assert.match(resolveCancelOperationFeedback({ kind: "import", requested: true, phase: "scanning" }).message, /已请求取消扫描/);
  assert.equal(resolveCancelOperationFeedback({ kind: "import", requested: false, phase: "scanning" }).accepted, false);
  assert.match(resolveCancelOperationFeedback({ kind: "import", requested: false, phase: "scanning" }).message, /未被受理/);
  assert.match(resolveCancelOperationFeedback({ kind: "import", requested: false, phase: "merging" }).message, /正在写入索引.*未被受理/);
  assert.equal(resolveCancelOperationFeedback({ kind: "batch", requested: true }).accepted, true);
  assert.equal(resolveCancelOperationFeedback({ kind: "batch", requested: false }).accepted, false);
  assert.match(resolveCancelOperationFeedback({ kind: "batch", requested: false }).message, /未被受理/);
});
