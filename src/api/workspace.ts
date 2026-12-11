import type { Context } from "hono";
import { PAGE_TYPE_TO_WIKI_SUBDIR, WIKI_SYSTEM_SUBDIRS, isWikiSystemPath, wikiPageType } from "../engine/wiki_org.js";
import { loadSpaceRulesView, validateSpaceRuleText } from "../engine/space_rules.js";
import {
  CONFIG_WORKSPACE_PURPOSE,
  CONFIG_WORKSPACE_RULES,
  validateRulesSupplement,
} from "../ingest/prompts.js";
import { getAuthContext, hasSpaceRole } from "../server/auth.js";
import { todayIsoDate } from "../store/postgres/doc_meta.js";
import { DEFAULT_SPACE_ID, type Document } from "../store/types.js";
import {
  readJsonBody,
  writeError,
  writeJson,
  type ApiContext,
} from "./context.js";

interface WorkspaceLayout {
  purpose: boolean;
  rules: boolean;
  wiki: boolean;
  raw_sources: boolean;
  index_db: boolean;
}

interface WorkspaceCounts {
  documents: number;
  wiki_pages: number;
  sources: number;
}

interface WorkspaceDir {
  dir: string;
  count: number;
}

interface WorkspaceLifecycle {
  active: number;
  archived: number;
  draft: number;
  validated: number;
  deprecated: number;
  review_overdue: number;
}

interface WorkspaceSpaceRulesSummary {
  has_rules: boolean;
  is_custom_rules: boolean;
  rules_hash: string;
  rules_endpoint: string;
  updated_at?: string;
}

interface WorkspaceOverview {
  space_id?: string;
  root: string;
  layout: WorkspaceLayout;
  counts: WorkspaceCounts;
  page_types: Record<string, number>;
  wiki_dirs: WorkspaceDir[];
  lifecycle?: WorkspaceLifecycle;
  space_rules?: WorkspaceSpaceRulesSummary;
  last_updated?: string;
}

function sortDirs(dirs: WorkspaceDir[]): WorkspaceDir[] {
  return dirs.sort((a, b) => {
    if (a.dir === "") return -1;
    if (b.dir === "") return 1;
    return a.dir.localeCompare(b.dir);
  });
}

function wikiDirsFromDocuments(docs: Document[]): WorkspaceDir[] {
  const counts: Record<string, number> = {};
  for (const doc of docs) {
    if (doc.source_kind !== "wiki") continue;
    const rel = doc.relative_path.replace(/^wiki\//, "");
    const lastSlash = rel.lastIndexOf("/");
    if (lastSlash < 0) {
      counts[""] = (counts[""] ?? 0) + 1;
      continue;
    }
    const dir = rel.slice(0, lastSlash);
    const top = dir.split("/")[0] ?? "";
    if (WIKI_SYSTEM_SUBDIRS.has(top)) continue;
    counts[dir] = (counts[dir] ?? 0) + 1;
  }
  return sortDirs(Object.entries(counts).map(([name, count]) => ({ dir: name, count })));
}

function businessPageTypes(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const pageType of Object.keys(PAGE_TYPE_TO_WIKI_SUBDIR)) out[pageType] = 0;
  return out;
}

export function workspaceApi(ctx: ApiContext) {
  return {
    async getWorkspace(c: Context): Promise<Response> {
      const spaceId = ctx.spaceId ?? DEFAULT_SPACE_ID;
      const overview: WorkspaceOverview = {
        space_id: spaceId,
        root: ctx.workspace || "postgresql",
        layout: {
          purpose: false,
          rules: false,
          wiki: false,
          raw_sources: false,
          index_db: Boolean(ctx.db),
        },
        counts: { documents: 0, wiki_pages: 0, sources: 0 },
        page_types: businessPageTypes(),
        wiki_dirs: [],
      };

      try {
        const [docs, rulesView, archiveFiles] = await Promise.all([
          ctx.db.listDocumentsFiltered({ archived: "include" }),
          loadSpaceRulesView(ctx.db, spaceId),
          typeof ctx.db.listArchiveFiles === "function"
            ? ctx.db.listArchiveFiles().catch(() => [])
            : Promise.resolve([]),
        ]);
        overview.layout.purpose = Boolean(rulesView.purpose.trim());
        overview.layout.rules = Boolean(rulesView.rules.trim());
        overview.space_rules = {
          has_rules: rulesView.has_rules,
          is_custom_rules: rulesView.is_custom_rules,
          rules_hash: rulesView.rules_hash,
          rules_endpoint: `/api/v1/spaces/${encodeURIComponent(spaceId)}/rules`,
          ...(rulesView.updated_at ? { updated_at: rulesView.updated_at } : {}),
        };

        const today = todayIsoDate();
        const lifecycle: WorkspaceLifecycle = {
          active: 0,
          archived: 0,
          draft: 0,
          validated: 0,
          deprecated: 0,
          review_overdue: 0,
        };
        for (const doc of docs) {
          overview.counts.documents += 1;
          if (doc.source_kind === "wiki") {
            overview.counts.wiki_pages += 1;
            const pageType = doc.page_type || wikiPageType(doc.relative_path);
            if (!doc.archived_at && PAGE_TYPE_TO_WIKI_SUBDIR[pageType]) {
              overview.page_types[pageType] = (overview.page_types[pageType] ?? 0) + 1;
            }
            if (!isWikiSystemPath(doc.relative_path)) {
              if (doc.archived_at) lifecycle.archived += 1;
              else lifecycle.active += 1;
              if (doc.page_status === "draft") lifecycle.draft += 1;
              else if (doc.page_status === "validated") lifecycle.validated += 1;
              else if (doc.page_status === "deprecated") lifecycle.deprecated += 1;
              if (!doc.archived_at && doc.review_after && doc.review_after < today) {
                lifecycle.review_overdue += 1;
              }
            }
          } else if (doc.source_kind === "source") {
            overview.counts.sources += 1;
          }
          if (doc.updated_at > (overview.last_updated ?? "")) overview.last_updated = doc.updated_at;
        }
        overview.layout.wiki = overview.counts.wiki_pages > 0;
        overview.layout.raw_sources = overview.counts.sources > 0 || archiveFiles.length > 0;
        overview.wiki_dirs = wikiDirsFromDocuments(docs.filter((d) => !d.archived_at));
        overview.lifecycle = lifecycle;
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
      return writeJson(c, 200, overview);
    },

    async getWorkspaceRuleFiles(c: Context): Promise<Response> {
      try {
        const spaceId = ctx.spaceId ?? DEFAULT_SPACE_ID;
        const view = await loadSpaceRulesView(ctx.db, spaceId);
        return writeJson(c, 200, {
          ...view,
          purpose_preview: view.purpose,
          rules_preview: view.rules,
        });
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async updateWorkspaceRuleFiles(c: Context): Promise<Response> {
      const spaceId = ctx.spaceId ?? DEFAULT_SPACE_ID;
      const auth = getAuthContext(c);
      if (!auth.isGlobalAdmin && !hasSpaceRole(auth, spaceId, "admin")) {
        return writeError(c, 403, "forbidden: space admin required to update space rules");
      }
      c.header("Deprecation", "true");
      c.header("Link", `</api/v1/spaces/${encodeURIComponent(spaceId)}/rules>; rel="successor-version"`);
      const req = await readJsonBody<{
        purpose?: unknown;
        rules?: unknown;
        rules_supplement?: unknown;
      }>(c);
      if (!req) return writeError(c, 400, "invalid request body");
      if (
        req.purpose === undefined &&
        req.rules === undefined &&
        req.rules_supplement === undefined
      ) {
        return writeError(c, 400, "purpose, rules, or rules_supplement is required");
      }
      const written: string[] = [];
      const patch: { purpose?: string; rules?: string; rules_supplement?: string } = {};
      if (req.purpose !== undefined) {
        if (typeof req.purpose !== "string") return writeError(c, 400, "purpose must be a string");
        try {
          validateSpaceRuleText("purpose", req.purpose);
        } catch (error) {
          return writeError(c, 400, errorMessage(error));
        }
        patch.purpose = req.purpose;
        written.push("purpose.md");
      }
      if (req.rules !== undefined) {
        if (typeof req.rules !== "string") return writeError(c, 400, "rules must be a string");
        try {
          validateSpaceRuleText("rules", req.rules);
        } catch (error) {
          return writeError(c, 400, errorMessage(error));
        }
        patch.rules = req.rules;
        written.push("rules.md");
      }
      if (req.rules_supplement !== undefined) {
        if (typeof req.rules_supplement !== "string") {
          return writeError(c, 400, "rules_supplement must be a string");
        }
        try {
          validateRulesSupplement(req.rules_supplement);
        } catch (error) {
          return writeError(c, 400, errorMessage(error));
        }
        patch.rules_supplement = req.rules_supplement;
        written.push("rules_supplement");
      }
      if (spaceId === DEFAULT_SPACE_ID || typeof ctx.db.updateSpace !== "function") {
        if (patch.purpose !== undefined) await ctx.db.setConfig(CONFIG_WORKSPACE_PURPOSE, patch.purpose);
        if (patch.rules !== undefined) await ctx.db.setConfig(CONFIG_WORKSPACE_RULES, patch.rules);
        if (patch.rules_supplement !== undefined) {
          await ctx.db.setConfig("rules_supplement", patch.rules_supplement);
        }
      }
      if (typeof ctx.db.updateSpace === "function") {
        await ctx.db.updateSpace(spaceId, patch);
      }
      const view = await loadSpaceRulesView(ctx.db, spaceId);
      return writeJson(c, 200, { ...view, status: "ok", space_id: spaceId, written });
    },
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
