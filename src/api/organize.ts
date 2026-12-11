import path from "node:path";
import type { Context } from "hono";
import { record } from "../activity/index.js";
import {
  applyAutoClusterPlan as applyAutoClusterPlanEngine,
  cleanWikiFolderPath,
  DEFAULT_AUTO_CLUSTER_MIN_SIZE,
  DEFAULT_AUTO_CLUSTER_OVERCROWDED_THRESHOLD,
  detectClusterCandidates,
  detectOvercrowdedFolders,
  type ApplyAutoClusterMoveOp,
  type ClusterFolderMeta,
} from "../engine/auto_cluster.js";
import { resolveEffectiveDocLanguage } from "../engine/placement_policy.js";
import { buildSemanticClusterPlan, type ClusterPlanMode } from "../engine/semantic_cluster.js";
import { folderPathFromWikiRelPath } from "../engine/wiki_org.js";
import { createIngestRunnerFromInstance, type IngestRunner } from "../harness/ingest_runner.js";
import { loadWorkspaceRules } from "../ingest/prompts.js";
import type { Store } from "../store/interfaces.js";
import {
  CONFIG_AUTO_CLUSTER_MIN_SIZE,
  CONFIG_AUTO_CLUSTER_OVERCROWDED_THRESHOLD,
  CONFIG_AUTO_REVIEW_INSTANCE_ID,
  CONFIG_AUTO_REVIEW_MODEL,
} from "../store/types.js";
import { readJsonBody, writeError, writeJson, type ApiContext } from "./context.js";

async function resolveOptionalClusterRunner(db: Store): Promise<IngestRunner | null> {
  if (typeof db.getConfig !== "function" || typeof db.getProviderInstance !== "function") {
    return null;
  }
  const candidates: Array<{ instanceKey: string; modelKey: string }> = [
    { instanceKey: CONFIG_AUTO_REVIEW_INSTANCE_ID, modelKey: CONFIG_AUTO_REVIEW_MODEL },
    { instanceKey: "job_instance_id", modelKey: "job_model" },
    { instanceKey: "last_instance_id", modelKey: "last_model" },
  ];
  for (const cand of candidates) {
    try {
      const instanceId = (await db.getConfig(cand.instanceKey)).trim();
      if (!instanceId) continue;
      let model = (await db.getConfig(cand.modelKey)).trim();
      if (!model) {
        const inst = await db.getProviderInstance(instanceId);
        model = inst?.models[0] ?? "";
      }
      if (!model) continue;
      return await createIngestRunnerFromInstance(db, instanceId, model);
    } catch {
      continue;
    }
  }
  return null;
}

async function readPositiveIntConfig(db: Store, key: string, fallback: number): Promise<number> {
  if (typeof db.getConfig !== "function") return fallback;
  try {
    const raw = (await db.getConfig(key)).trim();
    if (!raw) return fallback;
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
  } catch {
    return fallback;
  }
}

export function organizeApi(ctx: ApiContext) {
  return {
    async listOvercrowdedFolders(c: Context): Promise<Response> {
      const defaultWikiThreshold = await readPositiveIntConfig(
        ctx.db,
        CONFIG_AUTO_CLUSTER_OVERCROWDED_THRESHOLD,
        DEFAULT_AUTO_CLUSTER_OVERCROWDED_THRESHOLD,
      );
      const defaultMinSize = await readPositiveIntConfig(
        ctx.db,
        CONFIG_AUTO_CLUSTER_MIN_SIZE,
        DEFAULT_AUTO_CLUSTER_MIN_SIZE,
      );
      const rawWiki = c.req.query("wiki_threshold");
      const rawArchive = c.req.query("archive_threshold");
      const wikiThreshold = rawWiki !== undefined ? Number.parseInt(rawWiki, 10) : defaultWikiThreshold;
      const archiveThreshold = rawArchive !== undefined ? Number.parseInt(rawArchive, 10) : 30;
      const effWikiThreshold = Number.isFinite(wikiThreshold) ? wikiThreshold : defaultWikiThreshold;
      const effArchiveThreshold = Number.isFinite(archiveThreshold) ? archiveThreshold : 30;
      try {
        const [items, docs, folders, docLang] = await Promise.all([
          detectOvercrowdedFolders(ctx.db, {
            wikiThreshold: effWikiThreshold,
            archiveThreshold: effArchiveThreshold,
          }),
          typeof ctx.db.listDocumentsWithContent === "function"
            ? ctx.db.listDocumentsWithContent()
            : Promise.resolve([]),
          typeof ctx.db.listFolders === "function" ? ctx.db.listFolders(true) : Promise.resolve([]),
          resolveEffectiveDocLanguage(ctx.db),
        ]);
        const candidates = detectClusterCandidates(docs, folders, {
          minClusterSize: defaultMinSize,
          overcrowdedThreshold: effWikiThreshold,
          docLang,
        });
        return writeJson(c, 200, { overcrowded: items, candidates });
      } catch (error) {
        return writeError(c, 500, error instanceof Error ? error.message : String(error));
      }
    },

    async generateAutoClusterPlan(c: Context): Promise<Response> {
      const req =
        (await readJsonBody<{
          folder?: string;
          min_cluster_size?: number;
          mode?: ClusterPlanMode;
        }>(c)) ?? {};
      const folder = cleanWikiFolderPath(req.folder ?? "");
      if (!folder) return writeError(c, 400, "folder is required");
      const rawMode = (req.mode ?? "auto").trim().toLowerCase();
      if (rawMode !== "auto" && rawMode !== "llm" && rawMode !== "deterministic") {
        return writeError(c, 400, "mode must be 'auto', 'llm', or 'deterministic'");
      }
      const mode = rawMode as ClusterPlanMode;
      try {
        const defaultMinSize = await readPositiveIntConfig(
          ctx.db,
          CONFIG_AUTO_CLUSTER_MIN_SIZE,
          DEFAULT_AUTO_CLUSTER_MIN_SIZE,
        );
        const minClusterSize =
          typeof req.min_cluster_size === "number" && Number.isFinite(req.min_cluster_size) && req.min_cluster_size >= 2
            ? Math.floor(req.min_cluster_size)
            : defaultMinSize;

        const [docs, folders, folderMeta, docLang, rulesBundle, runner] = await Promise.all([
          ctx.db.listDocumentsWithContent(),
          typeof ctx.db.listFolders === "function" ? ctx.db.listFolders(true).catch(() => []) : Promise.resolve([]),
          typeof ctx.db.getFolder === "function" ? ctx.db.getFolder(folder).catch(() => null) : Promise.resolve(null),
          resolveEffectiveDocLanguage(ctx.db),
          loadWorkspaceRules(ctx.db).catch(() => ({ globalRules: "", purpose: "", rules: "", stepAppends: {}, supplement: "" })),
          mode === "deterministic" ? Promise.resolve(null) : resolveOptionalClusterRunner(ctx.db),
        ]);
        const plan = await buildSemanticClusterPlan(docs, folder, {
          runner,
          existingSubfolders: folders,
          folderMeta,
          minClusterSize,
          docLang,
          mode,
          globalRules: rulesBundle.globalRules,
          spacePurpose: rulesBundle.purpose,
          spaceRules: [rulesBundle.rules, rulesBundle.supplement].filter(Boolean).join("\n\n"),
        });
        const batch_ops = plan.entries.map((entry) => ({
          op: "move" as const,
          id: entry.document_id,
          target_folder: folderPathFromWikiRelPath(entry.new_path),
          filename: path.posix.basename(entry.new_path),
        }));
        return writeJson(c, 200, { ...plan, batch_ops });
      } catch (error) {
        return writeError(c, 500, error instanceof Error ? error.message : String(error));
      }
    },

    async applyAutoClusterPlan(c: Context): Promise<Response> {
      const req =
        (await readJsonBody<{
          folder?: string;
          clusters?: ClusterFolderMeta[];
          batch_ops?: ApplyAutoClusterMoveOp[];
          moves?: ApplyAutoClusterMoveOp[];
          dry_run?: boolean;
          summary?: string;
        }>(c)) ?? {};
      const folder = cleanWikiFolderPath(req.folder ?? "");
      if (!folder) return writeError(c, 400, "folder is required");
      const moves = Array.isArray(req.moves) ? req.moves : Array.isArray(req.batch_ops) ? req.batch_ops : [];
      if (moves.length === 0) return writeError(c, 400, "batch_ops or moves must be a non-empty array");

      try {
        const result = await applyAutoClusterPlanEngine(ctx.db, {
          folder,
          clusters: Array.isArray(req.clusters) ? req.clusters : [],
          moves,
          dry_run: Boolean(req.dry_run),
          change_set_kind: "manual",
          summary: req.summary,
          actor: "api",
        });
        if (!result.dry_run) {
          record(ctx.db, {
            level: "info",
            category: "organize",
            action: "auto_cluster",
            message: `智能聚类 ${folder}：新建 ${result.created_folders.length} 个子目录，移动 ${result.moved_count} 个页面`,
            resourceType: "folder",
            resourceId: folder,
            source: "api",
            details: {
              change_set_id: result.change_set_id,
              created_folders: result.created_folders,
              moved_count: result.moved_count,
            },
          });
        }
        return writeJson(c, 200, result);
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        const status =
          msg.includes("conflict") || msg.includes("exists")
            ? 409
            : msg.includes("required") || msg.includes("invalid") || msg.includes("kebab-case") || msg.includes("exceeds")
              ? 400
              : 500;
        return writeError(c, status, msg);
      }
    },
  };
}
