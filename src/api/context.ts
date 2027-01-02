import { createHash, randomUUID } from "node:crypto";
import type { Context } from "hono";
import {
  AgentRuntimeError,
  ERR_ACP_AGENT_DISABLED,
  ERR_ACP_CLI_NOT_FOUND,
  ERR_ACP_CONFIG_INVALID,
  ERR_INVALID_HARNESS_KIND,
  ERR_NO_ACP_AGENT,
  ERR_NO_PROVIDER_INSTANCE,
  resolveSessionRuntime,
  type HarnessManager,
  type Runtime,
} from "../harness/index.js";
import { loadChunkConfig } from "../engine/chunker.js";
import {
  buildPageChunks,
  loadSpaceReferenceCatalog,
  prepareAtomicWriteRefs,
  rebuildReferences,
  storeReferenceEntries,
} from "../ingest/dbapply.js";
import { normalizeWikiContent, type ExtractedReferenceEntry } from "../engine/ref_sections.js";
import { isBlueprintLinkTarget, ReferenceParser, WIKI_DOUBLE_BRACKET_RE } from "../engine/references.js";
import { syncWikiDocumentBlueprintLinksFromContent } from "../mirror/wiki_sync.js";
import type { PageLockManager } from "../ingest/lock.js";
import { engineStoreFromStore } from "../engine/adapter.js";
import { logDocument, logMcpRemoteToolCall, logMcpTool } from "../activity/index.js";
import { logger } from "../logger.js";
import type { McpActivity } from "../mcp/tools.js";
import { getAuthContext, resolveTargetSpace } from "../server/auth.js";
import { scopedStore, type Store } from "../store/interfaces.js";
import {
  DEFAULT_SPACE_ID,
  type ChangeSet,
  type Document,
  type IngestSession,
  type PageWrite,
  type PageWritePreconditions,
  type RevisionOperation,
} from "../store/types.js";

export interface ApiContext {
  db: Store;
  globalDb?: Store;
  spaceId?: string;
  workspace: string;
  lockMgr: PageLockManager | null;
  harnessMgr: HarnessManager | null;
  flagToken: string;
  wakeEmbeddingWorker?: ((options?: { resetBackoff?: boolean }) => void) | null;
}

export interface ApiDeps {
  db: Store;
  workspace?: string;
  lockMgr?: PageLockManager | null;
  harnessMgr?: HarnessManager | null;
  flagToken?: string;
  wakeEmbeddingWorker?: ((options?: { resetBackoff?: boolean }) => void) | null;
}

export function createApiContext(deps: ApiDeps): ApiContext {
  return {
    db: deps.db,
    globalDb: deps.db,
    spaceId: DEFAULT_SPACE_ID,
    workspace: deps.workspace ?? "",
    lockMgr: deps.lockMgr ?? null,
    harnessMgr: deps.harnessMgr ?? null,
    flagToken: deps.flagToken ?? "",
    wakeEmbeddingWorker: deps.wakeEmbeddingWorker ?? null,
  };
}

export function withRequestSpace(ctx: ApiContext, c: Context): ApiContext {
  const auth = getAuthContext(c);
  const spaceId = auth.resolvedSpaceId || resolveTargetSpace(c, auth);
  const rootDb = ctx.globalDb ?? ctx.db;
  const db = scopedStore(rootDb, spaceId);
  const lockMgr = ctx.lockMgr ? ctx.lockMgr.forSpace(spaceId) : null;
  return {
    ...ctx,
    db,
    globalDb: rootDb,
    lockMgr,
    spaceId,
  };
}

export function engineStore(ctx: ApiContext) {
  return engineStoreFromStore(ctx.db);
}

export function mcpActivity(_ctx: ApiContext): McpActivity {
  return {
    logMcpTool: (db, toolName) => logMcpTool(db, toolName),
    logDocument: (db, action, documentId, relativePath, source) =>
      logDocument(db, action, documentId, relativePath, source),
    logMcpRemoteToolCall: (db, info) => logMcpRemoteToolCall(db, info),
  };
}

export function writeJson(c: Context, status: number, data: unknown): Response {
  return c.json(data as never, status as never);
}

export function writeError(c: Context, status: number, message: string): Response {
  if (status >= 500) logger.error({ status, message }, "[API ERROR]");
  return c.json({ error: message }, status as never);
}

export function getID(c: Context, name = "id"): string {
  return c.req.param(name) ?? "";
}

export function parseQueryInt(c: Context, key: string, defaultValue: number): number {
  const raw = c.req.query(key);
  if (!raw) return defaultValue;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : defaultValue;
}

export const getIntQuery = parseQueryInt;

export async function readJsonBody<T = Record<string, unknown>>(c: Context): Promise<T | null> {
  try {
    return (await c.req.json()) as T;
  } catch {
    return null;
  }
}

export function isStreamRequest(c: Context): boolean {
  return c.req.query("stream") === "1" || (c.req.header("accept") ?? "").includes("text/event-stream");
}

export function contentHash(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

export function computeWeakEtag(parts: Array<string | number | boolean | undefined>): string {
  const hash = createHash("sha256")
    .update(parts.map((p) => (p === undefined ? "" : String(p))).join("\0"), "utf8")
    .digest("hex")
    .slice(0, 24);
  return `W/"${hash}"`;
}

export function matchesIfNoneMatch(header: string | undefined, etag: string): boolean {
  if (!header || !etag) return false;
  const normalize = (raw: string) => {
    let s = raw.trim();
    if (s.startsWith("W/")) s = s.slice(2).trim();
    if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) s = s.slice(1, -1);
    return s;
  };
  const target = normalize(etag);
  if (!target) return false;
  for (const part of header.split(",")) {
    const cleaned = part.trim();
    if (cleaned === "*" || normalize(cleaned) === target) return true;
  }
  return false;
}

export function maskKey(key: string): string {
  if (!key) return "";
  if (key.length <= 8) return "****";
  return `${key.slice(0, 4)}${"*".repeat(key.length - 4)}`;
}

export function trimJoin(dir: string, name: string): string {
  if (!dir || dir === "/") return name;
  if (dir.endsWith("/")) return `${dir.slice(1)}${name}`;
  return `${dir.slice(1)}/${name}`;
}

export async function applyPageWrite(
  ctx: ApiContext,
  kind: string,
  summary: string,
  doc: Document,
  operation: RevisionOperation,
  preconditions?: PageWritePreconditions,
  preExtractedEntries?: ExtractedReferenceEntry[],
): Promise<string> {
  if (!doc) throw new Error("nil document");
  // Trailing reference sections never persist in content; they are extracted
  // into document_reference_entries at every write path.
  const norm = normalizeWikiContent(doc.content ?? "", doc.source_kind, doc.file_type);
  const entries =
    preExtractedEntries && preExtractedEntries.length > 0 ? preExtractedEntries : norm.entries;
  doc.content = norm.content;
  doc.content_hash = contentHash(doc.content);
  if (!doc.relative_path && doc.filename) {
    doc.relative_path = trimJoin(doc.path, doc.filename);
  }
  if (!doc.id) doc.id = randomUUID();
  const changeSet: ChangeSet = {
    id: randomUUID(),
    kind,
    summary,
    page_count: 1,
    created_at: "",
  };
  const chunkConfig = await loadChunkConfig(ctx.db);
  const write: PageWrite = {
    relative_path: doc.relative_path,
    document: doc,
    operation,
    chunks: buildPageChunks(doc.id, doc.content, chunkConfig),
    refs: [],
    ...(preconditions ? { preconditions } : {}),
  };
  const extracted = new Map<string, ExtractedReferenceEntry[]>([[doc.relative_path, entries]]);
  const preCatalog = await prepareAtomicWriteRefs(ctx.db, [write], extracted).catch(() => undefined);
  await ctx.db.applyChangeSet(changeSet, [write]);
  invalidateReferencesIndexCache(ctx.globalDb ?? ctx.db, ctx.spaceId ?? doc.space_id);
  if (!doc.id && doc.relative_path) {
    const persisted = await ctx.db.getDocumentByRelativePath(doc.relative_path).catch(() => null);
    if (persisted?.id) doc.id = persisted.id;
  }
  if (!write.refs_persisted_in_tx) {
    const shouldStoreRefEntries = operation === "create" || entries.length > 0;
    const refCatalog = preCatalog ?? (await loadSpaceReferenceCatalog(ctx.db, doc.id ? [doc] : []));
    if (shouldStoreRefEntries) {
      const updatePaths = operation === "update" ? new Set([doc.relative_path]) : undefined;
      await storeReferenceEntries(ctx.db, extracted, updatePaths, refCatalog);
    }
    await rebuildReferences(ctx.db, [doc.relative_path], refCatalog);
  }
  await syncWikiDocumentBlueprintLinksFromContent(ctx.db, doc, ctx.globalDb).catch(() => undefined);
  ctx.wakeEmbeddingWorker?.();
  return changeSet.id;
}

export async function applyPageDelete(ctx: ApiContext, kind: string, summary: string, relPath: string): Promise<void> {
  await applyPageDeletes(ctx, kind, summary, [relPath]);
}

export async function applyPageDeletes(
  ctx: ApiContext,
  kind: string,
  summary: string,
  relPaths: string[],
): Promise<void> {
  const writes: PageWrite[] = [];
  const docIdsToClean: string[] = [];
  for (const relPath of relPaths) {
    if (!relPath) continue;
    if (typeof ctx.db.deleteMirrorLinksForTarget === "function") {
      const existing = await ctx.db.getDocumentByRelativePath(relPath).catch(() => null);
      if (existing?.id) docIdsToClean.push(existing.id);
    }
    writes.push({
      relative_path: relPath,
      document: null,
      operation: "delete",
      chunks: [],
      refs: [],
    });
  }
  if (writes.length === 0) return;
  await ctx.db.applyChangeSet(
    { id: randomUUID(), kind, summary, page_count: writes.length, created_at: "" },
    writes,
  );
  invalidateReferencesIndexCache(ctx.globalDb ?? ctx.db, ctx.spaceId);
  if (docIdsToClean.length > 0 && typeof ctx.db.deleteMirrorLinksForTarget === "function") {
    for (const docId of docIdsToClean) {
      await ctx.db.deleteMirrorLinksForTarget("wiki_document", docId).catch(() => undefined);
    }
  }
}

export async function sessionAgentRuntime(ctx: ApiContext, session: IngestSession | null): Promise<Runtime> {
  return resolveSessionRuntime(ctx.db, ctx.workspace, ctx.harnessMgr, session);
}

export function runtimeErrorMessage(error: unknown): string {
  if (error instanceof AgentRuntimeError) {
    switch (error.code) {
      case ERR_NO_PROVIDER_INSTANCE:
        return "请先选择 Provider 实例和 Model";
      case ERR_NO_ACP_AGENT:
        return "请先在 Settings → Harness 配置并选择 ACP Agent";
      case ERR_ACP_AGENT_DISABLED:
        return "该 ACP Agent 已禁用";
      case ERR_ACP_CLI_NOT_FOUND:
        return "ACP Agent 命令未找到，请确认已安装并在 PATH 中";
      case ERR_INVALID_HARNESS_KIND:
        return error.message;
      case ERR_ACP_CONFIG_INVALID:
        return error.message;
      default:
        return error.message;
    }
  }
  return error instanceof Error ? error.message : String(error);
}

export function docRelativePath(doc: Document): string {
  if (doc.relative_path) return doc.relative_path;
  if (doc.filename) return `${doc.path.replace(/\/+$/, "")}/${doc.filename}`.replace(/^\/+/, "");
  return "";
}

export interface ReferenceEntryPayload {
  kind: "related" | "source";
  raw_text: string;
  target_document_id: string;
  annotation: string;
  target_title: string;
}

export interface WikilinkPayload {
  text: string;
  doc_id: string;
  title: string;
}

interface CachedRefIndex {
  expiresAt: number;
  dataRevision?: number;
  parser: ReferenceParser;
  docById: Map<string, { title: string; filename: string }>;
}

const REF_INDEX_CACHE_TTL_MS = 5_000;
const refIndexCacheByRoot = new WeakMap<object, Map<string, CachedRefIndex>>();

export function invalidateReferencesIndexCache(rootDb?: Store, spaceId?: string): void {
  if (!rootDb) return;
  const bySpace = refIndexCacheByRoot.get(rootDb);
  if (!bySpace) return;
  if (spaceId) bySpace.delete(spaceId);
  else bySpace.clear();
}

/** Reference payload appended to document responses: structured entries plus a
 * resolution map for inline [[..]] links so the web can render them clickable. */
export async function buildReferencesPayload(
  db: Store,
  doc: Document,
  cacheRoot?: Store,
): Promise<{ reference_entries: ReferenceEntryPayload[]; wikilinks: WikilinkPayload[] }> {
  // Scan inline [[..]] tokens first: documents without inline wikilinks skip the full-space document scan entirely.
  const wikiTokens: string[] = [];
  const seenTokens = new Set<string>();
  for (const match of doc.content?.matchAll(WIKI_DOUBLE_BRACKET_RE) ?? []) {
    const text = (match[1] ?? "").trim();
    if (!text || isBlueprintLinkTarget(text) || seenTokens.has(text)) continue;
    seenTokens.add(text);
    wikiTokens.push(text);
  }

  const entriesPromise = db.listReferenceEntries(doc.id);
  if (wikiTokens.length === 0) {
    const entries = await entriesPromise;
    return {
      reference_entries: entries.map((entry) => ({
        kind: entry.kind,
        raw_text: entry.rawText,
        target_document_id: entry.targetDocumentId,
        annotation: entry.annotation,
        target_title: entry.targetTitle || entry.targetFilename,
      })),
      wikilinks: [],
    };
  }

  const loadIndex = async (): Promise<CachedRefIndex> => {
    const spaceKey = db.spaceId ?? doc.space_id ?? DEFAULT_SPACE_ID;
    const now = Date.now();
    const currentRev =
      typeof db.getSpaceDataRevision === "function"
        ? await db.getSpaceDataRevision().catch(() => undefined)
        : undefined;
    if (cacheRoot) {
      const bySpace = refIndexCacheByRoot.get(cacheRoot);
      const cached = bySpace?.get(spaceKey);
      if (cached) {
        const revMatches =
          currentRev !== undefined && cached.dataRevision !== undefined
            ? cached.dataRevision === currentRev
            : cached.expiresAt > now;
        if (revMatches) {
          return cached;
        }
      }
    }
    const docs = await db.listDocumentsFiltered({ archived: "include" });
    const parser = new ReferenceParser(
      docs.map((d) => ({
        id: d.id,
        filename: d.filename,
        title: d.title,
        path: d.path,
        aliases: d.aliases ?? [],
      })),
    );
    const docById = new Map<string, { title: string; filename: string }>();
    for (const d of docs) {
      docById.set(d.id, { title: d.title, filename: d.filename });
    }
    const built: CachedRefIndex = {
      expiresAt: now + REF_INDEX_CACHE_TTL_MS,
      ...(currentRev !== undefined ? { dataRevision: currentRev } : {}),
      parser,
      docById,
    };
    if (cacheRoot) {
      let bySpace = refIndexCacheByRoot.get(cacheRoot);
      if (!bySpace) {
        bySpace = new Map();
        refIndexCacheByRoot.set(cacheRoot, bySpace);
      }
      bySpace.set(spaceKey, built);
    }
    return built;
  };

  const [entries, index] = await Promise.all([entriesPromise, loadIndex()]);
  const docPath = `${doc.path}${doc.filename}`;
  const wikilinks: WikilinkPayload[] = [];
  for (const text of wikiTokens) {
    const docId = index.parser.resolveLink(text, docPath);
    const target = docId ? index.docById.get(docId) : undefined;
    wikilinks.push({
      text,
      doc_id: docId,
      title: target?.title ?? target?.filename ?? "",
    });
  }
  return {
    reference_entries: entries.map((entry) => ({
      kind: entry.kind,
      raw_text: entry.rawText,
      target_document_id: entry.targetDocumentId,
      annotation: entry.annotation,
      target_title: entry.targetTitle || entry.targetFilename,
    })),
    wikilinks,
  };
}
