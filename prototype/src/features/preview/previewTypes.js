export const PREVIEW_STATUSES = Object.freeze([
  "idle",
  "loading",
  "ready",
  "unsupported",
  "missing",
  "permission-denied",
  "too-large",
  "converter-missing",
  "parse-error",
  "cancelled",
]);

export const PREVIEW_STATUS_LABELS = Object.freeze({
  idle: "等待预览",
  loading: "正在读取预览",
  ready: "预览已就绪",
  unsupported: "暂不支持预览",
  missing: "文件已失效",
  "permission-denied": "没有读取权限",
  "too-large": "文件过大",
  "converter-missing": "缺少 DOC 转换器",
  "parse-error": "解析失败",
  cancelled: "已取消预览",
  "timed-out": "预览超时",
});

export function getPreviewStatusLabel(status, { demoOnly = false } = {}) {
  if (demoOnly) return "浏览器演示限制";
  return PREVIEW_STATUS_LABELS[status] || "预览状态未知";
}

export function isNavigablePreviewEntry(entry) {
  return Boolean(entry?.id && entry.kind !== "folder" && !entry.invalid);
}

export function createPreviewNavigationAnchor(entries, entryId) {
  if (!entryId) return null;
  const navigable = (Array.isArray(entries) ? entries : []).filter(isNavigablePreviewEntry);
  const currentIndex = navigable.findIndex((entry) => entry.id === entryId);
  if (currentIndex < 0) return null;
  return {
    entryId,
    precedingIds: navigable.slice(0, currentIndex).map((entry) => entry.id),
    followingIds: navigable.slice(currentIndex + 1).map((entry) => entry.id),
  };
}

export function resolveAdjacentPreviewEntries(entries, entryId, anchor = null) {
  const navigable = (Array.isArray(entries) ? entries : []).filter(isNavigablePreviewEntry);
  if (!entryId) return { previous: null, next: null, inList: false };
  const currentIndex = navigable.findIndex((entry) => entry.id === entryId);
  if (currentIndex >= 0) {
    return {
      previous: navigable[currentIndex - 1] || null,
      next: navigable[currentIndex + 1] || null,
      inList: true,
    };
  }
  if (anchor?.entryId === entryId) {
    const byId = new Map(navigable.map((entry) => [entry.id, entry]));
    const precedingIds = Array.isArray(anchor.precedingIds) ? anchor.precedingIds : [];
    const followingIds = Array.isArray(anchor.followingIds) ? anchor.followingIds : [];
    let previous = null;
    for (let index = precedingIds.length - 1; index >= 0; index -= 1) {
      const candidate = byId.get(precedingIds[index]);
      if (candidate) {
        previous = candidate;
        break;
      }
    }
    let next = null;
    for (let index = 0; index < followingIds.length; index += 1) {
      const candidate = byId.get(followingIds[index]);
      if (candidate) {
        next = candidate;
        break;
      }
    }
    return { previous, next, inList: false };
  }
  return { previous: null, next: null, inList: false };
}

export function resolvePreviewNavigationState(entries, entryId, previousAnchor = null) {
  if (!entryId) {
    return {
      anchor: null,
      adjacent: { previous: null, next: null, inList: false },
    };
  }
  const liveAnchor = createPreviewNavigationAnchor(entries, entryId);
  const anchor = liveAnchor || (previousAnchor?.entryId === entryId ? previousAnchor : null);
  return {
    anchor,
    adjacent: resolveAdjacentPreviewEntries(entries, entryId, anchor),
  };
}

export function getAdjacentPreviewEntries(entries, entryId) {
  const currentEntries = Array.isArray(entries) ? entries : [];
  const currentIndex = currentEntries.findIndex((entry) => entry?.id === entryId);
  if (currentIndex < 0) return { previous: null, next: null };
  return {
    previous: currentEntries[currentIndex - 1] || null,
    next: currentEntries[currentIndex + 1] || null,
  };
}

export function getPreviewActionCapabilities(entry) {
  const isDirectoryEntry = isDirectoryEntryTarget(entry);
  const isIndexEntry = isIndexEntryTarget(entry);
  return {
    isIndexEntry,
    isDirectoryEntry,
    canUseFileActions: isIndexEntry && !entry?.invalid && entry?.kind !== "folder",
    canReveal: (isIndexEntry || isDirectoryEntry) && !entry?.invalid,
  };
}

export function isDirectoryEntryTarget(entry) {
  return Boolean(entry?.directoryId && Array.isArray(entry?.relativePath));
}

export function isIndexEntryTarget(entry) {
  return Boolean(entry?.id) && !isDirectoryEntryTarget(entry);
}

export function getPreviewFailureActions(status, { demoOnly = false, isDirectoryEntry = false } = {}) {
  if (demoOnly) return ["close"];
  if (isDirectoryEntry) {
    const actions = [];
    if (["permission-denied", "parse-error", "cancelled", "timed-out"].includes(status)) actions.push("retry");
    if (status !== "missing") actions.push("reveal");
    actions.push("close");
    return actions;
  }
  if (status === "missing") return ["reposition", "close"];
  if (status === "too-large" || status === "converter-missing") return ["open-default", "close"];
  if (status === "unsupported") return ["open-default", "reveal", "close"];
  if (["permission-denied", "parse-error", "cancelled", "timed-out"].includes(status)) {
    return ["retry", "open-default", "reveal", "close"];
  }
  return ["close"];
}

export function normalizePreviewResourceUrl(resourceUrl) {
  if (!resourceUrl || typeof window === "undefined") return resourceUrl || "";
  if (typeof navigator === "undefined" || !navigator.userAgent.includes("Windows NT")) return resourceUrl;
  try {
    const parsed = new URL(resourceUrl);
    if (parsed.protocol !== "preview:" || parsed.hostname !== "localhost") return resourceUrl;
    return `http://preview.localhost${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return resourceUrl;
  }
}

export function isPreviewFailure(status) {
  return status !== "ready";
}
