import { getMetadataJSON, parseFrontmatter } from "../../engine/frontmatter.js";
import type { Document } from "../types.js";

/** Parse a JSON-encoded string array column safely. */
export function parseStringArrayJson(raw: string): string[] {
  if (!raw || raw === "[]") return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

/** Serialize a string array to JSON for DB storage. */
export function stringArrayJson(values: string[] | undefined): string {
  return values && values.length > 0 ? JSON.stringify(values) : "[]";
}

const FRONTMATTER_BLOCK_RE = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/;

/** Synchronize wiki-data metadata fields on a Document from its markdown frontmatter.
 * Supports clearing tags, metadata, and frontmatter-derived columns when removed from content. */
export function syncDocumentMetaFromContent(doc: Document): void {
  if (doc.source_kind !== "wiki") return;
  const content = doc.content ?? "";
  const hasFrontmatter = FRONTMATTER_BLOCK_RE.test(content);
  if (!hasFrontmatter) {
    // Frontmatter was absent or stripped: clear frontmatter-derived columns so DB doesn't retain stale values.
    doc.tags = [];
    doc.metadata = "{}";
    doc.confidence = "";
    doc.page_status = "";
    doc.experience_kind = "";
    doc.last_verified = "";
    doc.review_after = "";
    doc.archived_at = "";
    doc.archive_reason = "";
    doc.superseded_by = "";
    doc.aliases = [];
    doc.symptoms = [];
    return;
  }

  const fm = parseFrontmatter(content);
  if (fm.title) doc.title = fm.title;
  doc.date = fm.date || "";
  doc.tags = [...fm.tags];
  doc.metadata = getMetadataJSON(fm);

  doc.confidence = fm.confidence ?? "";
  doc.page_status = fm.status ?? "";
  doc.experience_kind = fm.kind ?? "";
  doc.last_verified = fm.last_verified ?? "";
  doc.review_after = "";
  doc.archived_at = fm.archived_at ?? "";
  doc.archive_reason = fm.archive_reason ?? "";
  doc.superseded_by = fm.superseded_by ?? "";
  doc.aliases = fm.aliases ?? [];
  doc.symptoms = fm.symptoms ?? [];
}

/** Return today's date in YYYY-MM-DD (UTC). */
export function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}
