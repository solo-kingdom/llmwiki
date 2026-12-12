import type { Context } from "hono";
import { lintDocuments, lintWorkspace } from "../engine/lint.js";
import { getID, parseQueryInt, writeError, writeJson, type ApiContext } from "./context.js";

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

      const useOptions = Boolean(includeDomains?.length || orphansOnly);
      try {
        const data = useOptions
          ? await ctx.db.buildKnowledgeGraph(limit, {
              ...(folder ? { folderPrefix: folder } : {}),
              ...(includeDomains?.length ? { includeDomains } : {}),
              orphansOnly,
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
        const report = ctx.db
          ? await lintDocuments(ctx.db, { workspace: ctx.workspace })
          : await lintWorkspace(ctx.workspace);
        return writeJson(c, 200, { ...report, issues: report.issues ?? [] });
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
