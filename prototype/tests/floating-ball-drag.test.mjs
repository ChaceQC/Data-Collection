import assert from "node:assert/strict";
import test from "node:test";
import { createElement, useRef } from "react";
import { act, create } from "react-test-renderer";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { createFloatingBallHoverController } from "../src/features/floating-ball/floatingBallHoverController.js";
import {
  createFloatingDragHandoff,
  createFloatingDragStartSnapshot,
  resolvePostDragEndOptions,
  updateFloatingDragSession,
  useFloatingBallDrag,
} from "../src/features/floating-ball/useFloatingBallDrag.js";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
if (!globalThis.window) {
  globalThis.window = {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  };
} else {
  globalThis.window.setTimeout ??= globalThis.setTimeout.bind(globalThis);
  globalThis.window.clearTimeout ??= globalThis.clearTimeout.bind(globalThis);
}

function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeDragResult(overrides = {}) {
  return {
    moved: true,
    cursorOnBall: true,
    x: 900,
    y: 240,
    scaleFactor: 1,
    monitorKey: "DISPLAY1",
    workArea: { x: 0, y: 0, width: 1920, height: 1040 },
    ...overrides,
  };
}

function makePointerEvent(clientX, clientY, options = {}) {
  const normalized = typeof options === "number" ? { pointerId: options } : options;
  const pointerId = normalized.pointerId ?? 1;
  const captureState = normalized.captureState || { captured: false, releaseCount: 0 };
  const slotRect = normalized.slotRect || null;
  const currentTarget = {
    setPointerCapture: () => { captureState.captured = true; },
    hasPointerCapture: () => captureState.captured,
    releasePointerCapture: () => {
      captureState.captured = false;
      captureState.releaseCount += 1;
    },
    ...(slotRect ? {
      closest: (selector) => (selector === ".floating-ball-slot"
        ? { getBoundingClientRect: () => slotRect }
        : null),
    } : {}),
  };
  return {
    button: normalized.button ?? 0,
    isPrimary: normalized.isPrimary,
    pointerId,
    clientX,
    clientY,
    ...(Number.isFinite(normalized.screenX) ? { screenX: normalized.screenX } : {}),
    ...(Number.isFinite(normalized.screenY) ? { screenY: normalized.screenY } : {}),
    currentTarget,
    captureState,
  };
}

async function mountDragHarness(t, { ipcHandler, initialNear = false, onOpen, onClose } = {}) {
  let currentDrag = null;
  let nearRefHandle = null;
  const statuses = [];
  const feedbacks = [];
  const placements = [];
  const directions = [];

  const controller = createFloatingBallHoverController({
    openDelayMs: 5,
    nearOpenDelayMs: 10,
    closeDelayMs: 8,
    onOpen: onOpen || (async () => true),
    onClose: onClose || (async () => true),
  });

  mockIPC((command, args) => ipcHandler(command, args));

  function Harness() {
    const nearRef = useRef(initialNear);
    const placementRef = useRef({
      mode: "edge",
      monitorKey: "DISPLAY1",
      edge: "right",
      offsetDip: 120,
      xDip: null,
      yDip: null,
    });
    nearRefHandle = nearRef;
    currentDrag = useFloatingBallDrag({
      isTauriRuntime: true,
      nearRef,
      placementRef,
      setFeedback: (message) => feedbacks.push({ message, status: "clear" }),
      setPlacement: (next) => placements.push(next),
      setStatus: (next) => statuses.push(next),
      showFeedback: (message, status) => {
        feedbacks.push({ message, status });
        statuses.push(status);
      },
      startControllerDrag: controller.beginDrag,
      endControllerDrag: controller.endDrag,
      updateDirection: (direction) => directions.push(direction),
    });
    return null;
  }

  let renderer;
  await act(async () => {
    renderer = create(createElement(Harness));
  });

  t.after(async () => {
    await act(async () => {
      renderer.unmount();
    });
    controller.dispose();
    clearMocks();
  });

  async function triggerDragGesture() {
    await act(async () => {
      currentDrag.handleBallPointerDown(makePointerEvent(10, 10));
      currentDrag.handleBallPointerMove(makePointerEvent(25, 10));
    });
  }

  return {
    controller,
    feedbacks,
    get drag() {
      return currentDrag;
    },
    get nearRef() {
      return nearRefHandle;
    },
    placements,
    statuses,
    directions,
    triggerDragGesture,
  };
}

test("F18: resolvePostDragEndOptions maps release samples and preserves failure fallback", () => {
  assert.deepEqual(resolvePostDragEndOptions({ cursorOnBall: true }, false), {
    reopen: true,
    cursorOnBall: true,
  });
  assert.deepEqual(resolvePostDragEndOptions({ cursorOnBall: false }, false), {
    reopen: false,
    cursorOnBall: false,
  });
  assert.deepEqual(resolvePostDragEndOptions({ cursorOnBall: true }, true), { reopen: false });
  assert.deepEqual(resolvePostDragEndOptions({}, false), { reopen: false });
  assert.deepEqual(resolvePostDragEndOptions(null, false), { reopen: false });
});

test("F18: releasing on the ball resumes hover and opens panel even when pre-drag near was false", async (t) => {
  const dragDeferred = deferred();
  const harness = await mountDragHarness(t, {
    initialNear: false,
    ipcHandler: (command, args) => {
      if (command === "start_floating_drag") return dragDeferred.promise;
      if (command === "save_floating_placement") return args.placement;
      throw new Error(`unexpected command: ${command}`);
    },
  });

  await harness.triggerDragGesture();
  assert.equal(harness.controller.getState(), "dragging");

  await act(async () => {
    dragDeferred.resolve(makeDragResult({ moved: true, cursorOnBall: true }));
    await Promise.resolve();
  });

  assert.equal(harness.nearRef.current, true);
  assert.equal(harness.controller.getSnapshot().suppressOpen, false);
  assert.equal(harness.controller.getState(), "hover-pending");
  assert.equal(harness.statuses.at(-1), "near");
  assert.equal(harness.placements.length, 1);

  await act(async () => {
    await wait(20);
  });
  assert.equal(harness.controller.getState(), "open");

  // Leaving after post-drag open still collapses reliably.
  await act(async () => {
    harness.controller.nearChanged(false);
    await wait(20);
  });
  assert.equal(harness.controller.getState(), "collapsed");
});

test("F18: releasing on the ball also resumes hover when moved=false", async (t) => {
  const dragDeferred = deferred();
  let saveCalled = false;
  const harness = await mountDragHarness(t, {
    initialNear: false,
    ipcHandler: (command) => {
      if (command === "start_floating_drag") return dragDeferred.promise;
      if (command === "save_floating_placement") {
        saveCalled = true;
        return null;
      }
      throw new Error(`unexpected command: ${command}`);
    },
  });

  await harness.triggerDragGesture();
  await act(async () => {
    dragDeferred.resolve(makeDragResult({ moved: false, cursorOnBall: true }));
    await Promise.resolve();
  });

  assert.equal(saveCalled, false);
  assert.equal(harness.nearRef.current, true);
  assert.equal(harness.controller.getState(), "hover-pending");

  await act(async () => {
    await wait(20);
  });
  assert.equal(harness.controller.getState(), "open");
});

test("F18: releasing outside the ball stays collapsed even with stale near/pointerInside and near event during save", async (t) => {
  const dragDeferred = deferred();
  const saveDeferred = deferred();
  const harness = await mountDragHarness(t, {
    initialNear: true,
    ipcHandler: (command) => {
      if (command === "start_floating_drag") return dragDeferred.promise;
      if (command === "save_floating_placement") return saveDeferred.promise;
      throw new Error(`unexpected command: ${command}`);
    },
  });

  await act(async () => {
    harness.controller.pointerEnter();
    harness.controller.nearChanged(true);
    await wait(15);
  });
  assert.equal(harness.controller.getState(), "open");

  await harness.triggerDragGesture();
  assert.equal(harness.controller.getState(), "dragging");

  await act(async () => {
    dragDeferred.resolve(makeDragResult({ moved: true, cursorOnBall: false }));
    await Promise.resolve();
  });

  // Even if a near=true event arrives while save_floating_placement is in flight,
  // B10's cursorOnBall=false sample must prevent a false popup.
  await act(async () => {
    harness.nearRef.current = true;
    harness.controller.nearChanged(true);
    saveDeferred.resolve({
      mode: "free",
      monitorKey: "DISPLAY1",
      edge: null,
      offsetDip: null,
      xDip: 900,
      yDip: 240,
    });
    await Promise.resolve();
  });

  assert.equal(harness.nearRef.current, false);
  assert.equal(harness.controller.getState(), "collapsed");
  assert.equal(harness.controller.getSnapshot().suppressOpen, true);
  assert.equal(harness.statuses.at(-1), "idle");

  await act(async () => {
    harness.controller.nearChanged(true);
    await wait(20);
  });
  assert.equal(harness.controller.getState(), "collapsed");
});

test("F18: save placement failure preserves error cleanup and does not reopen even when cursorOnBall=true", async (t) => {
  const dragDeferred = deferred();
  const harness = await mountDragHarness(t, {
    initialNear: true,
    ipcHandler: (command) => {
      if (command === "start_floating_drag") return dragDeferred.promise;
      if (command === "save_floating_placement") return Promise.reject("磁盘不可写");
      throw new Error(`unexpected command: ${command}`);
    },
  });

  await harness.triggerDragGesture();
  await act(async () => {
    dragDeferred.resolve(makeDragResult({ moved: true, cursorOnBall: true }));
    await Promise.resolve();
  });

  assert.equal(harness.controller.getState(), "collapsed");
  assert.equal(harness.controller.getSnapshot().suppressOpen, true);
  assert.equal(harness.statuses.at(-1), "error");
  assert.ok(harness.feedbacks.some((item) => item.status === "error" && item.message.includes("位置无法保存")));

  await act(async () => {
    await wait(20);
  });
  assert.equal(harness.controller.getState(), "collapsed");
});

test("F18: native drag error or contract mismatch keeps existing error cleanup without reopening", async (t) => {
  const harness = await mountDragHarness(t, {
    initialNear: true,
    ipcHandler: (command) => {
      if (command === "start_floating_drag") {
        // Missing cursorOnBall triggers IpcContractError in parseFloatingDragResult.
        return {
          moved: true,
          x: 900,
          y: 240,
          scaleFactor: 1,
          monitorKey: "DISPLAY1",
          workArea: { x: 0, y: 0, width: 1920, height: 1040 },
        };
      }
      throw new Error(`unexpected command: ${command}`);
    },
  });

  await harness.triggerDragGesture();
  await act(async () => {
    await wait(20);
  });

  assert.equal(harness.controller.getState(), "collapsed");
  assert.equal(harness.controller.getSnapshot().suppressOpen, true);
  assert.ok(harness.feedbacks.some((item) => item.status === "error" && item.message.includes("悬浮球无法移动")));
});

test("F18: cancelling drag before native drag starts keeps existing cancel cleanup without reopening", async (t) => {
  const closeDeferred = deferred();
  let nativeDragCalled = false;
  const harness = await mountDragHarness(t, {
    initialNear: true,
    onClose: () => closeDeferred.promise,
    ipcHandler: (command) => {
      if (command === "start_floating_drag") {
        nativeDragCalled = true;
        return makeDragResult({ cursorOnBall: true });
      }
      throw new Error(`unexpected command: ${command}`);
    },
  });

  await act(async () => {
    harness.controller.pointerEnter();
    await wait(15);
  });
  assert.equal(harness.controller.getState(), "open");

  await harness.triggerDragGesture();
  assert.equal(harness.controller.getState(), "closing");

  await act(async () => {
    harness.drag.handleBallPointerCancel(makePointerEvent(25, 10));
    closeDeferred.resolve(true);
    await wait(20);
  });

  assert.equal(nativeDragCalled, false);
  assert.equal(harness.controller.getState(), "collapsed");
  assert.equal(harness.controller.getSnapshot().suppressOpen, true);
});

test("F19: handoff helpers normalize grab offset, DPI scaling, negative zero, and coordinate bounds", () => {
  const start = createFloatingDragStartSnapshot(
    makePointerEvent(392, 52, {
      screenX: 932,
      screenY: 152,
      slotRect: { left: 360, top: 20, width: 64, height: 64 },
    }),
    { scaleFactor: 1.5 },
  );
  assert.equal(start.grabOffsetDipX, 32);
  assert.equal(start.grabOffsetDipY, 32);

  const session = {
    pointerId: start.pointerId,
    startClientX: start.clientX,
    startClientY: start.clientY,
    startScreenX: start.screenX,
    startScreenY: start.screenY,
    grabOffsetDipX: start.grabOffsetDipX,
    grabOffsetDipY: start.grabOffsetDipY,
    deltaDipX: -0,
    deltaDipY: 0,
    scaleFactor: 1.5,
    released: false,
    cancelled: false,
  };
  assert.deepEqual(createFloatingDragHandoff(session), {
    grabOffsetX: 48,
    grabOffsetY: 48,
    deltaX: 0,
    deltaY: 0,
    released: false,
  });

  // Uses screen coordinates when client coordinates jump during panel collapse.
  assert.equal(updateFloatingDragSession(session, makePointerEvent(56, 68, { screenX: 956, screenY: 168 })), true);
  assert.deepEqual(createFloatingDragHandoff(session), {
    grabOffsetX: 48,
    grabOffsetY: 48,
    deltaX: 36,
    deltaY: 24,
    released: false,
  });

  // Ignores mismatched pointerId and clamps runaway coordinates.
  assert.equal(updateFloatingDragSession(session, makePointerEvent(999, 999, { pointerId: 2, screenX: 2000, screenY: 2000 })), false);
  assert.deepEqual(createFloatingDragHandoff({ ...session, deltaDipX: 50_000, deltaDipY: -50_000 }), {
    grabOffsetX: 48,
    grabOffsetY: 48,
    deltaX: 32_768,
    deltaY: -32_768,
    released: false,
  });
});

test("F19: plain click and sub-threshold jitter do not move and still toggle the panel", async (t) => {
  let nativeDragCalled = false;
  let toggleCount = 0;
  const harness = await mountDragHarness(t, {
    ipcHandler: (command) => {
      if (command === "start_floating_drag") {
        nativeDragCalled = true;
        return makeDragResult();
      }
      throw new Error(`unexpected command: ${command}`);
    },
  });

  const captureState = { captured: false, releaseCount: 0 };
  await act(async () => {
    harness.drag.handleBallPointerDown(makePointerEvent(20, 20, { screenX: 920, screenY: 120, captureState }));
    assert.equal(captureState.captured, true);
    harness.drag.handleBallPointerMove(makePointerEvent(23, 22, { screenX: 923, screenY: 122, captureState }));
    harness.drag.handleBallPointerUp(makePointerEvent(23, 22, { screenX: 923, screenY: 122, captureState }));
    harness.drag.handleBallClick(() => { toggleCount += 1; });
  });

  assert.equal(captureState.captured, false);
  assert.equal(nativeDragCalled, false);
  assert.equal(harness.controller.getState(), "collapsed");
  assert.equal(toggleCount, 1);

  // Even if the window shifts left while expanding during a held click, 1px screen jitter must not trigger a drag.
  await act(async () => {
    harness.drag.handleBallPointerDown(makePointerEvent(32, 32, { screenX: 932, screenY: 132, captureState }));
    harness.drag.handleBallPointerMove(makePointerEvent(393, 32, { screenX: 933, screenY: 132, captureState }));
    harness.drag.handleBallPointerUp(makePointerEvent(393, 32, { screenX: 933, screenY: 132, captureState }));
    harness.drag.handleBallClick(() => { toggleCount += 1; });
  });

  assert.equal(nativeDragCalled, false);
  assert.equal(toggleCount, 2);
});

test("F19: quick short drag released while panel is closing preserves grab start and displacement for B11", async (t) => {
  const previousDpr = globalThis.window.devicePixelRatio;
  globalThis.window.devicePixelRatio = 1.5;
  t.after(() => {
    globalThis.window.devicePixelRatio = previousDpr;
  });

  const closeDeferred = deferred();
  const dragCalls = [];
  let toggleCount = 0;
  const harness = await mountDragHarness(t, {
    initialNear: true,
    onClose: () => closeDeferred.promise,
    ipcHandler: (command, args) => {
      if (command === "start_floating_drag") {
        dragCalls.push(args);
        return makeDragResult({
          moved: true,
          cursorOnBall: false,
          x: 936,
          y: 264,
          scaleFactor: 1.5,
        });
      }
      if (command === "save_floating_placement") return args.placement;
      throw new Error(`unexpected command: ${command}`);
    },
  });

  await act(async () => {
    harness.controller.pointerEnter();
    await wait(15);
  });
  assert.equal(harness.controller.getState(), "open");

  const captureState = { captured: false, releaseCount: 0 };
  const slotRect = { left: 360, top: 20, width: 64, height: 64 };
  await act(async () => {
    harness.drag.handleBallPointerDown(makePointerEvent(392, 52, {
      screenX: 932,
      screenY: 152,
      slotRect,
      captureState,
    }));
    harness.drag.handleBallPointerMove(makePointerEvent(400, 56, {
      screenX: 940,
      screenY: 156,
      slotRect,
      captureState,
    }));
  });

  assert.equal(harness.controller.getState(), "closing");
  assert.equal(captureState.captured, true);

  // Simulate panel collapse shifting client coordinates while user finishes a short drag and releases.
  await act(async () => {
    harness.drag.handleBallPointerMove(makePointerEvent(52, 62, {
      screenX: 952,
      screenY: 162,
      captureState,
    }));
    // Ignore unrelated pointer events during the active session.
    harness.drag.handleBallPointerUp(makePointerEvent(0, 0, { pointerId: 2, screenX: 0, screenY: 0 }));
    harness.drag.handleBallPointerCancel(makePointerEvent(0, 0, { pointerId: 2, screenX: 0, screenY: 0 }));
    harness.drag.handleBallPointerUp(makePointerEvent(56, 68, {
      screenX: 956,
      screenY: 168,
      captureState,
    }));
    // A late pointercancel after normal pointerup must not abort the already-completed short drag.
    harness.drag.handleBallPointerCancel(makePointerEvent(56, 68, {
      screenX: 956,
      screenY: 168,
      captureState,
    }));
    // Synthetic click emitted after pointerup must stay suppressed.
    harness.drag.handleBallClick(() => { toggleCount += 1; });
  });

  assert.equal(captureState.captured, false);
  assert.equal(toggleCount, 0);
  assert.equal(dragCalls.length, 0);

  await act(async () => {
    closeDeferred.resolve(true);
    await wait(20);
  });

  assert.deepEqual(dragCalls, [{
    handoff: {
      grabOffsetX: 48,
      grabOffsetY: 48,
      deltaX: 36,
      deltaY: 24,
      released: true,
    },
  }]);
  assert.equal(harness.placements.length, 1);
  assert.equal(harness.controller.getState(), "collapsed");
  assert.equal(harness.controller.getSnapshot().suppressOpen, true);
});

test("F19: active drag keeps updating displacement while closing and releases capture upon native handoff", async (t) => {
  const closeDeferred = deferred();
  const dragDeferred = deferred();
  const dragCalls = [];
  const captureState = { captured: false, releaseCount: 0 };
  const harness = await mountDragHarness(t, {
    initialNear: true,
    onClose: () => closeDeferred.promise,
    ipcHandler: (command, args) => {
      if (command === "start_floating_drag") {
        assert.equal(captureState.captured, false);
        dragCalls.push(args);
        return dragDeferred.promise;
      }
      if (command === "save_floating_placement") return args.placement;
      throw new Error(`unexpected command: ${command}`);
    },
  });

  await act(async () => {
    harness.controller.pointerEnter();
    await wait(15);
  });
  assert.equal(harness.controller.getState(), "open");

  await act(async () => {
    harness.drag.handleBallPointerDown(makePointerEvent(24, 30, { screenX: 924, screenY: 130, captureState }));
    harness.drag.handleBallPointerMove(makePointerEvent(30, 30, { screenX: 930, screenY: 130, captureState }));
    harness.drag.handleBallPointerMove(makePointerEvent(44, 18, { screenX: 944, screenY: 118, captureState }));
  });
  assert.equal(captureState.captured, true);

  await act(async () => {
    closeDeferred.resolve(true);
    await Promise.resolve();
  });

  assert.equal(captureState.captured, false);
  assert.deepEqual(dragCalls, [{
    handoff: {
      grabOffsetX: 24,
      grabOffsetY: 30,
      deltaX: 20,
      deltaY: -12,
      released: false,
    },
  }]);

  // WebView2 emits pointercancel when Rust calls ReleaseCapture; native drag must continue uninterrupted.
  await act(async () => {
    harness.drag.handleBallPointerCancel(makePointerEvent(44, 18, { screenX: 944, screenY: 118, captureState }));
    dragDeferred.resolve(makeDragResult({ moved: true, cursorOnBall: true }));
    await Promise.resolve();
  });

  assert.equal(harness.placements.length, 1);
  assert.equal(harness.controller.getState(), "hover-pending");
});

test("F19: failed panel close aborts native handoff and releases pointer capture cleanly", async (t) => {
  const closeDeferred = deferred();
  let nativeDragCalled = false;
  const captureState = { captured: false, releaseCount: 0 };
  const harness = await mountDragHarness(t, {
    initialNear: true,
    onClose: () => closeDeferred.promise,
    ipcHandler: (command) => {
      if (command === "start_floating_drag") {
        nativeDragCalled = true;
        return makeDragResult();
      }
      throw new Error(`unexpected command: ${command}`);
    },
  });

  await act(async () => {
    harness.controller.pointerEnter();
    await wait(15);
  });
  assert.equal(harness.controller.getState(), "open");

  await act(async () => {
    harness.drag.handleBallPointerDown(makePointerEvent(16, 16, { screenX: 916, screenY: 116, captureState }));
    harness.drag.handleBallPointerMove(makePointerEvent(30, 16, { screenX: 930, screenY: 116, captureState }));
  });
  assert.equal(captureState.captured, true);

  await act(async () => {
    closeDeferred.resolve(false);
    await wait(20);
  });

  assert.equal(nativeDragCalled, false);
  assert.equal(captureState.captured, false);
  assert.equal(harness.drag.moving, false);
  assert.equal(harness.controller.getState(), "open");
});
