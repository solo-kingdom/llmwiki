import { randomBytes } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { Hono, type Context } from "hono";
import { compress, COMPRESSIBLE_CONTENT_TYPE_REGEX } from "hono/compress";
import { cors } from "hono/cors";
import { serveStatic } from "@hono/node-server/serve-static";
import { resolveAllOAuthProviders } from "../auth/oauth.js";
import { resolvePersistentCookieSecret } from "../auth/provision.js";
import { HarnessManager, hasEnabledAcpAgent, loadHarnixSettings } from "../harness/index.js";
import { record } from "../activity/index.js";
import { authApi, createApi, createApiContext, oauthApi } from "../api/index.js";
import { notifyHelaEventAsync } from "../notify/hela.js";
import { writeError } from "../api/context.js";
import { rebuildDerived } from "../ingest/rebuild.js";
import type { PageLockManager } from "../ingest/lock.js";
import type { McpServer } from "../mcp/server.js";
import { defaultToolPolicy } from "../mcp/policy.js";
import { scopedStore, type Store } from "../store/interfaces.js";
import { CONFIG_API_TOKEN, CONFIG_MCP_ALLOW_WRITE, CONFIG_MCP_ENABLED } from "../store/types.js";
import { ApiStatsCollector, apiStatsMiddleware } from "../stats/collector.js";
import { bearerAuth, getAuthContext, resolveTargetSpace } from "./auth.js";
import { healthHandler } from "./health.js";

export interface AppDeps {
  db: Store;
  token: string;
  workspace: string;
  webRoot: string;
  skillsRoot: string;
  harnessManager?: HarnessManager | null;
  lockMgr?: PageLockManager | null;
  mcpServer?: McpServer | null;
  statsCollector?: ApiStatsCollector | null;
  wakeEmbeddingWorker?: ((options?: { resetBackoff?: boolean }) => void) | null;
}

export function createApp(deps: AppDeps): Hono {
  const app = new Hono({ strict: false });
  const harnessMgr = deps.harnessManager === undefined ? new HarnessManager() : deps.harnessManager;
  const apiCtx = createApiContext({
    db: deps.db,
    workspace: deps.workspace,
    lockMgr: deps.lockMgr ?? null,
    harnessMgr,
    flagToken: deps.token,
    wakeEmbeddingWorker: deps.wakeEmbeddingWorker ?? null,
  });
  const api = createApi(apiCtx);
  const cookieSecretFallback = randomBytes(32).toString("hex");

  async function effectiveToken(): Promise<string> {
    if (deps.token) return deps.token;
    try {
      return await deps.db.getConfig(CONFIG_API_TOKEN);
    } catch {
      return "";
    }
  }

  async function hasUsers(): Promise<boolean> {
    if (typeof deps.db.countUsers !== "function") return false;
    try {
      return (await deps.db.countUsers()) > 0;
    } catch {
      return false;
    }
  }

  async function hasEnabledOAuthProviders(): Promise<boolean> {
    try {
      return (await resolveAllOAuthProviders(deps.db, true)).length > 0;
    } catch {
      return false;
    }
  }

  async function resolveCookieSecret(): Promise<Buffer> {
    return resolvePersistentCookieSecret(deps.db, await effectiveToken(), cookieSecretFallback);
  }

  const authRoutes = authApi(apiCtx, {
    resolveToken: effectiveToken,
    resolveCookieSecret,
    hasUsers,
    hasEnabledOAuthProviders,
    cookieSecretFallback,
  });
  const oauthRoutes = oauthApi(apiCtx, {
    resolveToken: effectiveToken,
    resolveCookieSecret,
    cookieSecretFallback,
  });

  async function acpEnabled(): Promise<boolean> {
    try {
      return hasEnabledAcpAgent(await loadHarnixSettings(deps.db));
    } catch {
      return false;
    }
  }

  async function resolveMcpSettings(): Promise<{ mcpEnabled: boolean; mcpAllowWrite: boolean }> {
    if (!deps.mcpServer) return { mcpEnabled: false, mcpAllowWrite: false };
    try {
      const [enabledRaw, writeRaw] = await Promise.all([
        deps.db.getConfig(CONFIG_MCP_ENABLED),
        deps.db.getConfig(CONFIG_MCP_ALLOW_WRITE),
      ]);
      const enabled = enabledRaw.trim().toLowerCase();
      const allowWrite = writeRaw.trim().toLowerCase();
      return {
        mcpEnabled: enabled === "true" || enabled === "1",
        mcpAllowWrite: allowWrite === "true" || allowWrite === "1",
      };
    } catch {
      return { mcpEnabled: false, mcpAllowWrite: false };
    }
  }

  app.use(
    "*",
    cors({
      origin: "*",
      allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowHeaders: ["Accept", "Authorization", "Content-Type", "If-Match", "If-None-Match", "Range", "X-LLMWiki-Space"],
      exposeHeaders: ["ETag", "Link", "Content-Range", "Accept-Ranges", "Content-Disposition"],
      credentials: true,
      maxAge: 300,
    }),
  );

  app.use(
    "*",
    compress({
      threshold: 1024,
      contentTypeFilter: (contentType) =>
        !contentType.includes("text/event-stream") && COMPRESSIBLE_CONTENT_TYPE_REGEX.test(contentType),
    }),
  );

  const statsCollector = deps.statsCollector === undefined ? new ApiStatsCollector(deps.db) : deps.statsCollector;
  if (statsCollector) {
    app.use("*", apiStatsMiddleware(statsCollector));
  }

  app.use(
    "*",
    bearerAuth(effectiveToken, {
      findApiKeyByHash: (keyHash) => deps.db.findApiKeyByHash(keyHash),
      getApiKeyById: deps.db.getApiKeyById ? (id) => deps.db.getApiKeyById!(id) : undefined,
      touchApiKey: (id) => deps.db.touchApiKey(id),
      resolveCookieSecret,
      hasUsers,
      hasEnabledOAuthProviders,
      getUserById: deps.db.getUserById ? (id) => deps.db.getUserById!(id) : undefined,
      listUserSpaceRoles: deps.db.listUserSpaceRoles ? (uid) => deps.db.listUserSpaceRoles!(uid) : undefined,
      cookieSecretFallback,
      cacheTtlMs: 30_000,
      touchThrottleMs: 60_000,
    }),
  );

  // Mirrors the Go server's timeoutUnlessStream: normal requests get 60s, SSE streams do not.
  app.use("*", async (c, next) => {
    if (isStreamingRequest(c.req.method, c.req.path, c.req.query("stream"), c.req.header("accept") ?? "")) {
      await next();
      return;
    }
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<Response>((resolve) => {
      timer = setTimeout(() => resolve(c.json({ error: "request timeout" }, 504)), 60_000);
    });
    try {
      const timedOut = await Promise.race([next().then(() => null), timeout]);
      if (timedOut) return timedOut;
    } finally {
      if (timer) clearTimeout(timer);
    }
  });

  app.get(
    "/api/v1/health",
    healthHandler(async () => {
      const mcp = await resolveMcpSettings();
      return {
        mcpEnabled: mcp.mcpEnabled,
        authRequired: (await effectiveToken()) !== "" || (await hasUsers()) || (await hasEnabledOAuthProviders()),
        mcpAllowWrite: mcp.mcpAllowWrite,
        acpEnabled: await acpEnabled(),
      };
    }),
  );

  // Public wiki (read-only)
  app.get("/api/public/wiki/status", api.publicWikiStatus);
  app.get("/api/public/wiki/tree", api.getPublicWikiTree);
  app.get("/api/public/wiki/overview", api.getPublicWikiOverview);
  app.get("/api/public/wiki/documents", api.listPublicWikiDocuments);
  app.get("/api/public/wiki/documents/:id", api.getPublicWikiDocument);
  app.get("/api/public/wiki/search", api.searchPublicWiki);

  // Auth session & OAuth2
  app.get("/api/v1/auth/me", authRoutes.authMe);
  app.post("/api/v1/auth/setup", authRoutes.authSetup);
  app.post("/api/v1/auth/register", authRoutes.authRegister);
  app.post("/api/v1/auth/login", authRoutes.authLogin);
  app.post("/api/v1/auth/logout", authRoutes.authLogout);
  app.post("/api/v1/auth/change-password", authRoutes.authChangePassword);
  app.get("/api/v1/auth/identities", authRoutes.listMyIdentities);
  app.delete("/api/v1/auth/identities/:id", authRoutes.deleteMyIdentity);
  app.get("/api/v1/auth/oauth/:providerId/start", oauthRoutes.oauthStart);
  app.get("/api/v1/auth/oauth/:providerId/callback", oauthRoutes.oauthCallback);
  app.post("/api/v1/auth/sso/exchange", oauthRoutes.ssoExchange);
  app.get("/api/v1/oauth/providers", oauthRoutes.listOAuthProviders);
  app.post("/api/v1/oauth/providers", oauthRoutes.upsertOAuthProvider);
  app.put("/api/v1/oauth/providers/:id", oauthRoutes.upsertOAuthProvider);
  app.delete("/api/v1/oauth/providers/:id", oauthRoutes.deleteOAuthProvider);

  // Spaces & mounts
  app.get("/api/v1/spaces", api.listSpaces);
  app.post("/api/v1/spaces", api.createSpace);
  app.get("/api/v1/spaces/:id", api.getSpace);
  app.patch("/api/v1/spaces/:id", api.updateSpace);
  app.delete("/api/v1/spaces/:id", api.deleteSpace);
  app.get("/api/v1/spaces/:id/rules", api.getSpaceRules);
  app.put("/api/v1/spaces/:id/rules", api.updateSpaceRules);
  app.get("/api/v1/spaces/:id/mounts", api.listSpaceMounts);
  app.put("/api/v1/spaces/:id/mounts", api.setSpaceMounts);
  app.get("/api/v1/spaces/:id/members", api.listSpaceMembers);
  app.put("/api/v1/spaces/:id/members/:userId", api.upsertSpaceMember);
  app.delete("/api/v1/spaces/:id/members/:userId", api.deleteSpaceMember);

  // Users
  app.get("/api/v1/users", api.listUsers);
  app.post("/api/v1/users", api.createUser);
  app.patch("/api/v1/users/:id", api.updateUser);
  app.delete("/api/v1/users/:id", api.deleteUser);

  // Workspace and system
  app.get("/api/v1/workspace", api.getWorkspace);
  app.get("/api/v1/dashboard", api.getDashboard);
  app.get("/api/v1/skills", (c) => skillIndex(c, deps.skillsRoot));
  app.post("/api/v1/reindex", async (c) => {
    if (c.req.method !== "POST") return c.json({ error: "method not allowed" }, 405);
    const auth = getAuthContext(c);
    const spaceId = auth.resolvedSpaceId || resolveTargetSpace(c, auth);
    const spaceDb = scopedStore(deps.db, spaceId);
    const before = await spaceDb.countActivityLogs("", "");
    record(spaceDb, {
      level: "info",
      category: "system",
      action: "reindex_started",
      message: "开始重建索引",
      source: "api",
    });
    try {
      const indexed = await rebuildDerived(spaceDb);
      deps.wakeEmbeddingWorker?.();
      const after = await spaceDb.countActivityLogs("", "");
      record(spaceDb, {
        level: "info",
        category: "system",
        action: "reindex_completed",
        message: `索引重建完成，共处理 ${indexed} 个文档`,
        status: "success",
        source: "api",
        details: { indexed_count: indexed, activity_logs_kept: after === before },
      });
      return c.json({ indexed, space_id: spaceId, status: "ok" });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      record(spaceDb, {
        level: "error",
        category: "system",
        action: "reindex_completed",
        message: `索引重建失败：${message}`,
        status: "failure",
        source: "api",
        details: { error: message },
      });
      notifyHelaEventAsync(spaceDb, {
        type: "server_error",
        module: "server",
        spaceId,
        title: "索引重建失败",
        summary: `POST /api/v1/reindex 失败：${message}`,
        content: `POST /api/v1/reindex 失败：\n\n- 错误：${message}`,
        fields: [
          { label: "接口", value: "POST /api/v1/reindex", mono: true },
          { label: "错误", value: message, tone: "error" },
        ],
        dedupeKey: `server_error:reindex:${spaceId}:${message.slice(0, 80)}`,
      });
      return c.json({ error: message }, 500);
    }
  });

  // Documents & tree folders
  app.get("/api/v1/tree", api.getTree);
  app.get("/api/v1/folders", api.listFolders);
  app.get("/api/v1/folders/overview", api.getOverview);
  app.post("/api/v1/folders", api.createFolder);
  app.patch("/api/v1/folders", api.updateFolder);
  app.post("/api/v1/folders/move", api.moveFolder);
  app.delete("/api/v1/folders", api.deleteFolder);
  app.get("/api/v1/documents", api.listDocuments);
  app.post("/api/v1/documents", api.createDocument);
  app.post("/api/v1/documents/batch", api.batchDocuments);
  app.post("/api/v1/documents/batch-get", api.batchGetDocuments);
  app.post("/api/v1/documents/bulk-delete", api.bulkDeleteDocuments);
  app.get("/api/v1/documents/by-path", api.getDocumentByPath);
  app.get("/api/v1/documents/:id", api.getDocument);
  app.get("/api/v1/documents/:id/content", api.getDocumentContent);
  app.put("/api/v1/documents/:id/content", api.updateDocumentContent);
  app.patch("/api/v1/documents/:id/content", api.patchDocumentContent);
  app.patch("/api/v1/documents/:id", api.updateDocumentMetadata);
  app.post("/api/v1/documents/:id/move", api.moveDocument);
  app.post("/api/v1/documents/:id/archive", api.archiveDocument);
  app.post("/api/v1/documents/:id/reopen", api.reopenDocument);
  app.post("/api/v1/documents/:id/promote", api.promoteDocument);
  app.post("/api/v1/documents/:id/archive-sources", api.linkDocumentArchiveSource);
  app.delete("/api/v1/documents/:id/archive-sources/:archiveId", api.unlinkDocumentArchiveSource);
  app.get("/api/v1/documents/:id/reference-entries", api.listDocumentReferenceEntries);
  app.put("/api/v1/documents/:id/reference-entries", api.replaceDocumentReferenceEntries);
  app.delete("/api/v1/documents/:id/reference-entries", api.deleteDocumentReferenceEntries);
  app.delete("/api/v1/documents/:id/reference-entries/:position", api.deleteDocumentReferenceEntries);
  app.delete("/api/v1/documents/:id", api.deleteDocument);

  // Search, lint, graph
  app.get("/api/v1/search", api.search);
  app.get("/api/v1/lint", api.lint);
  app.get("/api/v1/lint/summary", api.lintSummary);
  app.get("/api/v1/lint/history", api.lintHistory);
  app.post("/api/v1/lint/fix", api.fixLint);
  app.get("/api/v1/graph", api.knowledgeGraph);
  app.get("/api/v1/graph/backlinks/:id", api.backlinks);
  app.get("/api/v1/graph/forward/:id", api.forwardReferences);
  app.get("/api/v1/graph/uncited", api.uncitedSources);
  app.get("/api/v1/graph/stale", api.stalePages);
  app.get("/api/v1/organize/overcrowded", api.listOvercrowdedFolders);
  app.post("/api/v1/organize/auto-cluster", api.generateAutoClusterPlan);
  app.post("/api/v1/organize/auto-cluster/apply", api.applyAutoClusterPlan);

  // Settings, API keys and logs
  app.get("/api/v1/settings", api.getSettings);
  app.put("/api/v1/settings", api.updateSettings);
  app.put("/api/v1/settings/last-model", api.updateLastModel);
  app.get("/api/v1/api-keys", api.listApiKeys);
  app.post("/api/v1/api-keys", api.createApiKey);
  app.patch("/api/v1/api-keys/:id", api.updateApiKey);
  app.post("/api/v1/api-keys/:id/reveal", api.revealApiKey);
  app.delete("/api/v1/api-keys/:id", api.deleteApiKey);
  app.get("/api/v1/api-stats/overview", api.getApiStatsOverview);
  app.get("/api/v1/api-stats/routes", api.getApiStatsRoutes);
  app.get("/api/v1/api-stats/errors", api.getApiStatsErrors);
  app.get("/api/v1/api-stats/api-keys", api.getApiStatsApiKeys);
  app.get("/api/v1/api-stats/api-keys/:keyId", api.getApiStatsApiKeyDetail);
  app.get("/api/v1/workspace/rule-files", api.getWorkspaceRuleFiles);
  app.put("/api/v1/workspace/rule-files", api.updateWorkspaceRuleFiles);
  app.get("/api/v1/logs", api.listActivityLogs);
  app.delete("/api/v1/logs", api.deleteAllActivityLogs);
  app.get("/api/v1/capabilities", api.getCapabilities);
  app.post("/api/v1/settings/mcp/check", api.checkMcpStatus);
  app.post("/api/v1/settings/storage/check", api.checkArchiveStorage);
  app.post("/api/v1/settings/notify/hela/test", api.testHelaNotification);

  // Archives (file tree & multi-format storage)
  app.get("/api/v1/archives/tree", api.getArchiveTree);
  app.get("/api/v1/archives/search", api.searchArchives);
  app.post("/api/v1/archives/folders", api.createArchiveFolder);
  app.patch("/api/v1/archives/folders", api.updateArchiveFolder);
  app.post("/api/v1/archives/folders/move", api.moveArchiveFolder);
  app.delete("/api/v1/archives/folders", api.deleteArchiveFolder);
  app.post("/api/v1/archives/files", api.uploadArchiveFiles);
  app.post("/api/v1/archives/files/batch-get", api.batchGetArchiveFiles);
  app.post("/api/v1/archives/files/bulk-move", api.bulkMoveArchiveFiles);
  app.post("/api/v1/archives/files/bulk-delete", api.bulkDeleteArchiveFiles);
  app.post("/api/v1/archives/files/bulk-ingest", api.bulkIngestArchiveFiles);
  app.post("/api/v1/archives/files/bulk-link", api.bulkLinkArchiveFiles);
  app.post("/api/v1/archives/reconcile-plan", api.reconcileArchivesPlan);
  app.get("/api/v1/archives/files/by-path", api.getArchiveFileByPath);
  app.get("/api/v1/archives/files/by-path/raw", api.getArchiveFileRawByPath);
  app.get("/api/v1/archives/files/:id", api.getArchiveFile);
  app.get("/api/v1/archives/files/:id/raw", api.getArchiveFileRaw);
  app.post("/api/v1/archives/files/:id/ingest", api.ingestArchiveFile);
  app.patch("/api/v1/archives/files/:id", api.updateArchiveFileLocation);
  app.put("/api/v1/archives/files/:id/content", api.updateArchiveFileContent);
  app.patch("/api/v1/archives/files/:id/content", api.patchArchiveFileContent);
  app.delete("/api/v1/archives/files/:id", api.deleteArchiveFile);

  // Mirror (System Digital Twin: 9 fixed categories + hierarchical Flow Atlas)
  app.get("/api/v1/mirror/overview", api.getMirrorOverview);
  app.get("/api/v1/mirror/tree", api.getMirrorTree);
  app.get("/api/v1/mirror/search", api.searchMirror);
  app.post("/api/v1/mirror/folders", api.createMirrorFolder);
  app.patch("/api/v1/mirror/folders", api.updateMirrorFolder);
  app.post("/api/v1/mirror/folders/move", api.moveMirrorFolder);
  app.delete("/api/v1/mirror/folders", api.deleteMirrorFolder);
  app.get("/api/v1/mirror/items", api.listMirrorItems);
  app.post("/api/v1/mirror/items", api.createMirrorItem);
  app.post("/api/v1/mirror/items/batch-get", api.batchGetMirrorItems);
  app.post("/api/v1/mirror/items/batch", api.batchMirrorItems);
  app.get("/api/v1/mirror/items/by-slug", api.getMirrorItemBySlug);
  app.get("/api/v1/mirror/items/:id", api.getMirrorItem);
  app.patch("/api/v1/mirror/items/:id", api.updateMirrorItem);
  app.delete("/api/v1/mirror/items/:id", api.deleteMirrorItem);
  app.get("/api/v1/mirror/items/:id/references", api.listMirrorReferences);
  app.post("/api/v1/mirror/items/:id/links", api.createMirrorLink);
  app.delete("/api/v1/mirror/items/:id/links/:linkId", api.deleteMirrorLink);
  app.post("/api/v1/mirror/flows/layout", api.layoutMirrorFlow);
  app.post("/api/v1/mirror/flows/validate", api.validateMirrorFlow);
  app.post("/api/v1/mirror/flows/import-spec", api.importMirrorFlowSpec);
  app.post("/api/v1/mirror/canvas/layout", api.layoutMirrorCanvas);
  app.post("/api/v1/mirror/canvas/import", api.importMirrorCanvas);

  // History and revisions
  app.get("/api/v1/history", api.listHistory);
  app.get("/api/v1/history/:id", api.getHistory);
  app.get("/api/v1/history/:id/diff", api.historyDiff);
  app.post("/api/v1/history/:id/rollback", api.rollbackHistory);
  app.get("/api/v1/pages/history", api.pageHistory);
  app.get("/api/v1/revisions/:id", api.getRevision);
  app.post("/api/v1/revisions/:id/restore", api.restoreRevision);

  // Providers and ACP
  app.get("/api/v1/providers", api.listProviders);
  app.get("/api/v1/providers/catalog-status", api.getCatalogStatus);
  app.post("/api/v1/providers/sync", api.syncProviders);
  app.get("/api/v1/providers/:id/models", api.listProviderModels);
  app.get("/api/v1/provider-instances", api.listProviderInstances);
  app.post("/api/v1/provider-instances", api.createProviderInstance);
  app.post("/api/v1/provider-instances/models", api.discoverInstanceModels);
  app.post("/api/v1/provider-instances/test", api.testProviderInstance);
  app.post("/api/v1/provider-instances/check", api.checkAllProviderInstances);
  app.get("/api/v1/provider-instances/:id", api.getProviderInstance);
  app.put("/api/v1/provider-instances/:id", api.updateProviderInstance);
  app.delete("/api/v1/provider-instances/:id", api.deleteProviderInstance);
  app.post("/api/v1/provider-instances/:id/check", api.checkProviderInstance);
  app.get("/api/v1/acp-agents", api.listAcpAgents);
  app.post("/api/v1/acp-agents/check", api.checkAcpAgents);
  app.get("/api/v1/harness/descriptors", api.listHarnessDescriptors);
  app.post("/api/v1/harness/check", api.checkHarness);

  // Ingest: rollback, jobs, sessions, reviews
  app.post("/api/v1/ingest/rollback", api.ingestRollback);
  app.get("/api/v1/ingest/jobs", api.listIngestJobs);
  app.get("/api/v1/ingest/jobs/:id", api.getIngestJob);
  app.get("/api/v1/ingest/jobs/:id/events", api.getIngestJobEvents);
  app.get("/api/v1/ingest/jobs/:id/source", api.getJobSource);
  app.post("/api/v1/ingest/jobs/:id/retry", api.retryIngestJob);
  app.post("/api/v1/ingest/jobs/:id/cancel", api.cancelIngestJob);
  app.post("/api/v1/ingest/jobs/:id/dismiss", api.dismissIngestJob);
  app.post("/api/v1/ingest/jobs/:id/fail", api.markIngestJobFailed);
  app.post("/api/v1/ingest/jobs/dismiss", api.dismissIngestJobsBatch);
  app.post("/api/v1/ingest/jobs/conversation", api.createConversationIngestJob);
  app.post("/api/v1/ingest/jobs/text", api.createTextIngestJob);
  app.post("/api/v1/ingest/jobs/text/batch", api.createTextIngestJobsBatch);
  app.post("/api/v1/ingest/jobs/batch-get", api.batchGetIngestJobs);
  app.post("/api/v1/ingest/jobs/upload", api.createUploadIngestJobs);

  app.get("/api/v1/ingest/sessions", api.listIngestSessions);
  app.post("/api/v1/ingest/sessions", api.createIngestSession);
  app.get("/api/v1/ingest/sessions/:id", api.getIngestSession);
  app.patch("/api/v1/ingest/sessions/:id", api.updateIngestSession);
  app.delete("/api/v1/ingest/sessions/:id", api.deleteIngestSession);
  app.get("/api/v1/ingest/sessions/:id/messages", api.listIngestSessionMessages);
  app.post("/api/v1/ingest/sessions/:id/messages", api.appendIngestSessionMessage);
  app.post("/api/v1/ingest/sessions/:id/messages/:messageId/retry", api.retryIngestSessionMessage);
  app.patch("/api/v1/ingest/sessions/:id/messages/:messageId", api.patchIngestSessionMessage);
  app.get("/api/v1/ingest/sessions/:id/messages/:messageId/events", api.getSessionMessageEvents);
  app.get("/api/v1/ingest/sessions/:id/references", api.listIngestSessionReferences);
  app.post("/api/v1/ingest/sessions/:id/attachments", api.uploadIngestSessionAttachment);
  app.post("/api/v1/ingest/sessions/:id/archive", api.archiveIngestSession);

  app.get("/api/v1/ingest/reviews", api.listIngestReviews);
  app.get("/api/v1/ingest/reviews/:id", api.getIngestReview);
  app.get("/api/v1/ingest/reviews/:id/plans", api.listIngestReviewPlans);

  // MCP RPC
  app.post("/mcp", async (c) => {
    const { mcpEnabled, mcpAllowWrite } = await resolveMcpSettings();
    if (!deps.mcpServer || !mcpEnabled) {
      return writeError(c, 403, "remote MCP is disabled");
    }
    return deps.mcpServer.handleHttp(c.req.raw, getAuthContext(c), defaultToolPolicy(mcpAllowWrite));
  });

  // Agent skills
  app.get("/skill.md", (c) => skillDoc(c, deps.skillsRoot, "llmwiki", "SKILL.md"));
  app.get("/skills/:file", (c) => {
    const file = c.req.param("file") ?? "";
    if (file.endsWith(".zh.md")) {
      const name = file.slice(0, -".zh.md".length);
      if (!validSkillName(name)) return c.json({ error: "invalid skill name" }, 400);
      return skillDoc(c, deps.skillsRoot, name, "SKILL.zh.md");
    }
    if (file.endsWith(".md")) {
      const name = file.slice(0, -".md".length);
      if (!validSkillName(name)) return c.json({ error: "invalid skill name" }, 400);
      return skillDoc(c, deps.skillsRoot, name, "SKILL.md");
    }
    return c.json({ error: "skill not found" }, 404);
  });

  app.all("/api/*", (c) => writeError(c, 404, "not found"));

  app.get("/*", serveStatic({ root: deps.webRoot }));
  app.get("*", serveStatic({ root: deps.webRoot, path: "index.html" }));

  return app;
}

async function skillDoc(c: Context, root: string, name: string, file: string): Promise<Response> {
  try {
    const doc = await readFile(path.join(root, name, file), "utf8");
    return new Response(doc, {
      status: 200,
      headers: { "Content-Type": "text/markdown; charset=utf-8", "Cache-Control": "no-cache" },
    });
  } catch {
    const message = file === "SKILL.zh.md" ? `no zh translation for skill: ${name}` : `skill not found: ${name}`;
    return c.json({ error: message }, 404);
  }
}

async function skillIndex(c: Context, root: string): Promise<Response> {
  try {
    const entries = await readdir(root, { withFileTypes: true });
    const skills: Array<{ name: string; description: string; lang?: string; url: string; url_zh?: string }> = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      try {
        const doc = await readFile(path.join(root, entry.name, "SKILL.md"), "utf8");
        const fm = parseSkillFrontmatter(doc);
        const info: (typeof skills)[number] = {
          name: entry.name,
          description: fm.description ?? "",
          url: `/skills/${entry.name}.md`,
        };
        if (fm.lang) info.lang = fm.lang;
        try {
          await readFile(path.join(root, entry.name, "SKILL.zh.md"), "utf8");
          info.url_zh = `/skills/${entry.name}.zh.md`;
        } catch {
          // no Chinese mirror
        }
        skills.push(info);
      } catch {
        // not a skill directory
      }
    }
    skills.sort((a, b) => a.name.localeCompare(b.name));
    return c.json({ entry: "/skill.md", skills });
  } catch {
    return c.json({ error: "skills not found in this build" }, 404);
  }
}

function parseSkillFrontmatter(doc: string): Record<string, string> {
  const out: Record<string, string> = {};
  const lines = doc.split("\n");
  if (lines.length === 0 || lines[0]?.trim() !== "---") return out;
  for (const line of lines.slice(1)) {
    if (line.trim() === "---") break;
    if (!line || line.startsWith(" ") || line.startsWith("\t") || line.startsWith("#")) continue;
    const index = line.indexOf(":");
    if (index < 0) continue;
    out[line.slice(0, index).trim()] = line.slice(index + 1).trim().replace(/^["']|["']$/g, "");
  }
  return out;
}

function isStreamingRequest(
  method: string,
  requestPath: string,
  streamQuery: string | undefined,
  accept: string,
): boolean {
  if (method === "POST" && requestPath === "/api/v1/archives/files") return true;
  if (method === "GET" && requestPath === "/api/v1/archives/files/by-path/raw") return true;
  if (method === "GET" && /^\/api\/v1\/archives\/files\/[^/]+\/raw$/.test(requestPath)) return true;
  if (method !== "POST") return false;
  if (!requestPath.includes("/ingest/sessions/")) return false;
  const wantsStream = streamQuery === "1" || accept.includes("text/event-stream");
  if (requestPath.endsWith("/retry")) return wantsStream;
  if (!requestPath.endsWith("/messages")) return false;
  return wantsStream;
}

function validSkillName(name: string): boolean {
  if (!name || name.length > 64) return false;
  return /^[a-z0-9-]+$/.test(name);
}
