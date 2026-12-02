import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import * as XLSX from "xlsx";
import { getPreviewDefinition } from "../src/features/preview/previewRegistry.js";
import {
  createPreviewNavigationAnchor,
  getAdjacentPreviewEntries,
  getPreviewActionCapabilities,
  getPreviewFailureActions,
  getPreviewStatusLabel,
  isNavigablePreviewEntry,
  resolveAdjacentPreviewEntries,
  resolvePreviewNavigationState,
} from "../src/features/preview/previewTypes.js";

test("registers every planned preview extension", () => {
  const extensions = [
    "md", "markdown", "txt", "js", "ts", "tsx", "py", "cpp", "rs", "json", "jsonl",
    "docx", "doc", "xlsx", "pdf", "png", "jpg", "jpeg", "webp", "gif", "bmp", "mp4", "webm",
  ];
  for (const extension of extensions) {
    const definition = getPreviewDefinition({ name: `sample.${extension}`, kind: "other" });
    assert.ok(definition, `missing registry entry for .${extension}`);
  }
});

test("does not register SVG or unknown containers as previewable", () => {
  assert.equal(getPreviewDefinition({ name: "diagram.svg", kind: "other" }), null);
  assert.equal(getPreviewDefinition({ name: "archive.zip", kind: "other" }), null);
});

test("keeps browser fallback distinct from format failures", () => {
  assert.equal(getPreviewStatusLabel("unsupported", { demoOnly: true }), "浏览器演示限制");
  assert.deepEqual(getPreviewFailureActions("missing"), ["reposition", "close"]);
  assert.deepEqual(getPreviewFailureActions("too-large"), ["open-default", "close"]);
  assert.deepEqual(getPreviewFailureActions("converter-missing"), ["open-default", "close"]);
  assert.deepEqual(getPreviewFailureActions("unsupported"), ["open-default", "reveal", "close"]);
  assert.deepEqual(getPreviewFailureActions("permission-denied"), ["retry", "open-default", "reveal", "close"]);
  assert.deepEqual(getPreviewFailureActions("cancelled"), ["retry", "open-default", "reveal", "close"]);
  assert.equal(getPreviewStatusLabel("timed-out"), "预览超时");
  assert.deepEqual(getPreviewFailureActions("timed-out"), ["retry", "open-default", "reveal", "close"]);
  assert.deepEqual(getPreviewFailureActions("parse-error"), ["retry", "open-default", "reveal", "close"]);
  assert.deepEqual(getPreviewFailureActions("parse-error", { isDirectoryEntry: true }), ["retry", "reveal", "close"]);
  assert.deepEqual(getPreviewFailureActions("unsupported", { demoOnly: true }), ["close"]);
});

test("limits directory-child preview actions to their real target capabilities", () => {
  assert.deepEqual(getPreviewActionCapabilities({
    id: "child-1",
    kind: "text",
    invalid: false,
    directoryId: "folder-1",
    relativePath: ["资料.txt"],
  }), {
    isIndexEntry: false,
    isDirectoryEntry: true,
    canUseFileActions: false,
    canReveal: true,
  });
  assert.deepEqual(getPreviewActionCapabilities({ id: "file-1", kind: "text", invalid: false }), {
    isIndexEntry: true,
    isDirectoryEntry: false,
    canUseFileActions: true,
    canReveal: true,
  });
});

test("calculates adjacent preview entries from the supplied visible snapshot", () => {
  const entries = [{ id: "first" }, { id: "current" }, { id: "last" }];
  assert.deepEqual(getAdjacentPreviewEntries(entries, "current"), {
    previous: entries[0],
    next: entries[2],
  });
  assert.deepEqual(getAdjacentPreviewEntries(entries, "unknown"), { previous: null, next: null });
});

test("resolves adjacent preview entries using a navigation anchor after the active entry leaves the visible list", () => {
  const entries = [
    { id: "folder-1", kind: "folder", invalid: false },
    { id: "a", kind: "markdown", invalid: false },
    { id: "invalid-1", kind: "text", invalid: true },
    { id: "b", kind: "docx", invalid: false },
    { id: "c", kind: "pdf", invalid: false },
    { id: "d", kind: "xlsx", invalid: false },
  ];
  assert.equal(isNavigablePreviewEntry(entries[0]), false);
  assert.equal(isNavigablePreviewEntry(entries[2]), false);
  assert.equal(isNavigablePreviewEntry(entries[1]), true);

  const anchor = createPreviewNavigationAnchor(entries, "b");
  assert.deepEqual(anchor, {
    entryId: "b",
    precedingIds: ["a"],
    followingIds: ["c", "d"],
  });

  const remaining = [entries[0], entries[1], entries[2], entries[4], entries[5]];
  assert.deepEqual(resolveAdjacentPreviewEntries(remaining, "b", anchor), {
    previous: entries[1],
    next: entries[4],
    inList: false,
  });

  // 紧邻的 c 也失效后，向后跳过 c 找到 d。
  const remainingWithoutC = [entries[1], { ...entries[4], invalid: true }, entries[5]];
  assert.deepEqual(resolveAdjacentPreviewEntries(remainingWithoutC, "b", anchor), {
    previous: entries[1],
    next: entries[5],
    inList: false,
  });

  // 无匹配锚点时不回退到无关列表项。
  assert.deepEqual(resolveAdjacentPreviewEntries(remaining, "b", null), {
    previous: null,
    next: null,
    inList: false,
  });

  // 组合状态保留离开列表时的原锚点，并在重新入列时刷新锚点。
  const initialState = resolvePreviewNavigationState(entries, "b", null);
  assert.equal(initialState.adjacent.inList, true);
  const detachedState = resolvePreviewNavigationState(remaining, "b", initialState.anchor);
  assert.deepEqual(detachedState.anchor, anchor);
  assert.deepEqual(detachedState.adjacent, {
    previous: entries[1],
    next: entries[4],
    inList: false,
  });
});

test("parses the safe workbook fixture without evaluating formulas", async () => {
  const bytes = await readFile(new URL("./fixtures/preview/示例工作簿.xlsx", import.meta.url));
  const workbook = XLSX.read(bytes, { type: "buffer", cellDates: true, cellHTML: false, bookVBA: false });
  assert.deepEqual(workbook.SheetNames, ["汇总", "备注"]);
  assert.equal(workbook.Sheets["汇总"].B2.v, 3);
  assert.equal(workbook.Sheets["汇总"].C2.t, "d");
  assert.equal(workbook.Sheets["汇总"].C3.v, "=SUM(B2:B2)");
});

test("rejects the intentionally corrupt workbook fixture", async () => {
  const bytes = await readFile(new URL("./fixtures/preview/损坏工作簿.xlsx", import.meta.url));
  assert.notDeepEqual(Array.from(bytes.subarray(0, 4)), [0x50, 0x4b, 0x03, 0x04]);
});
