import * as XLSX from "xlsx";
import { buildSheetView, MAX_ROWS, MAX_SHEETS } from "./xlsxPreviewModel.js";

function readOptions(extra = {}) {
  return {
    type: "array",
    cellDates: true,
    cellNF: true,
    cellHTML: false,
    bookVBA: false,
    bookFiles: false,
    WTF: false,
    ...extra,
  };
}

let sourceBuffer = null;
let sheetNames = [];

function loadSheet(index) {
  const workbook = XLSX.read(sourceBuffer, readOptions({ sheetRows: MAX_ROWS + 1 }));
  const name = sheetNames[index];
  return { name, ...buildSheetView(workbook.Sheets[name] || {}) };
}

self.onmessage = (event) => {
  try {
    if (event.data?.type === "load") {
      sourceBuffer = event.data.buffer;
      const metadata = XLSX.read(sourceBuffer, readOptions({ bookSheets: true, bookProps: false }));
      sheetNames = (metadata.SheetNames || []).slice(0, MAX_SHEETS);
      self.postMessage({
        type: "metadata",
        sheetNames,
        truncatedSheets: (metadata.SheetNames || []).length > MAX_SHEETS,
      });
      if (sheetNames.length) {
        self.postMessage({ type: "sheet", index: 0, requestId: event.data.requestId || 0, sheet: loadSheet(0) });
      }
      return;
    }
    if (event.data?.type === "load-sheet" && sourceBuffer && Number.isInteger(event.data.index)) {
      const index = event.data.index;
      if (index < 0 || index >= sheetNames.length) throw new Error("sheet index out of range");
      self.postMessage({ type: "sheet", index, requestId: event.data.requestId || 0, sheet: loadSheet(index) });
    }
  } catch {
    self.postMessage({ type: "error" });
  }
};
