import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import path from "node:path";
import { logIngestJob, logSession, record } from "../activity/index.js";
import { buildArchivedDocument } from "../engine/archive.js";
import { loadChunkConfig } from "../engine/chunker.js";
import {
  applyAutoClusterPlan,
  cleanWikiFolderPath,
  DEFAULT_AUTO_CLUSTER_MIN_SIZE,
  DEFAULT_AUTO_CLUSTER_OVERCROWDED_THRESHOLD,
  detectClusterCandidates,
  isLegacyOrSystemTopicFolder,
} from "../engine/auto_cluster.js";
import { CanonicalPageConflictError } from "../engine/canonical.js";
import { upsertFrontmatterFields } from "../engine/frontmatter.js";
import { resolveEffectiveDocLanguage } from "../engine/placement_policy.js";
import { resolveEffectiveSpacePolicies } from "../engine/system_contract.js";
import { buildSemanticClusterPlan } from "../engine/semantic_cluster.js";
import { folderPathFromWikiRelPath, WIKI_TOPIC_MAX_DEPTH } from "../engine/wiki_org.js";
import { ArchiveStorageService } from "../archive/storage.js";
import { formatUtcTimestamp } from "../archive/sync_scheduler.js";
import { createIngestRunnerFromInstance, type IngestRunner } from "../harness/ingest_runner.js";
import { logger } from "../logger.js";
import { notifyHelaEventAsync } from "../notify/hela.js";
import { McpRegistry } from "../mcp/registry.js";
import { toolLoopConfigForModeFromStore } from "../mcp/tool_loop_settings.js";
import { McpRouter } from "../mcp/router.js";
import type { Store } from "../store/interfaces.js";
import {
  CONFIG_AUTO_CLUSTER_DEBOUNCE_SECONDS,
  CONFIG_AUTO_CLUSTER_MIN_SIZE,
  CONFIG_AUTO_CLUSTER_MODE,
  CONFIG_AUTO_CLUSTER_OVERCROWDED_THRESHOLD,
  CONFIG_AUTO_REVIEW_INSTANCE_ID,
  CONFIG_AUTO_REVIEW_MODEL,
  DEFAULT_AUTO_CLUSTER_DEBOUNCE_SECONDS,
  DEFAULT_AUTO_CLUSTER_MODE,
  DEFAULT_JOB_EVENTS_MAX_COUNT,
  DEFAULT_SPACE_ID,
  type AutoClusterMode,
  type IngestJob,
  type IngestJobHints,
  type IngestReview,
} from "../store/types.js";
import { findSimilarWikiPairs } from "../engine/similar_pages.js";
import { NoWikiFilesWrittenError } from "./fileblocks.js";
import { computeRulesHash, loadWorkspaceRules } from "./prompts.js";
import { normalizeJobSource } from "./normalize.js";
import {
  GenerationPlanMismatchError,
  PagePlanReviewRequiredError,
  ensureApprovedPlanFolders,
} from "./page_plan.js";
import { PageLockManager } from "./lock.js";
import { Pipeline, type AutoReviewAudit } from "./pipeline.js";
import { formatFeedbackForPlan, parseReviewIdFromRef, reviewSourceRef } from "./review.js";
import { createJobRecorder, StoreJobRecorder } from "./job_events.js";
import { buildPageChunks } from "./dbapply.js";
import { rebuildReferencesForChangeSet } from "./rebuild.js";
import type { ApplyWikiResult } from "./types.js";

const STALE_HEARTBEAT_SECONDS = 120;

export interface JobProcessorOptions {
  /** Share the HTTP API's page lock manager so edits and job writes exclude each other. */
  lockManager?: PageLockManager;
  /** Replaces the per-job pipeline; tests use it to run jobs without a model. */
  createPipeline?: (lockManager: PageLockManager, db?: Store) => Pipeline;
  /** Internal override so space-scoped sub-runners keep the parent lease runner ID. */
  runnerId?: string;
  /** Optional callback triggered after a job succeeds and writes wiki pages. */
  onPagesChanged?: () => void;
}

export class JobProcessor {
  private readonly lockManager: PageLockManager;
  private readonly createPipeline: (lockManager: PageLockManager, db?: Store) => Pipeline;
  private readonly runnerId: string;
  private readonly onPagesChanged: (() => void) | undefined;
  private running = false;
  private timer: NodeJS.Timeout | null = null;
  private readonly inFlight = new Set<Promise<void>>();
  private dispatchTask: Promise<void> | null = null;

  constructor(
    private readonly db: Store,
    private readonly workspace: string,
    options: JobProcessorOptions = {},
  ) {
    this.lockManager = options.lockManager ?? new PageLockManager();
    this.createPipeline =
      options.createPipeline ?? ((lockManager, jobDb) => new Pipeline(workspace, jobDb ?? db, null, lockManager));
    this.runnerId = options.runnerId ?? `${hostname() || "local"}-${process.pid}-${randomUUID().slice(0, 8)}`;
    this.onPagesChanged = options.onPagesChanged;
  }

  start(pollIntervalMs = 3000): void {
    if (this.running) return;
    this.running = true;
    void this.recoverStaleJobs();
    // The timer only tops up idle worker slots; a finished job triggers the next claim itself.
    this.timer = setInterval(() => void this.dispatch(), pollIntervalMs > 0 ? pollIntervalMs : 3000);
    void this.dispatch();
  }

  stop(): void {
    this.running = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Resolves once no job or claim loop started by this processor is still running. */
  async idle(): Promise<void> {
    while (this.inFlight.size > 0 || this.dispatchTask) {
      await Promise.allSettled([...this.inFlight, this.dispatchTask].filter(Boolean));
    }
  }

  async processAll(): Promise<void> {
    for (;;) {
      try {
        await this.processNext();
      } catch (error) {
        if (errorMessage(error).includes("no queued jobs")) return;
        throw error;
      }
    }
  }

  /** Claims and runs the next job on the caller's path; `start` goes through `dispatch` instead. */
  async processNext(): Promise<void> {
    const job = await this.db.claimNextIngestJob(this.runnerId);
    if (!job) throw new Error("no queued jobs");
    await this.processJob(job);
  }

  /**
   * Claims jobs while a worker slot is free. Single-flight, so two triggers cannot both decide
   * the same slot is free; the store's concurrency cap still guards against other runners.
   */
  private dispatch(): Promise<void> {
    if (this.dispatchTask) return this.dispatchTask;
    const task = this.claimLoop().finally(() => {
      this.dispatchTask = null;
    });
    this.dispatchTask = task;
    return task;
  }

  private async claimLoop(): Promise<void> {
    try {
      while (this.running) {
        if (this.inFlight.size >= (await this.workerLimit())) return;
        const job = await this.db.claimNextIngestJob(this.runnerId);
        if (!job) return;
        const task = this.processJob(job)
          .catch((error) => logger.error({ error, jobId: job.id }, "ingest processor: job failed outside the pipeline"))
          .finally(() => {
            this.inFlight.delete(task);
            void this.dispatch();
          });
        this.inFlight.add(task);
      }
    } catch (error) {
      logger.error({ error }, "ingest processor: dispatch");
      notifyHelaEventAsync(this.db, {
        type: "server_error",
        title: "[llmwiki] 摄入调度循环异常",
        content: `JobProcessor claimLoop 发生异常：\n\n- 错误：${errorMessage(error)}`,
        dedupeKey: `server_error:claim_loop:${errorMessage(error).slice(0, 80)}`,
      });
    }
  }

  /** Parallel processing is opt-in; anything unexpected falls back to one job at a time. */
  private async workerLimit(): Promise<number> {
    try {
      if (!(await this.db.parallelEnabled())) return 1;
      return Math.max(1, await this.db.maxConcurrentJobs());
    } catch {
      return 1;
    }
  }

  private async processJob(job: IngestJob): Promise<void> {
    const jobSpaceId = job.space_id?.trim() || this.db.spaceId || DEFAULT_SPACE_ID;
    if (typeof this.db.forSpace === "function" && this.db.spaceId !== jobSpaceId) {
      const spaceDb = this.db.forSpace(jobSpaceId);
      const spaceLockMgr = this.lockManager.forSpace(jobSpaceId);
      const scopedRunner = new JobProcessor(spaceDb, this.workspace, {
        lockManager: spaceLockMgr,
        createPipeline: (lm) => this.createPipeline(lm, spaceDb),
        runnerId: this.runnerId,
        onPagesChanged: this.onPagesChanged,
      });
      await scopedRunner.runClaimedJob(job);
      return;
    }
    await this.runClaimedJob(job);
  }

  private async runClaimedJob(job: IngestJob): Promise<void> {
    // One pipeline per job: it holds per-job state (recorder, model, change set) and cannot be shared.
    const pipeline = this.createPipeline(this.lockManager, this.db);
    logIngestJob(this.db, job, "running", "processor");

    const recorder = await createJobRecorder(this.db, job.id);
    pipeline.setJobRecorder(recorder);
    // Ingest steps previously always fell back to built-in round defaults (4/5/8),
    // ignoring session_tool_loop_max_rounds_ingest; reasoning providers need the configured budget.
    pipeline.setToolLoopConfig(await toolLoopConfigForModeFromStore("", this.db));
    const stopHeartbeat = this.startHeartbeat(job.id);
    try {
      if (job.input_type === "rollback") {
        await this.processRollbackJob(job);
        return;
      }
      if (job.input_type === "review_plan") {
        await this.processReviewPlanJob(pipeline, job);
        return;
      }
      if (job.input_type === "review_apply") {
        await this.processReviewApplyJob(pipeline, job);
        return;
      }
      if (job.input_type === "archive_delete") {
        await this.processArchiveDeleteJob(job);
        return;
      }
      if (job.input_type === "auto_cluster") {
        await this.processAutoClusterJob(job);
        return;
      }

      let normalized;
      try {
        normalized = await this.loadJobSource(job);
      } catch (error) {
        await this.failJob(job.id, "normalize_failed", `normalization failed: ${errorMessage(error)}`, "", "");
        return;
      }

      if (!(await this.preparePipelineForJob(pipeline, job))) return;
      const archiveRecord =
        job.archive_file_id && typeof this.db.getArchiveFile === "function"
          ? await this.db.getArchiveFile(job.archive_file_id).catch(() => null)
          : null;
      const linkedDocuments =
        archiveRecord && typeof this.db.listArchiveFileDocuments === "function"
          ? await this.db.listArchiveFileDocuments(archiveRecord.id).catch(() => [])
          : [];
      pipeline.setArchiveContext?.(
        archiveRecord
          ? {
              eventType: job.input_type,
              archiveFileId: archiveRecord.id,
              relativePath: archiveRecord.relative_path,
              tags: archiveRecord.tags,
              metadata: archiveRecord.metadata,
              linkedDocuments,
            }
          : null,
      );
      pipeline.setIngestHints?.(parseJobHints(job.hints_json));
      pipeline.setChangeSetMeta(
        "ingest",
        job.id,
        "",
        path.basename(normalized.canonicalPath),
        new TextDecoder().decode(normalized.content),
        job.archive_file_id ?? "",
      );
      pipeline.setMcpRouter(null);
      await this.checkRulesDrift(pipeline, job.id);

      try {
        const files = await pipeline.ingestNormalized(normalized);
        const autoReviewAudit = pipeline.consumeLastAutoReviewAudit?.() ?? null;
        if (autoReviewAudit) {
          await this.createAutoReviewedAuditRecord(job, autoReviewAudit, pipeline.lastChangeSetId()).catch((err) => {
            logger.warn({ error: err, jobId: job.id }, "processor: failed to record auto review audit");
          });
        }
        await this.finalizeWikiApply(job.id, job.source_path, "", { written: files, deleted: [] });
        await this.markArchiveSyncSucceeded(archiveRecord?.id || job.archive_file_id || "", archiveRecord?.sha256, job.id);
        await this.markJobSucceeded(job.id, files);
      } catch (error) {
        const code = classifyPipelineError(error);
        let remediation = remediationForCode(code);
        let message = errorMessage(error);
        if (error instanceof PagePlanReviewRequiredError && error.plan) {
          const reviewId = await this.createAutoReviewFromPlan(job, error.plan, error).catch(() => "");
          if (reviewId) {
            remediation = `review ${reviewId} created; inspect and approve it via /reviews?review=${reviewId} (API: /api/v1/ingest/reviews/${reviewId})`;
            message = `${message} (review_id=${reviewId})`;
            await this.markArchiveSyncReviewPending(job.archive_file_id ?? "", reviewId, job.id);
          } else {
            await this.markArchiveSyncFailed(job.archive_file_id ?? "", job.id);
          }
        } else {
          await this.markArchiveSyncFailed(job.archive_file_id ?? "", job.id);
        }
        await this.failJob(job.id, code, message, "", remediation);
      }
    } finally {
      stopHeartbeat();
      await this.db.clearIngestJobLease(job.id).catch(() => undefined);
      pipeline.setJobRecorder(null);
    }
  }

  private async createAutoReviewFromPlan(
    job: IngestJob,
    plan: import("./page_plan.js").AnalysisPagePlan,
    err?: PagePlanReviewRequiredError,
  ): Promise<string> {
    if (
      typeof this.db.createIngestReview !== "function" ||
      typeof this.db.createIngestReviewPlan !== "function"
    ) {
      return "";
    }
    const triggerCode = err?.reasonCode || "folder_review";
    const triggerReason = err?.reasonDetail || err?.message || "触发审阅门禁";
    const review: IngestReview = {
      id: "",
      session_id: "",
      archive_source_path: job.source_path,
      archive_file_id: job.archive_file_id ?? "",
      status: "ready_for_review",
      current_plan_version: 1,
      approved_plan_version: 0,
      created_at: "",
      updated_at: "",
      deep_organize: false,
      trigger_code: triggerCode,
      trigger_reason: triggerReason,
      source_job_id: job.id,
      review_mode: "manual",
    };
    await this.db.createIngestReview(review);
    const changes = plan.pages.map((p) => ({
      path: p.path,
      action: p.action,
      rationale: p.reuse_reason || `${p.type}: ${p.title}`,
    }));
    const lines = [
      `# 自动转入审阅：${plan.summary || job.source_path}`,
      "",
      `来源作业 \`${job.id}\`（\`${triggerCode}\`）：${triggerReason}`,
      "",
      ...plan.pages.map(
        (p) => `- **${p.action}** \`${p.path}\` [${p.type}] — ${p.title}${p.reuse_reason ? `（复用理由：${p.reuse_reason}）` : ""}`,
      ),
    ];
    if (plan.proposed_folders && plan.proposed_folders.length > 0) {
      lines.push("", "## 提议新建目录", "");
      for (const f of plan.proposed_folders) {
        lines.push(`- \`wiki/${f.path}/\` (${f.display_name}) — ${f.description}`);
      }
    }
    if (err?.autoReviewNote) {
      lines.push("", "## 自动评审说明", "", err.autoReviewNote);
    }
    await this.db.createIngestReviewPlan({
      id: "",
      review_id: review.id,
      version: 1,
      plan_markdown: lines.join("\n"),
      plan_json: JSON.stringify({ summary: plan.summary, changes, proposed_folders: plan.proposed_folders ?? [] }),
      created_at: "",
    });
    if (err?.autoReviewNote && typeof this.db.createIngestReviewMessage === "function") {
      await this.db.createIngestReviewMessage({
        id: "",
        review_id: review.id,
        role: "assistant",
        message_type: "auto_review",
        content: `自动评审转人工：${err.autoReviewNote}`,
        created_at: "",
      });
    }
    this.logReviewEvent(review.id, "", "review_ready", `auto-created review from job ${job.id}`, "success");
    return review.id;
  }

  private async createAutoReviewedAuditRecord(
    job: IngestJob,
    audit: AutoReviewAudit,
    changeSetId: string,
  ): Promise<void> {
    if (
      typeof this.db.createIngestReview !== "function" ||
      typeof this.db.createIngestReviewPlan !== "function"
    ) {
      return;
    }
    const review: IngestReview = {
      id: "",
      session_id: "",
      archive_source_path: job.source_path,
      archive_file_id: job.archive_file_id ?? "",
      status: "succeeded",
      current_plan_version: 1,
      approved_plan_version: 1,
      final_job_id: job.id,
      change_set_id: changeSetId,
      created_at: "",
      updated_at: "",
      deep_organize: false,
      trigger_code: audit.triggerCode,
      trigger_reason: audit.triggerReason,
      source_job_id: job.id,
      review_mode: "auto",
    };
    await this.db.createIngestReview(review);
    if (changeSetId && typeof this.db.setIngestReviewChangeSet === "function") {
      await this.db.setIngestReviewChangeSet(review.id, changeSetId);
    }
    const changes = audit.finalPlan.pages.map((p) => ({
      path: p.path,
      action: p.action,
      rationale: p.reuse_reason || `${p.type}: ${p.title}`,
    }));
    const lines = [
      `# 自动评审通过：${audit.finalPlan.summary || job.source_path}`,
      "",
      `- 触发原因（\`${audit.triggerCode}\`）：${audit.triggerReason}`,
      `- 自动评审裁决：**${audit.decision}** — ${audit.reason}`,
      "",
      ...audit.finalPlan.pages.map(
        (p) => `- **${p.action}** \`${p.path}\` [${p.type}] — ${p.title}${p.reuse_reason ? `（复用理由：${p.reuse_reason}）` : ""}`,
      ),
    ];
    await this.db.createIngestReviewPlan({
      id: "",
      review_id: review.id,
      version: 1,
      plan_markdown: lines.join("\n"),
      plan_json: JSON.stringify({
        summary: audit.finalPlan.summary,
        changes,
        proposed_folders: audit.finalPlan.proposed_folders ?? [],
      }),
      created_at: "",
    });
    if (typeof this.db.createIngestReviewMessage === "function") {
      await this.db.createIngestReviewMessage({
        id: "",
        review_id: review.id,
        role: "assistant",
        message_type: "auto_review",
        content: `自动评审（${audit.decision}）：${audit.reason}`,
        created_at: "",
      });
    }
    this.logReviewEvent(review.id, "", "auto_review_succeeded", `auto-review ${audit.decision} for job ${job.id}`, "success");
  }

  private async loadJobSource(
    job: IngestJob,
    inputTypeOverride?: string,
    reviewArchiveFileId?: string,
  ) {
    const archiveId = (job.archive_file_id || reviewArchiveFileId || "").trim();
    if (archiveId && typeof this.db.getArchiveFile === "function") {
      const archiveFile = await this.db.getArchiveFile(archiveId);
      if (archiveFile) {
        const content = await new ArchiveStorageService(this.db, this.workspace).readFullBytes(archiveFile);
        const kind = (inputTypeOverride ?? job.input_type).trim() || "file";
        return {
          kind: (kind === "review_plan" || kind === "review_apply" ? "session_archive" : kind) as
            | "upload"
            | "text"
            | "conversation"
            | "session_archive",
          canonicalPath: archiveFile.relative_path,
          originalName: archiveFile.filename,
          sourceRef: job.source_ref,
          content,
        };
      }
    }
    return normalizeJobSource(this.workspace, inputTypeOverride ?? job.input_type, job.source_path, job.source_ref);
  }

  private async markJobSucceeded(jobId: string, files: string[]): Promise<void> {
    const summary = `generated ${files.length} wiki page(s)`;
    try {
      await this.db.markIngestJobSucceeded(jobId, summary);
    } catch (error) {
      logger.error({ error, jobId }, "processor: failed to mark job succeeded");
    }
    const updated = await this.db.getIngestJob(jobId);
    if (updated) {
      if (typeof this.db.supersedeFailedJobsBySource === "function") {
        await this.db
          .supersedeFailedJobsBySource(updated.source_path, updated.archive_file_id ?? "", jobId)
          .catch((error) => logger.warn({ error, jobId }, "processor: failed to supersede prior failed jobs"));
      }
      logIngestJob(this.db, updated, "succeeded", "processor");
      this.logSessionArchiveOutcome(updated, "archive_succeeded", "success");
    }
    this.onPagesChanged?.();
  }

  private async recoverStaleJobs(): Promise<void> {
    let ids: string[] = [];
    try {
      ids = await this.db.recoverStaleRunningJobs();
    } catch (error) {
      logger.error({ error }, "ingest processor: recover stale");
      return;
    }
    for (const id of ids) {
      const recorder = await createJobRecorder(this.db, id);
      recorder.record("system", "stale_recovered", "job requeued after heartbeat timeout", {
        threshold_seconds: STALE_HEARTBEAT_SECONDS,
      });
    }
    if (ids.length > 0) {
      notifyHelaEventAsync(this.db, {
        type: "server_error",
        title: `[llmwiki] 恢复 ${ids.length} 个心跳超时任务`,
        content: `检测到心跳超时（>${STALE_HEARTBEAT_SECONDS}s），已重新入队以下任务：\n\n- ${ids.join(", ")}`,
        dedupeKey: `server_error:stale_recovered:${ids.join(",")}`,
      });
    }
  }

  private startHeartbeat(jobId: string): () => void {
    const timer = setInterval(() => {
      void this.db
        .touchIngestJobHeartbeat(jobId, this.runnerId)
        .catch((error) => logger.error({ error, jobId }, "ingest processor: heartbeat"));
    }, 30_000);
    return () => clearInterval(timer);
  }

  private async failJob(
    id: string,
    errorCode: string,
    message: string,
    missingDep: string,
    remediation: string,
  ): Promise<void> {
    await this.db.clearIngestJobLease(id).catch(() => undefined);
    await this.db.updateIngestJobFailure(id, errorCode, message, missingDep, remediation);
    const failed = await this.db.getIngestJob(id);
    if (!failed) return;
    logIngestJob(this.db, failed, "failed", "processor");
    this.logSessionArchiveOutcome(failed, "archive_failed", "failure");
    const isReviewRequired = failed.error_code === "review_required";
    const reviewMatch = /review_id=([a-f0-9-]+)/i.exec(failed.error_message || "") ??
      /\/reviews\/([a-f0-9-]+)/i.exec(failed.remediation || "");
    const reviewId = reviewMatch?.[1] ?? "";
    const summaryLines = [
      `- 任务 ID：\`${failed.id}\``,
      `- 类型：\`${failed.input_type}\``,
      failed.source_path ? `- 来源：\`${failed.source_path}\`` : "",
      failed.error_code ? `- 错误码：\`${failed.error_code}\`` : "",
      failed.error_message ? `- 详情：${failed.error_message}` : "",
      reviewId ? `- 审阅页面：\`/reviews?review=${reviewId}\`` : "",
      failed.remediation ? `- 建议：${failed.remediation}` : "",
    ].filter(Boolean);
    notifyHelaEventAsync(this.db, {
      type: isReviewRequired ? "review_required" : "ingest_failed",
      spaceId: failed.space_id || this.db.spaceId || undefined,
      title: isReviewRequired
        ? `[llmwiki] 摄入转入人工审阅：${failed.source_path || failed.id}`
        : `[llmwiki] 摄入任务失败：${failed.source_path || failed.id}`,
      content: summaryLines.join("\n"),
      dedupeKey: `${isReviewRequired ? "review" : "ingest"}:${failed.id}:${failed.error_code || "failed"}`,
    });
    if (failed.input_type === "rollback") {
      const changeSetId = failed.source_ref;
      record(this.db, {
        level: "error",
        category: "history",
        action: "rollback_failed",
        message: `回滚失败：${changeSetId}`,
        resourceType: "change_set",
        resourceId: changeSetId,
        status: "failure",
        source: "processor",
        details: {
          change_set_id: changeSetId,
          job_id: failed.id,
          error: failed.error_message,
        },
      });
    }
  }

  private logSessionArchiveOutcome(job: IngestJob, action: string, status: string): void {
    if (job.input_type !== "session_archive" || !job.source_ref.startsWith("session:")) return;
    const sessionId = job.source_ref.slice("session:".length);
    const message =
      action === "archive_succeeded"
        ? `会话 ${sessionId} 归档成功`
        : `会话 ${sessionId} 归档失败`;
    logSession(this.db, action, sessionId, message, status, "processor", {
      job_id: job.id,
      error: job.error_message,
    });
  }

  private async preparePipelineForJob(pipeline: Pipeline, job: IngestJob): Promise<boolean> {
    try {
      const runner = await this.resolveRunnerForJob(job);
      pipeline.setIngestRunner(runner);
    } catch (error) {
      await this.failJob(job.id, "llm_config_invalid", errorMessage(error), "", remediationForCode("llm_config_invalid"));
      return false;
    }
    pipeline.setAutoReviewRunner?.(await this.resolveAutoReviewRunner());
    await this.attachMCPRouter(pipeline);
    const [docLang, rulesBundle, resolved] = await Promise.all([
      resolveDocLang(this.db),
      loadWorkspaceRules(this.db),
      resolveEffectiveSpacePolicies(this.db).catch(() => null),
    ]);
    pipeline.setDocLanguage(docLang);
    pipeline.setWorkspaceRules(rulesBundle);
    if (resolved && typeof pipeline.setPolicyHints === "function") {
      pipeline.setPolicyHints({
        structurePolicyMode: resolved.policies.structure_policy_mode,
        ingestReviewMode: resolved.policies.effective_ingest_review_mode,
        redactionTermsCount: resolved.policies.redaction_terms_count,
        mirrorEnabled: resolved.policies.mirror_enabled,
      });
    }
    return true;
  }

  private async preparePipelineForReviewJob(
    pipeline: Pipeline,
    job: IngestJob,
    review: IngestReview,
  ): Promise<boolean> {
    try {
      const runner = await this.resolveRunnerForReview(review);
      pipeline.setIngestRunner(runner);
    } catch (error) {
      await this.failJob(job.id, "llm_config_invalid", errorMessage(error), "", remediationForCode("llm_config_invalid"));
      return false;
    }
    await this.attachMCPRouter(pipeline);
    const [docLang, rulesBundle, resolved] = await Promise.all([
      resolveDocLang(this.db),
      loadWorkspaceRules(this.db),
      resolveEffectiveSpacePolicies(this.db).catch(() => null),
    ]);
    pipeline.setDocLanguage(docLang);
    pipeline.setWorkspaceRules(rulesBundle);
    if (resolved && typeof pipeline.setPolicyHints === "function") {
      pipeline.setPolicyHints({
        structurePolicyMode: resolved.policies.structure_policy_mode,
        ingestReviewMode: resolved.policies.effective_ingest_review_mode,
        redactionTermsCount: resolved.policies.redaction_terms_count,
        mirrorEnabled: resolved.policies.mirror_enabled,
      });
    }
    return true;
  }

  async checkRulesDrift(pipeline: Pipeline, jobId: string): Promise<void> {
    const recorder = pipeline.currentRecorder();
    if (!recorder) return;
    const [rulesBundle, docLang] = await Promise.all([
      loadWorkspaceRules(this.db),
      resolveDocLang(this.db),
    ]);
    const current = computeRulesHash(rulesBundle, docLang);
    const snapshot = await queuedRulesHash(this.db, jobId);
    if (snapshot && snapshot !== current) {
      recorder.record("system", "info", "rules_drift: workspace rules changed since job was queued", {
        rules_hash_snapshot: snapshot,
        rules_hash_current: current,
      });
    }
  }

  private async attachMCPRouter(pipeline: Pipeline): Promise<void> {
    try {
      const raw = await this.db.getConfig("mcp_servers_json");
      const registry = new McpRegistry(raw);
      const router = new McpRouter(registry, {
        recordMCP: (step, phase, message, payload) => {
          pipeline.currentRecorder()?.record(step, phase, message, payload);
        },
      });
      pipeline.setMcpRouter(router);
    } catch {
      pipeline.setMcpRouter(null);
    }
  }

  private async resolveRunnerForJob(job: IngestJob): Promise<IngestRunner> {
    if (job.input_type === "session_archive" && job.source_ref.startsWith("session:")) {
      const session = await this.db.getIngestSession(job.source_ref.slice("session:".length));
      if (session?.llm_instance_id && session.llm_model) {
        return createIngestRunnerFromInstance(this.db, session.llm_instance_id, session.llm_model);
      }
    }
    const { instanceId, model } = await this.resolveJobInstanceAndModel();
    if (instanceId && model) return createIngestRunnerFromInstance(this.db, instanceId, model);
    throw new Error(
      "provider instance and model are not configured; set them in Settings under Provider instances",
    );
  }

  private async resolveRunnerForReview(review: IngestReview): Promise<IngestRunner> {
    if (review.session_id) {
      const session = await this.db.getIngestSession(review.session_id);
      if (session?.llm_instance_id && session.llm_model) {
        return createIngestRunnerFromInstance(this.db, session.llm_instance_id, session.llm_model);
      }
    }
    const { instanceId, model } = await this.resolveJobInstanceAndModel();
    if (instanceId && model) return createIngestRunnerFromInstance(this.db, instanceId, model);
    throw new Error(
      "provider instance and model are not configured; set them in Settings under Provider instances",
    );
  }

  private async resolveAutoReviewRunner(): Promise<IngestRunner | null> {
    try {
      const instanceId = (await this.db.getConfig(CONFIG_AUTO_REVIEW_INSTANCE_ID)).trim();
      const model = (await this.db.getConfig(CONFIG_AUTO_REVIEW_MODEL)).trim();
      if (!instanceId) return null;
      let targetModel = model;
      if (!targetModel && typeof this.db.getProviderInstance === "function") {
        const inst = await this.db.getProviderInstance(instanceId);
        targetModel = inst?.models[0] ?? "";
      }
      if (!targetModel) return null;
      return await createIngestRunnerFromInstance(this.db, instanceId, targetModel);
    } catch {
      return null;
    }
  }

  private async resolveJobInstanceAndModel(): Promise<{ instanceId: string; model: string }> {
    const jobInstanceId = (await this.db.getConfig("job_instance_id")).trim();
    const jobModel = (await this.db.getConfig("job_model")).trim();
    if (jobInstanceId) {
      let model = jobModel;
      if (!model) {
        const inst = await this.db.getProviderInstance(jobInstanceId);
        model = inst?.models[0] ?? "";
      }
      return { instanceId: jobInstanceId, model };
    }
    const lastInstanceId = (await this.db.getConfig("last_instance_id")).trim();
    const lastModel = (await this.db.getConfig("last_model")).trim();
    return { instanceId: lastInstanceId, model: jobModel || lastModel };
  }

  private async finalizeWikiApply(
    jobId: string,
    archivePath: string,
    planJson: string,
    result: ApplyWikiResult,
  ): Promise<void> {
    void archivePath;
    void planJson;
    // Archives are owned by the user/external agents; background wiki apply must not relocate archive files or folders.
    const recorder = new StoreJobRecorder(this.db, jobId, DEFAULT_JOB_EVENTS_MAX_COUNT);
    recorder.record(
      "post_apply",
      "complete",
      `applied ${result.written.length} page(s), deleted ${result.deleted.length}`,
      null,
    );
    await this.maybeScheduleAutoCluster(result.written).catch((err) => {
      logger.warn({ error: err, jobId }, "processor: failed to schedule post-apply auto-cluster");
    });
  }

  private async readAutoClusterMode(): Promise<AutoClusterMode> {
    if (typeof this.db.getConfig !== "function") return DEFAULT_AUTO_CLUSTER_MODE;
    try {
      const raw = (await this.db.getConfig(CONFIG_AUTO_CLUSTER_MODE)).trim().toLowerCase();
      if (raw === "off" || raw === "suggest" || raw === "auto") return raw;
      return DEFAULT_AUTO_CLUSTER_MODE;
    } catch {
      return DEFAULT_AUTO_CLUSTER_MODE;
    }
  }

  private async readPositiveIntConfig(key: string, fallback: number, min = 0): Promise<number> {
    if (typeof this.db.getConfig !== "function") return fallback;
    try {
      const raw = (await this.db.getConfig(key)).trim();
      if (!raw) return fallback;
      const parsed = Number.parseInt(raw, 10);
      return Number.isFinite(parsed) && parsed >= min ? parsed : fallback;
    } catch {
      return fallback;
    }
  }

  private async maybeScheduleAutoCluster(writtenPaths: readonly string[]): Promise<void> {
    if (!writtenPaths || writtenPaths.length === 0) return;
    const mode = await this.readAutoClusterMode();
    if (mode === "off") return;
    if (
      typeof this.db.listDocumentsWithContent !== "function" ||
      typeof this.db.createIngestJob !== "function"
    ) {
      return;
    }

    const candidateFolders = new Set<string>();
    for (const rel of writtenPaths) {
      const folder = folderPathFromWikiRelPath(rel);
      if (!folder || isLegacyOrSystemTopicFolder(folder)) continue;
      if (folder.split("/").length >= WIKI_TOPIC_MAX_DEPTH) continue;
      candidateFolders.add(folder);
    }
    if (candidateFolders.size === 0) return;

    const [minClusterSize, overcrowdedThreshold, debounceSec, docs, folders, docLang] = await Promise.all([
      this.readPositiveIntConfig(CONFIG_AUTO_CLUSTER_MIN_SIZE, DEFAULT_AUTO_CLUSTER_MIN_SIZE, 2),
      this.readPositiveIntConfig(
        CONFIG_AUTO_CLUSTER_OVERCROWDED_THRESHOLD,
        DEFAULT_AUTO_CLUSTER_OVERCROWDED_THRESHOLD,
        5,
      ),
      this.readPositiveIntConfig(CONFIG_AUTO_CLUSTER_DEBOUNCE_SECONDS, DEFAULT_AUTO_CLUSTER_DEBOUNCE_SECONDS, 0),
      this.db.listDocumentsWithContent(),
      typeof this.db.listFolders === "function" ? this.db.listFolders(true).catch(() => []) : Promise.resolve([]),
      resolveEffectiveDocLanguage(this.db),
    ]);

    const hits = detectClusterCandidates(docs, folders, {
      targetFolders: [...candidateFolders],
      minClusterSize,
      overcrowdedThreshold,
      docLang,
    });
    if (hits.length === 0) return;

    let recentRollbacks: Array<{ summary?: string; created_at: string }> = [];
    if (typeof this.db.listChangeSets === "function") {
      const csRes = await this.db
        .listChangeSets({ kinds: ["rollback"], query: "", from: "", to: "", before: "", limit: 20, offset: 0 })
        .catch(() => null);
      recentRollbacks = csRes?.changes ?? [];
    }

    const nowMs = Date.now();
    const runAfter = debounceSec > 0 ? formatUtcTimestamp(new Date(nowMs + debounceSec * 1000)) : "";

    for (const hit of hits) {
      const recentlyRolledBack = recentRollbacks.some(
        (cs) =>
          (cs.summary ?? "").includes(`auto-cluster ${hit.path}`) &&
          nowMs - Date.parse(cs.created_at) < 24 * 60 * 60 * 1000,
      );
      if (recentlyRolledBack) continue;

      const sourceRef = `auto-cluster:${hit.path}`;
      const existing =
        typeof this.db.getIngestJobBySourceRef === "function"
          ? await this.db.getIngestJobBySourceRef(sourceRef, "auto_cluster").catch(() => null)
          : null;

      if (existing?.status === "running") continue;
      if (
        existing?.status === "queued" &&
        typeof this.db.rescheduleQueuedArchiveSyncJob === "function"
      ) {
        await this.db
          .rescheduleQueuedArchiveSyncJob(existing.id, {
            source_path: hit.path,
            source_ref: sourceRef,
            run_after: runAfter,
          })
          .catch(() => undefined);
        continue;
      }

      const job: IngestJob = {
        id: "",
        parent_job_id: "",
        input_type: "auto_cluster",
        source_path: hit.path,
        source_ref: sourceRef,
        status: "queued",
        retries: 0,
        max_retries: 1,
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
      await this.db.createIngestJob(job);
      logIngestJob(this.db, job, "queued", "processor");
    }
  }

  private async resolveOptionalClusterRunner(): Promise<IngestRunner | null> {
    const autoReview = await this.resolveAutoReviewRunner();
    if (autoReview) return autoReview;
    try {
      const { instanceId, model } = await this.resolveJobInstanceAndModel();
      if (instanceId && model) {
        return await createIngestRunnerFromInstance(this.db, instanceId, model);
      }
    } catch {
      // Fall back to deterministic clustering when no LLM is configured
    }
    return null;
  }

  private async processAutoClusterJob(job: IngestJob): Promise<void> {
    const mode = await this.readAutoClusterMode();
    const folder = cleanWikiFolderPath(job.source_path);
    if (!folder || mode === "off") {
      await this.db.markIngestJobSucceeded(job.id, mode === "off" ? "auto_cluster skipped (mode=off)" : "empty folder");
      return;
    }

    if (
      typeof this.db.hasRunningNonClusterIngestJobs === "function" &&
      typeof this.db.deferIngestJob === "function"
    ) {
      const busy = await this.db.hasRunningNonClusterIngestJobs(job.id).catch(() => false);
      if (busy) {
        const runAfter = new Date(Date.now() + 30_000).toISOString().replace("T", " ").slice(0, 19);
        await this.db.deferIngestJob(job.id, runAfter, "deferred: concurrent ingest job running");
        const recorder = await createJobRecorder(this.db, job.id);
        recorder.record("auto_cluster", "deferred", "deferred auto_cluster because another ingest job is running", {
          run_after: runAfter,
        });
        return;
      }
    }

    try {
      const [minClusterSize, docs, folders, folderMeta, docLang, runner, rulesBundle] = await Promise.all([
        this.readPositiveIntConfig(CONFIG_AUTO_CLUSTER_MIN_SIZE, DEFAULT_AUTO_CLUSTER_MIN_SIZE, 2),
        this.db.listDocumentsWithContent(),
        typeof this.db.listFolders === "function" ? this.db.listFolders(true).catch(() => []) : Promise.resolve([]),
        typeof this.db.getFolder === "function" ? this.db.getFolder(folder).catch(() => null) : Promise.resolve(null),
        resolveEffectiveDocLanguage(this.db),
        this.resolveOptionalClusterRunner(),
        loadWorkspaceRules(this.db).catch(() => ({
          globalRules: "",
          purpose: "",
          rules: "",
          stepAppends: {},
          supplement: "",
        })),
      ]);

      const plan = await buildSemanticClusterPlan(docs, folder, {
        runner,
        existingSubfolders: folders,
        folderMeta,
        minClusterSize,
        docLang,
        mode: "auto",
        globalRules: rulesBundle.globalRules,
        spacePurpose: rulesBundle.purpose,
        spaceRules: [rulesBundle.rules, rulesBundle.supplement].filter((s) => s.trim()).join("\n\n"),
      });

      if (plan.clusters.length === 0 || plan.entries.length === 0) {
        const msg = `no clusters meeting min_size=${minClusterSize} under ${folder}`;
        await this.db.markIngestJobSucceeded(job.id, msg);
        const updated = await this.db.getIngestJob(job.id).catch(() => null);
        if (updated) logIngestJob(this.db, updated, "succeeded", "processor");
        return;
      }

      if (mode === "suggest") {
        if (
          typeof this.db.createIngestReview !== "function" ||
          typeof this.db.createIngestReviewPlan !== "function"
        ) {
          await this.db.markIngestJobSucceeded(job.id, "suggest mode unavailable (review store missing)");
          return;
        }
        const review: IngestReview = {
          id: "",
          session_id: "",
          archive_source_path: `wiki/${folder}`,
          status: "ready_for_review",
          current_plan_version: 1,
          approved_plan_version: 0,
          created_at: "",
          updated_at: "",
          deep_organize: true,
          trigger_code: "auto_cluster",
          trigger_reason: `目录 wiki/${folder}/ 检测到 ${plan.clusters.length} 个可聚类专题（${plan.entries.length} 页）`,
          source_job_id: job.id,
          review_mode: "manual",
        };
        await this.db.createIngestReview(review);
        const changes = plan.entries.map((e) => ({
          path: e.new_path,
          action: "move" as const,
          from_path: e.old_path,
          to_path: e.new_path,
          rationale: e.rationale,
        }));
        const mdLines = [
          `# 自动聚类建议：\`wiki/${folder}/\``,
          "",
          `检测模式：${plan.mode === "llm" ? "LLM 语义聚类" : "确定性规则聚类"}；共 ${plan.clusters.length} 个子目录、${plan.entries.length} 页待归类。`,
          "",
          ...plan.clusters.map((c) => `- **\`wiki/${c.path}/\` (${c.display_name})**：${c.description}`),
        ];
        await this.db.createIngestReviewPlan({
          id: "",
          review_id: review.id,
          version: 1,
          plan_markdown: mdLines.join("\n"),
          plan_json: JSON.stringify({
            summary: `自动聚类建议：wiki/${folder}/ → ${plan.clusters.length} 个子目录`,
            proposed_folders: plan.clusters.map((c) => ({
              path: c.path,
              display_name: c.display_name,
              description: c.description,
            })),
            changes,
          }),
          created_at: "",
        });
        const summary = `created cluster review ${review.id} (${plan.clusters.length} clusters, ${plan.entries.length} pages)`;
        await this.db.markIngestJobSucceeded(job.id, summary);
        const updated = await this.db.getIngestJob(job.id).catch(() => null);
        if (updated) logIngestJob(this.db, updated, "succeeded", "processor");
        return;
      }

      const applied = await applyAutoClusterPlan(this.db, {
        folder,
        clusters: plan.clusters,
        moves: plan.entries.map((e) => ({
          id: e.document_id,
          target_folder: folderPathFromWikiRelPath(e.new_path),
          filename: path.posix.basename(e.new_path),
        })),
        dry_run: false,
        change_set_kind: "ingest",
        summary: `auto-cluster ${folder}: ${plan.clusters.length} subgroup(s), ${plan.entries.length} page(s)`,
        actor: "processor",
      });

      record(this.db, {
        level: "info",
        category: "organize",
        action: "auto_cluster",
        message: `自动聚类 ${folder}：新建 ${applied.created_folders.length} 个子目录，移动 ${applied.moved_count} 个页面`,
        resourceType: "folder",
        resourceId: folder,
        source: "processor",
        details: {
          job_id: job.id,
          mode: plan.mode,
          change_set_id: applied.change_set_id,
          created_folders: applied.created_folders,
          moved_count: applied.moved_count,
        },
      });

      const summary = `auto-clustered ${folder}: created ${applied.created_folders.length} folder(s), moved ${applied.moved_count} page(s) (change_set=${applied.change_set_id})`;
      if (applied.moved_count > 0) {
        this.onPagesChanged?.();
      }
      await this.db.markIngestJobSucceeded(job.id, summary);
      const updated = await this.db.getIngestJob(job.id).catch(() => null);
      if (updated) logIngestJob(this.db, updated, "succeeded", "processor");
    } catch (error) {
      await this.failJob(job.id, "auto_cluster_failed", errorMessage(error), "", "");
    }
  }

  private async processRollbackJob(job: IngestJob): Promise<void> {
    const changeSetId = job.source_ref;
    if (!changeSetId) {
      await this.failJob(job.id, "rollback_context_missing", "no change set specified for rollback", "", "");
      return;
    }
    const target = await this.db.getChangeSet(changeSetId);
    if (!target) {
      await this.failJob(job.id, "rollback_context_missing", `change set ${changeSetId} not found`, "", "");
      return;
    }
    let rollback;
    try {
      rollback = await this.db.undoChangeSet(changeSetId, "rollback");
    } catch (error) {
      await this.failJob(job.id, "rollback_failed", `rollback failed: ${errorMessage(error)}`, "", "");
      return;
    }
    try {
      await rebuildReferencesForChangeSet(this.db, rollback.id);
    } catch (error) {
      await this.failJob(job.id, "rollback_failed", `rebuild index after rollback: ${errorMessage(error)}`, "", "");
      return;
    }
    this.onPagesChanged?.();
    const summary = `rolled back change set ${changeSetId} (${rollback.page_count} page(s))`;
    await this.db.markIngestJobSucceeded(job.id, summary);
    const updated = await this.db.getIngestJob(job.id);
    if (updated) logIngestJob(this.db, updated, "succeeded", "processor");
    record(this.db, {
      level: "info",
      category: "history",
      action: "rollback_succeeded",
      message: `回滚成功：${changeSetId}`,
      resourceType: "change_set",
      resourceId: changeSetId,
      status: "success",
      source: "processor",
      details: {
        change_set_id: changeSetId,
        rollback_set_id: rollback.id,
        job_id: job.id,
        pages: rollback.page_count,
      },
    });
  }

  private async processArchiveDeleteJob(job: IngestJob): Promise<void> {
    const archiveRecord = job.archive_file_id
      ? await this.db.getArchiveFile(job.archive_file_id).catch(() => null)
      : null;
    if (!archiveRecord) {
      await this.db.markIngestJobSucceeded(job.id, "archive already removed");
      const updated = await this.db.getIngestJob(job.id).catch(() => null);
      if (updated) logIngestJob(this.db, updated, "succeeded", "processor");
      return;
    }

    const linkedDocs =
      typeof this.db.listArchiveFileDocuments === "function"
        ? await this.db.listArchiveFileDocuments(archiveRecord.id).catch(() => [])
        : [];
    const archivedPaths: string[] = [];
    const stalePaths: string[] = [];
    const chunkConfig = linkedDocs.length > 0 ? await loadChunkConfig(this.db) : undefined;

    for (const linked of linkedDocs) {
      const doc = await this.db.getDocument(linked.document_id).catch(() => null);
      if (!doc || doc.deleted_at || doc.archived_at) continue;

      const otherSources =
        typeof this.db.listDocumentArchiveSources === "function"
          ? (await this.db.listDocumentArchiveSources(doc.id).catch(() => [])).filter(
              (s) => s.id !== archiveRecord.id,
            )
          : [];

      let hasManualRevision = false;
      if (
        typeof this.db.listPageRevisions === "function" &&
        typeof this.db.getChangeSet === "function"
      ) {
        const revisions = await this.db.listPageRevisions(doc.relative_path, 20).catch(() => []);
        const seenCs = new Set<string>();
        for (const rev of revisions) {
          if (!rev.change_set_id || seenCs.has(rev.change_set_id)) continue;
          seenCs.add(rev.change_set_id);
          const cs = await this.db.getChangeSet(rev.change_set_id).catch(() => null);
          if (cs?.kind === "manual") {
            hasManualRevision = true;
            break;
          }
        }
      }

      if (otherSources.length === 0 && !hasManualRevision) {
        const archived = buildArchivedDocument(doc, {
          reason: `源档案已删除：${archiveRecord.relative_path}`,
        });
        await this.db.applyChangeSet(
          {
            id: randomUUID(),
            kind: "ingest",
            summary: `archive_delete: 归档唯一来源已删除页面 ${doc.relative_path}`,
            page_count: 1,
            created_at: "",
            archive_file_id: archiveRecord.id,
          },
          [
            {
              relative_path: archived.relative_path,
              document: archived,
              operation: "archive",
              chunks: buildPageChunks(archived.id, archived.content, chunkConfig),
              refs: [],
            },
          ],
        );
        archivedPaths.push(doc.relative_path);
      } else {
        if (typeof this.db.unlinkDocumentArchiveSource === "function") {
          await this.db.unlinkDocumentArchiveSource(doc.id, archiveRecord.id).catch(() => false);
        }
        const staleContent = upsertFrontmatterFields(doc.content ?? "", { status: "stale" });
        const staleDoc = {
          ...doc,
          content: staleContent,
          page_status: "stale",
          stale_since: formatUtcTimestamp(new Date()),
        };
        await this.db.applyChangeSet(
          {
            id: randomUUID(),
            kind: "ingest",
            summary: `archive_delete: 标记关联页面 stale（${archiveRecord.relative_path} 已删除，保留多来源或人工修订）`,
            page_count: 1,
            created_at: "",
            archive_file_id: archiveRecord.id,
          },
          [
            {
              relative_path: doc.relative_path,
              document: staleDoc,
              operation: "update",
              chunks: buildPageChunks(staleDoc.id, staleDoc.content, chunkConfig),
              refs: [],
            },
          ],
        );
        if (typeof this.db.propagateStaleness === "function") {
          await this.db.propagateStaleness(doc.id).catch(() => undefined);
        }
        stalePaths.push(doc.relative_path);
      }
    }

    if (typeof this.db.deleteArchiveFile === "function") {
      await new ArchiveStorageService(this.db, this.workspace).deleteFile(archiveRecord.id).catch(() => null);
    }

    if (archivedPaths.length > 0 || stalePaths.length > 0) {
      this.onPagesChanged?.();
    }
    const summary = `archive_delete completed: archived ${archivedPaths.length}, stale ${stalePaths.length}, purged ${archiveRecord.relative_path}`;
    await this.db.markIngestJobSucceeded(job.id, summary);
    const updated = await this.db.getIngestJob(job.id).catch(() => null);
    if (updated) logIngestJob(this.db, updated, "succeeded", "processor");
  }

  private async processReviewPlanJob(pipeline: Pipeline, job: IngestJob): Promise<void> {
    const reviewId = parseReviewIdFromRef(job.source_ref);
    if (!reviewId) {
      await this.failJob(job.id, "pipeline_error", "invalid review source_ref", "", "");
      return;
    }
    const review = await this.db.getIngestReview(reviewId);
    if (!review) {
      await this.failJob(job.id, "pipeline_error", "review not found", "", "");
      return;
    }
    if (!(await this.preparePipelineForReviewJob(pipeline, job, review))) return;
    pipeline.setMcpRouter(null);
    await this.checkRulesDrift(pipeline, job.id);

    let normalized;
    try {
      normalized = await this.loadJobSource(job, "session_archive", review.archive_file_id);
    } catch (error) {
      await this.failReviewPlanFailed(reviewId, job.id, "normalize_failed", error);
      return;
    }

    let feedback = await this.collectReviewFeedback(reviewId);
    if (review.current_plan_version > 0 && typeof this.db.getIngestReviewPlan === "function") {
      const prevPlan = await this.db.getIngestReviewPlan(reviewId, review.current_plan_version).catch(() => null);
      if (prevPlan?.plan_json) {
        try {
          const parsed = JSON.parse(prevPlan.plan_json) as { proposed_folders?: unknown };
          if (Array.isArray(parsed.proposed_folders) && parsed.proposed_folders.length > 0) {
            const hint = `上一版计划包含以下提议新建目录，如仍需新建请在本次 JSON 的 proposed_folders 中保留或修订：\n${JSON.stringify(parsed.proposed_folders)}`;
            feedback = feedback ? `${feedback}\n\n${hint}` : hint;
          }
        } catch {
          // ignore malformed prev plan
        }
      }
    }
    if (review.deep_organize) {
      const deep = await this.collectDeepOrganizeContext();
      if (deep) feedback = `${feedback}\n\n${deep}`;
    }

    let plan;
    try {
      plan = await pipeline.planOnly(normalized, feedback);
    } catch (error) {
      await this.failReviewPlanFailed(reviewId, job.id, classifyPipelineError(error), error);
      return;
    }

    try {
      const version = await this.db.nextIngestReviewPlanVersion(reviewId);
      await this.db.createIngestReviewPlan({
        id: "",
        review_id: reviewId,
        version,
        plan_markdown: plan.planMarkdown,
        plan_json: plan.planJson,
        created_at: "",
      });
      await this.db.setIngestReviewPlanVersion(reviewId, version);
      await this.db.createIngestReviewMessage({
        id: "",
        review_id: reviewId,
        role: "assistant",
        message_type: "plan_summary",
        content: `Plan v${version} ready for review.`,
        created_at: "",
      });
      if (review.status === "revising" || review.status === "failed" || review.status === "planning") {
        await this.db.updateIngestReviewStatus(reviewId, "ready_for_review");
      }
      this.logReviewEvent(reviewId, review.session_id, "review_ready", "plan ready for review", "success");
      await this.db.markIngestJobSucceeded(job.id, `plan v${version} generated`);
    } catch (error) {
      await this.failReviewPlanFailed(reviewId, job.id, "pipeline_error", error);
    }
  }

  private async processReviewApplyJob(pipeline: Pipeline, job: IngestJob): Promise<void> {
    const reviewId = parseReviewIdFromRef(job.source_ref);
    if (!reviewId) {
      await this.failJob(job.id, "pipeline_error", "invalid review source_ref", "", "");
      return;
    }
    const review = await this.db.getIngestReview(reviewId);
    if (!review) {
      await this.failJob(job.id, "pipeline_error", "review not found", "", "");
      return;
    }
    if (review.approved_plan_version <= 0) {
      await this.failReviewApplyFailed(reviewId, job.id, "pipeline_error", new Error("no approved plan version"));
      return;
    }

    await this.db.updateIngestReviewStatus(reviewId, "applying");
    this.logReviewEvent(reviewId, review.session_id, "review_applying", "apply started", "pending");

    if (!(await this.preparePipelineForReviewJob(pipeline, job, review))) return;
    pipeline.setMcpRouter(null);
    await this.checkRulesDrift(pipeline, job.id);

    const plan = await this.db.getIngestReviewPlan(reviewId, review.approved_plan_version);
    if (!plan) {
      await this.failReviewApplyFailed(reviewId, job.id, "pipeline_error", new Error("approved plan not found"));
      return;
    }
    let normalized;
    try {
      normalized = await this.loadJobSource(job, "session_archive", review.archive_file_id);
    } catch (error) {
      await this.failReviewApplyFailed(reviewId, job.id, "normalize_failed", error);
      return;
    }

    const archiveFileId = job.archive_file_id || review.archive_file_id || "";
    pipeline.setChangeSetMeta(
      "review_apply",
      job.id,
      reviewId,
      path.basename(normalized.canonicalPath),
      new TextDecoder().decode(normalized.content),
      archiveFileId,
    );

    let result;
    try {
      await ensureApprovedPlanFolders(this.db, plan.plan_json, pipeline.currentRecorder());
      result = await pipeline.applyFromPlan(normalized, plan.plan_json);
    } catch (error) {
      await this.failReviewApplyFailed(reviewId, job.id, classifyPipelineError(error), error);
      return;
    }
    if (result.written.length === 0 && result.deleted.length === 0) {
      await this.failReviewApplyFailed(reviewId, job.id, "no_wiki_files_written", new NoWikiFilesWrittenError());
      return;
    }

    await this.finalizeWikiApply(job.id, job.source_path, plan.plan_json, result);
    await this.db.setIngestReviewFinalJob(reviewId, job.id);
    const changeSetId = pipeline.lastChangeSetId();
    if (changeSetId) await this.db.setIngestReviewChangeSet(reviewId, changeSetId);

    const summary = `applied ${result.written.length} wiki page(s) from approved plan v${review.approved_plan_version}`;
    await this.markArchiveSyncSucceeded(archiveFileId, undefined, job.id);
    await this.db.markIngestJobSucceeded(job.id, summary);
    this.onPagesChanged?.();
    if (typeof this.db.supersedeFailedJobsBySource === "function") {
      await this.db
        .supersedeFailedJobsBySource(
          job.source_path || normalized.canonicalPath,
          archiveFileId,
          job.id,
          `superseded by approved review ${reviewId} (job ${job.id})`,
        )
        .catch((error) => logger.warn({ error, jobId: job.id, reviewId }, "processor: failed to supersede prior review jobs"));
    }
    await this.db.updateIngestReviewStatus(reviewId, "succeeded");
    this.logReviewEvent(reviewId, review.session_id, "review_succeeded", summary, "success");
    if (review.session_id) {
      logSession(
        this.db,
        "archive_succeeded",
        review.session_id,
        `会话 ${review.session_id} 归档审核执行成功`,
        "success",
        "processor",
        { job_id: job.id, review_id: reviewId },
      );
    }
  }

  private async collectReviewFeedback(reviewId: string): Promise<string> {
    const messages = await this.db.listIngestReviewMessages(reviewId);
    const feedback: string[] = [];
    for (const message of messages) {
      if (message.message_type === "feedback" && message.role === "user" && message.content.trim()) {
        feedback.push(message.content);
      }
    }
    return formatFeedbackForPlan(feedback);
  }

  private async collectDeepOrganizeContext(): Promise<string> {
    const docs =
      typeof this.db.listDocumentsWithContent === "function"
        ? await this.db.listDocumentsWithContent()
        : await this.db.listDocuments();
    const wikiDocs = docs.filter((doc) => doc.source_kind === "wiki");
    if (wikiDocs.length === 0) return "";
    const similarPairs = await findSimilarWikiPairs(this.db, { wikiDocs });
    if (similarPairs.length === 0) return "";
    const pairs = similarPairs.map((pair) => {
      const label = pair.method === "vector" ? "语义相似度" : "重叠度";
      return `- ${pair.pathA} ⟷ ${pair.pathB} (${label}: ${pair.score.toFixed(2)})`;
    });
    return `## 深度整理：检测到 ${pairs.length} 对内容相似页面\n\n${pairs.join("\n")}\n\n请在计划中考虑合并这些相似页面，使用 merge action 并填写 source_paths 和 to_path。`;
  }

  private async failReviewPlanFailed(reviewId: string, jobId: string, code: string, error: unknown): Promise<void> {
    await this.db.updateIngestReviewStatus(reviewId, "failed");
    const review = await this.db.getIngestReview(reviewId);
    if (review) this.logReviewEvent(reviewId, review.session_id, "review_plan_failed", errorMessage(error), "failure");
    await this.failJob(jobId, code, errorMessage(error), "", remediationForCode(code));
  }

  private async failReviewApplyFailed(reviewId: string, jobId: string, code: string, error: unknown): Promise<void> {
    await this.db.updateIngestReviewStatus(reviewId, "failed");
    const review = await this.db.getIngestReview(reviewId);
    if (review) {
      if (review.archive_file_id) {
        await this.markArchiveSyncFailed(review.archive_file_id, jobId);
      }
      this.logReviewEvent(reviewId, review.session_id, "review_apply_failed", errorMessage(error), "failure");
      if (review.session_id) {
        logSession(
          this.db,
          "archive_failed",
          review.session_id,
          `会话 ${review.session_id} 归档审核执行失败`,
          "failure",
          "processor",
          { job_id: jobId, review_id: reviewId, error: errorMessage(error) },
        );
      }
    }
    await this.failJob(jobId, code, errorMessage(error), "", remediationForCode(code));
  }

  private async markArchiveSyncSucceeded(archiveFileId: string, knownSha256: string | undefined, jobId: string): Promise<void> {
    if (!archiveFileId || typeof this.db.updateArchiveFileSyncState !== "function") return;
    let sha = knownSha256;
    if (!sha && typeof this.db.getArchiveFile === "function") {
      const af = await this.db.getArchiveFile(archiveFileId).catch(() => null);
      sha = af?.sha256;
    }
    await this.db
      .updateArchiveFileSyncState(archiveFileId, {
        sync_status: "synced",
        ...(sha ? { ingested_sha256: sha } : {}),
        last_synced_at: new Date().toISOString().replace("T", " ").slice(0, 19),
        last_review_id: "",
        ingest_job_id: jobId,
      })
      .catch(() => undefined);
  }

  private async markArchiveSyncReviewPending(archiveFileId: string, reviewId: string, jobId: string): Promise<void> {
    if (!archiveFileId || typeof this.db.updateArchiveFileSyncState !== "function") return;
    await this.db
      .updateArchiveFileSyncState(archiveFileId, {
        sync_status: "review_pending",
        last_review_id: reviewId,
        ingest_job_id: jobId,
      })
      .catch(() => undefined);
  }

  private async markArchiveSyncFailed(archiveFileId: string, jobId: string): Promise<void> {
    if (!archiveFileId || typeof this.db.updateArchiveFileSyncState !== "function") return;
    await this.db
      .updateArchiveFileSyncState(archiveFileId, {
        sync_status: "failed",
        ingest_job_id: jobId,
      })
      .catch(() => undefined);
  }

  private logReviewEvent(
    reviewId: string,
    sessionId: string,
    action: string,
    message: string,
    status: string,
  ): void {
    const details: Record<string, unknown> = { review_id: reviewId };
    if (sessionId) details.session_id = sessionId;
    record(this.db, {
      level: "info",
      category: "ingest",
      action,
      message,
      resourceType: "review",
      resourceId: reviewId,
      status,
      source: "processor",
      details,
    });
  }
}

export async function enqueueReviewPlanJob(
  db: Store,
  workspace: string,
  review: IngestReview,
): Promise<IngestJob> {
  const job: IngestJob = {
    id: "",
    parent_job_id: "",
    input_type: "review_plan",
    source_path: review.archive_source_path,
    source_ref: reviewSourceRef(review.id),
    archive_file_id: review.archive_file_id ?? "",
    status: "queued",
    retries: 0,
    max_retries: 3,
    error: "",
    error_code: "",
    error_message: "",
    missing_dependency: "",
    remediation: "",
    result_summary: "",
    created_at: "",
    updated_at: "",
  };
  await db.createIngestJob(job);
  await recordRulesSnapshot(db, job.id, workspace);
  logIngestJob(db, job, "queued", "api");
  return job;
}

export async function enqueueReviewApplyJob(
  db: Store,
  workspace: string,
  review: IngestReview,
): Promise<IngestJob> {
  const job: IngestJob = {
    id: "",
    parent_job_id: "",
    input_type: "review_apply",
    source_path: review.archive_source_path,
    source_ref: reviewSourceRef(review.id),
    archive_file_id: review.archive_file_id ?? "",
    status: "queued",
    retries: 0,
    max_retries: 3,
    error: "",
    error_code: "",
    error_message: "",
    missing_dependency: "",
    remediation: "",
    result_summary: "",
    created_at: "",
    updated_at: "",
  };
  await db.createIngestJob(job);
  await recordRulesSnapshot(db, job.id, workspace);
  logIngestJob(db, job, "queued", "api");
  return job;
}

export async function recordRulesSnapshot(db: Store, jobId: string, _workspace: string): Promise<void> {
  if (!jobId) return;
  const [rulesBundle, docLang] = await Promise.all([
    loadWorkspaceRules(db),
    resolveDocLang(db),
  ]);
  const hash = computeRulesHash(rulesBundle, docLang);
  let maxCount = DEFAULT_JOB_EVENTS_MAX_COUNT;
  try {
    const raw = await db.getConfig("ingest_job_events_max_count");
    if (raw) {
      const parsed = Number.parseInt(raw, 10);
      if (Number.isFinite(parsed)) maxCount = parsed;
    }
  } catch {
    maxCount = DEFAULT_JOB_EVENTS_MAX_COUNT;
  }
  await db.insertIngestJobEvent(jobId, "system", "queued", "rules snapshot", { rules_hash: hash }, maxCount);
}

async function queuedRulesHash(db: Store, jobId: string): Promise<string> {
  const events = await db.listIngestJobEvents(jobId, 50);
  for (const event of events) {
    if (event.step !== "system" || event.phase !== "queued" || !event.payload) continue;
    try {
      const payload = JSON.parse(event.payload) as { rules_hash?: string };
      if (payload.rules_hash) return payload.rules_hash;
    } catch {
      // ignore malformed payloads
    }
  }
  return "";
}

export async function resolveDocLang(db: Store): Promise<string> {
  return resolveEffectiveDocLanguage(db);
}

export function classifyPipelineError(error: unknown): string {
  if (!error) return "";
  if (error instanceof PagePlanReviewRequiredError) return "review_required";
  if (error instanceof CanonicalPageConflictError) return "canonical_duplicate";
  if (error instanceof GenerationPlanMismatchError) return "generation_plan_mismatch";
  const message = errorMessage(error);
  if (message.includes("analysis is empty") || message.includes("page plan")) return "invalid_page_plan";
  if (
    message.includes("unsupported protocol scheme") ||
    message.includes("base URL is not configured") ||
    message.includes("provider base URL")
  ) {
    return "llm_config_invalid";
  }
  if (message.includes("API key") || message.includes("unauthorized") || message.includes("401")) {
    return "llm_auth_failed";
  }
  if (message.includes("quota") || message.includes("429") || message.includes("rate limit")) {
    return "llm_rate_limited";
  }
  if (message.includes("timeout") || message.includes("deadline exceeded")) return "llm_timeout";
  if (message.includes("unsupported format") || message.includes("unsupported file")) return "unsupported_format";
  if (message.includes("analysis:") || message.includes("analysis tool loop") || message.includes("analyze")) {
    return "analysis_failed";
  }
  if (message.includes("generation:") || message.includes("generate")) return "generation_failed";
  if (error instanceof NoWikiFilesWrittenError || message.includes("no wiki files written")) {
    return "no_wiki_files_written";
  }
  return "pipeline_error";
}

export function remediationForCode(code: string): string {
  switch (code) {
    case "review_required":
      return "create a reviewed ingest session, confirm each page's reuse_reason, then apply the approved plan";
    case "canonical_duplicate":
      return "update the existing canonical page identified in the error instead of creating another path";
    case "invalid_page_plan":
      return "retry analysis with a non-empty structured page plan; generation/apply was not attempted";
    case "generation_plan_mismatch":
      return "generation output drifted from the verified page plan (missing frontmatter or wrong path/type/title); inspect generation events or retry the job";
    case "llm_config_invalid":
      return "configure Provider and base URL in Settings (Provider instances)";
    case "llm_auth_failed":
      return "check your API key in Settings";
    case "llm_rate_limited":
      return "wait a moment and retry, or reduce batch size";
    case "llm_timeout":
      return "the LLM request timed out; try again or use a smaller input";
    case "unsupported_format":
      return "convert the file to a supported format before uploading";
    case "analysis_failed":
    case "generation_failed":
      return "the LLM pipeline encountered an error; check the job error message and server logs";
    case "no_wiki_files_written":
      return "the model produced FILE blocks but none were written; replan or check job logs for invalid paths";
    default:
      return "";
  }
}

export { formatFeedbackForPlan };

function parseJobHints(raw: string | undefined): IngestJobHints | null {
  if (!raw || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as IngestJobHints;
  } catch {
    return null;
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
