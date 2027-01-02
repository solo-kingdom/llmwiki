import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type { LintSnapshotStore } from "../interfaces.js";
import { DEFAULT_SPACE_ID, type LintSnapshot, type LintSnapshotSummary } from "../types.js";
import { NOW_TEXT, asNumber, asString, asUtcTimestamp, queryOne, queryRows } from "./sql.js";

const DEFAULT_SNAPSHOT_RETAIN = 20;

export async function bumpSpaceDataRevisionTx(
  client: Pool | PoolClient,
  spaceId: string,
  delta = 1,
): Promise<number> {
  const row = await queryOne<[number | string]>(
    client,
    `UPDATE spaces SET data_revision = COALESCE(data_revision, 0) + $2, updated_at = ${NOW_TEXT}
     WHERE id = $1
     RETURNING data_revision`,
    [spaceId, delta],
  );
  return row ? asNumber(row[0]) : 0;
}

function parseJsonValue<T>(raw: unknown, fallback: T): T {
  if (raw === null || raw === undefined) return fallback;
  if (typeof raw === "object") return raw as T;
  try {
    return JSON.parse(String(raw)) as T;
  } catch {
    return fallback;
  }
}

function scanSnapshotSummary(row: unknown[]): LintSnapshotSummary {
  return {
    id: asString(row[0]),
    space_id: asString(row[1]),
    data_revision: asNumber(row[2]),
    error_count: asNumber(row[3]),
    warning_count: asNumber(row[4]),
    info_count: asNumber(row[5]),
    issue_count: asNumber(row[6]),
    stats: parseJsonValue<Record<string, unknown>>(row[7], {}),
    created_at: asUtcTimestamp(row[8]),
  };
}

function scanSnapshotFull(row: unknown[]): LintSnapshot {
  return {
    ...scanSnapshotSummary(row),
    issues: parseJsonValue<LintSnapshot["issues"]>(row[9], []),
  };
}

export function lintSnapshotsRepo(
  pool: Pool,
  spaceId = DEFAULT_SPACE_ID,
): Required<LintSnapshotStore> {
  return {
    async getSpaceDataRevision(): Promise<number> {
      const row = await queryOne<[number | string]>(
        pool,
        `SELECT COALESCE(data_revision, 0) FROM spaces WHERE id = $1`,
        [spaceId],
      );
      return row ? asNumber(row[0]) : 0;
    },

    async bumpSpaceDataRevision(delta = 1): Promise<number> {
      return bumpSpaceDataRevisionTx(pool, spaceId, delta);
    },

    async getLatestLintSnapshot(): Promise<LintSnapshot | null> {
      const row = await queryOne(
        pool,
        `SELECT id, space_id, data_revision, error_count, warning_count, info_count,
                issue_count, stats_json, created_at, issues_json
         FROM lint_snapshots
         WHERE space_id = $1
         ORDER BY created_at DESC, id DESC
         LIMIT 1`,
        [spaceId],
      );
      return row ? scanSnapshotFull(row) : null;
    },

    async saveLintSnapshot(input): Promise<LintSnapshot> {
      const id = randomUUID();
      let errorCount = 0;
      let warningCount = 0;
      let infoCount = 0;
      for (const issue of input.issues) {
        if (issue.severity === "error") errorCount += 1;
        else if (issue.severity === "warning") warningCount += 1;
        else if (issue.severity === "info") infoCount += 1;
      }
      const row = await queryOne(
        pool,
        `INSERT INTO lint_snapshots (
           id, space_id, data_revision, stats_json, issues_json,
           error_count, warning_count, info_count, issue_count, created_at
         ) VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7, $8, $9, ${NOW_TEXT})
         RETURNING id, space_id, data_revision, error_count, warning_count, info_count,
                   issue_count, stats_json, created_at, issues_json`,
        [
          id,
          spaceId,
          input.data_revision,
          JSON.stringify(input.stats ?? {}),
          JSON.stringify(input.issues ?? []),
          errorCount,
          warningCount,
          infoCount,
          input.issues.length,
        ],
      );
      const retain = Math.max(1, input.retainLimit ?? DEFAULT_SNAPSHOT_RETAIN);
      await pool.query(
        `DELETE FROM lint_snapshots
         WHERE space_id = $1
           AND id NOT IN (
             SELECT id FROM lint_snapshots
             WHERE space_id = $1
             ORDER BY created_at DESC, id DESC
             LIMIT $2
           )`,
        [spaceId, retain],
      );
      if (!row) {
        return {
          id,
          space_id: spaceId,
          data_revision: input.data_revision,
          stats: input.stats ?? {},
          issues: input.issues ?? [],
          error_count: errorCount,
          warning_count: warningCount,
          info_count: infoCount,
          issue_count: input.issues.length,
          created_at: new Date().toISOString(),
        };
      }
      return scanSnapshotFull(row);
    },

    async listLintSnapshots(limit = 20): Promise<LintSnapshotSummary[]> {
      const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
      const rows = await queryRows(
        pool,
        `SELECT id, space_id, data_revision, error_count, warning_count, info_count,
                issue_count, stats_json, created_at
         FROM lint_snapshots
         WHERE space_id = $1
         ORDER BY created_at DESC, id DESC
         LIMIT $2`,
        [spaceId, safeLimit],
      );
      return rows.map(scanSnapshotSummary);
    },

    async listLatestLintSnapshotsBySpaces(spaceIds: string[]): Promise<LintSnapshotSummary[]> {
      const cleanIds = [...new Set(spaceIds.map((s) => s.trim()).filter(Boolean))];
      if (cleanIds.length === 0) return [];
      const rows = await queryRows(
        pool,
        `SELECT DISTINCT ON (space_id)
                id, space_id, data_revision, error_count, warning_count, info_count,
                issue_count, stats_json, created_at
         FROM lint_snapshots
         WHERE space_id = ANY($1::text[])
         ORDER BY space_id, created_at DESC, id DESC`,
        [cleanIds],
      );
      return rows.map(scanSnapshotSummary);
    },
  };
}
