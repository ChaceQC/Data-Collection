import {
  invokeCommand,
  isDesktopRuntime,
  makeFloatingDragArgs,
  normalizeFloatingOpenAction,
  parseExternalOpenResult,
  parseFloatingDragResult,
  parseFloatingFilesResult,
  parseFloatingRecentResult,
  parseFloatingRecordResult,
  parseWindowStatus,
} from "../../lib/ipcContracts.js";
import { buildFloatingFilesCommandArgs } from "./floatingLibraryModel.js";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { currentMonitor, getCurrentWindow } from "@tauri-apps/api/window";
import { PhysicalPosition, PhysicalSize } from "@tauri-apps/api/dpi";

export function canUseFloatingBallRuntime() {
  return isDesktopRuntime();
}

export function loadFloatingPlacement() {
  return invokeCommand("load_floating_placement");
}

export function saveFloatingPlacement(placement) {
  return invokeCommand("save_floating_placement", { placement });
}

export function getFloatingRecent() {
  return invokeCommand("get_floating_recent", undefined, parseFloatingRecentResult);
}

export function getFloatingFiles(query = {}) {
  return invokeCommand("get_floating_files", buildFloatingFilesCommandArgs(query), parseFloatingFilesResult);
}

export function recordFloatingPaths(paths) {
  return invokeCommand("record_floating_paths", { paths }, parseFloatingRecordResult);
}

export function openMainFromFloating(fileId, action = "locate") {
  return invokeCommand("open_main_from_floating", { fileId, action: normalizeFloatingOpenAction(action) });
}

export function revealFloatingFile(fileId) {
  return invokeCommand("reveal_indexed_file", { fileId }, parseExternalOpenResult);
}

export function showMainWindow() {
  return invokeCommand("show_main_window");
}

export function listenFloatingEvent(eventName, handler) {
  return getCurrentWindow().listen(eventName, handler);
}

export function listenFloatingDrop(handler) {
  return getCurrentWebview().onDragDropEvent(handler);
}

export function listenFloatingMoved(handler) {
  return getCurrentWindow().onMoved(handler);
}

export function startFloatingDrag(handoff) {
  return invokeCommand("start_floating_drag", makeFloatingDragArgs(handoff), parseFloatingDragResult);
}

export function setFloatingWindowBounds(x, y, width, height, hitRects = null) {
  const normalizedHitRects = Array.isArray(hitRects) && hitRects.length
    ? hitRects.map((rect) => ({
      x: Math.round(rect.x),
      y: Math.round(rect.y),
      width: Math.max(1, Math.round(rect.width)),
      height: Math.max(1, Math.round(rect.height)),
    }))
    : null;
  return invokeCommand("set_floating_window_bounds", {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.max(1, Math.round(width)),
    height: Math.max(1, Math.round(height)),
    hitRects: normalizedHitRects,
  });
}

export function getFloatingWindowPosition() {
  return getCurrentWindow().outerPosition();
}

export function getFloatingCurrentMonitor() {
  return currentMonitor();
}

export function getFloatingScaleFactor() {
  return getCurrentWindow().scaleFactor();
}

export function resizeFloatingWindow(width, height) {
  return getCurrentWindow().setSize(new PhysicalSize(Math.round(width), Math.round(height)));
}

export function moveFloatingWindow(x, y) {
  return getCurrentWindow().setPosition(new PhysicalPosition(Math.round(x), Math.round(y)));
}
