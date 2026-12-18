import { resolveSpaceArchiveSyncPolicy } from "../archive/sync_policy.js";
import type { Store } from "../store/interfaces.js";
import {
  DEFAULT_ARCHIVE_DEFAULT_SYNC_POLICY,
  DEFAULT_INGEST_REVIEW_MODE,
  DEFAULT_SPACE_ID,
  type ArchiveDefaultSyncPolicy,
  type DocLanguage,
  type IngestReviewMode,
  type Space,
} from "../store/types.js";
import {
  DEFAULT_STRUCTURE_POLICY_MODE,
  resolveSpaceDocLanguage,
  resolveSpaceIngestPolicy,
  type StructurePolicyMode,
} from "./placement_policy.js";

export const MAX_GLOBAL_RULES_LEN = 8000;
export const MAX_SPACE_PURPOSE_LEN = 4000;
export const MAX_SPACE_RULES_LEN = 8000;

export const RULE_LIMITS = {
  global_rules: MAX_GLOBAL_RULES_LEN,
  purpose: MAX_SPACE_PURPOSE_LEN,
  rules: MAX_SPACE_RULES_LEN,
} as const;

export interface EffectiveSpacePolicies {
  space_id: string;
  effective_doc_language: DocLanguage;
  doc_language: "" | DocLanguage;
  structure_policy_mode: StructurePolicyMode;
  structure_policy_mode_own: "" | StructurePolicyMode;
  open_auto_folder_domains: string[] | null;
  effective_open_auto_folder_domains: string[] | "*";
  ingest_review_mode: "" | IngestReviewMode;
  effective_ingest_review_mode: IngestReviewMode;
  archive_default_sync_policy: ArchiveDefaultSyncPolicy;
  archive_default_sync_policy_own: "" | ArchiveDefaultSyncPolicy;
  mirror_enabled: boolean;
  redaction_terms_count: number;
}

export interface PromptPolicyHints {
  structurePolicyMode?: string;
  ingestReviewMode?: string;
  redactionTermsCount?: number;
  mirrorEnabled?: boolean;
}

export async function resolveEffectiveSpacePolicies(
  db: Partial<Pick<Store, "spaceId" | "getConfig" | "getSpace">> | null | undefined,
  explicitSpaceId?: string,
): Promise<{ space: Space | null; policies: EffectiveSpacePolicies }> {
  const spaceId = (explicitSpaceId ?? db?.spaceId ?? "").trim() || DEFAULT_SPACE_ID;
  const scopedLike = db
    ? {
        spaceId,
        getConfig: (key: string) =>
          typeof db.getConfig === "function" ? db.getConfig(key) : Promise.resolve(""),
        ...(typeof db.getSpace === "function" ? { getSpace: (id: string) => db.getSpace!(id) } : {}),
      }
    : null;

  const [space, lang, policy, archiveSync] = await Promise.all([
    scopedLike?.getSpace ? scopedLike.getSpace(spaceId).catch(() => null) : Promise.resolve(null),
    resolveSpaceDocLanguage(scopedLike).catch(() => ({
      effective: "zh" as DocLanguage,
      own: "" as "" | DocLanguage,
      global: "zh" as DocLanguage,
    })),
    resolveSpaceIngestPolicy(scopedLike).catch(() => ({
      spaceId,
      structurePolicyMode: DEFAULT_STRUCTURE_POLICY_MODE,
      structurePolicyModeOwn: "" as const,
      globalStructurePolicyMode: DEFAULT_STRUCTURE_POLICY_MODE,
      openAutoFolderDomains: "*" as const,
      openAutoFolderDomainsOwn: null,
      ingestReviewMode: DEFAULT_INGEST_REVIEW_MODE,
      ingestReviewModeOwn: "" as const,
      globalIngestReviewMode: DEFAULT_INGEST_REVIEW_MODE,
    })),
    resolveSpaceArchiveSyncPolicy(scopedLike).catch(() => ({
      effective: DEFAULT_ARCHIVE_DEFAULT_SYNC_POLICY,
      own: "" as const,
      global: DEFAULT_ARCHIVE_DEFAULT_SYNC_POLICY,
    })),
  ]);

  return {
    space,
    policies: {
      space_id: space?.id ?? spaceId,
      effective_doc_language: lang.effective,
      doc_language: lang.own,
      structure_policy_mode: policy.structurePolicyMode,
      structure_policy_mode_own: policy.structurePolicyModeOwn,
      open_auto_folder_domains: policy.openAutoFolderDomainsOwn,
      effective_open_auto_folder_domains: policy.openAutoFolderDomains,
      ingest_review_mode: policy.ingestReviewModeOwn,
      effective_ingest_review_mode: policy.ingestReviewMode,
      archive_default_sync_policy: archiveSync.effective,
      archive_default_sync_policy_own: archiveSync.own,
      mirror_enabled: Boolean(space?.mirror_enabled),
      redaction_terms_count: space?.redaction_terms?.length ?? 0,
    },
  };
}

/** L0 Block 1: Content fidelity & grounding. */
export function fidelityBlock(docLang: string): string {
  if (docLang === "en") {
    return `[Content Fidelity — Non-negotiable]
- Ground every factual claim in the provided source (` + "`archives`" + `) or existing wiki pages; do not invent facts or generic background essays.
- Place unsupported inferences in Open Questions rather than stating them as established facts.
- When updating an existing page, preserve valuable existing information and only add source-grounded increments; record conflicting claims with sources instead of silently overwriting.`;
  }
  return `【内容忠实性 — 不可违反】
- 所有事实陈述必须基于原始档案（\`archives\`）与已有 \`wiki/\` 页面，不得引入源中未支持的事实或泛泛科普扩写。
- 无依据的推断写入 Open Questions，不得当作已证实事实。
- 更新已有页面时保留原有重要信息，仅补充本次源支持的增量；存在冲突时保留双方说法与出处，不得静默覆盖。`;
}

/** L0 Block 2: Core storage & workflow principles. */
export function workflowPrinciplesBlock(docLang: string): string {
  if (docLang === "en") {
    return `[LLM Wiki Workflow Principles]
- PostgreSQL is the single source of truth for wiki pages, folders, change_sets, and archives; raw sources live in archives (do not plan or generate wiki/sources/ summary pages).
- Search and read existing pages before writing; prefer updating existing pages over creating duplicates, and link related pages via \`[[wikilink]]\` / structured \`relations\` rather than duplicating prose.
- Folder overviews are computed dynamically from PostgreSQL; never create or maintain \`overview.md\` / \`_overview.md\` pseudo files.`;
  }
  return `【LLM Wiki 工作流原则】
- PostgreSQL 是 wiki 页面、目录、变更历史（\`change_sets\`）与原始档案（\`archives\`）的唯一真源；原始来源由档案库（archives）承载，不要规划或生成 wiki/sources/ 摘要页。
- 写前先搜索并读取已有页面，优先更新而非新建重复页；同一结论只保存在一个主页面，其他页面用 \`[[wikilink]]\` 与结构化 \`relations\` 关联。
- 目录概览由 PostgreSQL 实时动态聚合，禁止创建或维护 \`overview.md\` / \`_overview.md\` 伪文件。`;
}

/** L0 Block 3: Policy-aware directory & naming contract. */
export function structureBlock(docLang: string, structurePolicyMode = "report"): string {
  const isLegacy = structurePolicyMode === "legacy";
  if (docLang === "en") {
    if (isLegacy) {
      return `[Directory & Naming — Legacy Mode]
- Business pages belong in topic folders under \`wiki/\` (never as top-level \`wiki/*.md\` files); prefer reusing existing matching folders.
- Keep folder \`display_name\` and \`description\` clear so navigation remains accurate.`;
    }
    return `[Directory & Naming Contract — Pyramid Topic Tree]
- Organize \`wiki/\` and \`archives/\` symmetrically into 2–4 level lowercase English kebab-case knowledge-domain paths (\`domain/subdomain[/topic[/subtopic]]\`, matching \`^[a-z0-9]+(?:-[a-z0-9]+)*$\`). \`page_type\` and \`tags\` describe page role/nature and NEVER determine the folder path.
- Never create standalone 1-level business folders, top-level \`wiki/*.md\` pages, legacy type roots (\`concepts/\`, \`entities/\`, \`devices/\`, \`queries/\`, \`wiki/sources/\`), or archive type roots (\`experience/\`, \`knowledge/\`).
- Every folder's \`display_name\` MUST use stable human-readable noun phrases (never an empty string, bare English slug placeholder, verb phrase, or ad-hoc report title), paired with a clear "covers / excludes / boundaries" \`description\`.
- Reuse existing synonymous folders first; when creating a new folder whose ancestors do not yet exist (or lack \`display_name\`), explicitly create/declare every missing ancestor top-down before writing pages.`;
  }
  if (isLegacy) {
    return `【目录与命名 — 兼容模式（legacy）】
- 业务知识页归入 \`wiki/\` 下的主题目录（禁止写入 \`wiki/\` 顶层）；优先复用已有匹配目录。
- 保持目录 \`display_name\` 与 \`description\` 清晰准确。`;
  }
  return `【目录与命名契约 — 双树对称金字塔】
- \`wiki/\` 与 \`archives/\` 对称按「知识域 → 子域 → 专题（2–4 级金字塔）」组织，所有目录段与文件 stem 必须使用全英文小写 kebab-case（\`^[a-z0-9]+(?:-[a-z0-9]+)*$\`）；\`page_type\` 与 \`tags\` 只描述页面/档案性质，绝不决定目录。
- 禁止写入 \`wiki/\` 顶层、孤立 1 级业务目录、legacy 类型根（\`concepts/\`、\`entities/\`、\`devices/\`、\`queries/\`、\`wiki/sources/\`）或档案类型根（\`experience/\`、\`knowledge/\`）。
- 每个目录的 \`display_name\` 必须使用稳定的简体中文名词或名词短语（严禁留空、用英文 slug 占位、使用动词/动作名或按单篇报告临场造同义目录），并填写「收什么 / 不收什么 / 相邻边界」\`description\`。
- 写入前先查目录树复用已有目录；确需新建时必须自顶向下显式补齐每一层缺失祖先的中文 \`display_name\` 与边界 \`description\`。`;
}

/** L0 Block 4: Page schema, templates & granularity (7 business types, no legacy `source`). */
export function pageSchemaBlock(
  docLang: string,
  options: { detailedTemplates: boolean; reviewMode?: string } = { detailedTemplates: false },
): string {
  const showReviewThreshold = options.reviewMode !== "skip";
  if (docLang === "en") {
    if (options.detailedTemplates) {
      return `[Page Types, Frontmatter & Writing Style]
Page types (frontmatter \`type:\`) and required sections:
- entity: Overview, Key Facts, Related Concepts, Sources
- concept: Definition, Key Points, Related Entities, Sources
- synthesis: Question/Purpose, Analysis, References, Next Steps
- comparison: Comparison Dimensions, Similarities and Differences, Conclusion
- query: Question, Answer, References
- experience (\`kind: practice | pitfall | pattern\`, \`status: draft | validated | deprecated\`; \`symptoms\` required for pitfall/pattern): Applicable Scenarios, Trigger Signals, Conclusion, Prevention & Handling, Verification, Evidence, Boundaries & Failure Conditions, Sources (pitfall/pattern also include Misconceptions & Detours, Shortest Discrimination; pitfall includes Recurrence Log)
- ledger (\`status\` required): Current State, History (append-only), Sources

Frontmatter, headings & pyramid style:
- Always include \`title\`, \`type\`, \`date\` (YYYY-MM-DD), \`confidence: high | medium | low\` (default \`medium\` on initial auto-generation; never self-mark \`high\` or fabricate \`last_verified\`), \`description\`, \`tags: [...]\` (2–5 canonical tags), and \`sources: [...]\` (reference archive files as \`archive:<relative_path>\`).
- \`confidence: high\` and \`experience.status: validated\` require \`last_verified\`; set \`review_after\` for volatile knowledge (version-bound, external service, or temporary workaround pages); put legacy names/abbreviations in \`aliases: [...]\`.
- Start the body with a single H1 \`# <title>\` matching frontmatter \`title\`, and use \`##\` for all section headings (never use \`# Overview\` or \`# Definition\` as H1).
- Write in pyramid order: conclusion & applicability first, key points next, evidence & details last.
- Trailing reference sections (Related Entities/Concepts, Sources, References) are extracted into structured reference data on ingest and stripped from stored content — still generate them per template as \`[[wikilink]]\` bullet lists with optional "— annotation" notes.`;
    }
    return `[Page Classification & Granularity]
- \`experience\`: troubleshooting symptoms, root causes, pitfalls, or reusable practices/patterns. Default to 1 main \`experience\` per experience source (full symptoms/discrimination/root cause/handling/verification/boundaries) rather than splitting sub-causes into extra pages.
- \`entity\`: a single canonical concrete tool, service, system, config object, data entity, person, or organization with independently reusable facts. The title MUST be a single canonical proper noun (never report-style multi-entity titles or \`<REDACTED>\` placeholders, and never stub pages for incidental mentions).
- \`concept\`: a neutral, cross-case reusable term, protocol, mechanism, or method (do not create concept pages from incident conclusions).
- \`synthesis\` / \`comparison\`: cross-entity panoramas, comparisons, or design trade-offs linking atomic \`entity\` pages via \`[[wikilink]]\` / \`relations\`; never create \`relation\` pages. Only create \`synthesis\` when the source genuinely contains cross-cutting synthesis.
- \`ledger\`: current state + append-only history of a tracked business object (\`status\` required). \`query\`: reusable Q&A artifact placed in its relevant topic folder.${
      showReviewThreshold
        ? "\n- Review thresholds: up to 8 atomic `entity` pages per source; exceeding 8 entities, 3 non-entity business pages, 2 concepts, or 10 total pages triggers review."
        : ""
    }`;
  }

  if (options.detailedTemplates) {
    return `【页面类型、Frontmatter 与金字塔写作规范】
页面类型（frontmatter \`type:\`）与必需章节：
- entity：概述、关键事实、相关概念、来源
- concept：定义、核心要点、相关实体、来源
- synthesis：问题/目的、分析、引用、后续
- comparison：对比维度、异同、结论
- query：问题、回答、引用
- experience（必填 \`kind: practice | pitfall | pattern\`、\`status: draft | validated | deprecated\`；pitfall/pattern 必填 \`symptoms\` 现象词）：适用场景、触发信号、经验结论、预防与处理、验证方式、证据、边界与失效条件、来源（pitfall/pattern 另加「误判与弯路」「最短判别」；pitfall 另加「复发记录」）
- ledger（必填 \`status\`）：当前状态、历史（仅追加）、来源

Frontmatter、标题与表达规范：
- 必填 \`title\`（中文，专名保留 canonical 原文）、\`type\`、\`date\`（YYYY-MM-DD）、\`confidence: high | medium | low\`（首次自动生成默认 \`medium\`，禁止自标 \`high\` 或编造 \`last_verified\`）、\`description\`、\`tags: [...]\`（2–5 个规范标签）、\`sources: [...]\`（引用档案文件统一写 \`archive:<relative_path>\`）。
- \`confidence: high\` 或 \`experience.status: validated\` 必须填写 \`last_verified\`；易变知识（依赖版本、外部服务或临时规避方案的页面）按需填写 \`review_after\`；旧称/英文名/缩写填入 \`aliases: [...]\`。
- 正文首行必须使用与 frontmatter \`title\` 一致的一级标题 \`# <title>\`，所有章节标题使用 \`##\` 起步（禁止将 \`# 概述\`、\`# 定义\` 等章节名写成 H1）。
- 内容按金字塔表达：先结论与适用范围，再核心要点，最后证据与细节。
- 尾部引用章节（相关实体/概念、来源、引用）会在入库时提取为结构化引用数据并从正文剥离——仍按模板写成 \`[[wikilink]]\` 列表（可带「— 说明」标注）。`;
  }

  return `【页面类型互斥判定与原子粒度】
- \`experience\`：故障现象、排查步骤、踩坑或实践模式；每个经验 source 默认只新建 1 个主 experience（完整承载现象、判别、根因、处理、验证与边界），不要把同一故障的子因拆成多个 concept/experience 页。
- \`entity\`：可唯一指代的具象工具、服务、系统、配置对象、数据实体、人或组织且有独立事实；**标题必须是单个具象专名**（严禁拼成报告式伪 entity 如「A 与 B 拆分口径」，严禁用 \`<REDACTED>\` 建页，严禁为顺带提及的无事实术语建存根）。
- \`concept\`：可跨案例复用的中性术语、协议、机制或方法（不要用故障结论句建 concept）。
- \`synthesis\` / \`comparison\`：跨实体全景综述、对比或拆分口径，并用 \`[[wikilink]]\` / \`relations\` 指向独立原子 entity 页；普通关系不建 relation 页；除非源中存在明确综合论述，否则不建 \`synthesis\`。
- \`ledger\`：业务对象当前状态与追加历史（\`status\` 必填）；\`query\`：有长期复用价值的问答结论，归入对应知识域目录。${
    showReviewThreshold
      ? "\n- 拆分审阅阈值：单源允许拆出最多 8 个独立原子 entity 页；新增超过 8 个 entity、3 个非 entity 业务页、2 个 concept 或总计超过 10 页会转入 review，不要以凑数量为目标。"
      : ""
  }`;
}

/** L0 Block 5: Built-in secret redaction baseline. */
export function securityBlock(docLang: string, redactionTermsCount = 0): string {
  if (docLang === "en") {
    const extra =
      redactionTermsCount > 0
        ? ` This space also defines ${redactionTermsCount} custom redaction term(s) (auto-redacted on cross-space promote & notifications, and checked as lint warnings).`
        : "";
    return `[Security & Redaction Baseline]
- Never write plaintext passwords, tokens, API keys, private keys, personal contacts, or internal credentials; replace them with \`<REDACTED>\` (and never create entity pages for \`<REDACTED>\`).${extra}`;
  }
  const extra =
    redactionTermsCount > 0
      ? ` 本空间另配置了 ${redactionTermsCount} 条敏感词脱敏规则（跨空间提炼与通知自动脱敏，空间内 lint 检查告警）。`
      : "";
  return `【安全与脱敏红线】
- 严禁明文写入密码、Token、API Key、私钥、个人联系方式或内部凭据，统一脱敏为 \`<REDACTED>\`（不要为脱敏占位符建独立页面）。${extra}`;
}

/** L0 Block 6: Three-domain Wiki <-> Blueprint anti-double-write contract. */
export function blueprintAntiDoubleWriteBlock(docLang: string): string {
  if (docLang === "en") {
    return `[Three-Domain Anti-Double-Write Contract — Wiki vs Blueprint (Mirror)]
- Raw materials belong in \`archives/\`; structured system registries (entities, enums, configs, data lineage, interfaces) and architecture/flow atlases belong in **Blueprint (Mirror)**; **Wiki** carries narrative understanding, architecture decisions (ADRs), root-cause investigations, pitfalls, and practices.
- If an entity's field table, enum values, config table, data schema, or interface contract is already registered in Blueprint, DO NOT copy full field/config/enum tables into Wiki prose. Reference it via \`[[blueprint:<category>/<slug>]]\` (or \`[[blueprint:<category>/<slug>|display name]]\`) and record only the rationale, trade-offs, caveats, or usage guidance in Wiki.
- When planning pages that reference existing Blueprint assets, list their \`<category>/<slug>\` identifiers in the optional \`mirror_refs\` array.`;
  }
  return `【三域防双写契约 — Wiki 与系统蓝图（Mirror）分工】
- 原始材料归**档案库（\`archives/\`）**；结构化系统事实（实体字段字典、枚举值、配置项表、数据血缘、接口定义）与架构/流程图谱归**蓝图（Mirror）**；**Wiki** 仅承载叙事解读、架构决策（ADR）、根因排查与踩坑/实践经验。
- 若某实体字段、枚举值、配置项、数据表结构或接口契约已在蓝图登记，**严禁将完整字段表/配置表/枚举表重复抄录进 Wiki 正文**；请使用 \`[[blueprint:<category>/<slug>]]\`（或 \`[[blueprint:<category>/<slug>|别名]]\`）直接引用蓝图条目，Wiki 只写设计背景、边界取舍、排障经验与串联解读。
- 规划页面若引用已有蓝图资产，可在可选字段 \`mirror_refs\` 中列出对应的 \`<category>/<slug>\`。`;
}

/**
 * Concise read-only summary of L0 built-in contract for Space Settings UI,
 * `GET /api/v1/spaces/:id/rules`, and MCP `space_rules` / `guide`.
 */
export function systemContractSummaryMarkdown(
  docLang: string,
  policies: Pick<
    EffectiveSpacePolicies,
    "structure_policy_mode" | "effective_ingest_review_mode" | "redaction_terms_count"
  > & { mirror_enabled?: boolean },
): string {
  const isLegacy = policies.structure_policy_mode === "legacy";
  const skipReview = policies.effective_ingest_review_mode === "skip";
  if (docLang === "en") {
    const lines = [
      "- **Grounding & Fidelity**: Ground claims in `archives/` and existing `wiki/` pages; put unsupported inferences in Open Questions; search before writing and prefer updating existing pages.",
      isLegacy
        ? "- **Directory Policy (`legacy`)**: Keep business pages inside topic folders under `wiki/` (not top-level `wiki/*.md`); raw sources stay in `archives/`; never create `overview.md` / `_overview.md`."
        : `- **Dual-Tree Pyramid (\`${policies.structure_policy_mode}\`)**: Organize \`wiki/\` and \`archives/\` symmetrically into 2–4 level lowercase English kebab-case knowledge-domain paths; set human-readable noun \`display_name\` + boundary \`description\` on every folder (create missing ancestors top-down); forbid legacy roots (\`concepts/\`, \`entities/\`, \`devices/\`, \`queries/\`, \`wiki/sources/\`) and archive type roots (\`experience/\`, \`knowledge/\`); never create \`overview.md\` / \`_overview.md\`.`,
      ...(policies.mirror_enabled
        ? [
            ...(isLegacy
              ? []
              : [
                  `- **Blueprint Registry Folders (\`${policies.structure_policy_mode}\`)**: Before creating/importing Mirror registry items (\`entities\`/\`enums\`/\`configs\`/\`data\`/\`interfaces\`), inspect existing folders via \`GET /api/v1/mirror/tree\` (or MCP \`mirror_tree\`) and pass a registered kebab-case \`folder_path\` (or \`asset_folder_path\` / \`asset_folders\` on \`import-spec\`). Under \`enforce\`, empty or unregistered \`folder_path\` is rejected; create new folders top-down with human-readable \`display_name\` and \`description\` first.`,
                ]),
            `- **Three-Domain Anti-Double-Write**: Keep structured entity/enum/config/data/interface dictionaries in Blueprint and reference them from Wiki via \`[[blueprint:<category>/<slug>]]\`; do not duplicate full Blueprint tables inside Wiki prose.`,
          ]
        : []),
      `- **Page Schema & Writing**: 7 business types (\`entity\` / \`concept\` / \`synthesis\` / \`comparison\` / \`query\` / \`experience\` / \`ledger\`); atomic single proper-noun \`entity\` titles; pyramid writing (conclusion → key points → evidence); required frontmatter (\`title\`, \`type\`, \`date\`, \`confidence\`, \`description\`, \`tags\`, \`sources\`, plus \`experience\`/\`ledger\`/\`last_verified\`/\`review_after\` rules) and H1 \`# <title>\`${
        skipReview ? "." : "; default non-blocking auto-review thresholds (≤8 entities, ≤3 non-entity pages, ≤2 concepts, ≤10 total)."
      }`,
      `- **Security Baseline**: Never write plaintext secrets/tokens/keys/private credentials (use \`<REDACTED>\`)${
        policies.redaction_terms_count > 0
          ? `; ${policies.redaction_terms_count} space redaction term(s) active for promote/notify & lint warnings.`
          : "."
      }`,
    ];
    return lines.join("\n");
  }

  const lines = [
    "- **忠实性与先查后写**：事实须基于 `archives/` 与已有 `wiki/` 页面，无依据推断写入 Open Questions；写入前先查重，优先局部更新而非新建重复页。",
    isLegacy
      ? "- **目录规范（`legacy` 模式）**：业务页归入 `wiki/` 下主题目录（不写顶层）；原始来源归 `archives/`；禁止创建 `overview.md` / `_overview.md`。"
      : `- **双树对称金字塔（\`${policies.structure_policy_mode}\` 模式）**：\`wiki/\` 与 \`archives/\` 对称采用 2–4 级小写英文 kebab-case 知识域路径；每级目录必填简体中文名词 \`display_name\` 与边界 \`description\`（先自顶向下建目录再写页）；禁止 \`concepts/\`、\`entities/\`、\`devices/\`、\`queries/\`、\`wiki/sources/\` 及档案 \`experience/\`、\`knowledge/\` 类型根；禁止建 \`overview.md\` / \`_overview.md\`。`,
    ...(policies.mirror_enabled
      ? [
          ...(isLegacy
            ? []
            : [
                `- **蓝图字典目录规范（\`${policies.structure_policy_mode}\` 模式）**：向蓝图 5 类字典（\`entities\`/\`enums\`/\`configs\`/\`data\`/\`interfaces\`）写条目或 \`import-spec\` 自动拆解资产前，须先查 \`GET /api/v1/mirror/tree\`（或 MCP \`mirror_tree\`）并显式传入已注册的小写英文 kebab-case \`folder_path\`（导入图谱支持 \`asset_folder_path\` 与按资产 \`asset_folders\` 覆盖）；\`enforce\` 模式下空目录或未注册目录一律拦截，需先自顶向下建目录并填简体中文 \`display_name\` 与边界 \`description\`。`,
              ]),
          `- **三域防双写原则**：已在蓝图登记的实体字段、枚举值、配置项、数据血缘与接口定义，Wiki 仅通过 \`[[blueprint:<category>/<slug>]]\` 引用并承载叙事/ADR/踩坑经验，严禁整表抄录进 Wiki 正文。`,
        ]
      : []),
    `- **页面模型与金字塔写法**：7 类业务页（\`entity\` / \`concept\` / \`synthesis\` / \`comparison\` / \`query\` / \`experience\` / \`ledger\`），\`page_type\` 与 \`tags\` 不决定目录；实体标题须为单个具象专名；正文先结论与适用范围、再要点、最后证据；必填 frontmatter 与 \`# <title>\` 首行${
      skipReview ? "。" : "；默认单源无阻塞自动评审阈值（≤8 entity / ≤3 非 entity / ≤2 concept / ≤10 总页）。"
    }`,
    `- **安全与脱敏红线**：严禁明文写入密码、Token、API Key、私钥与个人凭据（统一写 \`<REDACTED>\`）${
      policies.redaction_terms_count > 0
        ? `；当前空间已配 ${policies.redaction_terms_count} 条脱敏词（跨空间提炼与通知自动脱敏，空间内 lint 告警）。`
        : "。"
    }`,
  ];
  return lines.join("\n");
}
