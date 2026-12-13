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
import { buildPageChunks, rebuildReferences, storeReferenceEntries } from "../ingest/dbapply.js";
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
): Promise<string> {
  if (!doc) throw new Error("nil document");
  // Trailing reference sections never persist in content; they are extracted
  // into document_reference_entries at every write path.
  const norm = normalizeWikiContent(doc.content ?? "", doc.source_kind, doc.file_type);
  doc.content = norm.content;
  doc.content_hash = contentHash(doc.content);
  if (!doc.relative_path && doc.filename) {
    doc.relative_path = trimJoin(doc.path, doc.filename);
  }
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
  };
  await ctx.db.applyChangeSet(changeSet, [write]);
  if (!doc.id && doc.relative_path) {
    const persisted = await ctx.db.getDocumentByRelativePath(doc.relative_path).catch(() => null);
    if (persisted?.id) doc.id = persisted.id;
  }
  const extracted = new Map<string, ExtractedReferenceEntry[]>([[doc.relative_path, norm.entries]]);
  await storeReferenceEntries(ctx.db, extracted);
  await rebuildReferences(ctx.db, [doc.relative_path]);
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

/** Reference payload appended to document responses: structured entries plus a
 * resolution map for inline [[..]] links so the web can render them clickable. */
export async function buildReferencesPayload(
  db: Store,
  doc: Document,
): Promise<{ reference_entries: ReferenceEntryPayload[]; wikilinks: WikilinkPayload[] }> {
  const entries = await db.listReferenceEntries(doc.id);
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
  const docPath = `${doc.path}${doc.filename}`;
  const byText = new Map<string, WikilinkPayload>();
  for (const match of doc.content?.matchAll(WIKI_DOUBLE_BRACKET_RE) ?? []) {
    const text = (match[1] ?? "").trim();
    if (!text || isBlueprintLinkTarget(text) || byText.has(text)) continue;
    const docId = parser.resolveLink(text, docPath);
    const target = docId ? docs.find((d) => d.id === docId) : undefined;
    byText.set(text, {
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
    wikilinks: [...byText.values()],
  };
}
