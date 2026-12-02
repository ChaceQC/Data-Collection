import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowClockwise,
  FrameCorners,
  MagnifyingGlassMinus,
  MagnifyingGlassPlus,
} from "@phosphor-icons/react";
import {
  computeFitScale,
  getEffectiveImageScale,
  getNextImageZoomInScale,
  getNextImageZoomOutScale,
} from "./imagePreviewModel";
import { normalizePreviewResourceUrl } from "./previewTypes";
import { UnsupportedPreviewer } from "./UnsupportedPreviewer";

export function ImagePreviewer({ content, title = "图片", onFailure, onReady, ...failureActions }) {
  const imageRef = useRef(null);
  const viewportRef = useRef(null);
  const [mode, setMode] = useState("fit");
  const [scale, setScale] = useState(1);
  const [fitScale, setFitScale] = useState(null);
  const [rotation, setRotation] = useState(0);
  const [status, setStatus] = useState("loading");
  const modeRef = useRef(mode);

  modeRef.current = mode;

  const measureFitScale = useCallback(() => {
    const img = imageRef.current;
    const viewport = viewportRef.current;
    const naturalWidth = img?.naturalWidth || content.width || 0;
    const naturalHeight = img?.naturalHeight || content.height || 0;
    if (!naturalWidth || !naturalHeight) {
      setFitScale(null);
      return;
    }

    const isFitApplied = !img?.classList || img.classList.contains("is-fit");
    if (modeRef.current === "fit" && isFitApplied && img && img.clientWidth > 0 && img.clientHeight > 0) {
      const measured = Math.min(1, img.clientWidth / naturalWidth, img.clientHeight / naturalHeight);
      setFitScale(Number.isFinite(measured) && measured > 0 ? measured : null);
      return;
    }

    if (viewport) {
      const computedStyle = typeof window !== "undefined" && typeof window.getComputedStyle === "function"
        ? window.getComputedStyle(viewport)
        : null;
      const paddingX = computedStyle
        ? (Number.parseFloat(computedStyle.paddingLeft) || 0) + (Number.parseFloat(computedStyle.paddingRight) || 0)
        : 0;
      const paddingY = computedStyle
        ? (Number.parseFloat(computedStyle.paddingTop) || 0) + (Number.parseFloat(computedStyle.paddingBottom) || 0)
        : 0;
      const viewportWidth = Math.max(0, viewport.clientWidth - paddingX);
      const viewportHeight = Math.max(0, viewport.clientHeight - paddingY);
      const computed = computeFitScale({
        naturalWidth,
        naturalHeight,
        viewportWidth,
        viewportHeight,
      });
      if (computed !== null) {
        setFitScale(computed);
        return;
      }
    }

    setFitScale(null);
  }, [content.height, content.width]);

  useEffect(() => {
    modeRef.current = "fit";
    setMode("fit");
    setScale(1);
    setFitScale(null);
    setRotation(0);
    setStatus("loading");
  }, [content.resourceUrl]);

  useEffect(() => {
    if (status !== "ready") return undefined;
    measureFitScale();
    if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") {
      return undefined;
    }
    const frameId = window.requestAnimationFrame(() => {
      measureFitScale();
    });
    return () => window.cancelAnimationFrame(frameId);
  }, [content.resourceUrl, measureFitScale, mode, status]);

  useEffect(() => {
    if (status !== "ready") return undefined;
    let observer = null;
    const viewport = viewportRef.current;
    if (typeof ResizeObserver === "function" && viewport) {
      observer = new ResizeObserver(() => {
        measureFitScale();
      });
      observer.observe(viewport);
    }
    if (typeof window !== "undefined") {
      window.addEventListener("resize", measureFitScale);
    }
    return () => {
      observer?.disconnect();
      if (typeof window !== "undefined") {
        window.removeEventListener("resize", measureFitScale);
      }
    };
  }, [measureFitScale, status]);

  const effectiveScale = getEffectiveImageScale({ mode, scale, fitScale });
  const nextZoomOut = getNextImageZoomOutScale(effectiveScale);
  const nextZoomIn = getNextImageZoomInScale(effectiveScale);

  return (
    <div className="preview-image-content">
      <div className="preview-media-toolbar">
        <button
          type="button"
          className={mode === "fit" ? "is-active" : ""}
          onClick={() => {
            setMode("fit");
          }}
        >
          <FrameCorners size={17} />
          <span>适应窗口</span>
        </button>
        <button
          type="button"
          className={mode === "actual" ? "is-active" : ""}
          onClick={() => {
            setMode("actual");
            setScale(1);
          }}
        >
          实际尺寸
        </button>
        <button
          type="button"
          title="缩小"
          aria-label="缩小"
          disabled={status !== "ready" || nextZoomOut === null}
          onClick={() => {
            if (nextZoomOut === null) return;
            setMode("scale");
            setScale(nextZoomOut);
          }}
        >
          <MagnifyingGlassMinus size={18} />
        </button>
        <button
          type="button"
          title="放大"
          aria-label="放大"
          disabled={status !== "ready" || nextZoomIn === null}
          onClick={() => {
            if (nextZoomIn === null) return;
            setMode("scale");
            setScale(nextZoomIn);
          }}
        >
          <MagnifyingGlassPlus size={18} />
        </button>
        <button type="button" title="顺时针旋转" aria-label="顺时针旋转" onClick={() => setRotation((value) => (value + 90) % 360)}>
          <ArrowClockwise size={18} />
        </button>
        {content.width && content.height && <span>{content.width} × {content.height}</span>}
      </div>
      <div className="preview-image-viewport" ref={viewportRef}>
        {status === "loading" && <div className="preview-loading-state">正在加载图片...</div>}
        {status === "parse-error" && <UnsupportedPreviewer status="parse-error" reason="图片无法显示，请检查文件是否损坏。" {...failureActions} />}
        <img
          ref={imageRef}
          key={content.resourceUrl}
          className={`preview-image ${mode === "fit" ? "is-fit" : "is-free"} ${status === "ready" ? "" : "is-hidden"}`}
          src={normalizePreviewResourceUrl(content.resourceUrl)}
          alt={`${title} 图片预览`}
          onLoad={() => {
            setStatus("ready");
            measureFitScale();
            onReady?.();
          }}
          onError={() => {
            const reason = "图片无法显示，请检查文件是否损坏。";
            setStatus("parse-error");
            onFailure?.("parse-error", reason);
          }}
          style={{
            transform: `rotate(${rotation}deg) scale(${mode === "fit" ? 1 : scale})`,
          }}
        />
      </div>
    </div>
  );
}
