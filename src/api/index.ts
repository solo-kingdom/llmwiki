import type { Context } from "hono";
import { withRequestSpace, type ApiContext } from "./context.js";
import { apiKeysApi } from "./api_keys.js";
import { apiStatsApi } from "./api_stats.js";
import { archivesApi } from "./archives.js";
import { capabilitiesApi } from "./capabilities.js";
import { dashboardApi } from "./dashboard.js";
import { documentsApi } from "./documents.js";
import { foldersApi } from "./folders.js";
import { graphApi, lintApi } from "./graph.js";
import { historyApi } from "./history.js";
import { ingestJobsApi } from "./ingest_jobs.js";
import { ingestReviewsApi } from "./ingest_reviews.js";
import { ingestSessionsApi } from "./ingest_sessions.js";
import { mirrorApi } from "./mirror.js";
import { organizeApi } from "./organize.js";
import { promoteApi } from "./promote.js";
import { providersApi } from "./providers.js";
import { publicWikiApi } from "./public_wiki.js";
import { searchApi } from "./search.js";
import { settingsApi } from "./settings.js";
import { spacesApi } from "./spaces.js";
import { usersApi } from "./users.js";
import { workspaceApi } from "./workspace.js";

export type Api = ReturnType<typeof createApi>;

function wrapSpaceScoped<T extends Record<string, (c: Context) => Promise<Response>>>(
  ctx: ApiContext,
  factory: (scopedCtx: ApiContext) => T,
): T {
  const keys = Object.keys(factory(ctx)) as Array<keyof T>;
  const wrapped = {} as T;
  for (const key of keys) {
    wrapped[key] = ((c: Context) => factory(withRequestSpace(ctx, c))[key]!(c)) as T[keyof T];
  }
  return wrapped;
}

export function createApi(ctx: ApiContext) {
  return {
    ...wrapSpaceScoped(ctx, documentsApi),
    ...wrapSpaceScoped(ctx, foldersApi),
    ...wrapSpaceScoped(ctx, searchApi),
    ...wrapSpaceScoped(ctx, graphApi),
    ...wrapSpaceScoped(ctx, lintApi),
    ...wrapSpaceScoped(ctx, workspaceApi),
    ...wrapSpaceScoped(ctx, dashboardApi),
    ...settingsApi(ctx),
    ...wrapSpaceScoped(ctx, historyApi),
    ...providersApi(ctx),
    ...publicWikiApi(ctx),
    ...wrapSpaceScoped(ctx, ingestJobsApi),
    ...wrapSpaceScoped(ctx, ingestReviewsApi),
    ...wrapSpaceScoped(ctx, ingestSessionsApi),
    ...capabilitiesApi(),
    ...apiKeysApi(ctx),
    ...apiStatsApi(ctx),
    ...wrapSpaceScoped(ctx, archivesApi),
    ...wrapSpaceScoped(ctx, mirrorApi),
    ...wrapSpaceScoped(ctx, organizeApi),
    ...wrapSpaceScoped(ctx, promoteApi),
    ...spacesApi(ctx),
    ...usersApi(ctx),
  };
}

export type { ApiContext } from "./context.js";
export { createApiContext } from "./context.js";
export { authApi, type AuthApiDeps } from "./auth.js";
export { oauthApi, type OAuthApiDeps } from "./oauth.js";
