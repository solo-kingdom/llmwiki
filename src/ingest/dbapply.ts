import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { chunkText, defaultChunkConfig, loadChunkConfig, type ChunkConfig } from "../engine/chunker.js";
import { assertValidWikiDocumentMutation } from "../engine/document_mutation.js";
import {
  getMetadataJSON,
  parseFrontmatter,
  titleFromFilename,
  upsertFrontmatterFields,
} from "../engine/frontmatter.js";
import { normalizeWikiContent, type ExtractedReferenceEntry } from "../engine/ref_sections.js";
import { ReferenceParser } from "../engine/references.js";
import { syncWikiDocumentBlueprintLinksFromContent } from "../mirror/wiki_sync.js";
import { experienceShapeScore } from "../engine/lint.js";
import {
  evaluateWikiPlacement,
  resolveSpaceIngestPolicy,
  writeOriginForChangeSet,
} from "../engine/placement_policy.js";
import { resolvePageType } from "../engine/wiki_org.js";
import type { Store } from "../store/interfaces.js";
import type { ChangeSet, Chunk, Document, PageWrite } from "../store/types.js";
import {
  applyWikiBlocksInMemory,
  normalizeWikiFileBlocks,
} from "./fileblocks.js";
import type { ApplyWikiBlocksOptions, ApplyWikiResult, JobRecorder } from "./types.js";

export interface PreMergedPage {
  baseVersion: number;
  baseHash: string;
  baseContent: string;
  merged: string | null;
}

export interface ApplyState {
  db: Store | null;
  changeSetKind: string;
  changeSetJobId: string;
  changeSetReviewId: string;
  archiveFileId?: string;
  sourceFilename: string;
  normalizedContent: string;
  recorder: JobRecorder | null;
  preMerged?: Map<string, PreMergedPage>;
}

export async function applyBlocksToStore(
  _workspace: string,
  blocks: Map<string, string>,
  options: ApplyWikiBlocksOptions,
  state: ApplyState,
): Promise<{ result: ApplyWikiResult; changeSetId: string }> {
  if (!state.db) throw new Error("database not configured");
  const normalized = normalizeWikiFileBlocks(blocks);
  if (normalized.adjustments.length > 0 && state.recorder) {
    state.recorder.record("apply_files", "warn", "normalized FILE paths", {
      adjustments: normalized.adjustments,
    });
  }

  const { structurePolicyMode: mode } = await resolveSpaceIngestPolicy(state.db);
  const origin = writeOriginForChangeSet(state.changeSetKind);
  const folders = new Set<string>();
  if (mode === "enforce") {
    for (const folder of await state.db.listFolders(true)) folders.add(folder.path);
  }
  const existingByPath = new Map<string, Document | null>();
  for (const [rel, content] of normalized.blocks) {
    const existing = await state.db.getDocumentByRelativePath(rel);
    existingByPath.set(rel, existing);
    if (content === "---DELETE---\n") continue;
    const decision = evaluateWikiPlacement(rel, { mode, origin, existing: existing !== null, folders });
    for (const warning of decision.warnings) {
      state.recorder?.record("placement", "warn", warning, { path: rel, mode, origin });
    }
    if (origin === "auto_ingest" && !existing) {
      const fm = parseFrontmatter(content);
      if ((fm.type || "").toLowerCase() === "concept" && experienceShapeScore(content) >= 3) {
        const msg = `concept 页面呈明显经验排查结构（应改为 experience）: ${rel}`;
        if (mode === "enforce") throw new Error(msg);
        state.recorder?.record("placement", "warn", msg, { path: rel, mode, origin });
      }
      if ((fm.confidence || "").toLowerCase() === "high" && !fm.last_verified) {
        state.recorder?.record("placement", "warn", `首次自动生成页面自标 confidence: high 但缺少 last_verified，将降级为 medium: ${rel}`, { path: rel });
        normalized.blocks.set(
          rel,
          content.replace(/^confidence:\s*high\s*$/m, "confidence: medium"),
        );
      }
    }
  }

  const existingContentByPath = new Map<string, string | null>();
  const remainingBlocks = new Map<string, string>();
  const result: ApplyWikiResult = { written: [], deleted: [] };
  const contents = new Map<string, string>();

  for (const [rel, content] of normalized.blocks) {
    const existing = existingByPath.get(rel) ?? null;
    const pre = state.preMerged?.get(rel);
    if (
      pre &&
      content !== "---DELETE---\n" &&
      existing &&
      existing.version === pre.baseVersion &&
      existing.content_hash === pre.baseHash &&
      existing.content === pre.baseContent
    ) {
      if (pre.merged !== null) {
        contents.set(rel, pre.merged);
        result.written.push(rel);
      }
      continue;
    }
    existingContentByPath.set(rel, existing ? existing.content : null);
    remainingBlocks.set(rel, content);
  }

  if (remainingBlocks.size > 0) {
    const inLock = await applyWikiBlocksInMemory(
      existingContentByPath,
      remainingBlocks,
      options,
    );
    result.written.push(...inLock.result.written);
    result.deleted.push(...inLock.result.deleted);
    for (const [rel, text] of inLock.contents) {
      contents.set(rel, text);
    }
  }
  if (result.written.length === 0 && result.deleted.length === 0) {
    return { result, changeSetId: "" };
  }

  const changeSet: ChangeSet = {
    id: "",
    kind: state.changeSetKind,
    job_id: state.changeSetJobId,
    review_id: state.changeSetReviewId,
    archive_file_id: state.archiveFileId ?? "",
    source_filename: state.sourceFilename,
    normalized_content: state.normalizedContent,
    summary: `apply ${result.written.length} page(s)`,
    page_count: 0,
    created_at: "",
  };

  const chunkConfig = await loadChunkConfig(state.db);
  const writes: PageWrite[] = [];
  const extracted = new Map<string, ExtractedReferenceEntry[]>();
  for (const rel of result.written) {
    const rawText = contents.get(rel) ?? "";
    const prepared = assertValidWikiDocumentMutation({
      relPath: rel,
      content: rawText,
      sourceKind: "wiki",
      fileType: "md",
      hasArchiveSource: Boolean(state.archiveFileId),
    });
    if (prepared.warnings.length > 0) {
      state.recorder?.record(
        "apply_files",
        "info",
        `lint warnings (${rel}): ${prepared.warnings.map((w) => w.code).join(", ")}`,
        null,
      );
    }
    const text = prepared.content;
    extracted.set(rel, prepared.entries);
    const doc = await pageDocument(state.db, rel, Buffer.from(text, "utf8"));
    const existing = existingByPath.get(rel);
    writes.push({
      relative_path: rel,
      document: doc,
      operation: existing ? "update" : "create",
      chunks: pageChunks(doc.id, text, chunkConfig),
      refs: [],
    });
  }
  for (const rel of result.deleted) {
    writes.push({
      relative_path: rel,
      document: null,
      operation: "delete",
      chunks: [],
      refs: [],
    });
  }

  const preCatalog = await prepareAtomicWriteRefs(state.db, writes, extracted).catch(() => undefined);
  await state.db.applyChangeSet(changeSet, writes);
  if (state.archiveFileId && typeof state.db.linkDocumentArchiveSource === "function") {
    for (const rel of result.written) {
      try {
        const doc = await state.db.getDocumentByRelativePath(rel);
        if (doc) {
          await state.db.linkDocumentArchiveSource(doc.id, state.archiveFileId, changeSet.id, "ingest_source");
        }
      } catch (error) {
        state.recorder?.record(
          "apply_files",
          "warn",
          `link archive source failed (${rel}): ${errorMessage(error)}`,
          null,
        );
      }
    }
  }
  const unpersistedWrites = writes.filter((w) => w.document && !w.refs_persisted_in_tx);
  if (unpersistedWrites.length > 0) {
    try {
      const updatePaths = new Set(
        unpersistedWrites.filter((w) => w.operation === "update").map((w) => w.relative_path),
      );
      const writtenDocs = unpersistedWrites
        .map((w) => w.document)
        .filter((d): d is Document => Boolean(d && d.id));
      const refCatalog = preCatalog ?? (await loadSpaceReferenceCatalog(state.db, writtenDocs));
      await storeReferenceEntries(state.db, extracted, updatePaths, refCatalog);
      await rebuildReferences(
        state.db,
        unpersistedWrites.map((w) => w.relative_path),
        refCatalog,
      );
    } catch (error) {
      state.recorder?.record("apply_files", "warn", `rebuild references: ${errorMessage(error)}`, null);
    }
  }
  for (const rel of result.written) {
    try {
      const savedDoc = await state.db.getDocumentByRelativePath(rel);
      if (savedDoc) {
        await syncWikiDocumentBlueprintLinksFromContent(state.db, savedDoc);
      }
    } catch {
      // Best-effort blueprint link sync
    }
  }
  if (result.deleted.length > 0 && typeof state.db.deleteMirrorLinksForTarget === "function") {
    for (const rel of result.deleted) {
      const prev = existingByPath.get(rel);
      if (prev?.id) {
        await state.db.deleteMirrorLinksForTarget("wiki_document", prev.id).catch(() => undefined);
      }
    }
  }
  return { result, changeSetId: changeSet.id };
}

export async function pageDocument(db: Store, rel: string, data: Uint8Array): Promise<Document> {
  const filename = path.basename(rel);
  let dir = `/${path.dirname(rel).replace(/^\.\/?/, "").replace(/\/+$/, "")}/`;
  if (dir === "//" || dir === "/./") dir = "/";
  const rawContent = new TextDecoder().decode(data);
  const rawFrontmatter = parseFrontmatter(rawContent);
  const content = rawFrontmatter.review_after
    ? upsertFrontmatterFields(rawContent, {}, ["review_after"])
    : rawContent;
  const frontmatter = rawFrontmatter.review_after ? parseFrontmatter(content) : rawFrontmatter;
  const title = frontmatter.title || titleFromFilename(filename);
  const contentBytes = rawFrontmatter.review_after ? new TextEncoder().encode(content) : data;
  const hash = createHash("sha256").update(contentBytes).digest("hex");
  const pageType = resolvePageType(frontmatter.type, "", rel);
  const doc: Document = {
    id: "",
    user_id: "default",
    filename,
    title,
    path: dir,
    relative_path: rel,
    source_kind: "wiki",
    file_type: "md",
    file_size: contentBytes.length,
    document_number: 0,
    status: "ready",
    page_count: 0,
    content,
    tags: frontmatter.tags,
    date: frontmatter.date,
    metadata: getMetadataJSON(frontmatter),
    error_message: "",
    version: 0,
    parser: "",
    content_hash: hash,
    stale_since: "",
    highlights: "[]",
    created_at: "",
    updated_at: "",
    page_type: pageType,
    confidence: frontmatter.confidence ?? "",
    page_status: frontmatter.status ?? "",
    experience_kind: frontmatter.kind ?? "",
    last_verified: frontmatter.last_verified ?? "",
    review_after: "",
    archived_at: frontmatter.archived_at ?? "",
    archive_reason: frontmatter.archive_reason ?? "",
    superseded_by: frontmatter.superseded_by ?? "",
    aliases: frontmatter.aliases ?? [],
    symptoms: frontmatter.symptoms ?? [],
  };
  const existing = await db.getDocumentByRelativePath(rel);
  if (existing) {
    doc.id = existing.id;
    doc.document_number = existing.document_number;
  }
  return doc;
}

export function pageChunks(
  docId: string,
  content: string,
  config: ChunkConfig = defaultChunkConfig(),
): Chunk[] {
  if (!content.trim()) return [];
  const chunks = chunkText(content, 1, config);
  return chunks.map((chunk) => ({
    id: "",
    document_id: docId,
    chunk_index: chunk.index,
    content: chunk.content,
    page: chunk.page,
    start_char: chunk.startChar,
    token_count: chunk.tokenCount,
    header_breadcrumb: chunk.headerBreadcrumb,
  }));
}

export async function pageChunksForStore(db: Store, docId: string, content: string): Promise<Chunk[]> {
  if (!content.trim()) return [];
  const config = await loadChunkConfig(db);
  return pageChunks(docId, content, config);
}

export interface SpaceReferenceCatalog {
  parser: ReferenceParser;
  docsByRelPath: ReadonlyMap<string, Document>;
}

/**
 * Load a request-scoped space document catalog snapshot once for sharing across
 * storeReferenceEntries + rebuildReferences within a single write operation.
 * Uses the lightweight listDocumentCatalog query when available (excluding full content).
 */
export async function loadSpaceReferenceCatalog(
  db: Store,
  knownDocs: Iterable<Document> = [],
): Promise<SpaceReferenceCatalog> {
  const docs =
    typeof db.listDocumentCatalog === "function"
      ? await db.listDocumentCatalog({ archived: "include" })
      : await db.listDocumentsFiltered({ archived: "include" });
  const parser = new ReferenceParser(
    docs.map((doc) => ({
      id: doc.id,
      filename: doc.filename,
      title: doc.title,
      path: doc.path,
      aliases: doc.aliases ?? [],
    })),
  );
  const docsByRelPath = new Map<string, Document>();
  for (const doc of knownDocs) {
    if (doc.relative_path && doc.id) {
      docsByRelPath.set(doc.relative_path, doc);
    }
  }
  return { parser, docsByRelPath };
}

/**
 * Populate `write.refs`, `write.ref_entries`, and `write.ref_entries_mode` before calling
 * `applyChangeSet` / `commitDirectIngest` so Postgres transactions write documents, chunks,
 * reference entries, and derived reference edges atomically without a zero-edge window.
 */
export async function prepareAtomicWriteRefs(
  db: Store,
  writes: PageWrite[],
  extractedByRelPath: ReadonlyMap<string, ExtractedReferenceEntry[]>,
  existingCatalog?: SpaceReferenceCatalog,
): Promise<SpaceReferenceCatalog> {
  const knownDocs = writes
    .map((w) => w.document)
    .filter((d): d is Document => Boolean(d && d.id));
  const catalog = existingCatalog ?? (await loadSpaceReferenceCatalog(db, knownDocs));
  const docsForParser = knownDocs.filter((d) => d.source_kind === "wiki");
  let parser = catalog.parser;
  if (
    docsForParser.length > 0 &&
    typeof db.listDocumentCatalog !== "function" &&
    typeof db.listDocumentsFiltered !== "function"
  ) {
    parser = new ReferenceParser(
      docsForParser.map((doc) => ({
        id: doc.id,
        filename: doc.filename,
        title: doc.title,
        path: doc.path,
        aliases: doc.aliases ?? [],
      })),
    );
  }

  for (const write of writes) {
    const doc = write.document;
    if (!doc) continue;
    const docPath = `${doc.path}${doc.filename}`;
    const entries = extractedByRelPath.get(write.relative_path) ?? [];
    const shouldPersistEntries = write.operation === "create" || entries.length > 0;
    if (shouldPersistEntries) {
      write.ref_entries = entries.map((entry) => ({
        kind: entry.kind,
        rawText: entry.rawText,
        targetDocumentId: parser.resolveLink(entry.rawText, docPath),
        annotation: entry.annotation,
        position: entry.position,
      }));
      write.ref_entries_mode = write.operation === "create" ? "replace" : "merge";
    }
    const parsedRefs = parser.parseReferences(doc.content ?? "", docPath);
    write.refs = parsedRefs.map((ref) => ({
      source_id: doc.id,
      target_id: ref.targetPath,
      ref_type: ref.refType,
      page: ref.page,
    }));
  }
  return catalog;
}

export async function rebuildReferences(
  db: Store,
  relPaths: string[],
  catalog?: SpaceReferenceCatalog,
): Promise<void> {
  if (relPaths.length === 0) return;
  const resolved = catalog ?? (await loadSpaceReferenceCatalog(db));
  for (const rel of relPaths) {
    const doc = resolved.docsByRelPath.get(rel) ?? (await db.getDocumentByRelativePath(rel));
    if (!doc) continue;
    const refs = resolved.parser.parseReferences(doc.content, `${doc.path}${doc.filename}`);
    // Structured reference entries (stripped trailing sections) also count as edges
    // so graph/backlinks stay complete for stored content without inline links.
    const entries = await db.listReferenceEntries(doc.id);
    const entryEdges = entries
      .filter((entry) => entry.targetDocumentId)
      .map((entry) => ({
        source_id: doc.id,
        target_id: entry.targetDocumentId,
        ref_type: "links_to",
        page: null,
      }));
    const seen = new Set(refs.map((ref) => `${ref.targetPath}\0${ref.refType}`));
    const merged = [
      ...refs.map((ref) => ({
        source_id: doc.id,
        target_id: ref.targetPath,
        ref_type: ref.refType,
        page: ref.page,
      })),
      ...entryEdges.filter((edge) => !seen.has(`${edge.target_id}\0${edge.ref_type}`)),
    ];
    await db.replaceReferencesInTx(doc.id, merged);
  }
}

/** Resolve extracted entries against the current doc index and persist them.
 * For newly created pages entries are replaced; for existing updates entries are
 * merged by (kind, rawText) so prior ingest references are never wiped. */
export async function storeReferenceEntries(
  db: Store,
  extracted: Map<string, ExtractedReferenceEntry[]>,
  updatePaths: ReadonlySet<string> = new Set(),
  catalog?: SpaceReferenceCatalog,
): Promise<void> {
  if (extracted.size === 0) return;
  const resolved = catalog ?? (await loadSpaceReferenceCatalog(db));
  for (const [rel, entries] of extracted) {
    const doc = resolved.docsByRelPath.get(rel) ?? (await db.getDocumentByRelativePath(rel));
    if (!doc) continue;
    const docPath = `${doc.path}${doc.filename}`;
    const mapped = entries.map((entry) => ({
      kind: entry.kind,
      rawText: entry.rawText,
      targetDocumentId: resolved.parser.resolveLink(entry.rawText, docPath),
      annotation: entry.annotation,
      position: entry.position,
    }));
    if (updatePaths.has(rel)) {
      if (mapped.length === 0) continue;
      if (typeof db.mergeReferenceEntriesInTx === "function") {
        await db.mergeReferenceEntriesInTx(doc.id, mapped);
      }
    } else {
      await db.replaceReferenceEntriesInTx(doc.id, mapped);
    }
  }
}

export const buildPageChunks = pageChunks;
export const rebuildDerivedReferences = rebuildReferences;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
