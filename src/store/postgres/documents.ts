import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { getMetadataJSON, parseFrontmatter } from "../../engine/frontmatter.js";
import {
  folderPathFromWikiRelPath,
  resolvePageType,
  VALID_PAGE_TYPES,
  wikiPageTypeFromPaths,
  WIKI_HIDDEN_SUBDIRS,
} from "../../engine/wiki_org.js";
import type { DocumentCatalogEntry, DocumentStore } from "../interfaces.js";
import { DEFAULT_SPACE_ID, type ArchiveFilter, type Chunk, type Document, type ListDocumentsFilter } from "../types.js";
import {
  parseStringArrayJson,
  stringArrayJson,
  syncDocumentMetaFromContent,
  todayIsoDate,
} from "./doc_meta.js";
import { ensureFolderAncestorsTx } from "./folders.js";
import { NOW_TEXT, asNumber, asString, asUtcTimestamp, exec, queryOne, queryRows, withTransaction } from "./sql.js";
import { bumpSpaceDataRevisionTx } from "./lint_snapshots.js";

const DOCUMENT_SELECT = `
  COALESCE(d.id, ''), COALESCE(d.user_id, ''), COALESCE(d.filename, ''),
  COALESCE(d.title, ''), COALESCE(d.path, ''), COALESCE(d.relative_path, ''),
  COALESCE(d.source_kind, ''), COALESCE(d.file_type, ''), COALESCE(d.file_size, 0),
  COALESCE(d.document_number, 0), COALESCE(d.status, ''), COALESCE(d.page_count, 0),
  COALESCE(d.content, ''), COALESCE(d.tags, '[]'), COALESCE(d.date, ''),
  COALESCE(d.metadata, ''), COALESCE(d.error_message, ''), COALESCE(d.version, 0),
  COALESCE(d.parser, ''), COALESCE(d.content_hash, ''), COALESCE(d.stale_since, ''),
  COALESCE(d.highlights, '[]'), COALESCE(d.created_at, ''), COALESCE(d.updated_at, ''),
  COALESCE(d.deleted_at, ''), COALESCE(d.page_type, ''),
  COALESCE(d.confidence, ''), COALESCE(d.page_status, ''), COALESCE(d.experience_kind, ''),
  COALESCE(d.last_verified, ''), COALESCE(d.review_after, ''), COALESCE(d.archived_at, ''),
  COALESCE(d.archive_reason, ''), COALESCE(d.superseded_by, ''),
  COALESCE(d.aliases, '[]'), COALESCE(d.symptoms, '[]'), COALESCE(d.space_id, 'default')`;

function scanDocument(row: unknown[]): Document {
  const tagsRaw = asString(row[13]);
  const relPath = asString(row[5]);
  const filePath = asString(row[4]);
  const storedPageType = asString(row[25]);
  return {
    id: asString(row[0]),
    user_id: asString(row[1]),
    filename: asString(row[2]),
    title: asString(row[3]),
    path: filePath,
    relative_path: relPath,
    source_kind: asString(row[6]),
    file_type: asString(row[7]),
    file_size: asNumber(row[8]),
    document_number: asNumber(row[9]),
    status: asString(row[10]),
    page_count: asNumber(row[11]),
    content: asString(row[12]),
    tags: parseStringArrayJson(tagsRaw),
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
    page_type: storedPageType || wikiPageTypeFromPaths(relPath, filePath),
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
    space_id: asString(row[36]) || DEFAULT_SPACE_ID,
  };
}

export function hiddenSubdirsWhere(column: string): string {
  return [...WIKI_HIDDEN_SUBDIRS]
    .map((subdir) => `${column} LIKE 'wiki/${subdir}/%'`)
    .join(" OR ");
}

export function documentsRepo(pool: Pool, spaceId = DEFAULT_SPACE_ID): DocumentStore {
  return {
    async createDocument(doc: Document): Promise<void> {
      const id = doc.id || randomUUID();
      const targetSpace = doc.space_id || spaceId;
      doc.space_id = targetSpace;
      syncDocumentMetaFromContent(doc);
      const tags = stringArrayJson(doc.tags);
      const pageType =
        doc.source_kind === "wiki"
          ? resolvePageType("", doc.page_type ?? "", doc.relative_path)
          : (doc.page_type ?? "");
      await withTransaction(pool, async (client) => {
        const row = await queryOne<[number]>(
          client,
          "SELECT COALESCE(MAX(document_number), 0) + 1 FROM documents WHERE space_id = $1",
          [targetSpace],
        );
        const documentNumber = row ? asNumber(row[0]) : 1;
        await exec(
          client,
          `INSERT INTO documents (
            id, space_id, user_id, filename, title, path, relative_path, source_kind,
            file_type, file_size, document_number, status, content, tags, date,
            metadata, version, parser, content_hash, highlights, page_type,
            confidence, page_status, experience_kind, last_verified, review_after,
            archived_at, archive_reason, superseded_by, aliases, symptoms
          ) VALUES (
            $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15,
            $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, $30, $31
          )`,
          [
            id,
            targetSpace,
            doc.user_id,
            doc.filename,
            doc.title,
            doc.path,
            doc.relative_path,
            doc.source_kind,
            doc.file_type,
            doc.file_size,
            documentNumber,
            doc.status,
            doc.content,
            tags,
            doc.date,
            doc.metadata,
            doc.version,
            doc.parser,
            doc.content_hash,
            doc.highlights,
            pageType,
            doc.confidence ?? "",
            doc.page_status ?? "",
            doc.experience_kind ?? "",
            doc.last_verified ?? "",
            doc.review_after ?? "",
            doc.archived_at ?? "",
            doc.archive_reason ?? "",
            doc.superseded_by ?? "",
            stringArrayJson(doc.aliases),
            stringArrayJson(doc.symptoms),
          ],
        );
        if (doc.source_kind === "wiki") {
          const folder = folderPathFromWikiRelPath(doc.relative_path);
          if (folder) await ensureFolderAncestorsTx(client, folder, targetSpace);
        }
        doc.id = id;
        doc.document_number = documentNumber;
        doc.page_type = pageType;
      });
    },

    async getDocument(id: string): Promise<Document | null> {
      const row = await queryOne<unknown[]>(
        pool,
        `SELECT ${DOCUMENT_SELECT} FROM documents d WHERE d.id = $1 AND d.space_id = $2 AND d.status != 'failed'`,
        [id, spaceId],
      );
      return row ? scanDocument(row) : null;
    },

    async getDocumentsByIds(ids: string[]): Promise<Document[]> {
      const clean = [...new Set(ids.map((s) => s.trim()).filter(Boolean))];
      if (clean.length === 0) return [];
      const rows = await queryRows<unknown[]>(
        pool,
        `SELECT ${DOCUMENT_SELECT} FROM documents d
         WHERE d.space_id = $2 AND d.id = ANY($1::text[]) AND d.status != 'failed' AND COALESCE(d.deleted_at, '') = ''`,
        [clean, spaceId],
      );
      return rows.map(scanDocument);
    },

    async getWikiDocumentByID(id: string): Promise<Document | null> {
      const doc = await this.getDocument(id);
      if (!doc || doc.source_kind !== "wiki" || doc.status === "failed") return null;
      return doc;
    },

    async findDocumentByName(name: string): Promise<Document | null> {
      const row = await queryOne<unknown[]>(
        pool,
        `SELECT ${DOCUMENT_SELECT} FROM documents d
         WHERE d.space_id = $2
           AND (lower(d.filename) = lower($1) OR lower(d.title) = lower($1))
           AND d.status != 'failed' AND COALESCE(d.deleted_at, '') = ''
         LIMIT 1`,
        [name, spaceId],
      );
      return row ? scanDocument(row) : null;
    },

    async getDocumentByRelativePath(relativePath: string): Promise<Document | null> {
      const row = await queryOne<unknown[]>(
        pool,
        `SELECT ${DOCUMENT_SELECT} FROM documents d
         WHERE d.space_id = $2 AND d.relative_path = $1 AND COALESCE(d.deleted_at, '') = ''
         LIMIT 1`,
        [relativePath, spaceId],
      );
      return row ? scanDocument(row) : null;
    },

    async getDocumentsByRelativePaths(relativePaths: string[]): Promise<Document[]> {
      const clean = [...new Set(relativePaths.map((s) => s.trim().replace(/^\/+/, "")).filter(Boolean))];
      if (clean.length === 0) return [];
      const rows = await queryRows<unknown[]>(
        pool,
        `SELECT ${DOCUMENT_SELECT} FROM documents d
         WHERE d.space_id = $2 AND d.relative_path = ANY($1::text[]) AND COALESCE(d.deleted_at, '') = ''`,
        [clean, spaceId],
      );
      return rows.map(scanDocument);
    },

    async getDocumentByPath(filename: string, dirPath: string): Promise<Document | null> {
      const row = await queryOne<unknown[]>(
        pool,
        `SELECT ${DOCUMENT_SELECT} FROM documents d
         WHERE d.space_id = $3 AND d.filename = $1 AND d.path = $2 AND d.status != 'failed' AND COALESCE(d.deleted_at, '') = ''
         LIMIT 1`,
        [filename, dirPath, spaceId],
      );
      return row ? scanDocument(row) : null;
    },

    async updateDocument(
      id: string,
      content: string,
      title: string,
      tags: string[],
      date: string,
      metadata: string,
    ): Promise<void> {
      const fm = parseFrontmatter(content);
      const fmMetaJson = getMetadataJSON(fm);
      const effectiveMeta = metadata || (fmMetaJson !== "{}" ? fmMetaJson : "");
      const pageTypeFromFm =
        fm.type && (VALID_PAGE_TYPES as readonly string[]).includes(fm.type) ? fm.type : "";
      await exec(
        pool,
        `UPDATE documents SET
          content = $1,
          title = COALESCE(NULLIF($2, ''), title),
          tags = $3,
          date = COALESCE(NULLIF($4, ''), date),
          metadata = COALESCE(NULLIF($5, ''), metadata),
          confidence = CASE WHEN source_kind = 'wiki' THEN $7 ELSE confidence END,
          page_status = CASE WHEN source_kind = 'wiki' THEN $8 ELSE page_status END,
          experience_kind = CASE WHEN source_kind = 'wiki' THEN $9 ELSE experience_kind END,
          last_verified = CASE WHEN source_kind = 'wiki' THEN $10 ELSE last_verified END,
          review_after = CASE WHEN source_kind = 'wiki' THEN $11 ELSE review_after END,
          archived_at = CASE WHEN source_kind = 'wiki' THEN $12 ELSE archived_at END,
          archive_reason = CASE WHEN source_kind = 'wiki' THEN $13 ELSE archive_reason END,
          superseded_by = CASE WHEN source_kind = 'wiki' THEN $14 ELSE superseded_by END,
          aliases = CASE WHEN source_kind = 'wiki' THEN $15 ELSE aliases END,
          symptoms = CASE WHEN source_kind = 'wiki' THEN $16 ELSE symptoms END,
          page_type = CASE WHEN source_kind = 'wiki' AND $17 != '' THEN $17 ELSE page_type END,
          version = COALESCE(version, 0) + 1,
          updated_at = ${NOW_TEXT}
        WHERE id = $6 AND space_id = $18`,
        [
          content,
          title,
          stringArrayJson(tags),
          date,
          effectiveMeta,
          id,
          fm.confidence ?? "",
          fm.status ?? "",
          fm.kind ?? "",
          fm.last_verified ?? "",
          "",
          fm.archived_at ?? "",
          fm.archive_reason ?? "",
          fm.superseded_by ?? "",
          stringArrayJson(fm.aliases),
          stringArrayJson(fm.symptoms),
          pageTypeFromFm,
          spaceId,
        ],
      );
    },

    async archiveDocuments(ids: string[]): Promise<number> {
      if (ids.length === 0) return 0;
      return withTransaction(pool, async (client) => {
        const archived = await exec(
          client,
          `UPDATE documents SET deleted_at = ${NOW_TEXT}
           WHERE space_id = $2 AND id = ANY($1::text[]) AND COALESCE(deleted_at, '') = ''`,
          [ids, spaceId],
        );
        await exec(
          client,
          `DELETE FROM document_chunks
           WHERE document_id = ANY($1::text[])
             AND document_id IN (SELECT id FROM documents WHERE space_id = $2)`,
          [ids, spaceId],
        );
        await exec(
          client,
          `DELETE FROM document_references
           WHERE (source_document_id = ANY($1::text[]) OR target_document_id = ANY($1::text[]))
             AND (source_document_id IN (SELECT id FROM documents WHERE space_id = $2)
                  OR target_document_id IN (SELECT id FROM documents WHERE space_id = $2))`,
          [ids, spaceId],
        );
        await exec(
          client,
          `UPDATE document_reference_entries
           SET target_document_id = NULL
           WHERE target_document_id = ANY($1::text[])
             AND document_id IN (SELECT id FROM documents WHERE space_id = $2)`,
          [ids, spaceId],
        );
        await exec(
          client,
          `DELETE FROM document_reference_entries
           WHERE document_id = ANY($1::text[])
             AND document_id IN (SELECT id FROM documents WHERE space_id = $2)`,
          [ids, spaceId],
        );
        await exec(
          client,
          `DELETE FROM mirror_links
           WHERE space_id = $2 AND target_type = 'wiki_document' AND target_id = ANY($1::text[])`,
          [ids, spaceId],
        );
        if (archived > 0) {
          await bumpSpaceDataRevisionTx(client, spaceId);
        }
        return archived;
      });
    },

    async listDocuments(): Promise<Document[]> {
      return this.listDocumentsFiltered({});
    },

    async listDocumentsFiltered(filter: ListDocumentsFilter): Promise<Document[]> {
      let sql = `
        SELECT id, filename, title, path, file_type, COALESCE(page_count, 0), COALESCE(updated_at, ''),
          COALESCE(relative_path, ''), COALESCE(source_kind, ''), COALESCE(page_type, ''),
          COALESCE(confidence, ''), COALESCE(page_status, ''), COALESCE(experience_kind, ''),
          COALESCE(last_verified, ''), COALESCE(review_after, ''), COALESCE(archived_at, ''),
          COALESCE(archive_reason, ''), COALESCE(superseded_by, ''),
          COALESCE(aliases, '[]'), COALESCE(symptoms, '[]'), COALESCE(tags, '[]'),
          COALESCE(created_at, ''), COALESCE(version, 0)
        FROM documents WHERE space_id = $1 AND status != 'failed' AND COALESCE(deleted_at, '') = '' `;
      const args: unknown[] = [spaceId];

      const archivedMode = filter.archived ?? "exclude";
      if (archivedMode === "exclude") {
        sql += "AND COALESCE(archived_at, '') = '' ";
      } else if (archivedMode === "only") {
        sql += "AND COALESCE(archived_at, '') != '' ";
      }

      if (filter.source_kind) {
        args.push(filter.source_kind);
        sql += `AND source_kind = $${args.length} `;
      }
      if (filter.exclude_hidden) {
        sql += `AND NOT (${hiddenSubdirsWhere("relative_path")}) `;
      }
      if (filter.folder && filter.folder.trim()) {
        const cleanFolder = filter.folder.trim().replace(/^\/+|\/+$/g, "").replace(/^wiki\//, "");
        if (cleanFolder) {
          args.push(`wiki/${cleanFolder}/%`);
          sql += `AND relative_path LIKE $${args.length} `;
        }
      }
      if (filter.experience_kinds?.length) {
        args.push(filter.experience_kinds);
        sql += `AND experience_kind = ANY($${args.length}::text[]) `;
      }
      if (filter.statuses?.length) {
        args.push(filter.statuses);
        sql += `AND page_status = ANY($${args.length}::text[]) `;
      }
      if (filter.confidences?.length) {
        args.push(filter.confidences);
        sql += `AND confidence = ANY($${args.length}::text[]) `;
      }
      const filterTags = (filter.tags ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean);
      const tagMode = filter.tag_mode === "all" ? "all" : "any";
      if (filterTags.length > 0) {
        if (tagMode === "all") {
          args.push(filterTags, filterTags.length);
          sql += `AND (SELECT COUNT(DISTINCT lower(t.val)) FROM jsonb_array_elements_text(CASE WHEN COALESCE(tags, '') ~ '^\\s*\\[' THEN tags::jsonb ELSE '[]'::jsonb END) AS t(val) WHERE lower(t.val) = ANY($${args.length - 1}::text[])) >= $${args.length} `;
        } else {
          args.push(filterTags);
          sql += `AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(CASE WHEN COALESCE(tags, '') ~ '^\\s*\\[' THEN tags::jsonb ELSE '[]'::jsonb END) AS t(val) WHERE lower(t.val) = ANY($${args.length}::text[])) `;
        }
      }
      if (filter.review_overdue) {
        sql += "AND 1 = 0 ";
      }
      if (filter.updated_after && filter.updated_after.trim()) {
        args.push(filter.updated_after.trim());
        sql += `AND COALESCE(updated_at, '') >= $${args.length} `;
      }
      if (filter.updated_before && filter.updated_before.trim()) {
        args.push(filter.updated_before.trim());
        sql += `AND COALESCE(updated_at, '') <= $${args.length} `;
      }
      sql += "ORDER BY path, filename";

      const offset =
        typeof filter.offset === "number" && Number.isFinite(filter.offset) && filter.offset > 0
          ? Math.floor(filter.offset)
          : 0;
      const hasLimit = typeof filter.limit === "number" && Number.isFinite(filter.limit) && filter.limit > 0;
      const canPushPagination = !filter.page_types?.length;
      if (canPushPagination) {
        if (hasLimit) {
          args.push(Math.floor(filter.limit!));
          sql += ` LIMIT $${args.length}`;
        }
        if (offset > 0) {
          args.push(offset);
          sql += ` OFFSET $${args.length}`;
        }
      }

      const rows = await queryRows(pool, sql, args);
      const docs: Document[] = [];
      for (const row of rows) {
        const storedType = asString(row[9]);
        const tags = parseStringArrayJson(asString(row[20]));
        const doc: Document = {
          id: asString(row[0]),
          filename: asString(row[1]),
          title: asString(row[2]),
          path: asString(row[3]),
          file_type: asString(row[4]),
          page_count: asNumber(row[5]),
          updated_at: asUtcTimestamp(row[6]),
          relative_path: asString(row[7]),
          source_kind: asString(row[8]),
          user_id: "",
          document_number: 0,
          file_size: 0,
          status: "",
          content: "",
          tags,
          date: "",
          metadata: "",
          error_message: "",
          version: row.length > 22 ? asNumber(row[22]) : 0,
          parser: "",
          content_hash: "",
          stale_since: "",
          highlights: "",
          created_at: asUtcTimestamp(row[21]),
          confidence: asString(row[10]),
          page_status: asString(row[11]),
          experience_kind: asString(row[12]),
          last_verified: asString(row[13]),
          review_after: asString(row[14]),
          archived_at: asString(row[15]),
          archive_reason: asString(row[16]),
          superseded_by: asString(row[17]),
          aliases: parseStringArrayJson(asString(row[18])),
          symptoms: parseStringArrayJson(asString(row[19])),
          space_id: spaceId,
        };
        doc.page_type = storedType || wikiPageTypeFromPaths(doc.relative_path, doc.path);
        if (filter.page_types?.length && !filter.page_types.includes(doc.page_type)) continue;
        docs.push(doc);
      }

      if (!canPushPagination && (offset > 0 || hasLimit)) {
        const end = hasLimit ? offset + Math.floor(filter.limit!) : undefined;
        return docs.slice(offset, end);
      }
      return docs;
    },

    async listDocumentCatalog(
      filter: { archived?: ArchiveFilter; source_kind?: string } = {},
    ): Promise<DocumentCatalogEntry[]> {
      let sql = `
        SELECT COALESCE(id, ''), COALESCE(filename, ''), COALESCE(title, ''),
          COALESCE(path, ''), COALESCE(relative_path, ''), COALESCE(source_kind, ''),
          COALESCE(deleted_at, ''), COALESCE(archived_at, ''), COALESCE(aliases, '[]')
        FROM documents
        WHERE space_id = $1 AND status != 'failed' AND COALESCE(deleted_at, '') = '' `;
      const args: unknown[] = [spaceId];
      const archivedMode = filter.archived ?? "exclude";
      if (archivedMode === "exclude") {
        sql += "AND COALESCE(archived_at, '') = '' ";
      } else if (archivedMode === "only") {
        sql += "AND COALESCE(archived_at, '') != '' ";
      }
      if (filter.source_kind) {
        args.push(filter.source_kind);
        sql += `AND source_kind = $${args.length} `;
      }
      sql += "ORDER BY path, filename";
      const rows = await queryRows(pool, sql, args);
      return rows.map((row) => ({
        id: asString(row[0]),
        filename: asString(row[1]),
        title: asString(row[2]),
        path: asString(row[3]),
        relative_path: asString(row[4]),
        source_kind: asString(row[5]),
        deleted_at: asUtcTimestamp(row[6]),
        archived_at: asString(row[7]),
        aliases: parseStringArrayJson(asString(row[8])),
      }));
    },

    async listDocumentsWithContent(): Promise<Document[]> {
      const rows = await queryRows(
        pool,
        `SELECT id, filename, title, path, content, file_type,
          COALESCE(page_count, 0), COALESCE(status, ''), COALESCE(source_kind, ''),
          COALESCE(relative_path, ''), COALESCE(tags, '[]'), COALESCE(date, ''),
          COALESCE(metadata, ''), COALESCE(stale_since, ''), COALESCE(highlights, '[]'),
          COALESCE(version, 0), COALESCE(page_type, ''),
          COALESCE(confidence, ''), COALESCE(page_status, ''), COALESCE(experience_kind, ''),
          COALESCE(last_verified, ''), COALESCE(review_after, ''), COALESCE(archived_at, ''),
          COALESCE(archive_reason, ''), COALESCE(superseded_by, ''),
          COALESCE(aliases, '[]'), COALESCE(symptoms, '[]')
        FROM documents WHERE space_id = $1 AND status != 'failed' AND COALESCE(deleted_at, '') = '' ORDER BY path, filename`,
        [spaceId],
      );
      return rows.map((row) => {
        const pathVal = asString(row[3]);
        const relPath = asString(row[9]);
        const storedType = asString(row[16]);
        return {
          id: asString(row[0]),
          filename: asString(row[1]),
          title: asString(row[2]),
          path: pathVal,
          content: asString(row[4]),
          file_type: asString(row[5]),
          page_count: asNumber(row[6]),
          status: asString(row[7]),
          source_kind: asString(row[8]),
          relative_path: relPath,
          tags: parseStringArrayJson(asString(row[10])),
          date: asString(row[11]),
          metadata: asString(row[12]),
          stale_since: asString(row[13]),
          highlights: asString(row[14]),
          version: asNumber(row[15]),
          page_type: storedType || wikiPageTypeFromPaths(relPath, pathVal),
          confidence: asString(row[17]),
          page_status: asString(row[18]),
          experience_kind: asString(row[19]),
          last_verified: asString(row[20]),
          review_after: asString(row[21]),
          archived_at: asString(row[22]),
          archive_reason: asString(row[23]),
          superseded_by: asString(row[24]),
          aliases: parseStringArrayJson(asString(row[25])),
          symptoms: parseStringArrayJson(asString(row[26])),
          user_id: "",
          document_number: 0,
          file_size: 0,
          error_message: "",
          parser: "",
          content_hash: "",
          created_at: "",
          updated_at: "",
          space_id: spaceId,
        };
      });
    },
  };
}
