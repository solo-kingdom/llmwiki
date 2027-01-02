import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import type { Pool, PoolClient } from "pg";
import { chunkText, type ChunkConfig } from "../../engine/chunker.js";
import {
  rewriteReferenceEntryRawText,
  rewriteWikiPathLinks,
  type PathRewrite,
} from "../../engine/link_rewriter.js";
import { ReferenceParser } from "../../engine/references.js";
import {
  ancestorFolderPaths,
  folderPathFromWikiRelPath,
  isWikiSystemPath,
  normalizeFolderPath,
  RESERVED_TOP_LEVEL_WIKI_PAGES,
  validateFolderPath,
  validateOptionalFolderPath,
  WIKI_HIDDEN_SUBDIRS,
} from "../../engine/wiki_org.js";
import type { FolderStore } from "../interfaces.js";
import {
  DEFAULT_SPACE_ID,
  type DeleteFolderResult,
  type Document,
  type FolderDeleteMode,
  type MoveDocumentResult,
  type MoveFolderResult,
  type WikiFolder,
  type WikiFolderWithCounts,
} from "../types.js";
import { NOW_TEXT, asNumber, asString, asUtcTimestamp, exec, queryOne, queryRows, toDbUtcTimestamp, withTransaction } from "./sql.js";
import { loadChunkConfigTx, replaceChunksInTx } from "./chunks.js";
import { parseStringArrayJson } from "./doc_meta.js";
import { bumpSpaceDataRevisionTx } from "./lint_snapshots.js";

export class FolderValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FolderValidationError";
  }
}

export class FolderNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FolderNotFoundError";
  }
}

export class FolderConflictError extends Error {
  constructor(
    message: string,
    public readonly conflicts?: string[],
  ) {
    super(message);
    this.name = "FolderConflictError";
  }
}

function validateFolderOrThrow(raw: string): string {
  try {
    return validateFolderPath(raw);
  } catch (error) {
    throw new FolderValidationError(error instanceof Error ? error.message : String(error));
  }
}

function validateOptionalFolderOrThrow(raw: string): string {
  try {
    return validateOptionalFolderPath(raw);
  } catch (error) {
    throw new FolderValidationError(error instanceof Error ? error.message : String(error));
  }
}

function isHiddenFolderPath(folderPath: string): boolean {
  const first = folderPath.split("/")[0] ?? "";
  return WIKI_HIDDEN_SUBDIRS.has(first);
}

function scanFolder(row: unknown[]): WikiFolder {
  return {
    path: asString(row[0]),
    display_name: asString(row[1]),
    description: asString(row[2]),
    sort_order: asNumber(row[3]),
    created_at: asUtcTimestamp(row[4]),
    updated_at: asUtcTimestamp(row[5]),
  };
}

function dirFromRelPath(relPath: string): string {
  const dir = path.posix.dirname(relPath);
  if (dir === "." || dir === "/") return "/";
  return `/${dir.replace(/^\/+/, "")}/`;
}

function sha256(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

/**
 * If `relative_path` is held by a soft-deleted row (`deleted_at != ''`), rename
 * that soft-deleted row to `__deleted/<id>/<old_relative_path>` so active moves/creates
 * do not collide with the global UNIQUE constraint on `documents(relative_path)`.
 */
export async function releaseSoftDeletedPath(
  client: PoolClient,
  targetRelPath: string,
  spaceId = DEFAULT_SPACE_ID,
): Promise<void> {
  const existing = await queryOne<[string, string]>(
    client,
    `SELECT id, COALESCE(deleted_at, '') FROM documents WHERE space_id = $1 AND relative_path = $2 FOR UPDATE`,
    [spaceId, targetRelPath],
  );
  if (!existing) return;
  const id = asString(existing[0]);
  const deletedAt = asString(existing[1]);
  if (!deletedAt) {
    throw new FolderConflictError(`target path already exists: ${targetRelPath}`);
  }
  const archivedPath = `__deleted/${id}/${targetRelPath}`;
  await client.query(
    `UPDATE documents SET relative_path = $2, path = $3 WHERE id = $1 AND space_id = $4`,
    [id, archivedPath, dirFromRelPath(archivedPath), spaceId],
  );
}

export async function ensureFolderAncestorsTx(
  client: PoolClient,
  folderPath: string,
  spaceId = DEFAULT_SPACE_ID,
): Promise<void> {
  const ancestors = ancestorFolderPaths(folderPath);
  for (const anc of ancestors) {
    if (isHiddenFolderPath(anc)) continue;
    await client.query(
      `INSERT INTO wiki_folders (space_id, path) VALUES ($1, $2) ON CONFLICT (space_id, path) DO NOTHING`,
      [spaceId, anc],
    );
  }
}

async function insertRevisionInTx(
  client: PoolClient,
  spaceId: string,
  changeSetId: string,
  documentId: string,
  relPath: string,
  operation: "update" | "delete" | "move",
  title: string,
  content: string,
  metadata: string,
  contentHash: string,
  sourceKind: string,
  fileType: string,
  actor: string,
): Promise<void> {
  let parentId = "";
  let revisionNo = 1;
  const latest = await queryOne<[string, number]>(
    client,
    `SELECT id, revision_no FROM page_revisions WHERE document_id = $1 ORDER BY revision_no DESC LIMIT 1`,
    [documentId],
  );
  if (latest) {
    parentId = asString(latest[0]);
    const prev = asNumber(latest[1]);
    if (prev > 0) revisionNo = prev + 1;
  }
  await client.query(
    `INSERT INTO page_revisions (
      id, space_id, document_id, relative_path, revision_no, parent_revision_id,
      change_set_id, operation, title, content, metadata, content_hash,
      source_kind, file_type, actor
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
    [
      randomUUID(),
      spaceId,
      documentId,
      relPath,
      revisionNo,
      parentId,
      changeSetId,
      operation,
      title,
      content,
      metadata,
      contentHash,
      sourceKind,
      fileType,
      actor,
    ],
  );
}

async function rewriteLinksForMovedDocs(
  client: PoolClient,
  spaceId: string,
  changeSetId: string,
  rewrites: PathRewrite[],
  actor: string,
): Promise<string[]> {
  if (rewrites.length === 0) return [];
  const rows = await queryRows(
    client,
    `SELECT id, relative_path, COALESCE(title, ''), COALESCE(content, ''), COALESCE(metadata, ''),
      COALESCE(source_kind, ''), COALESCE(file_type, ''), COALESCE(version, 0)
     FROM documents
     WHERE space_id = $1 AND source_kind = 'wiki' AND status != 'failed' AND COALESCE(deleted_at, '') = ''
       AND relative_path NOT LIKE 'wiki/templates/%'`,
    [spaceId],
  );
  const updatedPaths: string[] = [];
  const updatedPathSet = new Set<string>();
  const affectedDocs = new Map<string, { id: string; relPath: string; path: string; filename: string; content: string }>();
  let chunkConfig: ChunkConfig | null = null;
  for (const row of rows) {
    const id = asString(row[0]);
    const relPath = asString(row[1]);
    const title = asString(row[2]);
    const content = asString(row[3]);
    const metadata = asString(row[4]);
    const sourceKind = asString(row[5]);
    const fileType = asString(row[6]);
    const version = asNumber(row[7]);

    const { content: nextContent, changed } = rewriteWikiPathLinks(content, rewrites, relPath);
    if (!changed) continue;
    const hash = sha256(nextContent);
    await client.query(
      `UPDATE documents SET content = $2, content_hash = $3, version = $4, updated_at = ${NOW_TEXT} WHERE id = $1 AND space_id = $5`,
      [id, nextContent, hash, version + 1, spaceId],
    );
    await insertRevisionInTx(
      client,
      spaceId,
      changeSetId,
      id,
      relPath,
      "update",
      title,
      nextContent,
      metadata,
      hash,
      sourceKind,
      fileType,
      actor,
    );
    if (!chunkConfig) chunkConfig = await loadChunkConfigTx(client);
    const builtChunks = nextContent.trim()
      ? chunkText(nextContent, 1, chunkConfig).map((chunk) => ({
          id: "",
          document_id: id,
          chunk_index: chunk.index,
          content: chunk.content,
          page: chunk.page,
          start_char: chunk.startChar,
          token_count: chunk.tokenCount,
          header_breadcrumb: chunk.headerBreadcrumb,
        }))
      : [];
    await replaceChunksInTx(client, id, builtChunks, title || path.posix.basename(relPath));
    updatedPaths.push(relPath);
    updatedPathSet.add(relPath);
    affectedDocs.set(id, {
      id,
      relPath,
      path: dirFromRelPath(relPath),
      filename: path.posix.basename(relPath),
      content: nextContent,
    });
  }

  // Also rewrite moved paths inside structured document_reference_entries.raw_text in the same transaction
  const refEntryRows = await queryRows(
    client,
    `SELECT dre.id, dre.document_id, dre.kind, dre.raw_text, d.relative_path, COALESCE(d.content, '')
     FROM document_reference_entries dre
     JOIN documents d ON d.id = dre.document_id
     WHERE d.space_id = $1 AND COALESCE(d.deleted_at, '') = ''`,
    [spaceId],
  );
  const existingEntryKeysByDoc = new Map<string, Set<string>>();
  for (const r of refEntryRows) {
    const docId = asString(r[1]);
    const key = `${asString(r[2])}|${asString(r[3])}`;
    let set = existingEntryKeysByDoc.get(docId);
    if (!set) {
      set = new Set();
      existingEntryKeysByDoc.set(docId, set);
    }
    set.add(key);
  }
  for (const r of refEntryRows) {
    const entryId = asString(r[0]);
    const docId = asString(r[1]);
    const kind = asString(r[2]);
    const rawText = asString(r[3]);
    const docRelPath = asString(r[4]);
    const docContent = asString(r[5]);
    const { rawText: nextRawText, changed } = rewriteReferenceEntryRawText(rawText, rewrites, docRelPath);
    if (!changed) continue;
    const keys = existingEntryKeysByDoc.get(docId) ?? new Set<string>();
    const nextKey = `${kind}|${nextRawText}`;
    if (keys.has(nextKey)) {
      await client.query(`DELETE FROM document_reference_entries WHERE id = $1`, [entryId]);
    } else {
      await client.query(`UPDATE document_reference_entries SET raw_text = $2 WHERE id = $1`, [
        entryId,
        nextRawText,
      ]);
      keys.delete(`${kind}|${rawText}`);
      keys.add(nextKey);
    }
    if (!updatedPathSet.has(docRelPath)) {
      updatedPaths.push(docRelPath);
      updatedPathSet.add(docRelPath);
    }
    if (!affectedDocs.has(docId)) {
      affectedDocs.set(docId, {
        id: docId,
        relPath: docRelPath,
        path: dirFromRelPath(docRelPath),
        filename: path.posix.basename(docRelPath),
        content: docContent,
      });
    }
  }

  // Rebuild document_references edges for every affected document inside the same transaction
  if (affectedDocs.size > 0) {
    const allDocRows = await queryRows(
      client,
      `SELECT id, filename, COALESCE(title, ''), COALESCE(path, ''), COALESCE(aliases, '[]')
       FROM documents
       WHERE space_id = $1 AND status != 'failed' AND COALESCE(deleted_at, '') = ''`,
      [spaceId],
    );
    const parser = new ReferenceParser(
      allDocRows.map((d) => ({
        id: asString(d[0]),
        filename: asString(d[1]),
        title: asString(d[2]),
        path: asString(d[3]),
        aliases: parseStringArrayJson(asString(d[4])),
      })),
    );
    for (const affected of affectedDocs.values()) {
      const parsedRefs = parser.parseReferences(affected.content, `${affected.path}${affected.filename}`);
      const seen = new Set<string>();
      await client.query(`DELETE FROM document_references WHERE source_document_id = $1`, [affected.id]);
      for (const ref of parsedRefs) {
        if (!ref.targetPath || ref.targetPath === affected.id) continue;
        const edgeKey = `${ref.targetPath}|${ref.refType}`;
        if (seen.has(edgeKey)) continue;
        seen.add(edgeKey);
        await client.query(
          `INSERT INTO document_references (id, source_document_id, target_document_id, reference_type, page)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (source_document_id, target_document_id, reference_type) DO NOTHING`,
          [randomUUID(), affected.id, ref.targetPath, ref.refType, ref.page ?? null],
        );
      }
      const entryTargets = await queryRows(
        client,
        `SELECT kind, COALESCE(target_document_id, '') FROM document_reference_entries WHERE document_id = $1`,
        [affected.id],
      );
      for (const et of entryTargets) {
        const targetId = asString(et[1]);
        if (!targetId || targetId === affected.id) continue;
        const refType = asString(et[0]) === "source" ? "cites" : "links_to";
        const edgeKey = `${targetId}|${refType}`;
        if (seen.has(edgeKey)) continue;
        seen.add(edgeKey);
        await client.query(
          `INSERT INTO document_references (id, source_document_id, target_document_id, reference_type, page)
           VALUES ($1, $2, $3, $4, NULL)
           ON CONFLICT (source_document_id, target_document_id, reference_type) DO NOTHING`,
          [randomUUID(), affected.id, targetId, refType],
        );
      }
    }
  }
  return updatedPaths;
}

function scanFullDocument(row: unknown[]): Document {
  let tags: string[] = [];
  const tagsRaw = asString(row[13]);
  if (tagsRaw && tagsRaw !== "[]") {
    try {
      const parsed = JSON.parse(tagsRaw);
      if (Array.isArray(parsed)) tags = parsed.map(String);
    } catch {
      tags = [];
    }
  }
  return {
    id: asString(row[0]),
    user_id: asString(row[1]),
    filename: asString(row[2]),
    title: asString(row[3]),
    path: asString(row[4]),
    relative_path: asString(row[5]),
    source_kind: asString(row[6]),
    file_type: asString(row[7]),
    file_size: asNumber(row[8]),
    document_number: asNumber(row[9]),
    status: asString(row[10]),
    page_count: asNumber(row[11]),
    content: asString(row[12]),
    tags,
    date: asString(row[14]),
    metadata: asString(row[15]),
    error_message: asString(row[16]),
    version: asNumber(row[17]),
    parser: asString(row[18]),
    content_hash: asString(row[19]),
    stale_since: asUtcTimestamp(row[20]),
    highlights: asString(row[21]),
    created_at: asUtcTimestamp(row[22]),
    updated_at: asUtcTimestamp(row[23]),
    deleted_at: asUtcTimestamp(row[24]),
    page_type: asString(row[25]),
    confidence: asString(row[26]),
    page_status: asString(row[27]),
    experience_kind: asString(row[28]),
    last_verified: asString(row[29]),
    review_after: asString(row[30]),
    archived_at: asString(row[31]),
    archive_reason: asString(row[32]),
    superseded_by: asString(row[33]),
    aliases: parseStringArrayJson(asString(row[34])),
    symptoms: parseStringArrayJson(asString(row[35])),
  };
}

const FULL_DOC_COLS = `
  COALESCE(id, ''), COALESCE(user_id, ''), COALESCE(filename, ''), COALESCE(title, ''),
  COALESCE(path, ''), COALESCE(relative_path, ''), COALESCE(source_kind, ''),
  COALESCE(file_type, ''), COALESCE(file_size, 0), COALESCE(document_number, 0),
  COALESCE(status, ''), COALESCE(page_count, 0), COALESCE(content, ''),
  COALESCE(tags, '[]'), COALESCE(date, ''), COALESCE(metadata, ''),
  COALESCE(error_message, ''), COALESCE(version, 0), COALESCE(parser, ''),
  COALESCE(content_hash, ''), COALESCE(stale_since, ''), COALESCE(highlights, '[]'),
  COALESCE(created_at, ''), COALESCE(updated_at, ''), COALESCE(deleted_at, ''),
  COALESCE(page_type, ''),
  COALESCE(confidence, ''), COALESCE(page_status, ''), COALESCE(experience_kind, ''),
  COALESCE(last_verified, ''), COALESCE(review_after, ''), COALESCE(archived_at, ''),
  COALESCE(archive_reason, ''), COALESCE(superseded_by, ''),
  COALESCE(aliases, '[]'), COALESCE(symptoms, '[]')`;

export function foldersRepo(pool: Pool, spaceId = DEFAULT_SPACE_ID): FolderStore {
  return {
    async listFolders(excludeHidden = true, includeArchived = false): Promise<WikiFolderWithCounts[]> {
      const folderRows = await queryRows(
        pool,
        `SELECT path, display_name, description, sort_order, created_at, updated_at
         FROM wiki_folders
         WHERE space_id = $1
         ORDER BY sort_order ASC, path ASC`,
        [spaceId],
      );
      const folders = folderRows
        .map(scanFolder)
        .filter((f) => !excludeHidden || !isHiddenFolderPath(f.path));

      const archiveCond = includeArchived ? "" : " AND COALESCE(archived_at, '') = ''";
      const docRows = await queryRows<[string]>(
        pool,
        `SELECT relative_path
         FROM documents
         WHERE space_id = $1 AND source_kind = 'wiki' AND status != 'failed' AND COALESCE(deleted_at, '') = ''${archiveCond}`,
        [spaceId],
      );

      const directCounts = new Map<string, number>();
      for (const row of docRows) {
        const rel = asString(row[0]);
        if (rel === "wiki/overview.md" || rel.endsWith("/_overview.md")) continue;
        const folder = folderPathFromWikiRelPath(rel);
        if (!folder) continue;
        if (excludeHidden && isHiddenFolderPath(folder)) continue;
        directCounts.set(folder, (directCounts.get(folder) ?? 0) + 1);
      }

      return folders.map((folder) => {
        const direct = directCounts.get(folder.path) ?? 0;
        let total = direct;
        const prefix = `${folder.path}/`;
        for (const [docFolder, count] of directCounts) {
          if (docFolder.startsWith(prefix)) total += count;
        }
        return { ...folder, direct_count: direct, total_count: total };
      });
    },

    async getFolder(folderPath: string): Promise<WikiFolder | null> {
      const normalized = normalizeFolderPath(folderPath);
      if (!normalized) return null;
      const row = await queryOne(
        pool,
        `SELECT path, display_name, description, sort_order, created_at, updated_at
         FROM wiki_folders WHERE space_id = $1 AND path = $2`,
        [spaceId, normalized],
      );
      return row ? scanFolder(row) : null;
    },

    async ensureFolders(folderPaths: string[]): Promise<void> {
      const all = new Set<string>();
      for (const raw of folderPaths) {
        const normalized = normalizeFolderPath(raw);
        if (!normalized || isHiddenFolderPath(normalized)) continue;
        for (const anc of ancestorFolderPaths(normalized)) all.add(anc);
      }
      if (all.size === 0) return;
      await withTransaction(pool, async (client) => {
        for (const folder of all) {
          await client.query(
            `INSERT INTO wiki_folders (space_id, path) VALUES ($1, $2) ON CONFLICT (space_id, path) DO NOTHING`,
            [spaceId, folder],
          );
        }
      });
    },

    async createFolder(input): Promise<WikiFolder> {
      const folderPath = validateFolderOrThrow(input.path);
      const displayName = (input.display_name ?? "").trim();
      const description = (input.description ?? "").trim();
      const sortOrder = Number.isFinite(input.sort_order) ? Number(input.sort_order) : 0;

      return withTransaction(pool, async (client) => {
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`llmwiki:workspace:${spaceId}`]);
        const existing = await queryOne(
          client,
          `SELECT path FROM wiki_folders WHERE space_id = $1 AND path = $2`,
          [spaceId, folderPath],
        );
        if (existing) {
          throw new FolderConflictError(`folder already exists: ${folderPath}`);
        }
        const ancestors = ancestorFolderPaths(folderPath);
        for (const anc of ancestors) {
          if (anc === folderPath) continue;
          await client.query(
            `INSERT INTO wiki_folders (space_id, path) VALUES ($1, $2) ON CONFLICT (space_id, path) DO NOTHING`,
            [spaceId, anc],
          );
        }
        await client.query(
          `INSERT INTO wiki_folders (space_id, path, display_name, description, sort_order)
           VALUES ($1, $2, $3, $4, $5)`,
          [spaceId, folderPath, displayName, description, sortOrder],
        );
        const created = await queryOne(
          client,
          `SELECT path, display_name, description, sort_order, created_at, updated_at
           FROM wiki_folders WHERE space_id = $1 AND path = $2`,
          [spaceId, folderPath],
        );
        await bumpSpaceDataRevisionTx(client, spaceId);
        return scanFolder(created!);
      });
    },

    async updateFolder(folderPath, patch): Promise<WikiFolder | null> {
      const normalized = validateFolderOrThrow(folderPath);
      const row = await queryOne(
        pool,
        `SELECT path, display_name, description, sort_order, created_at, updated_at
         FROM wiki_folders WHERE space_id = $1 AND path = $2`,
        [spaceId, normalized],
      );
      if (!row) return null;
      const current = scanFolder(row);
      const displayName = patch.display_name !== undefined ? patch.display_name.trim() : current.display_name;
      const description = patch.description !== undefined ? patch.description.trim() : current.description;
      const sortOrder =
        patch.sort_order !== undefined && Number.isFinite(patch.sort_order)
          ? Number(patch.sort_order)
          : current.sort_order;

      await exec(
        pool,
        `UPDATE wiki_folders
         SET display_name = $3, description = $4, sort_order = $5, updated_at = ${NOW_TEXT}
         WHERE space_id = $1 AND path = $2`,
        [spaceId, normalized, displayName, description, sortOrder],
      );
      await bumpSpaceDataRevisionTx(pool, spaceId);
      const updated = await queryOne(
        pool,
        `SELECT path, display_name, description, sort_order, created_at, updated_at
         FROM wiki_folders WHERE space_id = $1 AND path = $2`,
        [spaceId, normalized],
      );
      return updated ? scanFolder(updated) : null;
    },

    async moveDocument(docId, targetFolder, newFilename, actor = "api"): Promise<MoveDocumentResult> {
      const folder = validateOptionalFolderOrThrow(targetFolder);
      return withTransaction(pool, async (client) => {
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`llmwiki:workspace:${spaceId}`]);
        const row = await queryOne(
          client,
          `SELECT ${FULL_DOC_COLS} FROM documents WHERE id = $1 AND space_id = $2 AND COALESCE(deleted_at, '') = '' FOR UPDATE`,
          [docId, spaceId],
        );
        if (!row) throw new FolderNotFoundError(`document not found: ${docId}`);
        const doc = scanFullDocument(row);
        if (doc.source_kind !== "wiki") {
          throw new FolderValidationError("only wiki documents can be moved between folders");
        }
        if (RESERVED_TOP_LEVEL_WIKI_PAGES.has(doc.relative_path) || isWikiSystemPath(doc.relative_path)) {
          throw new FolderValidationError(`system page cannot be moved: ${doc.relative_path}`);
        }
        const oldRelPath = doc.relative_path;
        let filename = (newFilename ?? "").trim() || doc.filename;
        filename = path.posix.basename(filename.replace(/\\/g, "/"));
        if (!filename || filename === "." || filename === "..") {
          throw new FolderValidationError(`invalid filename: ${filename}`);
        }
        if (!filename.toLowerCase().endsWith(".md")) filename += ".md";

        const newRelPath = folder ? `wiki/${folder}/${filename}` : `wiki/${filename}`;
        if (!folder && RESERVED_TOP_LEVEL_WIKI_PAGES.has(newRelPath)) {
          throw new FolderValidationError(`filename is reserved for a system page: ${newRelPath}`);
        }
        if (newRelPath === oldRelPath) {
          return {
            document: doc,
            old_relative_path: oldRelPath,
            change_set_id: "",
            updated_link_paths: [],
          };
        }

        await releaseSoftDeletedPath(client, newRelPath, spaceId);
        await ensureFolderAncestorsTx(client, folder, spaceId);

        const newDir = `/${path.posix.dirname(newRelPath)}/`;
        const nextVersion = doc.version + 1;
        await client.query(
          `UPDATE documents
           SET path = $2, relative_path = $3, filename = $4, version = $5, updated_at = ${NOW_TEXT}
           WHERE id = $1 AND space_id = $6`,
          [doc.id, newDir, newRelPath, filename, nextVersion, spaceId],
        );

        const changeSetId = randomUUID();
        await client.query(
          `INSERT INTO change_sets (id, space_id, kind, summary) VALUES ($1, $2, 'manual', $3)`,
          [changeSetId, spaceId, `move ${oldRelPath} -> ${newRelPath}`],
        );
        await insertRevisionInTx(
          client,
          spaceId,
          changeSetId,
          doc.id,
          newRelPath,
          "move",
          doc.title,
          doc.content,
          doc.metadata,
          doc.content_hash,
          doc.source_kind,
          doc.file_type,
          actor,
        );

        const updatedLinkPaths = await rewriteLinksForMovedDocs(
          client,
          spaceId,
          changeSetId,
          [{ oldRelPath, newRelPath }],
          actor,
        );

        const refreshed = await queryOne(
          client,
          `SELECT ${FULL_DOC_COLS} FROM documents WHERE id = $1`,
          [doc.id],
        );
        await bumpSpaceDataRevisionTx(client, spaceId);
        return {
          document: scanFullDocument(refreshed!),
          old_relative_path: oldRelPath,
          change_set_id: changeSetId,
          updated_link_paths: updatedLinkPaths,
        };
      });
    },

    async moveFolder(
      fromPath,
      toPath,
      actor = "api",
      options: { onConflict?: "fail" | "merge" } = {},
    ): Promise<MoveFolderResult> {
      const from = validateFolderOrThrow(fromPath);
      const to = validateFolderOrThrow(toPath);
      const onConflict = options.onConflict ?? "fail";
      if (from === to) {
        throw new FolderValidationError("source and target folder paths are identical");
      }
      if (to.startsWith(`${from}/`)) {
        throw new FolderValidationError(`cannot move folder "${from}" into its own descendant "${to}"`);
      }

      return withTransaction(pool, async (client) => {
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`llmwiki:workspace:${spaceId}`]);

        const folderRows = await queryRows(
          client,
          `SELECT path, display_name, description, sort_order, created_at, updated_at
           FROM wiki_folders
           WHERE space_id = $1 AND (path = $2 OR path LIKE $3)
           ORDER BY length(path) ASC`,
          [spaceId, from, `${from}/%`],
        );
        if (folderRows.length === 0) {
          throw new FolderNotFoundError(`folder not found: ${from}`);
        }
        const movingFolders = folderRows.map(scanFolder);

        if (onConflict === "fail") {
          const targetConflict = await queryOne(
            client,
            `SELECT path FROM wiki_folders WHERE space_id = $1 AND (path = $2 OR path LIKE $3) LIMIT 1`,
            [spaceId, to, `${to}/%`],
          );
          if (targetConflict) {
            throw new FolderConflictError(`target folder already exists: ${asString(targetConflict[0])}`);
          }
        }

        const docRows = await queryRows(
          client,
          `SELECT ${FULL_DOC_COLS} FROM documents
           WHERE space_id = $1 AND source_kind = 'wiki' AND COALESCE(deleted_at, '') = ''
             AND (relative_path LIKE $2)
           ORDER BY relative_path ASC
           FOR UPDATE`,
          [spaceId, `wiki/${from}/%`],
        );
        const movingDocs = docRows.map(scanFullDocument);

        if (onConflict === "merge" && movingDocs.length > 0) {
          const targetRelPaths = movingDocs.map((doc) => {
            const tail = doc.relative_path.slice(`wiki/${from}/`.length);
            return `wiki/${to}/${tail}`;
          });
          const conflictRows = await queryRows<[string]>(
            client,
            `SELECT relative_path FROM documents
             WHERE space_id = $1 AND relative_path = ANY($2::text[]) AND COALESCE(deleted_at, '') = ''`,
            [spaceId, targetRelPaths],
          );
          if (conflictRows.length > 0) {
            const conflicts = conflictRows.map((r) => asString(r[0]));
            throw new FolderConflictError(
              `target folder merge conflict on ${conflicts.length} document(s)`,
              conflicts,
            );
          }
        }

        const parentOfTo = to.includes("/") ? to.slice(0, to.lastIndexOf("/")) : "";
        if (parentOfTo) await ensureFolderAncestorsTx(client, parentOfTo, spaceId);

        for (const folder of movingFolders) {
          const suffix = folder.path.slice(from.length);
          const nextPath = `${to}${suffix}`;
          validateFolderOrThrow(nextPath);
          await client.query(
            `INSERT INTO wiki_folders (space_id, path, display_name, description, sort_order, created_at, updated_at)
             VALUES ($1, $2, $3, $4, $5, $6, ${NOW_TEXT})
             ON CONFLICT (space_id, path) DO NOTHING`,
            [spaceId, nextPath, folder.display_name, folder.description, folder.sort_order, toDbUtcTimestamp(folder.created_at)],
          );
        }
        await client.query(
          `DELETE FROM wiki_folders WHERE space_id = $1 AND (path = $2 OR path LIKE $3)`,
          [spaceId, from, `${from}/%`],
        );

        const changeSetId = randomUUID();
        await client.query(
          `INSERT INTO change_sets (id, space_id, kind, summary) VALUES ($1, $2, 'manual', $3)`,
          [changeSetId, spaceId, `move folder ${from} -> ${to}`],
        );

        const rewrites: PathRewrite[] = [];
        const movedDocPaths: string[] = [];
        for (const doc of movingDocs) {
          const oldRel = doc.relative_path;
          const tail = oldRel.slice(`wiki/${from}/`.length);
          const newRel = `wiki/${to}/${tail}`;
          await releaseSoftDeletedPath(client, newRel, spaceId);
          const newDir = dirFromRelPath(newRel);
          await client.query(
            `UPDATE documents
             SET path = $2, relative_path = $3, version = $4, updated_at = ${NOW_TEXT}
             WHERE id = $1 AND space_id = $5`,
            [doc.id, newDir, newRel, doc.version + 1, spaceId],
          );
          await insertRevisionInTx(
            client,
            spaceId,
            changeSetId,
            doc.id,
            newRel,
            "move",
            doc.title,
            doc.content,
            doc.metadata,
            doc.content_hash,
            doc.source_kind,
            doc.file_type,
            actor,
          );
          rewrites.push({ oldRelPath: oldRel, newRelPath: newRel });
          movedDocPaths.push(newRel);
        }

        const updatedLinkPaths = await rewriteLinksForMovedDocs(client, spaceId, changeSetId, rewrites, actor);
        await bumpSpaceDataRevisionTx(client, spaceId);

        return {
          from_path: from,
          to_path: to,
          moved_folders: movingFolders.length,
          moved_documents: movingDocs.length,
          moved_doc_paths: movedDocPaths,
          change_set_id: changeSetId,
          updated_link_paths: updatedLinkPaths,
        };
      });
    },

    async deleteFolder(folderPath, mode, targetFolder = "", actor = "api"): Promise<DeleteFolderResult> {
      const folder = validateFolderOrThrow(folderPath);
      const destOverride = validateOptionalFolderOrThrow(targetFolder);
      const parentFolder = folder.includes("/") ? folder.slice(0, folder.lastIndexOf("/")) : "";

      return withTransaction(pool, async (client) => {
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`llmwiki:workspace:${spaceId}`]);

        const folderRows = await queryRows(
          client,
          `SELECT path FROM wiki_folders WHERE space_id = $1 AND (path = $2 OR path LIKE $3) ORDER BY length(path) ASC`,
          [spaceId, folder, `${folder}/%`],
        );
        if (folderRows.length === 0) {
          throw new FolderNotFoundError(`folder not found: ${folder}`);
        }

        const docRows = await queryRows(
          client,
          `SELECT ${FULL_DOC_COLS} FROM documents
           WHERE space_id = $1 AND source_kind = 'wiki' AND COALESCE(deleted_at, '') = ''
             AND relative_path LIKE $2
           ORDER BY relative_path ASC
           FOR UPDATE`,
          [spaceId, `wiki/${folder}/%`],
        );
        const docs = docRows.map(scanFullDocument);

        if (mode === "empty") {
          if (folderRows.length > 1 || docs.length > 0) {
            throw new FolderConflictError(
              `folder "${folder}" is not empty (${docs.length} document(s), ${folderRows.length - 1} subfolder(s))`,
            );
          }
          await client.query(`DELETE FROM wiki_folders WHERE space_id = $1 AND path = $2`, [spaceId, folder]);
          await bumpSpaceDataRevisionTx(client, spaceId);
          return {
            path: folder,
            mode,
            deleted_folders: 1,
            moved_documents: 0,
            deleted_documents: 0,
            change_set_id: "",
          };
        }

        if (mode === "move_to_parent") {
          const fallbackTarget = destOverride || parentFolder;
          if (!fallbackTarget) {
            throw new FolderValidationError(
              "top-level folder requires target_folder when deleting with move_to_parent",
            );
          }
          if (fallbackTarget === folder || fallbackTarget.startsWith(`${folder}/`)) {
            throw new FolderValidationError("target_folder cannot be inside the deleted folder");
          }
          await ensureFolderAncestorsTx(client, fallbackTarget, spaceId);

          const changeSetId = randomUUID();
          await client.query(
            `INSERT INTO change_sets (id, space_id, kind, summary) VALUES ($1, $2, 'manual', $3)`,
            [changeSetId, spaceId, `delete folder ${folder} (move contents to ${fallbackTarget})`],
          );

          // Move child subfolders under fallbackTarget, keeping their relative sub-paths
          const childFolders = folderRows
            .map((r) => asString(r[0]))
            .filter((p) => p !== folder);
          for (const child of childFolders) {
            const tail = child.slice(folder.length + 1);
            const nextChild = `${fallbackTarget}/${tail}`;
            validateFolderOrThrow(nextChild);
            const oldRow = await queryOne(
              client,
              `SELECT display_name, description, sort_order, created_at FROM wiki_folders WHERE space_id = $1 AND path = $2`,
              [spaceId, child],
            );
            await client.query(
              `INSERT INTO wiki_folders (space_id, path, display_name, description, sort_order, created_at, updated_at)
               VALUES ($1, $2, $3, $4, $5, $6, ${NOW_TEXT})
               ON CONFLICT (space_id, path) DO NOTHING`,
              [
                spaceId,
                nextChild,
                asString(oldRow?.[0]),
                asString(oldRow?.[1]),
                asNumber(oldRow?.[2]),
                asString(oldRow?.[3]),
              ],
            );
          }

          const rewrites: PathRewrite[] = [];
          for (const doc of docs) {
            const oldRel = doc.relative_path;
            const tail = oldRel.slice(`wiki/${folder}/`.length);
            const newRel = `wiki/${fallbackTarget}/${tail}`;
            await releaseSoftDeletedPath(client, newRel, spaceId);
            const newDir = dirFromRelPath(newRel);
            await client.query(
              `UPDATE documents
               SET path = $2, relative_path = $3, version = $4, updated_at = ${NOW_TEXT}
               WHERE id = $1 AND space_id = $5`,
              [doc.id, newDir, newRel, doc.version + 1, spaceId],
            );
            await insertRevisionInTx(
              client,
              spaceId,
              changeSetId,
              doc.id,
              newRel,
              "move",
              doc.title,
              doc.content,
              doc.metadata,
              doc.content_hash,
              doc.source_kind,
              doc.file_type,
              actor,
            );
            rewrites.push({ oldRelPath: oldRel, newRelPath: newRel });
          }

          await rewriteLinksForMovedDocs(client, spaceId, changeSetId, rewrites, actor);
          await client.query(
            `DELETE FROM wiki_folders WHERE space_id = $1 AND (path = $2 OR path LIKE $3)`,
            [spaceId, folder, `${folder}/%`],
          );
          await bumpSpaceDataRevisionTx(client, spaceId);

          return {
            path: folder,
            mode,
            deleted_folders: 1,
            moved_documents: docs.length,
            deleted_documents: 0,
            change_set_id: docs.length > 0 ? changeSetId : "",
          };
        }

        // mode === "cascade"
        const changeSetId = randomUUID();
        if (docs.length > 0) {
          await client.query(
            `INSERT INTO change_sets (id, space_id, kind, summary) VALUES ($1, $2, 'delete', $3)`,
            [changeSetId, spaceId, `cascade delete folder ${folder} (${docs.length} page(s))`],
          );
          for (const doc of docs) {
            await client.query(
              `UPDATE documents SET deleted_at = (${NOW_TEXT}), updated_at = (${NOW_TEXT}) WHERE id = $1 AND space_id = $2`,
              [doc.id, spaceId],
            );
            await client.query(`DELETE FROM document_chunks WHERE document_id = $1`, [doc.id]);
            await client.query(
              `DELETE FROM document_references WHERE source_document_id = $1 OR target_document_id = $1`,
              [doc.id],
            );
            await client.query(
              `UPDATE document_reference_entries SET target_document_id = NULL WHERE target_document_id = $1`,
              [doc.id],
            );
            await client.query(`DELETE FROM document_reference_entries WHERE document_id = $1`, [doc.id]);
            await client.query(
              `DELETE FROM mirror_links WHERE space_id = $1 AND target_type = 'wiki_document' AND target_id = $2`,
              [spaceId, doc.id],
            );
            await insertRevisionInTx(
              client,
              spaceId,
              changeSetId,
              doc.id,
              doc.relative_path,
              "delete",
              doc.title,
              doc.content,
              doc.metadata,
              doc.content_hash,
              doc.source_kind,
              doc.file_type,
              actor,
            );
          }
        }
        await client.query(
          `DELETE FROM wiki_folders WHERE space_id = $1 AND (path = $2 OR path LIKE $3)`,
          [spaceId, folder, `${folder}/%`],
        );
        await bumpSpaceDataRevisionTx(client, spaceId);
        return {
          path: folder,
          mode,
          deleted_folders: folderRows.length,
          moved_documents: 0,
          deleted_documents: docs.length,
          change_set_id: docs.length > 0 ? changeSetId : "",
        };
      });
    },
  };
}
