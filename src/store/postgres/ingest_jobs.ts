import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type { JobStore } from "../interfaces.js";
import {
  buildIngestJobListWhere,
  clampJobListLimit,
  clampJobListOffset,
  emptyIngestJobStatusCounts,
  type IngestJobListFilter,
  type IngestJobListResult,
  type IngestJobStatusCounts,
} from "../job_list.js";
import type { IngestExecutionMode, IngestJob } from "../types.js";
import {
  DEFAULT_JOB_EVENTS_MAX_COUNT,
  DEFAULT_MAX_CONCURRENT_JOBS,
  DEFAULT_SPACE_ID,
  MAX_JOB_EVENTS_MAX_COUNT,
  MIN_JOB_EVENTS_MAX_COUNT,
  STALE_HEARTBEAT_SECONDS,
} from "../types.js";
import { NOW_TEXT, asNumber, asString, asUtcTimestamp, exec, queryOne, queryRows, withTransaction } from "./sql.js";

export const JOB_COLUMNS = `
  COALESCE(id, ''), COALESCE(parent_job_id, ''), COALESCE(input_type, ''),
  COALESCE(source_path, ''), COALESCE(source_ref, ''), COALESCE(status, ''),
  COALESCE(retries, 0), COALESCE(max_retries, 3), COALESCE(error, ''),
  COALESCE(error_code, ''), COALESCE(error_message, ''),
  COALESCE(missing_dependency, ''), COALESCE(remediation, ''),
  COALESCE(result_summary, ''), COALESCE(runner_id, ''), COALESCE(heartbeat_at, ''),
  COALESCE(archive_file_id, ''),
  COALESCE(created_at, ''), COALESCE(updated_at, ''), COALESCE(space_id, 'default'),
  COALESCE(run_after, ''), COALESCE(hints_json, ''), COALESCE(execution_mode, 'async')`;

const STALE_CUTOFF = `to_char((now() AT TIME ZONE 'utc') - interval '${STALE_HEARTBEAT_SECONDS} seconds', 'YYYY-MM-DD HH24:MI:SS')`;

const RECOVER_STALE_SQL = `
  UPDATE ingest_jobs SET
    status = 'queued',
    error = '', error_code = '', error_message = '',
    missing_dependency = '', remediation = '', result_summary = '',
    runner_id = '', heartbeat_at = '',
    updated_at = ${NOW_TEXT}
  WHERE execution_mode = 'async'
  AND status = 'running'
  AND (heartbeat_at = '' OR heartbeat_at < ${STALE_CUTOFF})`;

const VALID_STATUS = new Set([
  "queued",
  "running",
  "succeeded",
  "failed",
  "cancelled",
  "superseded",
  "dismissed",
]);

function isListedJobStatus(status: string): status is keyof IngestJobStatusCounts {
  return (
    status === "queued" ||
    status === "running" ||
    status === "succeeded" ||
    status === "failed" ||
    status === "cancelled" ||
    status === "superseded" ||
    status === "dismissed"
  );
}

function normalizeJobStatus(status: string): string {
  switch (status.trim().toLowerCase()) {
    case "pending":
      return "queued";
    case "processing":
      return "running";
    case "done":
      return "succeeded";
    default:
      return status.trim().toLowerCase();
  }
}

function validateJobStatus(status: string): void {
  if (!VALID_STATUS.has(normalizeJobStatus(status))) {
    throw new Error(`invalid ingest job status: ${status}`);
  }
}

export function normalizeExecutionMode(mode?: string): IngestExecutionMode {
  return (mode ?? "").trim().toLowerCase() === "direct" ? "direct" : "async";
}

export function scanJob(row: unknown[]): IngestJob {
  return {
    id: asString(row[0]),
    parent_job_id: asString(row[1]),
    input_type: asString(row[2]),
    source_path: asString(row[3]),
    source_ref: asString(row[4]),
    status: normalizeJobStatus(asString(row[5])),
    retries: asNumber(row[6]),
    max_retries: asNumber(row[7]),
    error: asString(row[8]),
    error_code: asString(row[9]),
    error_message: asString(row[10]),
    missing_dependency: asString(row[11]),
    remediation: asString(row[12]),
    result_summary: asString(row[13]),
    runner_id: asString(row[14]),
    heartbeat_at: asUtcTimestamp(row[15]),
    archive_file_id: asString(row[16]),
    created_at: asUtcTimestamp(row[17]),
    updated_at: asUtcTimestamp(row[18]),
    space_id: asString(row[19]) || DEFAULT_SPACE_ID,
    run_after: asUtcTimestamp(row[20]),
    hints_json: asString(row[21]),
    execution_mode: normalizeExecutionMode(asString(row[22])),
  };
}

function nullableID(id: string): string | null {
  const trimmed = id.trim();
  return trimmed === "" ? null : trimmed;
}

async function ingestConfigValue(db: Pool | PoolClient, key: string): Promise<string> {
  const row = await queryOne<[string]>(
    db,
    "SELECT COALESCE(value, '') FROM app_config WHERE key = $1",
    [key],
  );
  return row ? asString(row[0]) : "";
}

function clampJobEventsMaxCount(raw: string): number {
  const trimmed = raw.trim();
  if (!trimmed) return DEFAULT_JOB_EVENTS_MAX_COUNT;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed)) return DEFAULT_JOB_EVENTS_MAX_COUNT;
  if (parsed < MIN_JOB_EVENTS_MAX_COUNT) return MIN_JOB_EVENTS_MAX_COUNT;
  if (parsed > MAX_JOB_EVENTS_MAX_COUNT) return MAX_JOB_EVENTS_MAX_COUNT;
  return parsed;
}

async function concurrencyLimit(db: Pool | PoolClient): Promise<number> {
  const parallel = (await ingestConfigValue(db, "job_parallel_enabled")).trim().toLowerCase();
  if (parallel === "false" || parallel === "0") return 1;
  const raw = await ingestConfigValue(db, "job_max_concurrent");
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_MAX_CONCURRENT_JOBS;
  return parsed;
}

export function ingestJobsRepo(pool: Pool, spaceId = DEFAULT_SPACE_ID): JobStore {
  async function trimIngestJobEvents(jobID: string, maxCount: number): Promise<void> {
    if (maxCount <= 0) return;
    await exec(
      pool,
      `DELETE FROM ingest_job_events
       WHERE job_id = $1
       AND id NOT IN (
         SELECT id FROM ingest_job_events
         WHERE job_id = $2
         ORDER BY id DESC
         LIMIT $3
       )`,
      [jobID, jobID, maxCount],
    );
  }

  return {
    async createIngestJob(job: IngestJob): Promise<void> {
      if (!job) throw new Error("nil ingest job");
      if (!job.source_path && job.input_type !== "rollback") {
        throw new Error("source_path is required");
      }
      if (!job.input_type) job.input_type = "file";
      if (!job.status) job.status = "queued";
      job.status = normalizeJobStatus(job.status);
      validateJobStatus(job.status);
      job.execution_mode = normalizeExecutionMode(job.execution_mode);
      if (job.max_retries <= 0) job.max_retries = 3;

      const targetSpace = job.space_id || spaceId;
      job.space_id = targetSpace;
      const row = await queryOne(
        pool,
        `INSERT INTO ingest_jobs (
          id, space_id, parent_job_id, input_type, source_path, source_ref, status, execution_mode,
          retries, max_retries, error, error_code, error_message,
          missing_dependency, remediation, result_summary, archive_file_id, run_after, hints_json, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, ${NOW_TEXT}, ${NOW_TEXT})
        RETURNING ${JOB_COLUMNS}`,
        [
          job.id?.trim() || randomUUID(),
          targetSpace,
          nullableID(job.parent_job_id),
          job.input_type.trim(),
          job.source_path,
          job.source_ref.trim(),
          job.status,
          job.execution_mode,
          job.retries,
          job.max_retries,
          job.error,
          job.error_code,
          job.error_message,
          job.missing_dependency,
          job.remediation,
          job.result_summary,
          (job.archive_file_id ?? "").trim(),
          (job.run_after ?? "").trim(),
          (job.hints_json ?? "").trim(),
        ],
      );
      if (!row) throw new Error("create ingest job: no row returned");
      Object.assign(job, scanJob(row));
    },

    async getIngestJobBySourceRef(sourceRef: string, inputType: string): Promise<IngestJob | null> {
      const ref = sourceRef.trim();
      const type = inputType.trim();
      if (!ref || !type) return null;
      const row = await queryOne(
        pool,
        `SELECT ${JOB_COLUMNS} FROM ingest_jobs
         WHERE space_id = $3 AND source_ref = $1 AND input_type = $2
         ORDER BY created_at DESC, id DESC
         LIMIT 1`,
        [ref, type, spaceId],
      );
      return row ? scanJob(row) : null;
    },

    async findQueuedArchiveSyncJob(archiveFileId: string): Promise<IngestJob | null> {
      const afId = archiveFileId.trim();
      if (!afId) return null;
      const row = await queryOne(
        pool,
        `SELECT ${JOB_COLUMNS} FROM ingest_jobs
         WHERE space_id = $1
           AND archive_file_id = $2
           AND status = 'queued'
           AND input_type IN ('archive_create', 'archive_update', 'upload')
         ORDER BY created_at DESC, id DESC
         LIMIT 1`,
        [spaceId, afId],
      );
      return row ? scanJob(row) : null;
    },

    async rescheduleQueuedArchiveSyncJob(
      jobId: string,
      patch: { input_type?: string; source_path?: string; source_ref?: string; run_after: string },
    ): Promise<IngestJob | null> {
      const row = await queryOne(
        pool,
        `UPDATE ingest_jobs
         SET input_type = COALESCE($3, input_type),
             source_path = COALESCE($4, source_path),
             source_ref = COALESCE($5, source_ref),
             run_after = $6,
             updated_at = ${NOW_TEXT}
         WHERE id = $1 AND space_id = $2 AND status = 'queued'
         RETURNING ${JOB_COLUMNS}`,
        [
          jobId,
          spaceId,
          patch.input_type ?? null,
          patch.source_path ?? null,
          patch.source_ref ?? null,
          patch.run_after,
        ],
      );
      return row ? scanJob(row) : null;
    },

    async cancelQueuedArchiveSyncJobs(archiveFileId: string): Promise<number> {
      const afId = archiveFileId.trim();
      if (!afId) return 0;
      return exec(
        pool,
        `UPDATE ingest_jobs
         SET status = 'cancelled', updated_at = ${NOW_TEXT}
         WHERE space_id = $1
           AND archive_file_id = $2
           AND status = 'queued'
           AND input_type IN ('archive_create', 'archive_update', 'upload')`,
        [spaceId, afId],
      );
    },

    async getIngestJob(id: string): Promise<IngestJob | null> {
      const row = await queryOne(
        pool,
        `SELECT ${JOB_COLUMNS} FROM ingest_jobs WHERE id = $1 AND space_id = $2`,
        [id, spaceId],
      );
      return row ? scanJob(row) : null;
    },

    async listIngestJobs(filter: IngestJobListFilter): Promise<IngestJobListResult> {
      const limit = clampJobListLimit(filter.limit);
      const offset = clampJobListOffset(filter.offset);
      const { clause, params } = buildIngestJobListWhere(filter, spaceId);
      const limitParam = params.length + 1;
      const offsetParam = params.length + 2;
      const [rows, totalRow, countRows] = await Promise.all([
        queryRows(
          pool,
          `SELECT ${JOB_COLUMNS} FROM ingest_jobs ${clause}
           ORDER BY created_at DESC, id DESC
           LIMIT $${limitParam} OFFSET $${offsetParam}`,
          [...params, limit, offset],
        ),
        queryOne<[number | string]>(pool, `SELECT COUNT(*)::int FROM ingest_jobs ${clause}`, params),
        queryRows<[string, number | string]>(
          pool,
          "SELECT status, COUNT(*)::int FROM ingest_jobs WHERE space_id = $1 GROUP BY status",
          [spaceId],
        ),
      ]);
      const counts = emptyIngestJobStatusCounts();
      for (const row of countRows) {
        const status = normalizeJobStatus(asString(row[0]));
        if (!isListedJobStatus(status)) continue;
        counts[status] = asNumber(row[1]);
      }
      return { jobs: rows.map(scanJob), total: asNumber(totalRow?.[0]), counts };
    },

    async updateIngestJobStatus(id: string, status: string): Promise<void> {
      const normalized = normalizeJobStatus(status);
      validateJobStatus(normalized);
      await exec(
        pool,
        `UPDATE ingest_jobs SET status = $1, updated_at = ${NOW_TEXT} WHERE id = $2`,
        [normalized, id],
      );
    },

    async updateIngestJobFailure(
      id: string,
      errorCode: string,
      message: string,
      missingDep: string,
      remediation: string,
    ): Promise<void> {
      await exec(
        pool,
        `UPDATE ingest_jobs SET
          status = 'failed',
          retries = retries + 1,
          error = $1,
          error_code = $2,
          error_message = $3,
          missing_dependency = $4,
          remediation = $5,
          updated_at = ${NOW_TEXT}
        WHERE id = $6`,
        [message, errorCode, message, missingDep, remediation, id],
      );
    },

    async markIngestJobSucceeded(id: string, summary: string): Promise<void> {
      await exec(
        pool,
        `UPDATE ingest_jobs SET status='succeeded', result_summary=$2,
          runner_id='', heartbeat_at='', updated_at=(${NOW_TEXT})
        WHERE id=$1`,
        [id, summary],
      );
    },

    async resetIngestJobToQueued(id: string): Promise<void> {
      await exec(
        pool,
        `UPDATE ingest_jobs SET status='queued', error='', error_code='', error_message='',
          missing_dependency='', remediation='', result_summary='',
          runner_id='', heartbeat_at='', updated_at=(${NOW_TEXT})
        WHERE id=$1 AND execution_mode='async' AND status='running'`,
        [id],
      );
    },

    async deleteIngestJob(id: string): Promise<void> {
      await exec(pool, "DELETE FROM ingest_jobs WHERE id=$1 AND space_id=$2", [id, spaceId]);
    },

    async getJobLineage(id: string): Promise<IngestJob[]> {
      const rows = await queryRows(
        pool,
        `WITH RECURSIVE lineage AS (
          SELECT j.*, 0 AS depth FROM ingest_jobs j WHERE j.id = $1 AND j.space_id = $2
          UNION ALL
          SELECT j.*, l.depth + 1 FROM ingest_jobs j
          JOIN lineage l ON j.id = l.parent_job_id
          WHERE j.space_id = $2 AND l.depth < 63
        )
        SELECT ${JOB_COLUMNS}
        FROM lineage
        ORDER BY depth DESC`,
        [id, spaceId],
      );
      return rows.map(scanJob);
    },

    async cancelIngestJob(id: string): Promise<boolean> {
      const affected = await exec(
        pool,
        `UPDATE ingest_jobs SET status = 'cancelled', updated_at = ${NOW_TEXT}
         WHERE id = $1 AND space_id = $2 AND status IN ('queued', 'pending')`,
        [id, spaceId],
      );
      return affected > 0;
    },

    async retryIngestJob(id: string, opts?: { force?: boolean }): Promise<IngestJob | null> {
      const original = await this.getIngestJob(id);
      if (!original) return null;
      if (original.execution_mode === "direct") {
        throw new Error("direct ingest jobs cannot be retried asynchronously");
      }
      if (original.status !== "failed" && original.status !== "cancelled") {
        throw new Error("only failed and cancelled jobs can be retried");
      }
      if (!opts?.force && original.max_retries > 0 && original.retries >= original.max_retries) {
        throw new Error(
          `job has reached max_retries (${original.retries}/${original.max_retries})`,
        );
      }

      const affected = await exec(
        pool,
        `UPDATE ingest_jobs SET
          status = 'queued',
          error = '', error_code = '', error_message = '',
          missing_dependency = '', remediation = '', result_summary = '',
          runner_id = '', heartbeat_at = '', run_after = '',
          retries = retries + 1,
          updated_at = ${NOW_TEXT}
        WHERE id = $1 AND space_id = $2 AND execution_mode = 'async' AND status IN ('failed', 'cancelled')`,
        [id, spaceId],
      );
      if (affected === 0) throw new Error("only failed and cancelled jobs can be retried");
      return this.getIngestJob(id);
    },

    async findActiveIngestJobBySource(sourcePath: string, archiveFileId?: string): Promise<IngestJob | null> {
      const cleanPath = sourcePath.trim();
      const cleanArchiveId = (archiveFileId ?? "").trim();
      if (!cleanPath && !cleanArchiveId) return null;
      const conds: string[] = [];
      const params: unknown[] = [spaceId];
      if (cleanPath) {
        params.push(cleanPath);
        conds.push(`source_path = $${params.length}`);
      }
      if (cleanArchiveId) {
        params.push(cleanArchiveId);
        conds.push(`archive_file_id = $${params.length}`);
      }
      const row = await queryOne(
        pool,
        `SELECT ${JOB_COLUMNS} FROM ingest_jobs
         WHERE space_id = $1
           AND execution_mode = 'async'
           AND status IN ('queued', 'running')
           AND (${conds.join(" OR ")})
         ORDER BY created_at DESC
         LIMIT 1`,
        params,
      );
      return row ? scanJob(row) : null;
    },

    async hasRunningNonClusterIngestJobs(excludeJobId?: string): Promise<boolean> {
      const params: unknown[] = [spaceId];
      let excludeClause = "";
      if (excludeJobId && excludeJobId.trim() !== "") {
        params.push(excludeJobId.trim());
        excludeClause = `AND id != $${params.length}`;
      }
      const row = await queryOne<[number | string]>(
        pool,
        `SELECT COUNT(*)::int FROM ingest_jobs
         WHERE space_id = $1
           AND execution_mode = 'async'
           AND status = 'running'
           AND input_type != 'auto_cluster'
           ${excludeClause}`,
        params,
      );
      return asNumber(row?.[0]) > 0;
    },

    async deferIngestJob(id: string, runAfter: string, summary = ""): Promise<void> {
      await exec(
        pool,
        `UPDATE ingest_jobs SET
          status = 'queued',
          run_after = $2,
          result_summary = $3,
          runner_id = '',
          heartbeat_at = '',
          updated_at = ${NOW_TEXT}
        WHERE id = $1 AND space_id = $4 AND status = 'running'`,
        [id, runAfter, summary, spaceId],
      );
    },

    async dismissIngestJobs(opts: {
      ids?: string[];
      status?: "dismissed" | "superseded";
      reason?: string;
      olderThan?: string;
      errorCodes?: string[];
    }): Promise<string[]> {
      const targetStatus = opts.status === "superseded" ? "superseded" : "dismissed";
      const summary = (opts.reason ?? "").trim() || (targetStatus === "superseded" ? "superseded" : "dismissed");
      const params: unknown[] = [targetStatus, summary, spaceId];
      const where: string[] = ["space_id = $3"];

      const cleanIds = (opts.ids ?? []).map((id) => id.trim()).filter(Boolean);
      if (cleanIds.length > 0) {
        params.push(cleanIds);
        where.push(`id = ANY($${params.length}::text[])`);
        where.push(`status IN ('failed', 'cancelled')`);
      } else {
        where.push(`status = 'failed'`);
      }

      if (opts.olderThan && opts.olderThan.trim() !== "") {
        params.push(opts.olderThan.trim());
        where.push(`created_at < $${params.length}`);
      }

      const cleanCodes = (opts.errorCodes ?? []).map((code) => code.trim()).filter(Boolean);
      if (cleanCodes.length > 0) {
        params.push(cleanCodes);
        where.push(`error_code = ANY($${params.length}::text[])`);
      }

      const rows = await queryRows<[string]>(
        pool,
        `UPDATE ingest_jobs SET
          status = $1,
          result_summary = CASE WHEN result_summary = '' THEN $2 ELSE result_summary || '; ' || $2 END,
          runner_id = '',
          heartbeat_at = '',
          updated_at = ${NOW_TEXT}
        WHERE ${where.join(" AND ")}
        RETURNING id`,
        params,
      );
      return rows.map((row) => asString(row[0]));
    },

    async supersedeFailedJobsBySource(
      sourcePath: string,
      archiveFileId: string,
      byJobId: string,
      reason?: string,
    ): Promise<string[]> {
      const cleanPath = sourcePath.trim();
      const cleanArchiveId = archiveFileId.trim();
      if (!cleanPath && !cleanArchiveId) return [];
      const summary = (reason ?? "").trim() || `superseded by ${byJobId}`;
      const params: unknown[] = [summary, spaceId, byJobId];
      const conds: string[] = [];
      if (cleanPath) {
        params.push(cleanPath);
        conds.push(`source_path = $${params.length}`);
      }
      if (cleanArchiveId) {
        params.push(cleanArchiveId);
        conds.push(`archive_file_id = $${params.length}`);
      }
      const rows = await queryRows<[string]>(
        pool,
        `UPDATE ingest_jobs SET
          status = 'superseded',
          result_summary = CASE WHEN result_summary = '' THEN $1 ELSE result_summary || '; ' || $1 END,
          runner_id = '',
          heartbeat_at = '',
          updated_at = ${NOW_TEXT}
        WHERE space_id = $2
          AND status = 'failed'
          AND id != $3
          AND (${conds.join(" OR ")})
        RETURNING id`,
        params,
      );
      return rows.map((row) => asString(row[0]));
    },

    async claimNextIngestJob(runnerID: string): Promise<IngestJob | null> {
      const maxConcurrent = await concurrencyLimit(pool);
      return withTransaction(pool, async (client) => {
        await client.query("SELECT pg_advisory_xact_lock(hashtext('llmwiki:ingest_jobs:claim'))");
        await client.query(RECOVER_STALE_SQL);

        const activeRow = await queryOne<[number]>(
          client,
          `SELECT COUNT(*) FROM ingest_jobs
           WHERE execution_mode = 'async'
           AND status = 'running'
           AND heartbeat_at != ''
           AND heartbeat_at >= ${STALE_CUTOFF}`,
        );
        const active = activeRow ? asNumber(activeRow[0]) : 0;
        if (active >= maxConcurrent) return null;

        const row = await queryOne(
          client,
          `UPDATE ingest_jobs
           SET status = 'running', runner_id = $1,
             heartbeat_at = ${NOW_TEXT}, updated_at = ${NOW_TEXT}
           WHERE id = (
             SELECT id FROM ingest_jobs
             WHERE execution_mode = 'async'
               AND status = 'queued'
               AND (COALESCE(run_after, '') = '' OR run_after <= ${NOW_TEXT})
             ORDER BY created_at ASC, id ASC
             FOR UPDATE SKIP LOCKED
             LIMIT 1
           )
           RETURNING ${JOB_COLUMNS}`,
          [runnerID],
        );
        return row ? scanJob(row) : null;
      });
    },

    async touchIngestJobHeartbeat(jobID: string, runnerID: string): Promise<void> {
      await exec(
        pool,
        `UPDATE ingest_jobs SET heartbeat_at = ${NOW_TEXT}
         WHERE id = $1 AND status = 'running' AND runner_id = $2`,
        [jobID, runnerID],
      );
    },

    async clearIngestJobLease(jobID: string): Promise<void> {
      try {
        await exec(
          pool,
          `UPDATE ingest_jobs SET runner_id = '', heartbeat_at = '' WHERE id = $1`,
          [jobID],
        );
      } catch {
        // best-effort lease cleanup, matching the Go implementation
      }
    },

    async recoverStaleRunningJobs(): Promise<string[]> {
      const rows = await queryRows<[string]>(pool, `${RECOVER_STALE_SQL} RETURNING id`);
      return rows.map((row) => asString(row[0]));
    },

    async insertIngestJobEvent(
      jobID: string,
      step: string,
      phase: string,
      message: string,
      payload: Record<string, unknown>,
      maxPerJob: number,
    ): Promise<void> {
      const limit = maxPerJob > 0 ? maxPerJob : DEFAULT_JOB_EVENTS_MAX_COUNT;
      const payloadJSON = payload ? JSON.stringify(payload) : "";
      await exec(
        pool,
        `INSERT INTO ingest_job_events (job_id, step, phase, message, payload, created_at)
         VALUES ($1, $2, $3, $4, $5, ${NOW_TEXT})`,
        [jobID, step, phase, message, payloadJSON],
      );
      await trimIngestJobEvents(jobID, limit);
    },

    async listIngestJobEvents(jobID: string, limit: number) {
      const effectiveLimit = limit <= 0 || limit > 500 ? 500 : limit;
      const rows = await queryRows(
        pool,
        `SELECT id, job_id, step, phase, COALESCE(message, ''), COALESCE(payload, ''), COALESCE(created_at, '')
         FROM ingest_job_events
         WHERE job_id = $1
         ORDER BY id ASC
         LIMIT $2`,
        [jobID, effectiveLimit],
      );
      return rows.map((row) => ({
        id: asNumber(row[0]),
        job_id: asString(row[1]),
        step: asString(row[2]),
        phase: asString(row[3]),
        message: asString(row[4]),
        payload: asString(row[5]),
        created_at: asUtcTimestamp(row[6]),
      }));
    },

    async trimIngestJobEvents(jobID: string, maxCount: number): Promise<void> {
      await trimIngestJobEvents(jobID, maxCount);
    },

    async trimAllIngestJobEvents(maxCount: number): Promise<void> {
      const rows = await queryRows<[string]>(
        pool,
        "SELECT DISTINCT job_id FROM ingest_job_events",
      );
      for (const row of rows) {
        await trimIngestJobEvents(asString(row[0]), maxCount);
      }
    },

    async getJobEventsMaxCount(): Promise<number> {
      return clampJobEventsMaxCount(await ingestConfigValue(pool, "ingest_job_events_max_count"));
    },
  };
}
