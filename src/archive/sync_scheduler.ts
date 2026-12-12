import { randomUUID } from "node:crypto";
import path from "node:path";
import { logIngestJob, record } from "../activity/index.js";
import { SUPPORTED_INGEST_EXTENSIONS } from "../api/ingest_jobs.js";
import { buildPageChunks, rebuildReferences } from "../ingest/dbapply.js";
import { recordRulesSnapshot } from "../ingest/processor.js";
import type { Store } from "../store/interfaces.js";
import { ArchiveValidationError } from "../store/postgres/archives.js";
import {
  CONFIG_ARCHIVE_SYNC_DEBOUNCE_SECONDS,
  DEFAULT_ARCHIVE_SYNC_DEBOUNCE_SECONDS,
  type ArchiveDefaultSyncPolicy,
  type ArchiveFile,
  type ArchiveSyncStatus,
  type ArchiveSyncTriggerMode,
  type IngestJob,
} from "../store/types.js";
import type { ArchiveStorageService } from "./storage.js";
import { resolveArchiveEffectiveSyncPolicyFromStore } from "./sync_policy.js";

const VALID_TRIGGER_MODES = new Set<ArchiveSyncTriggerMode>(["auto", "now", "skip"]);

export type ArchiveSyncEventType = "archive_create" | "archive_update";

export interface LinkedMirrorItemRef {
  item_id: string;
  category: string;
  slug: string;
  title: string;
  relation: string;
}

export interface ScheduleArchiveSyncResult {
  action: "queued" | "coalesced" | "skipped" | "manual" | "ignored" | "unsupported";
  effective_policy: "auto" | "manual" | "ignore";
  sync_status: ArchiveSyncStatus;
  job_id?: string;
  run_after?: string;
  mirror_review_required?: boolean;
  linked_mirror_items?: LinkedMirrorItemRef[];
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

async function loadLinkedMirrorItems(db: Store, archiveFileId: string): Promise<LinkedMirrorItemRef[]> {
  if (typeof db.listMirrorLinksByTarget !== "function") return [];
  try {
    const links = await db.listMirrorLinksByTarget("archive_file", archiveFileId);
    return links.map((l) => ({
      item_id: l.item_id,
      category: l.category,
      slug: l.slug,
      title: l.title,
      relation: l.relation,
    }));
  } catch {
    return [];
  }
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
  const actor = options.actor ?? "api";
  const effectivePolicy = await resolveArchiveEffectiveSyncPolicyFromStore(db, file);

  const linkedMirrorItems =
    eventType === "archive_update" ? await loadLinkedMirrorItems(db, file.id) : [];
  const mirrorMeta =
    linkedMirrorItems.length > 0
      ? { mirror_review_required: true, linked_mirror_items: linkedMirrorItems }
      : {};
  if (linkedMirrorItems.length > 0 && typeof db.createActivityLog === "function") {
    const labels = linkedMirrorItems.map((m) => `${m.category}/${m.slug}`).join(", ");
    record(db, {
      level: "warn",
      category: "archive",
      action: "archive_update_mirror_review",
      message: `档案 ${file.relative_path} 已更新，关联蓝图条目需复核：${labels}`,
      resourceType: "archive_file",
      resourceId: file.id,
      source: actor,
    });
  }

  if (syncMode === "skip") {
    const nextStatus = dirtyOrCurrentStatus(file);
    if (nextStatus !== (file.sync_status ?? "untracked")) {
      await setSyncStatus(db, file.id, nextStatus);
    }
    return { action: "skipped", effective_policy: effectivePolicy, sync_status: nextStatus, ...mirrorMeta };
  }

  if (syncMode === "auto") {
    if (effectivePolicy === "ignore") {
      await setSyncStatus(db, file.id, "ignored");
      return { action: "ignored", effective_policy: effectivePolicy, sync_status: "ignored", ...mirrorMeta };
    }
    if (effectivePolicy === "manual") {
      const nextStatus = dirtyOrCurrentStatus(file);
      if (nextStatus !== (file.sync_status ?? "untracked")) {
        await setSyncStatus(db, file.id, nextStatus);
      }
      return { action: "manual", effective_policy: effectivePolicy, sync_status: nextStatus, ...mirrorMeta };
    }
  }

  const ext = path.extname(file.filename).toLowerCase();
  if (!SUPPORTED_INGEST_EXTENSIONS.has(ext)) {
    await setSyncStatus(db, file.id, "ignored");
    return { action: "unsupported", effective_policy: effectivePolicy, sync_status: "ignored", ...mirrorMeta };
  }

  if (typeof db.createIngestJob !== "function") {
    const nextStatus = dirtyOrCurrentStatus(file);
    return { action: "skipped", effective_policy: effectivePolicy, sync_status: nextStatus, ...mirrorMeta };
  }

  const debounceSec =
    syncMode === "now" ? 0 : await resolveDebounceSeconds(db, options.debounceSecondsOverride);
  const nowDate = options.now ?? new Date();
  const runAfter =
    debounceSec > 0 ? formatUtcTimestamp(new Date(nowDate.getTime() + debounceSec * 1000)) : "";
  const sourceRef = (options.sourceRef ?? "").trim() || `archive:${file.relative_path}`;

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
      ...mirrorMeta,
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
    ...mirrorMeta,
  };
}

export interface ScheduleArchiveDeleteResult {
  deleted: boolean;
  mode: "hard" | "soft_queued" | "soft_protected";
  job_id?: string;
  linked_documents: number;
  mirror_review_required?: boolean;
  linked_mirror_items?: LinkedMirrorItemRef[];
}

/**
 * Cancel pending sync jobs for a deleted archive file and either hard-delete immediately
 * (when unlinked to Wiki and Blueprint, `manual`/`ignore` under `sync=auto`, or `sync=skip`),
 * soft-protect when referenced by Blueprint items, or soft-delete and enqueue an
 * `archive_delete` convergence job.
 */
export async function scheduleArchiveDelete(
  db: Store,
  storage: Pick<ArchiveStorageService, "deleteFile">,
  workspace: string,
  file: ArchiveFile,
  options: { sync?: ArchiveSyncTriggerMode; actor?: string } = {},
): Promise<ScheduleArchiveDeleteResult> {
  const syncMode = options.sync ?? "auto";
  const actor = options.actor ?? "api";
  const [linkedDocs, linkedMirrorItems, effectivePolicy] = await Promise.all([
    typeof db.listArchiveFileDocuments === "function"
      ? db.listArchiveFileDocuments(file.id).catch(() => [])
      : Promise.resolve([]),
    loadLinkedMirrorItems(db, file.id),
    resolveArchiveEffectiveSyncPolicyFromStore(db, file),
  ]);

  if (typeof db.cancelQueuedArchiveSyncJobs === "function") {
    await db.cancelQueuedArchiveSyncJobs(file.id).catch(() => 0);
  }

  const mirrorMeta =
    linkedMirrorItems.length > 0
      ? { mirror_review_required: true, linked_mirror_items: linkedMirrorItems }
      : {};
  if (linkedMirrorItems.length > 0 && typeof db.createActivityLog === "function") {
    const labels = linkedMirrorItems.map((m) => `${m.category}/${m.slug}`).join(", ");
    record(db, {
      level: "warn",
      category: "archive",
      action: "archive_delete_mirror_protected",
      message: `删除受蓝图引用的档案 ${file.relative_path}，关联蓝图条目需复核：${labels}`,
      resourceType: "archive_file",
      resourceId: file.id,
      source: actor,
    });
  }

  const shouldQueueWikiConvergence =
    syncMode !== "skip" &&
    linkedDocs.length > 0 &&
    (syncMode === "now" || effectivePolicy === "auto");

  const protectedByMirror = linkedMirrorItems.length > 0 && syncMode !== "skip";

  if (
    (!shouldQueueWikiConvergence && !protectedByMirror) ||
    typeof db.softDeleteArchiveFile !== "function"
  ) {
    await storage.deleteFile(file.id);
    return {
      deleted: true,
      mode: "hard",
      linked_documents: linkedDocs.length,
      ...mirrorMeta,
    };
  }

  await db.softDeleteArchiveFile(file.id);
  if (!shouldQueueWikiConvergence) {
    return {
      deleted: true,
      mode: "soft_protected",
      linked_documents: linkedDocs.length,
      ...mirrorMeta,
    };
  }

  const job: IngestJob = {
    id: "",
    parent_job_id: "",
    input_type: "archive_delete",
    source_path: file.relative_path,
    source_ref: `archive-delete:${file.id}`,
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
    run_after: "",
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
    deleted: true,
    mode: "soft_queued",
    job_id: job.id,
    linked_documents: linkedDocs.length,
    ...mirrorMeta,
  };
}

export interface ArchiveMoveResult {
  refreshed_documents: string[];
  sync_result?: ScheduleArchiveSyncResult;
}

/**
 * Zero-LLM handler for archive moves or sync_policy updates: refreshes literal archive
 * paths in linked Wiki pages and triggers `archive_create` if an unsynced file enters
 * an effective `auto` policy.
 */
export async function handleArchiveMoveOrPolicyChange(
  db: Store,
  workspace: string,
  beforeFile: ArchiveFile,
  afterFile: ArchiveFile,
  options: {
    beforeEffectivePolicy: ArchiveDefaultSyncPolicy;
    sync?: ArchiveSyncTriggerMode;
    actor?: string;
  },
): Promise<ArchiveMoveResult> {
  const refreshedDocuments: string[] = [];

  if (
    beforeFile.relative_path !== afterFile.relative_path &&
    typeof db.listArchiveFileDocuments === "function" &&
    typeof db.getDocument === "function"
  ) {
    const linkedDocs = await db.listArchiveFileDocuments(afterFile.id).catch(() => []);
    for (const linked of linkedDocs) {
      const doc = await db.getDocument(linked.document_id).catch(() => null);
      if (!doc || doc.deleted_at || doc.archived_at) continue;

      const contentChanged = doc.content.includes(beforeFile.relative_path);
      let entriesChanged = false;
      if (
        typeof db.listReferenceEntries === "function" &&
        typeof db.replaceReferenceEntriesInTx === "function"
      ) {
        const entries = await db.listReferenceEntries(doc.id).catch(() => []);
        const nextEntries = entries.map((entry) => {
          if (!entry.rawText.includes(beforeFile.relative_path)) {
            return {
              kind: entry.kind,
              rawText: entry.rawText,
              targetDocumentId: entry.targetDocumentId,
              annotation: entry.annotation,
              position: entry.position,
            };
          }
          entriesChanged = true;
          return {
            kind: entry.kind,
            rawText: entry.rawText.split(beforeFile.relative_path).join(afterFile.relative_path),
            targetDocumentId: entry.targetDocumentId,
            annotation: entry.annotation,
            position: entry.position,
          };
        });
        if (entriesChanged) {
          await db.replaceReferenceEntriesInTx(doc.id, nextEntries).catch(() => undefined);
        }
      }

      if (contentChanged && typeof db.applyChangeSet === "function") {
        const updatedContent = doc.content.split(beforeFile.relative_path).join(afterFile.relative_path);
        const nextDoc = { ...doc, content: updatedContent };
        await db.applyChangeSet(
          {
            id: randomUUID(),
            kind: "ingest",
            summary: `archive_move: refresh archive path ${beforeFile.relative_path} -> ${afterFile.relative_path}`,
            page_count: 1,
            created_at: "",
            archive_file_id: afterFile.id,
          },
          [
            {
              relative_path: doc.relative_path,
              document: nextDoc,
              operation: "update",
              chunks: buildPageChunks(nextDoc.id, updatedContent),
              refs: [],
            },
          ],
        );
      }

      if (contentChanged || entriesChanged) {
        await rebuildReferences(db, [doc.relative_path]).catch(() => undefined);
        refreshedDocuments.push(doc.relative_path);
      }
    }
  }

  const afterEffectivePolicy = await resolveArchiveEffectiveSyncPolicyFromStore(db, afterFile);
  let syncResult: ScheduleArchiveSyncResult | undefined;

  if (
    options.beforeEffectivePolicy !== "auto" &&
    afterEffectivePolicy === "auto" &&
    !afterFile.ingested_sha256 &&
    afterFile.sync_status !== "pending" &&
    afterFile.sync_status !== "review_pending"
  ) {
    syncResult = await scheduleArchiveSync(db, workspace, afterFile, "archive_create", {
      sync: options.sync ?? "auto",
      actor: options.actor ?? "api",
    });
  } else if (afterEffectivePolicy === "ignore" && afterFile.sync_status !== "ignored") {
    await setSyncStatus(db, afterFile.id, "ignored");
  }

  return {
    refreshed_documents: refreshedDocuments,
    ...(syncResult ? { sync_result: syncResult } : {}),
  };
}
