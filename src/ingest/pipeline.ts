import { readFile } from "node:fs/promises";
import path from "node:path";
import type { IngestRunner } from "../harness/ingest_runner.js";
import type { TurnPurpose } from "../llm/model_limits.js";
import type { ToolLoopConfig } from "../llm/types.js";
import type { McpRouter } from "../mcp/router.js";
import type { Store } from "../store/interfaces.js";
import {
  DEFAULT_SPACE_ID,
  type ArchiveLinkedDocument,
  type ArchiveNodeMetadata,
  type IngestJobHints,
} from "../store/types.js";
import {
  assertCanonicalWikiWritePath,
  isDomainOpenForAutoFolder,
  resolveSpaceIngestPolicy,
} from "../engine/placement_policy.js";
import { resolveEffectiveSpacePolicies, type PromptPolicyHints } from "../engine/system_contract.js";
import { folderPathFromWikiRelPath } from "../engine/wiki_org.js";
import { formatFolderTreeForPrompt } from "../mcp/diagnostic_tools.js";
import { runAutoReview } from "./auto_reviewer.js";
import { IngestCache } from "./cache.js";
import { ContextResolver, formatRelatedMirrorSection } from "./context.js";
import { applyBlocksToStore, type PreMergedPage } from "./dbapply.js";
import { NoWikiFilesWrittenError, normalizeWikiFileBlocks, normalizeWikiFilePath, parseFileBlocks, parseFileBlocksWithContent } from "./fileblocks.js";
import { PageLockManager, withPageLocks } from "./lock.js";
import { mergeWikiPageContent } from "./merge.js";
import { normalizeUpload } from "./normalize.js";
import {
  GenerationPlanMismatchError,
  assertBlocksMatchApprovedPlan,
  assertGenerationMatchesPagePlan,
  detectPagePlanThresholdIssue,
  ensureApprovedPlanFolders,
  ensureProposedFolders,
  parseAnalysisPagePlan,
  validateAnalysisPagePlanAgainstStore,
  type AnalysisPagePlan,
  type PagePlanProposedFolder,
  type ReviewTriggerCode,
} from "./page_plan.js";
import { composeSystemPrompt, computeRulesHash } from "./prompts.js";
import { formatFeedbackForPlan, parsePlanActions, parsePlanResult, sourcePathsToDelete } from "./review.js";
import {
  formatReferencedPagesForAnalysis,
  parseReferencedWikiPagesFromArchive,
  parseSessionModeFromArchive,
} from "./session_store.js";
import { PipelineMcpExecutor, PipelineToolExecutor } from "./tools.js";
import type {
  ApplyWikiBlocksOptions,
  ApplyWikiResult,
  JobRecorder,
  MergeContext,
  NormalizedSource,
  PlanResult,
  PromptContext,
  PromptStep,
  WikiRefInput,
} from "./types.js";

const EMPTY_MERGE: MergeContext = { runner: null, docLang: "zh", recorder: null };

export interface AutoReviewAudit {
  triggerCode: ReviewTriggerCode;
  triggerReason: string;
  decision: "approve" | "revise";
  reason: string;
  finalPlan: AnalysisPagePlan;
}

export interface ArchiveSyncContext {
  eventType: string;
  archiveFileId: string;
  relativePath: string;
  tags?: string[];
  metadata?: ArchiveNodeMetadata;
  linkedDocuments?: ArchiveLinkedDocument[];
}

function buildArchiveContextPrompt(ctx: ArchiveSyncContext | null, docLang = "zh"): string {
  if (!ctx) return "";
  const isEn = docLang === "en";
  const sections: string[] = [];
  const hints: string[] = [];
  if (ctx.metadata?.wiki_folder_hint) {
    hints.push(
      isEn
        ? `- Suggested knowledge-domain folder: \`wiki/${ctx.metadata.wiki_folder_hint}/\` (prefer if valid)`
        : `- 建议目标知识域目录：\`wiki/${ctx.metadata.wiki_folder_hint}/\`（若合规请优先使用）`,
    );
  }
  if (ctx.metadata?.page_type_hint) {
    hints.push(
      isEn
        ? `- Suggested page type (\`type\`): \`${ctx.metadata.page_type_hint}\``
        : `- 建议页面类型（\`type\`）：\`${ctx.metadata.page_type_hint}\``,
    );
  }
  if (ctx.tags && ctx.tags.length > 0) {
    hints.push(isEn ? `- Archive tags: ${ctx.tags.join(", ")}` : `- 档案标签：${ctx.tags.join(", ")}`);
  }
  if (hints.length > 0) {
    sections.push(
      `${isEn ? "## Archive Metadata Hints" : "## 档案节点元信息提示"}\n\n${hints.join("\n")}`,
    );
  }
  if (ctx.eventType === "archive_update" && ctx.linkedDocuments && ctx.linkedDocuments.length > 0) {
    const docLines = ctx.linkedDocuments.map(
      (d) => `- \`${d.relative_path}\` (document_id: \`${d.document_id}\`, title: ${d.title || "-"})`,
    );
    sections.push(
      isEn
        ? `## Archive Sync Context (Linked Wiki Pages)\n\n` +
            `This archive is already linked to the following wiki pages. Prefer \`action: "update"\` (with \`document_id\`) to incrementally merge new facts and preserve unrelated manual edits:\n` +
            docLines.join("\n")
        : `## 档案更新同步上下文（既有已关联 Wiki 页面）\n\n` +
            `该档案已关联以下 Wiki 页面，请优先在计划中使用 \`action: "update"\`（填写对应 \`document_id\`）增量融合新事实并保留无关人工修订，避免重复新建同类页面：\n` +
            docLines.join("\n"),
    );
  }
  return sections.join("\n\n");
}

function formatIngestHintsPrompt(hints: IngestJobHints | null, docLang = "zh"): string {
  if (!hints) return "";
  const isEn = docLang === "en";
  const lines: string[] = [];
  const folder = (hints.target_folder ?? "").trim().replace(/^\/+/, "").replace(/^wiki\//, "").replace(/\/+$/, "");
  if (folder) {
    lines.push(
      isEn
        ? `- Suggested target folder: \`wiki/${folder}/\` (prefer if valid)`
        : `- 建议目标目录：\`wiki/${folder}/\`（若合规请优先使用）`,
    );
  }
  if (hints.page_type?.trim()) {
    lines.push(
      isEn
        ? `- Suggested page type (\`type\`): \`${hints.page_type.trim().toLowerCase()}\``
        : `- 建议页面类型（\`type\`）：\`${hints.page_type.trim().toLowerCase()}\``,
    );
  }
  if (hints.experience_kind?.trim()) {
    lines.push(
      isEn
        ? `- Suggested experience kind (\`kind\`): \`${hints.experience_kind.trim().toLowerCase()}\``
        : `- 建议经验分类（\`kind\`）：\`${hints.experience_kind.trim().toLowerCase()}\``,
    );
  }
  if (hints.tags && hints.tags.length > 0) {
    lines.push(isEn ? `- Suggested tags (\`tags\`): ${hints.tags.join(", ")}` : `- 建议标签（\`tags\`）：${hints.tags.join(", ")}`);
  }
  if (hints.symptoms && hints.symptoms.length > 0) {
    lines.push(
      isEn
        ? `- Suggested symptoms (\`symptoms\`): ${hints.symptoms.join(", ")}`
        : `- 建议症状关键词（\`symptoms\`）：${hints.symptoms.join(", ")}`,
    );
  }
  if (lines.length === 0) return "";
  return `${
    isEn
      ? "## Caller Hints (advisory only; must still obey folder & format rules)"
      : "## 写入提示（Caller Hints，仅作优先参考，仍需遵守目录与格式规则）"
  }\n\n${lines.join("\n")}`;
}

export class Pipeline {
  private db: Store | null;
  private runner: IngestRunner | null;
  private autoReviewRunner: IngestRunner | null = null;
  private lastAutoReviewAudit: AutoReviewAudit | null = null;
  private archiveContext: ArchiveSyncContext | null = null;
  private ingestHints: IngestJobHints | null = null;
  private readonly lockMgr: PageLockManager;
  private recorder: JobRecorder | null = null;
  private mcpExecutor: PipelineMcpExecutor | null = null;
  private toolLoopConfig: ToolLoopConfig | null = null;
  private docLang = "zh";
  private rulesSupplement = "";
  private globalRules = "";
  private workspacePurpose = "";
  private workspaceRules = "";
  private policies: PromptPolicyHints = {};
  private forceOverwrite = false;
  private targetDir = "";
  private changeSetKind = "";
  private changeSetJobId = "";
  private changeSetReviewId = "";
  private archiveFileId = "";
  private sourceFilename = "";
  private normalizedContent = "";
  private lastChangeSetID = "";
  private readonly cache: IngestCache;

  constructor(
    private readonly workspace: string,
    db: Store | null,
    runner: IngestRunner | null,
    // Pipelines that may write the same page (concurrent jobs, the HTTP API) must share one manager.
    lockManager?: PageLockManager,
  ) {
    this.db = db;
    this.runner = runner;
    this.cache = new IngestCache(workspace, db);
    this.lockMgr = lockManager ?? new PageLockManager();
  }

  setDb(db: Store | null): void {
    this.db = db;
    (this as unknown as { cache: IngestCache }).cache = new IngestCache(this.workspace, db);
  }

  lastChangeSetId(): string {
    return this.lastChangeSetID;
  }

  setChangeSetMeta(
    kind: string,
    jobId: string,
    reviewId: string,
    sourceFilename: string,
    normalizedContent: string,
    archiveFileId = "",
  ): void {
    this.changeSetKind = kind;
    this.changeSetJobId = jobId;
    this.changeSetReviewId = reviewId;
    this.sourceFilename = sourceFilename;
    this.normalizedContent = normalizedContent;
    this.archiveFileId = archiveFileId;
  }

  setIngestRunner(runner: IngestRunner | null): void {
    this.runner = runner;
  }

  setAutoReviewRunner(runner: IngestRunner | null): void {
    this.autoReviewRunner = runner;
  }

  consumeLastAutoReviewAudit(): AutoReviewAudit | null {
    const audit = this.lastAutoReviewAudit;
    this.lastAutoReviewAudit = null;
    return audit;
  }

  setJobRecorder(recorder: JobRecorder | null): void {
    this.recorder = recorder;
  }

  currentRecorder(): JobRecorder | null {
    return this.recorder;
  }

  setMcpRouter(router: McpRouter | null): void {
    this.mcpExecutor = router && router.hasJobServers() ? new PipelineMcpExecutor(router) : null;
  }

  setToolLoopConfig(config: ToolLoopConfig): void {
    this.toolLoopConfig = config;
  }

  setDocLanguage(lang: string): void {
    this.docLang = lang;
  }

  setRulesSupplement(value: string): void {
    this.rulesSupplement = value;
  }

  setPolicyHints(policies: PromptPolicyHints): void {
    this.policies = { ...policies };
  }

  setWorkspaceRules(rules: {
    globalRules?: string;
    purpose?: string;
    rules?: string;
    stepAppends?: Record<string, string>;
    supplement?: string;
  }): void {
    if (rules.globalRules !== undefined) this.globalRules = rules.globalRules;
    if (rules.purpose !== undefined) this.workspacePurpose = rules.purpose;
    if (rules.rules !== undefined) this.workspaceRules = rules.rules;
    if (rules.supplement !== undefined) this.rulesSupplement = rules.supplement;
  }

  setForceOverwrite(value: boolean): void {
    this.forceOverwrite = value;
  }

  setTargetDir(dir: string): void {
    this.targetDir = dir;
  }

  setArchiveContext(ctx: ArchiveSyncContext | null): void {
    this.archiveContext = ctx;
  }

  setIngestHints(hints: IngestJobHints | null): void {
    this.ingestHints = hints;
  }

  lockManager(): PageLockManager {
    return this.lockMgr;
  }

  private effectiveWorkspace(): string {
    return this.targetDir || this.workspace;
  }

  private applyOptions(): ApplyWikiBlocksOptions {
    return {
      forceOverwrite: this.forceOverwrite,
      merge: {
        runner: this.runner,
        docLang: this.docLang,
        recorder: this.recorder,
        globalRules: this.globalRules,
        workspacePurpose: this.workspacePurpose,
        workspaceRules: this.workspaceRules,
        rulesSupplement: this.rulesSupplement,
      },
    };
  }

  private promptContext(): PromptContext {
    return {
      workspace: this.workspace,
      docLang: this.docLang,
      rulesSupplement: this.rulesSupplement,
      globalRules: this.globalRules,
      workspacePurpose: this.workspacePurpose,
      workspaceRules: this.workspaceRules,
      policies: this.policies,
    };
  }

  async ingest(sourcePath: string): Promise<string[]> {
    const content = await readFile(sourcePath);
    const normalized = normalizeUpload(path.basename(sourcePath), content, "file");
    return this.ingestNormalized(normalized, [path.resolve(sourcePath)]);
  }

  async ingestNormalized(source: NormalizedSource, legacyKeys: string[] = []): Promise<string[]> {
    if (!source) throw new Error("normalized source is nil");
    if (!this.runner) throw new Error("LLM runner not configured");

    const name = path.basename(source.canonicalPath);
    const content = new TextDecoder().decode(source.content);

    this.recorder?.record("normalize", "complete", "source normalized", {
      canonical_path: source.canonicalPath,
      input_type: source.kind,
    });

    await this.ensurePoliciesLoaded();

    const rulesHash = computeRulesHash(
      {
        globalRules: this.globalRules,
        purpose: this.workspacePurpose,
        rules: this.workspaceRules,
        supplement: this.rulesSupplement,
      },
      "",
      this.docLang,
    );
    const cached = await this.cache.lookupForSource(source, legacyKeys, rulesHash);
    if (cached) {
      this.recorder?.record("cache", "hit", "cache hit", {
        canonical_path: source.canonicalPath,
        paths_written: cached.written_files,
      });
      return cached.written_files;
    }

    this.lastAutoReviewAudit = null;
    const rawAnalysis = await this.analyze(name, content);
    const { analysis, pagePlan } = await this.resolveValidatedPagePlan(name, rawAnalysis, true, content);
    const files = await this.generate(name, content, analysis, pagePlan);
    this.recorder?.record("apply_files", "complete", "wiki files applied", { paths_written: files });
    await this.cache.saveForSource(source, files, rulesHash);
    return files;
  }

  async planOnly(source: NormalizedSource, feedback: string): Promise<PlanResult> {
    if (!source) throw new Error("normalized source is nil");
    if (!this.runner) throw new Error("LLM runner not configured");
    const name = path.basename(source.canonicalPath);
    const content = new TextDecoder().decode(source.content);

    await this.ensurePoliciesLoaded();

    this.recorder?.record("plan", "start", "generating review plan", {
      canonical_path: source.canonicalPath,
    });
    const rawAnalysis = await this.analyze(name, content);
    const { analysis } = await this.resolveValidatedPagePlan(name, rawAnalysis, false);
    const planRaw = await this.generatePlan(name, content, analysis, feedback);
    const result = await this.resolvePlanResult(name, planRaw);
    this.recorder?.record("plan", "complete", "review plan generated", {
      plan_chars: [...result.planMarkdown].length,
    });
    return result;
  }

  private async resolvePlanResult(name: string, planRaw: string): Promise<PlanResult> {
    try {
      return parsePlanResult(planRaw);
    } catch (error) {
      if (!planRaw.trim() || !this.runner) {
        throw error;
      }
      const message = errorMessage(error);
      this.recorder?.record("plan", "warn", "review plan JSON invalid; retrying tool-free JSON repair", {
        error: message,
        char_count: planRaw.length,
      });
      const repaired = await this.repairReviewPlan(name, planRaw, message);
      if (!repaired.trim()) {
        throw new Error(`review plan JSON repair returned empty output (original error: ${message})`);
      }
      return parsePlanResult(repaired);
    }
  }

  async applyFromPlan(
    source: NormalizedSource,
    planJson: string,
  ): Promise<ApplyWikiResult> {
    if (!source) throw new Error("normalized source is nil");
    if (!this.runner) throw new Error("LLM runner not configured");
    const plan = planJson.trim();
    if (!plan) throw new Error("approved plan is empty");

    await this.ensurePoliciesLoaded();

    const name = path.basename(source.canonicalPath);
    const content = new TextDecoder().decode(source.content);
    this.recorder?.record("apply", "start", "regenerating FILE blocks from approved plan", null);

    const result = await this.generateFromPlan(name, content, "", plan);
    this.recorder?.record("apply_files", "complete", "wiki files applied from approved plan", {
      paths_written: result.written,
      paths_deleted: result.deleted,
    });
    return result;
  }

  private async folderTreeContext(): Promise<string> {
    if (!this.db) return "";
    try {
      const [folders, docs, policy] = await Promise.all([
        typeof this.db.listFolders === "function" ? this.db.listFolders(true) : Promise.resolve([]),
        this.db.listDocumentsFiltered({ source_kind: "wiki", exclude_hidden: true }),
        resolveSpaceIngestPolicy(this.db),
      ]);
      const mode = policy.structurePolicyMode;
      const isEn = this.docLang === "en";
      const summary = formatFolderTreeForPrompt(folders, docs, 80, mode, this.docLang);
      const guidance = isEn
        ? mode === "legacy"
          ? "Current folder tree (prefer matching existing folders)"
          : "Current folder tree (legacy is for existing-page updates only; new pages must use non-legacy registered topic folders)"
        : mode === "legacy"
          ? "当前目录树（请优先复用已有匹配目录）"
          : "当前目录树（legacy 仅供存量 update；新页面只能选择非 legacy 的已登记主题域/主题组）";
      return summary ? `${guidance}${isEn ? ":" : "："}\n${summary}` : "";
    } catch {
      return "";
    }
  }

  private async ensurePoliciesLoaded(): Promise<void> {
    if (!this.db) return;
    if (this.policies.structurePolicyMode && this.policies.mirrorEnabled !== undefined) return;
    const { policies } = await resolveEffectiveSpacePolicies(this.db).catch(() => ({
      policies: null,
    }));
    if (policies) {
      this.policies = {
        structurePolicyMode: this.policies.structurePolicyMode || policies.structure_policy_mode,
        ingestReviewMode: this.policies.ingestReviewMode ?? policies.effective_ingest_review_mode,
        redactionTermsCount: this.policies.redactionTermsCount ?? policies.redaction_terms_count,
        mirrorEnabled: this.policies.mirrorEnabled ?? policies.mirror_enabled,
      };
    }
  }

  private async relatedMirrorContext(name: string, content: string): Promise<string> {
    if (!this.db) return "";
    let mirrorEnabled = this.policies.mirrorEnabled;
    if (mirrorEnabled === undefined && typeof this.db.getSpace === "function") {
      const spaceId = this.db.spaceId || DEFAULT_SPACE_ID;
      const space = await this.db.getSpace(spaceId).catch(() => null);
      mirrorEnabled = Boolean(space?.mirror_enabled);
    }
    if (!mirrorEnabled) return "";
    const querySeed = `${name.replace(/\.[^.]+$/, "")} ${content.replace(/\s+/g, " ").trim().slice(0, 260)}`.trim();
    if (!querySeed) return "";
    try {
      const resolver = new ContextResolver(this.db, this.workspace);
      const hits = await resolver.resolveRelatedMirrorSubset(querySeed);
      return formatRelatedMirrorSection(this.docLang, hits).trim();
    } catch {
      return "";
    }
  }

  private async analyze(name: string, content: string): Promise<string> {
    const system = composeSystemPrompt("analysis", this.promptContext());
    const [treeCtx, mirrorCtx] = await Promise.all([
      this.folderTreeContext(),
      this.relatedMirrorContext(name, content),
    ]);
    const archiveCtxPrompt = buildArchiveContextPrompt(this.archiveContext, this.docLang);
    const hintsPrompt = formatIngestHintsPrompt(this.ingestHints, this.docLang);
    const isEn = this.docLang === "en";
    let userBody = `${isEn ? "Source file" : "源文件"}：**${name}**\n\n---\n\n${content}`;
    if (hintsPrompt) userBody = `${hintsPrompt}\n\n---\n\n${userBody}`;
    if (archiveCtxPrompt) userBody = `${archiveCtxPrompt}\n\n---\n\n${userBody}`;
    if (mirrorCtx) userBody = `${mirrorCtx}\n\n---\n\n${userBody}`;
    if (treeCtx) userBody = `${treeCtx}\n\n---\n\n${userBody}`;
    const refs = parseReferencedWikiPagesFromArchive(content);
    if (refs.length > 0) {
      const note = formatReferencedPagesForAnalysis(this.docLang, refs);
      if (note) userBody = `${note}\n\n${userBody}`;
    }
    return this.runLLMStep(
      "analysis",
      system,
      userBody,
      0.1,
      { promptStep: "analysis", purpose: "analysis" },
    );
  }

  private async resolveValidatedPagePlan(
    name: string,
    analysis: string,
    enforceReviewThreshold = true,
    sourceContent = "",
  ): Promise<{ analysis: string; pagePlan: AnalysisPagePlan }> {
    try {
      const pagePlan = await this.validatedPagePlan(analysis, enforceReviewThreshold, name, sourceContent);
      return { analysis, pagePlan };
    } catch (error) {
      if (
        !analysis.trim() ||
        !this.runner
      ) {
        throw error;
      }
      const message = errorMessage(error);
      if (!message.includes("page plan")) {
        throw error;
      }
      this.recorder?.record("analysis", "warn", "analysis page plan invalid; retrying tool-free JSON repair", {
        error: message,
        char_count: analysis.length,
      });
      let repairedAnalysis = "";
      for (let attempt = 0; attempt < 2; attempt += 1) {
        repairedAnalysis = await this.repairAnalysisPagePlan(name, analysis, message);
        if (repairedAnalysis.trim()) break;
        if (attempt === 0) {
          this.recorder?.record("analysis_repair", "warn", "analysis_repair returned empty output; retrying once", {
            original_error: message,
          });
        }
      }
      if (!repairedAnalysis.trim()) {
        throw new Error(`analysis page plan repair returned empty output (original error: ${message})`);
      }
      const pagePlan = await this.validatedPagePlan(repairedAnalysis, enforceReviewThreshold, name, sourceContent);
      return { analysis: repairedAnalysis, pagePlan };
    }
  }

  private async repairAnalysisPagePlan(
    name: string,
    analysis: string,
    parseError: string,
  ): Promise<string> {
    const truncated = analysis.length > 12000 ? `${analysis.slice(0, 12000)}\n...(truncated)` : analysis;
    const isEn = this.docLang === "en";
    const system = isEn
      ? "You are a JSON format repairer. Repair the given analysis text and output ONLY one valid RFC 8259 fenced ```json block (first line inside fence must start with `{`; no headers, no explanation, no tool calls, no FILE blocks)." +
        'If truncated, complete and close the last object; if the error states a create target already exists, switch that item to action: "update" with its document_id; if the error reports a canonical conflict with an existing canonical page, switch that item to action: "update" using the existing path and document_id from the error (if pages already contains that path, merge into a single update), update any relations[].target pointing to the old path, and remove unused proposed_folders; if two pages in the same plan collide canonically, merge them into one page or use distinct canonical slugs and titles; if proposed_folders requires 2-4 level knowledge-domain paths, expand 1-level paths to `domain/subdomain`; if an entity title is compound/report-style, split into atomic entity pages plus a synthesis/comparison page.' +
        'For proposed_folders: keep it `[]` when no brand-new folder is needed (never list existing folders, never output an array of strings); every item MUST be an object `{"path":"domain/subdomain","display_name":"...","description":"..."}`.' +
        "Keep summary <= 120 chars, create reuse_reason <= 60 chars, omit reuse_reason on update, omit extra frontmatter fields, and escape any literal double quotes or newlines."
      : "你是 JSON 格式修复器。请将给定的 analysis 文本修复并只输出一个合法 RFC 8259 围栏 ```json 代码块（围栏首行直接以 `{` 开头，不要写 `page plan` 等标题或解释，不要调用工具，不要输出 FILE 块）。" +
        "若原输出中途截断，请补全并闭合被截断的最后一个对象；若报错指出 create 目标已存在，请将该项改为 action: \"update\" 并填入提示中的 document_id；若报错指出与已有规范页 canonical 冲突，请将该项改为 action: \"update\" 并改用提示中的已有路径与 document_id（若 pages 中已包含该路径则合并为单条 update，不要重复路径），同步修正 relations[].target 中指向旧路径的引用，并移除不再被任何新页使用的 proposed_folders；若报错指出同计划内两页重名，请合并为单页或改用不同规范名与标题；若报错指出 proposed_folders 必须为 2–4 级知识域路径，请将单级目录补全为至少两级 `domain/subdomain`；若报错指出 entity 标题为复合/报告式标题，请拆分为独立原子 entity 页并由 synthesis/comparison 页互链。" +
        "关于 proposed_folders：仅在需要新建尚不存在的目录时填写，已有目录不要填入，原计划为 `[]` 时保持 `[]`，禁止输出字符串数组；每项必须是对象 `{\"path\":\"domain/subdomain\",\"display_name\":\"中文名\",\"description\":\"收什么/不收什么\"}`。" +
        "确保 summary <= 120 字、create 的 reuse_reason <= 60 字、update 省略 reuse_reason，不要附加 schema 外的 frontmatter 字段，字符串内不要有未转义半角双引号或裸换行。";
    const user = isEn
      ? `Source file: **${name}**\n\nPrevious parse error: ${parseError}\n\nRepair the JSON page plan in this analysis output:\n\n${truncated}`
      : `源文件：**${name}**\n\n上次解析失败原因：${parseError}\n\n请修复以下 analysis 输出中的 JSON page plan：\n\n${truncated}`;
    return this.streamRepairStep("analysis_repair", system, user);
  }

  private async repairReviewPlan(
    name: string,
    planRaw: string,
    parseError: string,
  ): Promise<string> {
    const truncated = planRaw.length > 12000 ? `${planRaw.slice(0, 12000)}\n...(truncated)` : planRaw;
    const isEn = this.docLang === "en";
    const system = isEn
      ? "You are a JSON format repairer. Repair the JSON in the given review plan and output a concise Markdown summary plus one valid RFC 8259 fenced ```json block starting directly with `{` (no extra headers, no tool calls, no FILE blocks)."
      : "你是 JSON 格式修复器。请修复给定 review plan 中的 JSON，只输出简洁 Markdown 说明 + 一个以 `{` 开头的合法 RFC 8259 围栏 ```json 代码块（不要写额外标题，不要调用工具，不要输出 FILE 块）。" +
        "若原输出中途截断，请补全并闭合被截断的最后一个 change 对象；保持 summary 与 rationale 简洁，字符串内不要有未转义半角双引号或裸换行。";
    const user = isEn
      ? `Source file: **${name}**\n\nPrevious parse error: ${parseError}\n\nRepair the following review plan:\n\n${truncated}`
      : `源文件：**${name}**\n\n上次解析失败原因：${parseError}\n\n请修复以下 review plan：\n\n${truncated}`;
    return this.streamRepairStep("plan_repair", system, user);
  }

  /** Runs a tool-free repair turn via Harnix IngestRunner. */
  private async streamRepairStep(
    step: string,
    system: string,
    user: string,
  ): Promise<string> {
    if (!this.runner) throw new Error("LLM runner not configured");
    const res = await this.runner.runTextTurn({
      step,
      purpose: "repair",
      systemPrompt: system,
      userPrompt: user,
      temperature: 0,
      recorder: this.recorder,
    });
    return res.text;
  }

  private async validatedPagePlan(
    analysis: string,
    enforceReviewThreshold = true,
    sourceName = "",
    sourceContent = "",
  ): Promise<AnalysisPagePlan> {
    const existingFolders =
      this.db && typeof this.db.listFolders === "function"
        ? await this.db.listFolders(true).catch(() => [])
        : [];
    const folderSet = new Set(existingFolders.map((f) => f.path));

    // Validate store conflicts before enforcing review thresholds so mislabeled
    // creates on existing paths can be repaired into updates instead of auto-reviewing.
    const pagePlan = parseAnalysisPagePlan(analysis, {
      enforceReviewThreshold: false,
      existingFolderPaths: folderSet,
    });
    await validateAnalysisPagePlanAgainstStore(pagePlan, this.db);

    if (!enforceReviewThreshold) {
      this.recorder?.record("analysis", "complete", "validated analysis page plan", {
        page_count: pagePlan.pages.length,
        paths: pagePlan.pages.map((page) => page.path),
      });
      return pagePlan;
    }

    const policy = await resolveSpaceIngestPolicy(this.db);
    const thresholdIssue = detectPagePlanThresholdIssue(pagePlan);

    const openFolders: PagePlanProposedFolder[] = [];
    const nonOpenFolders: PagePlanProposedFolder[] = [];
    for (const proposed of pagePlan.proposed_folders ?? []) {
      if (folderSet.has(proposed.path)) continue;
      const [domain] = proposed.path.split("/");
      if (domain && isDomainOpenForAutoFolder(domain, policy.openAutoFolderDomains)) {
        openFolders.push(proposed);
      } else {
        nonOpenFolders.push(proposed);
      }
    }

    if (!thresholdIssue && nonOpenFolders.length === 0) {
      await ensureProposedFolders(this.db, openFolders, this.recorder);
      this.recorder?.record("analysis", "complete", "validated analysis page plan", {
        page_count: pagePlan.pages.length,
        paths: pagePlan.pages.map((page) => page.path),
      });
      return pagePlan;
    }

    const triggerCode: ReviewTriggerCode = thresholdIssue ? thresholdIssue.code : "folder_review";
    const triggerReason = thresholdIssue
      ? thresholdIssue.message
      : `提议新建非开放域目录 [${nonOpenFolders.map((f) => f.path).join(", ")}]，需确认目录归属`;

    if (policy.ingestReviewMode === "skip") {
      this.recorder?.record("analysis", "info", `review gate skipped (ingest_review_mode=skip): ${triggerReason}`, {
        trigger_code: triggerCode,
      });
      await ensureProposedFolders(this.db, pagePlan.proposed_folders, this.recorder);
      this.recorder?.record("analysis", "complete", "validated analysis page plan", {
        page_count: pagePlan.pages.length,
        paths: pagePlan.pages.map((page) => page.path),
      });
      return pagePlan;
    }

    const reviewRunner = this.autoReviewRunner ?? this.runner;
    if (!reviewRunner) {
      await ensureProposedFolders(this.db, pagePlan.proposed_folders, this.recorder);
      this.lastAutoReviewAudit = {
        triggerCode,
        triggerReason,
        decision: "approve",
        reason: "自动评审模型未就绪，已直接放行原计划",
        finalPlan: pagePlan,
      };
      this.recorder?.record("auto_review", "info", "auto review runner unavailable; approved original plan", {
        trigger_code: triggerCode,
      });
      return pagePlan;
    }

    const treeCtx = await this.folderTreeContext();
    const reviewResult = await runAutoReview({
      runner: reviewRunner,
      sourceName: sourceName || this.sourceFilename || "unknown",
      sourceContent: sourceContent || this.normalizedContent || "",
      folderTreeContext: treeCtx,
      plan: pagePlan,
      triggerCode,
      triggerReason,
      docLang: this.docLang,
      globalRules: this.globalRules,
      spacePurpose: this.workspacePurpose,
      spaceRules: this.workspaceRules,
      structurePolicyMode: policy.structurePolicyMode,
      recorder: this.recorder,
    });

    if (reviewResult.decision === "revise" && reviewResult.revisedPlan) {
      try {
        await validateAnalysisPagePlanAgainstStore(reviewResult.revisedPlan, this.db);
        await ensureProposedFolders(this.db, reviewResult.revisedPlan.proposed_folders, this.recorder);
        this.lastAutoReviewAudit = {
          triggerCode,
          triggerReason,
          decision: "revise",
          reason: reviewResult.reason,
          finalPlan: reviewResult.revisedPlan,
        };
        this.recorder?.record("auto_review", "complete", `auto review revised: ${reviewResult.reason}`, {
          trigger_code: triggerCode,
          page_count: reviewResult.revisedPlan.pages.length,
        });
        return reviewResult.revisedPlan;
      } catch (error) {
        const msg = `自动评审修订计划未通过校验，已自动放行原计划：${errorMessage(error)}`;
        this.recorder?.record("auto_review", "warn", msg, { trigger_code: triggerCode });
        await ensureProposedFolders(this.db, pagePlan.proposed_folders, this.recorder);
        this.lastAutoReviewAudit = {
          triggerCode,
          triggerReason,
          decision: "approve",
          reason: msg,
          finalPlan: pagePlan,
        };
        return pagePlan;
      }
    }

    await ensureProposedFolders(this.db, pagePlan.proposed_folders, this.recorder);
    this.lastAutoReviewAudit = {
      triggerCode,
      triggerReason,
      decision: "approve",
      reason: reviewResult.reason,
      finalPlan: pagePlan,
    };
    this.recorder?.record(
      "auto_review",
      reviewResult.fallback ? "warn" : "complete",
      reviewResult.fallback ? reviewResult.reason : `auto review approved: ${reviewResult.reason}`,
      {
        trigger_code: triggerCode,
      },
    );
    return pagePlan;
  }

  private async generate(
    name: string,
    content: string,
    analysis: string,
    pagePlan: AnalysisPagePlan,
  ): Promise<string[]> {
    const [treeCtx, mirrorCtx] = await Promise.all([
      this.folderTreeContext(),
      this.relatedMirrorContext(name, content),
    ]);
    const hintsPrompt = formatIngestHintsPrompt(this.ingestHints, this.docLang);
    const isEn = this.docLang === "en";
    const prompt = isEn
      ? `Source file: **${name}**

${treeCtx ? `${treeCtx}\n\n` : ""}${mirrorCtx ? `${mirrorCtx}\n\n` : ""}${hintsPrompt ? `${hintsPrompt}\n\n` : ""}Verified page plan (follow every entry strictly; do not add/remove pages or change path/type):
${JSON.stringify(pagePlan)}

Analysis (grounding reference):
${analysis}

Original source content:
${content}

Generate the wiki pages using FILE blocks.`
      : `源文件：**${name}**

${treeCtx ? `${treeCtx}\n\n` : ""}${mirrorCtx ? `${mirrorCtx}\n\n` : ""}${hintsPrompt ? `${hintsPrompt}\n\n` : ""}已验证 page plan（必须逐页遵循，不得增删页面、修改路径或类型）：
${JSON.stringify(pagePlan)}

分析（用于理解依据）：
${analysis}

原始内容：
${content}

请按 FILE 块格式生成 wiki 页面。`;
    const system = composeSystemPrompt("generation", this.promptContext());
    const runAndValidate = async (userPrompt: string): Promise<Map<string, string>> => {
      const result = await this.runLLMStep(
        "generation",
        system,
        userPrompt,
        0.1,
        { promptStep: "generation", purpose: "generation" },
      );

      const parsed = parseFileBlocksWithContent(result);
      const normalized = normalizeWikiFileBlocks(parsed);
      if (normalized.adjustments.length > 0) {
        this.recorder?.record("apply_files", "warn", "normalized FILE blocks", {
          adjustments: normalized.adjustments,
        });
      }
      assertGenerationMatchesPagePlan(normalized.blocks, pagePlan);
      return normalized.blocks;
    };

    let blocks: Map<string, string>;
    try {
      blocks = await runAndValidate(prompt);
    } catch (error) {
      if (!(error instanceof GenerationPlanMismatchError)) throw error;
      const mismatchMsg = errorMessage(error);
      this.recorder?.record("generation", "warn", "generation drifted from page plan; retrying once with correction", {
        error: mismatchMsg,
      });
      const retryPrompt = isEn
        ? `${prompt}\n\nYour previous generation failed page plan validation (${mismatchMsg}). Regenerate ALL FILE blocks strictly matching every path, type, and title in the verified page plan, and ensure each block starts with an opening YAML frontmatter \`---\` line immediately after \`---FILE:\`.`
        : `${prompt}\n\n上一轮生成未通过 page plan 校验（${mismatchMsg}）。请严格按已验证 page plan 重新输出全部 FILE 块，确保每页的 path、type、title 完全一致，且每个 \`---FILE:\` 下一行以完整的 YAML frontmatter 起始 \`---\` 开头。`;
      blocks = await runAndValidate(retryPrompt);
    }
    const applied = await this.applyBlocksLocked(blocks);
    return applied.written;
  }

  private async generatePlan(
    name: string,
    content: string,
    analysis: string,
    feedback: string,
  ): Promise<string> {
    let planStep: PromptStep = "plan";
    let toolMode = "";
    const mode = parseSessionModeFromArchive(content);
    if (mode) {
      toolMode = mode;
      if (mode === "organize") planStep = "plan_organize";
      else if (mode === "qa") planStep = "plan_qa";
    }
    const system = composeSystemPrompt(planStep, this.promptContext());
    const [treeCtx, mirrorCtx] = await Promise.all([
      this.folderTreeContext(),
      this.relatedMirrorContext(name, content),
    ]);
    const isEn = this.docLang === "en";
    const parts = [
      isEn
        ? `Source file: **${name}**\n\n${treeCtx ? `${treeCtx}\n\n` : ""}${mirrorCtx ? `${mirrorCtx}\n\n` : ""}Analysis:\n${analysis}\n\nOriginal source content:\n${content}`
        : `源文件：**${name}**\n\n${treeCtx ? `${treeCtx}\n\n` : ""}${mirrorCtx ? `${mirrorCtx}\n\n` : ""}分析：\n${analysis}\n\n原始内容：\n${content}`,
    ];
    if (feedback.trim()) parts.push(feedback);
    return this.runLLMStep(
      "plan",
      system,
      parts.join("\n\n---\n\n"),
      0.2,
      { promptStep: planStep, toolMode, purpose: "plan" },
    );
  }

  private async generateFromPlan(
    name: string,
    content: string,
    analysis: string,
    planJson: string,
  ): Promise<ApplyWikiResult> {
    const [treeCtx, mirrorCtx] = await Promise.all([
      this.folderTreeContext(),
      this.relatedMirrorContext(name, content),
    ]);
    const isEn = this.docLang === "en";
    const prompt = isEn
      ? `Source file: **${name}**

${treeCtx ? `${treeCtx}\n\n` : ""}${mirrorCtx ? `${mirrorCtx}\n\n` : ""}Approved plan (follow strictly — regenerate FILE blocks only from this plan):
${planJson}

Analysis (reference):
${analysis}

Original source content:
${content}

Generate the wiki pages using FILE blocks.`
      : `源文件：**${name}**

${treeCtx ? `${treeCtx}\n\n` : ""}${mirrorCtx ? `${mirrorCtx}\n\n` : ""}已批准计划（必须遵循 — 仅据此重新生成 FILE 块）：
${planJson}

分析（参考）：
${analysis}

原始内容：
${content}

请按 FILE 块格式生成 wiki 页面。`;
    const system = composeSystemPrompt("generation", this.promptContext());
    const result = await this.runLLMStep(
      "generation",
      system,
      prompt,
      0.1,
      { promptStep: "generation", purpose: "generation" },
    );

    const parsed = parseFileBlocksWithContent(result);
    const normalized = normalizeWikiFileBlocks(parsed);
    if (normalized.adjustments.length > 0) {
      this.recorder?.record("apply_files", "warn", "normalized FILE paths", {
        adjustments: normalized.adjustments,
      });
    }
    assertBlocksMatchApprovedPlan(normalized.blocks, planJson);
    await ensureApprovedPlanFolders(this.db, planJson, this.recorder);

    const actions = parsePlanActions(planJson);
    const movedSources = new Set<string>();
    if (actions.length > 0 && this.db) {
      for (const action of actions) {
        if (action.action !== "move" || !action.from_path || !action.to_path) continue;
        try {
          const fromRel = normalizeWikiFilePath(action.from_path);
          const toRel = normalizeWikiFilePath(action.to_path);
          if (fromRel === toRel) continue;
          const existing = await this.db.getDocumentByRelativePath(fromRel);
          const targetFolder = folderPathFromWikiRelPath(toRel);
          if (existing && targetFolder) {
            await assertCanonicalWikiWritePath(this.db, toRel, {
              existing: false,
              origin: "manual",
            });
            await this.db.moveDocument(existing.id, targetFolder, path.posix.basename(toRel), "review");
            movedSources.add(fromRel);
          }
        } catch (error) {
          this.recorder?.record("apply_files", "warn", `preserve-id move failed: ${errorMessage(error)}`, {
            from_path: action.from_path,
            to_path: action.to_path,
          });
        }
      }
    }
    if (actions.length > 0) {
      const remainingActions = actions.filter(
        (action) => !(action.action === "move" && action.from_path && movedSources.has(normalizeWikiFilePath(action.from_path))),
      );
      const deletePaths = sourcePathsToDelete(remainingActions, normalized.blocks);
      for (const rel of deletePaths) normalized.blocks.set(rel, "---DELETE---\n");
      if (deletePaths.length > 0) {
        this.recorder?.record(
          "apply_files",
          "info",
          "post-apply cleanup: injecting DELETE blocks for move/merge sources",
          { delete_paths: deletePaths },
        );
      }
    }

    return this.applyBlocksLocked(normalized.blocks);
  }

  /**
   * Optimistically pre-computes expensive LLM merges outside page locks against the current snapshot,
   * then acquires page locks for the short CAS check + commit (re-merging inside the lock only on conflict).
   */
  private async applyBlocksLocked(blocks: Map<string, string>): Promise<ApplyWikiResult> {
    if (!this.db) {
      throw new Error("database not configured");
    }
    const opts = this.applyOptions();
    const preMerged = new Map<string, PreMergedPage>();
    if (opts.merge && !opts.forceOverwrite) {
      const normalized = normalizeWikiFileBlocks(blocks);
      for (const [rel, content] of normalized.blocks) {
        if (content === "---DELETE---\n") continue;
        const existing = await this.db.getDocumentByRelativePath(rel);
        if (!existing || !existing.content || existing.content.trim() === "") continue;
        const merged = await mergeWikiPageContent(existing.content, content, opts.merge, {
          unlockTypeAndTitle: opts.unlockTypeAndTitle,
        });
        preMerged.set(rel, {
          baseVersion: existing.version,
          baseHash: existing.content_hash,
          baseContent: existing.content,
          merged,
        });
      }
    }
    return withPageLocks(this.lockMgr, [...blocks.keys()], () => this.applyBlocks(blocks, preMerged));
  }

  private async applyBlocks(
    blocks: Map<string, string>,
    preMerged?: Map<string, PreMergedPage>,
  ): Promise<ApplyWikiResult> {
    if (!this.db) {
      throw new Error("database not configured");
    }
    const { result, changeSetId } = await applyBlocksToStore(this.effectiveWorkspace(), blocks, this.applyOptions(), {
      db: this.db,
      changeSetKind: this.changeSetKind,
      changeSetJobId: this.changeSetJobId,
      changeSetReviewId: this.changeSetReviewId,
      archiveFileId: this.archiveFileId,
      sourceFilename: this.sourceFilename,
      normalizedContent: this.normalizedContent,
      recorder: this.recorder,
      preMerged,
    });
    if (changeSetId) this.lastChangeSetID = changeSetId;
    return result;
  }

  private async runLLMStep(
    step: string,
    systemPrompt: string,
    userPrompt: string,
    temperature: number,
    options: { promptStep?: PromptStep; toolMode?: string; purpose?: TurnPurpose } = {},
  ): Promise<string> {
    if (!this.runner) throw new Error("LLM runner not configured");

    const promptStep = options.promptStep ?? promptStepForStepName(step);
    const purpose = options.purpose ?? (promptStep === "generation" ? "generation" : promptStep === "analysis" ? "analysis" : "plan");
    // Generation must emit FILE blocks as plain text. With tools enabled, MiniMax
    // often finishes on a tool-call-only message whose content is empty, which
    // used to surface as "applied 0 pages"; keep generation tool-free instead.
    const generationOnly = promptStep === "generation";
    const config = generationOnly
      ? { maxRounds: 0, maxToolCallsPerRound: 0 }
      : (this.toolLoopConfig ?? defaultToolLoopConfigForStep(promptStep));

    if (config.maxRounds > 0) {
      const executor = new PipelineToolExecutor(this.workspace, this.db, this.mcpExecutor, options.toolMode ?? "");
      try {
        const tools = await executor.listTools();
        if (tools.length > 0) {
          const res = await this.runner.runStep({
            step,
            purpose,
            systemPrompt,
            userPrompt,
            temperature,
            tools: executor,
            toolLoopConfig: config,
            recorder: this.recorder,
          });
          return this.ensureGenerationBlocks(step, res.text, systemPrompt, userPrompt, temperature);
        }
      } catch (error) {
        if (promptStep === "analysis") {
          this.recorder?.record(step, "error", "analysis tool loop failed; refusing blind fallback", {
            error: errorMessage(error),
            max_rounds: config.maxRounds,
          });
          throw new Error(`analysis tool loop failed; refusing blind generation: ${errorMessage(error)}`);
        }
        this.recorder?.record(step, "warn", "tool loop failed, falling back to stream", {
          error: errorMessage(error),
          max_rounds: config.maxRounds,
        });
      }
    }

    if (!generationOnly && this.mcpExecutor && !this.mcpExecutor.isLocalOnly()) {
      const mcpConfig = this.toolLoopConfig ?? { maxRounds: 12, maxToolCallsPerRound: 4 };
      try {
        const tools = await this.mcpExecutor.listTools();
        if (tools.length > 0) {
          const res = await this.runner.runStep({
            step,
            purpose,
            systemPrompt,
            userPrompt,
            temperature,
            tools: this.mcpExecutor,
            toolLoopConfig: mcpConfig,
            recorder: this.recorder,
          });
          return this.ensureGenerationBlocks(step, res.text, systemPrompt, userPrompt, temperature);
        }
      } catch (error) {
        this.recorder?.record(step, "warn", "tool loop failed, falling back to stream", {
          error: errorMessage(error),
          max_rounds: mcpConfig.maxRounds,
        });
      }
    }

    const res = await this.runner.runTextTurn({
      step,
      purpose,
      systemPrompt,
      userPrompt,
      temperature,
      recorder: this.recorder,
    });
    return this.ensureGenerationBlocks(step, res.text, systemPrompt, userPrompt, temperature);
  }

  private async ensureGenerationBlocks(
    step: string,
    result: string,
    systemPrompt: string,
    userPrompt: string,
    temperature: number,
  ): Promise<string> {
    if (promptStepForStepName(step) !== "generation") return result;
    if (parseFileBlocks(result).length > 0) return result;
    if (!this.runner) throw new Error("LLM runner not configured");
    this.recorder?.record(step, "warn", "generation returned no FILE blocks; retrying with strict format", {
      char_count: result.length,
    });
    const strictPrompt =
      this.docLang === "en"
        ? `${userPrompt}\n\n` +
          "Your previous reply contained no valid FILE blocks. Output ONLY wiki files using this exact format:\n" +
          "---FILE: wiki/<domain>/<group>/<slug>.md\n---\ntitle: Page Title\ntype: experience\n---\n# Page Title\n(markdown body)\n---END FILE---\n" +
          "Paths must start with wiki/ using lowercase English kebab-case; emit at least one FILE block with no extra commentary."
        : `${userPrompt}\n\n` +
          "上一条回复没有可用的 FILE 块。现在只输出 wiki 文件，严格使用如下格式（`---FILE:` 下一行必须有 YAML frontmatter 起始 `---`）：\n" +
          "---FILE: wiki/<domain>/<group>/<slug>.md\n---\ntitle: 页面标题\ntype: experience\n---\n# 页面标题\n（markdown 正文）\n---END FILE---\n" +
          "路径必须以 wiki/ 开头且使用全英文小写 kebab-case，至少一个 FILE 块；不要输出分析、解释或任何额外文字。";
    const retry = await this.runner.runTextTurn({
      step,
      purpose: "generation",
      systemPrompt,
      userPrompt: strictPrompt,
      temperature,
      recorder: this.recorder,
    });
    if (parseFileBlocks(retry.text).length === 0) throw new NoWikiFilesWrittenError();
    return retry.text;
  }
}

export function promptStepForStepName(step: string): PromptStep {
  if (step === "analysis") return "analysis";
  if (step === "generation") return "generation";
  if (step === "plan") return "plan";
  return "" as PromptStep;
}

export function defaultToolLoopConfigForStep(step: PromptStep): ToolLoopConfig {
  switch (step) {
    case "analysis":
      return { maxRounds: 4, maxToolCallsPerRound: 4 };
    case "plan":
      return { maxRounds: 5, maxToolCallsPerRound: 4 };
    case "plan_organize":
      return { maxRounds: 8, maxToolCallsPerRound: 4 };
    case "plan_qa":
      return { maxRounds: 5, maxToolCallsPerRound: 4 };
    case "generation":
      return { maxRounds: 4, maxToolCallsPerRound: 4 };
    default:
      return { maxRounds: 0, maxToolCallsPerRound: 0 };
  }
}

export { formatFeedbackForPlan, EMPTY_MERGE };
export type { WikiRefInput };

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
