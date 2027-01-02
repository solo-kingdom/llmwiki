import { randomUUID } from "node:crypto";
import path from "node:path";
import type { Pool, PoolClient } from "pg";
import type { ArchiveStore } from "../interfaces.js";
import {
  DEFAULT_SPACE_ID,
  type ArchiveFile,
  type ArchiveFileKind,
  type ArchiveFileOrigin,
  type ArchiveFolder,
  type ArchiveFolderWithCounts,
  type ArchiveLinkedDocument,
  type ArchiveNodeMetadata,
  type ArchiveNodeSyncPolicy,
  type ArchiveSearchHit,
  type ArchiveSearchMatchType,
  type ArchiveSearchOptions,
  type ArchiveSourceSummary,
  type ArchiveStorageBackend,
  type ArchiveSyncStatus,
  type DeleteArchiveFolderResult,
  type FolderDeleteMode,
  type MatchedLine,
  type MoveArchiveFolderResult,
} from "../types.js";
import {
  buildTokenGroupMatchSql,
  extractMatchedLines,
  tokenizeSearchQuery,
  validateSearchRegex,
} from "./chunks.js";
import {
  buildCoverageTermTsqueries,
  buildSearchTsvectorText,
  buildTsqueryFromGroups,
} from "./fts_text.js";
import { NOW_TEXT, asNumber, asString, asUtcTimestamp, exec, queryOne, queryRows, withTransaction } from "./sql.js";
import { bumpSpaceDataRevisionTx } from "./lint_snapshots.js";

export class ArchiveValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ArchiveValidationError";
  }
}

export class ArchiveNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ArchiveNotFoundError";
  }
}

export class ArchiveConflictError extends Error {
  constructor(
    message: string,
    public readonly conflicts?: string[],
  ) {
    super(message);
    this.name = "ArchiveConflictError";
  }
}

export function normalizeArchiveFolderPath(raw: string): string {
  const cleaned = raw.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "").replace(/\/+/g, "/");
  if (!cleaned) return "";
  const parts = cleaned.split("/");
  for (const part of parts) {
    if (!part || part === "." || part === ".." || /[\x00-\x1f\x7f]/.test(part)) {
      throw new ArchiveValidationError(`invalid folder path segment: ${part}`);
    }
  }
  return parts.join("/");
}

export function validateArchiveFolderPath(raw: string): string {
  const normalized = normalizeArchiveFolderPath(raw);
  if (!normalized) throw new ArchiveValidationError("folder path cannot be empty");
  return normalized;
}

export function validateArchiveFilename(raw: string): string {
  const name = raw.trim();
  if (!name) throw new ArchiveValidationError("filename cannot be empty");
  if (name === "." || name === ".." || name.includes("/") || name.includes("\\") || /[\x00-\x1f\x7f]/.test(name)) {
    throw new ArchiveValidationError(`invalid filename: ${name}`);
  }
  if (name.length > 255) throw new ArchiveValidationError("filename too long");
  return name;
}

export function buildArchiveRelativePath(folderPath: string, filename: string): string {
  const normFolder = normalizeArchiveFolderPath(folderPath);
  const normFile = validateArchiveFilename(filename);
  return normFolder ? `${normFolder}/${normFile}` : normFile;
}

export function ancestorArchiveFolderPaths(folderPath: string): string[] {
  const norm = normalizeArchiveFolderPath(folderPath);
  if (!norm) return [];
  const parts = norm.split("/");
  const out: string[] = [];
  for (let i = 1; i <= parts.length; i += 1) {
    out.push(parts.slice(0, i).join("/"));
  }
  return out;
}

function parentFolderOf(folderPath: string): string {
  const idx = folderPath.lastIndexOf("/");
  return idx < 0 ? "" : folderPath.slice(0, idx);
}

export function escapeLikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/** Extract a concise, single-line snippet centered around the first query match. */
export function extractSearchSnippet(text: string, query: string, maxLen = 180): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) return "";
  const q = query.trim();
  if (!q) {
    return normalized.length <= maxLen ? normalized : `${normalized.slice(0, maxLen).trimEnd()}…`;
  }

  const lowerText = normalized.toLowerCase();
  const lowerQ = q.toLowerCase();
  let matchIdx = lowerText.indexOf(lowerQ);
  if (matchIdx < 0) {
    const terms = lowerQ.split(/\s+/).filter(Boolean);
    for (const term of terms) {
      const idx = lowerText.indexOf(term);
      if (idx >= 0 && (matchIdx < 0 || idx < matchIdx)) {
        matchIdx = idx;
      }
    }
  }

  if (matchIdx < 0) {
    return normalized.length <= maxLen ? normalized : `${normalized.slice(0, maxLen).trimEnd()}…`;
  }

  const before = Math.min(60, Math.floor(maxLen / 3));
  let start = Math.max(0, matchIdx - before);
  if (start > 0) {
    const spaceIdx = normalized.indexOf(" ", start);
    if (spaceIdx > start && spaceIdx < matchIdx && matchIdx - spaceIdx <= before) {
      start = spaceIdx + 1;
    }
  }
  const end = Math.min(normalized.length, start + maxLen);
  const slice = normalized.slice(start, end).trim();
  return `${start > 0 ? "…" : ""}${slice}${end < normalized.length ? "…" : ""}`;
}

function isPgUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code?: string }).code === "23505";
}

const ARCHIVE_FILE_COLUMNS = `
  id, folder_path, filename, title, relative_path, media_type, kind, size, sha256,
  storage_backend, storage_key, origin, source_ref, ingest_job_id, created_at, updated_at, space_id,
  tags_json, metadata_json, sync_policy, sync_status, ingested_sha256, last_synced_at, last_review_id, deleted_at`;

function parseNodeSyncPolicy(raw: string): ArchiveNodeSyncPolicy {
  const clean = raw.trim().toLowerCase();
  if (clean === "auto" || clean === "manual" || clean === "ignore") return clean;
  return "inherit";
}

function parseSyncStatus(raw: string): ArchiveSyncStatus {
  const clean = raw.trim().toLowerCase();
  if (
    clean === "pending" ||
    clean === "review_pending" ||
    clean === "synced" ||
    clean === "dirty" ||
    clean === "failed" ||
    clean === "ignored"
  ) {
    return clean;
  }
  return "untracked";
}

function parseTagsJson(raw: string): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is string => typeof item === "string");
    }
  } catch {
    // ignore malformed json
  }
  return [];
}

function parseMetadataJson(raw: string): ArchiveNodeMetadata {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as ArchiveNodeMetadata;
    }
  } catch {
    // ignore malformed json
  }
  return {};
}

function buildArchiveSearchTsvInput(input: {
  filename?: string;
  title?: string;
  relative_path?: string;
  tags?: string[];
  searchable_text?: string;
}): string {
  return buildSearchTsvectorText(
    [
      input.filename ?? "",
      input.title ?? "",
      input.relative_path ?? "",
      ...(input.tags ?? []),
      input.searchable_text ?? "",
    ]
      .filter(Boolean)
      .join("\n"),
  );
}

function scanFolder(row: unknown[]): ArchiveFolder {
  return {
    path: asString(row[0]),
    display_name: asString(row[1]),
    description: asString(row[2]),
    sort_order: asNumber(row[3]),
    sync_policy: parseNodeSyncPolicy(asString(row[4])),
    created_at: asUtcTimestamp(row[5]),
    updated_at: asUtcTimestamp(row[6]),
  };
}

function scanArchiveFile(row: unknown[]): ArchiveFile {
  return {
    id: asString(row[0]),
    folder_path: asString(row[1]),
    filename: asString(row[2]),
    title: asString(row[3]),
    relative_path: asString(row[4]),
    media_type: asString(row[5]),
    kind: asString(row[6]) as ArchiveFileKind,
    size: asNumber(row[7]),
    sha256: asString(row[8]),
    storage_backend: asString(row[9]) as ArchiveStorageBackend,
    storage_key: asString(row[10]),
    origin: asString(row[11]) as ArchiveFileOrigin,
    source_ref: asString(row[12]),
    ingest_job_id: asString(row[13]),
    created_at: asUtcTimestamp(row[14]),
    updated_at: asUtcTimestamp(row[15]),
    space_id: asString(row[16]) || DEFAULT_SPACE_ID,
    tags: parseTagsJson(asString(row[17])),
    metadata: parseMetadataJson(asString(row[18])),
    sync_policy: parseNodeSyncPolicy(asString(row[19])),
    sync_status: parseSyncStatus(asString(row[20])),
    ingested_sha256: asString(row[21]),
    last_synced_at: asUtcTimestamp(row[22]),
    last_review_id: asString(row[23]),
    deleted_at: asUtcTimestamp(row[24]),
  };
}

async function ensureArchiveFoldersTx(
  client: PoolClient,
  folderPaths: string[],
  spaceId = DEFAULT_SPACE_ID,
): Promise<void> {
  const all = new Set<string>();
  for (const raw of folderPaths) {
    const norm = normalizeArchiveFolderPath(raw);
    if (!norm) continue;
    for (const anc of ancestorArchiveFolderPaths(norm)) all.add(anc);
  }
  const sorted = [...all].sort((a, b) => a.length - b.length);
  for (const folder of sorted) {
    const baseName = path.posix.basename(folder);
    await client.query(
      `INSERT INTO archive_folders (space_id, path, display_name)
       VALUES ($1, $2, $3)
       ON CONFLICT (space_id, path) DO NOTHING`,
      [spaceId, folder, baseName],
    );
  }
}

export function archivesRepo(
  pool: Pool,
  spaceScope: string | string[] = DEFAULT_SPACE_ID,
): ArchiveStore {
  const spaceIds = Array.isArray(spaceScope)
    ? [...new Set(spaceScope.filter(Boolean))]
    : [spaceScope || DEFAULT_SPACE_ID];
  const spaceId = spaceIds[0] ?? DEFAULT_SPACE_ID;

  return {
    async listArchiveFolders(): Promise<ArchiveFolderWithCounts[]> {
      const rows = await queryRows(
        pool,
        `SELECT f.path, f.display_name, f.description, f.sort_order, f.sync_policy, f.created_at, f.updated_at,
          (SELECT COUNT(*)::int FROM archive_files af WHERE af.space_id = $1 AND COALESCE(af.deleted_at, '') = '' AND af.folder_path = f.path) AS direct_count,
          (SELECT COUNT(*)::int FROM archive_files af WHERE af.space_id = $1 AND COALESCE(af.deleted_at, '') = '' AND (af.folder_path = f.path OR af.folder_path LIKE f.path || '/%')) AS total_count
         FROM archive_folders f
         WHERE f.space_id = $1
         ORDER BY f.sort_order ASC, f.path ASC`,
        [spaceId],
      );
      return rows.map((row) => ({
        ...scanFolder(row),
        direct_count: asNumber(row[7]),
        total_count: asNumber(row[8]),
      }));
    },

    async getArchiveFolder(folderPath: string): Promise<ArchiveFolder | null> {
      const norm = normalizeArchiveFolderPath(folderPath);
      if (!norm) return null;
      const row = await queryOne(
        pool,
        `SELECT path, display_name, description, sort_order, sync_policy, created_at, updated_at
         FROM archive_folders WHERE space_id = $1 AND path = $2`,
        [spaceId, norm],
      );
      return row ? scanFolder(row) : null;
    },

    async ensureArchiveFolders(folderPaths: string[]): Promise<void> {
      await withTransaction(pool, async (client) => {
        await ensureArchiveFoldersTx(client, folderPaths, spaceId);
      });
    },

    async createArchiveFolder(input): Promise<ArchiveFolder> {
      const folderPath = validateArchiveFolderPath(input.path);
      return withTransaction(pool, async (client) => {
        const existing = await queryOne(
          client,
          `SELECT path FROM archive_folders WHERE space_id = $1 AND path = $2`,
          [spaceId, folderPath],
        );
        if (existing) throw new ArchiveConflictError(`folder already exists: ${folderPath}`);
        const parent = parentFolderOf(folderPath);
        if (parent) await ensureArchiveFoldersTx(client, [parent], spaceId);
        const displayName = (input.display_name ?? "").trim() || path.posix.basename(folderPath);
        const syncPolicy = input.sync_policy ?? "inherit";
        const row = await queryOne(
          client,
          `INSERT INTO archive_folders (space_id, path, display_name, description, sort_order, sync_policy, created_at, updated_at)
           VALUES ($1, $2, $3, $4, $5, $6, ${NOW_TEXT}, ${NOW_TEXT})
           RETURNING path, display_name, description, sort_order, sync_policy, created_at, updated_at`,
          [spaceId, folderPath, displayName, (input.description ?? "").trim(), input.sort_order ?? 0, syncPolicy],
        );
        if (!row) throw new Error("create archive folder failed");
        await bumpSpaceDataRevisionTx(client, spaceId);
        return scanFolder(row);
      });
    },

    async updateArchiveFolder(folderPath, patch): Promise<ArchiveFolder | null> {
      const norm = validateArchiveFolderPath(folderPath);
      const existing = await this.getArchiveFolder(norm);
      if (!existing) return null;
      const displayName = patch.display_name !== undefined ? patch.display_name.trim() : existing.display_name;
      const description = patch.description !== undefined ? patch.description.trim() : existing.description;
      const sortOrder = patch.sort_order !== undefined ? patch.sort_order : existing.sort_order;
      const syncPolicy = patch.sync_policy !== undefined ? patch.sync_policy : (existing.sync_policy ?? "inherit");
      const row = await queryOne(
        pool,
        `UPDATE archive_folders
         SET display_name = $3, description = $4, sort_order = $5, sync_policy = $6, updated_at = ${NOW_TEXT}
         WHERE space_id = $1 AND path = $2
         RETURNING path, display_name, description, sort_order, sync_policy, created_at, updated_at`,
        [spaceId, norm, displayName, description, sortOrder, syncPolicy],
      );
      if (row) {
        await bumpSpaceDataRevisionTx(pool, spaceId);
      }
      return row ? scanFolder(row) : null;
    },

    async moveArchiveFolder(
      fromPathRaw: string,
      toPathRaw: string,
      options: { onConflict?: "fail" | "merge" } = {},
    ): Promise<MoveArchiveFolderResult> {
      const fromPath = validateArchiveFolderPath(fromPathRaw);
      const toPath = validateArchiveFolderPath(toPathRaw);
      const onConflict = options.onConflict ?? "fail";
      if (fromPath === toPath) {
        return { from_path: fromPath, to_path: toPath, moved_folders: 0, moved_files: 0 };
      }
      if (toPath.startsWith(`${fromPath}/`)) {
        throw new ArchiveValidationError("cannot move a folder into its own subfolder");
      }

      return withTransaction(pool, async (client) => {
        const src = await queryOne(
          client,
          `SELECT path FROM archive_folders WHERE space_id = $1 AND path = $2 FOR UPDATE`,
          [spaceId, fromPath],
        );
        if (!src) throw new ArchiveNotFoundError(`folder not found: ${fromPath}`);

        if (onConflict === "fail") {
          const conflict = await queryOne(
            client,
            `SELECT path FROM archive_folders WHERE space_id = $1 AND (path = $2 OR path LIKE $3) LIMIT 1`,
            [spaceId, toPath, `${toPath}/%`],
          );
          if (conflict) throw new ArchiveConflictError(`target folder already exists: ${toPath}`);
        }

        const parent = parentFolderOf(toPath);
        if (parent) await ensureArchiveFoldersTx(client, [parent], spaceId);

        const subFolders = await queryRows<[string, string, string, number, string, string]>(
          client,
          `SELECT path, display_name, description, sort_order, sync_policy, created_at
           FROM archive_folders WHERE space_id = $1 AND (path = $2 OR path LIKE $3) ORDER BY length(path) ASC`,
          [spaceId, fromPath, `${fromPath}/%`],
        );

        const files = await queryRows<[string, string, string, string, string, string]>(
          client,
          `SELECT id, folder_path, filename, COALESCE(title, ''), COALESCE(tags_json, '[]'), COALESCE(searchable_text, '') FROM archive_files
           WHERE space_id = $1 AND (folder_path = $2 OR folder_path LIKE $3) AND COALESCE(deleted_at, '') = '' FOR UPDATE`,
          [spaceId, fromPath, `${fromPath}/%`],
        );

        if (onConflict === "merge" && files.length > 0) {
          const nextRels = files.map(([, oldFolder, filename]) => {
            const suffix = oldFolder.slice(fromPath.length);
            return buildArchiveRelativePath(`${toPath}${suffix}`, filename);
          });
          const conflictRows = await queryRows<[string]>(
            client,
            `SELECT relative_path FROM archive_files WHERE space_id = $1 AND relative_path = ANY($2::text[]) AND COALESCE(deleted_at, '') = ''`,
            [spaceId, nextRels],
          );
          if (conflictRows.length > 0) {
            const conflicts = conflictRows.map((r) => asString(r[0]));
            throw new ArchiveConflictError(
              `target folder merge conflict on ${conflicts.length} file(s)`,
              conflicts,
            );
          }
        }

        for (const [oldFolder, displayName, description, sortOrder, syncPolicy, createdAt] of subFolders) {
          const suffix = oldFolder.slice(fromPath.length);
          const nextFolder = `${toPath}${suffix}`;
          await client.query(
            `INSERT INTO archive_folders (space_id, path, display_name, description, sort_order, sync_policy, created_at, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, ${NOW_TEXT})
             ON CONFLICT (space_id, path) DO NOTHING`,
            [spaceId, nextFolder, displayName, description, sortOrder, syncPolicy || "inherit", createdAt],
          );
        }

        for (const [fileId, oldFolder, filename, title, tagsJson, searchableText] of files) {
          const suffix = oldFolder.slice(fromPath.length);
          const nextFolder = `${toPath}${suffix}`;
          const nextRel = buildArchiveRelativePath(nextFolder, filename);
          const tsvInput = buildArchiveSearchTsvInput({
            filename,
            title,
            relative_path: nextRel,
            tags: parseTagsJson(tagsJson),
            searchable_text: searchableText,
          });
          try {
            await client.query(
              `UPDATE archive_files
               SET folder_path = $2, relative_path = $3, search_tsv = to_tsvector('simple', $4), updated_at = ${NOW_TEXT}
               WHERE id = $1 AND space_id = $5`,
              [fileId, nextFolder, nextRel, tsvInput, spaceId],
            );
          } catch (error) {
            if (isPgUniqueViolation(error)) {
              throw new ArchiveConflictError(`target file path conflict: ${nextRel}`, [nextRel]);
            }
            throw error;
          }
        }

        await client.query(
          `DELETE FROM archive_folders WHERE space_id = $1 AND (path = $2 OR path LIKE $3)`,
          [spaceId, fromPath, `${fromPath}/%`],
        );

        await bumpSpaceDataRevisionTx(client, spaceId);
        return {
          from_path: fromPath,
          to_path: toPath,
          moved_folders: subFolders.length,
          moved_files: files.length,
        };
      });
    },

    async deleteArchiveFolder(
      folderPathRaw: string,
      mode: FolderDeleteMode,
      targetFolderRaw?: string,
    ): Promise<DeleteArchiveFolderResult> {
      const folderPath = validateArchiveFolderPath(folderPathRaw);
      const fallbackParent = parentFolderOf(folderPath);
      const targetFolder =
        targetFolderRaw !== undefined ? normalizeArchiveFolderPath(targetFolderRaw) : fallbackParent;

      return withTransaction(pool, async (client) => {
        const exists = await queryOne(
          client,
          `SELECT path FROM archive_folders WHERE space_id = $1 AND path = $2 FOR UPDATE`,
          [spaceId, folderPath],
        );
        if (!exists) throw new ArchiveNotFoundError(`folder not found: ${folderPath}`);

        const subFolders = await queryRows<[string]>(
          client,
          `SELECT path FROM archive_folders WHERE space_id = $1 AND (path = $2 OR path LIKE $3)`,
          [spaceId, folderPath, `${folderPath}/%`],
        );
        const files = await queryRows<[string, string, string, string, string, string, string, string]>(
          client,
          `SELECT id, folder_path, filename, storage_backend, storage_key, COALESCE(title, ''), COALESCE(tags_json, '[]'), COALESCE(searchable_text, '') FROM archive_files
           WHERE space_id = $1 AND (folder_path = $2 OR folder_path LIKE $3) AND COALESCE(deleted_at, '') = '' FOR UPDATE`,
          [spaceId, folderPath, `${folderPath}/%`],
        );

        if (mode === "empty") {
          if (subFolders.length > 1 || files.length > 0) {
            throw new ArchiveConflictError("folder is not empty");
          }
          await client.query(`DELETE FROM archive_folders WHERE space_id = $1 AND path = $2`, [
            spaceId,
            folderPath,
          ]);
          await bumpSpaceDataRevisionTx(client, spaceId);
          return {
            path: folderPath,
            mode,
            deleted_folders: 1,
            moved_files: 0,
            deleted_files: 0,
            removed_storage_refs: [],
          };
        }

        if (mode === "move_to_parent") {
          if (targetFolder === folderPath || targetFolder.startsWith(`${folderPath}/`)) {
            throw new ArchiveValidationError("target_folder cannot be inside the deleted folder");
          }
          if (targetFolder) await ensureArchiveFoldersTx(client, [targetFolder], spaceId);

          // Pre-check all target file paths before mutating
          const nextMoves: Array<{
            fileId: string;
            nextFolder: string;
            nextRel: string;
            tsvInput: string;
          }> = [];
          for (const [fileId, oldFolder, filename, , , title, tagsJson, searchableText] of files) {
            const subTail = oldFolder === folderPath ? "" : oldFolder.slice(folderPath.length + 1);
            const nextFolder = subTail ? (targetFolder ? `${targetFolder}/${subTail}` : subTail) : targetFolder;
            const nextRel = buildArchiveRelativePath(nextFolder, filename);
            const tsvInput = buildArchiveSearchTsvInput({
              filename,
              title,
              relative_path: nextRel,
              tags: parseTagsJson(tagsJson),
              searchable_text: searchableText,
            });
            nextMoves.push({ fileId, nextFolder, nextRel, tsvInput });
          }
          if (nextMoves.length > 0) {
            const conflictRows = await queryRows<[string]>(
              client,
              `SELECT relative_path FROM archive_files WHERE space_id = $1 AND relative_path = ANY($2::text[]) AND COALESCE(deleted_at, '') = ''`,
              [spaceId, nextMoves.map((m) => m.nextRel)],
            );
            if (conflictRows.length > 0) {
              const conflicts = conflictRows.map((r) => asString(r[0]));
              throw new ArchiveConflictError(
                `file already exists at target: ${conflicts[0]}`,
                conflicts,
              );
            }
          }

          // Preserve child subfolder hierarchy under targetFolder
          const childSubFolders = subFolders
            .map(([p]) => p)
            .filter((p) => p !== folderPath)
            .sort((a, b) => a.length - b.length);
          for (const oldChild of childSubFolders) {
            const subTail = oldChild.slice(folderPath.length + 1);
            const nextChild = targetFolder ? `${targetFolder}/${subTail}` : subTail;
            const metaRow = await queryOne<[string, string, number, string, string]>(
              client,
              `SELECT display_name, description, sort_order, sync_policy, created_at FROM archive_folders WHERE space_id = $1 AND path = $2`,
              [spaceId, oldChild],
            );
            await client.query(
              `INSERT INTO archive_folders (space_id, path, display_name, description, sort_order, sync_policy, created_at, updated_at)
               VALUES ($1, $2, $3, $4, $5, $6, $7, ${NOW_TEXT})
               ON CONFLICT (space_id, path) DO NOTHING`,
              [
                spaceId,
                nextChild,
                asString(metaRow?.[0]) || path.posix.basename(nextChild),
                asString(metaRow?.[1]),
                asNumber(metaRow?.[2]),
                asString(metaRow?.[3]) || "inherit",
                asString(metaRow?.[4]),
              ],
            );
          }

          for (const m of nextMoves) {
            await client.query(
              `UPDATE archive_files
               SET folder_path = $2, relative_path = $3, search_tsv = to_tsvector('simple', $4), updated_at = ${NOW_TEXT}
               WHERE id = $1 AND space_id = $5`,
              [m.fileId, m.nextFolder, m.nextRel, m.tsvInput, spaceId],
            );
          }
          const deletedFolders = await exec(
            client,
            `DELETE FROM archive_folders WHERE space_id = $1 AND (path = $2 OR path LIKE $3)`,
            [spaceId, folderPath, `${folderPath}/%`],
          );
          await bumpSpaceDataRevisionTx(client, spaceId);
          return {
            path: folderPath,
            mode,
            deleted_folders: deletedFolders,
            moved_files: files.length,
            deleted_files: 0,
            removed_storage_refs: [],
          };
        }

        // cascade
        const removedRefs: Array<{ storage_backend: ArchiveStorageBackend; storage_key: string }> = [];
        for (const [, , , backend, key] of files) {
          if ((backend === "local" || backend === "s3") && key) {
            removedRefs.push({ storage_backend: backend as ArchiveStorageBackend, storage_key: key });
          }
        }
        const cascadeFileIds = files.map(([id]) => id);
        if (cascadeFileIds.length > 0) {
          await client.query(
            `DELETE FROM mirror_links WHERE space_id = $1 AND target_type = 'archive_file' AND target_id = ANY($2::text[])`,
            [spaceId, cascadeFileIds],
          );
        }
        const deletedFiles = await exec(
          client,
          `DELETE FROM archive_files WHERE space_id = $1 AND (folder_path = $2 OR folder_path LIKE $3)`,
          [spaceId, folderPath, `${folderPath}/%`],
        );
        const deletedFolders = await exec(
          client,
          `DELETE FROM archive_folders WHERE space_id = $1 AND (path = $2 OR path LIKE $3)`,
          [spaceId, folderPath, `${folderPath}/%`],
        );
        await bumpSpaceDataRevisionTx(client, spaceId);
        return {
          path: folderPath,
          mode,
          deleted_folders: deletedFolders,
          moved_files: 0,
          deleted_files: deletedFiles,
          removed_storage_refs: removedRefs,
        };
      });
    },

    async listArchiveFiles(filter = {}): Promise<ArchiveFile[]> {
      const clauses: string[] = [`space_id = $1`];
      if (!filter.include_deleted) {
        clauses.push(`COALESCE(deleted_at, '') = ''`);
      }
      const params: unknown[] = [spaceId];
      if (filter.folder_path !== undefined && filter.folder_path !== "") {
        const norm = normalizeArchiveFolderPath(filter.folder_path);
        params.push(norm, `${norm}/%`);
        clauses.push(`(folder_path = $${params.length - 1} OR folder_path LIKE $${params.length})`);
      }
      if (filter.kind && filter.kind.trim()) {
        params.push(filter.kind.trim().toLowerCase());
        clauses.push(`kind = $${params.length}`);
      }
      if (filter.q && filter.q.trim()) {
        params.push(`%${filter.q.trim()}%`);
        clauses.push(`(filename ILIKE $${params.length} OR title ILIKE $${params.length} OR relative_path ILIKE $${params.length})`);
      }
      const where = `WHERE ${clauses.join(" AND ")}`;
      const rows = await queryRows(
        pool,
        `SELECT ${ARCHIVE_FILE_COLUMNS} FROM archive_files ${where} ORDER BY folder_path ASC, filename ASC`,
        params,
      );
      return rows.map(scanArchiveFile);
    },

    async getArchiveFile(id: string): Promise<ArchiveFile | null> {
      const row = await queryOne(
        pool,
        `SELECT ${ARCHIVE_FILE_COLUMNS} FROM archive_files WHERE id = $1 AND space_id = $2`,
        [id, spaceId],
      );
      return row ? scanArchiveFile(row) : null;
    },

    async getArchiveFilesByIds(ids: string[]): Promise<ArchiveFile[]> {
      const clean = [...new Set(ids.map((s) => s.trim()).filter(Boolean))];
      if (clean.length === 0) return [];
      const rows = await queryRows(
        pool,
        `SELECT ${ARCHIVE_FILE_COLUMNS} FROM archive_files
         WHERE space_id = $2 AND id = ANY($1::text[])`,
        [clean, spaceId],
      );
      return rows.map(scanArchiveFile);
    },

    async getArchiveFileByRelativePath(relativePath: string): Promise<ArchiveFile | null> {
      const cleaned = relativePath.trim().replace(/^\/+/, "");
      if (!cleaned) return null;
      const row = await queryOne(
        pool,
        `SELECT ${ARCHIVE_FILE_COLUMNS} FROM archive_files
         WHERE space_id = $1 AND relative_path = $2 AND COALESCE(deleted_at, '') = ''`,
        [spaceId, cleaned],
      );
      return row ? scanArchiveFile(row) : null;
    },

    async getArchiveFilesByRelativePaths(relativePaths: string[]): Promise<ArchiveFile[]> {
      const clean = [...new Set(relativePaths.map((s) => s.trim().replace(/^\/+/, "")).filter(Boolean))];
      if (clean.length === 0) return [];
      const rows = await queryRows(
        pool,
        `SELECT ${ARCHIVE_FILE_COLUMNS} FROM archive_files
         WHERE space_id = $1 AND relative_path = ANY($2::text[]) AND COALESCE(deleted_at, '') = ''`,
        [spaceId, clean],
      );
      return rows.map(scanArchiveFile);
    },

    async findArchiveFileBySha256(sha256: string, folderPath?: string): Promise<ArchiveFile | null> {
      const clean = sha256.trim();
      if (!clean) return null;
      if (folderPath !== undefined) {
        const norm = normalizeArchiveFolderPath(folderPath);
        const row = await queryOne(
          pool,
          `SELECT ${ARCHIVE_FILE_COLUMNS} FROM archive_files
           WHERE space_id = $1 AND sha256 = $2 AND folder_path = $3 AND COALESCE(deleted_at, '') = ''
           ORDER BY created_at ASC LIMIT 1`,
          [spaceId, clean, norm],
        );
        if (row) return scanArchiveFile(row);
      }
      const row = await queryOne(
        pool,
        `SELECT ${ARCHIVE_FILE_COLUMNS} FROM archive_files
         WHERE space_id = $1 AND sha256 = $2 AND COALESCE(deleted_at, '') = ''
         ORDER BY created_at ASC LIMIT 1`,
        [spaceId, clean],
      );
      return row ? scanArchiveFile(row) : null;
    },

    async getArchiveFileInlineBytes(id: string): Promise<Uint8Array | null> {
      const row = await queryOne<[Buffer | null]>(
        pool,
        `SELECT inline_bytes FROM archive_files WHERE id = $1 AND space_id = $2`,
        [id, spaceId],
      );
      if (!row || !row[0]) return null;
      return new Uint8Array(row[0]);
    },

    async createArchiveFile(
      file: ArchiveFile,
      inlineBytes: Uint8Array | null,
      searchableText = "",
    ): Promise<ArchiveFile> {
      const folderPath = normalizeArchiveFolderPath(file.folder_path);
      const filename = validateArchiveFilename(file.filename);
      const relPath = buildArchiveRelativePath(folderPath, filename);
      const id = file.id || randomUUID();
      const targetSpace = file.space_id || spaceId;

      const tsvInput = buildArchiveSearchTsvInput({
        filename,
        title: file.title ?? "",
        relative_path: relPath,
        tags: file.tags ?? [],
        searchable_text: searchableText,
      });

      return withTransaction(pool, async (client) => {
        if (folderPath) await ensureArchiveFoldersTx(client, [folderPath], targetSpace);
        try {
          const row = await queryOne(
            client,
            `INSERT INTO archive_files (
              id, space_id, folder_path, filename, title, relative_path, media_type, kind, size, sha256,
              storage_backend, storage_key, inline_bytes, searchable_text, origin, source_ref, ingest_job_id,
              tags_json, metadata_json, sync_policy, sync_status, ingested_sha256, last_synced_at, last_review_id, deleted_at,
              search_tsv, created_at, updated_at
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,to_tsvector('simple', $26),${NOW_TEXT},${NOW_TEXT})
            RETURNING ${ARCHIVE_FILE_COLUMNS}`,
            [
              id,
              targetSpace,
              folderPath,
              filename,
              file.title ?? "",
              relPath,
              file.media_type,
              file.kind,
              file.size,
              file.sha256,
              file.storage_backend,
              file.storage_key,
              inlineBytes ? Buffer.from(inlineBytes) : null,
              searchableText,
              file.origin,
              file.source_ref,
              file.ingest_job_id,
              JSON.stringify(file.tags ?? []),
              JSON.stringify(file.metadata ?? {}),
              file.sync_policy ?? "inherit",
              file.sync_status ?? "untracked",
              file.ingested_sha256 ?? "",
              file.last_synced_at ?? "",
              file.last_review_id ?? "",
              file.deleted_at ?? "",
              tsvInput,
            ],
          );
          if (!row) throw new Error("create archive file failed");
          await bumpSpaceDataRevisionTx(client, spaceId);
          return scanArchiveFile(row);
        } catch (error) {
          if (isPgUniqueViolation(error)) {
            throw new ArchiveConflictError(`archive file already exists: ${relPath}`);
          }
          throw error;
        }
      });
    },

    async updateArchiveFileLocation(id: string, folderPathRaw: string, filenameRaw: string): Promise<ArchiveFile> {
      const folderPath = normalizeArchiveFolderPath(folderPathRaw);
      const filename = validateArchiveFilename(filenameRaw);
      const relPath = buildArchiveRelativePath(folderPath, filename);

      return withTransaction(pool, async (client) => {
        const existing = await queryOne<[string, string, string, string]>(
          client,
          `SELECT id, COALESCE(title, ''), COALESCE(tags_json, '[]'), COALESCE(searchable_text, '')
           FROM archive_files WHERE id = $1 AND space_id = $2 AND COALESCE(deleted_at, '') = '' FOR UPDATE`,
          [id, spaceId],
        );
        if (!existing) throw new ArchiveNotFoundError(`archive file not found: ${id}`);
        if (folderPath) await ensureArchiveFoldersTx(client, [folderPath], spaceId);
        const tsvInput = buildArchiveSearchTsvInput({
          filename,
          title: asString(existing[1]),
          relative_path: relPath,
          tags: parseTagsJson(asString(existing[2])),
          searchable_text: asString(existing[3]),
        });
        try {
          const row = await queryOne(
            client,
            `UPDATE archive_files
             SET folder_path = $2, filename = $3, relative_path = $4, search_tsv = to_tsvector('simple', $5), updated_at = ${NOW_TEXT}
             WHERE id = $1 AND space_id = $6
             RETURNING ${ARCHIVE_FILE_COLUMNS}`,
            [id, folderPath, filename, relPath, tsvInput, spaceId],
          );
          if (!row) throw new ArchiveNotFoundError(`archive file not found: ${id}`);
          await bumpSpaceDataRevisionTx(client, spaceId);
          return scanArchiveFile(row);
        } catch (error) {
          if (isPgUniqueViolation(error)) {
            throw new ArchiveConflictError(`archive file already exists: ${relPath}`);
          }
          throw error;
        }
      });
    },

    async setArchiveFileIngestJobId(id: string, jobId: string): Promise<void> {
      if (!id || !jobId) return;
      await exec(
        pool,
        `UPDATE archive_files SET ingest_job_id = $2, updated_at = ${NOW_TEXT} WHERE id = $1 AND space_id = $3`,
        [id, jobId, spaceId],
      );
    },

    async updateArchiveFileTitle(id: string, title: string): Promise<ArchiveFile | null> {
      const cleanTitle = title.trim();
      const existing = await queryOne<[string, string, string, string]>(
        pool,
        `SELECT filename, relative_path, COALESCE(tags_json, '[]'), COALESCE(searchable_text, '')
         FROM archive_files WHERE id = $1 AND space_id = $2`,
        [id, spaceId],
      );
      if (!existing) return null;
      const tsvInput = buildArchiveSearchTsvInput({
        filename: asString(existing[0]),
        title: cleanTitle,
        relative_path: asString(existing[1]),
        tags: parseTagsJson(asString(existing[2])),
        searchable_text: asString(existing[3]),
      });
      const row = await queryOne(
        pool,
        `UPDATE archive_files SET title = $2, search_tsv = to_tsvector('simple', $3), updated_at = ${NOW_TEXT} WHERE id = $1 AND space_id = $4 RETURNING ${ARCHIVE_FILE_COLUMNS}`,
        [id, cleanTitle, tsvInput, spaceId],
      );
      return row ? scanArchiveFile(row) : null;
    },

    async updateArchiveFileMeta(
      id: string,
      patch: {
        title?: string;
        source_ref?: string;
        tags?: string[];
        metadata?: ArchiveNodeMetadata;
        sync_policy?: ArchiveNodeSyncPolicy;
      },
    ): Promise<ArchiveFile | null> {
      const existingRow = await queryOne(
        pool,
        `SELECT ${ARCHIVE_FILE_COLUMNS}, COALESCE(searchable_text, '') FROM archive_files WHERE id = $1 AND space_id = $2`,
        [id, spaceId],
      );
      if (!existingRow) return null;
      const existing = scanArchiveFile(existingRow);
      const searchableText = asString(existingRow[25]);
      const nextTitle = patch.title !== undefined ? patch.title.trim() : (existing.title ?? "");
      const nextSourceRef =
        patch.source_ref !== undefined ? patch.source_ref.trim() : (existing.source_ref ?? "");
      const nextTags = patch.tags !== undefined ? patch.tags : (existing.tags ?? []);
      const nextMetadata = patch.metadata !== undefined ? patch.metadata : (existing.metadata ?? {});
      const nextSyncPolicy =
        patch.sync_policy !== undefined ? patch.sync_policy : (existing.sync_policy ?? "inherit");
      const tsvInput = buildArchiveSearchTsvInput({
        filename: existing.filename,
        title: nextTitle,
        relative_path: existing.relative_path,
        tags: nextTags,
        searchable_text: searchableText,
      });
      const row = await queryOne(
        pool,
        `UPDATE archive_files
         SET title = $2, source_ref = $3, tags_json = $4, metadata_json = $5, sync_policy = $6,
             search_tsv = to_tsvector('simple', $7), updated_at = ${NOW_TEXT}
         WHERE id = $1 AND space_id = $8
         RETURNING ${ARCHIVE_FILE_COLUMNS}`,
        [
          id,
          nextTitle,
          nextSourceRef,
          JSON.stringify(nextTags),
          JSON.stringify(nextMetadata),
          nextSyncPolicy,
          tsvInput,
          spaceId,
        ],
      );
      if (row) {
        await bumpSpaceDataRevisionTx(pool, spaceId);
      }
      return row ? scanArchiveFile(row) : null;
    },

    async updateArchiveFileSyncState(
      id: string,
      patch: {
        sync_status?: ArchiveSyncStatus;
        ingested_sha256?: string;
        last_synced_at?: string;
        last_review_id?: string;
        ingest_job_id?: string;
      },
    ): Promise<ArchiveFile | null> {
      const existing = await this.getArchiveFile(id);
      if (!existing) return null;
      const row = await queryOne(
        pool,
        `UPDATE archive_files
         SET sync_status = $2,
             ingested_sha256 = $3,
             last_synced_at = $4,
             last_review_id = $5,
             ingest_job_id = $6,
             updated_at = ${NOW_TEXT}
         WHERE id = $1 AND space_id = $7
         RETURNING ${ARCHIVE_FILE_COLUMNS}`,
        [
          id,
          patch.sync_status !== undefined ? patch.sync_status : (existing.sync_status ?? "untracked"),
          patch.ingested_sha256 !== undefined ? patch.ingested_sha256 : (existing.ingested_sha256 ?? ""),
          patch.last_synced_at !== undefined ? patch.last_synced_at : (existing.last_synced_at ?? ""),
          patch.last_review_id !== undefined ? patch.last_review_id : (existing.last_review_id ?? ""),
          patch.ingest_job_id !== undefined ? patch.ingest_job_id : existing.ingest_job_id,
          spaceId,
        ],
      );
      return row ? scanArchiveFile(row) : null;
    },

    async mergeDuplicateArchiveFiles(
      keepId: string,
      dropIds: string[],
      patch?: { folderPath?: string; filename?: string; title?: string },
    ): Promise<ArchiveFile> {
      const cleanDrops = dropIds.filter((id) => id && id !== keepId);
      return withTransaction(pool, async (client) => {
        const keeperRow = await queryOne(
          client,
          `SELECT ${ARCHIVE_FILE_COLUMNS}, COALESCE(searchable_text, '') FROM archive_files WHERE id = $1 AND space_id = $2 FOR UPDATE`,
          [keepId, spaceId],
        );
        if (!keeperRow) throw new ArchiveNotFoundError(`archive file not found: ${keepId}`);
        let keeper = scanArchiveFile(keeperRow);
        const keeperSearchable = asString(keeperRow[25]);

        for (const dropId of cleanDrops) {
          await client.query(
            `INSERT INTO document_archive_sources (document_id, archive_file_id, change_set_id, relation, created_at)
             SELECT das.document_id, $2, das.change_set_id, das.relation, das.created_at
             FROM document_archive_sources das
             JOIN archive_files af ON af.id = das.archive_file_id AND af.space_id = $3
             WHERE das.archive_file_id = $1
             ON CONFLICT (document_id, archive_file_id) DO NOTHING`,
            [dropId, keepId, spaceId],
          );
          await client.query(
            `UPDATE change_sets SET archive_file_id = $2 WHERE archive_file_id = $1 AND space_id = $3`,
            [dropId, keepId, spaceId],
          );
          await client.query(
            `UPDATE ingest_jobs SET archive_file_id = $2 WHERE archive_file_id = $1 AND space_id = $3`,
            [dropId, keepId, spaceId],
          );
          await client.query(
            `UPDATE ingest_reviews SET archive_file_id = $2 WHERE archive_file_id = $1 AND space_id = $3`,
            [dropId, keepId, spaceId],
          );
          await client.query(
            `DELETE FROM mirror_links d
             USING mirror_links k
             WHERE d.space_id = $3 AND k.space_id = $3
               AND d.target_type = 'archive_file' AND d.target_id = $1
               AND k.target_type = 'archive_file' AND k.target_id = $2
               AND d.source_item_id = k.source_item_id
               AND d.relation = k.relation`,
            [dropId, keepId, spaceId],
          );
          await client.query(
            `UPDATE mirror_links
             SET target_id = $2
             WHERE space_id = $3 AND target_type = 'archive_file' AND target_id = $1`,
            [dropId, keepId, spaceId],
          );
          await client.query(`DELETE FROM archive_files WHERE id = $1 AND space_id = $2`, [dropId, spaceId]);
        }

        const nextFolder = patch?.folderPath !== undefined ? normalizeArchiveFolderPath(patch.folderPath) : keeper.folder_path;
        const nextFilename = patch?.filename !== undefined ? validateArchiveFilename(patch.filename) : keeper.filename;
        const nextTitle = patch?.title !== undefined ? patch.title.trim() : (keeper.title ?? "");
        const nextRel = buildArchiveRelativePath(nextFolder, nextFilename);
        if (nextFolder) await ensureArchiveFoldersTx(client, [nextFolder], spaceId);
        const tsvInput = buildArchiveSearchTsvInput({
          filename: nextFilename,
          title: nextTitle,
          relative_path: nextRel,
          tags: keeper.tags ?? [],
          searchable_text: keeperSearchable,
        });

        const updatedRow = await queryOne(
          client,
          `UPDATE archive_files
           SET folder_path = $2, filename = $3, relative_path = $4, title = $5,
               search_tsv = to_tsvector('simple', $6), updated_at = ${NOW_TEXT}
           WHERE id = $1 AND space_id = $7
           RETURNING ${ARCHIVE_FILE_COLUMNS}`,
          [keepId, nextFolder, nextFilename, nextRel, nextTitle, tsvInput, spaceId],
        );
        if (updatedRow) keeper = scanArchiveFile(updatedRow);
        return keeper;
      });
    },

    async updateArchiveFileContentMeta(id, patch): Promise<ArchiveFile> {
      const existingRow = await queryOne(
        pool,
        `SELECT ${ARCHIVE_FILE_COLUMNS}, COALESCE(searchable_text, '') FROM archive_files WHERE id = $1 AND space_id = $2`,
        [id, spaceId],
      );
      if (!existingRow) throw new ArchiveNotFoundError(`archive file not found: ${id}`);
      const existing = scanArchiveFile(existingRow);
      const nextSearchable = patch.searchable_text ?? asString(existingRow[25]);
      const tsvInput = buildArchiveSearchTsvInput({
        filename: existing.filename,
        title: existing.title ?? "",
        relative_path: existing.relative_path,
        tags: existing.tags ?? [],
        searchable_text: nextSearchable,
      });
      const row = await queryOne(
        pool,
        `UPDATE archive_files
         SET size = $2,
             sha256 = $3,
             storage_backend = $4,
             storage_key = $5,
             inline_bytes = $6,
             media_type = COALESCE($7, media_type),
             kind = COALESCE($8, kind),
             searchable_text = COALESCE($9, searchable_text),
             search_tsv = to_tsvector('simple', $10),
             updated_at = ${NOW_TEXT}
         WHERE id = $1 AND space_id = $11
         RETURNING ${ARCHIVE_FILE_COLUMNS}`,
        [
          id,
          patch.size,
          patch.sha256,
          patch.storage_backend,
          patch.storage_key,
          patch.inline_bytes ? Buffer.from(patch.inline_bytes) : null,
          patch.media_type ?? null,
          patch.kind ?? null,
          patch.searchable_text ?? null,
          tsvInput,
          spaceId,
        ],
      );
      if (!row) throw new ArchiveNotFoundError(`archive file not found: ${id}`);
      return scanArchiveFile(row);
    },

    async listArchiveFilesMissingSearchText(limit = 50): Promise<ArchiveFile[]> {
      const safeLimit = Math.max(1, Math.min(500, limit));
      const rows = await queryRows(
        pool,
        `SELECT ${ARCHIVE_FILE_COLUMNS} FROM archive_files
         WHERE space_id = $1 AND searchable_text IS NULL
         ORDER BY updated_at DESC
         LIMIT $2`,
        [spaceId, safeLimit],
      );
      return rows.map(scanArchiveFile);
    },

    async updateArchiveFileSearchableText(id: string, searchableText: string): Promise<void> {
      const existing = await queryOne<[string, string, string, string]>(
        pool,
        `SELECT filename, COALESCE(title, ''), relative_path, COALESCE(tags_json, '[]')
         FROM archive_files WHERE id = $1 AND space_id = $2`,
        [id, spaceId],
      );
      const tsvInput = buildArchiveSearchTsvInput({
        filename: asString(existing?.[0]),
        title: asString(existing?.[1]),
        relative_path: asString(existing?.[2]),
        tags: parseTagsJson(asString(existing?.[3])),
        searchable_text: searchableText,
      });
      await exec(
        pool,
        `UPDATE archive_files SET searchable_text = $2, search_tsv = to_tsvector('simple', $3) WHERE id = $1 AND space_id = $4`,
        [id, searchableText, tsvInput, spaceId],
      );
    },

    async searchArchiveFiles(
      query: string,
      options: ArchiveSearchOptions = {},
    ): Promise<ArchiveSearchHit[]> {
      const trimmed = query.trim();
      if (!trimmed || spaceIds.length === 0) return [];
      const safeLimit = Math.max(1, Math.min(100, options.limit ?? 20));
      const matchMode = options.match ?? "fuzzy";
      const caseSensitive = Boolean(options.case_sensitive);
      if (matchMode === "regex") {
        validateSearchRegex(trimmed);
      }

      const likePattern = `%${escapeLikePattern(trimmed)}%`;
      const baseArgs: unknown[] = [trimmed, likePattern, spaceIds];
      const clauses: string[] = [`space_id = ANY($3::text[])`, `COALESCE(deleted_at, '') = ''`];
      if (options.kind && options.kind.trim() && options.kind.trim().toLowerCase() !== "all") {
        baseArgs.push(options.kind.trim().toLowerCase());
        clauses.push(`kind = $${baseArgs.length}`);
      }
      if (options.folder_path !== undefined && options.folder_path.trim() !== "") {
        const norm = normalizeArchiveFolderPath(options.folder_path);
        baseArgs.push(norm, `${norm}/%`);
        clauses.push(`(folder_path = $${baseArgs.length - 1} OR folder_path LIKE $${baseArgs.length})`);
      }
      if (options.origin && options.origin.trim()) {
        baseArgs.push(options.origin.trim());
        clauses.push(`origin = $${baseArgs.length}`);
      }
      if (options.media_type && options.media_type.trim()) {
        baseArgs.push(`%${escapeLikePattern(options.media_type.trim())}%`);
        clauses.push(`media_type ILIKE $${baseArgs.length} ESCAPE '\\'`);
      }
      if (options.unlinked_only) {
        clauses.push(
          `NOT EXISTS (SELECT 1 FROM document_archive_sources das WHERE das.archive_file_id = archive_files.id)`,
        );
      }
      if (options.updated_after && options.updated_after.trim()) {
        baseArgs.push(options.updated_after.trim());
        clauses.push(`updated_at >= $${baseArgs.length}`);
      }
      if (options.updated_before && options.updated_before.trim()) {
        baseArgs.push(options.updated_before.trim());
        clauses.push(`updated_at <= $${baseArgs.length}`);
      }
      const cleanTags = [...new Set((options.tags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean))];
      if (cleanTags.length > 0) {
        const tagConds = cleanTags.map((tag) => {
          baseArgs.push(tag);
          return `EXISTS (SELECT 1 FROM jsonb_array_elements_text(COALESCE(NULLIF(tags_json, ''), '[]')::jsonb) AS t WHERE lower(t) = $${baseArgs.length})`;
        });
        clauses.push(`(${tagConds.join(options.tag_mode === "all" ? " AND " : " OR ")})`);
      }

      const buildQueryRows = async (): Promise<unknown[][]> => {
        const metaHitExpr = `(filename ILIKE $2 ESCAPE '\\' OR COALESCE(title, '') ILIKE $2 ESCAPE '\\' OR relative_path ILIKE $2 ESCAPE '\\' OR COALESCE(tags_json, '[]') ILIKE $2 ESCAPE '\\')`;

        if (matchMode === "phrase" || matchMode === "regex") {
          const op =
            matchMode === "regex"
              ? caseSensitive
                ? "~"
                : "~*"
              : caseSensitive
                ? "LIKE"
                : "ILIKE";
          const esc = matchMode === "phrase" ? " ESCAPE '\\'" : "";
          const patParam = matchMode === "regex" ? "$1" : "$2";
          const exactWhere = `(filename ${op} ${patParam}${esc} OR COALESCE(title, '') ${op} ${patParam}${esc} OR relative_path ${op} ${patParam}${esc} OR COALESCE(tags_json, '[]') ${op} ${patParam}${esc} OR COALESCE(searchable_text, '') ${op} ${patParam}${esc})`;
          const filterSql = clauses.length > 0 ? `AND ${clauses.join(" AND ")}` : "";
          const limitParam = `$${baseArgs.length + 1}`;
          const sql = `
            SELECT ${ARCHIVE_FILE_COLUMNS},
              COALESCE(searchable_text, ''),
              (CASE WHEN filename ${op} ${patParam}${esc} THEN 2.0
                    WHEN COALESCE(title, '') ${op} ${patParam}${esc} THEN 1.5
                    WHEN COALESCE(tags_json, '[]') ${op} ${patParam}${esc} THEN 1.25
                    WHEN relative_path ${op} ${patParam}${esc} THEN 1.0
                    ELSE 0.5 END) AS score,
              (CASE
                 WHEN (filename ${op} ${patParam}${esc} OR COALESCE(title, '') ${op} ${patParam}${esc} OR relative_path ${op} ${patParam}${esc} OR COALESCE(tags_json, '[]') ${op} ${patParam}${esc})
                  AND COALESCE(searchable_text, '') ${op} ${patParam}${esc} THEN 3
                 WHEN (filename ${op} ${patParam}${esc} OR COALESCE(title, '') ${op} ${patParam}${esc} OR relative_path ${op} ${patParam}${esc} OR COALESCE(tags_json, '[]') ${op} ${patParam}${esc}) THEN 2
                 ELSE 1
               END) AS tier
            FROM archive_files
            WHERE ${exactWhere}
            ${filterSql}
            ORDER BY tier DESC, score DESC, updated_at DESC
            LIMIT ${limitParam}`;
          return queryRows(pool, sql, [...baseArgs, safeLimit]);
        }

        const tokenCols = [
          "filename",
          "COALESCE(title, '')",
          "relative_path",
          "COALESCE(tags_json, '[]')",
          "COALESCE(searchable_text, '')",
        ];
        const tokens = tokenizeSearchQuery(trimmed);
        const requireAll = matchMode === "all_terms";
        const tokenArgs = [...baseArgs];
        const tokenMatch = buildTokenGroupMatchSql(tokens.groups, tokenCols, tokenArgs, requireAll);
        const tsq = buildTsqueryFromGroups(tokens.groups, requireAll);
        const coverageQueries = buildCoverageTermTsqueries(tokens.flatTerms);
        const filterSql = clauses.length > 0 ? `AND ${clauses.join(" AND ")}` : "";

        const ftsArgs = [...tokenArgs];
        let tsqIdx = 0;
        let coverageExpr = "1.0";
        if (tsq) {
          ftsArgs.push(tsq);
          tsqIdx = ftsArgs.length;
          if (coverageQueries.length > 1) {
            const covParts = coverageQueries.map((q) => {
              ftsArgs.push(q);
              return `CASE WHEN search_tsv @@ to_tsquery('simple', $${ftsArgs.length}) THEN 1.0 ELSE 0.0 END`;
            });
            coverageExpr = `(0.25 + 0.75 * (${covParts.join(" + ")}) / ${coverageQueries.length}.0)`;
          }
        }
        const ftsLimitParam = `$${ftsArgs.length + 1}`;
        const ftsFinalArgs = [...ftsArgs, safeLimit];

        const groupScore = tokenMatch.whereSql ? `(${tokenMatch.groupHitExpr}) * 0.25 + ` : "";
        const tsvMatchSql = tsqIdx > 0 ? `(search_tsv IS NOT NULL AND search_tsv @@ to_tsquery('simple', $${tsqIdx}))` : "";
        const legacyFtsSql = `(search_tsv IS NULL AND (to_tsvector('simple', COALESCE(searchable_text, '')) @@ websearch_to_tsquery('simple', $1) OR COALESCE(searchable_text, '') ILIKE $2 ESCAPE '\\' ${tokenMatch.whereSql ? `OR ${tokenMatch.whereSql}` : ""}))`;
        const legacyAllTermsSql = tokenMatch.whereSql ? `(search_tsv IS NULL AND (${tokenMatch.whereSql}))` : legacyFtsSql;

        const ftsWhere = requireAll
          ? tsvMatchSql
            ? `(${tsvMatchSql} OR ${legacyAllTermsSql})`
            : tokenMatch.whereSql || legacyFtsSql
          : `(
              ${tsvMatchSql ? `${tsvMatchSql} OR ` : ""}${legacyFtsSql}
              OR filename ILIKE $2 ESCAPE '\\'
              OR COALESCE(title, '') ILIKE $2 ESCAPE '\\'
              OR relative_path ILIKE $2 ESCAPE '\\'
              OR COALESCE(tags_json, '[]') ILIKE $2 ESCAPE '\\'
            )`;

        const rankExpr =
          tsqIdx > 0
            ? `CASE WHEN search_tsv IS NOT NULL THEN COALESCE(ts_rank_cd(search_tsv, to_tsquery('simple', $${tsqIdx})), 0.0) * ${coverageExpr} ELSE ts_rank_cd(to_tsvector('simple', COALESCE(searchable_text, '')), websearch_to_tsquery('simple', $1)) END`
            : `ts_rank_cd(to_tsvector('simple', COALESCE(searchable_text, '')), websearch_to_tsquery('simple', $1))`;

        const contentHitTierExpr =
          tsqIdx > 0
            ? `((search_tsv IS NOT NULL AND search_tsv @@ to_tsquery('simple', $${tsqIdx})) OR COALESCE(searchable_text, '') ILIKE $2 ESCAPE '\\')`
            : `(to_tsvector('simple', COALESCE(searchable_text, '')) @@ websearch_to_tsquery('simple', $1) OR COALESCE(searchable_text, '') ILIKE $2 ESCAPE '\\')`;

        const ftsSql = `
          SELECT ${ARCHIVE_FILE_COLUMNS},
            COALESCE(searchable_text, ''),
            (${groupScore}${rankExpr}
             + CASE WHEN filename ILIKE $2 ESCAPE '\\' THEN 2.0
                    WHEN COALESCE(title, '') ILIKE $2 ESCAPE '\\' THEN 1.5
                    WHEN COALESCE(tags_json, '[]') ILIKE $2 ESCAPE '\\' THEN 1.25
                    WHEN relative_path ILIKE $2 ESCAPE '\\' THEN 1.0
                    ELSE 0.0 END) AS score,
            (CASE
               WHEN ${metaHitExpr} AND ${contentHitTierExpr} THEN 3
               WHEN ${metaHitExpr} THEN 2
               ELSE 1
             END) AS tier
          FROM archive_files
          WHERE ${ftsWhere}
          ${filterSql}
          ORDER BY tier DESC, score DESC, updated_at DESC
          LIMIT ${ftsLimitParam}`;

        const likeLimitParam = `$${tokenArgs.length + 1}`;
        const likeArgs = [...tokenArgs, safeLimit];
        const likeWhere =
          requireAll && tokenMatch.whereSql
            ? tokenMatch.whereSql
            : `(
                filename ILIKE $2 ESCAPE '\\'
                OR COALESCE(title, '') ILIKE $2 ESCAPE '\\'
                OR relative_path ILIKE $2 ESCAPE '\\'
                OR COALESCE(tags_json, '[]') ILIKE $2 ESCAPE '\\'
                OR COALESCE(searchable_text, '') ILIKE $2 ESCAPE '\\'
                ${tokenMatch.whereSql ? `OR ${tokenMatch.whereSql}` : ""}
              )`;

        const likeSql = `
          SELECT ${ARCHIVE_FILE_COLUMNS},
            COALESCE(searchable_text, ''),
            (${groupScore}CASE WHEN filename ILIKE $2 ESCAPE '\\' THEN 2.0
                  WHEN COALESCE(title, '') ILIKE $2 ESCAPE '\\' THEN 1.5
                  WHEN COALESCE(tags_json, '[]') ILIKE $2 ESCAPE '\\' THEN 1.25
                  WHEN relative_path ILIKE $2 ESCAPE '\\' THEN 1.0
                  ELSE 0.5 END) AS score,
            (CASE
               WHEN ${metaHitExpr}
                AND COALESCE(searchable_text, '') ILIKE $2 ESCAPE '\\' THEN 3
               WHEN ${metaHitExpr} THEN 2
               ELSE 1
             END) AS tier
          FROM archive_files
          WHERE ${likeWhere}
          ${filterSql}
          ORDER BY tier DESC, score DESC, updated_at DESC
          LIMIT ${likeLimitParam}`;

        try {
          return await queryRows(pool, ftsSql, ftsFinalArgs);
        } catch {
          return await queryRows(pool, likeSql, likeArgs);
        }
      };

      const rows = await buildQueryRows();
      const lowerQ = trimmed.toLowerCase();
      return rows.map((row) => {
        const file = scanArchiveFile(row);
        const searchableText = asString(row[25]);
        const score = Number(row[26] ?? 0);
        const tier = asNumber(row[27]);
        const nameHit = file.filename.toLowerCase().includes(lowerQ);
        const titleHit = (file.title ?? "").toLowerCase().includes(lowerQ);
        const pathHit = file.relative_path.toLowerCase().includes(lowerQ);
        const contentHit = tier === 3 || (!nameHit && !titleHit && !pathHit);
        let matchType: ArchiveSearchMatchType = "content";
        if ((nameHit || titleHit || pathHit) && contentHit) matchType = "both";
        else if (nameHit) matchType = "filename";
        else if (titleHit) matchType = "title";
        else if (pathHit) matchType = "path";

        const snippet = contentHit
          ? extractSearchSnippet(searchableText, trimmed, 180)
          : extractSearchSnippet(searchableText, "", 140);
        let matchedLines: MatchedLine[] | undefined;
        if (matchMode === "phrase" || matchMode === "regex") {
          matchedLines = extractMatchedLines(searchableText, trimmed, matchMode, caseSensitive);
        }
        return {
          file,
          space_id: file.space_id,
          match_type: matchType,
          snippet,
          score,
          ...(matchedLines && matchedLines.length > 0 ? { matched_lines: matchedLines } : {}),
        };
      });
    },

    async softDeleteArchiveFile(id: string): Promise<ArchiveFile | null> {
      return withTransaction(pool, async (client) => {
        const row = await queryOne(
          client,
          `UPDATE archive_files
           SET deleted_at = ${NOW_TEXT}, sync_status = 'pending', updated_at = ${NOW_TEXT}
           WHERE id = $1 AND space_id = $2 AND COALESCE(deleted_at, '') = ''
           RETURNING ${ARCHIVE_FILE_COLUMNS}`,
          [id, spaceId],
        );
        if (!row) return null;
        await client.query(
          `DELETE FROM mirror_links WHERE space_id = $1 AND target_type = 'archive_file' AND target_id = $2`,
          [spaceId, id],
        );
        await bumpSpaceDataRevisionTx(client, spaceId);
        return scanArchiveFile(row);
      });
    },

    async deleteArchiveFile(id: string): Promise<ArchiveFile | null> {
      const existing = await this.getArchiveFile(id);
      if (!existing) return null;
      await withTransaction(pool, async (client) => {
        await client.query(
          `DELETE FROM mirror_links WHERE space_id = $1 AND target_type = 'archive_file' AND target_id = $2`,
          [spaceId, id],
        );
        await client.query(`DELETE FROM archive_files WHERE id = $1 AND space_id = $2`, [id, spaceId]);
        await bumpSpaceDataRevisionTx(client, spaceId);
      });
      return existing;
    },

    async linkDocumentArchiveSource(
      documentId: string,
      archiveFileId: string,
      changeSetId = "",
      relation = "ingest_source",
    ): Promise<void> {
      const [docRow, fileRow] = await Promise.all([
        queryOne<[string]>(pool, `SELECT space_id FROM documents WHERE id = $1`, [documentId]),
        queryOne<[string]>(pool, `SELECT space_id FROM archive_files WHERE id = $1`, [archiveFileId]),
      ]);
      if (!docRow || asString(docRow[0]) !== spaceId) {
        throw new ArchiveValidationError(`document not found in space ${spaceId}: ${documentId}`);
      }
      if (!fileRow || asString(fileRow[0]) !== spaceId) {
        throw new ArchiveValidationError(`archive file not found in space ${spaceId}: ${archiveFileId}`);
      }
      await pool.query(
        `INSERT INTO document_archive_sources (document_id, archive_file_id, change_set_id, relation, created_at)
         VALUES ($1, $2, $3, $4, ${NOW_TEXT})
         ON CONFLICT (document_id, archive_file_id)
         DO UPDATE SET change_set_id = EXCLUDED.change_set_id, relation = EXCLUDED.relation`,
        [documentId, archiveFileId, changeSetId, relation],
      );
      await bumpSpaceDataRevisionTx(pool, spaceId);
    },

    async unlinkDocumentArchiveSource(documentId: string, archiveFileId: string): Promise<boolean> {
      const affected = await exec(
        pool,
        `DELETE FROM document_archive_sources das
         USING documents d
         WHERE das.document_id = d.id
           AND das.document_id = $1 AND das.archive_file_id = $2 AND d.space_id = $3`,
        [documentId, archiveFileId, spaceId],
      );
      if (affected > 0) {
        await bumpSpaceDataRevisionTx(pool, spaceId);
      }
      return affected > 0;
    },

    async listDocumentArchiveSources(documentId: string): Promise<ArchiveSourceSummary[]> {
      const rows = await queryRows(
        pool,
        `SELECT af.id, af.filename, af.folder_path, af.relative_path, af.kind, af.media_type,
                af.size, af.origin, das.relation, das.created_at,
                COALESCE(af.sync_status, 'untracked'), af.updated_at
         FROM document_archive_sources das
         JOIN documents d ON d.id = das.document_id AND d.space_id = $2
         JOIN archive_files af ON af.id = das.archive_file_id AND af.space_id = $2
         WHERE das.document_id = $1 AND COALESCE(af.deleted_at, '') = ''
         ORDER BY das.created_at DESC, af.filename ASC`,
        [documentId, spaceId],
      );
      return rows.map((row) => ({
        id: asString(row[0]),
        filename: asString(row[1]),
        folder_path: asString(row[2]),
        relative_path: asString(row[3]),
        kind: asString(row[4]) as ArchiveFileKind,
        media_type: asString(row[5]),
        size: asNumber(row[6]),
        origin: asString(row[7]) as ArchiveFileOrigin,
        relation: asString(row[8]),
        created_at: asUtcTimestamp(row[9]),
        sync_status: (asString(row[10]) || "untracked") as ArchiveSyncStatus,
        updated_at: asUtcTimestamp(row[11]),
      }));
    },

    async listDocumentArchiveSourceCountsBySpace(): Promise<Map<string, number>> {
      const rows = await queryRows(
        pool,
        `SELECT das.document_id, COUNT(*)::int
         FROM document_archive_sources das
         JOIN documents d ON d.id = das.document_id AND d.space_id = $1 AND COALESCE(d.deleted_at, '') = ''
         JOIN archive_files af ON af.id = das.archive_file_id AND af.space_id = $1 AND COALESCE(af.deleted_at, '') = ''
         GROUP BY das.document_id`,
        [spaceId],
      );
      const counts = new Map<string, number>();
      for (const row of rows) {
        const docId = asString(row[0]);
        if (!docId) continue;
        counts.set(docId, asNumber(row[1]));
      }
      return counts;
    },

    async listUnlinkedArchiveFiles(): Promise<ArchiveFile[]> {
      const rows = await queryRows(
        pool,
        `SELECT ${ARCHIVE_FILE_COLUMNS}
         FROM archive_files af
         WHERE af.space_id = $1
           AND COALESCE(af.deleted_at, '') = ''
           AND COALESCE(af.sync_policy, 'inherit') != 'ignore'
           AND NOT EXISTS (
             SELECT 1
             FROM document_archive_sources das
             JOIN documents d ON d.id = das.document_id
             WHERE das.archive_file_id = af.id
               AND COALESCE(d.deleted_at, '') = ''
           )
         ORDER BY af.updated_at DESC, af.relative_path ASC`,
        [spaceId],
      );
      return rows.map(scanArchiveFile);
    },

    async listArchiveFileDocuments(archiveFileId: string): Promise<ArchiveLinkedDocument[]> {
      const rows = await queryRows(
        pool,
        `SELECT d.id, COALESCE(d.title, d.filename), d.relative_path, COALESCE(d.page_type, ''),
                das.relation, das.created_at
         FROM document_archive_sources das
         JOIN archive_files af ON af.id = das.archive_file_id AND af.space_id = $2
         JOIN documents d ON d.id = das.document_id AND d.space_id = $2
         WHERE das.archive_file_id = $1
           AND COALESCE(d.deleted_at, '') = ''
         ORDER BY das.created_at DESC, d.relative_path ASC`,
        [archiveFileId, spaceId],
      );
      return rows.map((row) => ({
        document_id: asString(row[0]),
        title: asString(row[1]),
        relative_path: asString(row[2]),
        page_type: asString(row[3]),
        relation: asString(row[4]),
        created_at: asUtcTimestamp(row[5]),
      }));
    },
  };
}
