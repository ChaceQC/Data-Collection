import { useEffect, useRef, useState } from "react";
import {
  getFloatingCurrentMonitor,
  getFloatingScaleFactor,
  getFloatingWindowPosition,
  saveFloatingPlacement,
  startFloatingDrag,
} from "./floatingBallApi.js";
import {
  FLOATING_BALL_CONSTANTS,
  getPanelDirection,
  getSnapPlacement,
  physicalToDipPosition,
} from "./floatingBallModel.js";
import {
  FLOATING_PANEL_SIZE,
  resolveScaleFactor,
  resolveWorkArea,
} from "./useFloatingBallWindowGeometry.js";

export const DRAG_START_THRESHOLD_PX = 5;
const MAX_HANDOFF_COORD_PX = 32_768;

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
  const dragSessionRef = useRef(null);
  const dragMovedRef = useRef(false);
  const dragStartedRef = useRef(false);
  const nativeDragStartedRef = useRef(false);
  const clickResetTimerRef = useRef(null);
  const disposedRef = useRef(false);
  showFeedbackRef.current = showFeedback;

  useEffect(() => {
    disposedRef.current = false;
    return () => {
      disposedRef.current = true;
      releaseCapturedPointer(pointerStartRef.current);
      releaseCapturedPointer(dragSessionRef.current);
      pointerStartRef.current = null;
      dragSessionRef.current = null;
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
    if (
      disposedRef.current
      || !isTauriRuntime
      || event.button !== 0
      || event.isPrimary === false
      || movingRef.current
    ) {
      return;
    }
    const start = createFloatingDragStartSnapshot(event);
    if (!start) return;
    clearTimeout(clickResetTimerRef.current);
    releaseCapturedPointer(pointerStartRef.current);
    pointerStartRef.current = start;
    dragSessionRef.current = null;
    dragMovedRef.current = false;
    dragStartedRef.current = false;
    nativeDragStartedRef.current = false;
    try {
      event.currentTarget?.setPointerCapture?.(event.pointerId);
    } catch {
      // Ignore synthetic/detached pointer capture errors so click and drag remain usable.
    }
  }

  function handleBallPointerMove(event) {
    if (disposedRef.current || !isTauriRuntime || nativeDragStartedRef.current) return;
    if (dragStartedRef.current) {
      updateFloatingDragSession(dragSessionRef.current, event);
      return;
    }
    const start = pointerStartRef.current;
    if (!start || start.pointerId !== event.pointerId) return;
    const delta = resolvePointerDeltaDip(start, event);
    if (!delta || Math.hypot(delta.x, delta.y) < DRAG_START_THRESHOLD_PX) return;

    const session = {
      pointerId: start.pointerId,
      captureTarget: start.captureTarget,
      startClientX: start.clientX,
      startClientY: start.clientY,
      startScreenX: start.screenX,
      startScreenY: start.screenY,
      grabOffsetDipX: start.grabOffsetDipX,
      grabOffsetDipY: start.grabOffsetDipY,
      deltaDipX: delta.x,
      deltaDipY: delta.y,
      scaleFactor: start.scaleFactor,
      released: false,
      cancelled: false,
    };
    pointerStartRef.current = null;
    dragSessionRef.current = session;
    dragStartedRef.current = true;
    dragMovedRef.current = true;
    movingRef.current = true;
    setMoving(true);
    setStatus("moving");
    void startControllerDrag()
      .then(async (prepared) => {
        if (
          disposedRef.current
          || !prepared
          || session.cancelled
          || dragSessionRef.current !== session
          || !movingRef.current
        ) {
          if (!disposedRef.current && dragSessionRef.current === session && (!prepared || session.cancelled)) {
            releaseCapturedPointer(session);
            dragSessionRef.current = null;
            dragStartedRef.current = false;
            movingRef.current = false;
            setMoving(false);
            clearDragMovedSoon();
          }
          return;
        }
        const handoff = createFloatingDragHandoff(session);
        nativeDragStartedRef.current = true;
        releaseCapturedPointer(session);
        dragSessionRef.current = null;
        const dragResult = await startFloatingDrag(handoff);
        if (disposedRef.current) return;
        await finishMove(dragResult);
      })
      .catch(() => {
        if (disposedRef.current || (session.cancelled && dragSessionRef.current !== session)) return;
        releaseCapturedPointer(session);
        if (dragSessionRef.current === session) dragSessionRef.current = null;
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
    if (!dragStartedRef.current) {
      const start = pointerStartRef.current;
      if (start && start.pointerId === event.pointerId) {
        releaseCapturedPointer(start, event.currentTarget);
        pointerStartRef.current = null;
      } else {
        releaseEventPointerCapture(event);
      }
      return;
    }
    // Once native drag is active, Rust tracks the real hardware mouse button
    // until release (ReleaseCapture triggers pointercancel inside WebView2).
    if (nativeDragStartedRef.current) return;
    const session = dragSessionRef.current;
    if (!session || session.pointerId !== event.pointerId || session.cancelled || session.released) return;
    updateFloatingDragSession(session, event);
    session.released = true;
    releaseCapturedPointer(session, event.currentTarget);
  }

  function handleBallPointerCancel(event) {
    if (disposedRef.current) return;
    if (!dragStartedRef.current) {
      const start = pointerStartRef.current;
      if (start && start.pointerId === event.pointerId) {
        releaseCapturedPointer(start, event.currentTarget);
        pointerStartRef.current = null;
      } else {
        releaseEventPointerCapture(event);
      }
      return;
    }
    if (nativeDragStartedRef.current) return;
    const session = dragSessionRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    if (session.released) {
      releaseCapturedPointer(session, event.currentTarget);
      return;
    }
    session.cancelled = true;
    releaseCapturedPointer(session, event.currentTarget);
    dragSessionRef.current = null;
    dragStartedRef.current = false;
    endControllerDrag({ reopen: false });
    movingRef.current = false;
    setMoving(false);
    setStatus(nearRef.current ? "near" : "idle");
    clearDragMovedSoon();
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
      const dragEndOptions = resolvePostDragEndOptions(dragResult, saveFailed);
      if (typeof dragEndOptions.cursorOnBall === "boolean") {
        nearRef.current = dragEndOptions.cursorOnBall;
      }
      endControllerDrag(dragEndOptions);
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

export function createFloatingDragStartSnapshot(event, options = {}) {
  if (!Number.isFinite(event?.clientX) || !Number.isFinite(event?.clientY)) return null;
  const slotRect = normalizeSlotRect(options.slotRect) || readBallSlotRect(event.currentTarget);
  const scaleFactor = normalizeDragScaleFactor(options.scaleFactor ?? readWindowScaleFactor());
  const hasScreen = hasScreenCoordinates(event);
  return {
    pointerId: event.pointerId,
    captureTarget: event.currentTarget || null,
    clientX: event.clientX,
    clientY: event.clientY,
    screenX: hasScreen ? event.screenX : null,
    screenY: hasScreen ? event.screenY : null,
    grabOffsetDipX: event.clientX - slotRect.left,
    grabOffsetDipY: event.clientY - slotRect.top,
    scaleFactor,
  };
}

export function updateFloatingDragSession(session, event) {
  if (!session || session.cancelled || session.released || session.pointerId !== event?.pointerId) return false;
  const delta = resolvePointerDeltaDip({
    clientX: session.startClientX,
    clientY: session.startClientY,
    screenX: session.startScreenX,
    screenY: session.startScreenY,
  }, event);
  if (!delta) return false;
  session.deltaDipX = delta.x;
  session.deltaDipY = delta.y;
  return true;
}

function resolvePointerDeltaDip(origin, event) {
  if (
    origin?.screenX !== null
    && origin?.screenX !== undefined
    && origin?.screenY !== null
    && origin?.screenY !== undefined
    && hasScreenCoordinates(event)
  ) {
    return {
      x: event.screenX - origin.screenX,
      y: event.screenY - origin.screenY,
    };
  }
  if (
    Number.isFinite(origin?.clientX)
    && Number.isFinite(origin?.clientY)
    && Number.isFinite(event?.clientX)
    && Number.isFinite(event?.clientY)
  ) {
    return {
      x: event.clientX - origin.clientX,
      y: event.clientY - origin.clientY,
    };
  }
  return null;
}

export function createFloatingDragHandoff(session) {
  const scaleFactor = normalizeDragScaleFactor(session?.scaleFactor);
  return {
    grabOffsetX: toPhysicalPixels(session?.grabOffsetDipX, scaleFactor),
    grabOffsetY: toPhysicalPixels(session?.grabOffsetDipY, scaleFactor),
    deltaX: toPhysicalPixels(session?.deltaDipX, scaleFactor),
    deltaY: toPhysicalPixels(session?.deltaDipY, scaleFactor),
    released: Boolean(session?.released),
  };
}

export function resolvePostDragEndOptions(dragResult, saveFailed = false) {
  if (saveFailed || typeof dragResult?.cursorOnBall !== "boolean") {
    return { reopen: false };
  }
  return {
    reopen: dragResult.cursorOnBall,
    cursorOnBall: dragResult.cursorOnBall,
  };
}

function readWindowScaleFactor() {
  return normalizeDragScaleFactor(globalThis.window?.devicePixelRatio);
}

function normalizeDragScaleFactor(value) {
  const factor = Number(value);
  return Number.isFinite(factor) && factor > 0 ? factor : 1;
}

function hasScreenCoordinates(event) {
  return Number.isFinite(event?.screenX) && Number.isFinite(event?.screenY);
}

function normalizeSlotRect(rect) {
  if (
    rect
    && Number.isFinite(rect.left)
    && Number.isFinite(rect.top)
    && Number.isFinite(rect.width)
    && Number.isFinite(rect.height)
    && rect.width > 0
    && rect.height > 0
  ) {
    return {
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
    };
  }
  return null;
}

function readBallSlotRect(target) {
  const slot = target?.closest?.(".floating-ball-slot") || target?.parentElement || null;
  const rect = typeof slot?.getBoundingClientRect === "function" ? slot.getBoundingClientRect() : null;
  return normalizeSlotRect(rect) || {
    left: 0,
    top: 0,
    width: FLOATING_BALL_CONSTANTS.ballSizeDip,
    height: FLOATING_BALL_CONSTANTS.ballSizeDip,
  };
}

function toPhysicalPixels(dipValue, scaleFactor) {
  const raw = Math.round((Number(dipValue) || 0) * scaleFactor);
  const clamped = Math.max(-MAX_HANDOFF_COORD_PX, Math.min(MAX_HANDOFF_COORD_PX, raw));
  return Object.is(clamped, -0) ? 0 : clamped;
}

function releaseCapturedPointer(holder, fallbackTarget = null) {
  if (!holder) return;
  const target = holder.captureTarget || fallbackTarget;
  const pointerId = holder.pointerId;
  holder.captureTarget = null;
  if (!target || pointerId === undefined) return;
  try {
    if (target.hasPointerCapture?.(pointerId)) {
      target.releasePointerCapture(pointerId);
    }
  } catch {
    // Pointer capture may already have been released by WebView2 or window teardown.
  }
}

function releaseEventPointerCapture(event) {
  const target = event?.currentTarget;
  const pointerId = event?.pointerId;
  if (!target || pointerId === undefined) return;
  try {
    if (target.hasPointerCapture?.(pointerId)) {
      target.releasePointerCapture(pointerId);
    }
  } catch {
    // Ignore release errors for synthetic or already-released captures.
  }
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
