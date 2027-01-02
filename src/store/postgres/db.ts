import type { Pool } from "pg";
import type { MultiSpaceReadStore, Store } from "../interfaces.js";
import { DEFAULT_SPACE_ID } from "../types.js";
import { activityRepo } from "./activity_logs.js";
import { apiAccessLogsRepo } from "./api_access_logs.js";
import { apiKeysRepo } from "./api_keys.js";
import { archivesRepo } from "./archives.js";
import { chunksRepo } from "./chunks.js";
import { configRepo } from "./config.js";
import { documentsRepo } from "./documents.js";
import { foldersRepo } from "./folders.js";
import { graphRepo } from "./graph.js";
import { ingestJobsRepo } from "./ingest_jobs.js";
import { ingestCacheRepo } from "./ingest_cache.js";
import { ingestReviewsRepo } from "./ingest_reviews.js";
import { ingestSessionsRepo } from "./ingest_sessions.js";
import { lintSnapshotsRepo } from "./lint_snapshots.js";
import { migrate } from "./migrations.js";
import { mirrorRepo } from "./mirror.js";
import { oauthRepo } from "./oauth.js";
import { providersRepo } from "./providers.js";
import { referenceEntriesRepo } from "./reference_entries.js";
import { revisionsRepo } from "./revisions.js";
import { sourceBlobsRepo } from "./source_blobs.js";
import { spacesRepo } from "./spaces.js";
import { usersRepo } from "./users.js";
import { workspaceRepo } from "./workspace.js";

function buildScopedStore(pool: Pool, spaceId: string, isRoot: boolean): Store {
  const normalizedSpace = spaceId.trim() || DEFAULT_SPACE_ID;
  const store: Store = {
    spaceId: normalizedSpace,
    ...documentsRepo(pool, normalizedSpace),
    ...foldersRepo(pool, normalizedSpace),
    ...archivesRepo(pool, normalizedSpace),
    ...chunksRepo(pool, normalizedSpace),
    ...graphRepo(pool, normalizedSpace),
    ...referenceEntriesRepo(pool, normalizedSpace),
    ...revisionsRepo(pool, normalizedSpace),
    ...sourceBlobsRepo(pool, normalizedSpace),
    ...workspaceRepo(pool),
    ...configRepo(pool),
    ...activityRepo(pool, normalizedSpace),
    ...ingestJobsRepo(pool, normalizedSpace),
    ...ingestCacheRepo(pool, normalizedSpace),
    ...ingestSessionsRepo(pool, normalizedSpace),
    ...ingestReviewsRepo(pool, normalizedSpace),
    ...providersRepo(pool),
    ...apiKeysRepo(pool),
    ...apiAccessLogsRepo(pool),
    ...spacesRepo(pool),
    ...lintSnapshotsRepo(pool, normalizedSpace),
    ...mirrorRepo(pool, normalizedSpace),
    ...usersRepo(pool),
    ...oauthRepo(pool),
    forSpace: (nextSpaceId: string) => buildScopedStore(pool, nextSpaceId, false),
    forSpaces: (spaceIds: string[]) => createMultiSpaceReadStore(pool, spaceIds),
    close: isRoot
      ? async () => {
          await pool.end();
        }
      : async () => undefined,
  };
  return store;
}

export function createMultiSpaceReadStore(pool: Pool, spaceIds: string[]): MultiSpaceReadStore {
  const cleanIds = [...new Set(spaceIds.map((id) => id.trim()).filter(Boolean))];
  const chunks = chunksRepo(pool, cleanIds);
  const archives = archivesRepo(pool, cleanIds);
  const mirror = mirrorRepo(pool, cleanIds);
  return {
    spaceIds: cleanIds,
    searchChunks: chunks.searchChunks,
    searchVector: chunks.searchVector,
    searchArchiveFiles: archives.searchArchiveFiles,
    searchMirrorItems: mirror.searchMirrorItems,
    searchMirrorVector: mirror.searchMirrorVector,
  };
}

export function createStore(pool: Pool, spaceId = DEFAULT_SPACE_ID): Store {
  return buildScopedStore(pool, spaceId, true);
}

export async function openStore(pool: Pool): Promise<Store> {
  await migrate(pool);
  return createStore(pool);
}
