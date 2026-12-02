export const PDF_PAGE_DIMENSION_LIMIT = 8192;
export const PDF_CANVAS_PIXEL_LIMIT = 16_777_216;
export const PDF_MIN_SCALE = 0.5;
export const PDF_MAX_SCALE = 2.5;
export const PDF_SCALE_STEP = 0.25;

export function roundPdfScale(scale) {
  const numeric = Number(scale);
  if (!Number.isFinite(numeric)) return NaN;
  return Math.round(numeric * 100) / 100;
}

export function parsePdfPageInput(rawValue, pageCount) {
  if (!Number.isInteger(pageCount) || pageCount < 1) {
    return {
      valid: false,
      page: null,
      reason: "当前文档没有可跳转的页码。",
    };
  }
  const trimmed = rawValue === null || rawValue === undefined ? "" : String(rawValue).trim();
  if (!trimmed) {
    return {
      valid: false,
      page: null,
      reason: `请输入 1 到 ${pageCount} 之间的整数页码。`,
    };
  }
  if (!/^\d+$/.test(trimmed)) {
    return {
      valid: false,
      page: null,
      reason: `页码必须为 1 到 ${pageCount} 之间的整数，已保留当前页。`,
    };
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > pageCount) {
    return {
      valid: false,
      page: null,
      reason: `页码超出范围，请输入 1 到 ${pageCount} 之间的整数。`,
    };
  }
  return {
    valid: true,
    page: parsed,
    reason: "",
  };
}

export function getPdfCanvasMetrics(viewport, devicePixelRatio = 1) {
  const cssWidth = Math.ceil(Number(viewport?.width));
  const cssHeight = Math.ceil(Number(viewport?.height));
  if (!Number.isFinite(cssWidth) || !Number.isFinite(cssHeight)
    || cssWidth < 1 || cssHeight < 1
    || cssWidth > PDF_PAGE_DIMENSION_LIMIT || cssHeight > PDF_PAGE_DIMENSION_LIMIT
    || cssWidth * cssHeight > PDF_CANVAS_PIXEL_LIMIT) {
    return null;
  }

  const safeDevicePixelRatio = Number.isFinite(Number(devicePixelRatio)) && Number(devicePixelRatio) > 0
    ? Number(devicePixelRatio)
    : 1;
  const maximumOutputScale = Math.min(
    PDF_PAGE_DIMENSION_LIMIT / cssWidth,
    PDF_PAGE_DIMENSION_LIMIT / cssHeight,
    Math.sqrt(PDF_CANVAS_PIXEL_LIMIT / (cssWidth * cssHeight)),
  );
  if (!Number.isFinite(maximumOutputScale) || maximumOutputScale < 1) return null;

  const outputScale = Math.min(safeDevicePixelRatio, maximumOutputScale);
  return {
    cssWidth,
    cssHeight,
    outputScale,
    pixelWidth: Math.max(1, Math.floor(cssWidth * outputScale)),
    pixelHeight: Math.max(1, Math.floor(cssHeight * outputScale)),
  };
}

export function getNextPdfZoomScale(currentScale, direction, baseViewport = null, devicePixelRatio = 1) {
  const safeCurrent = typeof currentScale === "number" && Number.isFinite(currentScale) && currentScale > 0
    ? roundPdfScale(currentScale)
    : 1;

  if (direction === "out") {
    const nextScale = Math.max(PDF_MIN_SCALE, roundPdfScale(safeCurrent - PDF_SCALE_STEP));
    return {
      allowed: true,
      scale: nextScale,
      requestedScale: nextScale,
      reason: "",
    };
  }

  if (direction === "in") {
    const candidate = Math.min(PDF_MAX_SCALE, roundPdfScale(safeCurrent + PDF_SCALE_STEP));
    const hasValidBaseViewport = Boolean(
      baseViewport
      && Number.isFinite(Number(baseViewport.width))
      && Number.isFinite(Number(baseViewport.height))
      && Number(baseViewport.width) > 0
      && Number(baseViewport.height) > 0,
    );
    if (hasValidBaseViewport) {
      const metrics = getPdfCanvasMetrics(
        {
          width: Number(baseViewport.width) * candidate,
          height: Number(baseViewport.height) * candidate,
        },
        devicePixelRatio,
      );
      if (!metrics) {
        return {
          allowed: false,
          scale: safeCurrent,
          requestedScale: candidate,
          reason: `放大到 ${Math.round(candidate * 100)}% 会超过当前页面预览像素上限，已保持 ${Math.round(safeCurrent * 100)}%。`,
        };
      }
    }
    return {
      allowed: true,
      scale: candidate,
      requestedScale: candidate,
      reason: "",
    };
  }

  return {
    allowed: false,
    scale: safeCurrent,
    requestedScale: safeCurrent,
    reason: "",
  };
}
