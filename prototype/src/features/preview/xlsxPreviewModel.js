import * as XLSX from "xlsx";

export const MAX_SHEETS = 100;
export const MAX_ROWS = 500;
export const MAX_COLUMNS = 50;
export const MAX_TOTAL_CELLS = 25_000;

export function formatCell(cell) {
  if (!cell) return "";
  if (cell.f && cell.v === undefined) return `=${cell.f}`;
  if (cell.w !== undefined && cell.w !== null) return String(cell.w);
  if (cell.v instanceof Date) return cell.v.toLocaleString("zh-CN");
  if (cell.v === undefined || cell.v === null) return "";
  if (cell.t === "e") return "错误值";
  return String(cell.v);
}

export function buildSheetView(sheet) {
  const safeSheet = sheet || {};
  const fullRef = safeSheet["!fullref"] || safeSheet["!ref"];
  if (!fullRef) {
    return { rows: [], columns: 0, startColumn: 0, truncated: false };
  }
  if (!safeSheet["!ref"]) {
    return { rows: [], columns: 0, startColumn: 0, truncated: true };
  }

  const fullRange = XLSX.utils.decode_range(fullRef);
  const loadedRange = XLSX.utils.decode_range(safeSheet["!ref"]);

  const startRow = Math.max(0, loadedRange.s.r);
  const startColumn = Math.max(0, loadedRange.s.c);
  const loadedColumns = Math.max(0, loadedRange.e.c - startColumn + 1);
  const endColumn = Math.min(loadedRange.e.c, startColumn + MAX_COLUMNS - 1);
  const cellLimitedRows = Math.max(
    1,
    Math.floor(MAX_TOTAL_CELLS / Math.max(1, Math.min(loadedColumns, MAX_COLUMNS))),
  );
  const endRow = Math.min(loadedRange.e.r, startRow + MAX_ROWS - 1);
  const limitedEndRow = Math.min(endRow, startRow + cellLimitedRows - 1);

  const rows = [];
  let hasAnyLoadedCell = false;
  for (let rowIndex = startRow; rowIndex <= limitedEndRow; rowIndex += 1) {
    const row = [];
    for (let columnIndex = startColumn; columnIndex <= endColumn; columnIndex += 1) {
      const address = XLSX.utils.encode_cell({ r: rowIndex, c: columnIndex });
      const cell = safeSheet[address];
      if (cell !== undefined && cell.t !== "z") {
        hasAnyLoadedCell = true;
      }
      row.push(formatCell(cell));
    }
    rows.push(row);
  }

  const fullStartRow = Math.max(0, fullRange.s.r);
  const fullStartColumn = Math.max(0, fullRange.s.c);
  const fullRows = Math.max(0, fullRange.e.r - fullStartRow + 1);
  const fullColumns = Math.max(0, fullRange.e.c - fullStartColumn + 1);

  const truncated = fullRange.e.r > limitedEndRow
    || fullRange.e.c > endColumn
    || fullRange.s.r < startRow
    || fullRange.s.c < startColumn
    || fullRows > MAX_ROWS
    || fullColumns > MAX_COLUMNS
    || fullRows * fullColumns > MAX_TOTAL_CELLS;

  if (safeSheet["!fullref"] && !hasAnyLoadedCell && truncated) {
    return { rows: [], columns: 0, startColumn: 0, truncated: true };
  }

  return {
    rows,
    startColumn,
    columns: Math.max(0, endColumn - startColumn + 1),
    truncated,
  };
}
