import path from "node:path";
import { serve } from "@hono/node-server";
import { HarnessManager } from "../harness/index.js";
import { bootstrapEnvAdmin } from "../auth/provision.js";
import { createApiContext, mcpActivity } from "../api/context.js";
import { trimActivityLogs } from "../api/settings.js";
import { ArchiveStorageService } from "../archive/storage.js";
import { PageLockManager } from "../ingest/lock.js";
import { JobProcessor } from "../ingest/processor.js";
import { logger } from "../logger.js";
import { McpServer } from "../mcp/server.js";
import { defaultToolPolicy } from "../mcp/policy.js";
import { createAuditAdapter, registerTools } from "../mcp/tools.js";
import { openDatabase } from "../db/pool.js";
import { EmbeddingWorker } from "../llm/embed_worker.js";
import { loadSnapshot } from "../llm/provider_snapshot.js";
import { CATALOG_SYNC_INTERVAL_MS, isCatalogStale, syncModelsDev } from "../llm/provider_sync.js";
import { openStore } from "../store/postgres/db.js";
import { ApiStatsCollector } from "../stats/collector.js";
import { createApp } from "../server/app.js";
import type { ServeOptions } from "../config.js";
import { isLoopback, resolveWorkspaceDir } from "./workspace.js";

export async function runServe(options: ServeOptions): Promise<void> {
  const workspace = options.workspace.trim() ? resolveWorkspaceDir(options.workspace) : "";
  const pool = openDatabase(options.databaseUrl);
  const store = await openStore(pool);

  try {
    try {
      if (await store.cacheIsEmpty()) {
        const { providers, models } = loadSnapshot();
        if (providers.length > 0) await store.upsertProviderInfo(providers);
        if (models.length > 0) await store.upsertModels(models);
        logger.info(`loaded built-in provider snapshot: ${providers.length} providers, ${models.length} models`);
      }
    } catch (error) {
      logger.error(`load provider snapshot failed: ${error instanceof Error ? error.message : String(error)}`);
    }

    await bootstrapEnvAdmin(store);

    const harnessManager = new HarnessManager();

    const userCount = typeof store.countUsers === "function" ? await store.countUsers() : 0;
    if (!options.noMcp && !isLoopback(options.bindAddr) && !options.token && userCount === 0) {
      throw new Error(
        `remote MCP security: --token (or at least one user) is required when binding to non-loopback address "${options.bindAddr}".\n` +
          "Use --no-mcp to disable MCP or set --token <secret>",
      );
    }

    const lockMgr = new PageLockManager();
    const apiCtx = createApiContext({ db: store, workspace, lockMgr });

    let mcpServer: McpServer | null = null;
    if (!options.noMcp) {
      mcpServer = new McpServer(
        "LLM Wiki",
        "You are connected to an LLM Wiki workspace. Call `guide` first to see available spaces, and ALWAYS call `space_rules` for the target space before writing, organizing, moving, ingesting, or archiving any content.",
      );
      const activity = mcpActivity(apiCtx);
      registerTools(mcpServer, workspace, store, activity);
      mcpServer.setToolPolicy(defaultToolPolicy(options.mcpAllowWrite));
      mcpServer.setAuditDb(createAuditAdapter(store, activity));
    }

    const statsCollector = new ApiStatsCollector(store);
    statsCollector.start(true);

    const embeddingWorker = new EmbeddingWorker(store);

    const app = createApp({
      db: store,
      token: options.token,
      publicWiki: options.publicWiki,
      noMcp: options.noMcp,
      mcpAllowWrite: options.mcpAllowWrite,
      workspace,
      webRoot: options.webRoot,
      skillsRoot: process.env.LLMWIKI_SKILLS_ROOT ?? path.resolve("skills"),
      harnessManager,
      lockMgr,
      mcpServer,
      statsCollector,
      wakeEmbeddingWorker: (opts) => embeddingWorker.wake(opts),
    });

    // Jobs and the HTTP API write the same wiki pages, so they queue on one lock manager.
    const processor = new JobProcessor(store, workspace, {
      lockManager: lockMgr,
      onPagesChanged: () => embeddingWorker.wake(),
    });
    processor.start(2000);
    embeddingWorker.start();

    void new ArchiveStorageService(store, workspace)
      .backfillSearchableText(200)
      .catch((error) => {
        logger.warn({ error }, "archive searchable_text backfill");
      });

    const trimTimer = setInterval(() => {
      void trimActivityLogs(apiCtx).catch((error) => {
        logger.warn({ error }, "activity logs trim");
      });
    }, 5 * 60 * 1000);

    const runCatalogSyncIfStale = async () => {
      try {
        const syncedAt = await store.getConfig("models_synced_at");
        if (!isCatalogStale(syncedAt)) return;
        await syncModelsDev(store);
      } catch (error) {
        logger.warn(
          `models.dev catalog sync failed (using cached/snapshot data): ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    };
    void runCatalogSyncIfStale();
    const catalogSyncTimer = setInterval(() => {
      void runCatalogSyncIfStale();
    }, CATALOG_SYNC_INTERVAL_MS);
    catalogSyncTimer.unref?.();

    const server = serve(
      {
        fetch: app.fetch,
        hostname: options.bindAddr,
        port: options.port,
      },
      (info) => {
        logger.info(
          `LLM Wiki server starting on http://${info.address}:${info.port} (single-process: API + Web + MCP RPC)`,
        );
      },
    );

    let shuttingDown = false;
    const shutdown = async (signal: string) => {
      if (shuttingDown) return;
      shuttingDown = true;
      logger.info(`received ${signal}, shutting down`);
      clearInterval(trimTimer);
      clearInterval(catalogSyncTimer);
      embeddingWorker.stop();
      await embeddingWorker.idle();
      await statsCollector.stop();
      processor.stop();
      await harnessManager.closeAll();
      server.close();
      await pool.end();
      process.exit(0);
    };

    process.on("SIGINT", () => void shutdown("SIGINT"));
    process.on("SIGTERM", () => void shutdown("SIGTERM"));
  } catch (error) {
    await pool.end().catch(() => {});
    throw error;
  }
}
