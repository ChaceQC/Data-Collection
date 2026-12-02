import { useCallback, useEffect, useRef, useState } from "react";
import { getOperationError } from "../../lib/ipcContracts.js";
import { clearOperationHistory, loadOperationHistory, saveOperationRecord } from "./operationApi.js";
import {
  completeOperationRecord,
  createOperationRecord,
  isOperationInProgress,
  normalizeOperationRecord,
  removeClearedFinishedOperations,
  upsertOperationRecord,
} from "./operationModel.js";

export function useOperationController({ isTauriRuntime, showToast }) {
  const [records, setRecords] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(isTauriRuntime);
  const [historyWarning, setHistoryWarning] = useState("");
  const recordsRef = useRef([]);
  const recordVersionsRef = useRef(new Map());
  const clearGenerationRef = useRef(0);
  const persistQueueRef = useRef(Promise.resolve());
  const showToastRef = useRef(showToast);

  showToastRef.current = showToast;

  const replaceRecords = useCallback((nextRecords) => {
    recordsRef.current = nextRecords;
    setRecords(nextRecords);
  }, []);

  const nextRecordVersion = useCallback((id) => {
    const next = (recordVersionsRef.current.get(id) || 0) + 1;
    recordVersionsRef.current.set(id, next);
    return next;
  }, []);

  const persist = useCallback((record, version) => {
    if (!isTauriRuntime) return;
    persistQueueRef.current = persistQueueRef.current
      .catch(() => undefined)
      .then(async () => {
        try {
          const saved = await saveOperationRecord(record);
          if (recordVersionsRef.current.get(saved.id) === version) {
            replaceRecords(upsertOperationRecord(recordsRef.current, saved));
          }
          setHistoryWarning("");
        } catch (error) {
          setHistoryWarning(getOperationError(error, "操作历史暂时无法保存"));
        }
      });
  }, [isTauriRuntime, replaceRecords]);

  useEffect(() => {
    let cancelled = false;
    const loadGeneration = clearGenerationRef.current;
    loadOperationHistory()
      .then((result) => {
        if (cancelled || loadGeneration !== clearGenerationRef.current) return;
        const loaded = Array.isArray(result.records) ? result.records.map((record) => (
          record.status === "in-progress"
            ? completeOperationRecord(record, {
              status: "timed-out",
              timedOut: true,
              message: "应用退出前操作未完成，请重试",
            })
            : normalizeOperationRecord(record)
        )) : [];
        const existingIds = new Set(recordsRef.current.map((record) => record.id));
        const mergedRecords = loaded
          .filter((record) => !existingIds.has(record.id))
          .reduce((current, record) => upsertOperationRecord(current, record), recordsRef.current);
        replaceRecords(mergedRecords);
        if (result.warning) {
          setHistoryWarning(result.warning);
          showToastRef.current(result.warning);
        }
      })
      .catch((error) => {
        if (!cancelled) setHistoryWarning(getOperationError(error, "操作历史暂时无法读取"));
      })
      .finally(() => {
        if (!cancelled) setHistoryLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [replaceRecords]);

  const startOperation = useCallback(({ id, operation, totalCount = 0, request = null }) => {
    const record = createOperationRecord({ id, operation, totalCount, request });
    const version = nextRecordVersion(id);
    replaceRecords(upsertOperationRecord(recordsRef.current, record));
    persist(record, version);
    return record;
  }, [nextRecordVersion, persist, replaceRecords]);

  const finishOperation = useCallback((id, patch = {}) => {
    const current = recordsRef.current.find((record) => record.id === id);
    if (!current) return;
    const record = completeOperationRecord(current, patch);
    const version = nextRecordVersion(id);
    replaceRecords(upsertOperationRecord(recordsRef.current, record));
    persist(record, version);
  }, [nextRecordVersion, persist, replaceRecords]);

  const failOperation = useCallback((id, message) => {
    finishOperation(id, {
      status: "failed",
      failedCount: 1,
      message: message || "操作未完成，请重试",
    });
  }, [finishOperation]);

  const clearHistory = useCallback(async () => {
    clearGenerationRef.current += 1;
    const clearableRecords = new Map(
      recordsRef.current
        .filter((record) => !isOperationInProgress(record))
        .map((record) => [record.id, { startedAt: record.startedAt, finishedAt: record.finishedAt }]),
    );
    const clearTask = persistQueueRef.current
      .catch(() => undefined)
      .then(async () => {
        if (isTauriRuntime) {
          await clearOperationHistory();
        }
        const nextRecords = removeClearedFinishedOperations(recordsRef.current, clearableRecords);
        const remainingIds = new Set(nextRecords.map((record) => record.id));
        for (const id of clearableRecords.keys()) {
          if (!remainingIds.has(id)) recordVersionsRef.current.delete(id);
        }
        replaceRecords(nextRecords);
        setHistoryWarning("");
        return nextRecords;
      });
    persistQueueRef.current = clearTask.catch(() => undefined);
    try {
      const remainingRecords = await clearTask;
      const hasActive = remainingRecords.some(isOperationInProgress);
      const hadFinished = clearableRecords.size > 0;
      showToastRef.current(
        hasActive
          ? hadFinished
            ? "已清除已完结的操作历史，进行中任务将继续保留"
            : "当前没有可清除的已完结历史，进行中任务将继续保留"
          : "操作历史已清除",
      );
    } catch (error) {
      const message = getOperationError(error, "操作历史清除失败，请重试");
      setHistoryWarning(message);
      showToastRef.current(message);
    }
  }, [isTauriRuntime, replaceRecords]);

  return {
    clearHistory,
    failOperation,
    finishOperation,
    historyLoading,
    historyWarning,
    records,
    startOperation,
  };
}
