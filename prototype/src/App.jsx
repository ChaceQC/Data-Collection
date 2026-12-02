import { useCallback, useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { PreviewPane } from "./features/preview/PreviewPane";
import {
  BatchRemoveDialog,
  DeleteOriginalDialog,
  GroupManagerDialog,
  LibraryActionDialog,
  RenameDialog,
  RemoveIndexDialog,
} from "./features/library/LibraryActions";
import {
  EditGroupDialog,
  EditTagsDialog,
  EntryDetailsDialog,
} from "./features/library/LibraryEntryDialogs.jsx";
import { ImportFolderDialog } from "./features/library/ImportFolderDialog.jsx";
import { EmptyImportProgress, ImportProgressBanner } from "./features/library/ImportProgressNotice.jsx";
import { getImportProgressView } from "./features/library/recursiveImportModel.js";
import { LibraryPanel } from "./features/library/LibraryPanel";
import { useIndexController } from "./features/library/useIndexController";
import { useLibraryActions } from "./features/library/useLibraryActions";
import { useLibraryNavigation } from "./features/library/useLibraryNavigation";
import { useContentIndexController } from "./features/library/useContentIndexController.js";
import { SettingsPanel } from "./features/settings/SettingsPanel";
import { DEFAULT_SETTINGS } from "./features/settings/settingsModel";
import { useSettingsController } from "./features/settings/useSettingsController";
import { useWindowController } from "./features/window/useWindowController";
import { OperationCenter } from "./features/operations/OperationCenter.jsx";
import { useOperationController } from "./features/operations/useOperationController.js";
import {
  clearSelectionOnContextChange,
  countEntriesInGroup,
  getNavigationCount,
  retainExistingSelection,
  SEARCH_MODES,
} from "./features/library/libraryModel";
import { isMainIndexEntry } from "./features/library/libraryControllerModel.js";
import {
  canUndoToast,
  getNextSidebarGroupIds,
  normalizeToastUndoRevision,
  resolveTopClosableLayer,
  resolveTrayOpenSettingsAction,
} from "./features/appInteractionModel.js";
import {
  isNavigablePreviewEntry,
  resolvePreviewNavigationState,
} from "./features/preview/previewTypes.js";
import {
  KEYBOARD_ACTIONS,
  getKeyboardAction,
  isLayerTarget,
} from "./lib/keyboardModel.js";
import {
  getNextThemeMode,
  getThemeModeLabel,
  readThemePreference,
  saveThemePreference,
  subscribeThemePreference,
} from "./lib/themePreference.js";
import {
  ArrowClockwise,
  ArrowCounterClockwise,
  ArrowLeft,
  CaretRight,
  CheckCircle,
  Clock,
  ClockCounterClockwise,
  Desktop,
  DotsThree,
  FolderOpen,
  FolderSimple,
  GearSix,
  Info,
  Minus,
  Moon,
  Plus,
  Square,
  Star,
  Sun,
  UploadSimple,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import { getNavigationLabel } from "./features/library/LibraryPanelParts.jsx";

const INITIAL_FILES = [
  {
    id: "research-plan",
    path: "C:\\资料\\研究计划.md",
    name: "研究计划.md",
    type: "Markdown",
    kind: "markdown",
    status: "已登记",
    modified: "2026-08-28 10:24",
    modifiedAt: 1787883840,
    addedAt: 1787883840,
    lastOpenedAt: 1787883900000,
    size: 2048,
    favorite: true,
    tags: ["研究"],
    groupId: null,
  },
  {
    id: "interview-notes",
    path: "C:\\资料\\访谈记录.docx",
    name: "访谈记录.docx",
    type: "Word 文档",
    kind: "docx",
    status: "已登记",
    modified: "2026-08-28 09:41",
    modifiedAt: 1787881260,
    addedAt: 1787881260,
    lastOpenedAt: 1787883960000,
    size: 8192,
    favorite: false,
    tags: ["访谈"],
    groupId: null,
  },
  {
    id: "data-summary",
    path: "C:\\资料\\数据汇总.xlsx",
    name: "数据汇总.xlsx",
    type: "Excel 工作簿",
    kind: "xlsx",
    status: "已登记",
    modified: "2026-08-28 09:15",
    modifiedAt: 1787879700,
    addedAt: 1787879700,
    size: 16384,
    favorite: true,
    tags: ["数据"],
    groupId: null,
  },
  {
    id: "old-project",
    path: "C:\\资料\\旧项目资料（备份）",
    name: "旧项目资料（备份）",
    type: "文件夹",
    kind: "folder",
    status: "路径失效",
    modified: "2026-08-27 16:32",
    modifiedAt: 1787819520,
    addedAt: 1787819520,
    size: 0,
    favorite: false,
    tags: [],
    groupId: null,
    invalid: true,
  },
];

const NAV_ITEMS = [
  { key: "library", label: "资料库", icon: FolderSimple },
  { key: "recent", label: "最近添加", icon: Clock },
  { key: "recent-opened", label: "最近打开", icon: ClockCounterClockwise },
  { key: "favorites", label: "收藏", icon: Star },
  { key: "invalid", label: "失效路径", icon: WarningCircle },
];

const IS_TAURI_RUNTIME = isTauri();

function resolveToastTone(message) {
  const text = String(message ?? "");
  if (/失败|无法|错误|无效|损坏|不可用|拦截|冲突|超时|不能/.test(text)) return "error";
  if (/失效|跳过|部分|未能|取消|演示|限制|请先|请在|没有找到|异常/.test(text)) return "warning";
  if (/正在|请稍候|重试/.test(text)) return "info";
  return "success";
}

function ToastIcon({ tone }) {
  if (tone === "error" || tone === "warning") return <WarningCircle size={18} weight="fill" aria-hidden="true" />;
  if (tone === "info") return <Info size={18} weight="fill" aria-hidden="true" />;
  return <CheckCircle size={18} weight="fill" aria-hidden="true" />;
}

function ThemeModeIcon({ mode }) {
  if (mode === "light") return <Sun size={18} weight="regular" aria-hidden="true" />;
  if (mode === "dark") return <Moon size={18} weight="regular" aria-hidden="true" />;
  return <Desktop size={18} weight="regular" aria-hidden="true" />;
}

function App() {
  const [toast, setToast] = useState(null);
  const [themeMode, setThemeMode] = useState(() => readThemePreference());
  const [sort, setSort] = useState({ key: "addedAt", direction: "desc" });
  const [pageSize, setPageSize] = useState(DEFAULT_SETTINGS.pageSize);
  const [selectedIds, setSelectedIds] = useState([]);
  const [filters, setFilters] = useState({ type: "", tags: [], groupIds: [] });
  const [searchMode, setSearchMode] = useState(SEARCH_MODES.metadata);
  const [useRegex, setUseRegex] = useState(false);
  const [groupManagerOpen, setGroupManagerOpen] = useState(false);
  const [detailsEntryId, setDetailsEntryId] = useState("");
  const [tagFilterRequest, setTagFilterRequest] = useState(null);
  const [previewEntries, setPreviewEntries] = useState([]);
  const [previewRetryNonce, setPreviewRetryNonce] = useState(0);
  const appShellRef = useRef(null);
  const searchInputRef = useRef(null);
  const keyboardStateRef = useRef(null);
  const showToast = useCallback((message, options = {}) => {
    const text = String(message ?? "").trim();
    if (!text) {
      setToast(null);
      return;
    }
    setToast({
      id: Date.now() + Math.random(),
      message: text,
      tone: options?.tone || resolveToastTone(text),
      undoRevision: normalizeToastUndoRevision(options?.undoRevision),
    });
  }, []);
  const filesRef = useRef([]);
  const previewAnchorRef = useRef(null);
  const adjacentPreviewRef = useRef({ previous: null, next: null, inList: false });
  const tagFilterSequenceRef = useRef(0);
  const libraryContextKeyRef = useRef("");
  const clearBatchSelection = useCallback(() => setSelectedIds([]), []);
  const navigation = useLibraryNavigation({
    filesRef,
    initialSelectedId: IS_TAURI_RUNTIME ? "" : "research-plan",
    showToast,
    clearSelection: clearBatchSelection,
  });
  const focusRequestRef = useRef(null);
  const previewEntryIdRef = useRef(null);
  focusRequestRef.current = navigation.focusRequest;
  previewEntryIdRef.current = navigation.previewEntryId;
  const operations = useOperationController({ isTauriRuntime: IS_TAURI_RUNTIME, showToast });
  const contentIndex = useContentIndexController({
    isTauriRuntime: IS_TAURI_RUNTIME,
    searchMode,
    searchQuery: navigation.searchQuery,
    useRegex,
    showToast,
    operationReporter: operations,
  });
  const handleLibraryContextChange = useCallback((nextContextKey) => {
    const previousContextKey = libraryContextKeyRef.current;
    libraryContextKeyRef.current = nextContextKey;
    setSelectedIds((current) => clearSelectionOnContextChange(previousContextKey, nextContextKey, current));
    if (previousContextKey && previousContextKey !== nextContextKey) {
      const focusRequest = focusRequestRef.current;
      const preservePreview = focusRequest?.preview === true
        && focusRequest.fileId === previewEntryIdRef.current;
      previewAnchorRef.current = null;
      adjacentPreviewRef.current = { previous: null, next: null, inList: false };
      setPreviewEntries([]);
      setPreviewRetryNonce(0);
      if (!preservePreview) navigation.setPreviewEntryId(null);
    }
  }, [navigation.setPreviewEntryId]);
  const handleVisibleEntriesChange = useCallback((entries) => {
    setPreviewEntries(entries);
  }, []);
  const handlePreviewClose = useCallback(() => {
    previewAnchorRef.current = null;
    adjacentPreviewRef.current = { previous: null, next: null, inList: false };
    setPreviewRetryNonce(0);
    navigation.setPreviewEntryId(null);
  }, [navigation.setPreviewEntryId]);
  const index = useIndexController({
    isTauriRuntime: IS_TAURI_RUNTIME,
    initialFiles: INITIAL_FILES,
    setSelectedId: navigation.setSelectedId,
    setPreviewEntryId: navigation.setPreviewEntryId,
    directoryView: navigation.directoryView,
    refreshDirectory: navigation.refreshDirectory,
    showToast,
    operationReporter: operations,
  });
  filesRef.current = index.files;
  const handleApplyDefaultSort = useCallback((nextSort) => {
    setSort((current) => current.key === nextSort.key && current.direction === nextSort.direction ? current : nextSort);
  }, []);
  const handleApplyDefaultPageSize = useCallback((nextPageSize) => {
    setPageSize((current) => current === nextPageSize ? current : nextPageSize);
  }, []);
  const settingsController = useSettingsController({
    isTauriRuntime: IS_TAURI_RUNTIME,
    showToast,
    onSortChange: handleApplyDefaultSort,
    onPageSizeChange: handleApplyDefaultPageSize,
  });
  const actions = useLibraryActions({
    isTauriRuntime: IS_TAURI_RUNTIME,
    navigationContext: JSON.stringify([navigation.activeNav, navigation.directoryView?.contextKey, navigation.selectedId, navigation.previewEntryId]),
    files: index.files,
    getLatestFiles: index.getLatestFiles,
    setFiles: index.setFiles,
    settings: settingsController.settings,
    setActiveNav: navigation.setActiveNav,
    setSelectedId: navigation.setSelectedId,
    directoryView: navigation.directoryView,
    setDirectoryView: navigation.setDirectoryView,
    setDirectoryError: navigation.setDirectoryError,
    previewEntryId: navigation.previewEntryId,
    setPreviewEntryId: navigation.setPreviewEntryId,
    focusEntry: navigation.focusEntry,
    resetToLibrary: navigation.resetToLibrary,
    openDirectory: navigation.openDirectory,
    invalidateDirectoryRequest: navigation.invalidateDirectoryRequest,
    applyIndexSnapshot: index.applyIndexSnapshot,
    reloadIndexPreservingState: index.reloadIndexPreservingState,
    setSelectedIds,
    setIndexing: index.setIndexing,
    showToast,
    operationReporter: operations,
  });
  const {
    applySettings,
    handleSettingsSave,
    settings,
    settingsLoading,
    settingsOpen,
    settingsSaving,
    setSettingsOpen,
  } = settingsController;
  const handleSettingsChanged = useCallback((nextSettings, warning) => {
    if (!nextSettings) return;
    applySettings(nextSettings);
    if (warning) showToast(warning);
  }, [applySettings, showToast]);
  const handleOpenSettingsFromTray = useCallback(() => {
    const decision = resolveTrayOpenSettingsAction({
      settingsOpen,
      settingsLoading,
      hasBlockingModal: Boolean(actions.pendingAction || groupManagerOpen || index.resetConfirmationOpen),
      previewOpen: Boolean(navigation.previewEntryId),
      detailsOpen: Boolean(detailsEntryId),
    });
    if (decision.action === "noop") return;
    if (decision.action === "busy" || decision.action === "blocked") {
      showToast(decision.message);
      return;
    }
    if (decision.closePreview) handlePreviewClose();
    if (decision.closeDetails) setDetailsEntryId("");
    setSettingsOpen(true);
  }, [
    actions.pendingAction,
    detailsEntryId,
    groupManagerOpen,
    handlePreviewClose,
    index.resetConfirmationOpen,
    navigation.previewEntryId,
    setSettingsOpen,
    settingsLoading,
    settingsOpen,
    showToast,
  ]);
  const windowController = useWindowController({
    isTauriRuntime: IS_TAURI_RUNTIME,
    onIndexChanged: index.reloadIndexPreservingState,
    onOpenFloating: actions.openFromFloating,
    onOpenSettings: handleOpenSettingsFromTray,
    onSettingsChanged: handleSettingsChanged,
    showToast,
  });
  const { files, groups, indexReady, indexRecovery, indexing, latestRevision, refreshing, refreshError, diagnosticExporting, undoStatus } = index;
  const { activeNav, clearFocusRequest, directoryError, directoryLoading, directoryView, focusRequest, handleRowClick, handleRowKeyDown, openBreadcrumb, previewEntryId, retryDirectory, searchQuery, selectNav, selectedId, setSearchQuery } = navigation;
  const { addTag, batchBusy, busyFileId, canRetryOperation, choosePaths, closePendingAction, confirmBatchRemove, confirmDelete, confirmFolderImport, confirmGroup, confirmRemove, confirmRename, confirmTags, createGroup, deleteGroup, dragActive, fileInputRef, folderInputRef, groupBusy, groupDraft, handleBatchFavorite, handleBatchGroup, handleBatchTags, handleCancelBatch, handleCancelImport, handleCopy, handleCopyLocation, handleDragLeave, handleDragOver, handleDrop, handleFavorite, handleOpenDefault, handleReveal, handleRetryBatch, handleUndo, importCancelState, openRepositionPicker, pendingAction, recursiveImportProgress, removeTag, renameName, renameGroup, renameValidation, repositioningId, requestBatchRemove, requestDelete, requestEditTags, requestRemove, requestRename, requestSetGroup, retryBatch, retryOperation, setGroupDraft, setRenameName, setTagInput, tagDraft, tagInput } = actions;
  const { floatingWindowError, floatingWindowRetrying, handleWindowAction, retryFloatingBall } = windowController;

  useEffect(() => subscribeThemePreference(setThemeMode), []);

  const handleCycleTheme = useCallback(() => {
    setThemeMode((current) => {
      const next = getNextThemeMode(current);
      saveThemePreference(next);
      return next;
    });
  }, []);

  const handleSelectSidebarGroup = useCallback((groupId) => {
    const isLibraryRoot = activeNav === "library" && !directoryView;
    if (!isLibraryRoot) selectNav("library");
    setFilters((current) => ({
      ...current,
      groupIds: getNextSidebarGroupIds({
        activeNav,
        directoryView,
        currentGroupIds: current.groupIds,
        targetGroupId: groupId,
      }),
    }));
  }, [activeNav, directoryView, selectNav]);

  const handlePreviewNavigate = useCallback((nextEntry) => {
    if (!isNavigablePreviewEntry(nextEntry)) return;
    const { previous, next } = adjacentPreviewRef.current;
    if (nextEntry.id !== previous?.id && nextEntry.id !== next?.id) return;
    navigation.setSelectedId(nextEntry.id);
    setPreviewRetryNonce(0);
    navigation.setPreviewEntryId(nextEntry.id);
  }, [navigation.setPreviewEntryId, navigation.setSelectedId]);
  const handlePreviewRetry = useCallback(() => {
    setPreviewRetryNonce((current) => current + 1);
    showToast("正在重试预览");
  }, [showToast]);
  const handlePreviewReveal = useCallback((entry, currentDirectoryView) => handleReveal(entry, currentDirectoryView), [handleReveal]);
  const handlePreviewCopyLocation = useCallback((entry, currentDirectoryView) => handleCopyLocation(entry, currentDirectoryView), [handleCopyLocation]);

  const handleOpenDetails = useCallback((file) => {
    if (!isMainIndexEntry(file)) return;
    navigation.setSelectedId(file.id);
    setDetailsEntryId(file.id);
  }, [navigation.setSelectedId]);
  const handleTagFilter = useCallback((tag) => {
    const normalized = String(tag ?? "").trim();
    if (!normalized) return;
    tagFilterSequenceRef.current += 1;
    setTagFilterRequest({ tag: normalized, sequence: tagFilterSequenceRef.current });
    setDetailsEntryId("");
  }, []);
  const handleOpenEditTags = useCallback((file) => {
    setDetailsEntryId("");
    requestEditTags(file);
  }, [requestEditTags]);
  const handleOpenSetGroup = useCallback((file) => {
    setDetailsEntryId("");
    requestSetGroup(file);
  }, [requestSetGroup]);
  const handleDetailsPreview = useCallback((file) => {
    if (!file?.id || file.invalid || file.kind === "folder") return;
    setDetailsEntryId("");
    navigation.setSelectedId(file.id);
    navigation.setPreviewEntryId(file.id);
  }, [navigation.setPreviewEntryId, navigation.setSelectedId]);
  const detailsEntry = detailsEntryId ? files.find((file) => file.id === detailsEntryId) : null;
  const previewSourceEntries = directoryView?.entries || files;
  const previewEntry = previewEntryId
    ? previewSourceEntries.find((file) => file.id === previewEntryId) || null
    : null;
  const previewNavigation = resolvePreviewNavigationState(
    previewEntries,
    previewEntry ? previewEntryId : null,
    previewAnchorRef.current,
  );
  previewAnchorRef.current = previewNavigation.anchor;
  adjacentPreviewRef.current = previewNavigation.adjacent;
  const adjacentPreview = previewNavigation.adjacent;

  useEffect(() => {
    setSelectedIds((current) => retainExistingSelection(current, files));
  }, [files]);

  const toggleSelection = useCallback((fileId) => {
    setSelectedIds((current) => current.includes(fileId) ? current.filter((id) => id !== fileId) : [...current, fileId]);
  }, []);

  const selectRange = useCallback((rangeIds) => {
    setSelectedIds((current) => [...new Set([...current, ...rangeIds])]);
  }, []);

  const selectPage = useCallback((pageIds, selected) => {
    setSelectedIds((current) => {
      const next = new Set(current);
      pageIds.forEach((id) => selected ? next.add(id) : next.delete(id));
      return [...next];
    });
  }, []);

  keyboardStateRef.current = {
    pendingAction,
    closePendingAction,
    resetConfirmationOpen: index.resetConfirmationOpen,
    resetConfirmationBusy: refreshing,
    closeResetConfirmation: () => index.setResetConfirmationOpen(false),
    detailsEntryId,
    groupManagerOpen,
    groupManagerBusy: groupBusy,
    previewEntryId,
    handlePreviewClose,
    settingsOpen,
    settingsSaving,
    setSettingsOpen,
    modalOpen: Boolean(
      settingsOpen
      || detailsEntryId
      || previewEntryId
      || pendingAction
      || groupManagerOpen
      || index.resetConfirmationOpen
    ),
    refreshIndex: index.handleRefreshIndex,
    undoStatus,
    choosePaths,
    handleUndo,
  };

  useEffect(() => {
    function isInsideApp(target, shell) {
      return target === document.body
        || target === document.documentElement
        || Boolean(shell?.contains(target));
    }

    function closeTopLayer(state) {
      const top = resolveTopClosableLayer(state);
      if (!top) return false;
      if (!top.close) return true;
      if (top.layer === "group-manager") setGroupManagerOpen(false);
      else if (top.layer === "pending-action") state.closePendingAction();
      else if (top.layer === "reset-confirmation") state.closeResetConfirmation();
      else if (top.layer === "settings") state.setSettingsOpen(false);
      else if (top.layer === "details") setDetailsEntryId("");
      else if (top.layer === "preview") state.handlePreviewClose();
      return true;
    }

    function handleKeyDown(event) {
      const shell = appShellRef.current;
      if (!isInsideApp(event.target, shell)) return;
      if (event.key === "Escape") {
        if (event.defaultPrevented || isLayerTarget(event.target)) return;
        const state = keyboardStateRef.current;
        if (state && closeTopLayer(state)) event.preventDefault();
        return;
      }
      const action = getKeyboardAction(event);
      if (!action || isLayerTarget(event.target)) return;
      const state = keyboardStateRef.current;
      if (!state || state.modalOpen) return;
      event.preventDefault();
      if (action === KEYBOARD_ACTIONS.FOCUS_SEARCH) searchInputRef.current?.focus();
      if (action === KEYBOARD_ACTIONS.REFRESH_INDEX) void state.refreshIndex?.();
      if (action === KEYBOARD_ACTIONS.CHOOSE_FILE) void state.choosePaths?.("file");
      if (action === KEYBOARD_ACTIONS.CHOOSE_FOLDER) void state.choosePaths?.("folder");
      if (action === KEYBOARD_ACTIONS.UNDO && state.undoStatus) void state.handleUndo?.();
    }

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, []);

  const showUndoInToast = canUndoToast({
    toast,
    undoStatus,
    currentRevision: latestRevision,
  });
  useEffect(() => {
    if (!toast) return undefined;
    const duration = showUndoInToast ? 5600 : 3600;
    const timeoutId = window.setTimeout(() => setToast(null), duration);
    return () => window.clearTimeout(timeoutId);
  }, [showUndoInToast, toast]);

  const hasLibraryFiles = files.length > 0;
  const importProgressView = getImportProgressView({
    recursiveImportProgress,
    indexing,
    cancelState: importCancelState,
  });
  const activeSidebarGroupId = activeNav === "library" && !directoryView && filters.groupIds.length === 1
    ? filters.groupIds[0]
    : "";
  const activeSidebarGroup = activeSidebarGroupId
    ? groups.find((group) => group.id === activeSidebarGroupId)
    : null;

  const topbarHeading = directoryView ? (
    <nav id="recent-title" className="folder-breadcrumbs" aria-label="文件夹路径" data-tauri-drag-region="false">
      <button type="button" className="breadcrumb-button" onClick={() => openBreadcrumb(-1)}>
        <ArrowLeft size={16} weight="bold" aria-hidden="true" />
        <span>资料库</span>
      </button>
      {directoryView.trail.map((folder, itemIndex) => (
        <span className="breadcrumb-segment" key={folder.id}>
          <CaretRight size={13} weight="bold" aria-hidden="true" />
          <button type="button" className="breadcrumb-button" onClick={() => openBreadcrumb(itemIndex)}>{folder.name}</button>
        </span>
      ))}
    </nav>
  ) : (
    <div className="topbar-title-group">
      <h1 id="recent-title">{activeSidebarGroup ? activeSidebarGroup.name : getNavigationLabel(activeNav)}</h1>
      {activeSidebarGroup && <span className="topbar-subtitle">分组视图</span>}
    </div>
  );

  return (
    <div ref={appShellRef} className="app-shell">
      <div className="window-drag-strip" aria-hidden="true" data-tauri-drag-region="deep" />
      <div className="window-controls" aria-label="窗口控制" data-tauri-drag-region="false">
        <button type="button" data-tauri-drag-region="false" aria-label="最小化" title="最小化" onClick={() => void handleWindowAction("minimize")}>
          <Minus size={14} weight="regular" />
        </button>
        <button type="button" data-tauri-drag-region="false" aria-label="最大化" title="最大化" onClick={() => void handleWindowAction("maximize")}>
          <Square size={12} weight="regular" />
        </button>
        <button type="button" data-tauri-drag-region="false" aria-label="关闭" title="关闭" className="window-close" onClick={() => void handleWindowAction("close")}>
          <X size={15} weight="regular" />
        </button>
      </div>

      <aside className="sidebar" aria-label="主导航">
        <div className="sidebar-scroll">
          <div className="brand" data-tauri-drag-region="deep">
            <span className="brand-mark" aria-hidden="true"><FolderOpen size={19} weight="duotone" /></span>
            <span>本地资料工作台</span>
          </div>
          <nav className="primary-nav" aria-label="资料视图">
            {NAV_ITEMS.map(({ key, label, icon: Icon }) => {
              const count = getNavigationCount(files, key);
              const isActive = activeNav === key && !activeSidebarGroupId;
              return (
                <button
                  type="button"
                  key={key}
                  className={`nav-item ${isActive ? "is-active" : ""}`}
                  aria-current={isActive ? "page" : undefined}
                  onClick={() => {
                    if (activeSidebarGroupId) setFilters((current) => ({ ...current, groupIds: [] }));
                    selectNav(key);
                  }}
                >
                  <Icon size={18} weight={isActive ? "fill" : "regular"} aria-hidden="true" />
                  <span>{label}</span>
                  <span className={`nav-count ${key === "invalid" && count > 0 ? "is-warning" : ""}`} aria-label={`${count} 项`}>{count}</span>
                </button>
              );
            })}
            <button type="button" className="nav-item settings-nav-item" aria-busy={settingsLoading} onClick={() => settingsLoading ? showToast("正在读取设置，请稍候") : setSettingsOpen(true)}>
              <GearSix size={18} weight="regular" aria-hidden="true" />
              <span>设置</span>
            </button>
          </nav>

          <section className="sidebar-groups" aria-label="资料分组">
            <div className="sidebar-section-header">
              <span>分组</span>
              <button type="button" className="sidebar-section-action" aria-label="管理或新建分组" title="管理分组" onClick={() => setGroupManagerOpen(true)}>
                <Plus size={14} weight="bold" aria-hidden="true" />
              </button>
            </div>
            {groups.length ? (
              <div className="sidebar-group-list">
                {groups.map((group) => {
                  const groupCount = countEntriesInGroup(files, group.id);
                  const isGroupActive = activeSidebarGroupId === group.id;
                  return (
                    <button
                      type="button"
                      key={group.id}
                      className={`nav-item nav-group-item ${isGroupActive ? "is-active" : ""}`}
                      aria-pressed={isGroupActive}
                      onClick={() => handleSelectSidebarGroup(group.id)}
                    >
                      <FolderSimple size={16} weight={isGroupActive ? "fill" : "regular"} aria-hidden="true" />
                      <span className="nav-group-name">{group.name}</span>
                      <span className="nav-count">{groupCount}</span>
                    </button>
                  );
                })}
              </div>
            ) : (
              <button type="button" className="sidebar-group-empty" onClick={() => setGroupManagerOpen(true)}>
                <Plus size={13} weight="bold" aria-hidden="true" />
                <span>创建第一个分组</span>
              </button>
            )}
          </section>

          <button type="button" className="nav-item mobile-more-nav" aria-busy={settingsLoading} onClick={() => settingsLoading ? showToast("正在读取设置，请稍候") : setSettingsOpen(true)}>
            <DotsThree size={20} weight="bold" aria-hidden="true" />
            <span>更多</span>
          </button>
        </div>

        <div className="sidebar-bottom">
          <button
            type="button"
            className="nav-item sidebar-utility-item"
            title={`外观主题：${getThemeModeLabel(themeMode)}（点击切换）`}
            onClick={handleCycleTheme}
          >
            <ThemeModeIcon mode={themeMode} />
            <span>{getThemeModeLabel(themeMode)}</span>
          </button>
          <button
            type="button"
            className="nav-item sidebar-utility-item"
            aria-busy={settingsLoading}
            onClick={() => settingsLoading ? showToast("正在读取设置，请稍候") : setSettingsOpen(true)}
          >
            <GearSix size={18} weight="regular" aria-hidden="true" />
            <span>应用设置</span>
          </button>
        </div>
      </aside>

      <main
        className={`main-content ${dragActive ? "is-drag-active" : ""}`}
        onDrop={handleDrop}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
      >
        <header className="app-topbar" data-tauri-drag-region="deep">
          <div className="app-topbar-left" data-tauri-drag-region="deep">
            {topbarHeading}
          </div>
          <div className="app-topbar-actions" data-tauri-drag-region="false">
            {hasLibraryFiles && (
              <>
                <button
                  type="button"
                  className="topbar-button topbar-button-secondary"
                  data-testid="choose-file"
                  aria-keyshortcuts="Control+O"
                  title="选择文件导入 (Ctrl+O)"
                  onClick={() => void choosePaths("file")}
                  disabled={indexing}
                >
                  <UploadSimple size={15} weight="bold" aria-hidden="true" />
                  <span>选择文件</span>
                </button>
                <button
                  type="button"
                  className="topbar-button topbar-button-primary"
                  data-testid="import-folder"
                  aria-keyshortcuts="Control+Shift+O"
                  title="导入本地文件夹 (Ctrl+Shift+O)"
                  onClick={() => void choosePaths("folder")}
                  disabled={indexing}
                >
                  <FolderOpen size={15} weight="bold" aria-hidden="true" />
                  <span>导入文件夹</span>
                </button>
              </>
            )}
            <OperationCenter
              records={operations.records}
              files={files}
              loading={operations.historyLoading}
              warning={operations.historyWarning}
              onClear={operations.clearHistory}
              onRetry={retryOperation}
              canRetry={canRetryOperation}
            />
          </div>
        </header>

        {floatingWindowError && (
          <div className="floating-window-alert" role="alert" data-tauri-drag-region="false">
            <WarningCircle size={18} weight="fill" aria-hidden="true" />
            <span>{floatingWindowError}</span>
            <button type="button" onClick={() => void retryFloatingBall()} disabled={floatingWindowRetrying}>
              <ArrowClockwise size={15} weight="bold" aria-hidden="true" />
              <span>{floatingWindowRetrying ? "重试中..." : "重试"}</span>
            </button>
          </div>
        )}

        {indexRecovery?.required && (
          <div className="index-recovery-alert" role="alert" data-tauri-drag-region="false">
            <WarningCircle size={18} weight="fill" aria-hidden="true" />
            <div>
              <strong>{indexRecovery.indexBlocked ? "本地索引需要恢复" : "文件操作需要核对"}</strong>
              <span>{indexRecovery.issue}{indexRecovery.indexBlocked && (indexRecovery.backupCreated ? "。索引已保留备份。" : "。索引备份未能创建。")}</span>
            </div>
            <div className="index-recovery-actions">
              <button type="button" onClick={index.handleRefreshIndex} disabled={refreshing}>
                <ArrowClockwise size={15} aria-hidden="true" />刷新核对
              </button>
              {indexRecovery.pendingFileIds?.length > 0 && (
                <select
                  aria-label="选择待核对资料"
                  value=""
                  onChange={(event) => {
                    const id = event.target.value;
                    navigation.focusEntry(id);
                    setDetailsEntryId(id);
                  }}
                >
                  <option value="" disabled>核对资料 ({indexRecovery.pendingOperations})</option>
                  {indexRecovery.pendingFileIds.map((id) => {
                    const file = files.find((entry) => entry.id === id);
                    return file && <option key={id} value={id}>{file.name}</option>;
                  })}
                </select>
              )}
              <button type="button" onClick={index.exportIndexDiagnostic} disabled={diagnosticExporting}>
                {diagnosticExporting ? "导出中..." : "导出诊断"}
              </button>
              <button type="button" onClick={() => index.setResetConfirmationOpen(true)} disabled={refreshing}>
                {refreshing ? "处理中..." : "重建空索引"}
              </button>
            </div>
          </div>
        )}

        {hasLibraryFiles && importProgressView && (
          <ImportProgressBanner view={importProgressView} onCancel={handleCancelImport} />
        )}

        {!hasLibraryFiles && (
          <section className={`drop-zone ${dragActive ? "is-dragging" : ""}`} data-tauri-drag-region="false" data-testid="drop-zone">
            <div className="drop-zone-icon" aria-hidden="true"><FolderOpen size={36} weight="duotone" /></div>
            <h2>{importProgressView ? importProgressView.title : dragActive ? "松开鼠标即可登记资料" : "把资料放进一个可检索的本地库"}</h2>
            <p className="drop-zone-subtitle">将文件或文件夹拖放到此处，仅登记路径与元数据，不复制或修改原文件</p>
            <EmptyImportProgress view={importProgressView} onCancel={handleCancelImport} />
            <div className="drop-actions">
              <button type="button" className="button button-primary" data-testid="import-folder" aria-keyshortcuts="Control+Shift+O" onClick={() => void choosePaths("folder")} disabled={indexing}>
                <FolderOpen size={18} weight="bold" aria-hidden="true" /><span>导入文件夹</span>
              </button>
              <button type="button" className="button button-secondary" data-testid="choose-file" aria-keyshortcuts="Control+O" onClick={() => void choosePaths("file")} disabled={indexing}>
                <UploadSimple size={18} weight="bold" aria-hidden="true" /><span>选择文件</span>
              </button>
            </div>
          </section>
        )}

        {hasLibraryFiles && dragActive && (
          <div className="drop-overlay" data-testid="drop-zone" role="status" aria-live="polite">
            <div className="drop-overlay-card">
              <FolderOpen size={40} weight="duotone" aria-hidden="true" />
              <strong>松开鼠标即可登记资料</strong>
              <span>支持文件与文件夹，仅保存本地路径索引</span>
            </div>
          </div>
        )}

        <LibraryPanel
          files={files}
          isTauriRuntime={IS_TAURI_RUNTIME}
          indexRevision={latestRevision}
          groups={groups}
          filters={filters}
          onFiltersChange={setFilters}
          activeNav={activeNav}
          searchQuery={searchQuery}
          onSearchQueryChange={setSearchQuery}
          searchMode={searchMode}
          onSearchModeChange={setSearchMode}
          useRegex={useRegex}
          onUseRegexChange={setUseRegex}
          contentSearchResults={contentIndex.searchResults}
          contentSearchLoading={contentIndex.searchLoading}
          contentSearchError={contentIndex.searchError}
          contentIndexStatus={contentIndex.status}
          sort={sort}
          onSortChange={setSort}
          pageSize={pageSize}
          selectedId={selectedId}
          selectedIds={selectedIds}
          searchInputRef={searchInputRef}
          onContextChange={handleLibraryContextChange}
          onVisibleEntriesChange={handleVisibleEntriesChange}
          onSelectionChange={navigation.setSelectedId}
          onToggleSelection={toggleSelection}
          onSelectRange={selectRange}
          onSelectPage={selectPage}
          directoryView={directoryView}
          directoryError={directoryError}
          focusRequest={focusRequest}
          onFocusRequestHandled={clearFocusRequest}
          directoryLoading={directoryLoading}
          indexReady={indexReady}
          refreshing={refreshing}
          refreshError={refreshError}
          onRefresh={index.handleRefreshIndex}
          busyFileId={busyFileId}
          batchBusy={batchBusy}
          retryBatch={retryBatch}
          undoStatus={undoStatus}
          onBatchFavorite={handleBatchFavorite}
          onBatchGroup={handleBatchGroup}
          onBatchTags={handleBatchTags}
          onBatchRemove={requestBatchRemove}
          onUndo={handleUndo}
          onRetryBatch={handleRetryBatch}
          onCancelBatch={handleCancelBatch}
          onClearSelection={clearBatchSelection}
          onManageGroups={() => setGroupManagerOpen(true)}
          onCopyLocation={handleCopyLocation}
          onImport={() => void choosePaths("file")}
          onClearSearch={() => navigation.setSearchQuery("")}
          onRowClick={handleRowClick}
          onRowKeyDown={handleRowKeyDown}
          onOpenBreadcrumb={openBreadcrumb}
          onRetryDirectory={retryDirectory}
          onReposition={openRepositionPicker}
          repositioningId={repositioningId}
          onFavorite={handleFavorite}
          onRemove={requestRemove}
          onCopy={handleCopy}
          onRename={requestRename}
          onDelete={requestDelete}
          onOpenDefault={handleOpenDefault}
          onReveal={handleReveal}
          onDetails={handleOpenDetails}
          onEditTags={handleOpenEditTags}
          onSetGroup={handleOpenSetGroup}
          tagFilterRequest={tagFilterRequest}
          onTagFilter={handleTagFilter}
        />
      </main>

      {previewEntry && (
        <PreviewPane
          entry={previewEntry}
          onOutcomeError={showToast}
          navigationEntries={previewEntries}
          adjacentEntries={adjacentPreview}
          directoryView={directoryView}
          onClose={handlePreviewClose}
          onRetry={handlePreviewRetry}
          onReposition={openRepositionPicker}
          onOpenDefault={handleOpenDefault}
          onReveal={handlePreviewReveal}
          onCopyLocation={handlePreviewCopyLocation}
          onFavorite={handleFavorite}
          onNavigate={handlePreviewNavigate}
          retryNonce={previewRetryNonce}
        />
      )}

      {detailsEntry && <EntryDetailsDialog file={detailsEntry} groups={groups} busy={busyFileId === detailsEntry.id} onClose={() => setDetailsEntryId("")} onFavorite={handleFavorite} onPreview={handleDetailsPreview} onCopyLocation={handleCopyLocation} onReveal={handleReveal} onOpenDefault={handleOpenDefault} onEditTags={handleOpenEditTags} onSetGroup={handleOpenSetGroup} onTagClick={handleTagFilter} />}

      {settingsOpen && <SettingsPanel settings={settings} saving={settingsSaving} onCancel={() => setSettingsOpen(false)} onSave={handleSettingsSave} contentIndexStatus={contentIndex.status} contentIndexRebuilding={contentIndex.rebuilding} contentIndexClearing={contentIndex.clearing} onRebuildContentIndex={contentIndex.rebuild} onClearContentIndex={contentIndex.clear} onCancelContentIndex={contentIndex.cancelRebuild} />}
      {index.resetConfirmationOpen && <LibraryActionDialog title="重建空索引" description={`将清空 ${files.length} 条资料记录、${groups.length} 个分组、收藏、标签、历史字段、撤销记录及 ${indexRecovery?.pendingOperations || 0} 条待核对操作。原文件不会删除，之后需要重新导入资料。`} confirmLabel="确认重建空索引" danger busy={refreshing} onCancel={() => index.setResetConfirmationOpen(false)} onConfirm={() => void index.resetIndexRecovery()} />}
      {pendingAction?.type === "remove" && <RemoveIndexDialog file={pendingAction.file} busy={busyFileId === pendingAction.file.id} onCancel={closePendingAction} onConfirm={() => void confirmRemove()} />}
      {pendingAction?.type === "batch-remove" && <BatchRemoveDialog files={pendingAction.files} busy={batchBusy} onCancel={closePendingAction} onConfirm={() => void confirmBatchRemove()} />}
      {pendingAction?.type === "folder-import" && <ImportFolderDialog folderName={pendingAction.folderName} onCancel={closePendingAction} onConfirm={(mode, policy) => void confirmFolderImport(mode, policy)} />}
      {pendingAction?.type === "rename" && <RenameDialog file={pendingAction.file} value={renameName} validation={renameValidation} busy={busyFileId === pendingAction.file.id} onChange={setRenameName} onCancel={closePendingAction} onConfirm={() => void confirmRename()} />}
      {pendingAction?.type === "edit-tags" && <EditTagsDialog file={pendingAction.file} tags={tagDraft} tagInput={tagInput} busy={busyFileId === pendingAction.file.id} onInputChange={setTagInput} onAdd={addTag} onRemove={removeTag} onCancel={closePendingAction} onConfirm={() => void confirmTags()} />}
      {pendingAction?.type === "set-group" && <EditGroupDialog file={pendingAction.file} groups={groups} value={groupDraft} busy={busyFileId === pendingAction.file.id} onChange={setGroupDraft} onCancel={closePendingAction} onConfirm={() => void confirmGroup()} />}
      {pendingAction?.type === "delete" && <DeleteOriginalDialog file={pendingAction.file} busy={busyFileId === pendingAction.file.id} onCancel={closePendingAction} onConfirm={() => void confirmDelete()} />}
      {groupManagerOpen && <GroupManagerDialog groups={groups} files={files} busy={groupBusy} onClose={() => setGroupManagerOpen(false)} onCreate={createGroup} onRename={renameGroup} onDelete={deleteGroup} />}

      <input ref={folderInputRef} className="hidden-input" type="file" multiple webkitdirectory="true" directory="true" onChange={(event) => { actions.addBrowserFiles(event.target.files); event.target.value = ""; }} aria-hidden="true" tabIndex={-1} />
      <input ref={fileInputRef} className="hidden-input" type="file" multiple onChange={(event) => { actions.addBrowserFiles(event.target.files); event.target.value = ""; }} aria-hidden="true" tabIndex={-1} />

      {toast && (
        <div className={`toast toast-${toast.tone}`} role={toast.tone === "error" ? "alert" : "status"}>
          <ToastIcon tone={toast.tone} />
          <span>{toast.message}</span>
          {showUndoInToast && (
            <button
              type="button"
              className="toast-action-button"
              disabled={batchBusy}
              onClick={() => {
                const targetRevision = toast.undoRevision;
                setToast(null);
                if (targetRevision != null) void handleUndo({ expectedRevision: targetRevision });
              }}
            >
              <ArrowCounterClockwise size={14} weight="bold" aria-hidden="true" />
              <span>撤销</span>
            </button>
          )}
          <button type="button" className="toast-close-button" aria-label="关闭通知" onClick={() => setToast(null)}>
            <X size={14} weight="bold" aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}

export { App };
