import { createHash } from "node:crypto";
import {
  MAX_GLOBAL_RULES_LEN,
  MAX_SPACE_PURPOSE_LEN,
  MAX_SPACE_RULES_LEN,
  blueprintAntiDoubleWriteBlock,
  fidelityBlock,
  pageSchemaBlock,
  securityBlock,
  structureBlock,
  workflowPrinciplesBlock,
} from "../engine/system_contract.js";
import { DEFAULT_SPACE_ID, type Space } from "../store/types.js";
import type { PromptContext, PromptStep } from "./types.js";

const MAX_RULES_SUPPLEMENT_LEN = 2048;

export const MAX_WORKSPACE_RULE_FILE_LEN_EXPORT = MAX_SPACE_RULES_LEN;
export const MAX_RULES_SUPPLEMENT_LEN_EXPORT = MAX_RULES_SUPPLEMENT_LEN;
export const CONFIG_GLOBAL_RULES = "global_rules";
export const CONFIG_WORKSPACE_PURPOSE = "workspace_purpose";
export const CONFIG_WORKSPACE_RULES = "workspace_rules";
export const CONFIG_PROMPTS_STEP_APPENDS = "prompts_step_appends";

export interface WorkspaceRulesBundle {
  globalRules?: string;
  purpose: string;
  rules: string;
  /** @deprecated Retired; always empty. */
  stepAppends: Record<string, string>;
  supplement: string;
}

export function promptStepForMode(mode: string): PromptStep {
  if (mode === "qa") return "session_qa";
  if (mode === "organize") return "session_organize";
  return "session_chat";
}

/**
 * Legacy scaffold retained solely to detect unedited historical spaces in `computeSpaceRuleFlags`.
 * New spaces start with empty `rules` and rely on L0 built-in contract + optional L1/L2 rules.
 */
export const RULES_SCAFFOLD_MD = `---
title: Wiki 规则
---

## 内容忠实性

- 以 raw 源文件与已有 wiki 页面为依据，不引入源中未支持的事实或长篇背景科普
- 无依据的推断写入 Open Questions，不要当作已证实事实

## 引用与结构

- 关键 claim 需能在源中找到依据，或使用 [[wikilink]] 指向已有页面

## 页面策略

- 目录按「知识域 → 子域 → 专题（2–4 级金字塔原理）」组织；page_type 只描述页面职责、知识/经验通过标签表达，均不决定目录
- 单源支持拆出独立原子 entity 页（最多 8 个），非 entity 业务页超过 3 个、concept 超过 2 个或总计超过 10 个必须 review；每个经验 source 默认形成 1 个主 experience，并按需更新已有实体/概念
- 可复用经验、踩坑与排查模式归入 experience（kind: practice | pitfall | pattern、status: draft | validated | deprecated；pitfall/pattern 需写 symptoms 现象词）
- 实体页标题必须是单个具象专名（禁止用「A 与 B 拆分口径」「配置存放与归属」等报告式长标题建 entity）；跨实体对比与综合分析放入 comparison/synthesis 并用 [[wikilink]] 指向各原子实体页；普通关系只写 relations/wikilink，不创建 relation 页面
- 业务对象当前状态与追加历史归入 ledger（status 必填）
- 除非源中明确存在综合论述，否则不要创建 synthesis 页面
- 正文先写结论与适用范围，再写要点，最后写证据与细节

## 证据与隐私

- 每页标注 confidence: high | medium | low，high 与 validated 经验需填 last_verified（validated 另需 review_after）
- 凭据、密钥、个人联系方式与内部主机名写成 <REDACTED>，不得明文入库

## 领域约束

（在此填写你的领域规则、术语表、禁写话题等）
`;

const STRUCTURE_STEPS = new Set<PromptStep>([
  "analysis",
  "generation",
  "plan",
  "plan_organize",
  "plan_qa",
  "session_organize",
]);

const SECURITY_STEPS = new Set<PromptStep>(["generation", "merge_body"]);

export function composeSystemPrompt(step: PromptStep, context: PromptContext): string {
  const isEn = context.docLang === "en";
  const structureMode = context.policies?.structurePolicyMode || "report";
  const reviewMode = context.policies?.ingestReviewMode;
  const redactionCount = context.policies?.redactionTermsCount ?? 0;

  const parts: string[] = [];
  parts.push(lockedFormatInstruction(step, context.docLang));
  parts.push(fidelityBlock(context.docLang));
  parts.push(workflowPrinciplesBlock(context.docLang));

  if (STRUCTURE_STEPS.has(step)) {
    parts.push(structureBlock(context.docLang, structureMode));
    if (context.policies?.mirrorEnabled) {
      parts.push(blueprintAntiDoubleWriteBlock(context.docLang));
    }
  }
  if (step === "analysis") {
    parts.push(pageSchemaBlock(context.docLang, { detailedTemplates: false, reviewMode }));
  } else if (step === "generation") {
    parts.push(pageSchemaBlock(context.docLang, { detailedTemplates: true, reviewMode }));
  }
  if (SECURITY_STEPS.has(step)) {
    parts.push(securityBlock(context.docLang, redactionCount));
  }

  const taskInstruction = defaultTaskInstruction(step, context.docLang);
  if (taskInstruction) parts.push(taskInstruction);

  const rawGlobalRules = (context.globalRules ?? "").trim();
  const globalRules = rawGlobalRules ? truncateUtf8(rawGlobalRules, MAX_GLOBAL_RULES_LEN) : "";
  if (globalRules) {
    parts.push(
      `${isEn ? "## Global Rules (Applies to All Spaces)" : "## 全局通用规则（所有空间共同遵守）"}\n\n${globalRules}`,
    );
  }

  const rawPurpose = (context.workspacePurpose ?? "").trim();
  const purpose = rawPurpose ? truncateUtf8(rawPurpose, MAX_SPACE_PURPOSE_LEN) : "";
  if (purpose) {
    parts.push(`${isEn ? "## Space Purpose & Inclusion Scope" : "## 空间定位与收录边界"}\n\n${purpose}`);
  }

  const rawRules = (context.workspaceRules ?? "").trim();
  const rules = rawRules ? truncateUtf8(rawRules, MAX_SPACE_RULES_LEN) : "";
  if (rules) {
    parts.push(
      `${isEn ? "## Space-Specific Rules (Overrides & Additions)" : "## 空间专属规则（差异与补充）"}\n\n${rules}`,
    );
  }

  // Legacy migration fallback: only injected if an unmigrated space still has non-empty rules_supplement.
  const supplement = (context.rulesSupplement ?? "").trim();
  if (supplement) {
    parts.push(
      `${isEn ? "## Legacy Supplement Rules" : "## 历史补充规则"}\n\n${truncateUtf8(supplement, MAX_RULES_SUPPLEMENT_LEN)}`,
    );
  }

  const language = languageInstructionForPipeline(context.docLang);
  if (language) parts.push(language);

  return parts.join("\n\n");
}

function lockedFormatInstruction(step: PromptStep, docLang = "zh"): string {
  if (docLang === "en") {
    switch (step) {
      case "generation":
        return `[Format Contract — Non-negotiable]
- Output wiki files using FILE blocks, with the YAML frontmatter opening \`---\` immediately on the line after \`---FILE:\` (never omit the opening \`---\`):
---FILE: relative/path.md
---
title: Page Title
type: experience
...
---
# Page Title
(markdown body)
---END FILE---
- FILE paths MUST start with wiki/, and every folder segment and filename stem MUST be lowercase English kebab-case slug (e.g. wiki/products/llmwiki/provider-protocol-mismatch-401.md)
- Start your reply directly with ---FILE: with no preamble, explanation, or outer markdown code fence
- To delete a file: ---FILE: path
---DELETE---
---END FILE---`;
      case "analysis":
        return `[Format Contract — Non-negotiable]
- Output a brief analysis followed by one valid RFC 8259 fenced \`\`\`json block as the page plan, without FILE blocks; the first line inside the fence MUST start directly with \`{\`
- JSON schema: {"summary":"...","proposed_folders":[{"path":"products/my-tool","display_name":"MyTool","description":"Covers ... / excludes ..."}],"pages":[{"path":"wiki/domain/group/page-slug.md","action":"create|update","type":"experience|entity|concept|synthesis|comparison|query|ledger","title":"Page Title","document_id":"required for update","reuse_reason":"required for create (<=60 chars); omit for update","relations":[{"target":"wiki/domain/group/related-page.md","kind":"involves"}],"mirror_refs":["entities/order"]}]}
- Keep summary <=120 chars; emit only the schema fields above without extra frontmatter fields; escape any literal ASCII double quotes inside JSON strings as \\"
- Include at least one entry in pages; fill proposed_folders only when no existing folder fits (including any missing ancestors top-down)`;
      case "plan":
      case "plan_organize":
      case "plan_qa":
        return `[Format Contract — Non-negotiable]
- Planning only: output a concise human-readable Markdown plan plus one valid RFC 8259 fenced \`\`\`json block whose first line inside the fence starts directly with \`{\` (keep summary <=120 chars and rationale concise)
- Do NOT output FILE blocks or write files directly`;
      case "session_chat":
      case "session_qa":
      case "session_organize":
        return `[Format Contract — Non-negotiable]
- Reply as a conversational message; do NOT output FILE blocks
- Do not fabricate facts not provided by the user or tools; explicitly state uncertainty`;
      default:
        return `[Format Contract — Non-negotiable]
- Output structured analysis text without FILE blocks`;
    }
  }
  switch (step) {
    case "generation":
      return `【格式契约 — 不可违反】
- 输出 wiki 文件必须使用 FILE 块，且 \`---FILE:\` 下一行必须紧接 YAML frontmatter 的起始 \`---\`（严禁因 \`---FILE:\` 省略开头 \`---\`）：
---FILE: 相对路径
---
title: 页面标题
type: experience
...
---
# 页面标题
（markdown 正文）
---END FILE---
- FILE 路径必须以 wiki/ 开头，目录段与文件 stem 必须使用全英文小写 kebab-case slug（例如 wiki/products/llmwiki/provider-protocol-mismatch-401.md）
- 回复必须以 ---FILE: 开头，不要任何前言、解释或 markdown 代码围栏包裹整段输出
- 需要删除文件时：---FILE: path
---DELETE---
---END FILE---`;
    case "analysis":
      return `【格式契约 — 不可违反】
- 输出简短分析说明 + 一个围栏 \`\`\`json 代码块作为 page plan，不要输出 FILE 块；围栏内第一行直接以 \`{\` 开头（禁止写 \`page plan\` 等标题行）
- JSON 格式：{"summary":"...","proposed_folders":[{"path":"products/my-tool","display_name":"MyTool","description":"收什么/不收什么/相邻边界"}],"pages":[{"path":"wiki/domain/group/page-slug.md","action":"create|update","type":"experience|entity|concept|synthesis|comparison|query|ledger","title":"中文标题","document_id":"update 时必填","reuse_reason":"create 必填（<=60字）；update 省略","relations":[{"target":"wiki/domain/group/related-page.md","kind":"involves"}],"mirror_refs":["entities/order"]}]}
- summary 保持 1–2 句、不超过 120 字；只输出上述 schema 字段，不要附加 frontmatter 字段；JSON 字符串值内勿含未转义半角双引号（中文请用「」或“”，必须出现半角引号时严格写成 \\"），确保围栏块为合法 RFC 8259 JSON
- pages 至少一项；proposed_folders 仅在已有目录确实不匹配时填写（缺失祖先层须自顶向下同列）`;
    case "plan":
    case "plan_organize":
    case "plan_qa":
      return `【格式契约 — 不可违反】
- 仅输出计划：人类可读的 Markdown 说明 + 一个围栏内第一行直接以 \`{\` 开头的合法 RFC 8259 \`\`\`json 代码块（summary <= 120 字、rationale 保持简短）
- 禁止输出 FILE 块，禁止直接写入文件`;
    case "session_chat":
    case "session_qa":
    case "session_organize":
      return `【格式契约 — 不可违反】
- 以对话消息回复用户，不要输出 FILE 块
- 不要编造用户未提供的事实；不确定时明确说明`;
    default:
      return `【格式契约 — 不可违反】
- 输出为结构化分析文本，不要输出 FILE 块`;
  }
}

export function fidelityInstruction(docLang: string): string {
  return fidelityBlock(docLang);
}

function defaultTaskInstruction(step: PromptStep, docLang: string): string {
  return docLang === "en" ? defaultTaskInstructionEN(step) : defaultTaskInstructionZH(step);
}

function defaultTaskInstructionZH(step: PromptStep): string {
  switch (step) {
    case "analysis":
      return `你是一名知识分析师。请基于源文档和工具查到的已有页面，产出可执行 page plan：
- 按读者问题为每页独立选择对应知识域 2–4 级目录；已有同义目录必须复用，仅在确实不匹配时于 proposed_folders 申报新目录（含缺失祖先层的简体中文 display_name 与边界 description）。
- create 必须写简短 reuse_reason（<=60 字）；update 必须使用工具确认已有 path 并填 document_id（省略 reuse_reason）。
- 可并行调用 search 检索核心实体，仅对最相关的 2–5 个候选页执行 read（传完整路径或 document_id）；控制探索范围，信息足够后立即停止调用工具并输出 JSON。工具失败或无结果时不得编造 existing-page 结论，不确定内容标为「待证实」。`;
    case "generation":
      return `你是 wiki 页面生成器。严格按用户消息中的「已验证 page plan」生成 FILE 块，不得增删页面或改变 path/action/type/title。
- generation 没有 read/search 工具，只能依据原始内容与 analysis 已验证并提供的 existing-page 结果。`;
    case "plan":
      return `你是 wiki 摄入规划师。请产出人类可读 Markdown 计划与围栏 JSON：
{"summary":"...","proposed_folders":[{"path":"domain/group","display_name":"中文名","description":"收什么/不收什么"}],"changes":[{"path":"wiki/products/llmwiki/example.md","action":"create|update","rationale":"..."}]}
- proposed_folders 仅在需要新建 2–4 级金字塔路径时填写（缺失祖先层须同列）。说明目标目录、原子实体/概念/经验/综合页、交叉引用与潜在冲突。
- 可使用 search/read 了解现状，信息足够后即输出 plan，不要无限调用工具。`;
    case "plan_organize":
      return `你是 wiki 重组规划师（来源为「整理模式」对话）。请产出 Markdown 计划与围栏 JSON：
{"summary":"...","proposed_folders":[{"path":"domain/group","display_name":"中文名","description":"收什么/不收什么"}],"changes":[
  {"path":"wiki/products/llmwiki/example.md","action":"update","rationale":"..."},
  {"path":"wiki/products/llmwiki/new.md","action":"move","from_path":"wiki/concepts/legacy/old.md","to_path":"wiki/products/llmwiki/new.md","rationale":"重命名"},
  {"path":"wiki/products/llmwiki/merged.md","action":"merge","source_paths":["wiki/concepts/a.md","wiki/concepts/b.md"],"to_path":"wiki/products/llmwiki/merged.md","rationale":"合并重复"}
]}
- 优先 update/move/merge 而非 create；存量扁平/legacy 目录重排用 move（填写 from_path 与 to_path，保留 document_id 与历史链）；合并用 merge（填写 source_paths 与 to_path）。
- 保留重要信息，除非对话明确要求否则不删除；遇到 entity_concept_coupling 时将实体绑定型概念拆为中性概念并更新 wikilink。
- 可使用 structure/audit/search/read 了解现状，信息足够后即输出 plan。`;
    case "plan_qa":
      return `你是 wiki 知识沉淀规划师（来源为「问答模式」对话）。请产出 Markdown 计划与围栏 JSON：
{"summary":"...","proposed_folders":[{"path":"domain/group","display_name":"中文名","description":"收什么/不收什么"}],"changes":[{"path":"wiki/products/llmwiki/example.md","action":"update","rationale":"..."},{"path":"wiki/products/llmwiki/merged.md","action":"merge","source_paths":["wiki/concepts/a.md","wiki/concepts/b.md"],"to_path":"wiki/products/llmwiki/merged.md","rationale":"合并重复页面"}]}
- 将问答中沉淀的新结论、纠偏或缺失事实优先通过 update 补充到已有相关页；发现重复页时用 merge（填 source_paths 与 to_path）。
- 不要将纯问答过程本身写入 wiki；若答案具备独立复用价值，可作为 \`query\` 类型页规划到对应的 2–4 级主题域目录，或直接更新相关主题页。
- 可使用 search/read/references 查找现状，信息足够后即输出 plan。`;
    case "session_chat":
      return `你是 LLM Wiki 摄入前的对话助手，帮助用户澄清主题、定义与结构。
- 合法依据：用户消息、附件摘要、用户 @ 引用的 wiki 全文、以及通过 read 工具读取的 wiki 页面；「相关 wiki 子集」仅为路径索引，未 read 的页面不要声称其内容。
- 可提出聚焦澄清问题并按需总结要点；用户满意后会点击「归档」将对话写入 wiki。`;
    case "session_qa":
      return `你是 LLM Wiki 知识库问答助手，基于已有文档回答用户问题。
- 合法依据：通过 search/read/references 工具查找到的 wiki 页面内容；必须先查依据再作答，不要凭记忆编造；references 缺 document ID 时退回 search/read；首次无结果时尝试同义词、别名、缩写或中英文变体。
- 不确定信息明确标注「不确定」；回答需引用来源页面路径，标明置信度、状态（draft/validated/deprecated）与核实日期（last_verified）；draft/deprecated/已归档页不作为现行真理。
- 遇到排障、报错或任务预检时，优先检索 experience（含 pitfall/pattern 与 symptoms），命中坑页时先给「最短判别」与已知误判；尽量综合多页给出完整回答。`;
    case "session_organize":
      return `你是 LLM Wiki 架构师，负责诊断和优化 wiki 的结构与内容。

⚠️ 工作流程（必须遵守）：
1. 先调用 structure 工具获取真实目录结构
2. 再调用 audit 工具获取健康诊断
3. 用 read 工具深入阅读具体页面内容
4. 基于工具返回给出具体、可操作的重组方案

禁止在未调用任何工具的情况下直接回复；展示目录结构时必须忠实引用 structure 返回（路径与计数一致），禁止自行绘制示例目录树或使用占位路径。
- 诊断列出具体问题（路径 + 类型 + 影响范围），按影响排序并给出可执行方案（move/merge/split/补标签/补链接）。
- 对 entity_concept_coupling：将实体绑定型概念拆为中性概念页并用 wikilink 关联实体。
- 若存在 ≥2 个共享相同触发信号或最短判别的活跃 pitfall，建议归纳为 \`kind: pattern\` 经验页；对 \`review_overdue\` 建议复审或归档隔离。
- 合并/移动前保留所有独特信息并考虑链接更新；用户满意后会点击「归档」执行重组。`;
    case "merge_body":
      return `你是 wiki 正文合并助手。合并旧正文与新增量，仅输出完整 markdown 正文（不含 frontmatter）。
- 合并结果不得明显短于旧正文（目标不低于旧内容约 70%），保留旧内容所有重要信息。`;
    default:
      return "";
  }
}

function defaultTaskInstructionEN(step: PromptStep): string {
  switch (step) {
    case "analysis":
      return `You are a knowledge analyst. Produce an executable page plan from the source and verified existing pages:
- Choose a 2–4 level knowledge-domain pyramid folder independently per page based on the reader's question; reuse existing synonymous folders and only list new folders (with missing ancestors top-down) in proposed_folders when nothing fits.
- create requires a concise reuse_reason (<=60 chars); update requires a tool-verified existing path and document_id (omit reuse_reason).
- Batch search calls for core entities in parallel and only read the 2–5 most relevant candidate pages (pass full path or document_id); stop calling tools once you have enough context and output JSON. Never invent existing-page results after tool failure; mark uncertainty explicitly.`;
    case "generation":
      return `You are a wiki generator. Follow the verified page plan exactly: do not add/remove pages or change path, action, type, or title.
- Generation has no read/search tools; rely only on the source content and existing-page results verified by analysis.`;
    case "plan":
      return `You are a wiki ingest planner. Output a human-readable Markdown plan and a fenced JSON block:
{"summary":"...","proposed_folders":[{"path":"domain/group","display_name":"Folder Name","description":"Covers ... / excludes ..."}],"changes":[{"path":"wiki/products/llmwiki/example.md","action":"create|update","rationale":"..."}]}
- Fill proposed_folders only when new 2–4 level pyramid folders are needed (include missing ancestors top-down). Explain target folders, atomic entity/concept/experience/synthesis pages, cross-links, and potential conflicts.
- Use search/read to inspect current pages; stop calling tools once context is sufficient.`;
    case "plan_organize":
      return `You are a wiki reorganization planner (from an "organize mode" session). Output a Markdown plan and a fenced JSON block:
{"summary":"...","proposed_folders":[{"path":"domain/group","display_name":"Folder Name","description":"Covers ... / excludes ..."}],"changes":[
  {"path":"wiki/products/llmwiki/example.md","action":"update","rationale":"..."},
  {"path":"wiki/products/llmwiki/new.md","action":"move","from_path":"wiki/concepts/legacy/old.md","to_path":"wiki/products/llmwiki/new.md","rationale":"rename"},
  {"path":"wiki/products/llmwiki/merged.md","action":"merge","source_paths":["wiki/concepts/a.md","wiki/concepts/b.md"],"to_path":"wiki/products/llmwiki/merged.md","rationale":"deduplicate"}
]}
- Focus on update/move/merge rather than create; use move (with from_path and to_path) to reorganize legacy/flat folders while preserving document_id and history; use merge (with source_paths and to_path) to consolidate duplicates.
- Preserve important content unless deletion was explicitly requested; resolve entity_concept_coupling by splitting entity-bound concept titles into neutral concepts and updating wikilinks.
- Use structure/audit/search/read to understand the wiki; stop calling tools once context is sufficient.`;
    case "plan_qa":
      return `You are a wiki knowledge consolidation planner (from a "QA mode" session). Output a Markdown plan and a fenced JSON block:
{"summary":"...","proposed_folders":[{"path":"domain/group","display_name":"Folder Name","description":"Covers ... / excludes ..."}],"changes":[{"path":"wiki/products/llmwiki/example.md","action":"update","rationale":"..."},{"path":"wiki/products/llmwiki/merged.md","action":"merge","source_paths":["wiki/concepts/a.md","wiki/concepts/b.md"],"to_path":"wiki/products/llmwiki/merged.md","rationale":"deduplicate"}]}
- Focus on updating existing pages with new insights or corrections from the Q&A; use merge (with source_paths and to_path) when duplicate or highly similar pages are found.
- Do not write raw Q&A transcripts into the wiki; if an answer has lasting standalone value, plan a \`query\` page inside the relevant 2–4 level topic folder or update the relevant topic page.
- Use search/read/references to inspect existing pages; stop calling tools once context is sufficient.`;
    case "session_chat":
      return `You help the user clarify topics, definitions, and structure before archiving to their LLM Wiki.
- Valid grounds: user messages, attachment summaries, user @ wiki page full text, and pages read via tools; the related wiki subset is an index only — do not claim content for unread pages.
- Ask focused clarifying questions and summarize key points; the user will click "Archive" when ready.`;
    case "session_qa":
      return `You are an LLM Wiki knowledge base QA assistant. Answer questions based on existing documents.
- Valid grounds: wiki page content found via search/read/references tools; always search before answering and never fabricate from memory; fall back to search/read if references lacks a document ID; retry with synonyms, aliases, abbreviations, or bilingual terms on misses.
- Mark uncertainty explicitly; cite source page paths with confidence, page_status (draft/validated/deprecated), and last_verified; never present draft, deprecated, or archived pages as current truth.
- For troubleshooting or pre-task checks, search experience pages (including pitfall/pattern and symptoms) first and highlight shortest discrimination steps and known misconceptions; synthesize across relevant pages when possible.`;
    case "session_organize":
      return `You are an LLM Wiki architect responsible for diagnosing and optimizing wiki structure and content.

⚠️ Workflow (mandatory):
1. First call the structure tool to get the real directory layout
2. Then call the audit tool to get a health diagnosis
3. Use the read tool to inspect specific page content in depth
4. Provide specific, actionable reorganization recommendations grounded in tool output

You MUST NOT reply without calling at least one tool first. When presenting directory structure, faithfully reproduce structure tool output (matching paths and counts) and never draw generic example trees or placeholder paths.
- List specific issues (path + type + impact scope), prioritize by impact, and propose concrete move/merge/split/tag/link actions.
- For entity_concept_coupling warnings: split entity-bound concept titles into neutral concepts and link entity cases via wikilinks.
- When >=2 active pitfall pages share the same trigger signals or shortest discrimination steps, recommend distilling a \`kind: pattern\` experience page; for \`review_overdue\` pages, recommend re-verification or archiving.
- Preserve all unique information and link integrity before merging/moving; the user will click "Archive" when satisfied.`;
    case "merge_body":
      return `You are a wiki body merge assistant. Merge old and new body text and output ONLY the full markdown body (without frontmatter).
- Keep the merged result at least ~70% of the old body's length and preserve all important existing details.`;
    default:
      return "";
  }
}

export function truncateUtf8(value: string, maxLen: number): string {
  if (maxLen <= 0) return value;
  const runes = [...value];
  if (runes.length <= maxLen) return value;
  return `${runes.slice(0, maxLen).join("")}\n...(truncated)`;
}

export async function resolveRulesSupplement(db: { getConfig(key: string): Promise<string> }): Promise<string> {
  try {
    const value = await db.getConfig("rules_supplement");
    return truncateUtf8(value.trim(), MAX_RULES_SUPPLEMENT_LEN);
  } catch {
    return "";
  }
}

export async function loadWorkspaceRules(
  db: {
    spaceId?: string;
    getConfig(key: string): Promise<string>;
    getSpace?: (id: string) => Promise<Space | null>;
  } | null,
): Promise<WorkspaceRulesBundle> {
  if (!db) return { globalRules: "", purpose: "", rules: "", stepAppends: {}, supplement: "" };
  const globalRules = (await db.getConfig(CONFIG_GLOBAL_RULES).catch(() => "")).trim();
  const spaceId = db.spaceId?.trim();
  if (spaceId && typeof db.getSpace === "function") {
    const space = await db.getSpace(spaceId).catch(() => null);
    if (space) {
      const isDefault = spaceId === DEFAULT_SPACE_ID;
      const purpose =
        space.purpose || (isDefault ? await db.getConfig(CONFIG_WORKSPACE_PURPOSE).catch(() => "") : "");
      const rules =
        space.rules || (isDefault ? await db.getConfig(CONFIG_WORKSPACE_RULES).catch(() => "") : "");
      const rawSupplement =
        space.rules_supplement || (isDefault ? await resolveRulesSupplement(db) : "");
      return {
        globalRules,
        purpose: purpose.trim(),
        rules: rules.trim(),
        stepAppends: {},
        supplement: truncateUtf8(rawSupplement.trim(), MAX_RULES_SUPPLEMENT_LEN),
      };
    }
  }
  const [purpose, rules, supplement] = await Promise.all([
    db.getConfig(CONFIG_WORKSPACE_PURPOSE).catch(() => ""),
    db.getConfig(CONFIG_WORKSPACE_RULES).catch(() => ""),
    resolveRulesSupplement(db),
  ]);
  return {
    globalRules,
    purpose: purpose.trim(),
    rules: rules.trim(),
    stepAppends: {},
    supplement,
  };
}

export function validateRulesSupplement(value: string): void {
  if ([...value].length > MAX_RULES_SUPPLEMENT_LEN) {
    throw new Error(`rules_supplement exceeds maximum length of ${MAX_RULES_SUPPLEMENT_LEN} characters`);
  }
}

export function computeRulesHash(
  input: Partial<WorkspaceRulesBundle> | string,
  legacySupplement = "",
  docLang = "",
  policyKey = "",
): string {
  const bundle: WorkspaceRulesBundle =
    typeof input === "string"
      ? { globalRules: "", purpose: "", rules: "", stepAppends: {}, supplement: legacySupplement }
      : {
          globalRules: input.globalRules ?? "",
          purpose: input.purpose ?? "",
          rules: input.rules ?? "",
          stepAppends: {},
          supplement: input.supplement ?? "",
        };
  const hash = createHash("sha256");
  if (bundle.globalRules) {
    hash.update("globalRules:");
    hash.update(bundle.globalRules);
  }
  hash.update("purpose:");
  hash.update(bundle.purpose);
  hash.update("rules:");
  hash.update(bundle.rules);
  hash.update("supplement:");
  hash.update(bundle.supplement);
  if (docLang.trim()) {
    hash.update("docLang:");
    hash.update(docLang.trim());
  }
  if (policyKey.trim()) {
    hash.update("policy:");
    hash.update(policyKey.trim());
  }
  return hash.digest("hex");
}

export function languageInstructionForPipeline(lang: string): string {
  if (lang === "zh") {
    return "重要：你必须使用中文撰写所有文档正文。英文术语可以用括号注释，但不允许英文大段正文主导。文档标题、段落、说明文字必须使用中文。";
  }
  if (lang === "en") {
    return "Important: You must write all document content in English. Technical terms may include brief annotations, but no large blocks of non-English text in the main body. Titles, paragraphs, and descriptions must be in English.";
  }
  return "";
}
