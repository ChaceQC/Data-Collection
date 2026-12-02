import { useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { getOperationError } from "../../lib/ipcContracts.js";
import { isMainIndexEntry } from "./libraryControllerModel.js";
import { libraryRepository } from "./libraryRepository.js";

export function getNavigationViewKey(navigationContext) {
  if (typeof navigationContext !== "string") return "";
  try {
    const parsed = JSON.parse(navigationContext);
    if (Array.isArray(parsed) && parsed.length >= 2) {
      return JSON.stringify([parsed[0] ?? null, parsed[1] ?? null]);
    }
  } catch {
    // 非 JSON 数组格式时直接按原字符串比较
  }
  return navigationContext;
}

export function isSameRepositionContext(expectedContext, currentContext, entryId) {
  if (expectedContext === currentContext) return true;
  if (typeof expectedContext !== "string" || typeof currentContext !== "string") return false;
  try {
    const expected = JSON.parse(expectedContext);
    const current = JSON.parse(currentContext);
    if (Array.isArray(expected) && Array.isArray(current) && expected.length >= 4 && current.length >= 4) {
      const sameNav = (expected[0] ?? null) === (current[0] ?? null);
      const sameDir = (expected[1] ?? null) === (current[1] ?? null);
      const sameSelected = (expected[2] ?? null) === (current[2] ?? null);
      const expectedPreview = expected[3] ?? null;
      const currentPreview = current[3] ?? null;
      const sameOrClearedOwnPreview = expectedPreview === currentPreview
        || (currentPreview === null && expectedPreview === entryId);
      return sameNav && sameDir && sameSelected && sameOrClearedOwnPreview;
    }
  } catch {
    // 非 JSON 数组格式时回退到严格相等
  }
  return false;
}

export function useLibraryReposition({
  files, getLatestFiles, navigationContext, isTauriRuntime, fileActions, refreshIndex,
  reloadIndexPreservingState, invalidateDirectoryRequest, setPreviewEntryId, setSelectedId,
  setDirectoryError, showToast,
}) {
  const [repositioningId, setRepositioningId] = useState("");
  const requestRef = useRef(null);
  const prepareSequenceRef = useRef(0);
  const latest = useRef({ files, getLatestFiles, navigationContext, refreshIndex });
  latest.current = { files, getLatestFiles, navigationContext, refreshIndex };
  useEffect(() => () => {
    prepareSequenceRef.current += 1;
    requestRef.current = null;
  }, []);

  function getEntryById(id) {
    const entries = typeof latest.current.getLatestFiles === "function"
      ? latest.current.getLatestFiles()
      : latest.current.files;
    return Array.isArray(entries) ? entries.find((entry) => entry.id === id) || null : null;
  }

  async function openRepositionPicker(file) {
    if (!isTauriRuntime) {
      showToast("重新定位本地路径请在桌面应用中执行");
      return;
    }
    if (!isMainIndexEntry(file)) return;
    const prepareSequence = ++prepareSequenceRef.current;
    setRepositioningId(file.id);
    let request = null;
    try {
      let targetEntry = getEntryById(file.id);

      if (!targetEntry?.invalid) {
        requestRef.current = null;
        const initialViewKey = getNavigationViewKey(latest.current.navigationContext);
        const isPrepareCurrent = () => prepareSequenceRef.current === prepareSequence
          && getNavigationViewKey(latest.current.navigationContext) === initialViewKey;
        const refreshFn = typeof latest.current.refreshIndex === "function"
          ? latest.current.refreshIndex
          : () => libraryRepository.refreshIndex();
        let synchronized = false;
        try {
          const refreshResult = await refreshFn();
          if (!isPrepareCurrent()) return;
          const nextRevision = Number.isSafeInteger(refreshResult?.revision) ? refreshResult.revision : 0;
          synchronized = await reloadIndexPreservingState(nextRevision, { restart: true });
        } catch (error) {
          if (isPrepareCurrent()) {
            showToast(getOperationError(error, "刷新索引失败，无法确认原路径状态"));
          }
          return;
        }
        if (!isPrepareCurrent()) return;
        if (!synchronized) {
          showToast("刷新索引后界面同步失败，请稍后重试");
          return;
        }
        const refreshedEntry = getEntryById(file.id);
        if (!refreshedEntry) {
          showToast("资料已不存在，请刷新索引");
          return;
        }
        if (!refreshedEntry.invalid) {
          setDirectoryError?.(null);
          showToast("原路径当前可访问，无需重新定位");
          return;
        }
        targetEntry = refreshedEntry;
      }

      request = {
        id: targetEntry.id,
        kind: targetEntry.kind,
        path: targetEntry.path,
        context: latest.current.navigationContext,
      };
      requestRef.current = request;
      const isCurrent = () => requestRef.current === request
        && isSameRepositionContext(request.context, latest.current.navigationContext, request.id);
      try {
        const selected = await open({
          directory: request.kind === "folder", multiple: false,
          title: request.kind === "folder" ? "重新选择资料文件夹" : "重新选择资料文件",
        });
        if (!selected || !isCurrent()) return;
        const current = getEntryById(request.id);
        if (!current?.invalid || current.path !== request.path || current.kind !== request.kind) return;
        const result = await fileActions.reposition(request.id, selected);
        const synchronized = await reloadIndexPreservingState(result.revision);
        if (!isCurrent()) return;
        if (!synchronized) {
          showToast("路径已保存，但界面同步失败，请刷新");
          return;
        }
        invalidateDirectoryRequest();
        setPreviewEntryId((id) => id === request.id ? null : id);
        setDirectoryError?.(null);
        setSelectedId(request.id);
        showToast("路径已更新");
      } catch (error) {
        if (isCurrent()) showToast(getOperationError(error, "重新定位失败，请选择可访问的同类型路径"));
      }
    } finally {
      if (request && requestRef.current === request) requestRef.current = null;
      if (prepareSequenceRef.current === prepareSequence) setRepositioningId("");
    }
  }

  return { openRepositionPicker, repositioningId };
}
