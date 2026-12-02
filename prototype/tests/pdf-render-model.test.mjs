import assert from "node:assert/strict";
import test from "node:test";
import {
  getNextPdfZoomScale,
  getPdfCanvasMetrics,
  parsePdfPageInput,
  PDF_CANVAS_PIXEL_LIMIT,
  PDF_MAX_SCALE,
  PDF_MIN_SCALE,
  PDF_PAGE_DIMENSION_LIMIT,
  PDF_SCALE_STEP,
  roundPdfScale,
} from "../src/features/preview/pdfRenderModel.js";

test("keeps the CSS page size while rendering an A4 page at device pixel ratio 2", () => {
  assert.deepEqual(getPdfCanvasMetrics({ width: 612, height: 792 }, 2), {
    cssWidth: 612,
    cssHeight: 792,
    outputScale: 2,
    pixelWidth: 1224,
    pixelHeight: 1584,
  });
});

test("clamps the backing canvas to the page dimension and pixel limits", () => {
  const metrics = getPdfCanvasMetrics({ width: 4000, height: 4000 }, 2);
  assert.ok(metrics);
  assert.equal(metrics.cssWidth, 4000);
  assert.equal(metrics.cssHeight, 4000);
  assert.ok(metrics.pixelWidth <= PDF_PAGE_DIMENSION_LIMIT);
  assert.ok(metrics.pixelHeight <= PDF_PAGE_DIMENSION_LIMIT);
  assert.ok(metrics.pixelWidth * metrics.pixelHeight <= PDF_CANVAS_PIXEL_LIMIT);
});

test("rejects a page whose CSS dimensions already exceed the safe limit", () => {
  assert.equal(getPdfCanvasMetrics({ width: 8193, height: 100 }, 1), null);
  assert.equal(getPdfCanvasMetrics({ width: 5000, height: 5000 }, 1), null);
});

test("preserves safe PDF pixel limit and zoom constants", () => {
  assert.equal(PDF_PAGE_DIMENSION_LIMIT, 8192);
  assert.equal(PDF_CANVAS_PIXEL_LIMIT, 16_777_216);
  assert.equal(PDF_MIN_SCALE, 0.5);
  assert.equal(PDF_MAX_SCALE, 2.5);
  assert.equal(PDF_SCALE_STEP, 0.25);
  assert.equal(roundPdfScale(1.2500000001), 1.25);
});

test("parsePdfPageInput accepts only integer page numbers within range", () => {
  assert.deepEqual(parsePdfPageInput("2", 5), { valid: true, page: 2, reason: "" });
  assert.deepEqual(parsePdfPageInput(" 05 ", 5), { valid: true, page: 5, reason: "" });

  for (const invalidValue of ["1.5", "-1", "0", "6", "", "   ", "abc", "1e2", "+2", null, undefined]) {
    const result = parsePdfPageInput(invalidValue, 5);
    assert.equal(result.valid, false, `expected invalid for ${String(invalidValue)}`);
    assert.equal(result.page, null);
    assert.ok(result.reason.length > 0);
  }
});

test("getNextPdfZoomScale blocks zooming an A1 page past the pixel limit while allowing zoom out", () => {
  const a1Viewport = { width: 1684, height: 2384 };

  const zoomTo200 = getNextPdfZoomScale(1.75, "in", a1Viewport, 2);
  assert.equal(zoomTo200.allowed, true);
  assert.equal(zoomTo200.scale, 2);

  const zoomTo225 = getNextPdfZoomScale(2, "in", a1Viewport, 2);
  assert.equal(zoomTo225.allowed, false);
  assert.equal(zoomTo225.scale, 2);
  assert.equal(zoomTo225.requestedScale, 2.25);
  assert.ok(zoomTo225.reason.length > 0);

  const zoomOut = getNextPdfZoomScale(2, "out", a1Viewport, 2);
  assert.deepEqual(zoomOut, {
    allowed: true,
    scale: 1.75,
    requestedScale: 1.75,
    reason: "",
  });

  const clampMin = getNextPdfZoomScale(0.5, "out", a1Viewport, 1);
  assert.equal(clampMin.scale, PDF_MIN_SCALE);

  const clampMax = getNextPdfZoomScale(2.5, "in", { width: 612, height: 792 }, 1);
  assert.equal(clampMax.allowed, true);
  assert.equal(clampMax.scale, PDF_MAX_SCALE);
});
