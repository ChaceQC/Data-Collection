import { useCallback, useEffect, useRef, useState } from "react";
import {
  CheckCircle,
  DownloadSimple,
  Files,
  SpinnerGap,
  WarningCircle,
} from "@phosphor-icons/react";
import {
  canUseFloatingBallRuntime,
  loadFloatingPlacement,
  revealFloatingFile,
  listenFloatingEvent,
  openMainFromFloating,
  showMainWindow,
} from "./floatingBallApi.js";
import { getOperationError, parseIndexChangedEvent, parseRevisionEvent } from "../../lib/ipcContracts.js";
import { FloatingBallPanel } from "./FloatingBallPanel.jsx";
import {
  createFloatingBallHoverController,
  isFloatingPanelVisible,
} from "./floatingBallHoverController.js";
import { useFloatingBallWindowGeometry } from "./useFloatingBallWindowGeometry.js";
import { useFloatingBallDrag } from "./useFloatingBallDrag.js";
import { useFloatingBallRecords } from "./useFloatingBallRecords.js";
import {
  DEFAULT_FLOATING_PLACEMENT,
  getFloatingLibraryCountPresentation,
  openMainWindowFromFloating,
} from "./floatingBallModel.js";

const IS_TAURI_RUNTIME = canUseFloatingBallRuntime();
const IDLE_DOCK_DELAY_MS = 2400;
const HOVER_OPEN_DELAY_MS = 50;
const NEAR_OPEN_DELAY_MS = 90;
const HOVER_CLOSE_DELAY_MS = 220;
const FLOATING_INTERACTIVE_SELECTOR = ".floating-ball-panel, .floating-ball-slot, .floating-ball-entry-menu";

export function FloatingBallWindow() {
  const [placement, setPlacement] = useState(DEFAULT_FLOATING_PLACEMENT);
  const [hoverState, setHoverState] = useState("collapsed");
  const [status, setStatus] = useState("idle");
  const [feedback, setFeedback] = useState("");
  const [actionBusyId, setActionBusyId] = useState("");
  const [pinned, setPinned] = useState(false);
  const [idleDocked, setIdleDocked] = useState(false);
  const placementRef = useRef(placement);
  const panelOpenRef = useRef(false);
  const pinnedRef = useRef(false);
  const nearRef = useRef(false);
  const feedbackTimerRef = useRef(null);
  const idleTimerRef = useRef(null);
  const controllerDisposeTimerRef = useRef(null);
  const controllerRef = useRef(null);
  const openWindowRef = useRef(null);
  const closeWindowRef = useRef(null);
  const hoverErrorRef = useRef(null);
  const actionBusyRef = useRef("");
  const indexChangedHandlerRef = useRef(null);

  if (!controllerRef.current) {
    controllerRef.current = createFloatingBallHoverController({
      openDelayMs: HOVER_OPEN_DELAY_MS,
      nearOpenDelayMs: NEAR_OPEN_DELAY_MS,
      closeDelayMs: HOVER_CLOSE_DELAY_MS,
      onStateChange: (nextState) => {
        const visible = isFloatingPanelVisible(nextState);
        panelOpenRef.current = visible;
        setHoverState(nextState);
        if (!visible) setPinned(false);
        setStatus((current) => current === "recording" || current === "moving" || current === "drag-over"
          ? current
          : visible ? "near" : "idle");
      },
      onOpen: (context) => openWindowRef.current?.(context),
      onClose: (context) => closeWindowRef.current?.(context),
      onError: (context) => hoverErrorRef.current?.(context),
    });
  }
  const hoverController = controllerRef.current;
  const panelOpen = isFloatingPanelVisible(hoverState);
  panelOpenRef.current = panelOpen;
  pinnedRef.current = pinned;

  useEffect(() => {
    placementRef.current = placement;
  }, [placement]);

  useEffect(() => {
    if (!IS_TAURI_RUNTIME) return undefined;
    let active = true;
    loadFloatingPlacement()
      .then((loaded) => {
        if (!active || !loaded) return;
        placementRef.current = loaded;
        setPlacement(loaded);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const geometry = useFloatingBallWindowGeometry({
    isTauriRuntime: IS_TAURI_RUNTIME,
    placementRef,
    hoverController,
  });
  const records = useFloatingBallRecords({
    isTauriRuntime: IS_TAURI_RUNTIME,
    panelOpenRef,
    setStatus,
    showFeedback,
  });
  indexChangedHandlerRef.current = records.handleIndexChanged;
  const drag = useFloatingBallDrag({
    endControllerDrag: hoverController.endDrag,
    isTauriRuntime: IS_TAURI_RUNTIME,
    nearRef,
    placementRef,
    setFeedback,
    setPlacement,
    setStatus,
    showFeedback,
    startControllerDrag: hoverController.beginDrag,
    updateDirection: geometry.updateDirection,
  });
  openWindowRef.current = geometry.openPanelWindow;
  closeWindowRef.current = geometry.closePanelWindow;
  hoverErrorRef.current = handleHoverError;

  useEffect(() => {
    clearTimeout(idleTimerRef.current);
    const canDockIdle = hoverState === "collapsed"
      && status === "idle"
      && !drag.moving
      && !feedback;
    if (!canDockIdle) {
      setIdleDocked(false);
      return undefined;
    }
    idleTimerRef.current = window.setTimeout(() => {
      setIdleDocked(true);
    }, IDLE_DOCK_DELAY_MS);
    return () => clearTimeout(idleTimerRef.current);
  }, [drag.moving, feedback, hoverState, status]);

  useEffect(() => {
    if (!IS_TAURI_RUNTIME) return undefined;
    let disposed = false;
    const unlisten = [];
    const register = (promise) => promise.then((stop) => {
      if (disposed) stop();
      else unlisten.push(stop);
    }).catch(() => undefined);
    register(listenFloatingEvent("floating-near", (event) => {
      nearRef.current = Boolean(event.payload);
      hoverController.nearChanged(nearRef.current);
    }));
    register(listenFloatingEvent("index-changed", (event) => {
      const payload = safeParse(parseIndexChangedEvent, event.payload, "index-changed");
      if (payload) indexChangedHandlerRef.current?.(payload);
    }));
    register(listenFloatingEvent("floating-recorded", (event) => {
      const payload = safeParse(parseRevisionEvent, event.payload, "floating-recorded");
      if (payload) indexChangedHandlerRef.current?.(payload);
    }));
    return () => {
      disposed = true;
      unlisten.forEach((stop) => stop());
    };
  }, [hoverController]);

  useEffect(() => {
    function handleContextMenu(event) {
      event.preventDefault();
    }
    function handleKeyDown(event) {
      const key = String(event.key || "").toLowerCase();
      if (key === "f5" || ((event.ctrlKey || event.metaKey) && (key === "r" || key === "p" || key === "s"))) {
        event.preventDefault();
      }
    }
    function handleDocumentPointerDown(event) {
      if (!panelOpenRef.current || pinnedRef.current) return;
      if (isInsideFloatingInteractiveTarget(event.target)) return;
      void hoverController.explicitClose();
    }
    window.addEventListener("contextmenu", handleContextMenu, true);
    window.addEventListener("keydown", handleKeyDown, true);
    document.addEventListener("pointerdown", handleDocumentPointerDown, true);
    return () => {
      window.removeEventListener("contextmenu", handleContextMenu, true);
      window.removeEventListener("keydown", handleKeyDown, true);
      document.removeEventListener("pointerdown", handleDocumentPointerDown, true);
    };
  }, [hoverController]);

  useEffect(() => {
    clearTimeout(controllerDisposeTimerRef.current);
    controllerDisposeTimerRef.current = null;
    return () => {
      clearTimeout(feedbackTimerRef.current);
      clearTimeout(idleTimerRef.current);
      clearTimeout(controllerDisposeTimerRef.current);
      controllerDisposeTimerRef.current = window.setTimeout(() => {
        hoverController.dispose();
        controllerDisposeTimerRef.current = null;
      }, 0);
    };
  }, [hoverController]);

  function showFeedback(message, nextStatus, duration = 3200) {
    clearTimeout(feedbackTimerRef.current);
    setFeedback(message);
    setStatus(nextStatus);
    if (duration > 0) {
      feedbackTimerRef.current = window.setTimeout(() => {
        setFeedback("");
        setStatus(isFloatingPanelVisible(hoverController.getState()) ? "near" : "idle");
      }, duration);
    }
  }

  function handleHoverError({ phase }) {
    if (phase === "open") geometry.resetExpandedLayout();
    showFeedback(
      phase === "close" ? "悬浮球窗口无法收起，请重试" : "文件库面板无法展开，请重试",
      "error",
    );
  }

  const handleTogglePin = useCallback(() => {
    setPinned((current) => {
      const next = !current;
      hoverController.setPinned(next);
      return next;
    });
  }, [hoverController]);

  const handleInteractionLockChange = useCallback((locked) => {
    hoverController.setInteractionLock(locked);
  }, [hoverController]);

  async function handleOpenFile(entry) {
    await openEntryInMain(entry, "locate");
  }

  async function handlePreviewFile(entry) {
    if (entry?.kind === "folder" || entry?.invalid) return;
    await openEntryInMain(entry, "preview");
  }

  async function openEntryInMain(entry, action) {
    if (!entry?.id || actionBusyRef.current) return;
    if (!IS_TAURI_RUNTIME) {
      showFeedback("浏览器演示仅展示文件库，未打开本地文件", "partial-error");
      return;
    }
    actionBusyRef.current = entry.id;
    setActionBusyId(entry.id);
    try {
      await openMainFromFloating(entry.id, action);
      if (!pinnedRef.current && !await hoverController.explicitClose()) {
        showFeedback("主窗口已打开，但悬浮球无法收起，请重试", "partial-error");
      }
    } catch (error) {
      showFeedback(getOperationError(error, "主窗口无法打开该资料"), "error");
    } finally {
      actionBusyRef.current = "";
      setActionBusyId("");
    }
  }

  async function handleReveal(entry) {
    if (!entry?.id || actionBusyRef.current) return;
    if (!IS_TAURI_RUNTIME) {
      showFeedback("浏览器演示仅展示文件库，未启动资源管理器", "partial-error");
      return;
    }
    actionBusyRef.current = entry.id;
    setActionBusyId(entry.id);
    try {
      const result = await revealFloatingFile(entry.id);
      showFeedback(`已在资源管理器中定位：${result.name}`, "recorded");
    } catch (error) {
      showFeedback(getOperationError(error, "无法在资源管理器中定位，请检查路径"), "error");
    } finally {
      actionBusyRef.current = "";
      setActionBusyId("");
    }
  }

  async function handleOpenLibrary() {
    if (actionBusyRef.current) return;
    if (!IS_TAURI_RUNTIME) {
      showFeedback("浏览器演示仅展示文件库，未打开主窗口", "partial-error");
      return;
    }
    actionBusyRef.current = "__open-library__";
    setActionBusyId("__open-library__");
    try {
      await openMainWindowFromFloating({
        isTauriRuntime: IS_TAURI_RUNTIME,
        showMainWindow,
        isPinned: () => pinnedRef.current,
        explicitClose: () => hoverController.explicitClose(),
        showFeedback,
        formatError: getOperationError,
      });
    } finally {
      actionBusyRef.current = "";
      setActionBusyId("");
    }
  }

  function handlePointerEnter() {
    setIdleDocked(false);
    hoverController.pointerEnter();
  }

  function handlePointerLeave(event) {
    if (isInsideFloatingInteractiveTarget(event?.relatedTarget)) return;
    hoverController.pointerLeave();
  }

  const count = getFloatingLibraryCountPresentation(records.libraryCount, records.libraryCountStatus);
  const edgeClass = placement?.mode === "edge" && placement.edge ? `edge-${placement.edge}` : "edge-free";
  const statusMark = status === "recorded" ? (
    <CheckCircle className="floating-ball-status-mark floating-ball-status-mark-success" size={14} weight="fill" aria-hidden="true" />
  ) : status === "partial-error" || status === "error" ? (
    <WarningCircle className="floating-ball-status-mark floating-ball-status-mark-error" size={14} weight="fill" aria-hidden="true" />
  ) : null;

  const panel = panelOpen && (!IS_TAURI_RUNTIME || geometry.layoutReady) ? (
    <FloatingBallPanel
      files={records.files}
      filesStatus={records.filesStatus}
      filesRefreshing={records.filesRefreshing}
      revision={records.revision}
      query={records.query}
      searchInput={records.searchInput}
      total={records.total}
      page={records.page}
      emptyState={records.emptyState}
      libraryCount={records.libraryCount}
      libraryCountStatus={records.libraryCountStatus}
      status={status}
      feedback={feedback}
      pinned={pinned}
      favoriteBusyId={records.favoriteBusyId}
      actionBusyId={actionBusyId}
      onOpenFile={handleOpenFile}
      onPreviewFile={handlePreviewFile}
      onReveal={handleReveal}
      onToggleFavorite={records.handleFavorite}
      onTogglePin={handleTogglePin}
      onInteractionLockChange={handleInteractionLockChange}
      onOpenLibrary={handleOpenLibrary}
      onSearchChange={records.handleSearchInput}
      onFilterChange={records.handleFilterChange}
      onSortKeyChange={records.handleSortKeyChange}
      onDirectionToggle={records.handleDirectionToggle}
      onPreviousPage={records.handlePreviousPage}
      onNextPage={records.handleNextPage}
      onRetry={() => records.refreshFiles({ initial: true })}
      onClose={() => void hoverController.explicitClose()}
      onClearSearch={records.clearSearch}
      onClearFilters={records.clearFilters}
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
    />
  ) : null;

  const ball = (
    <div
      className={"floating-ball-slot" + (idleDocked ? " is-idle-docked" : "") + " " + edgeClass}
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
    >
      <button
        type="button"
        className={"floating-ball-trigger" + (drag.moving ? " is-moving" : "") + (panelOpen ? " is-open" : "") + " status-" + status}
        aria-label={feedback ? "悬浮球：" + feedback : "悬浮球，打开文件库（" + count.label + "）"}
        title={feedback || `打开文件库（${count.label}）· 拖动调整位置 · 拖入文件快速收纳`}
        aria-expanded={panelOpen}
        data-testid="floating-ball-trigger"
        data-status={status}
        data-library-count-state={count.state}
        onPointerDown={drag.handleBallPointerDown}
        onPointerMove={drag.handleBallPointerMove}
        onPointerUp={drag.handleBallPointerUp}
        onPointerCancel={drag.handleBallPointerCancel}
        onClick={() => drag.handleBallClick(hoverController.toggle)}
        onKeyDown={handleBallKeyDown}
      >
        <span className="floating-ball-core-icon" aria-hidden="true">
          {status === "recording" ? (
            <SpinnerGap className="is-spinning" size={22} weight="bold" />
          ) : status === "drag-over" ? (
            <DownloadSimple size={22} weight="bold" />
          ) : (
            <Files size={22} weight="duotone" />
          )}
        </span>
        {statusMark}
        <span className="sr-only">{feedback || (status === "drag-over" ? "可放置文件" : "准备记录文件")}</span>
      </button>
    </div>
  );

  return (
    <div
      className={"floating-ball-window state-" + hoverState + (panelOpen ? " is-panel-open" : "") + (IS_TAURI_RUNTIME ? "" : " is-browser-demo") + " direction-" + geometry.direction + " " + edgeClass}
      data-testid="floating-ball-window"
      data-status={status}
      data-library-count-state={count.state}
      style={geometry.getLayoutStyle()}
      onContextMenu={(event) => event.preventDefault()}
      onDragOver={IS_TAURI_RUNTIME ? undefined : handleBrowserDragOver}
      onDragLeave={IS_TAURI_RUNTIME ? undefined : handleBrowserDragLeave}
      onDrop={records.handleBrowserDrop}
    >
      {panel}
      {ball}
      <span className="sr-only" aria-live="polite">{feedback}</span>
    </div>
  );

  function handleBallKeyDown(event) {
    if (event.key === "Escape" || event.key === "Esc") {
      event.preventDefault();
      void hoverController.explicitClose();
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      void hoverController.toggle();
    }
  }

  function handleBrowserDragOver(event) {
    event.preventDefault();
    setIdleDocked(false);
    if (status !== "recording") setStatus("drag-over");
  }

  function handleBrowserDragLeave(event) {
    if (event.currentTarget === event.target && status !== "recording") {
      setStatus(panelOpenRef.current ? "near" : "idle");
    }
  }
}

function isInsideFloatingInteractiveTarget(node) {
  if (!node) return false;
  const element = typeof node.closest === "function" ? node : node.parentElement;
  return Boolean(element?.closest?.(FLOATING_INTERACTIVE_SELECTOR));
}

function safeParse(parser, value, command) {
  try {
    return parser(value, command);
  } catch {
    return null;
  }
}
