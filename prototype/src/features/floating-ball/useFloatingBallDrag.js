import { useEffect, useRef, useState } from "react";
import {
  getFloatingCurrentMonitor,
  getFloatingScaleFactor,
  getFloatingWindowPosition,
  saveFloatingPlacement,
  startFloatingDrag,
} from "./floatingBallApi.js";
import {
  getPanelDirection,
  getSnapPlacement,
  physicalToDipPosition,
} from "./floatingBallModel.js";
import {
  FLOATING_PANEL_SIZE,
  resolveScaleFactor,
  resolveWorkArea,
} from "./useFloatingBallWindowGeometry.js";

const DRAG_START_THRESHOLD_PX = 5;

export function useFloatingBallDrag({
  isTauriRuntime,
  nearRef,
  placementRef,
  setFeedback,
  setPlacement,
  setStatus,
  showFeedback,
  startControllerDrag,
  endControllerDrag,
  updateDirection,
}) {
  const [moving, setMoving] = useState(false);
  const showFeedbackRef = useRef(showFeedback);
  const movingRef = useRef(false);
  const pointerStartRef = useRef(null);
  const dragMovedRef = useRef(false);
  const dragStartedRef = useRef(false);
  const dragEndedRef = useRef(false);
  const nativeDragStartedRef = useRef(false);
  const clickResetTimerRef = useRef(null);
  const disposedRef = useRef(false);
  showFeedbackRef.current = showFeedback;

  useEffect(() => {
    disposedRef.current = false;
    return () => {
      disposedRef.current = true;
      clearTimeout(clickResetTimerRef.current);
      endControllerDrag({ reopen: false });
    };
  }, [endControllerDrag]);

  function clearDragMovedSoon() {
    clearTimeout(clickResetTimerRef.current);
    clickResetTimerRef.current = window.setTimeout(() => {
      dragMovedRef.current = false;
      clickResetTimerRef.current = null;
    }, 80);
  }

  function handleBallPointerDown(event) {
    if (disposedRef.current || !isTauriRuntime || event.button !== 0 || movingRef.current) return;
    clearTimeout(clickResetTimerRef.current);
    pointerStartRef.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
    dragMovedRef.current = false;
    dragStartedRef.current = false;
    dragEndedRef.current = false;
    nativeDragStartedRef.current = false;
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }

  function handleBallPointerMove(event) {
    const start = pointerStartRef.current;
    if (disposedRef.current || !isTauriRuntime || !start || start.id !== event.pointerId || dragStartedRef.current) return;
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) < DRAG_START_THRESHOLD_PX) return;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    pointerStartRef.current = null;
    dragStartedRef.current = true;
    dragMovedRef.current = true;
    movingRef.current = true;
    setMoving(true);
    setStatus("moving");
    void startControllerDrag()
      .then(async (prepared) => {
        if (disposedRef.current || !prepared || dragEndedRef.current || !movingRef.current) {
          if (!disposedRef.current && (!prepared || dragEndedRef.current)) {
            dragStartedRef.current = false;
            movingRef.current = false;
            setMoving(false);
            clearDragMovedSoon();
          }
          return;
        }
        nativeDragStartedRef.current = true;
        const dragResult = await startFloatingDrag();
        if (disposedRef.current) return;
        await finishMove(dragResult);
      })
      .catch(() => {
        if (disposedRef.current) return;
        endControllerDrag({ reopen: false });
        nativeDragStartedRef.current = false;
        dragStartedRef.current = false;
        movingRef.current = false;
        setMoving(false);
        clearDragMovedSoon();
        showFeedbackRef.current("悬浮球无法移动，请重试", "error");
      });
  }

  function handleBallPointerUp(event) {
    if (disposedRef.current) return;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    pointerStartRef.current = null;
    if (!dragStartedRef.current) return;
    // Once native drag is active, Rust tracks the real hardware mouse button
    // until release (ReleaseCapture triggers pointercancel inside WebView2).
    if (nativeDragStartedRef.current) return;
    dragEndedRef.current = true;
    dragStartedRef.current = false;
    endControllerDrag({ reopen: false });
    movingRef.current = false;
    setMoving(false);
    setStatus(nearRef.current ? "near" : "idle");
    clearDragMovedSoon();
  }

  function handleBallPointerCancel(event) {
    handleBallPointerUp(event);
  }

  function handleBallClick(toggle) {
    if (disposedRef.current || dragMovedRef.current || movingRef.current) return;
    void toggle();
  }

  async function finishMove(dragResult) {
    if (disposedRef.current) return;
    let saveFailed = false;
    try {
      if (dragResult?.moved !== false) {
        const snapshot = await resolvePostDragSnapshot(dragResult);
        const factor = resolveScaleFactor(snapshot.monitor, snapshot.scaleFactor);
        const workArea = resolveWorkArea(snapshot.monitor, factor);
        const currentPositionDip = physicalToDipPosition(snapshot.position, factor);
        const nextPlacement = getSnapPlacement(
          currentPositionDip,
          workArea,
          snapshot.monitor?.name || "primary",
        );
        const savedPlacement = await saveFloatingPlacement(nextPlacement);
        if (disposedRef.current) return;
        placementRef.current = savedPlacement;
        setPlacement(savedPlacement);
        updateDirection(getPanelDirection(savedPlacement, workArea, currentPositionDip, FLOATING_PANEL_SIZE));
        setFeedback("");
      }
    } catch {
      if (disposedRef.current) return;
      saveFailed = true;
      showFeedbackRef.current("位置无法保存，下次启动可能回到安全默认位置", "error");
    } finally {
      if (disposedRef.current) return;
      endControllerDrag({ reopen: false });
      nativeDragStartedRef.current = false;
      dragStartedRef.current = false;
      movingRef.current = false;
      setMoving(false);
      setStatus(saveFailed ? "error" : nearRef.current ? "near" : "idle");
      clearDragMovedSoon();
    }
  }

  return {
    handleBallClick,
    handleBallPointerCancel,
    handleBallPointerDown,
    handleBallPointerMove,
    handleBallPointerUp,
    moving,
  };
}

async function resolvePostDragSnapshot(dragResult) {
  if (dragResult && Number.isFinite(dragResult.x) && Number.isFinite(dragResult.y) && dragResult.workArea) {
    return {
      position: { x: dragResult.x, y: dragResult.y },
      scaleFactor: dragResult.scaleFactor,
      monitor: {
        name: dragResult.monitorKey || "primary",
        scaleFactor: dragResult.scaleFactor,
        workArea: {
          position: { x: dragResult.workArea.x, y: dragResult.workArea.y },
          size: { width: dragResult.workArea.width, height: dragResult.workArea.height },
        },
      },
    };
  }
  const [position, monitor, scaleFactor] = await Promise.all([
    getFloatingWindowPosition(),
    getFloatingCurrentMonitor(),
    getFloatingScaleFactor(),
  ]);
  return { position, monitor, scaleFactor };
}
