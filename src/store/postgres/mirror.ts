import { createHash, randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import {
  MIRROR_CATEGORIES,
  ancestorMirrorFolderPaths,
  buildMirrorEmbeddingText,
  buildMirrorSearchText,
  computeMirrorContentHash,
  isMirrorAtlasCategory,
  normalizeMirrorFolderPath,
  normalizeMirrorSlug,
  normalizeMirrorStatus,
  parseMirrorCategory,
} from "../../mirror/categories.js";
import { validateMirrorAtlasPayload } from "../../mirror/flow_validator.js";
import { validateMirrorPayload } from "../../mirror/payload_schema.js";
import { rewriteBlueprintSlugLinks } from "../../mirror/wiki_sync.js";
import type { MirrorItemCreateInput, MirrorItemListFilter, MirrorItemUpdatePatch, MirrorStore } from "../interfaces.js";
import {
  DEFAULT_SPACE_ID,
  type DeleteMirrorFolderResult,
  type FolderDeleteMode,
  type MirrorCategoryOverview,
  type MirrorCategoryType,
  type MirrorEmbedding,
  type MirrorEmbeddingCandidate,
  type MirrorFolder,
  type MirrorFolderWithCounts,
  type MirrorItem,
  type MirrorItemStatusType,
  type MirrorItemSummary,
  type MirrorLink,
  type MirrorLinkTargetType,
  type MirrorLinkView,
  type MirrorOverview,
  type MirrorSearchHit,
  type MirrorSearchOptions,
  type MirrorTree,
  type MoveMirrorFolderResult,
  type ReverseMirrorLinkSummary,
} from "../types.js";
import { escapeLikePattern, extractSearchSnippet } from "./archives.js";
import { bumpSpaceDataRevisionTx } from "./lint_snapshots.js";
import { buildTokenGroupMatchSql, formatVector, tokenizeSearchQuery, vectorDistanceSql } from "./chunks.js";
import {
  buildCoverageTermTsqueries,
  buildSearchTsvectorText,
  buildTsqueryFromGroups,
} from "./fts_text.js";
import { NOW_TEXT, asNumber, asString, asUtcTimestamp, exec, queryOne, queryRows, withTransaction } from "./sql.js";

export class MirrorValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MirrorValidationError";
  }
}

export class MirrorNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MirrorNotFoundError";
  }
}

export class MirrorConflictError extends Error {
  constructor(
    message: string,
    public readonly conflicts?: string[],
  ) {
    super(message);
    this.name = "MirrorConflictError";
  }
}

function parseJsonArray(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.filter((v): v is string => typeof v === "string");
  if (typeof raw !== "string") return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.filter((v): v is string => typeof v === "string");
  } catch {
    // ignore malformed
  }
  return [];
}

function parseJsonRecord(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // ignore malformed
    }
  }
  return {};
}

function parentFolderOf(folderPath: string): string {
  const idx = folderPath.lastIndexOf("/");
  return idx < 0 ? "" : folderPath.slice(0, idx);
}

function buildMirrorSearchTsvInput(input: {
  title?: string;
  subtitle?: string;
  slug?: string;
  aliases?: string[];
  tags?: string[];
  plain?: string;
  search_text?: string;
}): string {
  return buildSearchTsvectorText(
    [
      input.title ?? "",
      input.subtitle ?? "",
      input.slug ?? "",
      ...(input.aliases ?? []),
      ...(input.tags ?? []),
      input.plain ?? "",
      input.search_text ?? "",
    ]
      .filter(Boolean)
      .join("\n"),
  );
}

const FOLDER_SELECT = `id, space_id, category, path, display_name, description, sort_order, created_at, updated_at`;

const ITEM_SUMMARY_SELECT = `
  id, space_id, category, folder_path, slug, title, subtitle, plain,
  aliases_json, source_ref, status, verified_at, tags_json, parent_flow_id,
  sort_order, version, created_at, updated_at`;

const ITEM_FULL_SELECT = `
  ${ITEM_SUMMARY_SELECT}, payload_json, markdown_body, deleted_at`;

function scanFolder(row: unknown[]): MirrorFolder {
  return {
    id: asString(row[0]),
    space_id: asString(row[1]),
    category: parseMirrorCategory(asString(row[2])),
    path: asString(row[3]),
    display_name: asString(row[4]),
    description: asString(row[5]),
    sort_order: asNumber(row[6]),
    created_at: asUtcTimestamp(row[7]),
    updated_at: asUtcTimestamp(row[8]),
  };
}

function scanItemSummary(row: unknown[]): MirrorItemSummary {
  const parentRaw = row[13];
  return {
    id: asString(row[0]),
    space_id: asString(row[1]),
    category: parseMirrorCategory(asString(row[2])),
    folder_path: asString(row[3]),
    slug: asString(row[4]),
    title: asString(row[5]),
    subtitle: asString(row[6]),
    plain: asString(row[7]),
    aliases: parseJsonArray(row[8]),
    source_ref: asString(row[9]),
    status: normalizeMirrorStatus(asString(row[10])),
    verified_at: asString(row[11]),
    tags: parseJsonArray(row[12]),
    parent_flow_id: parentRaw == null || asString(parentRaw) === "" ? null : asString(parentRaw),
    sort_order: asNumber(row[14]),
    version: asNumber(row[15]) || 1,
    created_at: asUtcTimestamp(row[16]),
    updated_at: asUtcTimestamp(row[17]),
  };
}

function scanItemFull(row: unknown[]): MirrorItem {
  const summary = scanItemSummary(row);
  const deleted = asString(row[20]);
  return {
    ...summary,
    payload: parseJsonRecord(row[18]),
    markdown_body: asString(row[19]),
    ...(deleted ? { deleted_at: asUtcTimestamp(deleted) } : {}),
  };
}

function scanLink(row: unknown[]): MirrorLink {
  const targetType = asString(row[3]);
  return {
    id: asString(row[0]),
    space_id: asString(row[1]),
    source_item_id: asString(row[2]),
    target_type:
      targetType === "wiki_document" || targetType === "archive_file" ? targetType : "mirror_item",
    target_id: asString(row[4]),
    relation: asString(row[5]) || "references",
    auto_derived: Boolean(row[6]),
    meta: parseJsonRecord(row[7]),
    created_at: asUtcTimestamp(row[8]),
  };
}

function wrapValidationError<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    if (err instanceof MirrorValidationError) throw err;
    throw new MirrorValidationError(err instanceof Error ? err.message : String(err));
  }
}

async function ensureAncestorsTx(
  client: PoolClient,
  spaceId: string,
  category: MirrorCategoryType,
  folderPath: string,
): Promise<void> {
  const ancestors = ancestorMirrorFolderPaths(folderPath);
  for (const anc of ancestors) {
    await client.query(
      `INSERT INTO mirror_folders (id, space_id, category, path, created_at, updated_at)
       VALUES ($1, $2, $3, $4, ${NOW_TEXT}, ${NOW_TEXT})
       ON CONFLICT (space_id, category, path) DO NOTHING`,
      [randomUUID(), spaceId, category, anc],
    );
  }
}

async function assertNoParentFlowCycle(
  pool: Pool | PoolClient,
  spaceId: string,
  itemId: string,
  expectedCategory: MirrorCategoryType,
  candidateParentId: string | null,
): Promise<void> {
  if (!candidateParentId) return;
  if (!isMirrorAtlasCategory(expectedCategory)) {
    throw new MirrorValidationError(`parent_flow_id is only supported for architecture or flows items`);
  }
  if (candidateParentId === itemId) {
    throw new MirrorValidationError("atlas item cannot be its own parent");
  }
  const visited = new Set<string>([itemId]);
  let cursor: string | null = candidateParentId;
  let depth = 0;
  while (cursor && depth < 16) {
    if (visited.has(cursor)) {
      throw new MirrorValidationError("parent_flow_id introduces a cycle");
    }
    visited.add(cursor);
    const row: unknown[] | null = await queryOne<unknown[]>(
      pool,
      `SELECT category, parent_flow_id FROM mirror_items WHERE id = $1 AND space_id = $2 AND deleted_at = ''`,
      [cursor, spaceId],
    );
    if (!row) {
      throw new MirrorValidationError(`parent_flow_id not found: ${cursor}`);
    }
    if (asString(row[0]) !== expectedCategory) {
      throw new MirrorValidationError(`parent_flow_id must reference an item in category "${expectedCategory}"`);
    }
    const nextParent: string | null = row[1] == null || asString(row[1]) === "" ? null : asString(row[1]);
    cursor = nextParent;
    depth += 1;
  }
}

export function mirrorRepo(pool: Pool, spaceIdOrIds: string | string[] = DEFAULT_SPACE_ID): Required<MirrorStore> {
  const spaceIds = Array.isArray(spaceIdOrIds)
    ? [...new Set(spaceIdOrIds.map((s) => s.trim()).filter(Boolean))]
    : [spaceIdOrIds.trim() || DEFAULT_SPACE_ID];
  const primarySpaceId = spaceIds[0] ?? DEFAULT_SPACE_ID;

  const listMirrorFolders = async (category?: MirrorCategoryType): Promise<MirrorFolderWithCounts[]> => {
    const args: unknown[] = [primarySpaceId];
    let where = `WHERE space_id = $1`;
    if (category) {
      const cleanCat = wrapValidationError(() => parseMirrorCategory(category));
      args.push(cleanCat);
      where += ` AND category = $${args.length}`;
    }
    const folderRows = await queryRows<unknown[]>(
      pool,
      `SELECT ${FOLDER_SELECT} FROM mirror_folders ${where} ORDER BY category ASC, sort_order ASC, path ASC`,
      args,
    );
    const folders = folderRows.map(scanFolder);

    const itemCountArgs: unknown[] = [primarySpaceId];
    let itemWhere = `WHERE space_id = $1 AND deleted_at = ''`;
    if (category) {
      itemCountArgs.push(wrapValidationError(() => parseMirrorCategory(category)));
      itemWhere += ` AND category = $${itemCountArgs.length}`;
    }
    const itemRows = await queryRows<unknown[]>(
      pool,
      `SELECT category, folder_path, COUNT(*)::int FROM mirror_items ${itemWhere} GROUP BY category, folder_path`,
      itemCountArgs,
    );
    const directMap = new Map<string, number>();
    const totalMap = new Map<string, number>();
    for (const r of itemRows) {
      const cat = asString(r[0]);
      const fp = asString(r[1]);
      const cnt = asNumber(r[2]);
      if (!fp) continue;
      const key = `${cat}|${fp}`;
      directMap.set(key, (directMap.get(key) ?? 0) + cnt);
      for (const anc of ancestorMirrorFolderPaths(fp)) {
        const aKey = `${cat}|${anc}`;
        totalMap.set(aKey, (totalMap.get(aKey) ?? 0) + cnt);
      }
    }

    return folders.map((f) => {
      const key = `${f.category}|${f.path}`;
      return {
        ...f,
        direct_count: directMap.get(key) ?? 0,
        total_count: totalMap.get(key) ?? 0,
      };
    });
  };

  const listMirrorItems = async (filter: MirrorItemListFilter = {}): Promise<MirrorItemSummary[]> => {
    const args: unknown[] = [primarySpaceId];
    const clauses: string[] = [`space_id = $1`, `deleted_at = ''`];
    if (filter.category) {
      args.push(wrapValidationError(() => parseMirrorCategory(filter.category!)));
      clauses.push(`category = $${args.length}`);
    }
    if (filter.folder_path !== undefined) {
      const norm = wrapValidationError(() => normalizeMirrorFolderPath(filter.folder_path!));
      if (filter.recursive && norm) {
        args.push(norm);
        const eqIdx = args.length;
        args.push(`${escapeLikePattern(norm)}/%`);
        clauses.push(`(folder_path = $${eqIdx} OR folder_path LIKE $${args.length} ESCAPE '\\')`);
      } else {
        args.push(norm);
        clauses.push(`folder_path = $${args.length}`);
      }
    }
    if (filter.status) {
      args.push(wrapValidationError(() => normalizeMirrorStatus(filter.status)));
      clauses.push(`status = $${args.length}`);
    }
    if (filter.parent_flow_id !== undefined) {
      if (filter.parent_flow_id === null || filter.parent_flow_id === "") {
        clauses.push(`parent_flow_id IS NULL`);
      } else {
        args.push(filter.parent_flow_id);
        clauses.push(`parent_flow_id = $${args.length}`);
      }
    }
    if (filter.tag?.trim()) {
      args.push(`%"${escapeLikePattern(filter.tag.trim())}"%`);
      clauses.push(`tags_json LIKE $${args.length} ESCAPE '\\'`);
    }

    let limitSql = "";
    if (filter.limit && filter.limit > 0) {
      args.push(Math.min(filter.limit, 500));
      limitSql += ` LIMIT $${args.length}`;
    }
    if (filter.offset && filter.offset > 0) {
      args.push(filter.offset);
      limitSql += ` OFFSET $${args.length}`;
    }

    const rows = await queryRows<unknown[]>(
      pool,
      `SELECT ${ITEM_SUMMARY_SELECT} FROM mirror_items
       WHERE ${clauses.join(" AND ")}
       ORDER BY sort_order ASC, title ASC, created_at ASC${limitSql}`,
      args,
    );
    return rows.map(scanItemSummary);
  };

  return {
    async getMirrorOverview(): Promise<MirrorOverview> {
      const countsRows = await queryRows<unknown[]>(
        pool,
        `SELECT category, status, COUNT(*)::int
         FROM mirror_items
         WHERE space_id = $1 AND deleted_at = ''
         GROUP BY category, status`,
        [primarySpaceId],
      );
      const countMap = new Map<string, { total: number; verified: number; draft: number; deprecated: number }>();
      let totalItems = 0;
      let verifiedItems = 0;
      for (const r of countsRows) {
        const cat = asString(r[0]);
        const st = asString(r[1]);
        const cnt = asNumber(r[2]);
        const entry = countMap.get(cat) ?? { total: 0, verified: 0, draft: 0, deprecated: 0 };
        entry.total += cnt;
        if (st === "verified") {
          entry.verified += cnt;
          verifiedItems += cnt;
        } else if (st === "deprecated") {
          entry.deprecated += cnt;
        } else {
          entry.draft += cnt;
        }
        countMap.set(cat, entry);
        totalItems += cnt;
      }

      const categories: MirrorCategoryOverview[] = MIRROR_CATEGORIES.map((meta) => {
        const stats = countMap.get(meta.key) ?? { total: 0, verified: 0, draft: 0, deprecated: 0 };
        return {
          category: meta.key,
          group: meta.group,
          label: meta.label,
          description: meta.description,
          ...stats,
        };
      });

      const topCanvasRows = await queryRows<unknown[]>(
        pool,
        `SELECT ${ITEM_SUMMARY_SELECT} FROM mirror_items
         WHERE space_id = $1 AND category = 'canvas' AND deleted_at = ''
         ORDER BY sort_order ASC, updated_at DESC
         LIMIT 12`,
        [primarySpaceId],
      );
      const topArchRows = await queryRows<unknown[]>(
        pool,
        `SELECT ${ITEM_SUMMARY_SELECT} FROM mirror_items
         WHERE space_id = $1 AND category = 'architecture' AND parent_flow_id IS NULL AND deleted_at = ''
         ORDER BY sort_order ASC, updated_at DESC
         LIMIT 12`,
        [primarySpaceId],
      );
      const topFlowRows = await queryRows<unknown[]>(
        pool,
        `SELECT ${ITEM_SUMMARY_SELECT} FROM mirror_items
         WHERE space_id = $1 AND category = 'flows' AND parent_flow_id IS NULL AND deleted_at = ''
         ORDER BY sort_order ASC, updated_at DESC
         LIMIT 12`,
        [primarySpaceId],
      );
      const recentRows = await queryRows<unknown[]>(
        pool,
        `SELECT ${ITEM_SUMMARY_SELECT} FROM mirror_items
         WHERE space_id = $1 AND deleted_at = ''
         ORDER BY updated_at DESC
         LIMIT 12`,
        [primarySpaceId],
      );

      return {
        space_id: primarySpaceId,
        total_items: totalItems,
        verified_items: verifiedItems,
        categories,
        top_canvases: topCanvasRows.map(scanItemSummary),
        top_architectures: topArchRows.map(scanItemSummary),
        top_flows: topFlowRows.map(scanItemSummary),
        recent_items: recentRows.map(scanItemSummary),
      };
    },

    async getMirrorTree(): Promise<MirrorTree> {
      const [folders, items] = await Promise.all([listMirrorFolders(), listMirrorItems()]);
      return {
        space_id: primarySpaceId,
        folders,
        items,
      };
    },

    listMirrorFolders,

    async createMirrorFolder(
      category: MirrorCategoryType,
      rawPath: string,
      displayName = "",
      description = "",
      existOk = false,
    ): Promise<MirrorFolder> {
      const cleanCat = wrapValidationError(() => parseMirrorCategory(category));
      const normPath = wrapValidationError(() => normalizeMirrorFolderPath(rawPath));
      if (!normPath) throw new MirrorValidationError("folder path cannot be empty");

      return withTransaction(pool, async (client) => {
        const existing = await queryOne<unknown[]>(
          client,
          `SELECT ${FOLDER_SELECT} FROM mirror_folders WHERE space_id = $1 AND category = $2 AND path = $3`,
          [primarySpaceId, cleanCat, normPath],
        );
        if (existing) {
          if (existOk) return scanFolder(existing);
          throw new MirrorConflictError(`mirror folder already exists: ${cleanCat}/${normPath}`);
        }
        const parent = parentFolderOf(normPath);
        if (parent) {
          await ensureAncestorsTx(client, primarySpaceId, cleanCat, parent);
        }
        const row = await queryOne<unknown[]>(
          client,
          `INSERT INTO mirror_folders (id, space_id, category, path, display_name, description, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, ${NOW_TEXT}, ${NOW_TEXT})
           RETURNING ${FOLDER_SELECT}`,
          [randomUUID(), primarySpaceId, cleanCat, normPath, displayName.trim(), description.trim()],
        );
        if (!row) throw new Error("failed to create mirror folder");
        await bumpSpaceDataRevisionTx(client, primarySpaceId);
        return scanFolder(row);
      });
    },

    async updateMirrorFolder(
      category: MirrorCategoryType,
      rawPath: string,
      patch: { display_name?: string; description?: string; sort_order?: number },
    ): Promise<MirrorFolder | null> {
      const cleanCat = wrapValidationError(() => parseMirrorCategory(category));
      const normPath = wrapValidationError(() => normalizeMirrorFolderPath(rawPath));
      if (!normPath) throw new MirrorValidationError("folder path cannot be empty");
      const sets: string[] = [];
      const args: unknown[] = [];
      const push = (col: string, val: unknown) => {
        args.push(val);
        sets.push(`${col} = $${args.length}`);
      };
      if (patch.display_name !== undefined) push("display_name", patch.display_name.trim());
      if (patch.description !== undefined) push("description", patch.description.trim());
      if (patch.sort_order !== undefined) push("sort_order", patch.sort_order);
      if (sets.length === 0) {
        const row = await queryOne<unknown[]>(
          pool,
          `SELECT ${FOLDER_SELECT} FROM mirror_folders WHERE space_id = $1 AND category = $2 AND path = $3`,
          [primarySpaceId, cleanCat, normPath],
        );
        return row ? scanFolder(row) : null;
      }
      sets.push(`updated_at = ${NOW_TEXT}`);
      args.push(primarySpaceId, cleanCat, normPath);
      const row = await queryOne<unknown[]>(
        pool,
        `UPDATE mirror_folders SET ${sets.join(", ")}
         WHERE space_id = $${args.length - 2} AND category = $${args.length - 1} AND path = $${args.length}
         RETURNING ${FOLDER_SELECT}`,
        args,
      );
      if (row) {
        await bumpSpaceDataRevisionTx(pool, primarySpaceId);
      }
      return row ? scanFolder(row) : null;
    },

    async moveMirrorFolder(
      category: MirrorCategoryType,
      rawFrom: string,
      rawTo: string,
      onConflict: "error" | "merge" = "error",
    ): Promise<MoveMirrorFolderResult> {
      const cleanCat = wrapValidationError(() => parseMirrorCategory(category));
      const fromPath = wrapValidationError(() => normalizeMirrorFolderPath(rawFrom));
      const toPath = wrapValidationError(() => normalizeMirrorFolderPath(rawTo));
      if (!fromPath || !toPath) throw new MirrorValidationError("from and to folder paths are required");
      if (fromPath === toPath) {
        return { category: cleanCat, from: fromPath, to: toPath, folders_moved: 0, items_moved: 0 };
      }
      if (toPath.startsWith(`${fromPath}/`)) {
        throw new MirrorValidationError("cannot move a folder into itself");
      }

      return withTransaction(pool, async (client) => {
        const srcRows = await queryRows<unknown[]>(
          client,
          `SELECT ${FOLDER_SELECT} FROM mirror_folders
           WHERE space_id = $1 AND category = $2 AND (path = $3 OR path LIKE $4 ESCAPE '\\')
           ORDER BY path ASC`,
          [primarySpaceId, cleanCat, fromPath, `${escapeLikePattern(fromPath)}/%`],
        );
        if (srcRows.length === 0) {
          throw new MirrorNotFoundError(`mirror folder not found: ${cleanCat}/${fromPath}`);
        }
        const parent = parentFolderOf(toPath);
        if (parent) {
          await ensureAncestorsTx(client, primarySpaceId, cleanCat, parent);
        }

        let foldersMoved = 0;
        for (const r of srcRows) {
          const oldPath = asString(r[3]);
          const suffix = oldPath.slice(fromPath.length);
          const nextPath = `${toPath}${suffix}`;
          const existingTarget = await queryOne<unknown[]>(
            client,
            `SELECT id FROM mirror_folders WHERE space_id = $1 AND category = $2 AND path = $3`,
            [primarySpaceId, cleanCat, nextPath],
          );
          if (existingTarget) {
            if (onConflict !== "merge") {
              throw new MirrorConflictError(`target folder already exists: ${cleanCat}/${nextPath}`);
            }
            await client.query(`DELETE FROM mirror_folders WHERE id = $1`, [asString(r[0])]);
          } else {
            await client.query(
              `UPDATE mirror_folders SET path = $1, updated_at = ${NOW_TEXT} WHERE id = $2`,
              [nextPath, asString(r[0])],
            );
            foldersMoved += 1;
          }
        }

        const itemRows = await queryRows<unknown[]>(
          client,
          `SELECT id, folder_path FROM mirror_items
           WHERE space_id = $1 AND category = $2 AND deleted_at = ''
             AND (folder_path = $3 OR folder_path LIKE $4 ESCAPE '\\')`,
          [primarySpaceId, cleanCat, fromPath, `${escapeLikePattern(fromPath)}/%`],
        );
        for (const ir of itemRows) {
          const oldFp = asString(ir[1]);
          const nextFp = `${toPath}${oldFp.slice(fromPath.length)}`;
          await client.query(
            `UPDATE mirror_items SET folder_path = $1, updated_at = ${NOW_TEXT} WHERE id = $2`,
            [nextFp, asString(ir[0])],
          );
        }

        await bumpSpaceDataRevisionTx(client, primarySpaceId);
        return {
          category: cleanCat,
          from: fromPath,
          to: toPath,
          folders_moved: foldersMoved,
          items_moved: itemRows.length,
        };
      });
    },

    async deleteMirrorFolder(
      category: MirrorCategoryType,
      rawPath: string,
      mode: FolderDeleteMode = "empty",
    ): Promise<DeleteMirrorFolderResult> {
      const cleanCat = wrapValidationError(() => parseMirrorCategory(category));
      const normPath = wrapValidationError(() => normalizeMirrorFolderPath(rawPath));
      if (!normPath) throw new MirrorValidationError("cannot delete fixed top-level category");

      return withTransaction(pool, async (client) => {
        const exists = await queryOne<unknown[]>(
          client,
          `SELECT id FROM mirror_folders WHERE space_id = $1 AND category = $2 AND path = $3`,
          [primarySpaceId, cleanCat, normPath],
        );
        if (!exists) {
          throw new MirrorNotFoundError(`mirror folder not found: ${cleanCat}/${normPath}`);
        }
        const likePattern = `${escapeLikePattern(normPath)}/%`;
        const itemCountRow = await queryOne<unknown[]>(
          client,
          `SELECT COUNT(*)::int FROM mirror_items
           WHERE space_id = $1 AND category = $2 AND deleted_at = ''
             AND (folder_path = $3 OR folder_path LIKE $4 ESCAPE '\\')`,
          [primarySpaceId, cleanCat, normPath, likePattern],
        );
        const itemCount = asNumber(itemCountRow?.[0]);

        if (itemCount > 0 && mode === "empty") {
          throw new MirrorConflictError(`folder ${cleanCat}/${normPath} is not empty (${itemCount} items)`);
        }

        let itemsAffected = 0;
        if (itemCount > 0) {
          if (mode === "move_to_parent") {
            const parent = parentFolderOf(normPath);
            const res = await client.query(
              `UPDATE mirror_items SET folder_path = $1, updated_at = ${NOW_TEXT}
               WHERE space_id = $2 AND category = $3 AND deleted_at = ''
                 AND (folder_path = $4 OR folder_path LIKE $5 ESCAPE '\\')`,
              [parent, primarySpaceId, cleanCat, normPath, likePattern],
            );
            itemsAffected = res.rowCount ?? 0;
          } else {
            const res = await client.query(
              `UPDATE mirror_items SET deleted_at = ${NOW_TEXT}, updated_at = ${NOW_TEXT}
               WHERE space_id = $1 AND category = $2 AND deleted_at = ''
                 AND (folder_path = $3 OR folder_path LIKE $4 ESCAPE '\\')`,
              [primarySpaceId, cleanCat, normPath, likePattern],
            );
            itemsAffected = res.rowCount ?? 0;
          }
        }

        const delRes = await client.query(
          `DELETE FROM mirror_folders
           WHERE space_id = $1 AND category = $2 AND (path = $3 OR path LIKE $4 ESCAPE '\\')`,
          [primarySpaceId, cleanCat, normPath, likePattern],
        );
        await bumpSpaceDataRevisionTx(client, primarySpaceId);

        return {
          category: cleanCat,
          path: normPath,
          folders_deleted: delRes.rowCount ?? 0,
          items_affected: itemsAffected,
        };
      });
    },

    listMirrorItems,

    async getMirrorItem(id: string): Promise<MirrorItem | null> {
      const row = await queryOne<unknown[]>(
        pool,
        `SELECT ${ITEM_FULL_SELECT} FROM mirror_items WHERE id = $1 AND space_id = $2 AND deleted_at = ''`,
        [id, primarySpaceId],
      );
      return row ? scanItemFull(row) : null;
    },

    async getMirrorItemBySlug(category: MirrorCategoryType, slug: string): Promise<MirrorItem | null> {
      const cleanCat = wrapValidationError(() => parseMirrorCategory(category));
      const cleanSlug = wrapValidationError(() => normalizeMirrorSlug(slug));
      const row = await queryOne<unknown[]>(
        pool,
        `SELECT ${ITEM_FULL_SELECT} FROM mirror_items
         WHERE space_id = $1 AND category = $2 AND slug = $3 AND deleted_at = ''`,
        [primarySpaceId, cleanCat, cleanSlug],
      );
      return row ? scanItemFull(row) : null;
    },

    async batchGetMirrorItems(ids: string[]): Promise<MirrorItem[]> {
      const cleanIds = [...new Set(ids.map((s) => s.trim()).filter(Boolean))];
      if (cleanIds.length === 0) return [];
      const rows = await queryRows<unknown[]>(
        pool,
        `SELECT ${ITEM_FULL_SELECT} FROM mirror_items
         WHERE space_id = $1 AND id = ANY($2::text[]) AND deleted_at = ''`,
        [primarySpaceId, cleanIds],
      );
      return rows.map(scanItemFull);
    },

    async createMirrorItem(input: MirrorItemCreateInput): Promise<MirrorItem> {
      const category = wrapValidationError(() => parseMirrorCategory(input.category));
      const slug = wrapValidationError(() => normalizeMirrorSlug(input.slug));
      const title = input.title.trim();
      if (!title) throw new MirrorValidationError("title is required");
      const folderPath = wrapValidationError(() => normalizeMirrorFolderPath(input.folder_path ?? ""));
      const status = wrapValidationError(() => normalizeMirrorStatus(input.status));
      const validatedPayload = wrapValidationError(() => validateMirrorPayload(category, input.payload ?? {}));
      if (isMirrorAtlasCategory(category)) {
        const atlasCheck = validateMirrorAtlasPayload(category, validatedPayload, input.markdown_body ?? "");
        if (!atlasCheck.valid) {
          const first = atlasCheck.errors[0];
          throw new MirrorValidationError(
            first ? `[${first.code}] ${first.message}` : `invalid ${category} diagram payload`,
          );
        }
      }
      const aliases = (input.aliases ?? []).map((s) => s.trim()).filter(Boolean);
      const tags = [...new Set((input.tags ?? []).map((s) => s.trim()).filter(Boolean))];
      const parentFlowId = isMirrorAtlasCategory(category) ? input.parent_flow_id?.trim() || null : null;
      const id = input.id?.trim() || randomUUID();

      const cleanSubtitle = (input.subtitle ?? "").trim();
      const cleanPlain = (input.plain ?? "").trim();
      const searchText = buildMirrorSearchText({
        slug,
        title,
        subtitle: cleanSubtitle,
        plain: cleanPlain,
        aliases,
        source_ref: input.source_ref,
        tags,
        payload: validatedPayload,
        markdown_body: input.markdown_body,
      });
      const embedText = buildMirrorEmbeddingText({
        category,
        slug,
        title,
        subtitle: cleanSubtitle,
        plain: cleanPlain,
        aliases,
        tags,
        search_text: searchText,
      });
      const embedContentHash = computeMirrorContentHash(embedText);
      const searchTsvInput = buildMirrorSearchTsvInput({
        title,
        subtitle: cleanSubtitle,
        slug,
        aliases,
        tags,
        plain: cleanPlain,
        search_text: searchText,
      });

      return withTransaction(pool, async (client) => {
        const dup = await queryOne<unknown[]>(
          client,
          `SELECT id FROM mirror_items WHERE space_id = $1 AND category = $2 AND slug = $3 AND deleted_at = ''`,
          [primarySpaceId, category, slug],
        );
        if (dup) {
          throw new MirrorConflictError(`mirror item already exists: ${category}/${slug}`);
        }
        if (parentFlowId) {
          await assertNoParentFlowCycle(client, primarySpaceId, id, category, parentFlowId);
        }
        if (folderPath) {
          await ensureAncestorsTx(client, primarySpaceId, category, folderPath);
        }
        const row = await queryOne<unknown[]>(
          client,
          `INSERT INTO mirror_items (
            id, space_id, category, folder_path, slug, title, subtitle, plain,
            aliases_json, source_ref, status, verified_at, tags_json, parent_flow_id,
            sort_order, payload_json, markdown_body, search_text, embed_content_hash, search_tsv,
            version, created_at, updated_at
          ) VALUES (
            $1, $2, $3, $4, $5, $6, $7, $8,
            $9, $10, $11, $12, $13, $14,
            $15, $16::jsonb, $17, $18, $19, to_tsvector('simple', $20),
            1, ${NOW_TEXT}, ${NOW_TEXT}
          )
          RETURNING ${ITEM_FULL_SELECT}`,
          [
            id,
            primarySpaceId,
            category,
            folderPath,
            slug,
            title,
            cleanSubtitle,
            cleanPlain,
            JSON.stringify(aliases),
            (input.source_ref ?? "").trim(),
            status,
            (input.verified_at ?? "").trim(),
            JSON.stringify(tags),
            parentFlowId,
            input.sort_order ?? 0,
            JSON.stringify(validatedPayload),
            input.markdown_body ?? "",
            searchText,
            embedContentHash,
            searchTsvInput,
          ],
        );
        if (!row) throw new Error("failed to create mirror item");
        await bumpSpaceDataRevisionTx(client, primarySpaceId);
        return scanItemFull(row);
      });
    },

    async updateMirrorItem(id: string, patch: MirrorItemUpdatePatch): Promise<MirrorItem | null> {
      return withTransaction(pool, async (client) => {
        const existingRow = await queryOne<unknown[]>(
          client,
          `SELECT ${ITEM_FULL_SELECT} FROM mirror_items WHERE id = $1 AND space_id = $2 AND deleted_at = '' FOR UPDATE`,
          [id, primarySpaceId],
        );
        if (!existingRow) return null;
        const existing = scanItemFull(existingRow);

        if (patch.expected_version !== undefined && patch.expected_version !== existing.version) {
          throw new MirrorConflictError(
            `version conflict: expected ${patch.expected_version}, current is ${existing.version}`,
          );
        }

        const nextSlug =
          patch.slug !== undefined ? wrapValidationError(() => normalizeMirrorSlug(patch.slug!)) : existing.slug;
        if (nextSlug !== existing.slug) {
          const dup = await queryOne<unknown[]>(
            client,
            `SELECT id FROM mirror_items
             WHERE space_id = $1 AND category = $2 AND slug = $3 AND id <> $4 AND deleted_at = ''`,
            [primarySpaceId, existing.category, nextSlug, id],
          );
          if (dup) {
            throw new MirrorConflictError(`mirror slug already exists: ${existing.category}/${nextSlug}`);
          }
        }

        const nextTitle = patch.title !== undefined ? patch.title.trim() : existing.title;
        if (!nextTitle) throw new MirrorValidationError("title cannot be empty");
        const nextFolderPath =
          patch.folder_path !== undefined
            ? wrapValidationError(() => normalizeMirrorFolderPath(patch.folder_path!))
            : existing.folder_path;
        const nextStatus: MirrorItemStatusType =
          patch.status !== undefined
            ? wrapValidationError(() => normalizeMirrorStatus(patch.status))
            : existing.status;
        const nextSubtitle = patch.subtitle !== undefined ? patch.subtitle.trim() : existing.subtitle;
        const nextPlain = patch.plain !== undefined ? patch.plain.trim() : existing.plain;
        const nextAliases =
          patch.aliases !== undefined
            ? patch.aliases.map((s) => s.trim()).filter(Boolean)
            : existing.aliases;
        const nextSourceRef = patch.source_ref !== undefined ? patch.source_ref.trim() : existing.source_ref;
        const nextVerifiedAt = patch.verified_at !== undefined ? patch.verified_at.trim() : existing.verified_at;
        const nextTags =
          patch.tags !== undefined
            ? [...new Set(patch.tags.map((s) => s.trim()).filter(Boolean))]
            : existing.tags;
        const nextParentFlowId = isMirrorAtlasCategory(existing.category)
          ? patch.parent_flow_id !== undefined
            ? patch.parent_flow_id?.trim() || null
            : existing.parent_flow_id
          : null;
        const nextSortOrder = patch.sort_order !== undefined ? patch.sort_order : existing.sort_order;
        const nextPayload =
          patch.payload !== undefined
            ? wrapValidationError(() => validateMirrorPayload(existing.category, patch.payload))
            : existing.payload;
        const nextMarkdown = patch.markdown_body !== undefined ? patch.markdown_body : existing.markdown_body;
        if (isMirrorAtlasCategory(existing.category) && patch.payload !== undefined) {
          const atlasCheck = validateMirrorAtlasPayload(existing.category, nextPayload, nextMarkdown);
          if (!atlasCheck.valid) {
            const first = atlasCheck.errors[0];
            throw new MirrorValidationError(
              first ? `[${first.code}] ${first.message}` : `invalid ${existing.category} diagram payload`,
            );
          }
        }

        if (nextParentFlowId && nextParentFlowId !== existing.parent_flow_id) {
          await assertNoParentFlowCycle(client, primarySpaceId, id, existing.category, nextParentFlowId);
        }
        if (nextFolderPath) {
          await ensureAncestorsTx(client, primarySpaceId, existing.category, nextFolderPath);
        }

        const searchText = buildMirrorSearchText({
          slug: nextSlug,
          title: nextTitle,
          subtitle: nextSubtitle,
          plain: nextPlain,
          aliases: nextAliases,
          source_ref: nextSourceRef,
          tags: nextTags,
          payload: nextPayload,
          markdown_body: nextMarkdown,
        });
        const embedText = buildMirrorEmbeddingText({
          category: existing.category,
          slug: nextSlug,
          title: nextTitle,
          subtitle: nextSubtitle,
          plain: nextPlain,
          aliases: nextAliases,
          tags: nextTags,
          search_text: searchText,
        });
        const embedContentHash = computeMirrorContentHash(embedText);
        const searchTsvInput = buildMirrorSearchTsvInput({
          title: nextTitle,
          subtitle: nextSubtitle,
          slug: nextSlug,
          aliases: nextAliases,
          tags: nextTags,
          plain: nextPlain,
          search_text: searchText,
        });

        const row = await queryOne<unknown[]>(
          client,
          `UPDATE mirror_items SET
            folder_path = $1,
            slug = $2,
            title = $3,
            subtitle = $4,
            plain = $5,
            aliases_json = $6,
            source_ref = $7,
            status = $8,
            verified_at = $9,
            tags_json = $10,
            parent_flow_id = $11,
            sort_order = $12,
            payload_json = $13::jsonb,
            markdown_body = $14,
            search_text = $15,
            embed_content_hash = $16,
            search_tsv = to_tsvector('simple', $17),
            version = version + 1,
            updated_at = ${NOW_TEXT}
          WHERE id = $18 AND space_id = $19 AND deleted_at = ''
          RETURNING ${ITEM_FULL_SELECT}`,
          [
            nextFolderPath,
            nextSlug,
            nextTitle,
            nextSubtitle,
            nextPlain,
            JSON.stringify(nextAliases),
            nextSourceRef,
            nextStatus,
            nextVerifiedAt,
            JSON.stringify(nextTags),
            nextParentFlowId,
            nextSortOrder,
            JSON.stringify(nextPayload),
            nextMarkdown,
            searchText,
            embedContentHash,
            searchTsvInput,
            id,
            primarySpaceId,
          ],
        );
        if (row && nextSlug !== existing.slug) {
          const pattern = `%${escapeLikePattern(`${existing.category}/${existing.slug}`)}%`;
          const candidateDocs = await queryRows<[string, string]>(
            client,
            `SELECT id, COALESCE(content, '') FROM documents
             WHERE space_id = $1 AND source_kind = 'wiki'
               AND COALESCE(deleted_at, '') = '' AND COALESCE(archived_at, '') = ''
               AND content ILIKE $2 ESCAPE '\\'`,
            [primarySpaceId, pattern],
          );
          for (const docRow of candidateDocs) {
            const docId = asString(docRow[0]);
            const oldContent = asString(docRow[1]);
            const rewritten = rewriteBlueprintSlugLinks(oldContent, existing.category, existing.slug, nextSlug);
            if (!rewritten.changed) continue;
            const nextHash = createHash("sha256").update(rewritten.content, "utf8").digest("hex");
            await client.query(
              `UPDATE documents
               SET content = $2, content_hash = $3, version = version + 1, updated_at = ${NOW_TEXT}
               WHERE id = $1 AND space_id = $4`,
              [docId, rewritten.content, nextHash, primarySpaceId],
            );
            await client.query(
              `INSERT INTO mirror_links (id, space_id, source_item_id, target_type, target_id, relation, meta_json, created_at)
               VALUES ($1, $2, $3, 'wiki_document', $4, 'documented_by', $5::jsonb, ${NOW_TEXT})
               ON CONFLICT (space_id, source_item_id, target_type, target_id, relation) DO NOTHING`,
              [randomUUID(), primarySpaceId, id, docId, JSON.stringify({ note: "auto:wikilink" })],
            );
          }
        }
        if (row) {
          await bumpSpaceDataRevisionTx(client, primarySpaceId);
        }
        return row ? scanItemFull(row) : null;
      });
    },

    async deleteMirrorItem(id: string): Promise<boolean> {
      return withTransaction(pool, async (client) => {
        const res = await client.query(
          `UPDATE mirror_items SET deleted_at = ${NOW_TEXT}, updated_at = ${NOW_TEXT}
           WHERE id = $1 AND space_id = $2 AND deleted_at = ''`,
          [id, primarySpaceId],
        );
        if ((res.rowCount ?? 0) === 0) return false;
        await client.query(
          `DELETE FROM mirror_links WHERE space_id = $1 AND (source_item_id = $2 OR (target_type = 'mirror_item' AND target_id = $2))`,
          [primarySpaceId, id],
        );
        await client.query(
          `DELETE FROM mirror_embeddings WHERE space_id = $1 AND item_id = $2`,
          [primarySpaceId, id],
        );
        await bumpSpaceDataRevisionTx(client, primarySpaceId);
        return true;
      });
    },

    async searchMirrorItems(query: string, options: MirrorSearchOptions = {}): Promise<MirrorSearchHit[]> {
      const cleanQuery = query.trim();
      const limit = Math.min(Math.max(options.limit ?? 30, 1), 100);
      const args: unknown[] = [spaceIds];
      const clauses: string[] = [`space_id = ANY($1::text[])`, `deleted_at = ''`];

      if (options.category) {
        args.push(wrapValidationError(() => parseMirrorCategory(options.category!)));
        clauses.push(`category = $${args.length}`);
      }
      if (options.status) {
        args.push(wrapValidationError(() => normalizeMirrorStatus(options.status)));
        clauses.push(`status = $${args.length}`);
      }
      if (options.folder?.trim()) {
        const norm = wrapValidationError(() => normalizeMirrorFolderPath(options.folder!));
        if (norm) {
          args.push(norm);
          const eqIdx = args.length;
          args.push(`${escapeLikePattern(norm)}/%`);
          clauses.push(`(folder_path = $${eqIdx} OR folder_path LIKE $${args.length} ESCAPE '\\')`);
        }
      }
      for (const tag of options.tags ?? []) {
        if (!tag.trim()) continue;
        args.push(`%"${escapeLikePattern(tag.trim())}"%`);
        clauses.push(`tags_json LIKE $${args.length} ESCAPE '\\'`);
      }

      let scoreExpr = "1.0";
      if (cleanQuery) {
        const tokens = tokenizeSearchQuery(cleanQuery);
        const exactPattern = `%${escapeLikePattern(cleanQuery)}%`;
        args.push(cleanQuery);
        const rawIdx = args.length;
        args.push(exactPattern);
        const exactIdx = args.length;

        const tsq = buildTsqueryFromGroups(tokens.groups, false);
        const coverageQueries = buildCoverageTermTsqueries(tokens.flatTerms);
        const legacyCols = ["title", "slug", "plain", "aliases_json", "search_text"];
        const legacyMatch = buildTokenGroupMatchSql(tokens.groups, legacyCols, args, false);
        const legacyExpr =
          legacyMatch.whereSql ||
          `(title ILIKE $${exactIdx} ESCAPE '\\' OR slug ILIKE $${exactIdx} ESCAPE '\\' OR plain ILIKE $${exactIdx} ESCAPE '\\' OR aliases_json ILIKE $${exactIdx} ESCAPE '\\' OR search_text ILIKE $${exactIdx} ESCAPE '\\')`;

        let tsvRankExpr = "0.0";
        if (tsq) {
          args.push(tsq);
          const tsqIdx = args.length;
          let coverageExpr = "1.0";
          if (coverageQueries.length > 1) {
            const covParts = coverageQueries.map((q) => {
              args.push(q);
              return `CASE WHEN search_tsv @@ to_tsquery('simple', $${args.length}) THEN 1.0 ELSE 0.0 END`;
            });
            coverageExpr = `(0.25 + 0.75 * (${covParts.join(" + ")}) / ${coverageQueries.length}.0)`;
          }
          clauses.push(
            `(
              (search_tsv IS NOT NULL AND search_tsv @@ to_tsquery('simple', $${tsqIdx}))
              OR (search_tsv IS NULL AND (${legacyExpr}))
              OR title ILIKE $${exactIdx} ESCAPE '\\'
              OR slug ILIKE $${exactIdx} ESCAPE '\\'
              OR aliases_json ILIKE $${exactIdx} ESCAPE '\\'
            )`,
          );
          tsvRankExpr = `CASE WHEN search_tsv IS NOT NULL THEN COALESCE(ts_rank_cd(search_tsv, to_tsquery('simple', $${tsqIdx})), 0.0) * 2.0 * ${coverageExpr} ELSE 0.0 END`;
        } else {
          clauses.push(
            `(
              title ILIKE $${exactIdx} ESCAPE '\\'
              OR slug ILIKE $${exactIdx} ESCAPE '\\'
              OR plain ILIKE $${exactIdx} ESCAPE '\\'
              OR aliases_json ILIKE $${exactIdx} ESCAPE '\\'
              OR search_text ILIKE $${exactIdx} ESCAPE '\\'
            )`,
          );
        }

        scoreExpr = `(
          CASE WHEN lower(title) = lower($${rawIdx}) THEN 10.0 ELSE 0.0 END
          + CASE WHEN lower(slug) = lower($${rawIdx}) THEN 8.0 ELSE 0.0 END
          + CASE WHEN title ILIKE $${exactIdx} ESCAPE '\\' THEN 5.0 ELSE 0.0 END
          + CASE WHEN slug ILIKE $${exactIdx} ESCAPE '\\' THEN 4.0 ELSE 0.0 END
          + CASE WHEN aliases_json ILIKE $${exactIdx} ESCAPE '\\' THEN 3.5 ELSE 0.0 END
          + CASE WHEN plain ILIKE $${exactIdx} ESCAPE '\\' THEN 2.5 ELSE 0.0 END
          + CASE WHEN search_text ILIKE $${exactIdx} ESCAPE '\\' THEN 1.0 ELSE 0.0 END
          + (${tsvRankExpr})
        )`;
      }

      args.push(limit);
      const rows = await queryRows<unknown[]>(
        pool,
        `SELECT id, space_id, category, folder_path, slug, title, subtitle, plain, status, tags_json, search_text, updated_at, aliases_json, ${scoreExpr} AS score
         FROM mirror_items
         WHERE ${clauses.join(" AND ")}
         ORDER BY score DESC, updated_at DESC
         LIMIT $${args.length}`,
        args,
      );

      return rows.map((r) => {
        const plain = asString(r[7]);
        const searchText = asString(r[10]);
        const rawScore = Number(r[13]);
        return {
          item_id: asString(r[0]),
          space_id: asString(r[1]),
          category: parseMirrorCategory(asString(r[2])),
          folder_path: asString(r[3]),
          slug: asString(r[4]),
          title: asString(r[5]),
          subtitle: asString(r[6]),
          plain,
          status: normalizeMirrorStatus(asString(r[8])),
          tags: parseJsonArray(r[9]),
          aliases: parseJsonArray(r[12]),
          snippet: extractSearchSnippet(plain || searchText, cleanQuery, 180),
          score: Number.isFinite(rawScore) ? rawScore : 0,
          match_type: "keyword",
          updated_at: asUtcTimestamp(r[11]),
        };
      });
    },

    async searchMirrorVector(
      vector: number[],
      model: string,
      limit: number,
      options: MirrorSearchOptions = {},
    ): Promise<MirrorSearchHit[]> {
      if (vector.length === 0 || limit <= 0 || !model.trim()) return [];
      const cappedLimit = Math.min(Math.max(Math.floor(limit), 1), 100);
      const dim = Math.floor(vector.length);
      const distExpr = vectorDistanceSql("me.embedding", 1, dim);
      const args: unknown[] = [formatVector(vector), model.trim(), spaceIds];
      const clauses: string[] = [
        `me.model = $2`,
        `me.space_id = ANY($3::text[])`,
        `me.dim = ${dim}`,
        `mi.space_id = ANY($3::text[])`,
        `mi.deleted_at = ''`,
      ];

      if (options.category) {
        args.push(wrapValidationError(() => parseMirrorCategory(options.category!)));
        clauses.push(`mi.category = $${args.length}`);
      }
      if (options.status) {
        args.push(wrapValidationError(() => normalizeMirrorStatus(options.status)));
        clauses.push(`mi.status = $${args.length}`);
      }
      if (options.folder?.trim()) {
        const norm = wrapValidationError(() => normalizeMirrorFolderPath(options.folder!));
        if (norm) {
          args.push(norm);
          const eqIdx = args.length;
          args.push(`${escapeLikePattern(norm)}/%`);
          clauses.push(`(mi.folder_path = $${eqIdx} OR mi.folder_path LIKE $${args.length} ESCAPE '\\')`);
        }
      }
      for (const tag of options.tags ?? []) {
        if (!tag.trim()) continue;
        args.push(`%"${escapeLikePattern(tag.trim())}"%`);
        clauses.push(`mi.tags_json LIKE $${args.length} ESCAPE '\\'`);
      }
      if (typeof options.min_cosine === "number" && Number.isFinite(options.min_cosine) && options.min_cosine > 0) {
        const maxDist = Math.max(0, 1 - Math.min(1, options.min_cosine));
        args.push(maxDist);
        clauses.push(`(${distExpr}) <= $${args.length}`);
      }

      args.push(cappedLimit);
      const rows = await queryRows<unknown[]>(
        pool,
        `SELECT mi.id, mi.space_id, mi.category, mi.folder_path, mi.slug, mi.title, mi.subtitle,
                mi.plain, mi.status, mi.tags_json, mi.search_text, mi.updated_at, mi.aliases_json,
                (1 - (${distExpr})) AS score
         FROM mirror_embeddings me
         JOIN mirror_items mi ON mi.id = me.item_id
         WHERE ${clauses.join(" AND ")}
         ORDER BY ${distExpr} ASC
         LIMIT $${args.length}`,
        args,
      );

      return rows.map((r) => {
        const plain = asString(r[7]);
        const searchText = asString(r[10]);
        const fallbackSnippet = (plain || searchText).trim().slice(0, 180);
        return {
          item_id: asString(r[0]),
          space_id: asString(r[1]),
          category: parseMirrorCategory(asString(r[2])),
          folder_path: asString(r[3]),
          slug: asString(r[4]),
          title: asString(r[5]),
          subtitle: asString(r[6]),
          plain,
          status: normalizeMirrorStatus(asString(r[8])),
          tags: parseJsonArray(r[9]),
          aliases: parseJsonArray(r[12]),
          snippet: fallbackSnippet,
          score: Number(r[13] ?? 0),
          match_type: "semantic",
          updated_at: asUtcTimestamp(r[11]),
        };
      });
    },

    async mirrorItemsMissingEmbedding(
      model: string,
      limit: number,
      expectedDim = 0,
    ): Promise<MirrorEmbeddingCandidate[]> {
      if (limit <= 0 || !model.trim()) return [];
      const cleanModel = model.trim();
      const targetLimit = Math.floor(limit);
      const safeDim = Number.isFinite(expectedDim) && expectedDim > 0 ? Math.floor(expectedDim) : 0;
      const out: MirrorEmbeddingCandidate[] = [];
      const seenIds = new Set<string>();

      for (let pass = 0; pass < 20 && out.length < targetLimit; pass += 1) {
        const remaining = targetLimit - out.length;
        const fetchLimit = Math.max(remaining, 32);
        const args: unknown[] = [cleanModel, primarySpaceId, fetchLimit];
        const dimClause = safeDim > 0 ? (args.push(safeDim), `OR me.dim != $${args.length}`) : "";
        const rows = await queryRows<unknown[]>(
          pool,
          `SELECT mi.id, mi.space_id, mi.category, mi.slug, mi.title, mi.subtitle, mi.plain,
                  mi.aliases_json, mi.tags_json, mi.search_text,
                  COALESCE(mi.embed_content_hash, ''), COALESCE(me.content_hash, ''), COALESCE(me.dim, 0)
           FROM mirror_items mi
           LEFT JOIN mirror_embeddings me ON me.item_id = mi.id AND me.model = $1
           WHERE mi.space_id = $2 AND mi.deleted_at = ''
             AND (
               me.item_id IS NULL
               OR me.model != $1
               ${dimClause}
               OR COALESCE(mi.embed_content_hash, '') = ''
               OR me.content_hash != mi.embed_content_hash
             )
           ORDER BY (me.item_id IS NULL) DESC, mi.updated_at DESC
           LIMIT $3`,
          args,
        );
        if (rows.length === 0) break;

        let backfilledLegacyOnly = 0;
        for (const r of rows) {
          if (out.length >= targetLimit) break;
          const itemId = asString(r[0]);
          if (seenIds.has(itemId)) continue;
          seenIds.add(itemId);

          const category = parseMirrorCategory(asString(r[2]));
          const slug = asString(r[3]);
          const title = asString(r[4]);
          const subtitle = asString(r[5]);
          const plain = asString(r[6]);
          const aliases = parseJsonArray(r[7]);
          const tags = parseJsonArray(r[8]);
          const searchText = asString(r[9]);
          const storedItemHash = asString(r[10]);
          const existingEmbedHash = asString(r[11]);
          const existingDim = asNumber(r[12]);

          const embedText = buildMirrorEmbeddingText({
            category,
            slug,
            title,
            subtitle,
            plain,
            aliases,
            tags,
            search_text: searchText,
          });
          const contentHash = computeMirrorContentHash(embedText);

          if (storedItemHash !== contentHash) {
            await exec(
              pool,
              `UPDATE mirror_items SET embed_content_hash = $1 WHERE id = $2 AND space_id = $3`,
              [contentHash, itemId, primarySpaceId],
            );
          }

          const dimMatches = safeDim <= 0 || existingDim === safeDim;
          if (existingEmbedHash && existingEmbedHash === contentHash && dimMatches) {
            backfilledLegacyOnly += 1;
            continue;
          }

          out.push({
            item_id: itemId,
            space_id: asString(r[1]),
            category,
            slug,
            title,
            subtitle,
            plain,
            aliases,
            tags,
            search_text: searchText,
            embed_text: embedText,
            content_hash: contentHash,
          });
        }

        if (backfilledLegacyOnly === 0) break;
      }

      return out;
    },

    async storeMirrorEmbeddings(embeddings: MirrorEmbedding[]): Promise<void> {
      if (embeddings.length === 0) return;
      await withTransaction(pool, async (client) => {
        const cleanedPairs = new Set<string>();
        for (const item of embeddings) {
          const dim = item.dim > 0 ? item.dim : item.embedding.length;
          const targetSpace = item.space_id || primarySpaceId;
          const key = `${targetSpace}\0${item.model}\0${dim}`;
          if (dim > 0 && !cleanedPairs.has(key)) {
            cleanedPairs.add(key);
            await client.query(
              `DELETE FROM mirror_embeddings WHERE space_id = $1 AND model = $2 AND dim != $3`,
              [targetSpace, item.model, dim],
            );
          }
          await client.query(
            `INSERT INTO mirror_embeddings (item_id, space_id, model, dim, content_hash, embedding, created_at)
             VALUES ($1, $2, $3, $4, $5, $6::vector, ${NOW_TEXT})
             ON CONFLICT (item_id, model) DO UPDATE
             SET space_id = EXCLUDED.space_id,
                 dim = EXCLUDED.dim,
                 content_hash = EXCLUDED.content_hash,
                 embedding = EXCLUDED.embedding,
                 created_at = ${NOW_TEXT}`,
            [
              item.item_id,
              targetSpace,
              item.model,
              dim,
              item.content_hash,
              formatVector(item.embedding),
            ],
          );
        }
      });
    },

    async listMirrorLinks(itemId: string): Promise<{ outgoing: MirrorLinkView[]; incoming: MirrorLinkView[] }> {
      const outRows = await queryRows<unknown[]>(
        pool,
        `SELECT l.id, l.space_id, l.source_item_id, l.target_type, l.target_id, l.relation, l.auto_derived, l.meta_json, l.created_at,
                mi.title, mi.subtitle, mi.category, mi.slug,
                d.title, d.relative_path,
                af.filename, af.relative_path
         FROM mirror_links l
         LEFT JOIN mirror_items mi ON l.target_type = 'mirror_item' AND mi.id = l.target_id AND mi.deleted_at = ''
          LEFT JOIN documents d ON l.target_type = 'wiki_document' AND d.id = l.target_id AND COALESCE(d.deleted_at, '') = '' AND COALESCE(d.archived_at, '') = ''
          LEFT JOIN archive_files af ON l.target_type = 'archive_file' AND af.id = l.target_id AND COALESCE(af.deleted_at, '') = ''
         WHERE l.space_id = $1 AND l.source_item_id = $2
         ORDER BY l.auto_derived ASC, l.created_at DESC`,
        [primarySpaceId, itemId],
      );

      const inRows = await queryRows<unknown[]>(
        pool,
        `SELECT l.id, l.space_id, l.source_item_id, l.target_type, l.target_id, l.relation, l.auto_derived, l.meta_json, l.created_at,
                mi.title, mi.subtitle, mi.category, mi.slug
         FROM mirror_links l
         JOIN mirror_items mi ON mi.id = l.source_item_id AND mi.deleted_at = ''
         WHERE l.space_id = $1 AND l.target_type = 'mirror_item' AND l.target_id = $2
         ORDER BY l.auto_derived ASC, l.created_at DESC`,
        [primarySpaceId, itemId],
      );

      const outgoing: MirrorLinkView[] = outRows.map((r) => {
        const base = scanLink(r);
        if (base.target_type === "wiki_document") {
          return {
            ...base,
            direction: "outgoing",
            peer_title: asString(r[13]) || base.target_id,
            peer_path: asString(r[14]),
          };
        }
        if (base.target_type === "archive_file") {
          return {
            ...base,
            direction: "outgoing",
            peer_title: asString(r[15]) || base.target_id,
            peer_path: asString(r[16]),
          };
        }
        const catStr = asString(r[11]);
        return {
          ...base,
          direction: "outgoing",
          peer_title: asString(r[9]) || base.target_id,
          peer_subtitle: asString(r[10]),
          peer_category: catStr ? parseMirrorCategory(catStr) : undefined,
          peer_slug: asString(r[12]),
        };
      });

      const incoming: MirrorLinkView[] = inRows.map((r) => {
        const base = scanLink(r);
        const catStr = asString(r[11]);
        return {
          ...base,
          direction: "incoming",
          peer_title: asString(r[9]) || base.source_item_id,
          peer_subtitle: asString(r[10]),
          peer_category: catStr ? parseMirrorCategory(catStr) : undefined,
          peer_slug: asString(r[12]),
        };
      });

      return { outgoing, incoming };
    },

    async createMirrorLink(input: {
      source_item_id: string;
      target_type: MirrorLinkTargetType;
      target_id: string;
      relation?: string;
      meta?: Record<string, unknown>;
    }): Promise<MirrorLink> {
      const sourceId = input.source_item_id.trim();
      const targetId = input.target_id.trim();
      if (!sourceId || !targetId) {
        throw new MirrorValidationError("source_item_id and target_id are required");
      }
      if (input.target_type === "mirror_item" && sourceId === targetId) {
        throw new MirrorValidationError("cannot link an item to itself");
      }
      const sourceRow = await queryOne<[string]>(
        pool,
        `SELECT id FROM mirror_items WHERE id = $1 AND space_id = $2 AND deleted_at = ''`,
        [sourceId, primarySpaceId],
      );
      if (!sourceRow) {
        throw new MirrorNotFoundError(`source mirror item not found: ${sourceId}`);
      }
      if (input.target_type === "mirror_item") {
        const targetRow = await queryOne<[string]>(
          pool,
          `SELECT id FROM mirror_items WHERE id = $1 AND space_id = $2 AND deleted_at = ''`,
          [targetId, primarySpaceId],
        );
        if (!targetRow) {
          throw new MirrorNotFoundError(`target mirror item not found: ${targetId}`);
        }
      } else if (input.target_type === "wiki_document") {
        const targetRow = await queryOne<[string]>(
          pool,
          `SELECT id FROM documents WHERE id = $1 AND space_id = $2 AND COALESCE(deleted_at, '') = ''`,
          [targetId, primarySpaceId],
        );
        if (!targetRow) {
          throw new MirrorNotFoundError(`target wiki document not found: ${targetId}`);
        }
      } else if (input.target_type === "archive_file") {
        const targetRow = await queryOne<[string]>(
          pool,
          `SELECT id FROM archive_files WHERE id = $1 AND space_id = $2 AND COALESCE(deleted_at, '') = ''`,
          [targetId, primarySpaceId],
        );
        if (!targetRow) {
          throw new MirrorNotFoundError(`target archive file not found: ${targetId}`);
        }
      }
      const relation = (input.relation ?? "references").trim() || "references";
      const existing = await queryOne<unknown[]>(
        pool,
        `SELECT id, space_id, source_item_id, target_type, target_id, relation, auto_derived, meta_json, created_at
         FROM mirror_links
         WHERE space_id = $1 AND source_item_id = $2 AND target_type = $3 AND target_id = $4 AND relation = $5 AND auto_derived = FALSE`,
        [primarySpaceId, sourceId, input.target_type, targetId, relation],
      );
      if (existing) return scanLink(existing);

      const row = await queryOne<unknown[]>(
        pool,
        `INSERT INTO mirror_links (id, space_id, source_item_id, target_type, target_id, relation, auto_derived, meta_json, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, FALSE, $7::jsonb, ${NOW_TEXT})
         RETURNING id, space_id, source_item_id, target_type, target_id, relation, auto_derived, meta_json, created_at`,
        [randomUUID(), primarySpaceId, sourceId, input.target_type, targetId, relation, JSON.stringify(input.meta ?? {})],
      );
      if (!row) throw new Error("failed to create mirror link");
      await bumpSpaceDataRevisionTx(pool, primarySpaceId);
      return scanLink(row);
    },

    async deleteMirrorLink(linkId: string): Promise<boolean> {
      const res = await exec(
        pool,
        `DELETE FROM mirror_links WHERE id = $1 AND space_id = $2`,
        [linkId, primarySpaceId],
      );
      if (res > 0) {
        await bumpSpaceDataRevisionTx(pool, primarySpaceId);
      }
      return res > 0;
    },

    async listMirrorLinksByTarget(
      targetType: MirrorLinkTargetType,
      targetId: string,
    ): Promise<ReverseMirrorLinkSummary[]> {
      const cleanId = targetId.trim();
      if (!cleanId) return [];
      const rows = await queryRows<unknown[]>(
        pool,
        `SELECT l.id, mi.id, mi.category, mi.slug, mi.title, mi.status, l.relation, l.auto_derived
         FROM mirror_links l
         JOIN mirror_items mi ON mi.id = l.source_item_id AND mi.space_id = l.space_id AND mi.deleted_at = ''
         WHERE l.space_id = $1 AND l.target_type = $2 AND l.target_id = $3
         ORDER BY l.auto_derived ASC, mi.category ASC, mi.title ASC`,
        [primarySpaceId, targetType, cleanId],
      );
      return rows.map((r) => ({
        link_id: asString(r[0]),
        item_id: asString(r[1]),
        category: parseMirrorCategory(asString(r[2])),
        slug: asString(r[3]),
        title: asString(r[4]),
        status: normalizeMirrorStatus(asString(r[5])),
        relation: asString(r[6]) || "references",
        auto_derived: Boolean(r[7]),
      }));
    },

    async syncWikiDocumentBlueprintLinks(
      docId: string,
      sourceItemIds: string[],
      opts?: { relation?: string; note?: string },
    ): Promise<{ added: number; removed: number }> {
      const cleanDocId = docId.trim();
      if (!cleanDocId) return { added: 0, removed: 0 };
      const relation = (opts?.relation ?? "documented_by").trim() || "documented_by";
      const note = (opts?.note ?? "auto:wikilink").trim() || "auto:wikilink";
      const desiredIds = [...new Set(sourceItemIds.map((s) => s.trim()).filter(Boolean))];
      const desiredSet = new Set(desiredIds);

      return withTransaction(pool, async (client) => {
        const existingAutoRows = await queryRows<[string, string]>(
          client,
          `SELECT id, source_item_id
           FROM mirror_links
           WHERE space_id = $1 AND target_type = 'wiki_document' AND target_id = $2
             AND auto_derived = TRUE
             AND (COALESCE(meta_json->>'note', '') = $3 OR COALESCE(meta_json->>'source', '') = 'wikilink')`,
          [primarySpaceId, cleanDocId, note],
        );

        const existingAutoBySource = new Map<string, string[]>();
        for (const [linkId, sourceItemId] of existingAutoRows) {
          const list = existingAutoBySource.get(sourceItemId) ?? [];
          list.push(linkId);
          existingAutoBySource.set(sourceItemId, list);
        }

        let removed = 0;
        for (const [sourceItemId, linkIds] of existingAutoBySource) {
          if (!desiredSet.has(sourceItemId)) {
            await client.query(
              `DELETE FROM mirror_links WHERE space_id = $1 AND id = ANY($2::text[])`,
              [primarySpaceId, linkIds],
            );
            removed += linkIds.length;
          }
        }

        const existingAnyRows = await queryRows<[string]>(
          client,
          `SELECT source_item_id
           FROM mirror_links
           WHERE space_id = $1 AND target_type = 'wiki_document' AND target_id = $2 AND relation = $3`,
          [primarySpaceId, cleanDocId, relation],
        );
        const existingAnySources = new Set(existingAnyRows.map(([src]) => src));

        let added = 0;
        for (const sourceItemId of desiredIds) {
          if (existingAutoBySource.has(sourceItemId) || existingAnySources.has(sourceItemId)) continue;
          await client.query(
            `INSERT INTO mirror_links (id, space_id, source_item_id, target_type, target_id, relation, auto_derived, meta_json, created_at)
             VALUES ($1, $2, $3, 'wiki_document', $4, $5, TRUE, $6::jsonb, ${NOW_TEXT})`,
            [
              randomUUID(),
              primarySpaceId,
              sourceItemId,
              cleanDocId,
              relation,
              JSON.stringify({ source: "wikilink", note }),
            ],
          );
          added += 1;
        }
        return { added, removed };
      });
    },

    async deleteMirrorLinksForTarget(
      targetType: MirrorLinkTargetType,
      targetId: string,
    ): Promise<number> {
      const cleanId = targetId.trim();
      if (!cleanId) return 0;
      return exec(
        pool,
        `DELETE FROM mirror_links WHERE space_id = $1 AND target_type = $2 AND target_id = $3`,
        [primarySpaceId, targetType, cleanId],
      );
    },

    async syncAutoMirrorLinks(
      sourceItemId: string,
      links: Array<{
        target_type: MirrorLinkTargetType;
        target_id: string;
        relation: string;
        meta?: Record<string, unknown>;
      }>,
    ): Promise<void> {
      await withTransaction(pool, async (client) => {
        await client.query(
          `DELETE FROM mirror_links
           WHERE space_id = $1 AND source_item_id = $2 AND auto_derived = TRUE
             AND COALESCE(meta_json->>'note', '') != 'auto:wikilink'
             AND COALESCE(meta_json->>'source', '') NOT IN ('wikilink', 'flow_import')`,
          [primarySpaceId, sourceItemId],
        );
        for (const link of links) {
          if (link.target_type === "mirror_item" && link.target_id === sourceItemId) continue;
          await client.query(
            `INSERT INTO mirror_links (id, space_id, source_item_id, target_type, target_id, relation, auto_derived, meta_json, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, TRUE, $7::jsonb, ${NOW_TEXT})`,
            [
              randomUUID(),
              primarySpaceId,
              sourceItemId,
              link.target_type,
              link.target_id,
              link.relation || "references",
              JSON.stringify(link.meta ?? {}),
            ],
          );
        }
      });
    },

    async listMirrorDeadLinks(): Promise<
      Array<{
        id: string;
        source_item_id: string;
        source_category: MirrorCategoryType;
        source_slug: string;
        source_title: string;
        target_type: MirrorLinkTargetType;
        target_id: string;
        relation: string;
        auto_derived: boolean;
      }>
    > {
      const rows = await queryRows<unknown[]>(
        pool,
        `SELECT l.id, l.source_item_id, s.category, s.slug, s.title, l.target_type, l.target_id, l.relation, l.auto_derived
         FROM mirror_links l
         JOIN mirror_items s ON s.id = l.source_item_id AND s.deleted_at = ''
         LEFT JOIN mirror_items mi ON l.target_type = 'mirror_item' AND mi.id = l.target_id AND mi.deleted_at = ''
          LEFT JOIN documents d ON l.target_type = 'wiki_document' AND d.id = l.target_id AND COALESCE(d.deleted_at, '') = '' AND COALESCE(d.archived_at, '') = ''
          LEFT JOIN archive_files af ON l.target_type = 'archive_file' AND af.id = l.target_id AND COALESCE(af.deleted_at, '') = ''
         WHERE l.space_id = $1
           AND (
             (l.target_type = 'mirror_item' AND mi.id IS NULL)
             OR (l.target_type = 'wiki_document' AND d.id IS NULL)
             OR (l.target_type = 'archive_file' AND af.id IS NULL)
           )
         ORDER BY s.category ASC, s.slug ASC, l.created_at ASC`,
        [primarySpaceId],
      );
      return rows.map((r) => {
        const rawTargetType = asString(r[5]);
        const targetType: MirrorLinkTargetType =
          rawTargetType === "wiki_document" || rawTargetType === "archive_file" ? rawTargetType : "mirror_item";
        return {
          id: asString(r[0]),
          source_item_id: asString(r[1]),
          source_category: parseMirrorCategory(asString(r[2])),
          source_slug: asString(r[3]),
          source_title: asString(r[4]),
          target_type: targetType,
          target_id: asString(r[6]),
          relation: asString(r[7]) || "references",
          auto_derived: Boolean(r[8]),
        };
      });
    },

    async listMirrorLinkedDocumentIds(): Promise<string[]> {
      const rows = await queryRows<unknown[]>(
        pool,
        `SELECT DISTINCT l.target_id
         FROM mirror_links l
         JOIN mirror_items s ON s.id = l.source_item_id AND s.deleted_at = ''
         WHERE l.space_id = $1 AND l.target_type = 'wiki_document'`,
        [primarySpaceId],
      );
      return rows.map((r) => asString(r[0])).filter(Boolean);
    },

    async getMirrorFlowBreadcrumbs(flowId: string): Promise<Array<{ id: string; slug: string; title: string }>> {
      const trail: Array<{ id: string; slug: string; title: string }> = [];
      const visited = new Set<string>();
      let cursor: string | null = flowId;
      let expectedCategory: string | null = null;
      let depth = 0;
      while (cursor && depth < 16 && !visited.has(cursor)) {
        visited.add(cursor);
        const row: unknown[] | null = await queryOne<unknown[]>(
          pool,
          `SELECT id, slug, title, parent_flow_id, category FROM mirror_items
           WHERE id = $1 AND space_id = $2 AND category IN ('architecture', 'flows') AND deleted_at = ''`,
          [cursor, primarySpaceId],
        );
        if (!row) break;
        const rowCat = asString(row[4]);
        if (expectedCategory && rowCat !== expectedCategory) break;
        expectedCategory = rowCat;
        trail.push({ id: asString(row[0]), slug: asString(row[1]), title: asString(row[2]) });
        cursor = row[3] == null || asString(row[3]) === "" ? null : asString(row[3]);
        depth += 1;
      }
      return trail.reverse();
    },
  };
}
