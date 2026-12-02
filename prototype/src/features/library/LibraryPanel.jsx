import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArrowClockwise,
  CaretDown,
  CaretLeft,
  CaretRight,
  CaretUp,
  Clock,
  MagnifyingGlass,
  WarningCircle,
  X,
} from "@phosphor-icons/react";
import { FileTypeIcon } from "../../components/FileTypeIcon.jsx";
import { BulkLibraryToolbar } from "./LibraryActions";
import { LibraryRowActions } from "./LibraryRowActionMenu.jsx";
import { useMetadataSearchController } from "./useMetadataSearchController.js";
import {
  EmptyState,
  EntryLocation,
  EntryMetadata,
  LibraryFilterMenu,
  SearchHitSummary,
  getActiveFilterChips,
  getEmptyActions,
  getEmptyDescription,
  getEmptyTitle,
  getGroupName,
  getModifiedLabel,
  getNavigationLabel,
} from "./LibraryPanelParts.jsx";
import {
  DEFAULT_SORT,
  DIRECTORY_SORT_OPTIONS,
  PAGE_SIZE,
  SORT_OPTIONS,
  filterEntries,
  formatFileSize,
  getDisplayType,
  getEffectiveLibraryFilters,
  getEffectiveLibrarySort,
  getEntryPage,
  getDuplicateNameIds,
  getParentSummary,
  getRecentEntries,
  getRecentOpenedEntries,
  getRefreshScrollRestoreAction,
  getLibraryContextKey,
  getSelectedIdsInEntries,
  getSelectionRangeIds,
  SEARCH_MODES,
  validateSearchQuery,
  paginateEntries,
  sortEntries,
} from "./libraryModel";

export function LibraryPanel({
  files,
  isTauriRuntime = false,
  indexRevision = 0,
  groups = [],
  filters: controlledFilters,
  onFiltersChange,
  activeNav,
  searchQuery,
  onSearchQueryChange,
  searchMode = SEARCH_MODES.metadata,
  onSearchModeChange,
  useRegex = false,
  onUseRegexChange,
  contentSearchResults = [],
  contentSearchLoading = false,
  contentSearchError = "",
  contentIndexStatus,
  sort = DEFAULT_SORT,
  onSortChange,
  pageSize = PAGE_SIZE,
  selectedId,
  selectedIds = [],
  focusRequest,
  onFocusRequestHandled,
  onContextChange,
  onVisibleEntriesChange,
  onSelectionChange,
  onToggleSelection,
  onSelectRange,
  onSelectPage,
  searchInputRef,
  directoryView,
  directoryError,
  directoryLoading,
  indexReady,
  refreshing,
  refreshError,
  onRefresh,
  busyFileId,
  batchBusy,
  retryBatch,
  undoStatus,
  onBatchFavorite,
  onBatchGroup,
  onBatchTags,
  onBatchRemove,
  onUndo,
  onRetryBatch,
  onCancelBatch,
  onClearSelection,
  onManageGroups,
  onCopyLocation,
  onImport,
  onClearSearch,
  onRowClick,
  onRowKeyDown,
  onOpenBreadcrumb,
  onRetryDirectory,
  onReposition,
  repositioningId = "",
  onFavorite,
  onRemove,
  onCopy,
  onRename,
  onDelete,
  onOpenDefault,
  onReveal,
  onDetails,
  onEditTags,
  onSetGroup,
  tagFilterRequest,
  onTagFilter,
}) {
  const [currentPage, setCurrentPage] = useState(1);
  const [uncontrolledFilters, setUncontrolledFilters] = useState({ type: "", tags: [], groupIds: [] });
  const [directoryTypeFilter, setDirectoryTypeFilter] = useState(null);
  const [contextMenuTarget, setContextMenuTarget] = useState(null);
  const filters = controlledFilters ?? uncontrolledFilters;
  const setFilters = onFiltersChange ?? setUncontrolledFilters;
  const isInDirectory = Boolean(directoryView);
  const isRecentOpenedView = !directoryView && activeNav === "recent-opened";
  const effectiveFilters = useMemo(
    () => getEffectiveLibraryFilters(filters, isInDirectory, directoryTypeFilter),
    [directoryTypeFilter, filters, isInDirectory],
  );
  const effectiveSort = useMemo(
    () => getEffectiveLibrarySort(sort, isInDirectory),
    [isInDirectory, sort],
  );
  const sortOptions = isInDirectory ? DIRECTORY_SORT_OPTIONS : SORT_OPTIONS;
  const headerCheckboxRef = useRef(null);
  const tableScrollRef = useRef(null);
  const lastScrollPositionRef = useRef(null);
  const selectionAnchorRef = useRef("");
  const handledSelectionKeyRef = useRef(new Set());
  const previousContextKeyRef = useRef("");
  const previousScrollContextKeyRef = useRef("");
  const previousRefreshingRef = useRef(false);
  const previousIndexReadyRef = useRef(indexReady);
  const previousIndexRevisionRef = useRef(indexRevision);
  const pendingRefreshScrollRef = useRef(null);
  const contextMenuNonceRef = useRef(0);
  const selectedRowRef = useRef(null);
  const handledFocusRequestRef = useRef(0);
  const metadataSearch = useMetadataSearchController({
    isTauriRuntime,
    indexRevision,
    activeNav,
    searchQuery,
    searchMode,
    useRegex,
    filters: effectiveFilters,
    directoryView,
  });
  const sourceEntries = directoryView?.entries || files;
  const contextKey = useMemo(
    () => getLibraryContextKey({ activeNav, searchQuery, searchMode, useRegex, filters: effectiveFilters, directoryView }),
    [activeNav, directoryView, effectiveFilters, searchMode, searchQuery, useRegex],
  );
  const scrollContextKey = useMemo(
    () => JSON.stringify([contextKey, effectiveSort.key, effectiveSort.direction, pageSize]),
    [contextKey, effectiveSort.direction, effectiveSort.key, pageSize],
  );
  const scrollContextKeyRef = useRef(scrollContextKey);
  scrollContextKeyRef.current = scrollContextKey;
  const contentMatchIds = useMemo(() => new Set(contentSearchResults.map((result) => result.fileId).filter(Boolean)), [contentSearchResults]);
  const contentResultById = useMemo(() => new Map(contentSearchResults.map((result) => [result.fileId, result])), [contentSearchResults]);
  const searchValidation = validateSearchQuery(searchQuery, useRegex, { validateRegex: !isTauriRuntime });
  const activeMetadataSearchResult = metadataSearch.result
    && metadataSearch.resultContextKey === contextKey
    && metadataSearch.result.revision === indexRevision
    ? metadataSearch.result
    : null;
  const metadataMatchIds = useMemo(() => {
    if (activeMetadataSearchResult) return new Set(activeMetadataSearchResult.matchedIds);
    if (isTauriRuntime && searchMode === SEARCH_MODES.metadata && searchValidation.query) return new Set();
    return null;
  }, [activeMetadataSearchResult, indexRevision, isTauriRuntime, searchMode, searchValidation.query]);
  const metadataSearchError = searchMode === SEARCH_MODES.metadata
    ? metadataSearch.error || (!searchValidation.valid ? searchValidation.message : "")
    : "";
  const isDesktopMetadataSearch = isTauriRuntime
    && searchMode === SEARCH_MODES.metadata
    && Boolean(searchValidation.query);
  const isContentSearchActive = searchMode === SEARCH_MODES.content && Boolean(searchQuery);
  const visibleFiles = useMemo(() => {
    const filtered = filterEntries(sourceEntries, {
      activeNav,
      query: searchQuery,
      directory: Boolean(directoryView),
      types: effectiveFilters.type ? [effectiveFilters.type] : [],
      tags: effectiveFilters.tags,
      groupIds: effectiveFilters.groupIds,
      groups,
      directoryView,
      searchMode,
      useRegex,
      contentMatchIds,
      metadataMatchIds,
    });
    if (!directoryView && activeNav === "recent-opened") return filtered;
    return sortEntries(filtered, effectiveSort);
  }, [activeNav, contentMatchIds, directoryView, effectiveFilters, effectiveSort, groups, metadataMatchIds, searchMode, searchQuery, sourceEntries, useRegex]);
  const page = useMemo(() => paginateEntries(visibleFiles, currentPage, pageSize), [currentPage, pageSize, visibleFiles]);
  const visiblePageIds = useMemo(() => new Set(page.entries.map((entry) => entry.id)), [page.entries]);
  const metadataResultById = useMemo(
    () => new Map((activeMetadataSearchResult?.hits || [])
      .filter((result) => visiblePageIds.has(result.fileId))
      .map((result) => [result.fileId, result])),
    [activeMetadataSearchResult, visiblePageIds],
  );
  const duplicateIds = useMemo(() => getDuplicateNameIds(sourceEntries), [sourceEntries]);
  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectablePageIds = directoryView ? [] : page.entries.map((file) => file.id);
  const allPageSelected = selectablePageIds.length > 0 && selectablePageIds.every((id) => selectedIdSet.has(id));
  const somePageSelected = selectablePageIds.some((id) => selectedIdSet.has(id));
  const visibleSelectedCount = getSelectedIdsInEntries(selectedIds, visibleFiles).length;
  const totalEntryCount = directoryView
    ? sourceEntries.length
    : activeNav === "recent"
      ? getRecentEntries(files).length
      : activeNav === "recent-opened"
        ? getRecentOpenedEntries(files).length
        : files.length;
  const activeFilterChips = getActiveFilterChips(effectiveFilters, groups);

  useEffect(() => {
    if (!isInDirectory) setDirectoryTypeFilter(null);
  }, [isInDirectory]);

  useEffect(() => {
    onContextChange?.(contextKey);
  }, [contextKey, onContextChange]);

  useEffect(() => {
    selectionAnchorRef.current = "";
    setContextMenuTarget(null);
  }, [contextKey]);

  useEffect(() => {
    if (selectionAnchorRef.current && !visibleFiles.some((file) => file.id === selectionAnchorRef.current)) {
      selectionAnchorRef.current = "";
    }
  }, [visibleFiles]);

  useEffect(() => {
    if (!selectedIds.length) selectionAnchorRef.current = "";
  }, [selectedIds.length]);

  useEffect(() => {
    onVisibleEntriesChange?.(visibleFiles, contextKey);
  }, [contextKey, onVisibleEntriesChange, visibleFiles]);

  useEffect(() => {
    const tag = tagFilterRequest?.tag;
    if (!tag) return;
    setFilters((current) => current.tags.includes(tag) ? current : { ...current, tags: [...current.tags, tag] });
  }, [setFilters, tagFilterRequest]);

  useEffect(() => {
    const groupIds = new Set(groups.map((group) => group.id));
    setFilters((current) => {
      const retained = current.groupIds.filter((groupId) => groupIds.has(groupId));
      return retained.length === current.groupIds.length ? current : { ...current, groupIds: retained };
    });
  }, [groups, setFilters]);

  useEffect(() => {
    if (!previousContextKeyRef.current) {
      previousContextKeyRef.current = contextKey;
      return;
    }
    if (previousContextKeyRef.current === contextKey) return;
    previousContextKeyRef.current = contextKey;
    restoreElementScrollTop(tableScrollRef.current, 0);
  }, [contextKey]);

  const setTableScrollRef = useCallback((node) => {
    if (!node && tableScrollRef.current) {
      const previousNode = tableScrollRef.current;
      if (previousNode.isConnected !== false) {
        lastScrollPositionRef.current = {
          scrollContextKey: previousScrollContextKeyRef.current || scrollContextKeyRef.current,
          scrollTop: previousNode.scrollTop || 0,
        };
      }
    }
    tableScrollRef.current = node;
  }, []);

  const handleTableScroll = useCallback((event) => {
    lastScrollPositionRef.current = {
      scrollContextKey: scrollContextKeyRef.current,
      scrollTop: event.currentTarget?.scrollTop || 0,
    };
  }, []);

  useLayoutEffect(() => {
    const contextChanged = Boolean(
      previousScrollContextKeyRef.current && previousScrollContextKeyRef.current !== scrollContextKey,
    );
    if (contextChanged) {
      pendingRefreshScrollRef.current = null;
      lastScrollPositionRef.current = null;
    } else if (
      previousIndexReadyRef.current
      && indexReady
      && previousIndexRevisionRef.current !== indexRevision
      && !pendingRefreshScrollRef.current
      && (isDesktopMetadataSearch || !tableScrollRef.current)
    ) {
      const currentScrollTop = tableScrollRef.current
        ? tableScrollRef.current.scrollTop || 0
        : lastScrollPositionRef.current?.scrollContextKey === scrollContextKey
          ? lastScrollPositionRef.current.scrollTop
          : 0;
      if (currentScrollTop > 0) {
        pendingRefreshScrollRef.current = {
          scrollContextKey,
          scrollTop: currentScrollTop,
        };
      }
    }
    previousScrollContextKeyRef.current = scrollContextKey;
    previousIndexReadyRef.current = indexReady;
    previousIndexRevisionRef.current = indexRevision;
  }, [indexReady, indexRevision, isDesktopMetadataSearch, scrollContextKey]);

  useLayoutEffect(() => {
    if (!previousRefreshingRef.current && refreshing) {
      const currentScrollTop = tableScrollRef.current
        ? tableScrollRef.current.scrollTop || 0
        : lastScrollPositionRef.current?.scrollContextKey === scrollContextKeyRef.current
          ? lastScrollPositionRef.current.scrollTop
          : 0;
      pendingRefreshScrollRef.current = {
        scrollContextKey: scrollContextKeyRef.current,
        scrollTop: currentScrollTop,
      };
    }
    previousRefreshingRef.current = refreshing;
  }, [refreshing]);

  useLayoutEffect(() => {
    const pending = pendingRefreshScrollRef.current;
    const action = getRefreshScrollRestoreAction({
      pending,
      scrollContextKey,
      refreshing,
      indexReady,
      directoryLoading,
      directoryError: Boolean(directoryError),
      isDesktopMetadataSearch,
      metadataSearchLoading: metadataSearch.loading,
      hasActiveMetadataSearchResult: Boolean(activeMetadataSearchResult),
      metadataSearchError,
      contentSearchLoading: isContentSearchActive && contentSearchLoading,
      contentSearchError: isContentSearchActive ? contentSearchError : "",
      visibleCount: visibleFiles.length,
      hasScrollContainer: Boolean(tableScrollRef.current),
    });
    if (action === "none" || action === "wait") return;
    pendingRefreshScrollRef.current = null;
    if (action === "restore" && tableScrollRef.current) {
      restoreElementScrollTop(tableScrollRef.current, pending.scrollTop);
      lastScrollPositionRef.current = {
        scrollContextKey,
        scrollTop: pending.scrollTop,
      };
    }
  }, [
    activeMetadataSearchResult,
    contentSearchError,
    contentSearchLoading,
    directoryError,
    directoryLoading,
    indexReady,
    isContentSearchActive,
    isDesktopMetadataSearch,
    metadataSearch.loading,
    metadataSearchError,
    refreshing,
    scrollContextKey,
    visibleFiles.length,
  ]);

  useEffect(() => {
    setCurrentPage(1);
  }, [contextKey, effectiveSort.direction, effectiveSort.key, pageSize]);

  useEffect(() => {
    const requestId = focusRequest?.requestId;
    if (!requestId || handledFocusRequestRef.current === requestId) return;
    const hasFilters = filters.type || filters.tags.length || filters.groupIds.length || directoryTypeFilter !== null;
    if (focusRequest.resetFilters && hasFilters) {
      setFilters({ type: "", tags: [], groupIds: [] });
      setDirectoryTypeFilter(null);
      return;
    }
    const targetPage = getEntryPage(visibleFiles, focusRequest.fileId, pageSize);
    if (!targetPage) {
      handledFocusRequestRef.current = requestId;
      onFocusRequestHandled?.(requestId);
      return;
    }
    if (currentPage !== targetPage) {
      setCurrentPage(targetPage);
      return;
    }
    handledFocusRequestRef.current = requestId;
    onFocusRequestHandled?.(requestId);
    if (focusRequest.scroll) {
      window.requestAnimationFrame?.(() => selectedRowRef.current?.scrollIntoView?.({ block: "nearest", behavior: "auto" }));
    }
  }, [currentPage, directoryTypeFilter, filters, focusRequest, onFocusRequestHandled, pageSize, setFilters, visibleFiles]);

  useEffect(() => {
    const focusTargetPending = focusRequest?.fileId === selectedId
      && handledFocusRequestRef.current !== focusRequest?.requestId
      && sourceEntries.some((file) => file.id === selectedId);
    const repositionTargetPending = Boolean(repositioningId)
      && repositioningId === selectedId
      && sourceEntries.some((file) => file.id === selectedId);
    if (focusTargetPending || repositionTargetPending) return;
    if (selectedId && visibleFiles.some((file) => file.id === selectedId)) return;
    onSelectionChange?.(visibleFiles[0]?.id || "");
  }, [focusRequest, onSelectionChange, repositioningId, selectedId, sourceEntries, visibleFiles]);

  useEffect(() => {
    if (headerCheckboxRef.current) headerCheckboxRef.current.indeterminate = !allPageSelected && somePageSelected;
  }, [allPageSelected, somePageSelected]);

  const handleContextMenuClosed = useCallback((fileId) => {
    setContextMenuTarget((current) => current?.fileId === fileId ? null : current);
  }, []);

  function handleFiltersChange(nextFilters) {
    if (directoryView) {
      setDirectoryTypeFilter(nextFilters?.type || "");
      return;
    }
    setFilters(nextFilters);
  }

  function clearAllFilters() {
    if (directoryView) {
      setDirectoryTypeFilter("");
      return;
    }
    setFilters({ type: "", tags: [], groupIds: [] });
  }

  function clearFilter(key, value) {
    if (directoryView) {
      if (key === "type") setDirectoryTypeFilter("");
      return;
    }
    setFilters((current) => {
      if (key === "type") return { ...current, type: "" };
      const filterKey = key.startsWith("tag:") ? "tags" : "groupIds";
      return { ...current, [filterKey]: current[filterKey].filter((item) => item !== value) };
    });
  }

  function handleHeaderSort(columnKey) {
    if (isRecentOpenedView || !onSortChange) return;
    if (effectiveSort.key === columnKey) {
      onSortChange({ key: columnKey, direction: effectiveSort.direction === "asc" ? "desc" : "asc" });
      return;
    }
    const defaultDirection = columnKey === "name" ? "asc" : "desc";
    onSortChange({ key: columnKey, direction: defaultDirection });
  }

  function handleToggleSelection(fileId, shiftKey) {
    const rangeIds = shiftKey
      ? getSelectionRangeIds(visibleFiles, selectionAnchorRef.current, fileId)
      : [];
    if (rangeIds.length && onSelectRange) onSelectRange(rangeIds);
    else onToggleSelection?.(fileId);
    selectionAnchorRef.current = fileId;
  }

  function handleSelectPage(pageIds, selected) {
    onSelectPage?.(pageIds, selected);
    selectionAnchorRef.current = selected ? pageIds.at(-1) || "" : "";
  }

  function handleSelectionKeyDown(fileId, event) {
    if (event.key !== " " && event.key !== "Spacebar") return;
    event.preventDefault();
    event.stopPropagation();
    handledSelectionKeyRef.current.add(fileId);
    window.setTimeout(() => handledSelectionKeyRef.current.delete(fileId), 0);
    handleToggleSelection(fileId, event.shiftKey);
  }

  function handleSelectionClick(fileId, event) {
    event.stopPropagation();
    if (handledSelectionKeyRef.current.has(fileId)) {
      handledSelectionKeyRef.current.delete(fileId);
      return;
    }
    handleToggleSelection(fileId, event.shiftKey);
  }

  function handleRowContextMenu(event, file) {
    if (directoryView || busyFileId === file.id) return;
    event.preventDefault();
    onSelectionChange?.(file.id);
    setContextMenuTarget({ fileId: file.id, x: event.clientX, y: event.clientY, nonce: ++contextMenuNonceRef.current });
  }

  const renderSortableHeader = (columnKey, label) => {
    if (isRecentOpenedView) {
      return <span className="table-header-static">{label}</span>;
    }
    const active = effectiveSort.key === columnKey;
    return (
      <button
        type="button"
        className={`table-sort-button ${active ? "is-active" : ""}`}
        aria-label={`按${label}${active ? (effectiveSort.direction === "asc" ? "降序" : "升序") : "排序"}`}
        onClick={() => handleHeaderSort(columnKey)}
      >
        <span>{label}</span>
        {active && (effectiveSort.direction === "asc" ? <CaretUp size={12} weight="bold" aria-hidden="true" /> : <CaretDown size={12} weight="bold" aria-hidden="true" />)}
      </button>
    );
  };

  return (
    <section className="recent-section" aria-labelledby="recent-title" data-tauri-drag-region="false">
      {refreshError && <div className="inline-error" role="alert">{refreshError}</div>}

      <div className="library-toolbar">
        <div className="search-controls">
          <label className="search-field">
            <MagnifyingGlass size={16} weight="regular" aria-hidden="true" />
            <span className="sr-only">搜索资料</span>
            <input
              ref={searchInputRef}
              maxLength={256}
              aria-label="搜索资料"
              aria-keyshortcuts="Control+F"
              value={searchQuery}
              placeholder={searchMode === SEARCH_MODES.content ? "搜索纯文本与 Markdown 正文..." : "搜索名称、类型、位置或标签..."}
              onChange={(event) => onSearchQueryChange(event.target.value)}
            />
            {!searchQuery && <kbd className="search-kbd-hint" aria-hidden="true">Ctrl+F</kbd>}
            {searchQuery && (
              <button type="button" className="search-clear-button" aria-label="清空搜索" title="清空搜索" onClick={() => onSearchQueryChange("")}>
                <X size={14} weight="bold" aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              className={`regex-inline-button ${useRegex ? "is-active" : ""}`}
              aria-label="使用正则表达式搜索"
              aria-pressed={useRegex}
              title={useRegex ? "已启用正则搜索（点击关闭）" : "启用正则表达式搜索"}
              onClick={(event) => {
                event.preventDefault();
                onUseRegexChange?.(!useRegex);
              }}
            >
              .*
            </button>
          </label>
          <div className="search-mode-toggle" role="group" aria-label="搜索范围">
            <button type="button" className={searchMode === SEARCH_MODES.metadata ? "is-active" : ""} aria-pressed={searchMode === SEARCH_MODES.metadata} onClick={() => onSearchModeChange?.(SEARCH_MODES.metadata)}>元数据</button>
            <button type="button" className={searchMode === SEARCH_MODES.content ? "is-active" : ""} aria-pressed={searchMode === SEARCH_MODES.content} onClick={() => onSearchModeChange?.(SEARCH_MODES.content)}>正文</button>
          </div>
        </div>

        <div className="library-toolbar-right">
          <LibraryFilterMenu
            files={sourceEntries}
            groups={groups}
            filters={effectiveFilters}
            directory={isInDirectory}
            onChange={handleFiltersChange}
            onManageGroups={onManageGroups}
          />
          <div className="sort-controls">
            <label className="sort-control">
              <span className="sr-only">排序字段</span>
              <select
                aria-label="排序字段"
                value={isRecentOpenedView ? "lastOpenedAt" : effectiveSort.key}
                disabled={isRecentOpenedView}
                title={isRecentOpenedView ? "最近打开固定按打开时间倒序排列" : undefined}
                onChange={(event) => {
                  if (isRecentOpenedView) return;
                  onSortChange?.({ ...effectiveSort, key: event.target.value });
                }}
              >
                {isRecentOpenedView ? (
                  <option value="lastOpenedAt">按打开时间倒序</option>
                ) : (
                  sortOptions.map((option) => <option value={option.key} key={option.key}>{option.label}</option>)
                )}
              </select>
            </label>
            <button
              type="button"
              className="sort-direction-button"
              disabled={isRecentOpenedView}
              aria-label={isRecentOpenedView ? "按打开时间倒序（固定）" : (effectiveSort.direction === "asc" ? "升序" : "降序")}
              title={isRecentOpenedView ? "最近打开固定按打开时间倒序排列" : (effectiveSort.direction === "asc" ? "当前升序，点击切为降序" : "当前降序，点击切为升序")}
              onClick={() => {
                if (isRecentOpenedView) return;
                onSortChange?.({
                  key: effectiveSort.key,
                  direction: effectiveSort.direction === "asc" ? "desc" : "asc",
                });
              }}
            >
              {isRecentOpenedView
                ? <CaretDown size={15} weight="bold" aria-hidden="true" />
                : effectiveSort.direction === "asc"
                  ? <CaretUp size={15} weight="bold" aria-hidden="true" />
                  : <CaretDown size={15} weight="bold" aria-hidden="true" />}
            </button>
          </div>
          <span className="result-count" aria-live="polite">{visibleFiles.length} / {totalEntryCount}</span>
          {onRefresh && (
            <button
              type="button"
              className="icon-button"
              aria-label="刷新索引"
              aria-keyshortcuts="F5"
              title="刷新索引 (F5)"
              aria-busy={refreshing}
              disabled={refreshing || !indexReady}
              onClick={onRefresh}
            >
              <ArrowClockwise size={16} weight="bold" className={refreshing ? "is-spinning" : ""} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {metadataSearchError && <div className="inline-error" role="alert">{metadataSearchError}</div>}
      {searchMode === SEARCH_MODES.content && searchQuery && contentSearchError && <div className="inline-error" role="alert">{contentSearchError}</div>}
      {searchMode === SEARCH_MODES.content && contentIndexStatus && (
        <div className={`content-search-status content-search-status-${contentIndexStatus.state}`} role="status" aria-live="polite">
          <span>{contentIndexStatus.state === "indexing" ? "正文索引更新中" : contentIndexStatus.state === "recovery" ? "正文索引需要重建" : contentIndexStatus.state === "unavailable" ? "正文索引暂不可用" : "正文索引已就绪"}</span>
          <span>{contentIndexStatus.indexedCount} 项 · {formatFileSize(contentIndexStatus.totalBytes)}</span>
          {contentIndexStatus.failedCount > 0 && <span>跳过 {contentIndexStatus.failedCount} 项</span>}
        </div>
      )}
      {activeFilterChips.length > 0 && (
        <div className="active-filter-summary" role="group" aria-label="当前筛选条件">
          <span className="active-filter-label">筛选</span>
          {activeFilterChips.map((chip) => (
            <button type="button" className="active-filter-chip" key={chip.key} onClick={() => clearFilter(chip.key, chip.value)}>
              <span>{chip.label}</span>
              <X size={12} weight="bold" aria-hidden="true" />
            </button>
          ))}
          <button type="button" className="text-button active-filter-clear" onClick={clearAllFilters}>清空</button>
        </div>
      )}

      {!indexReady ? (
        <EmptyState icon={<Clock size={28} weight="regular" />} title="正在读取本地索引" description="请稍候。" />
      ) : directoryLoading ? (
        <EmptyState icon={<Clock size={28} weight="regular" />} title="正在读取文件夹" description="请稍候。" />
      ) : directoryError ? (
        <div className="empty-state" role="alert">
          <WarningCircle size={28} weight="fill" aria-hidden="true" />
          <strong>无法进入文件夹</strong>
          <span>{directoryError.message}</span>
          <div className="empty-state-actions">
            {directoryError.retryable !== false && <button type="button" className="text-button" onClick={onRetryDirectory}>重新读取</button>}
            {onReposition && directoryError.canReposition && directoryError.folder && (
              <button type="button" className="text-button" onClick={() => onReposition(directoryError.folder)}>重新定位</button>
            )}
            <button type="button" className="text-button" onClick={() => onOpenBreadcrumb(-1)}>返回资料库</button>
          </div>
        </div>
      ) : metadataSearch.loading && searchMode === SEARCH_MODES.metadata && searchQuery ? (
        <EmptyState icon={<Clock size={28} weight="regular" />} title="正在搜索资料" description="请稍候。" />
      ) : contentSearchLoading && searchMode === SEARCH_MODES.content && searchQuery ? (
        <EmptyState icon={<Clock size={28} weight="regular" />} title="正在搜索正文" description="请稍候。" />
      ) : visibleFiles.length ? (
        <div className={`file-table ${!directoryView && selectedIds.length > 0 ? "has-bulk-bar" : ""}`}>
          <div ref={setTableScrollRef} className="file-table-scroll" data-testid="recent-list" onScroll={handleTableScroll}>
            <table className="file-table-grid">
              <caption className="sr-only">{directoryView ? "当前文件夹内容" : getNavigationLabel(activeNav)}，显示 {visibleFiles.length} 项，共 {totalEntryCount} 项</caption>
              <thead>
                <tr className="file-row file-row-header">
                  <th scope="col" className="file-selection-cell">
                    {!directoryView && (
                      <input
                        ref={headerCheckboxRef}
                        type="checkbox"
                        aria-label="选择当前页资料"
                        checked={allPageSelected}
                        onChange={() => handleSelectPage(selectablePageIds, !allPageSelected)}
                      />
                    )}
                  </th>
                  <th scope="col">{renderSortableHeader("name", "名称")}</th>
                  <th scope="col">类型</th>
                  <th scope="col">分组</th>
                  <th scope="col">{renderSortableHeader("size", "大小")}</th>
                  <th scope="col">{renderSortableHeader("modifiedAt", "修改时间")}</th>
                  <th scope="col" className="file-actions-header">操作</th>
                </tr>
              </thead>
              <tbody>
                {page.entries.map((file) => {
                  const isChecked = selectedIdSet.has(file.id);
                  return (
                    <tr
                      ref={(element) => { if (selectedId === file.id) selectedRowRef.current = element; }}
                      data-entry-id={file.id}
                      className={`file-row ${selectedId === file.id ? "is-selected" : ""} ${isChecked ? "is-checked" : ""} ${file.invalid ? "is-invalid" : ""}`}
                      key={file.id}
                      tabIndex={0}
                      aria-selected={selectedId === file.id}
                      onClick={() => onRowClick(file)}
                      onKeyDown={(event) => onRowKeyDown(event, file)}
                      onContextMenu={(event) => handleRowContextMenu(event, file)}
                    >
                      <td className="file-selection-cell" data-label="选择">
                        <input
                          type="checkbox"
                          aria-label={`选择 ${file.name}`}
                          checked={isChecked}
                          disabled={batchBusy || Boolean(directoryView)}
                          onKeyDown={(event) => handleSelectionKeyDown(file.id, event)}
                          onClick={(event) => handleSelectionClick(file.id, event)}
                          onChange={() => {}}
                        />
                      </td>
                      <th scope="row" data-label="名称">
                        <div className="file-name-cell">
                          <FileTypeIcon kind={file.kind} name={file.name} size={20} />
                          <div className="file-name-stack">
                            <div className="file-name-heading">
                              <span className="file-name" title={file.name}>{file.name}</span>
                              {file.invalid && (
                                <button
                                  type="button"
                                  className="reposition-button reposition-button-invalid"
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    onReposition(file);
                                  }}
                                >
                                  路径失效 · 重新定位
                                </button>
                              )}
                            </div>
                            <div className="file-name-subrow">
                              {duplicateIds.has(file.id) && (
                                <span className="file-parent-summary" title={getParentSummary(file, directoryView)}>
                                  位于 {getParentSummary(file, directoryView)}
                                </span>
                              )}
                              <EntryLocation entry={file} directoryView={directoryView} onCopy={onCopyLocation} onReveal={onReveal} />
                              <EntryMetadata entry={file} onTagClick={onTagFilter} />
                            </div>
                            <SearchHitSummary
                              entry={file}
                              searchMode={searchMode}
                              searchResult={contentResultById.get(file.id)}
                              metadataSearchResult={activeMetadataSearchResult}
                              metadataSearchHit={metadataResultById.get(file.id)}
                              searchQuery={searchQuery}
                              useRegex={useRegex}
                              directoryView={directoryView}
                              groups={groups}
                            />
                          </div>
                        </div>
                      </th>
                      <td className="file-type" data-label="类型" title={getDisplayType(file)}>{getDisplayType(file)}</td>
                      <td className="file-group-cell" data-label="分组">
                        <span className={`group-badge ${file.groupId ? "has-group" : ""}`}>{getGroupName(file, groups)}</span>
                      </td>
                      <td className="file-size" data-label="大小">{file.kind === "folder" ? "—" : formatFileSize(file.size)}</td>
                      <td className="file-modified" data-label="修改时间">{getModifiedLabel(file)}</td>
                      <td className="file-actions-cell" data-label="操作">
                        <LibraryRowActions
                          file={file}
                          persistent={!directoryView}
                          contextKey={contextKey}
                          busy={busyFileId === file.id}
                          contextMenuPoint={contextMenuTarget?.fileId === file.id ? contextMenuTarget : null}
                          onContextMenuClosed={handleContextMenuClosed}
                          onFavorite={onFavorite}
                          onRemove={onRemove}
                          onCopy={onCopy}
                          onRename={onRename}
                          onDelete={onDelete}
                          onOpenDefault={onOpenDefault}
                          onReveal={onReveal}
                          onDetails={onDetails}
                          onEditTags={onEditTags}
                          onSetGroup={onSetGroup}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {page.pageCount > 1 && (
            <nav className="pagination" aria-label="分页">
              <button
                type="button"
                className="pagination-button"
                aria-label="上一页"
                title="上一页"
                disabled={page.page === 1}
                onClick={() => setCurrentPage((value) => Math.max(1, value - 1))}
              >
                <CaretLeft size={15} weight="bold" aria-hidden="true" />
                <span>上一页</span>
              </button>
              <span className="pagination-status" aria-live="polite">第 {page.page} / {page.pageCount} 页 · 共 {visibleFiles.length} 项</span>
              <button
                type="button"
                className="pagination-button"
                aria-label="下一页"
                title="下一页"
                disabled={page.page === page.pageCount}
                onClick={() => setCurrentPage((value) => Math.min(page.pageCount, value + 1))}
              >
                <span>下一页</span>
                <CaretRight size={15} weight="bold" aria-hidden="true" />
              </button>
            </nav>
          )}
        </div>
      ) : (
        <EmptyState
          icon={<MagnifyingGlass size={28} weight="regular" />}
          title={getEmptyTitle({ activeNav, directoryView, searchQuery, filters: effectiveFilters })}
          description={getEmptyDescription({ activeNav, directoryView, searchQuery, filters: effectiveFilters })}
          actions={getEmptyActions({
            activeNav,
            directoryView,
            searchQuery,
            filters: effectiveFilters,
            onClearSearch,
            onClearFilters: clearAllFilters,
            onOpenBreadcrumb,
            onImport,
            onManageGroups,
          })}
        />
      )}

      {!directoryView && selectedIds.length > 0 && (
        <BulkLibraryToolbar
          selectedIds={selectedIds}
          visibleSelectedCount={visibleSelectedCount}
          groups={groups}
          busy={batchBusy}
          retryBatch={retryBatch}
          undoStatus={undoStatus}
          onBatchFavorite={onBatchFavorite}
          onBatchGroup={onBatchGroup}
          onBatchTags={onBatchTags}
          onBatchRemove={onBatchRemove}
          onUndo={onUndo}
          onRetry={onRetryBatch}
          onCancelBatch={onCancelBatch}
          onClear={onClearSelection}
        />
      )}
    </section>
  );
}

function restoreElementScrollTop(element, top) {
  if (!element) return;
  const safeTop = Number.isFinite(top) && top >= 0 ? top : 0;
  if (typeof element.scrollTo === "function") {
    element.scrollTo({ top: safeTop, left: 0, behavior: "auto" });
    return;
  }
  if ("scrollTop" in element) {
    element.scrollTop = safeTop;
  }
}
