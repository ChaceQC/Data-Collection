import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import * as XLSX from "xlsx";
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
import {
  computeFitScale,
  getEffectiveImageScale,
  getNextImageZoomInScale,
  getNextImageZoomOutScale,
  IMAGE_MAX_SCALE,
  IMAGE_MIN_SCALE,
  IMAGE_SCALE_STEP,
  roundImageScale,
} from "../src/features/preview/imagePreviewModel.js";
import {
  buildSheetView,
  formatCell,
  MAX_COLUMNS,
  MAX_ROWS,
  MAX_SHEETS,
  MAX_TOTAL_CELLS,
} from "../src/features/preview/xlsxPreviewModel.js";

function readXlsxThroughWorkerLimit(buildSheet) {
  const workbook = XLSX.utils.book_new();
  const sheet = {};
  buildSheet(sheet);
  XLSX.utils.book_append_sheet(workbook, sheet, "Sheet1");
  const buffer = XLSX.write(workbook, { type: "array", bookType: "xlsx" });
  const parsed = XLSX.read(buffer, {
    type: "array",
    cellDates: true,
    cellNF: true,
    cellHTML: false,
    bookVBA: false,
    bookFiles: false,
    WTF: false,
    sheetRows: MAX_ROWS + 1,
  });
  return parsed.Sheets.Sheet1 || {};
}

test("F13: parsePdfPageInput rejects decimals, negatives, empty, non-digits, and out-of-range values", () => {
  assert.deepEqual(parsePdfPageInput("1", 10), { valid: true, page: 1, reason: "" });
  assert.deepEqual(parsePdfPageInput(" 2 ", 10), { valid: true, page: 2, reason: "" });
  assert.deepEqual(parsePdfPageInput("007", 10), { valid: true, page: 7, reason: "" });

  const invalidCases = ["1.5", "2.0", "-2", "0", "11", "", "   ", "2a", "1 2", "NaN", "Infinity"];
  for (const input of invalidCases) {
    const result = parsePdfPageInput(input, 10);
    assert.equal(result.valid, false, `case ${JSON.stringify(input)} should be invalid`);
    assert.equal(result.page, null);
    assert.ok(result.reason.length > 0);
  }

  assert.equal(parsePdfPageInput("1", 0).valid, false);
  assert.equal(parsePdfPageInput("1", -1).valid, false);
});

test("F13 & F14: PdfPreviewer separates pageInput draft and keeps page-too-large inside previewer", async () => {
  const source = await readFile(
    new URL("../src/features/preview/PdfPreviewer.jsx", import.meta.url),
    "utf8",
  );

  // F13: 文本数字输入 + 草稿状态分离，绝不把小数直接写入 page
  assert.match(source, /type="text"/);
  assert.match(source, /inputMode="numeric"/);
  assert.match(source, /parsePdfPageInput/);
  assert.doesNotMatch(source, /type="number"/);

  // F14: 单页超限不得调用 onFailure("too-large")，也不得抛出 page-too-large
  assert.doesNotMatch(source, /page-too-large/);
  assert.match(source, /getNextPdfZoomScale/);
  assert.match(source, /oversizedPage/);
});

test("F14: preserves pixel limits and rejects A1 zoom 200% -> 225% while allowing zoom-out recovery", () => {
  assert.equal(PDF_PAGE_DIMENSION_LIMIT, 8192);
  assert.equal(PDF_CANVAS_PIXEL_LIMIT, 16_777_216);
  assert.equal(PDF_MIN_SCALE, 0.5);
  assert.equal(PDF_MAX_SCALE, 2.5);
  assert.equal(PDF_SCALE_STEP, 0.25);
  assert.equal(roundPdfScale(0.1 + 0.2), 0.3);

  // A1 标准尺寸（594mm × 841mm @ 72dpi ≈ 1684 × 2384）
  const a1 = { width: 1684, height: 2384 };
  assert.ok(getPdfCanvasMetrics({ width: a1.width * 2, height: a1.height * 2 }, 1));
  assert.equal(getPdfCanvasMetrics({ width: a1.width * 2.25, height: a1.height * 2.25 }, 1), null);

  const rejected = getNextPdfZoomScale(2, "in", a1, 1);
  assert.equal(rejected.allowed, false);
  assert.equal(rejected.scale, 2);
  assert.equal(rejected.requestedScale, 2.25);
  assert.match(rejected.reason, /225%/);
  assert.match(rejected.reason, /200%/);

  const zoomOut = getNextPdfZoomScale(rejected.scale, "out", a1, 1);
  assert.equal(zoomOut.allowed, true);
  assert.equal(zoomOut.scale, 1.75);

  // 翻到在 100% 就超限的大页面（4500 × 4500 = 20,250,000 > 16,777,216），但 75%（3375 × 3375 = 11,390,625）可正常渲染
  const hugePage = { width: 4500, height: 4500 };
  assert.equal(getPdfCanvasMetrics(hugePage, 1), null);
  assert.equal(getNextPdfZoomScale(1, "in", hugePage, 1).allowed, false);
  const recover = getNextPdfZoomScale(1, "out", hugePage, 1);
  assert.equal(recover.allowed, true);
  assert.equal(recover.scale, 0.75);
  assert.ok(getPdfCanvasMetrics({ width: hugePage.width * recover.scale, height: hugePage.height * recover.scale }, 1));
});

test("F15: image zoom model prevents reverse zooming from fit mode for small and large images", () => {
  assert.equal(IMAGE_MIN_SCALE, 0.25);
  assert.equal(IMAGE_MAX_SCALE, 4);
  assert.equal(IMAGE_SCALE_STEP, 0.25);
  assert.equal(roundImageScale(0.6 - 0.25), 0.35);

  // 1. 小图（300×200，在 900×600 视口下 fitScale = 1）：
  //    先放大到 1.75，再切回 fit，再点缩小 -> 应从 1 降到 0.75，而不是残留 1.75 变成 1.5
  const smallFitScale = computeFitScale({
    naturalWidth: 300,
    naturalHeight: 200,
    viewportWidth: 900,
    viewportHeight: 600,
  });
  assert.equal(smallFitScale, 1);
  const effectiveAfterReturningFit = getEffectiveImageScale({
    mode: "fit",
    scale: 1.75,
    fitScale: smallFitScale,
  });
  assert.equal(effectiveAfterReturningFit, 1);
  assert.equal(getNextImageZoomOutScale(effectiveAfterReturningFit), 0.75);

  // 2. 超大图（4000×3000，在 800×600 视口下 fitScale = 0.20 <= 0.25）：
  //    首次缩小必须返回 null（停用缩小按钮），避免限幅成 0.25 或从 1 变 0.75 反向放大
  const hugeFitScale = computeFitScale({
    naturalWidth: 4000,
    naturalHeight: 3000,
    viewportWidth: 800,
    viewportHeight: 600,
  });
  assert.equal(hugeFitScale, 0.2);
  assert.equal(getNextImageZoomOutScale(hugeFitScale), null);
  assert.equal(getNextImageZoomOutScale(0.25), null);
  assert.equal(getNextImageZoomInScale(hugeFitScale), 0.45);

  // 3. 中等大图（1000×1000，在 600×600 视口下 fitScale = 0.60）：
  //    首次缩小应为 0.35（严格小于 0.60），再缩为 0.25，再缩返回 null
  const mediumFitScale = computeFitScale({
    naturalWidth: 1000,
    naturalHeight: 1000,
    viewportWidth: 600,
    viewportHeight: 600,
  });
  assert.equal(mediumFitScale, 0.6);
  const step1 = getNextImageZoomOutScale(mediumFitScale);
  assert.equal(step1, 0.35);
  assert.ok(step1 < mediumFitScale);
  const step2 = getNextImageZoomOutScale(step1);
  assert.equal(step2, 0.25);
  assert.equal(getNextImageZoomOutScale(step2), null);

  // 4. actual 模式与上限边界
  assert.equal(getEffectiveImageScale({ mode: "actual", scale: 2.5, fitScale: 0.2 }), 1);
  assert.equal(getEffectiveImageScale({ mode: "fit", scale: 1.5, fitScale: null }), null);
  assert.equal(getNextImageZoomOutScale(null), null);
  assert.equal(getNextImageZoomInScale(null), null);
  assert.equal(getNextImageZoomInScale(4), null);
  assert.equal(getNextImageZoomInScale(3.8), 4);

  // 5. 无效尺寸输入
  assert.equal(computeFitScale({ naturalWidth: 0, naturalHeight: 100, viewportWidth: 500, viewportHeight: 500 }), null);
  assert.equal(computeFitScale({ naturalWidth: 100, naturalHeight: 100, viewportWidth: 0, viewportHeight: 500 }), null);
});

test("F16: buildSheetView detects truncation via real XLSX read/write including !fullref and empty first page", () => {
  assert.equal(MAX_SHEETS, 100);
  assert.equal(MAX_ROWS, 500);
  assert.equal(MAX_COLUMNS, 50);
  assert.equal(MAX_TOTAL_CELLS, 25_000);
  assert.equal(formatCell({ f: "SUM(A1:A2)" }), "=SUM(A1:A2)");
  assert.equal(formatCell({ t: "e", v: 0 }), "错误值");

  // 1. A1 + A512：SheetJS 把 !ref 截为 "A1"，把完整范围放入 !fullref = "A1:A512"
  const sparseBeyondLimit = readXlsxThroughWorkerLimit((ws) => {
    ws.A1 = { t: "s", v: "top" };
    ws.A512 = { t: "s", v: "bottom" };
    ws["!ref"] = "A1:A512";
  });
  const sparseView = buildSheetView(sparseBeyondLimit);
  assert.equal(sparseView.truncated, true);
  assert.deepEqual(sparseView.rows, [["top"]]);
  assert.equal(sparseView.columns, 1);
  assert.equal(sparseView.startColumn, 0);

  // 2. A512:B512：首屏 500 行全空，数据仅在第 512 行
  const emptyFirstScreen = readXlsxThroughWorkerLimit((ws) => {
    ws.A512 = { t: "s", v: "late-a" };
    ws.B512 = { t: "s", v: "late-b" };
    ws["!ref"] = "A512:B512";
  });
  const emptyFirstView = buildSheetView(emptyFirstScreen);
  assert.deepEqual(emptyFirstView, {
    rows: [],
    columns: 0,
    startColumn: 0,
    truncated: true,
  });

  // 3. A1:A512 但仅 A512 有数据
  const declaredFromA1OnlyA512 = readXlsxThroughWorkerLimit((ws) => {
    ws.A512 = { t: "s", v: "only-512" };
    ws["!ref"] = "A1:A512";
  });
  assert.deepEqual(buildSheetView(declaredFromA1OnlyA512), {
    rows: [],
    columns: 0,
    startColumn: 0,
    truncated: true,
  });

  // 4. A1 + A500：刚好落在 500 行内，不截断
  const exact500 = readXlsxThroughWorkerLimit((ws) => {
    ws.A1 = { t: "s", v: "row-1" };
    ws.A500 = { t: "s", v: "row-500" };
    ws["!ref"] = "A1:A500";
  });
  const exact500View = buildSheetView(exact500);
  assert.equal(exact500View.truncated, false);
  assert.equal(exact500View.rows.length, 500);
  assert.equal(exact500View.rows[0][0], "row-1");
  assert.equal(exact500View.rows[499][0], "row-500");

  // 5. A1 + A501：超出 500 行，应标记截断且只输出 500 行
  const over500 = readXlsxThroughWorkerLimit((ws) => {
    ws.A1 = { t: "s", v: "row-1" };
    ws.A501 = { t: "s", v: "row-501" };
    ws["!ref"] = "A1:A501";
  });
  const over500View = buildSheetView(over500);
  assert.equal(over500View.truncated, true);
  assert.equal(over500View.rows.length, 500);

  // 6. A1 + AZ1：第 52 列超限，应标记截断且只输出 50 列
  const over50Cols = readXlsxThroughWorkerLimit((ws) => {
    ws.A1 = { t: "s", v: "col-1" };
    ws.AZ1 = { t: "s", v: "col-52" };
    ws["!ref"] = "A1:AZ1";
  });
  const over50ColsView = buildSheetView(over50Cols);
  assert.equal(over50ColsView.truncated, true);
  assert.equal(over50ColsView.columns, 50);
  assert.equal(over50ColsView.rows[0][0], "col-1");

  // 7. 完全空工作表：不截断
  const emptySheet = readXlsxThroughWorkerLimit(() => {});
  assert.deepEqual(buildSheetView(emptySheet), {
    rows: [],
    columns: 0,
    startColumn: 0,
    truncated: false,
  });

  // 8. 仅有 !fullref 而无 !ref 的工作表对象：应明确标记截断
  assert.deepEqual(buildSheetView({ "!fullref": "A512:B512" }), {
    rows: [],
    columns: 0,
    startColumn: 0,
    truncated: true,
  });
});

test("F16: SpreadsheetPreviewer explains when the first screen is empty due to truncation", async () => {
  const source = await readFile(
    new URL("../src/features/preview/SpreadsheetPreviewer.jsx", import.meta.url),
    "utf8",
  );
  assert.match(source, /首屏范围内没有可显示的单元格，工作表后面仍有内容未显示。/);
});
