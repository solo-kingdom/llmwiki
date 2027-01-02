import type { Context } from "hono";
import { lintDocuments, lintWorkspace } from "../engine/lint.js";
import { runDeterministicLintFix, type LintFixRule } from "../engine/lint_fix.js";
import { getAuthContext, hasSpaceRole } from "../server/auth.js";
import { todayIsoDate } from "../store/postgres/doc_meta.js";
import { DEFAULT_SPACE_ID } from "../store/types.js";
import {
  computeWeakEtag,
  getID,
  invalidateReferencesIndexCache,
  matchesIfNoneMatch,
  parseQueryInt,
  readJsonBody,
  writeError,
  writeJson,
  type ApiContext,
} from "./context.js";

export function graphApi(ctx: ApiContext) {
  return {
    async knowledgeGraph(c: Context): Promise<Response> {
      let limit = parseQueryInt(c, "limit", 300);
      if (limit <= 0) limit = 300;
      if (limit > 10000) limit = 10000;
      const folder = (c.req.query("folder") ?? "").trim();
      const rawDomains = (c.req.query("include_domains") ?? "").trim();
      const includeDomains = rawDomains
        ? rawDomains
            .split(",")
            .map((part) => part.trim().toLowerCase())
            .filter((part): part is "wiki" | "mirror" | "archives" =>
              part === "wiki" || part === "mirror" || part === "archives",
            )
        : undefined;
      const orphansParam = (c.req.query("orphans_only") ?? "").trim().toLowerCase();
      const orphansOnly = orphansParam === "true" || orphansParam === "1";
      const orphanModeParam = (c.req.query("orphan_mode") ?? "").trim().toLowerCase();
      const orphanMode = orphanModeParam === "no_inlink" ? ("no_inlink" as const) : undefined;

      const useOptions = Boolean(includeDomains?.length || orphansOnly || orphanMode);
      try {
        const data = useOptions
          ? await ctx.db.buildKnowledgeGraph(limit, {
              ...(folder ? { folderPrefix: folder } : {}),
              ...(includeDomains?.length ? { includeDomains } : {}),
              orphansOnly,
              ...(orphanMode ? { orphanMode } : {}),
            })
          : await ctx.db.buildKnowledgeGraph(limit, folder || undefined);
        return writeJson(c, 200, {
          nodes: data.nodes ?? [],
          edges: data.edges ?? [],
          total_nodes: data.total_nodes,
          truncated: data.truncated,
        });
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async backlinks(c: Context): Promise<Response> {
      const id = getID(c);
      if (!id) return writeError(c, 400, "missing document id");
      try {
        return writeJson(c, 200, await ctx.db.getBacklinks(id));
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async forwardReferences(c: Context): Promise<Response> {
      const id = getID(c);
      if (!id) return writeError(c, 400, "missing document id");
      try {
        return writeJson(c, 200, await ctx.db.getForwardReferences(id));
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async uncitedSources(c: Context): Promise<Response> {
      try {
        return writeJson(c, 200, await ctx.db.findUncitedSources());
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async stalePages(c: Context): Promise<Response> {
      try {
        return writeJson(c, 200, await ctx.db.findStalePages());
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },
  };
}

export function lintApi(ctx: ApiContext) {
  return {
    async lint(c: Context): Promise<Response> {
      if (!ctx.workspace && !ctx.db) return writeError(c, 400, "workspace not configured");
      try {
        const spaceId = ctx.spaceId ?? ctx.db?.spaceId ?? DEFAULT_SPACE_ID;
        const today = todayIsoDate();
        const refreshParam = (c.req.query("refresh") ?? "").trim().toLowerCase();
        const forceRefresh = refreshParam === "1" || refreshParam === "true";
        let preEtag = "";
        let currentRevision: number | null = null;

        if (ctx.db) {
          const [changeSets, space, activity, dataRev] = await Promise.all([
            typeof ctx.db.listChangeSets === "function"
              ? ctx.db
                  .listChangeSets({
                    kinds: [],
                    query: "",
                    from: "",
                    to: "",
                    before: "",
                    limit: 1,
                    offset: 0,
                  })
                  .catch(() => null)
              : Promise.resolve(null),
            typeof ctx.db.getSpace === "function"
              ? ctx.db.getSpace(spaceId).catch(() => null)
              : Promise.resolve(null),
            typeof ctx.db.listActivityLogs === "function"
              ? ctx.db
                  .listActivityLogs({ limit: 1, offset: 0, category: "", level: "" })
                  .catch(() => null)
              : Promise.resolve(null),
            typeof ctx.db.getSpaceDataRevision === "function"
              ? ctx.db.getSpaceDataRevision().catch(() => null)
              : Promise.resolve(null),
          ]);
          currentRevision = dataRev;
          const hasVersionSignal = Boolean(
            changeSets || space || (activity && activity.length > 0) || dataRev !== null,
          );
          if (hasVersionSignal && !forceRefresh) {
            preEtag = computeWeakEtag([
              "lint-v2",
              spaceId,
              today,
              dataRev ?? undefined,
              changeSets?.total,
              changeSets?.changes?.[0]?.id,
              changeSets?.changes?.[0]?.created_at,
              space?.updated_at,
              space?.structure_policy_mode,
              space?.mirror_enabled,
              space?.redaction_terms?.join("\u001f"),
              activity?.[0]?.id,
              activity?.[0]?.created_at,
            ]);
            if (matchesIfNoneMatch(c.req.header("if-none-match"), preEtag)) {
              return new Response(null, { status: 304, headers: { ETag: preEtag } });
            }
          }

          // O(issues) snapshot fast path when space data_revision and policy fingerprint match latest snapshot for today.
          const policyFingerprint = computeWeakEtag([
            space?.structure_policy_mode,
            space?.mirror_enabled,
            space?.redaction_terms?.join("\u001f"),
          ]);
          if (
            !forceRefresh &&
            currentRevision !== null &&
            typeof ctx.db.getLatestLintSnapshot === "function"
          ) {
            const latestSnap = await ctx.db.getLatestLintSnapshot().catch(() => null);
            const snapPolicy =
              typeof latestSnap?.stats?.policy_fingerprint === "string"
                ? latestSnap.stats.policy_fingerprint
                : undefined;
            const policyMatches = snapPolicy === undefined || snapPolicy === policyFingerprint;
            if (
              latestSnap &&
              latestSnap.data_revision === currentRevision &&
              latestSnap.created_at.slice(0, 10) === today &&
              policyMatches
            ) {
              const snapEtag =
                preEtag || computeWeakEtag(["lint-snap", spaceId, latestSnap.id, latestSnap.data_revision]);
              if (matchesIfNoneMatch(c.req.header("if-none-match"), snapEtag)) {
                return new Response(null, { status: 304, headers: { ETag: snapEtag } });
              }
              c.header("ETag", snapEtag);
              return writeJson(c, 200, {
                issues: latestSnap.issues ?? [],
                stats: latestSnap.stats,
                checked_at: latestSnap.created_at,
                data_revision: latestSnap.data_revision,
                from_snapshot: true,
                snapshot_id: latestSnap.id,
              });
            }
          }
        }

        const report = ctx.db
          ? await lintDocuments(ctx.db, { workspace: ctx.workspace, today })
          : await lintWorkspace(ctx.workspace);
        const issues = report.issues ?? [];
        let snapshotId: string | undefined;
        if (ctx.db && typeof ctx.db.saveLintSnapshot === "function") {
          const spaceForPolicy =
            typeof ctx.db.getSpace === "function"
              ? await ctx.db.getSpace(spaceId).catch(() => null)
              : null;
          const policyFingerprint = computeWeakEtag([
            spaceForPolicy?.structure_policy_mode,
            spaceForPolicy?.mirror_enabled,
            spaceForPolicy?.redaction_terms?.join("\u001f"),
          ]);
          const saved = await ctx.db
            .saveLintSnapshot({
              data_revision: currentRevision ?? 0,
              stats: {
                ...(report.stats as unknown as Record<string, unknown>),
                policy_fingerprint: policyFingerprint,
              },
              issues,
            })
            .catch(() => null);
          snapshotId = saved?.id;
        }
        const etag =
          preEtag ||
          computeWeakEtag([
            "lint-v2",
            spaceId,
            today,
            currentRevision ?? undefined,
            report.stats.page_count,
            report.stats.source_count,
            report.stats.last_updated,
            issues.length,
            ...issues.map((i) => `${i.severity}:${i.code}:${i.path}:${i.line ?? ""}:${i.message}`),
          ]);
        if (!forceRefresh && !preEtag && matchesIfNoneMatch(c.req.header("if-none-match"), etag)) {
          return new Response(null, { status: 304, headers: { ETag: etag } });
        }
        c.header("ETag", etag);
        return writeJson(c, 200, {
          ...report,
          issues,
          ...(currentRevision !== null ? { data_revision: currentRevision } : {}),
          from_snapshot: false,
          ...(snapshotId ? { snapshot_id: snapshotId } : {}),
        });
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async lintSummary(c: Context): Promise<Response> {
      if (!ctx.db) return writeError(c, 400, "database not configured");
      try {
        const rootDb = ctx.globalDb ?? ctx.db;
        const auth = getAuthContext(c);
        const allSpaces =
          typeof rootDb.listSpaces === "function"
            ? await rootDb.listSpaces(false).catch(() => [])
            : [];
        const visibleSpaces = allSpaces.filter((s) => hasSpaceRole(auth, s.id, "r"));
        const visibleIds = visibleSpaces.map((s) => s.id);
        const snapshots =
          typeof rootDb.listLatestLintSnapshotsBySpaces === "function" && visibleIds.length > 0
            ? await rootDb.listLatestLintSnapshotsBySpaces(visibleIds).catch(() => [])
            : [];
        const snapBySpace = new Map(snapshots.map((s) => [s.space_id, s]));

        let totalIssues = 0;
        let totalErrors = 0;
        let totalWarnings = 0;
        let totalInfos = 0;
        let checkedSpaces = 0;

        const spaces = visibleSpaces.map((s) => {
          const snap = snapBySpace.get(s.id);
          if (snap) {
            checkedSpaces += 1;
            totalIssues += snap.issue_count;
            totalErrors += snap.error_count;
            totalWarnings += snap.warning_count;
            totalInfos += snap.info_count;
          }
          return {
            space_id: s.id,
            space_name: s.name,
            data_revision: s.data_revision ?? 0,
            snapshot_revision: snap?.data_revision ?? null,
            stale_snapshot: snap ? (s.data_revision ?? 0) > snap.data_revision : true,
            issue_count: snap?.issue_count ?? 0,
            error_count: snap?.error_count ?? 0,
            warning_count: snap?.warning_count ?? 0,
            info_count: snap?.info_count ?? 0,
            checked_at: snap?.created_at ?? null,
          };
        });

        return writeJson(c, 200, {
          total_spaces: visibleSpaces.length,
          checked_spaces: checkedSpaces,
          total_issues: totalIssues,
          total_errors: totalErrors,
          total_warnings: totalWarnings,
          total_infos: totalInfos,
          spaces,
        });
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async lintHistory(c: Context): Promise<Response> {
      if (!ctx.db) return writeError(c, 400, "database not configured");
      const limit = Math.max(1, Math.min(50, parseQueryInt(c, "limit", 20)));
      try {
        const snapshots =
          typeof ctx.db.listLintSnapshots === "function"
            ? await ctx.db.listLintSnapshots(limit)
            : [];
        let latestDelta: {
          issue_delta: number;
          error_delta: number;
          warning_delta: number;
          added_count: number;
          fixed_count: number;
        } | null = null;
        if (snapshots.length >= 2) {
          const latest = snapshots[0]!;
          const prev = snapshots[1]!;
          const issueDelta = latest.issue_count - prev.issue_count;
          latestDelta = {
            issue_delta: issueDelta,
            error_delta: latest.error_count - prev.error_count,
            warning_delta: latest.warning_count - prev.warning_count,
            added_count: issueDelta > 0 ? issueDelta : 0,
            fixed_count: issueDelta < 0 ? -issueDelta : 0,
          };
        }
        return writeJson(c, 200, {
          space_id: ctx.spaceId ?? ctx.db.spaceId ?? DEFAULT_SPACE_ID,
          snapshots,
          latest_delta: latestDelta,
        });
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async fixLint(c: Context): Promise<Response> {
      if (!ctx.db) return writeError(c, 400, "database not configured");
      const req =
        (await readJsonBody<{
          dry_run?: boolean;
          rules?: LintFixRule[];
          document_ids?: string[];
        }>(c)) ?? {};
      try {
        const result = await runDeterministicLintFix(ctx.db, {
          dry_run: req.dry_run !== false,
          ...(Array.isArray(req.rules) ? { rules: req.rules } : {}),
          ...(Array.isArray(req.document_ids) ? { document_ids: req.document_ids } : {}),
        });
        if (result.applied) {
          invalidateReferencesIndexCache(ctx.globalDb ?? ctx.db, ctx.spaceId ?? ctx.db.spaceId);
          ctx.wakeEmbeddingWorker?.();
        }
        return writeJson(c, 200, result);
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
