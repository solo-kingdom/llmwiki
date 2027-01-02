import { extractBlueprintLinks } from "../engine/references.js";
import type { Store } from "../store/interfaces.js";
import { DEFAULT_SPACE_ID, type Document, type MirrorCategoryType } from "../store/types.js";
import { MIRROR_CATEGORY_KEYS } from "./categories.js";

const VALID_MIRROR_CATEGORY_SET = new Set<string>(MIRROR_CATEGORY_KEYS);

export interface SyncWikiBlueprintLinksResult {
  synced: boolean;
  matched_item_ids: string[];
  added: number;
  removed: number;
}

/**
 * Synchronize auto-derived mirror_links (target_type='wiki_document', relation='documented_by',
 * meta.note='auto:wikilink') for a Wiki document based on its [[blueprint:<category>/<slug>]] links.
 * Preserves manually created mirror_links untouched.
 */
export async function syncWikiDocumentBlueprintLinksFromContent(
  db: Store,
  doc: Pick<Document, "id" | "content" | "source_kind" | "space_id">,
  globalDb?: Store,
): Promise<SyncWikiBlueprintLinksResult> {
  if (!doc.id || doc.source_kind !== "wiki") {
    return { synced: false, matched_item_ids: [], added: 0, removed: 0 };
  }
  if (typeof db.syncWikiDocumentBlueprintLinks !== "function") {
    return { synced: false, matched_item_ids: [], added: 0, removed: 0 };
  }

  const spaceId = doc.space_id || db.spaceId || DEFAULT_SPACE_ID;
  const spaceLookupStore = globalDb ?? db;
  if (typeof spaceLookupStore.getSpace === "function") {
    const space = await spaceLookupStore.getSpace(spaceId).catch(() => null);
    if (space && !space.mirror_enabled) {
      return { synced: false, matched_item_ids: [], added: 0, removed: 0 };
    }
  }

  const parsedRefs = extractBlueprintLinks(doc.content ?? "");
  const uniquePairs = new Map<string, { category: MirrorCategoryType; slug: string }>();
  for (const ref of parsedRefs) {
    if (!VALID_MIRROR_CATEGORY_SET.has(ref.category)) continue;
    const key = `${ref.category}/${ref.slug}`;
    if (!uniquePairs.has(key)) {
      uniquePairs.set(key, { category: ref.category as MirrorCategoryType, slug: ref.slug });
    }
  }

  const matchedIds: string[] = [];
  if (uniquePairs.size > 0) {
    if (typeof db.getMirrorItemBySlug === "function") {
      for (const pair of uniquePairs.values()) {
        const item = await db.getMirrorItemBySlug(pair.category, pair.slug).catch(() => null);
        if (item && !item.deleted_at) {
          matchedIds.push(item.id);
        }
      }
    } else if (typeof db.listMirrorItems === "function") {
      const items = await db.listMirrorItems({}).catch(() => []);
      const byKey = new Map(items.map((item) => [`${item.category}/${item.slug.toLowerCase()}`, item.id]));
      for (const key of uniquePairs.keys()) {
        const id = byKey.get(key);
        if (id) matchedIds.push(id);
      }
    }
  }

  const res = await db.syncWikiDocumentBlueprintLinks(doc.id, matchedIds, {
    relation: "documented_by",
    note: "auto:wikilink",
  });
  return {
    synced: true,
    matched_item_ids: matchedIds,
    added: res.added,
    removed: res.removed,
  };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Rewrite `[[blueprint:<category>/<oldSlug>]]` and `[[mirror:<category>/<oldSlug>]]`
 * (including optional `|display` labels) to `<newSlug>` while preserving fenced code blocks
 * and inline code spans untouched.
 */
export function rewriteBlueprintSlugLinks(
  content: string,
  category: string,
  oldSlug: string,
  newSlug: string,
): { content: string; changed: boolean } {
  if (!content || !category || !oldSlug || !newSlug || oldSlug === newSlug) {
    return { content, changed: false };
  }
  const tokenRe = new RegExp(
    `(\\[\\[\\s*(?:blueprint|mirror):\\s*${escapeRegExp(category)}\\/)${escapeRegExp(oldSlug)}((?:#[^\\]|]*)?\\s*(?:\\|[^\\]]*)?\\]\\])`,
    "gi",
  );
  let changed = false;
  const lines = content.split(/\r?\n/);
  let fenceChar = "";
  let fenceLen = 0;

  const rewriteNonCodeSegment = (segment: string): string =>
    segment.replace(tokenRe, (_full, prefix: string, suffix: string) => {
      changed = true;
      return `${prefix}${newSlug}${suffix}`;
    });

  const rewrittenLines = lines.map((line) => {
    const trimmed = line.trimStart();
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fenceMatch) {
      const marker = fenceMatch[1]!;
      if (!fenceChar) {
        fenceChar = marker[0]!;
        fenceLen = marker.length;
      } else if (marker[0] === fenceChar && marker.length >= fenceLen && trimmed.slice(marker.length).trim() === "") {
        fenceChar = "";
        fenceLen = 0;
      }
      return line;
    }
    if (fenceChar) return line;
    // Preserve inline code spans (`...`) while rewriting outside them.
    return line
      .split(/(`[^`]*`)/g)
      .map((part, idx) => (idx % 2 === 1 ? part : rewriteNonCodeSegment(part)))
      .join("");
  });

  const joined = rewrittenLines.join("\n");
  return { content: changed ? joined : content, changed };
}
