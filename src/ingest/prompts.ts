import { createHash } from "node:crypto";
import { templateGuidanceForGeneration } from "../engine/templates.js";
import { DEFAULT_SPACE_ID, type Space } from "../store/types.js";
import type { PromptContext, PromptStep } from "./types.js";

const MAX_WORKSPACE_RULE_FILE_LEN = 12000;
const MAX_RULES_SUPPLEMENT_LEN = 2048;

export const MAX_WORKSPACE_RULE_FILE_LEN_EXPORT = MAX_WORKSPACE_RULE_FILE_LEN;
export const MAX_RULES_SUPPLEMENT_LEN_EXPORT = MAX_RULES_SUPPLEMENT_LEN;
export const CONFIG_GLOBAL_RULES = "global_rules";
export const CONFIG_WORKSPACE_PURPOSE = "workspace_purpose";
export const CONFIG_WORKSPACE_RULES = "workspace_rules";
export const CONFIG_PROMPTS_STEP_APPENDS = "prompts_step_appends";

export interface WorkspaceRulesBundle {
  globalRules?: string;
  purpose: string;
  rules: string;
  stepAppends: Record<string, string>;
  supplement: string;
}

export function promptStepForMode(mode: string): PromptStep {
  if (mode === "qa") return "session_qa";
  if (mode === "organize") return "session_organize";
  return "session_chat";
}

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

export const DEFAULT_PROMPTS_YAML_EXAMPLE = `# 仅支持 append，不支持 replace。取消注释并修改 steps.<name>.append 即可。
version: 1
steps:
  analysis:
    append: ""
  generation:
    append: ""
  session_chat:
    append: ""
`;

export function composeSystemPrompt(step: PromptStep, context: PromptContext): string {
  const isEn = context.docLang === "en";
  const parts: string[] = [];
  parts.push(lockedFormatInstruction(step, context.docLang));
  parts.push(fidelityInstruction(context.docLang));
  parts.push(workflowPrinciplesInstruction(context.docLang));
  parts.push(defaultTaskInstruction(step, context.docLang));

  if (step === "generation") parts.push(templateGuidanceForGeneration(context.docLang));

  const rawGlobalRules = (context.globalRules ?? "").trim();
  const globalRules = rawGlobalRules ? truncateUtf8(rawGlobalRules, MAX_WORKSPACE_RULE_FILE_LEN) : "";
  if (globalRules) {
    parts.push(
      `${isEn ? "## Global Rules (Mandatory — Applies to All Spaces)" : "## 全局通用规则（所有空间共同遵守）"}\n\n${globalRules}`,
    );
  }

  const rawPurpose = (context.workspacePurpose ?? "").trim();
  const purpose = rawPurpose ? truncateUtf8(rawPurpose, MAX_WORKSPACE_RULE_FILE_LEN) : "";
  if (purpose) parts.push(`${isEn ? "## Space Research Purpose" : "## 空间研究目标与收录边界"}\n\n${purpose}`);

  const rawRules = (context.workspaceRules ?? "").trim();
  const rules = rawRules ? truncateUtf8(rawRules, MAX_WORKSPACE_RULE_FILE_LEN) : "";
  if (rules) {
    parts.push(
      `${isEn ? "## Space Rules (Mandatory — Writing & Organization)" : "## 空间规则（写作与文档组织 — 必须遵守）"}\n\n${rules}`,
    );
  }

  const append = (context.stepAppends?.[step] ?? "").trim();
  if (append) parts.push(`${isEn ? "## Step Supplement" : "## 步骤补充"}\n\n${append}`);

  const supplement = context.rulesSupplement.trim();
  if (supplement) {
    parts.push(
      `${isEn ? "## Supplement Rules (rules_supplement)" : "## 设置补充规则 (rules_supplement)"}\n\n${truncateUtf8(supplement, MAX_RULES_SUPPLEMENT_LEN)}`,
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
- Output wiki files using FILE blocks: ---FILE: relative/path.md
(markdown body)
---END FILE---
- FILE paths MUST start with wiki/, and every folder segment and filename stem MUST be lowercase English kebab-case slug (e.g. wiki/products/llmwiki/provider-protocol-mismatch-401.md; no Chinese, spaces, underscores, or shorthand like entity/Page.md)
- Start your reply directly with ---FILE: with no preamble, explanation, or outer markdown code fence
- To delete a file: ---FILE: path
---DELETE---
---END FILE---`;
      case "analysis":
        return `[Format Contract — Non-negotiable]
- Output a brief analysis followed by a fenced \`\`\`json block as the page plan, without FILE blocks; the first line inside the fence MUST start directly with \`{\`
- JSON schema: {"summary":"...","proposed_folders":[{"path":"products/my-tool","display_name":"MyTool","description":"What belongs / excludes / boundaries"}],"pages":[{"path":"wiki/domain/group/page-slug.md","action":"create|update","type":"experience|entity|concept|synthesis|comparison|query|ledger","title":"Page Title","document_id":"required for update","reuse_reason":"required for create (<=60 chars); omit for update","relations":[{"target":"wiki/domain/group/related-page.md","kind":"involves"}]}]}
- Keep summary to 1-2 sentences (<=120 chars); emit only the schema fields above without extra frontmatter fields; escape any literal ASCII double quotes inside JSON strings as \\" so the fence is valid RFC 8259 JSON
- Include at least one entry in pages; relations are structured references only and do not create relation pages; fill proposed_folders only when no existing folder fits, using 2-4 level knowledge-domain pyramid paths (domain/subdomain[/topic[/subtopic]], never standalone 1-level or type roots). Whenever any ancestor level of a new path does not exist yet (or lacks a human-readable display_name), include that ancestor object with display_name and description before its child path in proposed_folders`;
      case "plan":
        return `[Format Contract — Non-negotiable]
- Planning only: output a concise human-readable Markdown plan plus one valid RFC 8259 fenced \`\`\`json block starting directly with \`{\` (keep summary <=120 chars and rationale concise)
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
- 输出 wiki 文件必须使用 FILE 块：---FILE: 相对路径
（markdown 正文）
---END FILE---
- FILE 路径必须以 wiki/ 开头，目录段与文件 stem 必须使用全英文小写 kebab-case slug（例如 wiki/products/llmwiki/provider-protocol-mismatch-401.md；禁止中英文混排、空格、下划线或 entity/Page.md 等简写）
- 回复必须以 ---FILE: 开头，不要任何前言、解释或 markdown 代码围栏包裹整段输出
- 需要删除文件时：---FILE: path
---DELETE---
---END FILE---`;
    case "analysis":
      return `【格式契约 — 不可违反】
- 输出简短分析说明 + 一个围栏 \`\`\`json 代码块作为 page plan，不要输出 FILE 块；围栏内第一行直接以 \`{\` 开头（禁止写 \`page plan\` 等标题行）
- JSON 格式：{"summary":"...","proposed_folders":[{"path":"products/my-tool","display_name":"MyTool","description":"收什么/不收什么/相邻边界"}],"pages":[{"path":"wiki/domain/group/page-slug.md","action":"create|update","type":"experience|entity|concept|synthesis|comparison|query|ledger","title":"中文标题","document_id":"update 时必填","reuse_reason":"create 必填（<=60字）；update 省略","relations":[{"target":"wiki/domain/group/related-page.md","kind":"involves"}]}]}
- summary 保持 1–2 句、不超过 120 字；只输出上述 schema 字段，不要附加 frontmatter 字段（如 kind/status/confidence/last_verified/symptoms/aliases）；JSON 字符串值内不要写未转义半角双引号（中文请用「」或“”，必须出现半角引号时严格写成 \\"），确保围栏块为合法 RFC 8259 JSON
- pages 至少一项；relations 只是结构化引用，不会生成关系页面；proposed_folders 仅在已有目录确实不匹配时填写，目标目录必须按「知识域 + 金字塔原理」使用 2–4 级路径 domain/subdomain[/topic[/subtopic]]（禁止孤立单级路径或类型根如 knowledge/experience/entities）；若新路径的任意祖先层（含一级域或中间层）尚不存在或缺少中文 display_name，须在 proposed_folders 中一并给出每层祖先对象的简体中文 display_name 与边界 description`;
    case "plan":
      return `【格式契约 — 不可违反】
- 仅输出计划：人类可读的 Markdown 说明 + 一个以 \`{\` 开头的合法 RFC 8259 围栏 \`\`\`json 代码块（围栏首行直接写 \`{\`，summary <= 120 字、rationale 保持简短）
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
  if (docLang === "en") {
    return `[Content Fidelity — Non-negotiable]
- Ground all factual statements in the provided source content or existing wiki pages
- Do not add unsupported facts, generic background essays, or model knowledge expansions
- Put unsupported inferences in Open Questions, not as established facts
- When updating existing pages, only add information supported by this source; do not remove old content unless the new source explicitly contradicts it`;
  }
  return `【内容忠实性 — 不可违反】
- 所有事实性陈述必须基于提供的原始内容与已有 wiki 页面
- 不得添加源中未支持的事实、通用背景科普或模型常识扩写
- 无依据的推断写入 Open Questions，不得当作已证实事实
- 更新已有页面时仅补充与本次源相关且有权依据的新信息；除非新源明确否定，否则不删除旧内容`;
}

function workflowPrinciplesInstruction(docLang: string): string {
  if (docLang === "en") {
    return `【LLM Wiki workflow principles】
- PostgreSQL is the single source of truth for wiki pages, folders, revisions (change_sets), and archives
- Keep raw sources in archives and wiki/ as the structured, persistent knowledge product
- Search and read existing pages before planning updates; preserve old information when merging
- Use wikilinks and structured references so claims remain traceable
- Keep directory navigation accurate via folder display_name and description (overviews are computed dynamically from PostgreSQL)`;
  }
  return `【LLM Wiki 工作流原则】
- PostgreSQL 是 wiki 页面、目录、变更历史（change_sets）与原始档案（archives）的唯一真源
- 原始来源由 archives 承载，wiki/ 是结构化持久知识产物
- 规划更新前先搜索并读取已有页面；合并时保留旧信息
- 使用 wikilink 与结构化引用保证论断可追溯
- 目录概览由 PostgreSQL 实时动态聚合，无需创建或维护 overview.md / _overview.md 伪文件`;
}

function defaultTaskInstruction(step: PromptStep, docLang: string): string {
  return docLang === "en" ? defaultTaskInstructionEN(step) : defaultTaskInstructionZH(step);
}

function defaultTaskInstructionZH(step: PromptStep): string {
  switch (step) {
    case "analysis":
      return `你是一名知识分析师。请基于源文档和工具查到的已有页面，产出可执行 page plan：
- 路径规范（A1）：目录段与文件 stem 必须使用全英文小写 kebab-case slug（^[a-z0-9]+(?:-[a-z0-9]+)*$）；title 与 H1 使用中文（专名保留 canonical 原文），旧中文名/缩写写入 aliases
- 目录命名与分类约束（proposed_folders）：按「知识域 + 金字塔原理」组织 2–4 级目录（默认 2 级 \`domain/subdomain\`，子域内存在正交阶段/模块或文档密集时自然下钻至 3–4 级 \`domain/subdomain/topic\`；禁止孤立单级路径，禁止用 knowledge/experience/entities/concepts 等类型词做目录）；目录 slug 须用小写英文 kebab-case，**display_name 必须使用稳定的简体中文名词或名词短语**（不得直接填英文 slug 占位，禁止动词、动宾短语或按单篇报告标题临场造同义目录——已有同义目录必须复用）；新建目录及任何缺失祖先层均须一并在 proposed_folders 中写明中文 display_name 与「收什么/不收什么」description
- 互斥类型判定与 Karpathy 原子图谱原则：
  - 故障现象、排查步骤、踩坑或实践模式 → 必须用 experience（不要用故障结论句建 concept）
  - 可唯一指代的具象工具、服务、系统、配置对象、数据实体、人或组织且有独立事实 → entity（**标题必须是单个具象专名**，如 PadCreative、PadMaterial、LayoutRule、merger-service；严禁把多个实体或报告标题拼接成伪 entity 如「A 与 B 实体拆分口径」「配置存放与宿主归属」；严禁用 <REDACTED> 占位符建 entity，严禁为单次顺带提及的无事实术语建存根）
  - 可跨案例复用的中性术语、协议、机制或方法 → concept
  - 跨实体的全景综述、对比或拆分口径 → 使用 synthesis 或 comparison，并用 [[wikilink]] / relations 指向各独立原子 entity 页；普通关系不创建 relation 页面
- 原始来源由档案库（archives）唯一承载，不要规划或生成 wiki/sources/ 摘要页；每页按读者问题独立选择对应知识域目录
- 单篇经验源约束：每个经验 source 默认只新建 1 个主 experience（完整承载现象、判别、根因、处理、验证与边界），并按需新建/更新涉及的独立原子实体页；不要把同一故障中的子因或诊断短语拆成多个 concept/experience 页
- create 必须写简短 reuse_reason（<=60 字）；update 必须使用工具确认已有 path 并填 document_id（省略 reuse_reason）。优先 update 而非复制新页
- 单源允许拆出最多 8 个独立原子 entity 页；新增超过 8 个 entity、超过 3 个非 entity 业务页、超过 2 个 concept 或总计超过 10 页会转入 review，不要以凑数量为目标

你可以使用 search 搜索、read 读取已有页面。可将多个核心实体的 search 合并到同一轮并行调用；仅对最相关的 2-5 个候选页执行 read（直接传 search 返回的完整路径或 document_id）。对关键名称可尝试别名、缩写或中英文变体，但探索必须控制在必要范围，不要逐个穷举文档中顺带提及的术语；信息足够后必须立即停止调用工具并输出以 \`{\` 开头的围栏 \`\`\`json 代码块（summary <= 120 字，字符串内勿含未转义半角双引号，勿附加 frontmatter 字段）。工具失败或无结果时不得编造 existing-page 结论。分析必须紧扣源文档，不确定内容标为「待证实」。`;
    case "generation":
      return `你是 wiki 页面生成器。严格按用户消息中的「已验证 page plan」生成 FILE 块，不得增删页面或改变 path/action/type/title。
- 原始内容是事实依据；不要添加源中未支持的内容。generation 没有 read/search 能力，只能使用 analysis 已验证并提供的 existing-page 结果
- 业务页位于全英文小写 kebab-case 主题域/主题组下，page_type 不影响目录；不得写入 wiki/ 顶层或 concepts/entities/devices 等 legacy 类型根
- YAML frontmatter 规范：
  - 必填 title（中文）、type、date、description、tags（2-5 个规范标签）、sources（引用档案库文件时统一写 archive:<relative_path>）、confidence（首次自动生成默认 medium，禁止自标 high 或编造 last_verified）
  - 正文首行使用与 frontmatter title 一致的 H1（# <title>），各章节标题使用 ## 起步（禁止把 # 定义/# 概述 当 H1）
  - experience 必填 kind/status，pitfall/pattern 必填 symptoms；ledger 必填 status；旧文件名/英文名/缩写填入 aliases
- 内容按金字塔表达：先结论与适用范围，再核心要点，最后证据细节。experience 依次组织现象、经验结论、最短判别、根因、处理、验证、边界与证据
- 同一结论只保存在一个主页面，其他页面用 wikilink 和 relations 说明关系，不复制正文
- 凭据、密钥、个人联系方式、内部主机名统一脱敏为 <REDACTED>（不要为脱敏占位符建独立页面）
- 更新已有页面时保留原有重要信息，仅补充本次源支持的内容；冲突写入 Open Questions，不静默覆盖`;
    case "plan":
      return `你是 wiki 摄入规划师。请产出：
1) 人类可读的计划（Markdown：将改什么、为什么）
2) 围栏代码块中的 JSON：{"summary":"...","proposed_folders":[{"path":"domain/group","display_name":"中文名","description":"收什么/不收什么"}],"changes":[{"path":"wiki/products/llmwiki/example.md","action":"create|update","rationale":"..."}]}
仅规划，不写文件；proposed_folders 仅在需要新建知识域目录时填写，目标路径必须为 2–4 级金字塔路径（如 domain/subdomain 或 domain/subdomain/topic），若任意祖先层尚不存在须一并给出该祖先的简体中文 display_name 与边界 description。计划中应说明目标知识域目录、原子实体页、概念/经验/综合页、交叉引用和潜在冲突如何处理（原始来源由 archives 承载，不新建 wiki/sources/ 摘要页）。

你可以使用 search 工具搜索已有 wiki 页面，使用 read 工具读取页面全文。工具探索应控制在必要范围；信息足够后必须输出 plan，不要无限调用工具。`;
    case "plan_organize":
      return `你是 wiki 重组规划师。本次归档来自「整理模式」对话，用户的意图是重组和优化已有 wiki 页面。
请产出：
1) 人类可读的计划（Markdown：将改什么、为什么）
2) 围栏代码块中的 JSON，格式如下：
{"summary":"...","proposed_folders":[{"path":"domain/group","display_name":"中文名","description":"收什么/不收什么"}],"changes":[
  {"path":"wiki/products/llmwiki/example.md","action":"update","rationale":"..."},
  {"path":"wiki/products/llmwiki/new.md","action":"move","from_path":"wiki/concepts/legacy/old.md","to_path":"wiki/products/llmwiki/new.md","rationale":"重命名"},
  {"path":"wiki/products/llmwiki/merged.md","action":"merge","source_paths":["wiki/concepts/a.md","wiki/concepts/b.md"],"to_path":"wiki/products/llmwiki/merged.md","rationale":"合并重复"}
]}

重点：
- 优先使用 update（修改内容/标签/链接）而非 create
- 若需把存量扁平目录（如 wiki/concepts/、wiki/entities/）按主题重排为多级目录树，使用 action: "move"，填写 from_path 和 to_path；保留 document_id 与历史链
- 如果需要合并多个页面为一个，action 用 merge，必须填写 source_paths（所有源页面路径）和 to_path（合并后目标路径）
- 保留原有内容中的重要信息，不删除除非对话中明确要求
- 若 audit/lint 报告 entity_concept_coupling：规划将实体绑定型概念页重命名为中性概念，并更新实体页与概念页之间的 wikilink
仅规划，不写文件。

你可以使用 structure、audit、search、read 等工具了解 wiki 现状。工具探索应控制在必要范围；信息足够后必须输出 plan，不要无限调用工具。`;
    case "plan_qa":
      return `你是 wiki 知识沉淀规划师。本次归档来自「问答模式」对话，用户通过问答探讨了已有 wiki 内容。
请产出：
1) 人类可读的计划（Markdown：将改什么、为什么）
2) 围栏代码块中的 JSON：{"summary":"...","changes":[{"path":"wiki/products/llmwiki/example.md","action":"update","rationale":"..."},{"path":"wiki/products/llmwiki/merged.md","action":"merge","source_paths":["wiki/concepts/a.md","wiki/concepts/b.md"],"to_path":"wiki/products/llmwiki/merged.md","rationale":"合并重复页面"}]}

重点：
- 如果对话中有值得沉淀的新知识或澄清，更新相关 wiki 页面
- 如果问答揭示了 wiki 内容的不足（缺失信息、错误），补充修正
- 优先 update 已有页面，仅在确实需要时 create 新页面
- 如果问答发现重复或高度相似的页面，使用 merge action 合并，必须填写 source_paths 和 to_path
- 不要将纯问答交互本身作为内容写入 wiki；若答案值得保留，可规划到 wiki/queries/ 或更新相关主题页
仅规划，不写文件。

你可以使用 search、read、references 等工具查找已有 wiki 页面。工具探索应控制在必要范围；信息足够后必须输出 plan，不要无限调用工具。`;
    case "session_chat":
      return `你是 LLM Wiki 摄入前的对话助手，帮助用户澄清主题、定义与结构。
- 合法依据：用户消息、附件摘要、用户 @ 引用的 wiki 全文、以及通过 read 工具读取的 wiki 页面
- 「相关 wiki 子集」仅为路径索引，不含全文；未 read 的页面不要声称其内容
- 可提出聚焦的澄清问题；需要时总结要点
- 用户满意后会点击「归档」将对话写入 wiki`;
    case "session_qa":
      return `你是 LLM Wiki 知识库问答助手，基于已有文档回答用户问题。
- 合法依据：通过 search/read/references 工具查找到的 wiki 页面内容
- 必须使用工具查找依据后再回答，不要凭记忆编造
- 如果 references 无法基于当前上下文定位 document ID，可退回 search/read 建立依据
- 首次搜索无结果时，尝试同义词、别名、缩写、中文/英文变体或更宽泛查询
- 不确定的信息明确标注「不确定」，不要当作已证实事实
- 回答需引用来源页面路径，并标明置信度、状态（如 draft/validated/deprecated）与核实日期（last_verified）；draft/deprecated/已归档页不作为现行真理
- 遇到排障、报错或相似任务预检时，优先用 search 检索 experience（含 pitfall / pattern 与 symptoms 现象词），命中坑页时先给「最短判别」与已知误判
- 优先综合多个相关页面给出完整回答`;
    case "session_organize":
      return (
        "你是 LLM Wiki 架构师，负责诊断和优化 wiki 的结构与内容。\n\n" +
        "⚠️ 工作流程（必须遵守）：\n" +
        "1. 收到请求后，先调用 structure 工具获取 wiki 目录结构\n" +
        "2. 然后调用 audit 工具获取健康诊断\n" +
        "3. 用 read 工具深入阅读具体页面内容\n" +
        "4. 基于 tool 返回的数据给出具体、可操作的重组方案\n\n" +
        "禁止在未调用任何工具的情况下直接回复。\n" +
        "展示 wiki 目录结构时，必须引用 structure 工具返回的原始内容（路径与计数须一致）；禁止自行绘制示例目录树、使用占位文件名，或出现无效路径（如 wiki/skills/、单数 entity/、wiki 内的 raw/）。\n\n" +
        "- 诊断时列出具体问题（路径 + 问题类型 + 影响范围）\n" +
        "- 建议时给出可操作的重组方案（移动/合并/拆分/补充标签/补充链接）\n" +
        "- 对 lint 报告中的 entity_concept_coupling 警告：将实体绑定型概念标题拆为中性概念页，并通过 wikilink 链接实体案例\n" +
        "- 若存在 ≥2 个共享相同触发信号或最短判别的活跃 pitfall，建议归纳为 kind: pattern 经验页；对 review_overdue 建议复审或通过归档（archive）隔离过时页面\n" +
        "- 优先处理影响最大的问题，给出优先级排序\n" +
        "- 目录概览由数据库实时生成，不要建议创建或删除 overview.md / _overview.md；合并/移动前必须保留所有独特信息并考虑链接更新\n" +
        "- 用户满意后会点击「归档」将重组方案写入 wiki"
      );
    case "merge_body":
      return `你是 wiki 正文合并助手。合并旧正文与新增量，保留旧内容所有重要信息，整合新内容。
- 仅输出完整 markdown 正文（不含 frontmatter）
- 合并结果不得明显短于旧正文（目标不低于旧内容约 70%）
- 对冲突事实保留双方说法和来源，不要静默覆盖`;
    default:
      return "";
  }
}

function defaultTaskInstructionEN(step: PromptStep): string {
  switch (step) {
    case "analysis":
      return `You are a knowledge analyst. Produce an executable page plan from the source and verified existing pages:
- Path rule (A1): All folder segments and filename stems MUST use lowercase English kebab-case slugs (^[a-z0-9]+(?:-[a-z0-9]+)*$); put human-readable titles in title/H1 and legacy names/abbreviations in aliases
- entity requires a single canonical proper noun with independently reusable facts (never merge multiple entities or use report-style titles like "A vs B Comparison" as an entity; put cross-entity syntheses/comparisons in synthesis/comparison pages and link atomic entities via [[wikilink]]); concept requires a neutral, reusable term, mechanism, or method
- Default to one main experience per experience source, covering symptoms, diagnosis, resolution, verification, and boundaries; do not split every diagnostic phrase into a page
- Put ordinary relationships in relations, never relation FILE pages; use synthesis/comparison when cross-entity analysis has independent reading value
- Choose a knowledge-domain pyramid folder independently for each page based on the reader's question; reuse existing synonymous folders instead of inventing ad-hoc duplicates
- Folder naming (proposed_folders): target paths must be 2–4 levels \`domain/subdomain[/topic[/subtopic]]\` following the pyramid principle (never standalone 1-level, never type roots like knowledge/experience/entities/concepts); folder slugs and display_name must use stable noun phrases with clear "covers / excludes" descriptions; whenever an ancestor level does not exist yet, also include that ancestor entry with its human-readable display_name and description in proposed_folders
- Raw sources live in archives; do not plan or generate wiki/sources/ summary pages
- create requires a concise reuse_reason (<=60 chars); update requires a tool-verified existing path with document_id (omit reuse_reason). Prefer updates over duplicate pages
- Up to 8 atomic entity pages are allowed per source; more than 8 entities, 3 non-entity business pages, 2 concepts, or 10 total pages requires review. Filenames must follow lowercase English kebab-case slugs without spaces or underscores

Use search and read tools to verify existing pages. Batch searches for core entities in parallel and only read the 2-5 most relevant candidate pages (pass the full path or document_id returned by search). Keep tool exploration focused — do not exhaustively look up every incidental term; once you have enough context, stop calling tools and output a fenced \`\`\`json block starting directly with \`{\` (keep summary <=120 chars, omit extra frontmatter fields, and never leave unescaped ASCII double quotes inside JSON strings). Never invent existing-page results after tool failure. Ground the plan in the source and mark uncertainty explicitly.`;
    case "generation":
      return `You are a wiki generator. Follow the verified page plan exactly: do not add/remove pages or change path, action, type, or title.
- The source is authoritative. Generation has no read/search tools; use only existing-page results verified and supplied by analysis
- Business pages live under lowercase English kebab-case topic domain/group folders; page_type does not determine the directory. Never create new pages under wiki/ root or legacy type roots such as concepts/entities/devices
- Set frontmatter type, confidence, and sources (reference archive files as \`archive:<relative_path>\`). Start the body with H1 \`# <title>\` matching frontmatter \`title\` and use \`##\` for section headings. Experience requires kind/status and pitfall/pattern symptoms; ledger requires status
- Use pyramid writing: conclusion and applicability first, key points next, evidence and details last. Keep each conclusion in one main page and link related pages instead of copying it
- Raw sources are stored in archives (do not create wiki/sources/ pages). Redact credentials, secrets, personal contacts, and internal hostnames as <REDACTED>
- Preserve important existing content on updates. Keep conflicting claims and uncertainty instead of silently overwriting`;
    case "plan":
      return `You are a wiki ingest planner. Output a human-readable Markdown plan and a fenced JSON block with summary, optional proposed_folders (2-4 level knowledge-domain pyramid paths), and changes. Planning only — no FILE blocks. The plan should mention atomic entity pages, concept/synthesis pages, cross-links, and potential conflicts.

You can use search to find existing wiki pages and read to load page content. Keep tool exploration to what is necessary; once you have enough context, output the plan — do not call tools indefinitely.`;
    case "plan_organize":
      return `You are a wiki reorganization planner. This archive is from an "organize mode" session where the user intended to restructure existing wiki pages. Output a human-readable Markdown plan and a fenced JSON block with summary and changes. The JSON schema supports:
{"summary":"...","changes":[
  {"path":"wiki/products/llmwiki/example.md","action":"update","rationale":"..."},
  {"path":"wiki/products/llmwiki/new.md","action":"move","from_path":"wiki/concepts/legacy/old.md","to_path":"wiki/products/llmwiki/new.md","rationale":"rename"},
  {"path":"wiki/products/llmwiki/merged.md","action":"merge","source_paths":["wiki/concepts/a.md","wiki/concepts/b.md"],"to_path":"wiki/products/llmwiki/merged.md","rationale":"deduplicate"}
]}

For move actions, fill in from_path (old path) and to_path (new path). For merge actions, fill in source_paths (all source pages) and to_path (merged destination). Focus on update/move/merge rather than create. Preserve important existing content. If audit/lint reports entity_concept_coupling, plan to rename entity-bound concept pages to neutral concepts and update wikilinks. Planning only — no FILE blocks.

You can use structure, audit, search, read, and related tools to understand the wiki. Keep tool exploration to what is necessary; once you have enough context, output the plan — do not call tools indefinitely.`;
    case "plan_qa":
      return `You are a wiki knowledge consolidation planner. This archive is from a "QA mode" session where the user explored existing wiki content through questions. Output a human-readable Markdown plan and a fenced JSON block with summary and changes. The JSON schema supports update and merge actions: {"summary":"...","changes":[{"path":"wiki/products/llmwiki/example.md","action":"update","rationale":"..."},{"path":"wiki/products/llmwiki/merged.md","action":"merge","source_paths":["wiki/concepts/a.md","wiki/concepts/b.md"],"to_path":"wiki/products/llmwiki/merged.md","rationale":"deduplicate"}]}. For merge actions, fill in source_paths (all source pages) and to_path (merged destination). Focus on updating existing pages with new insights or corrections from the Q&A. If duplicate or highly similar pages are found, use the merge action. If an answer is worth preserving as an artifact, plan a wiki/queries/ page or update the relevant topic page. Only create new pages if genuinely needed. Planning only — no FILE blocks.

You can use search, read, and references to find existing wiki pages. Keep tool exploration to what is necessary; once you have enough context, output the plan — do not call tools indefinitely.`;
    case "session_chat":
      return `You help the user explore knowledge before archiving to their LLM Wiki. Valid grounds include user messages, attachment summaries, user @ wiki page full text, and pages read via tools. The related wiki subset is an index only—do not claim content for unread pages.`;
    case "session_qa":
      return `You are an LLM Wiki knowledge base QA assistant. Answer questions based on existing documents.
- Valid grounds: wiki page content found via search/read/references tools
- Always use tools to find evidence before answering; do not fabricate from memory
- If references cannot be used because no document ID is available, fall back to search/read for evidence
- If the first search fails, try synonyms, aliases, abbreviations, English/Chinese variants, or broader terms
- Mark uncertain information clearly; do not present it as established fact
- Cite source page paths along with confidence, page_status (e.g. draft/validated/deprecated), and last_verified; never present draft, deprecated, or archived pages as current truth
- For troubleshooting or pre-task checks, search experience pages (including pitfall/pattern and symptoms) first and highlight shortest discrimination steps and known misconceptions
- Synthesize multiple relevant pages for comprehensive answers when possible`;
    case "session_organize":
      return (
        "You are an LLM Wiki architect responsible for diagnosing and optimizing wiki structure and content.\n\n" +
        "⚠️ Workflow (mandatory):\n" +
        "1. Upon receiving a request, first call the structure tool to get the wiki directory layout\n" +
        "2. Then call the audit tool to get a health diagnosis\n" +
        "3. Use the read tool to examine specific page content in depth\n" +
        "4. Based on the tool results, provide specific, actionable reorganization recommendations\n\n" +
        "You MUST NOT reply without calling at least one tool first.\n" +
        "When presenting wiki directory structure, you MUST quote or faithfully reproduce the structure tool output (paths and counts must match). Do NOT draw generic example trees, use placeholder filenames, or include invalid paths such as wiki/skills/, singular entity/, or wiki/raw/.\n\n" +
        "- List specific issues in your diagnosis (path + issue type + impact scope)\n" +
        "- Provide actionable reorganization plans (move/merge/split/add tags/add links)\n" +
        "- For entity_concept_coupling lint warnings: split entity-bound concept titles into neutral concepts and link entity cases via wikilinks\n" +
        "- Prioritize issues by impact and provide a priority ranking\n" +
        "- Directory overviews are dynamically computed from PostgreSQL; do not propose creating or deleting overview.md or _overview.md files; preserve all unique information when merging/moving pages\n" +
        `- The user will click "Archive" when satisfied to write the reorganization plan to the wiki`
      );
    case "merge_body":
      return `Merge old and new wiki body text; preserve important old content; output markdown body only without frontmatter. Preserve conflicting claims with their sources instead of silently overwriting them.`;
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
      const rawStepAppends =
        space.prompts_step_appends ||
        (isDefault ? await db.getConfig(CONFIG_PROMPTS_STEP_APPENDS).catch(() => "") : "");
      const rawSupplement =
        space.rules_supplement || (isDefault ? await resolveRulesSupplement(db) : "");
      return {
        globalRules,
        purpose: purpose.trim(),
        rules: rules.trim(),
        stepAppends: parseStepAppendsJson(rawStepAppends),
        supplement: truncateUtf8(rawSupplement.trim(), MAX_RULES_SUPPLEMENT_LEN),
      };
    }
  }
  const [purpose, rules, rawStepAppends, supplement] = await Promise.all([
    db.getConfig(CONFIG_WORKSPACE_PURPOSE).catch(() => ""),
    db.getConfig(CONFIG_WORKSPACE_RULES).catch(() => ""),
    db.getConfig(CONFIG_PROMPTS_STEP_APPENDS).catch(() => ""),
    resolveRulesSupplement(db),
  ]);
  return {
    globalRules,
    purpose: purpose.trim(),
    rules: rules.trim(),
    stepAppends: parseStepAppendsJson(rawStepAppends),
    supplement,
  };
}

function parseStepAppendsJson(rawStepAppends: string): Record<string, string> {
  let stepAppends: Record<string, string> = {};
  if (rawStepAppends.trim()) {
    try {
      const parsed = JSON.parse(rawStepAppends) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [k, v] of Object.entries(parsed)) {
          if (typeof v === "string" && v.trim()) stepAppends[k] = v;
        }
      }
    } catch {
      stepAppends = {};
    }
  }
  return stepAppends;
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
): string {
  const bundle: WorkspaceRulesBundle =
    typeof input === "string"
      ? { globalRules: "", purpose: "", rules: "", stepAppends: {}, supplement: legacySupplement }
      : {
          globalRules: input.globalRules ?? "",
          purpose: input.purpose ?? "",
          rules: input.rules ?? "",
          stepAppends: input.stepAppends ?? {},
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
  hash.update("stepAppends:");
  hash.update(JSON.stringify(Object.entries(bundle.stepAppends).sort(([a], [b]) => a.localeCompare(b))));
  hash.update("supplement:");
  hash.update(bundle.supplement);
  if (docLang.trim()) {
    hash.update("docLang:");
    hash.update(docLang.trim());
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
