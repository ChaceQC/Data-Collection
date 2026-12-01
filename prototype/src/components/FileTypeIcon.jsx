import {
  FileDoc,
  FileImage,
  FilePdf,
  FileText,
  FileVideo,
  FileXls,
  FolderSimple,
} from "@phosphor-icons/react";
import { getFileKind } from "../lib/fileTypes.js";

const ICON_BY_KIND = Object.freeze({
  doc: FileDoc,
  docx: FileDoc,
  pdf: FilePdf,
  xlsx: FileXls,
  image: FileImage,
  video: FileVideo,
  folder: FolderSimple,
  markdown: FileText,
  text: FileText,
  other: FileText,
});

export function resolveIconKind(kind, name = "") {
  if (kind === "folder") return "folder";
  if (kind && kind !== "file" && Object.hasOwn(ICON_BY_KIND, kind)) return kind;
  return getFileKind(name);
}

export function FileTypeIcon({ kind, name = "", size = 20, compact = false, className = "" }) {
  const resolvedKind = resolveIconKind(kind, name);
  const Icon = ICON_BY_KIND[resolvedKind] || FileText;
  const classes = [
    "file-type-icon",
    `file-type-icon-${resolvedKind}`,
    compact ? "file-type-icon-compact" : "",
    className,
  ].filter(Boolean).join(" ");

  return (
    <span className={classes} aria-hidden="true">
      <Icon size={size} weight={resolvedKind === "folder" ? "fill" : "duotone"} />
    </span>
  );
}
