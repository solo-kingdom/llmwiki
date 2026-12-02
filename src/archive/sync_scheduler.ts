import path from "node:path";
import { logIngestJob } from "../activity/index.js";
import { SUPPORTED_INGEST_EXTENSIONS } from "../api/ingest_jobs.js";
import { recordRulesSnapshot } from "../ingest/processor.js";
import type { Store } from "../store/interfaces.js";
import { ArchiveValidationError } from "../store/postgres/archives.js";
import {
  CONFIG_ARCHIVE_SYNC_DEBOUNCE_SECONDS,
  DEFAULT_ARCHIVE_SYNC_DEBOUNCE_SECONDS,
  type ArchiveFile,
  type ArchiveSyncStatus,
  type ArchiveSyncTriggerMode,
  type IngestJob,
} from "../store/types.js";
import { resolveArchiveEffectiveSyncPolicyFromStore } from "./sync_policy.js";

const VALID_TRIGGER_MODES = new Set<ArchiveSyncTriggerMode>(["auto", "now", "skip"]);

export type ArchiveSyncEventType = "archive_create" | "archive_update";

export interface ScheduleArchiveSyncResult {
  action: "queued" | "coalesced" | "skipped" | "manual" | "ignored" | "unsupported";
  effective_policy: "auto" | "manual" | "ignore";
  sync_status: ArchiveSyncStatus;
  job_id?: string;
  run_after?: string;
}

export function parseArchiveSyncTriggerMode(raw: unknown): ArchiveSyncTriggerMode {
  if (raw === undefined || raw === null || raw === "") return "auto";
  if (typeof raw !== "string") {
    throw new ArchiveValidationError("sync must be auto, now, or skip");
  }
  const clean = raw.trim().toLowerCase();
  if (!clean) return "auto";
  if (!VALID_TRIGGER_MODES.has(clean as ArchiveSyncTriggerMode)) {
    throw new ArchiveValidationError(`invalid sync mode "${raw}": must be auto, now, or skip`);
  }
  return clean as ArchiveSyncTriggerMode;
}

export function parseArchiveSyncDebounceSeconds(raw: string): number {
  const clean = raw.trim();
  if (!clean) return DEFAULT_ARCHIVE_SYNC_DEBOUNCE_SECONDS;
  const parsed = Number.parseInt(clean, 10);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 300) {
    throw new ArchiveValidationError("archive_sync_debounce_seconds must be between 0 and 300");
  }
  return parsed;
}

export function formatUtcTimestamp(date: Date): string {
  return date.toISOString().replace("T", " ").slice(0, 19);
}

async function resolveDebounceSeconds(db: Store, override?: number): Promise<number> {
  if (typeof override === "number" && Number.isFinite(override) && override >= 0) {
    return Math.min(300, Math.floor(override));
  }
  if (typeof db.getConfig !== "function") return DEFAULT_ARCHIVE_SYNC_DEBOUNCE_SECONDS;
  try {
    const raw = await db.getConfig(CONFIG_ARCHIVE_SYNC_DEBOUNCE_SECONDS);
    return parseArchiveSyncDebounceSeconds(raw);
  } catch {
    return DEFAULT_ARCHIVE_SYNC_DEBOUNCE_SECONDS;
  }
}

function dirtyOrCurrentStatus(file: ArchiveFile): ArchiveSyncStatus {
  if (file.ingested_sha256 && file.sha256 && file.sha256 !== file.ingested_sha256) {
    return "dirty";
  }
  return file.sync_status ?? "untracked";
}

async function setSyncStatus(
  db: Store,
  fileId: string,
  syncStatus: ArchiveSyncStatus,
  ingestJobId?: string,
): Promise<void> {
  if (typeof db.updateArchiveFileSyncState !== "function") return;
  await db
    .updateArchiveFileSyncState(fileId, {
      sync_status: syncStatus,
      ...(ingestJobId !== undefined ? { ingest_job_id: ingestJobId } : {}),
    })
    .catch(() => undefined);
}

/**
 * Evaluate archive sync policy and either skip, mark dirty/ignored, coalesce into a queued job,
 * or enqueue a debounced `archive_create` / `archive_update` ingest job.
 */
export async function scheduleArchiveSync(
  db: Store,
  workspace: string,
  file: ArchiveFile,
  eventType: ArchiveSyncEventType,
  options: {
    sync?: ArchiveSyncTriggerMode;
    sourceRef?: string;
    actor?: string;
    debounceSecondsOverride?: number;
    now?: Date;
  } = {},
): Promise<ScheduleArchiveSyncResult> {
  const syncMode = options.sync ?? "auto";
  const effectivePolicy = await resolveArchiveEffectiveSyncPolicyFromStore(db, file);

  if (syncMode === "skip") {
    const nextStatus = dirtyOrCurrentStatus(file);
    if (nextStatus !== (file.sync_status ?? "untracked")) {
      await setSyncStatus(db, file.id, nextStatus);
    }
    return { action: "skipped", effective_policy: effectivePolicy, sync_status: nextStatus };
  }

  if (syncMode === "auto") {
    if (effectivePolicy === "ignore") {
      await setSyncStatus(db, file.id, "ignored");
      return { action: "ignored", effective_policy: effectivePolicy, sync_status: "ignored" };
    }
    if (effectivePolicy === "manual") {
      const nextStatus = dirtyOrCurrentStatus(file);
      if (nextStatus !== (file.sync_status ?? "untracked")) {
        await setSyncStatus(db, file.id, nextStatus);
      }
      return { action: "manual", effective_policy: effectivePolicy, sync_status: nextStatus };
    }
  }

  const ext = path.extname(file.filename).toLowerCase();
  if (!SUPPORTED_INGEST_EXTENSIONS.has(ext)) {
    await setSyncStatus(db, file.id, "ignored");
    return { action: "unsupported", effective_policy: effectivePolicy, sync_status: "ignored" };
  }

  const debounceSec =
    syncMode === "now" ? 0 : await resolveDebounceSeconds(db, options.debounceSecondsOverride);
  const nowDate = options.now ?? new Date();
  const runAfter =
    debounceSec > 0 ? formatUtcTimestamp(new Date(nowDate.getTime() + debounceSec * 1000)) : "";
  const sourceRef = (options.sourceRef ?? "").trim() || `archive:${file.relative_path}`;
  const actor = options.actor ?? "api";

  const existingQueued =
    typeof db.findQueuedArchiveSyncJob === "function"
      ? await db.findQueuedArchiveSyncJob(file.id).catch(() => null)
      : null;

  if (existingQueued && typeof db.rescheduleQueuedArchiveSyncJob === "function") {
    const nextType =
      existingQueued.input_type === "archive_create" ? "archive_create" : eventType;
    const updatedJob = await db.rescheduleQueuedArchiveSyncJob(existingQueued.id, {
      input_type: nextType,
      source_path: file.relative_path,
      source_ref: sourceRef,
      run_after: runAfter,
    });
    const jobId = updatedJob?.id ?? existingQueued.id;
    await setSyncStatus(db, file.id, "pending", jobId);
    return {
      action: "coalesced",
      effective_policy: effectivePolicy,
      sync_status: "pending",
      job_id: jobId,
      run_after: runAfter,
    };
  }

  const job: IngestJob = {
    id: "",
    parent_job_id: "",
    input_type: eventType,
    source_path: file.relative_path,
    source_ref: sourceRef,
    archive_file_id: file.id,
    status: "queued",
    retries: 0,
    max_retries: 3,
    error: "",
    error_code: "",
    error_message: "",
    missing_dependency: "",
    remediation: "",
    result_summary: "",
    run_after: runAfter,
    created_at: "",
    updated_at: "",
  };
  await db.createIngestJob(job);
  if (typeof db.getConfig === "function") {
    await recordRulesSnapshot(db, job.id, workspace).catch(() => undefined);
  }
  if (typeof db.createActivityLog === "function") {
    logIngestJob(db, job, "queued", actor);
  }
  await setSyncStatus(db, file.id, "pending", job.id);

  return {
    action: "queued",
    effective_policy: effectivePolicy,
    sync_status: "pending",
    job_id: job.id,
    run_after: runAfter,
  };
}
