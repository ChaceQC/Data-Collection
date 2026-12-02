export function ImportProgressBanner({ view, onCancel }) {
  if (!view) return null;
  return (
    <div
      className="import-progress-banner"
      role="status"
      aria-live="polite"
      data-import-phase={view.phase}
      data-tauri-drag-region="false"
    >
      <div className="import-progress-copy">
        <strong>{view.title}</strong>
        {view.detail && <span>{view.detail}</span>}
      </div>
      <progress aria-label="导入进度" />
      {view.showCancel && (
        <button
          type="button"
          className="text-button"
          disabled={view.cancelDisabled}
          onClick={() => void onCancel?.()}
        >
          {view.cancelLabel}
        </button>
      )}
    </div>
  );
}

export function EmptyImportProgress({ view, onCancel }) {
  if (!view?.showDetails) return null;
  return (
    <div
      className="recursive-import-progress"
      role="status"
      aria-live="polite"
      data-import-phase={view.phase}
    >
      <progress aria-label="递归导入进度" />
      <span>{view.detail}</span>
      {view.showCancel && (
        <button
          type="button"
          className="text-button"
          disabled={view.cancelDisabled}
          onClick={() => void onCancel?.()}
        >
          {view.cancelLabel}
        </button>
      )}
    </div>
  );
}
