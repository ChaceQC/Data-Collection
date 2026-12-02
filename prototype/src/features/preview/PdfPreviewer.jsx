import { useEffect, useRef, useState } from "react";
import {
  ArrowSquareOut,
  CaretLeft,
  CaretRight,
  MagnifyingGlassMinus,
  MagnifyingGlassPlus,
} from "@phosphor-icons/react";
import * as pdfjsLib from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { normalizePreviewResourceUrl } from "./previewTypes";
import {
  getNextPdfZoomScale,
  getPdfCanvasMetrics,
  parsePdfPageInput,
  PDF_CANVAS_PIXEL_LIMIT,
  PDF_MAX_SCALE,
  PDF_MIN_SCALE,
} from "./pdfRenderModel";
import { UnsupportedPreviewer } from "./UnsupportedPreviewer";
import { createPdfRangeTransport, PDF_RANGE_CHUNK_BYTES } from "./pdfRangeTransport.js";

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

const MAX_PDF_PAGES = 200;
const PDF_PREVIEW_TIMEOUT_MS = 30_000;

export function PdfPreviewer({ content, onFailure, onReady, ...failureActions }) {
  const canvasRef = useRef(null);
  const pageInputRef = useRef(null);
  const [documentState, setDocumentState] = useState({ status: "loading", document: null, reason: "" });
  const [page, setPage] = useState(1);
  const [pageInput, setPageInput] = useState("1");
  const [scale, setScale] = useState(1);
  const [notice, setNotice] = useState("");
  const [oversizedPage, setOversizedPage] = useState(null);
  const loadSequence = useRef(0);
  const renderSequence = useRef(0);
  const pageBaseViewportRef = useRef(null);
  const lastRenderedRef = useRef(null);
  const pageRef = useRef(page);
  const pageInputValueRef = useRef(pageInput);

  pageRef.current = page;
  pageInputValueRef.current = pageInput;

  function clearVisibleCanvas() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.width = 0;
    canvas.height = 0;
    if (canvas.style) {
      canvas.style.width = "";
      canvas.style.height = "";
    }
  }

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    function handleWindowKeyDown(event) {
      if (event.key !== "Escape") return;
      const input = pageInputRef.current;
      if (!input || event.target !== input) return;
      const currentPageText = String(pageRef.current);
      if (pageInputValueRef.current === currentPageText) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation?.();
      setPageInput(currentPageText);
      setNotice("");
    }
    window.addEventListener("keydown", handleWindowKeyDown, true);
    return () => window.removeEventListener("keydown", handleWindowKeyDown, true);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let loadedDocument = null;
    const sequence = loadSequence.current + 1;
    loadSequence.current = sequence;
    pageBaseViewportRef.current = null;
    lastRenderedRef.current = null;
    setDocumentState({ status: "loading", document: null, reason: "" });
    setPage(1);
    setPageInput("1");
    setScale(1);
    setNotice("");
    setOversizedPage(null);
    if (!content.byteLength) {
      const reason = "PDF 文件为空，请重新选择资料。";
      setDocumentState({ status: "parse-error", document: null, reason });
      onFailure?.("parse-error", reason);
      return undefined;
    }
    const range = createPdfRangeTransport({
      url: normalizePreviewResourceUrl(content.resourceUrl),
      byteLength: content.byteLength,
      onError: () => {
        if (cancelled) return;
        window.clearTimeout(timeoutId);
        void loadingTask.destroy().catch(() => undefined);
        const reason = "PDF 分段读取失败，请关闭后重试。";
        setDocumentState({ status: "parse-error", document: null, reason });
        onFailure?.("parse-error", reason);
      },
    });
    const loadingTask = pdfjsLib.getDocument({
      range,
      rangeChunkSize: PDF_RANGE_CHUNK_BYTES,
      isEvalSupported: false,
      disableStream: true,
      disableAutoFetch: true,
      cMapUrl: new URL("pdfjs/cmaps/", globalThis.document.baseURI).href,
      cMapPacked: true,
      standardFontDataUrl: new URL("pdfjs/standard_fonts/", globalThis.document.baseURI).href,
      maxImageSize: PDF_CANVAS_PIXEL_LIMIT,
    });
    let timedOut = false;
    const timeoutId = window.setTimeout(() => {
      if (cancelled) return;
      timedOut = true;
      range.abort();
      void loadingTask.destroy().catch(() => undefined);
      const reason = "PDF 读取超过 30 秒，已终止预览任务，请重试。";
      setDocumentState({ status: "timed-out", document: null, reason });
      onFailure?.("timed-out", reason);
    }, PDF_PREVIEW_TIMEOUT_MS);
    loadingTask.promise
      .then((document) => {
        loadedDocument = document;
        if (cancelled || timedOut || loadSequence.current !== sequence) {
          void document.destroy().catch(() => undefined);
          return;
        }
        window.clearTimeout(timeoutId);
        if (!Number.isInteger(document.numPages) || document.numPages < 1 || document.numPages > MAX_PDF_PAGES) {
          void document.destroy().catch(() => undefined);
          const reason = "PDF 页数超过 200 页预览限制。";
          setDocumentState({ status: "too-large", document: null, reason });
          onFailure?.("too-large", reason);
          return;
        }
        setDocumentState({ status: "ready", document, reason: "" });
      })
      .catch((error) => {
        window.clearTimeout(timeoutId);
        if (!cancelled && !timedOut && loadSequence.current === sequence) {
          const reason = error?.name === "PasswordException"
            ? "加密 PDF 暂不支持预览。"
            : "PDF 无法解析，请检查文件是否损坏。";
          setDocumentState({ status: "parse-error", document: null, reason });
          onFailure?.("parse-error", reason);
        }
      });
    return () => {
      cancelled = true;
      range.abort();
      window.clearTimeout(timeoutId);
      void loadingTask.destroy().catch(() => undefined);
      if (loadedDocument) void loadedDocument.destroy().catch(() => undefined);
    };
  }, [content.resourceUrl, content.byteLength]);

  useEffect(() => {
    const document = documentState.document;
    if (!document) return undefined;
    let cancelled = false;
    let renderTask;
    let renderedCanvas;
    let renderTimedOut = false;
    let renderTimeoutId;
    const sequence = renderSequence.current + 1;
    renderSequence.current = sequence;
    async function renderPage() {
      renderTimeoutId = window.setTimeout(() => {
        if (cancelled) return;
        renderTimedOut = true;
        renderTask?.cancel();
        const reason = "PDF 页面读取或绘制超过 30 秒，已终止预览任务，请重试。";
        setDocumentState((current) => ({ ...current, status: "timed-out", reason }));
        onFailure?.("timed-out", reason);
      }, PDF_PREVIEW_TIMEOUT_MS);
      try {
        const pdfPage = await document.getPage(page);
        if (cancelled || renderTimedOut || renderSequence.current !== sequence) return;
        const baseViewport = pdfPage.getViewport({ scale: 1 });
        pageBaseViewportRef.current = {
          page,
          width: baseViewport.width,
          height: baseViewport.height,
        };
        const viewport = pdfPage.getViewport({ scale });
        const metrics = getPdfCanvasMetrics(viewport, globalThis.devicePixelRatio);
        if (!metrics) {
          window.clearTimeout(renderTimeoutId);
          const lastRendered = lastRenderedRef.current;
          if (lastRendered && lastRendered.page === page && scale > lastRendered.scale) {
            setNotice(
              `放大到 ${Math.round(scale * 100)}% 会超过当前页面预览像素上限，已保持 ${Math.round(lastRendered.scale * 100)}%。`,
            );
            setScale(lastRendered.scale);
            return;
          }
          clearVisibleCanvas();
          setNotice("");
          setOversizedPage({
            page,
            scale,
            reason: `第 ${page} 页在 ${Math.round(scale * 100)}% 倍率下超过预览像素上限，请点击“缩小”降低倍率、切换其他页面或使用默认程序打开。`,
          });
          return;
        }
        // 先在不可见画布中完成整页绘制，避免异步绘制过程暴露半成品。
        renderedCanvas = globalThis.document.createElement("canvas");
        renderedCanvas.width = metrics.pixelWidth;
        renderedCanvas.height = metrics.pixelHeight;
        const renderContext = renderedCanvas.getContext("2d", { alpha: false, willReadFrequently: true });
        if (!renderContext) throw new Error("canvas-context");
        renderTask = pdfPage.render({
          canvasContext: renderContext,
          viewport,
          transform: [metrics.outputScale, 0, 0, metrics.outputScale, 0, 0],
        });
        await renderTask.promise;
        window.clearTimeout(renderTimeoutId);
        if (cancelled || renderTimedOut || renderSequence.current !== sequence) return;
        const canvas = canvasRef.current;
        if (!canvas) return;
        canvas.width = metrics.pixelWidth;
        canvas.height = metrics.pixelHeight;
        canvas.style.width = `${metrics.cssWidth}px`;
        canvas.style.height = `${metrics.cssHeight}px`;
        const visibleContext = canvas.getContext("2d", { alpha: false, willReadFrequently: true });
        if (!visibleContext) throw new Error("canvas-context");
        visibleContext.drawImage(renderedCanvas, 0, 0);
        lastRenderedRef.current = { page, scale };
        setOversizedPage(null);
        onReady?.();
      } catch (error) {
        window.clearTimeout(renderTimeoutId);
        if (!cancelled && !renderTimedOut && renderSequence.current === sequence && error?.name !== "RenderingCancelledException") {
          const reason = "PDF 页面渲染失败，请重试。";
          setDocumentState((current) => ({
            ...current,
            status: "parse-error",
            reason,
          }));
          onFailure?.("parse-error", reason);
        }
      }
    }
    void renderPage();
    return () => {
      cancelled = true;
      renderSequence.current += 1;
      window.clearTimeout(renderTimeoutId);
      renderTask?.cancel();
      if (renderedCanvas) {
        renderedCanvas.width = 0;
        renderedCanvas.height = 0;
      }
      clearVisibleCanvas();
    };
  }, [documentState.document, page, scale]);

  if (documentState.status === "loading") return <div className="preview-loading-state">正在加载 PDF...</div>;
  if (documentState.status !== "ready" || !documentState.document) return <UnsupportedPreviewer status={documentState.status} reason={documentState.reason} {...failureActions} />;

  const pageCount = documentState.document.numPages;

  function goToPage(nextPage) {
    const clamped = Math.min(pageCount, Math.max(1, nextPage));
    setPage(clamped);
    setPageInput(String(clamped));
    setNotice("");
  }

  function commitPageInput({ fromEnter = false } = {}) {
    if (!fromEnter && pageInput === String(page)) {
      return;
    }
    const parsed = parsePdfPageInput(pageInput, pageCount);
    if (!parsed.valid) {
      setPageInput(String(page));
      setNotice(parsed.reason);
      return;
    }
    setPageInput(String(parsed.page));
    setNotice("");
    if (parsed.page !== page) {
      setPage(parsed.page);
    }
  }

  function handleZoomOut() {
    const next = getNextPdfZoomScale(scale, "out");
    setNotice("");
    setScale(next.scale);
  }

  function handleZoomIn() {
    const baseViewport = pageBaseViewportRef.current?.page === page
      ? pageBaseViewportRef.current
      : null;
    const next = getNextPdfZoomScale(scale, "in", baseViewport, globalThis.devicePixelRatio);
    if (!next.allowed) {
      setNotice(next.reason);
      return;
    }
    setNotice("");
    setScale(next.scale);
  }

  return (
    <div className="preview-pdf-content">
      <div className="preview-media-toolbar">
        <button type="button" title="上一页" aria-label="上一页" disabled={page <= 1} onClick={() => goToPage(page - 1)}>
          <CaretLeft size={18} />
        </button>
        <label className="preview-page-control">
          <span>第</span>
          <input
            ref={pageInputRef}
            type="text"
            inputMode="numeric"
            aria-label="当前页码"
            value={pageInput}
            onChange={(event) => setPageInput(event.target.value)}
            onBlur={() => commitPageInput()}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                commitPageInput({ fromEnter: true });
              } else if (event.key === "Escape" && pageInput !== String(page)) {
                event.preventDefault();
                event.stopPropagation();
                setPageInput(String(page));
                setNotice("");
              }
            }}
          />
          <span>/ {pageCount} 页</span>
        </label>
        <button type="button" title="下一页" aria-label="下一页" disabled={page >= pageCount} onClick={() => goToPage(page + 1)}>
          <CaretRight size={18} />
        </button>
        <button type="button" title="缩小" aria-label="缩小" disabled={scale <= PDF_MIN_SCALE} onClick={handleZoomOut}>
          <MagnifyingGlassMinus size={18} />
        </button>
        <span>{Math.round(scale * 100)}%</span>
        <button type="button" title="放大" aria-label="放大" disabled={scale >= PDF_MAX_SCALE} onClick={handleZoomIn}>
          <MagnifyingGlassPlus size={18} />
        </button>
      </div>
      {notice && <div className="preview-notice" role="status">{notice}</div>}
      <div className="preview-pdf-viewport">
        {oversizedPage && (
          <div className="preview-status-state" role="alert" data-testid="pdf-page-oversized">
            <strong>当前页面尺寸超过预览上限</strong>
            <span>{oversizedPage.reason}</span>
            <div className="preview-status-actions" role="group" aria-label="页面超限快捷操作">
              {scale > PDF_MIN_SCALE && (
                <button type="button" className="preview-status-action" onClick={handleZoomOut}>
                  <MagnifyingGlassMinus size={16} weight="regular" aria-hidden="true" />
                  <span>缩小视图</span>
                </button>
              )}
              {typeof failureActions.onOpenDefault === "function" && (
                <button type="button" className="preview-status-action is-secondary" onClick={failureActions.onOpenDefault}>
                  <ArrowSquareOut size={16} weight="regular" aria-hidden="true" />
                  <span>用默认程序打开</span>
                </button>
              )}
            </div>
          </div>
        )}
        <canvas
          ref={canvasRef}
          hidden={Boolean(oversizedPage)}
          aria-label={`PDF 第 ${page} 页`}
        />
      </div>
    </div>
  );
}
