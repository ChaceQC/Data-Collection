export const DEFAULT_RECURSIVE_IMPORT_POLICY = Object.freeze({
  maxDepth: 32,
  maxEntries: 20_000,
  skipHidden: true,
  includeUnsupported: false,
});

export const RECURSIVE_IMPORT_DEPTH_OPTIONS = Object.freeze([8, 16, 32, 64]);
export const RECURSIVE_IMPORT_ENTRY_OPTIONS = Object.freeze([2_000, 10_000, 20_000]);

const RECURSIVE_IMPORT_PHASE_ORDER = Object.freeze({
  scanning: 0,
  merging: 1,
  completed: 2,
  failed: 2,
});

export function normalizeRecursiveImportPolicy(value = {}) {
  const source = value || {};
  return {
    maxDepth: clampInteger(source.maxDepth, 1, 64, DEFAULT_RECURSIVE_IMPORT_POLICY.maxDepth),
    maxEntries: clampInteger(source.maxEntries, 1, 20_000, DEFAULT_RECURSIVE_IMPORT_POLICY.maxEntries),
    skipHidden: source.skipHidden !== false,
    includeUnsupported: source.includeUnsupported === true,
  };
}

export function describeRecursiveImportPolicy(value) {
  const policy = normalizeRecursiveImportPolicy(value);
  const typeScope = policy.includeUnsupported ? "所有普通文件" : "已支持预览格式";
  const hiddenRule = policy.skipHidden ? "跳过隐藏和系统项" : "不额外跳过隐藏项";
  return `${typeScope}，${hiddenRule}，最多 ${policy.maxEntries} 项，最多 ${policy.maxDepth} 层`;
}

export function getRecursiveImportFolderName(path) {
  const normalized = String(path || "").replace(/[\\/]+$/, "");
  return normalized.split(/[\\/]/).filter(Boolean).at(-1) || "所选文件夹";
}

export function isRecursiveImportCancellable(progress) {
  return progress?.phase === "scanning";
}

export function mergeRecursiveImportProgress(current, incoming) {
  if (!incoming) return current ?? null;
  if (current && current.operationId === incoming.operationId) {
    const currentOrder = RECURSIVE_IMPORT_PHASE_ORDER[current.phase] ?? -1;
    const incomingOrder = RECURSIVE_IMPORT_PHASE_ORDER[incoming.phase] ?? -1;
    if (incomingOrder < currentOrder) return current;
    return { ...current, ...incoming };
  }
  return { ...incoming };
}

export function getImportProgressView({
  recursiveImportProgress = null,
  indexing = false,
  cancelState = "idle",
} = {}) {
  if (!recursiveImportProgress) {
    if (!indexing) return null;
    return {
      phase: "indexing",
      title: "正在建立本地索引...",
      detail: "",
      showDetails: false,
      showCancel: false,
      cancelDisabled: true,
      cancelLabel: "",
    };
  }

  const phase = typeof recursiveImportProgress.phase === "string" ? recursiveImportProgress.phase : "scanning";
  const scannedCount = nonNegativeCount(recursiveImportProgress.scannedCount);
  const candidateCount = nonNegativeCount(recursiveImportProgress.candidateCount);
  const acceptedCount = nonNegativeCount(recursiveImportProgress.acceptedCount);
  const skippedCount = nonNegativeCount(recursiveImportProgress.skippedCount);
  const currentName = typeof recursiveImportProgress.currentName === "string" ? recursiveImportProgress.currentName : "";
  const showCancel = isRecursiveImportCancellable(recursiveImportProgress);
  const cancelDisabled = !showCancel || cancelState !== "idle";
  const cancelLabel = !showCancel
    ? ""
    : cancelState === "requesting"
      ? "正在取消..."
      : cancelState === "requested"
        ? "已请求取消"
        : "取消扫描";

  if (phase === "scanning") {
    return {
      phase,
      title: "正在扫描文件夹...",
      detail: `已检查 ${scannedCount} 项，发现 ${candidateCount} 个文件，已准备 ${acceptedCount} 项，跳过 ${skippedCount} 项${currentName ? `：${currentName}` : ""}`,
      showDetails: true,
      showCancel,
      cancelDisabled,
      cancelLabel,
    };
  }

  if (phase === "merging") {
    const detail = recursiveImportProgress.cancelled
      ? `已停止扫描，正在写入 ${acceptedCount} 项（已检查 ${scannedCount} 项，发现 ${candidateCount} 个文件，跳过 ${skippedCount} 项）`
      : recursiveImportProgress.timedOut
        ? `扫描已超时，正在写入 ${acceptedCount} 项（已检查 ${scannedCount} 项，发现 ${candidateCount} 个文件，跳过 ${skippedCount} 项）`
        : `已检查 ${scannedCount} 项，发现 ${candidateCount} 个文件，正在写入 ${acceptedCount} 项，跳过 ${skippedCount} 项`;
    return {
      phase,
      title: "正在写入索引...",
      detail,
      showDetails: true,
      showCancel: false,
      cancelDisabled: true,
      cancelLabel: "",
    };
  }

  if (phase === "completed") {
    return {
      phase,
      title: "正在写入索引...",
      detail: `已检查 ${scannedCount} 项，发现 ${candidateCount} 个文件，已处理 ${acceptedCount} 项，跳过 ${skippedCount} 项`,
      showDetails: true,
      showCancel: false,
      cancelDisabled: true,
      cancelLabel: "",
    };
  }

  if (phase === "failed") {
    return {
      phase,
      title: "导入未能完成",
      detail: `已检查 ${scannedCount} 项，发现 ${candidateCount} 个文件，跳过 ${skippedCount} 项`,
      showDetails: true,
      showCancel: false,
      cancelDisabled: true,
      cancelLabel: "",
    };
  }

  return {
    phase,
    title: "正在建立本地索引...",
    detail: "",
    showDetails: false,
    showCancel: false,
    cancelDisabled: true,
    cancelLabel: "",
  };
}

export function resolveCancelOperationFeedback({
  kind = "import",
  requested = false,
  phase = null,
} = {}) {
  if (kind === "batch") {
    if (requested) {
      return {
        accepted: true,
        message: "已请求取消批量操作，正在整理已完成项",
        tone: "warning",
      };
    }
    return {
      accepted: false,
      message: "取消请求未被受理，批量操作可能已进入收尾或已结束",
      tone: "warning",
    };
  }

  if (requested) {
    return {
      accepted: true,
      message: "已请求取消扫描，正在整理已完成项",
      tone: "warning",
    };
  }
  if (phase === "merging" || phase === "completed") {
    return {
      accepted: false,
      message: "扫描已结束，正在写入索引，取消请求未被受理",
      tone: "warning",
    };
  }
  return {
    accepted: false,
    message: "取消请求未被受理，扫描可能已进入写入阶段或已结束",
    tone: "warning",
  };
}

function clampInteger(value, minimum, maximum, fallback) {
  return Number.isSafeInteger(value) ? Math.min(maximum, Math.max(minimum, value)) : fallback;
}

function nonNegativeCount(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}
