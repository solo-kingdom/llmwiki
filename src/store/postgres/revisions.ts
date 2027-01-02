import { randomUUID } from "node:crypto";
import path from "node:path";
import type { Pool, PoolClient } from "pg";
import {
  CanonicalPageConflictError,
  canonicalKeysForDocument,
  canonicalPathLockKey,
  findCanonicalPageConflict,
  type CanonicalPageCandidate,
} from "../../engine/canonical.js";
import { chunkText, type ChunkConfig } from "../../engine/chunker.js";
import { folderPathFromWikiRelPath, resolvePageType } from "../../engine/wiki_org.js";
import type {
  DirectIngestCommitInput,
  DirectIngestCommitResult,
  RevisionStore,
} from "../interfaces.js";
import { JOB_COLUMNS, scanJob } from "./ingest_jobs.js";
import {
  buildChangeSetListWhere,
  clampHistoryListLimit,
  clampHistoryListOffset,
  emptyChangeSetKindCounts,
  isListedChangeSetKind,
  type ChangeSetListFilter,
  type ChangeSetListResult,
} from "../history_list.js";
import {
  DEFAULT_SPACE_ID,
  type ChangeSet,
  type Chunk,
  type Document,
  type PageRevision,
  type PageWrite,
  type RefEdge,
  type RevisionOperation,
} from "../types.js";
import { loadChunkConfigTx, replaceChunksInTx } from "./chunks.js";
import { parseStringArrayJson, stringArrayJson, syncDocumentMetaFromContent } from "./doc_meta.js";
import { ensureFolderAncestorsTx, releaseSoftDeletedPath } from "./folders.js";
import { bumpSpaceDataRevisionTx } from "./lint_snapshots.js";
import {
  mergeReferenceEntriesWithClient,
  replaceReferenceEntriesWithClient,
} from "./reference_entries.js";
import {
  NOW_TEXT,
  asNumber,
  asString,
  asUtcTimestamp,
  exec,
  queryOne,
  queryRows,
  toDbUtcTimestamp,
  withTransaction,
} from "./sql.js";

const REVISION_COLUMNS = `
  r.id, r.document_id, r.relative_path, r.revision_no, r.parent_revision_id,
  r.change_set_id, r.operation, r.title, r.content, r.metadata, r.content_hash,
  r.source_kind, r.file_type, r.actor, r.created_at`;

const CHANGE_SET_COLUMNS = `
  cs.id, cs.kind, cs.job_id, cs.review_id, cs.source_blob_id, cs.archive_file_id, cs.source_filename,
  cs.normalized_content, cs.summary, cs.rollback_of, cs.created_at,
  (SELECT COUNT(*) FROM page_revisions pr WHERE pr.change_set_id = cs.id)`;

const REVISION_DOCUMENT_COLUMNS = `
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

function scanRevision(row: unknown[]): PageRevision {
  return {
    id: asString(row[0]),
    document_id: asString(row[1]),
    relative_path: asString(row[2]),
    revision_no: asNumber(row[3]),
    parent_revision_id: asString(row[4]),
    change_set_id: asString(row[5]),
    operation: asString(row[6]) as RevisionOperation,
    title: asString(row[7]),
    content: asString(row[8]),
    metadata: asString(row[9]),
    content_hash: asString(row[10]),
    source_kind: asString(row[11]),
    file_type: asString(row[12]),
    actor: asString(row[13]),
    created_at: asUtcTimestamp(row[14]),
  };
}

function scanChangeSet(row: unknown[]): ChangeSet {
  return {
    id: asString(row[0]),
    kind: asString(row[1]),
    job_id: asString(row[2]),
    review_id: asString(row[3]),
    source_blob_id: asString(row[4]),
    archive_file_id: asString(row[5]),
    source_filename: asString(row[6]),
    normalized_content: asString(row[7]),
    summary: asString(row[8]),
    rollback_of: asString(row[9]),
    created_at: asUtcTimestamp(row[10]),
    page_count: asNumber(row[11]),
  };
}

function scanRevisionDocument(row: unknown[]): Document {
  const tagsRaw = asString(row[13]);
  let tags: string[] = [];
  if (tagsRaw) {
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

function actorForKind(kind: string): string {
  switch (kind) {
    case "ingest":
      return "ingest";
    case "review_apply":
      return "review";
    case "rollback":
      return "rollback";
    case "import":
      return "migration";
    default:
      return "api";
  }
}

function pathDir(relPath: string): string {
  const dir = path.posix.dirname(relPath);
  if (dir === "." || dir === "/") return "/";
  return `/${dir.replace(/^\/+/, "")}/`;
}

function writePath(write: PageWrite): string {
  return write.document ? write.document.relative_path : write.relative_path;
}

async function lockWorkspace(client: PoolClient, spaceId: string): Promise<void> {
  await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`llmwiki:workspace:${spaceId}`]);
}

async function lockCanonicalPages(client: PoolClient, spaceId: string, writes: PageWrite[]): Promise<void> {
  const keys = new Set<string>();
  for (const write of writes) {
    const pathKey = canonicalPathLockKey(writePath(write));
    if (pathKey) keys.add(pathKey);
    if (write.document) {
      for (const key of canonicalKeysForDocument(write.document)) keys.add(key);
    }
  }
  for (const key of [...keys].sort()) {
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`llmwiki:canonical:${spaceId}:${key}`]);
  }
}

export const CANONICAL_METADATA_COLUMNS = `
  COALESCE(id, ''), COALESCE(filename, ''), COALESCE(title, ''),
  COALESCE(relative_path, ''), COALESCE(source_kind, ''),
  COALESCE(deleted_at, ''), COALESCE(archived_at, ''), COALESCE(aliases, '[]')`;

function scanCanonicalCandidate(row: unknown[]): CanonicalPageCandidate {
  return {
    id: asString(row[0]),
    filename: asString(row[1]),
    title: asString(row[2]),
    relative_path: asString(row[3]),
    source_kind: asString(row[4]),
    deleted_at: asUtcTimestamp(row[5]),
    archived_at: asString(row[6]),
    aliases: parseStringArrayJson(asString(row[7])),
  };
}

async function assertNoCanonicalPageConflicts(
  client: PoolClient,
  spaceId: string,
  writes: PageWrite[],
): Promise<void> {
  if (!writes.some((write) => write.document && canonicalKeysForDocument(write.document).length > 0)) return;
  const rows = await queryRows(
    client,
    `SELECT ${CANONICAL_METADATA_COLUMNS} FROM documents
     WHERE space_id = $1 AND source_kind='wiki' AND COALESCE(deleted_at,'')='' AND COALESCE(archived_at,'')=''`,
    [spaceId],
  );
  const deletingPaths = new Set(
    writes.filter((w) => w.operation === "delete" || !w.document).map((w) => writePath(w)),
  );
  const existing = rows.map(scanCanonicalCandidate).filter((doc) => !deletingPaths.has(doc.relative_path));
  const accepted: CanonicalPageCandidate[] = [];
  for (const write of writes) {
    if (!write.document) continue;
    const conflict = findCanonicalPageConflict(write.document, [...existing, ...accepted]);
    if (conflict) throw new CanonicalPageConflictError(writePath(write), conflict);
    accepted.push(write.document);
  }
}

async function insertChangeSet(client: PoolClient, spaceId: string, changeSet: ChangeSet): Promise<void> {
  const targetSpace = changeSet.space_id || spaceId;
  changeSet.space_id = targetSpace;
  await client.query(
    `INSERT INTO change_sets (id, space_id, kind, job_id, review_id, source_blob_id, archive_file_id, source_filename,
      normalized_content, summary, rollback_of)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [
      changeSet.id,
      targetSpace,
      changeSet.kind,
      changeSet.job_id ?? "",
      changeSet.review_id ?? "",
      changeSet.source_blob_id ?? "",
      changeSet.archive_file_id ?? "",
      changeSet.source_filename ?? "",
      changeSet.normalized_content ?? "",
      changeSet.summary ?? "",
      changeSet.rollback_of ?? "",
    ],
  );
}

async function findDocumentForUpdate(
  client: PoolClient,
  spaceId: string,
  id: string,
  relPath: string,
): Promise<Document | null> {
  if (id) {
    const row = await queryOne(
      client,
      `SELECT ${REVISION_DOCUMENT_COLUMNS} FROM documents WHERE id=$1 AND space_id=$2 FOR UPDATE`,
      [id, spaceId],
    );
    if (row) return scanRevisionDocument(row);
  }
  const row = await queryOne(
    client,
    `SELECT ${REVISION_DOCUMENT_COLUMNS} FROM documents WHERE space_id=$1 AND relative_path=$2 FOR UPDATE`,
    [spaceId, relPath],
  );
  return row ? scanRevisionDocument(row) : null;
}

async function insertRevision(
  client: PoolClient,
  spaceId: string,
  changeSetID: string,
  kind: string,
  documentID: string,
  relPath: string,
  operation: RevisionOperation,
  doc: Document,
): Promise<void> {
  let parentID = "";
  let revisionNo = 1;
  const latest = await queryOne<[string, number]>(
    client,
    "SELECT id, revision_no FROM page_revisions WHERE document_id=$1 ORDER BY revision_no DESC LIMIT 1",
    [documentID],
  );
  if (latest) {
    parentID = asString(latest[0]);
    const parentNo = asNumber(latest[1]);
    if (parentNo > 0) revisionNo = parentNo + 1;
  }
  await client.query(
    `INSERT INTO page_revisions (id, space_id, document_id, relative_path, revision_no, parent_revision_id,
      change_set_id, operation, title, content, metadata, content_hash, source_kind,
      file_type, actor)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
    [
      randomUUID(),
      spaceId,
      documentID,
      relPath,
      revisionNo,
      parentID,
      changeSetID,
      operation,
      doc.title,
      doc.content,
      doc.metadata,
      doc.content_hash,
      doc.source_kind,
      doc.file_type,
      actorForKind(kind),
    ],
  );
}

function buildRestoreChunks(doc: Document, config: ChunkConfig): Chunk[] {
  if (!doc.content.trim()) return [];
  return chunkText(doc.content, 1, config).map((chunk) => ({
    id: "",
    document_id: doc.id,
    chunk_index: chunk.index,
    content: chunk.content,
    page: chunk.page,
    start_char: chunk.startChar,
    token_count: chunk.tokenCount,
    header_breadcrumb: chunk.headerBreadcrumb,
  }));
}

async function replaceRefs(client: PoolClient, sourceID: string, refs: RefEdge[]): Promise<void> {
  await client.query("DELETE FROM document_references WHERE source_document_id=$1", [sourceID]);
  for (const edge of refs) {
    await client.query(
      `INSERT INTO document_references (id, source_document_id, target_document_id, reference_type, page)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (source_document_id, target_document_id, reference_type) DO NOTHING`,
      [randomUUID(), edge.source_id, edge.target_id, edge.ref_type, edge.page],
    );
  }
}

function candidateLinkKeysForNewDoc(doc: Document): Set<string> {
  const keys = new Set<string>();
  const add = (raw: string | undefined) => {
    const clean = (raw ?? "").trim().replace(/^\/+|\/+$/g, "").toLowerCase();
    if (!clean) return;
    keys.add(clean);
    if (clean.endsWith(".md")) keys.add(clean.slice(0, -3));
    if (clean.startsWith("wiki/")) {
      const noWiki = clean.slice("wiki/".length);
      keys.add(noWiki);
      if (noWiki.endsWith(".md")) keys.add(noWiki.slice(0, -3));
    }
  };
  add(doc.relative_path);
  add(doc.filename);
  add(doc.title);
  for (const alias of doc.aliases ?? []) add(alias);
  return keys;
}

function extractRawEntryLinkKey(rawText: string): string {
  const stripped = rawText
    .trim()
    .replace(/^\[\[/, "")
    .replace(/\]\]$/, "")
    .split("|")[0]!
    .split("#")[0]!
    .trim()
    .replace(/^\/+|\/+$/g, "")
    .toLowerCase();
  return stripped.endsWith(".md") ? stripped.slice(0, -3) : stripped;
}

async function backfillUnboundReferenceEntriesTx(
  client: PoolClient,
  spaceId: string,
  newDoc: Document,
): Promise<void> {
  if (newDoc.source_kind !== "wiki" || !newDoc.id) return;
  const keys = candidateLinkKeysForNewDoc(newDoc);
  if (keys.size === 0) return;
  const unboundRows = await queryRows<[string, string, string]>(
    client,
    `SELECT e.id, e.document_id, e.raw_text
     FROM document_reference_entries e
     JOIN documents src ON src.id = e.document_id
       AND src.space_id = $1
       AND COALESCE(src.deleted_at, '') = ''
       AND COALESCE(src.archived_at, '') = ''
     WHERE e.target_document_id IS NULL AND e.document_id != $2`,
    [spaceId, newDoc.id],
  );
  for (const row of unboundRows) {
    const entryId = asString(row[0]);
    const sourceDocId = asString(row[1]);
    const rawText = asString(row[2]);
    if (!entryId || !sourceDocId || !rawText) continue;
    const key = extractRawEntryLinkKey(rawText);
    if (!key || !keys.has(key)) continue;
    await client.query(
      `UPDATE document_reference_entries SET target_document_id = $2 WHERE id = $1`,
      [entryId, newDoc.id],
    );
    await client.query(
      `INSERT INTO document_references (id, source_document_id, target_document_id, reference_type, page)
       VALUES ($1, $2, $3, 'links_to', NULL)
       ON CONFLICT (source_document_id, target_document_id, reference_type) DO NOTHING`,
      [randomUUID(), sourceDocId, newDoc.id],
    );
  }
}

export class VersionConflictError extends Error {
  readonly code = "VERSION_CONFLICT";
  readonly status = 409;
  readonly reason: "version_mismatch" | "content_hash_mismatch" | "already_exists";
  readonly current_version?: number;
  readonly expected_version?: number;
  readonly current_content_hash?: string;
  readonly expected_content_hash?: string;
  readonly relative_path?: string;
  readonly document_id?: string;

  constructor(
    message: string,
    details: {
      reason: "version_mismatch" | "content_hash_mismatch" | "already_exists";
      current_version?: number;
      expected_version?: number;
      current_content_hash?: string;
      expected_content_hash?: string;
      relative_path?: string;
      document_id?: string;
    },
  ) {
    super(message);
    this.name = "VersionConflictError";
    this.reason = details.reason;
    if (details.current_version !== undefined) this.current_version = details.current_version;
    if (details.expected_version !== undefined) this.expected_version = details.expected_version;
    if (details.current_content_hash !== undefined) this.current_content_hash = details.current_content_hash;
    if (details.expected_content_hash !== undefined) this.expected_content_hash = details.expected_content_hash;
    if (details.relative_path !== undefined) this.relative_path = details.relative_path;
    if (details.document_id !== undefined) this.document_id = details.document_id;
  }
}

export class DirectIngestStepError extends Error {
  readonly code: string;
  readonly status = 500;
  readonly document_id: string;
  readonly change_set_id: string;
  readonly archive_file_id: string;
  readonly missing_step: string;
  readonly remediation: string;
  readonly rolled_back: boolean;

  constructor(
    message: string,
    details: {
      code?: string;
      document_id: string;
      change_set_id: string;
      archive_file_id: string;
      missing_step: string;
      remediation: string;
      rolled_back: boolean;
    },
  ) {
    super(message);
    this.name = "DirectIngestStepError";
    this.code = details.code ?? "DIRECT_INGEST_LINK_FAILED";
    this.document_id = details.document_id;
    this.change_set_id = details.change_set_id;
    this.archive_file_id = details.archive_file_id;
    this.missing_step = details.missing_step;
    this.remediation = details.remediation;
    this.rolled_back = details.rolled_back;
  }
}

function enforceWritePreconditions(
  write: PageWrite,
  existing: Document | null,
  relPath: string,
): void {
  const expectedVersion = write.preconditions?.expected_version ?? write.expected_version;
  const expectedHash = (
    write.preconditions?.expected_content_hash ??
    write.expected_content_hash ??
    ""
  ).trim();
  const mustNotExist = Boolean(write.preconditions?.must_not_exist ?? write.must_not_exist);
  const activeExisting = existing && !existing.deleted_at ? existing : null;

  if (mustNotExist && activeExisting) {
    throw new VersionConflictError(`document already exists: ${relPath}`, {
      reason: "already_exists",
      current_version: activeExisting.version,
      ...(expectedVersion !== undefined ? { expected_version: expectedVersion } : {}),
      current_content_hash: activeExisting.content_hash,
      relative_path: relPath,
      document_id: activeExisting.id,
    });
  }

  if (expectedVersion !== undefined) {
    if (!activeExisting || activeExisting.version !== expectedVersion) {
      throw new VersionConflictError(
        activeExisting
          ? `document version conflict: expected ${expectedVersion}, current ${activeExisting.version}`
          : `document version conflict: expected ${expectedVersion}, document not found`,
        {
          reason: "version_mismatch",
          ...(activeExisting ? { current_version: activeExisting.version } : {}),
          expected_version: expectedVersion,
          ...(activeExisting ? { current_content_hash: activeExisting.content_hash } : {}),
          relative_path: relPath,
          ...(activeExisting ? { document_id: activeExisting.id } : {}),
        },
      );
    }
  }

  if (expectedHash) {
    if (!activeExisting || activeExisting.content_hash !== expectedHash) {
      throw new VersionConflictError("document content hash conflict", {
        reason: "content_hash_mismatch",
        ...(activeExisting ? { current_version: activeExisting.version } : {}),
        ...(expectedVersion !== undefined ? { expected_version: expectedVersion } : {}),
        current_content_hash: activeExisting?.content_hash ?? "",
        expected_content_hash: expectedHash,
        relative_path: relPath,
        ...(activeExisting ? { document_id: activeExisting.id } : {}),
      });
    }
  }
}

async function applyPageWrite(
  client: PoolClient,
  spaceId: string,
  changeSetID: string,
  kind: string,
  write: PageWrite,
): Promise<Document | null> {
  const relPath = writePath(write);
  if (!relPath) throw new Error("relative path is required");

  const existing = await findDocumentForUpdate(client, spaceId, write.document?.id ?? "", relPath);
  enforceWritePreconditions(write, existing, relPath);

  if (!write.document) {
    if (!existing) throw new Error(`document not found: ${relPath}`);
    await client.query(
      `UPDATE documents SET deleted_at = (${NOW_TEXT}), updated_at = (${NOW_TEXT}) WHERE id = $1 AND space_id = $2`,
      [existing.id, spaceId],
    );
    await client.query("DELETE FROM document_chunks WHERE document_id = $1", [existing.id]);
    await client.query(
      "DELETE FROM document_references WHERE source_document_id = $1 OR target_document_id = $1",
      [existing.id],
    );
    await client.query(
      "UPDATE document_reference_entries SET target_document_id = NULL WHERE target_document_id = $1",
      [existing.id],
    );
    await client.query("DELETE FROM document_reference_entries WHERE document_id = $1", [existing.id]);
    await client.query(
      "DELETE FROM mirror_links WHERE space_id = $1 AND target_type = 'wiki_document' AND target_id = $2",
      [spaceId, existing.id],
    );
    await insertRevision(
      client,
      spaceId,
      changeSetID,
      kind,
      existing.id,
      relPath,
      write.operation || "delete",
      existing,
    );
    return null;
  }

  const doc: Document = { ...write.document, space_id: spaceId, tags: [...(write.document.tags ?? [])] };
  doc.relative_path = relPath;
  if (!doc.path) doc.path = pathDir(relPath);
  if (!doc.filename) doc.filename = path.posix.basename(relPath);
  if (!doc.user_id) doc.user_id = "default";
  if (!doc.status) doc.status = "ready";
  syncDocumentMetaFromContent(doc);
  doc.page_type =
    doc.source_kind === "wiki"
      ? resolvePageType("", doc.page_type ?? "", relPath)
      : (doc.page_type ?? "");

  if (!existing) {
    await releaseSoftDeletedPath(client, relPath, spaceId);
    if (!doc.id) doc.id = randomUUID();
    if (!doc.document_number) {
      const row = await queryOne<[number]>(
        client,
        "SELECT COALESCE(MAX(document_number), 0) + 1 FROM documents WHERE space_id = $1",
        [spaceId],
      );
      doc.document_number = row ? asNumber(row[0]) : 1;
    }
    await client.query(
      `INSERT INTO documents (id, space_id, user_id, filename, title, path, relative_path, source_kind,
        file_type, file_size, document_number, status, page_count, content, tags, date,
        metadata, error_message, version, parser, content_hash, stale_since, highlights,
        page_type, confidence, page_status, experience_kind, last_verified, review_after,
        archived_at, archive_reason, superseded_by, aliases, symptoms,
        deleted_at, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,NULLIF($22, ''),$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,'',${NOW_TEXT},${NOW_TEXT})`,
      [
        doc.id,
        spaceId,
        doc.user_id,
        doc.filename,
        doc.title,
        doc.path,
        doc.relative_path,
        doc.source_kind,
        doc.file_type,
        doc.file_size,
        doc.document_number,
        doc.status,
        doc.page_count,
        doc.content,
        JSON.stringify(doc.tags),
        doc.date,
        doc.metadata,
        doc.error_message,
        doc.version,
        doc.parser,
        doc.content_hash,
        toDbUtcTimestamp(doc.stale_since),
        doc.highlights,
        doc.page_type,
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
  } else {
    doc.id = existing.id;
    if (!doc.document_number) doc.document_number = existing.document_number;
    if (existing.relative_path !== relPath) {
      await releaseSoftDeletedPath(client, relPath, spaceId);
    }
    await client.query(
      `UPDATE documents SET user_id=$2, filename=$3, title=$4, path=$5, relative_path=$6,
        source_kind=$7, file_type=$8, file_size=$9, document_number=$10, status=$11,
        page_count=$12, content=$13, tags=$14, date=$15, metadata=$16, error_message=$17,
        version=$18, parser=$19, content_hash=$20, stale_since=NULLIF($21, ''), highlights=$22,
        page_type=$23, confidence=$24, page_status=$25, experience_kind=$26,
        last_verified=$27, review_after=$28, archived_at=$29, archive_reason=$30,
        superseded_by=$31, aliases=$32, symptoms=$33, deleted_at='', updated_at=(${NOW_TEXT})
       WHERE id=$1 AND space_id=$34`,
      [
        doc.id,
        doc.user_id,
        doc.filename,
        doc.title,
        doc.path,
        doc.relative_path,
        doc.source_kind,
        doc.file_type,
        doc.file_size,
        doc.document_number,
        doc.status,
        doc.page_count,
        doc.content,
        JSON.stringify(doc.tags),
        doc.date,
        doc.metadata,
        doc.error_message,
        existing.version + 1,
        doc.parser,
        doc.content_hash,
        toDbUtcTimestamp(doc.stale_since),
        doc.highlights,
        doc.page_type,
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
        spaceId,
      ],
    );
    doc.version = existing.version + 1;
  }

  if (doc.source_kind === "wiki") {
    const folder = folderPathFromWikiRelPath(relPath);
    if (folder) await ensureFolderAncestorsTx(client, folder, spaceId);
  }

  const operation: RevisionOperation =
    write.operation || (existing ? "update" : "create");
  await insertRevision(client, spaceId, changeSetID, kind, doc.id, relPath, operation, doc);
  await replaceChunksInTx(client, doc.id, write.chunks, doc.title || doc.filename);

  // Atomically persist reference entries and derived document_references inside the same transaction
  // to eliminate any zero-edge window between document commit and reference rebuild.
  if (write.ref_entries !== undefined) {
    const mode = write.ref_entries_mode ?? (!existing ? "replace" : "merge");
    if (mode === "replace") {
      await replaceReferenceEntriesWithClient(client, doc.id, write.ref_entries);
    } else if (write.ref_entries.length > 0) {
      await mergeReferenceEntriesWithClient(client, doc.id, write.ref_entries);
    }
  }

  const boundEntryRows = await queryRows<[string]>(
    client,
    `SELECT DISTINCT target_document_id FROM document_reference_entries
     WHERE document_id = $1 AND target_document_id IS NOT NULL AND target_document_id != ''`,
    [doc.id],
  );
  const seenEdge = new Set<string>();
  const mergedRefs: RefEdge[] = [];
  for (const edge of write.refs) {
    const normalized: RefEdge = { ...edge, source_id: doc.id };
    const k = `${normalized.target_id}\0${normalized.ref_type}`;
    if (!normalized.target_id || seenEdge.has(k)) continue;
    seenEdge.add(k);
    mergedRefs.push(normalized);
  }
  for (const row of boundEntryRows) {
    const targetId = asString(row[0]);
    const k = `${targetId}\0links_to`;
    if (!targetId || targetId === doc.id || seenEdge.has(k)) continue;
    seenEdge.add(k);
    mergedRefs.push({ source_id: doc.id, target_id: targetId, ref_type: "links_to", page: null });
  }
  await replaceRefs(client, doc.id, mergedRefs);
  if (write.ref_entries !== undefined || write.refs.length > 0) {
    write.refs_persisted_in_tx = true;
  }

  if (!existing) {
    await backfillUnboundReferenceEntriesTx(client, spaceId, doc);
  }

  write.document.id = doc.id;
  write.document.version = doc.version;
  return doc;
}

async function queryRevisions(client: Pool | PoolClient, suffix: string, args: unknown[]): Promise<PageRevision[]> {
  const rows = await queryRows(client, `SELECT ${REVISION_COLUMNS} FROM page_revisions r ${suffix}`, args);
  return rows.map(scanRevision);
}

function documentFromRevision(revision: PageRevision): Document {
  const doc: Document = {
    id: revision.document_id ?? "",
    user_id: "default",
    filename: path.posix.basename(revision.relative_path),
    title: revision.title,
    path: pathDir(revision.relative_path),
    relative_path: revision.relative_path,
    source_kind: revision.source_kind,
    file_type: revision.file_type,
    file_size: 0,
    document_number: 0,
    status: "ready",
    page_count: 0,
    content: revision.content,
    tags: [],
    date: "",
    metadata: revision.metadata,
    error_message: "",
    version: 0,
    parser: "",
    content_hash: revision.content_hash,
    stale_since: "",
    highlights: "",
    created_at: "",
    updated_at: "",
  };
  syncDocumentMetaFromContent(doc);
  return doc;
}

export function revisionsRepo(pool: Pool, spaceId = DEFAULT_SPACE_ID): RevisionStore {
  return {
    async applyChangeSet(changeSet: ChangeSet, writes: PageWrite[]): Promise<void> {
      if (!changeSet) throw new Error("nil change set");
      if (!changeSet.kind) throw new Error("change set kind is required");
      await withTransaction(pool, async (client) => {
        await lockCanonicalPages(client, spaceId, writes);
        await assertNoCanonicalPageConflicts(client, spaceId, writes);
        if (!changeSet.id) changeSet.id = randomUUID();
        await insertChangeSet(client, spaceId, changeSet);
        for (const write of writes) {
          if (write.document && !write.document.id) write.document.id = randomUUID();
          await applyPageWrite(client, spaceId, changeSet.id, changeSet.kind, write);
        }
        if (writes.length > 0) {
          await bumpSpaceDataRevisionTx(client, spaceId);
        }
      });
    },

    async commitDirectIngest(input: DirectIngestCommitInput): Promise<DirectIngestCommitResult> {
      const { changeSet, write, job } = input;
      if (!changeSet) throw new Error("nil change set");
      if (!changeSet.kind) throw new Error("change set kind is required");
      const targetDoc = write.document;
      if (!targetDoc) throw new Error("direct ingest requires a document write");
      if (!job) throw new Error("nil ingest job");

      return withTransaction(pool, async (client) => {
        await lockCanonicalPages(client, spaceId, [write]);
        await assertNoCanonicalPageConflicts(client, spaceId, [write]);

        if (!changeSet.id) changeSet.id = randomUUID();
        if (!job.id) job.id = randomUUID();
        const archiveFileId = (input.archiveFileId ?? job.archive_file_id ?? "").trim();
        changeSet.job_id = job.id;
        if (archiveFileId) changeSet.archive_file_id = archiveFileId;

        await insertChangeSet(client, spaceId, changeSet);
        if (!targetDoc.id) targetDoc.id = randomUUID();
        const savedDoc = await applyPageWrite(client, spaceId, changeSet.id, changeSet.kind, write);
        if (!savedDoc) throw new Error("direct ingest write produced no document");

        const summary = job.result_summary?.trim() || `direct: ${savedDoc.relative_path}`;
        const jobRow = await queryOne(
          client,
          `INSERT INTO ingest_jobs (
            id, space_id, parent_job_id, input_type, source_path, source_ref, status, execution_mode,
            retries, max_retries, error, error_code, error_message,
            missing_dependency, remediation, result_summary, archive_file_id, run_after, hints_json, created_at, updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, 'succeeded', 'direct', 0, $7, '', '', '', '', '', $8, $9, '', '', ${NOW_TEXT}, ${NOW_TEXT})
          RETURNING ${JOB_COLUMNS}`,
          [
            job.id,
            spaceId,
            job.parent_job_id?.trim() ? job.parent_job_id.trim() : null,
            (job.input_type || "text").trim(),
            job.source_path,
            (job.source_ref ?? "").trim(),
            job.max_retries > 0 ? job.max_retries : 3,
            summary,
            archiveFileId,
          ],
        );
        if (!jobRow) throw new Error("create direct ingest job: no row returned");
        const savedJob = scanJob(jobRow);
        Object.assign(job, savedJob);

        if (input.rulesHash) {
          await client.query(
            `INSERT INTO ingest_job_events (job_id, step, phase, message, payload, created_at)
             VALUES ($1, 'system', 'direct', 'rules snapshot', $2, ${NOW_TEXT})`,
            [savedJob.id, JSON.stringify({ rules_hash: input.rulesHash })],
          );
        }

        if (archiveFileId) {
          let archiveSha = (input.archiveSha256 ?? "").trim();
          try {
            const afRow = await queryOne<[string, string]>(
              client,
              `SELECT space_id, COALESCE(sha256, '') FROM archive_files WHERE id = $1 FOR UPDATE`,
              [archiveFileId],
            );
            if (!afRow || asString(afRow[0]) !== spaceId) {
              throw new Error(`archive file not found in space ${spaceId}: ${archiveFileId}`);
            }
            if (!archiveSha) archiveSha = asString(afRow[1]);

            await client.query(
              `INSERT INTO document_archive_sources (document_id, archive_file_id, change_set_id, relation, created_at)
               VALUES ($1, $2, $3, $4, ${NOW_TEXT})
               ON CONFLICT (document_id, archive_file_id)
               DO UPDATE SET change_set_id = EXCLUDED.change_set_id, relation = EXCLUDED.relation`,
              [savedDoc.id, archiveFileId, changeSet.id, input.linkRelation ?? "ingest_source"],
            );
          } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            throw new DirectIngestStepError(`link document archive source failed: ${msg}`, {
              document_id: savedDoc.id,
              change_set_id: changeSet.id,
              archive_file_id: archiveFileId,
              missing_step: "link_document_archive_source",
              remediation:
                "verify archive_file_id exists in the target space and retry direct ingest; the transaction was rolled back so archive was not marked synced",
              rolled_back: true,
            });
          }

          await client.query(
            `UPDATE archive_files
             SET sync_status = 'synced',
                 ingested_sha256 = $2,
                 last_synced_at = ${NOW_TEXT},
                 last_review_id = '',
                 ingest_job_id = $3,
                 updated_at = ${NOW_TEXT}
             WHERE id = $1 AND space_id = $4`,
            [archiveFileId, archiveSha, savedJob.id, spaceId],
          );
        }

        const cleanPath = (savedJob.source_path ?? "").trim();
        if (cleanPath || archiveFileId) {
          const reason = (input.supersedeReason ?? "").trim() || `superseded by direct ingest ${savedJob.id}`;
          const params: unknown[] = [reason, spaceId, savedJob.id];
          const conds: string[] = [];
          if (cleanPath) {
            params.push(cleanPath);
            conds.push(`source_path = $${params.length}`);
          }
          if (archiveFileId) {
            params.push(archiveFileId);
            conds.push(`archive_file_id = $${params.length}`);
          }
          await client.query(
            `UPDATE ingest_jobs SET
              status = 'superseded',
              result_summary = CASE WHEN result_summary = '' THEN $1 ELSE result_summary || '; ' || $1 END,
              runner_id = '',
              heartbeat_at = '',
              updated_at = ${NOW_TEXT}
            WHERE space_id = $2
              AND status = 'failed'
              AND id != $3
              AND (${conds.join(" OR ")})`,
            params,
          );
        }

        const persistedDocRow = await queryOne(
          client,
          `SELECT ${REVISION_DOCUMENT_COLUMNS} FROM documents WHERE id = $1 AND space_id = $2`,
          [savedDoc.id, spaceId],
        );
        const finalDoc = persistedDocRow ? scanRevisionDocument(persistedDocRow) : savedDoc;
        await bumpSpaceDataRevisionTx(client, spaceId);
        return {
          change_set_id: changeSet.id,
          document: finalDoc,
          job: savedJob,
        };
      });
    },

    async getChangeSet(id: string): Promise<ChangeSet | null> {
      const row = await queryOne(
        pool,
        `SELECT ${CHANGE_SET_COLUMNS} FROM change_sets cs WHERE cs.id=$1 AND cs.space_id=$2`,
        [id, spaceId],
      );
      return row ? scanChangeSet(row) : null;
    },

    async listChangeSets(filter: ChangeSetListFilter): Promise<ChangeSetListResult> {
      const limit = clampHistoryListLimit(filter.limit);
      const offset = clampHistoryListOffset(filter.offset);
      const filteredWhere = buildChangeSetListWhere(filter, { includeKinds: true, spaceId });
      const countsWhere = buildChangeSetListWhere(filter, { includeKinds: false, spaceId });
      const limitParam = filteredWhere.params.length + 1;
      const offsetParam = filteredWhere.params.length + 2;

      const [rows, totalRow, countRows] = await Promise.all([
        queryRows(
          pool,
          `SELECT ${CHANGE_SET_COLUMNS} FROM change_sets cs
           ${filteredWhere.clause}
           ORDER BY cs.created_at DESC, cs.id DESC
           LIMIT $${limitParam} OFFSET $${offsetParam}`,
          [...filteredWhere.params, limit, offset],
        ),
        queryOne<[number | string]>(
          pool,
          `SELECT COUNT(*)::int FROM change_sets cs ${filteredWhere.clause}`,
          filteredWhere.params,
        ),
        queryRows<[string, number | string]>(
          pool,
          `SELECT cs.kind, COUNT(*)::int FROM change_sets cs ${countsWhere.clause} GROUP BY cs.kind`,
          countsWhere.params,
        ),
      ]);

      const changes = rows.map(scanChangeSet);
      const total = asNumber(totalRow?.[0]);
      const counts = emptyChangeSetKindCounts();
      for (const row of countRows) {
        const kind = asString(row[0]).trim().toLowerCase();
        if (!isListedChangeSetKind(kind)) continue;
        counts[kind] = asNumber(row[1]);
      }

      return {
        changes,
        total,
        limit,
        offset,
        has_more: offset + changes.length < total,
        counts,
      };
    },

    async listChangeSetRevisions(changeSetID: string): Promise<PageRevision[]> {
      return queryRevisions(
        pool,
        "WHERE r.change_set_id=$1 AND r.space_id=$2 ORDER BY r.relative_path, r.revision_no",
        [changeSetID, spaceId],
      );
    },

    async listPageRevisions(relativePathOrDocId: string, limit: number): Promise<PageRevision[]> {
      const effectiveLimit = limit <= 0 ? 100 : limit;
      const docRow = await queryOne<[string]>(
        pool,
        `SELECT id FROM documents WHERE space_id = $2 AND (id = $1 OR relative_path = $1) LIMIT 1`,
        [relativePathOrDocId, spaceId],
      );
      if (docRow) {
        return queryRevisions(
          pool,
          "WHERE r.document_id=$1 AND r.space_id=$2 ORDER BY r.revision_no DESC LIMIT $3",
          [asString(docRow[0]), spaceId, effectiveLimit],
        );
      }
      const revRow = await queryOne<[string]>(
        pool,
        `SELECT document_id FROM page_revisions WHERE space_id=$2 AND relative_path=$1 ORDER BY revision_no DESC LIMIT 1`,
        [relativePathOrDocId, spaceId],
      );
      if (revRow) {
        return queryRevisions(
          pool,
          "WHERE r.document_id=$1 AND r.space_id=$2 ORDER BY r.revision_no DESC LIMIT $3",
          [asString(revRow[0]), spaceId, effectiveLimit],
        );
      }
      return [];
    },

    async latestRevision(documentID: string): Promise<PageRevision | null> {
      const row = await queryOne(
        pool,
        `SELECT ${REVISION_COLUMNS} FROM page_revisions r
         WHERE r.document_id=$1 AND r.space_id=$2 ORDER BY r.revision_no DESC LIMIT 1`,
        [documentID, spaceId],
      );
      return row ? scanRevision(row) : null;
    },

    async getRevision(id: string): Promise<PageRevision | null> {
      const row = await queryOne(
        pool,
        `SELECT ${REVISION_COLUMNS} FROM page_revisions r WHERE r.id=$1 AND r.space_id=$2`,
        [id, spaceId],
      );
      return row ? scanRevision(row) : null;
    },

    async undoChangeSet(changeSetID: string, actor: string): Promise<ChangeSet> {
      return withTransaction(pool, async (client) => {
        await lockWorkspace(client, spaceId);
        const targetRow = await queryOne(
          client,
          `SELECT ${CHANGE_SET_COLUMNS} FROM change_sets cs WHERE cs.id=$1 AND cs.space_id=$2`,
          [changeSetID, spaceId],
        );
        if (!targetRow) throw new Error(`load change set: not found ${changeSetID}`);
        const target = scanChangeSet(targetRow);
        const revisions = await queryRevisions(
          client,
          "WHERE r.change_set_id=$1 AND r.space_id=$2 ORDER BY r.document_id, r.revision_no",
          [changeSetID, spaceId],
        );
        const latest = new Map<string, PageRevision>();
        for (const revision of revisions) {
          const key = revision.document_id ?? "";
          const previous = latest.get(key);
          if (!previous || revision.revision_no > previous.revision_no) latest.set(key, revision);
        }
        const ordered = [...latest.values()].sort((a, b) =>
          (a.relative_path ?? "").localeCompare(b.relative_path ?? ""),
        );

        const newChangeSet: ChangeSet = {
          id: randomUUID(),
          space_id: spaceId,
          kind: "rollback",
          rollback_of: changeSetID,
          summary: `rollback: ${target.summary}`,
          page_count: 0,
          created_at: "",
        };
        await insertChangeSet(client, spaceId, newChangeSet);

        const chunkConfig = await loadChunkConfigTx(client);

        for (const revision of ordered) {
          let write: PageWrite;
          if (revision.operation === "create" || !revision.parent_revision_id) {
            write = {
              relative_path: revision.relative_path,
              document: null,
              operation: "delete",
              chunks: [],
              refs: [],
            };
          } else {
            const parentRow = await queryOne(
              client,
              `SELECT ${REVISION_COLUMNS} FROM page_revisions r WHERE r.id=$1 AND r.space_id=$2`,
              [revision.parent_revision_id, spaceId],
            );
            if (parentRow) {
              const parentRev = scanRevision(parentRow);
              const restoredDoc = documentFromRevision(parentRev);
              write = {
                relative_path: parentRev.relative_path,
                document: restoredDoc,
                operation: "restore",
                chunks: buildRestoreChunks(restoredDoc, chunkConfig),
                refs: [],
              };
            } else {
              write = {
                relative_path: revision.relative_path,
                document: null,
                operation: "delete",
                chunks: [],
                refs: [],
              };
            }
          }
          await applyPageWrite(client, spaceId, newChangeSet.id, newChangeSet.kind, write);
          newChangeSet.page_count += 1;
        }
        if (newChangeSet.page_count > 0) {
          await bumpSpaceDataRevisionTx(client, spaceId);
        }

        newChangeSet.created_at = nowString();
        return newChangeSet;
      });
    },

    async restoreRevision(revisionID: string, actor: string): Promise<ChangeSet> {
      return withTransaction(pool, async (client) => {
        await lockWorkspace(client, spaceId);
        const revisionRow = await queryOne(
          client,
          `SELECT ${REVISION_COLUMNS} FROM page_revisions r WHERE r.id=$1 AND r.space_id=$2`,
          [revisionID, spaceId],
        );
        if (!revisionRow) throw new Error(`load revision: not found ${revisionID}`);
        const revision = scanRevision(revisionRow);
        const newChangeSet: ChangeSet = {
          id: randomUUID(),
          space_id: spaceId,
          kind: "rollback",
          rollback_of: revision.change_set_id,
          summary: `restore revision ${revision.revision_no} of ${revision.relative_path}`,
          page_count: 1,
          created_at: "",
        };
        await insertChangeSet(client, spaceId, newChangeSet);
        const chunkConfig = await loadChunkConfigTx(client);
        let write: PageWrite;
        if (revision.operation === "delete") {
          write = {
            relative_path: revision.relative_path,
            document: null,
            operation: "delete",
            chunks: [],
            refs: [],
          };
        } else {
          const restoredDoc = documentFromRevision(revision);
          write = {
            relative_path: revision.relative_path,
            document: restoredDoc,
            operation: "restore",
            chunks: buildRestoreChunks(restoredDoc, chunkConfig),
            refs: [],
          };
        }
        await applyPageWrite(client, spaceId, newChangeSet.id, newChangeSet.kind, write);
        await bumpSpaceDataRevisionTx(client, spaceId);
        newChangeSet.created_at = nowString();
        return newChangeSet;
      });
    },

    async seedInitialRevisions(actor: string): Promise<number> {
      const effectiveActor = actor || "migration";
      return withTransaction(pool, async (client) => {
        await lockWorkspace(client, spaceId);
        const rows = await queryRows(
          client,
          `SELECT d.id, d.relative_path, COALESCE(d.title,''), COALESCE(d.content,''),
            COALESCE(d.metadata,''), COALESCE(d.content_hash,''), COALESCE(d.source_kind,''),
            COALESCE(d.file_type,'')
           FROM documents d
           WHERE d.space_id = $1 AND COALESCE(d.deleted_at,'') = ''
             AND NOT EXISTS (SELECT 1 FROM page_revisions r WHERE r.document_id = d.id)`,
          [spaceId],
        );
        if (rows.length === 0) return 0;
        const changeSet: ChangeSet = {
          id: randomUUID(),
          space_id: spaceId,
          kind: "import",
          summary: `import ${rows.length} page(s)`,
          page_count: rows.length,
          created_at: "",
        };
        await insertChangeSet(client, spaceId, changeSet);
        for (const row of rows) {
          await client.query(
            `INSERT INTO page_revisions (id, space_id, document_id, relative_path, revision_no, parent_revision_id,
              change_set_id, operation, title, content, metadata, content_hash, source_kind, file_type, actor)
             VALUES ($1,$2,$3,$4,1,'',$5,'create',$6,$7,$8,$9,$10,$11,$12)`,
            [
              randomUUID(),
              spaceId,
              asString(row[0]),
              asString(row[1]),
              changeSet.id,
              asString(row[2]),
              asString(row[3]),
              asString(row[4]),
              asString(row[5]),
              asString(row[6]),
              asString(row[7]),
              effectiveActor,
            ],
          );
        }
        return rows.length;
      });
    },
  };
}

function nowString(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}-${pad(now.getUTCDate())}T${pad(now.getUTCHours())}:${pad(now.getUTCMinutes())}:${pad(now.getUTCSeconds())}Z`;
}

