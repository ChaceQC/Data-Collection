export function getNextSidebarGroupIds({
  activeNav = "library",
  directoryView = null,
  currentGroupIds = [],
  targetGroupId = "",
} = {}) {
  if (!targetGroupId) return [];
  const groupIds = Array.isArray(currentGroupIds) ? currentGroupIds : [];
  const isLibraryRoot = activeNav === "library" && !directoryView;
  const isSoleSelected = groupIds.length === 1 && groupIds[0] === targetGroupId;
  if (isLibraryRoot && isSoleSelected) return [];
  return [targetGroupId];
}

export function resolveTrayOpenSettingsAction({
  settingsOpen = false,
  settingsLoading = false,
  hasBlockingModal = false,
  previewOpen = false,
  detailsOpen = false,
} = {}) {
  if (settingsOpen) return { action: "noop" };
  if (settingsLoading) return { action: "busy", message: "正在读取设置，请稍候" };
  if (hasBlockingModal) return { action: "blocked", message: "请先完成或关闭当前操作后再打开设置" };
  return {
    action: "open",
    closePreview: Boolean(previewOpen),
    closeDetails: Boolean(detailsOpen),
  };
}

export function createDialogStack() {
  const stack = [];
  return {
    push(entry) {
      if (!entry) return stack.length;
      const existingIndex = stack.lastIndexOf(entry);
      if (existingIndex >= 0) stack.splice(existingIndex, 1);
      stack.push(entry);
      return stack.length;
    },
    remove(entry) {
      const index = stack.lastIndexOf(entry);
      if (index >= 0) stack.splice(index, 1);
      return stack.length;
    },
    isTop(entry) {
      return Boolean(entry) && stack.length > 0 && stack[stack.length - 1] === entry;
    },
    top() {
      return stack.length > 0 ? stack[stack.length - 1] : null;
    },
    size() {
      return stack.length;
    },
  };
}

export function createDialogTrapHandlers({
  dialog,
  stack,
  onClose,
  isBusy = () => false,
  getInitialFocus = () => null,
  focusableSelector = "",
  getDocument = () => document,
}) {
  function handleKeyDown(event) {
    if (!stack.isTop(dialog)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation?.();
      if (!isBusy()) onClose();
      return;
    }
    if (event.key !== "Tab") return;
    const focusable = [...dialog.querySelectorAll(focusableSelector)];
    if (!focusable.length) {
      event.preventDefault();
      dialog.focus();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const activeElement = getDocument()?.activeElement;
    if (event.shiftKey && activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  function handleFocusIn(event) {
    if (!stack.isTop(dialog)) return;
    if (dialog.contains(event.target)) return;
    event.preventDefault();
    const preferred = getInitialFocus?.();
    const target = preferred || dialog.querySelector(focusableSelector) || dialog;
    target.focus();
  }

  return { handleKeyDown, handleFocusIn };
}

export function resolveTopClosableLayer(state) {
  if (!state) return null;
  if (state.groupManagerOpen) return { layer: "group-manager", close: !state.groupManagerBusy };
  if (state.pendingAction) return { layer: "pending-action", close: true };
  if (state.resetConfirmationOpen) return { layer: "reset-confirmation", close: !state.resetConfirmationBusy };
  if (state.settingsOpen) return { layer: "settings", close: !state.settingsSaving };
  if (state.detailsEntryId) return { layer: "details", close: true };
  if (state.previewEntryId) return { layer: "preview", close: true };
  return null;
}

export function normalizeToastUndoRevision(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

export function getCommittedUndoRevision(result) {
  const revision = normalizeToastUndoRevision(result?.revision);
  if (revision === null) return null;
  if (!Array.isArray(result?.changedIds) || result.changedIds.length === 0) return null;
  return revision;
}

export function canUndoToast({ toast, undoStatus, currentRevision } = {}) {
  if (!toast || !undoStatus) return false;
  const targetRevision = normalizeToastUndoRevision(toast.undoRevision);
  if (targetRevision === null) return false;
  if (!Number.isSafeInteger(currentRevision) || currentRevision <= 0) return false;
  return targetRevision === currentRevision;
}

export function resolveUndoRequest(input) {
  if (input === undefined) return { targeted: false, expectedRevision: undefined };
  if (typeof input === "number") {
    return {
      targeted: true,
      expectedRevision: normalizeToastUndoRevision(input),
    };
  }
  if (input && typeof input === "object" && Object.prototype.hasOwnProperty.call(input, "expectedRevision")) {
    return {
      targeted: true,
      expectedRevision: normalizeToastUndoRevision(input.expectedRevision),
    };
  }
  return { targeted: false, expectedRevision: undefined };
}
