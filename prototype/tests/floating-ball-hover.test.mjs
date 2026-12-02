import assert from "node:assert/strict";
import test from "node:test";
import {
  createFloatingBallHoverController,
  isFloatingPanelVisible,
} from "../src/features/floating-ball/floatingBallHoverController.js";

function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

test("opens once after the delay and cancels the timer on leave", async () => {
  const opened = [];
  const controller = createFloatingBallHoverController({
    openDelayMs: 5,
    closeDelayMs: 5,
    onOpen: async (context) => {
      opened.push(context);
      return true;
    },
  });

  controller.pointerEnter();
  controller.pointerEnter();
  assert.equal(controller.getSnapshot().hasOpenTimer, true);
  await wait(15);
  assert.equal(opened.length, 1);
  assert.equal(controller.getState(), "open");
  controller.pointerLeave();
  await wait(15);
  assert.equal(controller.getState(), "collapsed");
  controller.dispose();
});

test("keeps the panel open while moving from the ball into the panel", async () => {
  const controller = createFloatingBallHoverController({ openDelayMs: 1, closeDelayMs: 8 });
  controller.pointerEnter();
  await wait(8);
  assert.equal(controller.getState(), "open");
  controller.pointerLeave();
  assert.equal(controller.getState(), "close-pending");
  controller.pointerEnter();
  await wait(15);
  assert.equal(controller.getState(), "open");
  assert.equal(isFloatingPanelVisible(controller.getState()), true);
  controller.dispose();
});

test("explicit close suppresses stale near events until a new enter", async () => {
  const controller = createFloatingBallHoverController({ openDelayMs: 2, closeDelayMs: 2 });
  controller.nearChanged(true);
  await wait(8);
  assert.equal(controller.getState(), "open");
  await controller.explicitClose();
  assert.equal(controller.getState(), "collapsed");
  controller.nearChanged(true);
  await wait(8);
  assert.equal(controller.getState(), "collapsed");
  controller.pointerEnter();
  await wait(8);
  assert.equal(controller.getState(), "open");
  controller.dispose();
});

test("dragging invalidates an opening operation and resumes hover after release", async () => {
  let resolveOpen;
  const opened = new Promise((resolve) => {
    resolveOpen = resolve;
  });
  const events = [];
  const controller = createFloatingBallHoverController({
    openDelayMs: 1,
    onOpen: () => opened,
    onStateChange: (state) => events.push(state),
  });
  controller.pointerEnter();
  await wait(5);
  assert.equal(controller.getState(), "opening");
  const dragging = controller.beginDrag();
  resolveOpen(true);
  assert.equal(await dragging, true);
  assert.equal(controller.getState(), "dragging");
  controller.endDrag();
  await wait(8);
  assert.equal(controller.getState(), "open");
  assert.ok(events.includes("dragging"));
  controller.dispose();
});

test("a failed close keeps the panel usable and reports the failure", async () => {
  const errors = [];
  const controller = createFloatingBallHoverController({
    openDelayMs: 1,
    onClose: async () => false,
    onError: (error) => errors.push(error),
  });
  controller.pointerEnter();
  await wait(5);
  assert.equal(controller.getState(), "open");
  assert.equal(await controller.explicitClose(), false);
  assert.equal(controller.getState(), "open");
  assert.deepEqual(errors.map((error) => error.phase), ["close"]);
  controller.dispose();
});

test("pinned and interaction-locked panels ignore pointer leave until released or explicitly closed", async () => {
  const controller = createFloatingBallHoverController({ openDelayMs: 2, closeDelayMs: 5 });
  controller.pointerEnter();
  await wait(10);
  assert.equal(controller.getState(), "open");

  controller.setInteractionLock(true);
  controller.pointerLeave();
  await wait(12);
  assert.equal(controller.getState(), "open");
  assert.equal(controller.getSnapshot().interactionLocked, true);

  controller.setPinned(true);
  controller.setInteractionLock(false);
  await wait(12);
  assert.equal(controller.getState(), "open");
  assert.equal(controller.getSnapshot().pinned, true);

  controller.setPinned(false);
  await wait(12);
  assert.equal(controller.getState(), "collapsed");
  controller.dispose();
});

test("direct pointer hover accelerates a slower pending near-open timer", async () => {
  const scheduledDelays = [];
  let timerId = 0;
  const timers = new Map();
  const controller = createFloatingBallHoverController({
    openDelayMs: 50,
    nearOpenDelayMs: 120,
    closeDelayMs: 200,
    scheduler: {
      set: (callback, delay) => {
        const id = ++timerId;
        scheduledDelays.push(delay);
        timers.set(id, callback);
        return id;
      },
      clear: (id) => {
        timers.delete(id);
      },
    },
  });

  controller.nearChanged(true);
  assert.deepEqual(scheduledDelays, [120]);
  assert.equal(timers.size, 1);

  // Moving directly onto the ball upgrades the slower 120ms near timer to 50ms.
  controller.pointerEnter();
  assert.deepEqual(scheduledDelays, [120, 50]);
  assert.equal(timers.size, 1);

  // Subsequent near events must not downgrade or reset the faster 50ms timer.
  controller.nearChanged(true);
  assert.deepEqual(scheduledDelays, [120, 50]);
  assert.equal(timers.size, 1);

  const [pendingCallback] = timers.values();
  timers.clear();
  pendingCallback();
  await wait(0);
  assert.equal(controller.getState(), "open");
  controller.dispose();
});

test("F18: endDrag with cursorOnBall=true resumes hover regardless of stale pre-drag presence and still auto-closes on leave", async () => {
  const controller = createFloatingBallHoverController({ openDelayMs: 2, closeDelayMs: 5 });

  // Simulate stale false presence (e.g. pointerleave fired during native drag and near was false).
  assert.equal(await controller.beginDrag(), true);
  assert.equal(controller.getState(), "dragging");
  assert.equal(controller.getSnapshot().suppressOpen, true);

  controller.endDrag({ reopen: true, cursorOnBall: true });
  assert.equal(controller.getState(), "hover-pending");
  assert.equal(controller.getSnapshot().suppressOpen, false);
  assert.equal(controller.getSnapshot().pointerInside, false);
  assert.equal(controller.getSnapshot().near, true);

  await wait(10);
  assert.equal(controller.getState(), "open");

  // Moving away after drag must auto-collapse via nearChanged(false) even without a DOM pointerleave.
  controller.nearChanged(false);
  await wait(12);
  assert.equal(controller.getState(), "collapsed");
  controller.dispose();
});

test("F18: endDrag with cursorOnBall=false clears stale presence, avoids false popup, and recovers on explicit enter or leave-reenter", async () => {
  const controller = createFloatingBallHoverController({ openDelayMs: 2, closeDelayMs: 5 });

  controller.pointerEnter();
  controller.nearChanged(true);
  await wait(8);
  assert.equal(controller.getState(), "open");

  assert.equal(await controller.beginDrag(), true);
  assert.equal(controller.getState(), "dragging");

  controller.endDrag({ reopen: false, cursorOnBall: false });
  assert.equal(controller.getState(), "collapsed");
  assert.equal(controller.getSnapshot().pointerInside, false);
  assert.equal(controller.getSnapshot().near, false);
  assert.equal(controller.getSnapshot().suppressOpen, true);

  // A subsequent near=true while cursor is just outside the ball must not mis-pop.
  controller.nearChanged(true);
  await wait(10);
  assert.equal(controller.getState(), "collapsed");

  // Leaving the near ring clears suppression so the next approach opens normally.
  controller.nearChanged(false);
  assert.equal(controller.getSnapshot().suppressOpen, false);
  controller.nearChanged(true);
  await wait(10);
  assert.equal(controller.getState(), "open");

  // Direct pointerEnter also recovers immediately after an off-ball release.
  assert.equal(await controller.beginDrag(), true);
  controller.endDrag({ reopen: false, cursorOnBall: false });
  assert.equal(controller.getState(), "collapsed");
  controller.pointerEnter();
  await wait(10);
  assert.equal(controller.getState(), "open");
  controller.dispose();
});

test("F18: nearChanged(false) cancels pending post-drag hover open when pointer leaves before delay", async () => {
  const controller = createFloatingBallHoverController({ openDelayMs: 20, closeDelayMs: 5 });
  assert.equal(await controller.beginDrag(), true);
  controller.endDrag({ reopen: true, cursorOnBall: true });
  assert.equal(controller.getState(), "hover-pending");

  controller.nearChanged(false);
  assert.equal(controller.getState(), "collapsed");
  assert.equal(controller.getSnapshot().hasOpenTimer, false);
  await wait(30);
  assert.equal(controller.getState(), "collapsed");
  controller.dispose();
});
