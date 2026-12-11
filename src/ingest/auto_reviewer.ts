import type { IngestRunner } from "../harness/ingest_runner.js";
import { parseJsonWithRepair } from "./json_repair.js";
import {
  parseAnalysisPagePlan,
  type AnalysisPagePlan,
  type ReviewTriggerCode,
} from "./page_plan.js";
import type { JobRecorder } from "./types.js";

export type AutoReviewDecision = "approve" | "revise" | "escalate";

export interface AutoReviewInput {
  runner: IngestRunner;
  sourceName: string;
  sourceContent: string;
  folderTreeContext: string;
  plan: AnalysisPagePlan;
  triggerCode: ReviewTriggerCode;
  triggerReason: string;
  docLang?: string;
  globalRules?: string;
  spacePurpose?: string;
  spaceRules?: string;
  structurePolicyMode?: string;
  recorder?: JobRecorder | null;
}

export interface AutoReviewResult {
  decision: AutoReviewDecision;
  reason: string;
  revisedPlan?: AnalysisPagePlan;
  rawText: string;
}

interface RawAutoReviewResponse {
  decision?: unknown;
  reason?: unknown;
  revised_plan?: unknown;
}

const MAX_SOURCE_CHARS = 8000;
const MAX_REVIEW_RULE_CHARS = 2000;

function truncateReviewRule(raw: string | undefined): string {
  const clean = (raw ?? "").trim();
  if (!clean) return "";
  const runes = [...clean];
  if (runes.length <= MAX_REVIEW_RULE_CHARS) return clean;
  return `${runes.slice(0, MAX_REVIEW_RULE_CHARS).join("")}\n...(truncated)`;
}

export async function runAutoReview(input: AutoReviewInput): Promise<AutoReviewResult> {
  const isEn = input.docLang === "en";
  const baseSystemPrompt = isEn
    ? "You are the knowledge base ingest auto-reviewer. Perform a single-turn structured review without calling tools, and output ONLY one valid RFC 8259 fenced ```json block (first line inside fence must start with `{`).\n" +
      'JSON schema: {"decision":"approve|revise|escalate","reason":"<=120 char English conclusion","revised_plan":{...required only when decision=revise, same schema as input page plan}}\n' +
      "Review criteria:\n" +
      "1. If triggered by page/concept count: check whether one experience or sub-cause is over-split or if entities are merged into report-style titles; if it can be cleanly restructured (atomic entity pages + synthesis), output revise with revised_plan; if the source genuinely contains multiple independent reusable items with clear reuse_reason, output approve; if high-risk conflict or unclear, output escalate.\n" +
      "2. If triggered by proposed_folders: check if an existing synonymous folder fits (if so, revise to reuse existing folder); otherwise verify proposed_folders[].path is a 2-4 level lowercase English kebab-case knowledge-domain pyramid path (never 1-level or type roots) with clear boundaries.\n" +
      "3. Honor any provided Global Rules, Space Purpose, and Space Rules below when judging inclusion boundaries, folder choices, and page granularity.\n" +
      "4. Conservative rule: when uncertain or noticing delete/overwrite/schema risk, output escalate."
    : "你是知识库摄入自动评审员。你只做单轮结构化评审，不调用工具，只输出一个合法 RFC 8259 围栏 ```json 代码块（首行直接以 `{` 开头）。\n" +
      'JSON 格式：{"decision":"approve|revise|escalate","reason":"<=120字中文结论","revised_plan":{...仅 decision=revise 时必填，结构与输入 page plan 相同}}\n' +
      "评审准则：\n" +
      "1. 若因页数/concept 过多触发：检查是否把同一经验或子原因过度拆页，或把多个实体缝进了报告式伪实体页；若可合理重组（原子实体页 + 综合页），输出 revise 并给出 revised_plan；若源文档确实包含多条独立高复用知识且复用理由充分，输出 approve；若存在高风险冲突或无法判断，输出 escalate。\n" +
      "2. 若因提议新建目录触发：对照当前目录树检查是否已有同义知识域目录可复用（有则输出 revise 将页面迁回已有目录）；否则检查 proposed_folders[].path 是否为 2–4 级全英文小写 kebab-case 知识域金字塔名词路径（禁止单级路径与类型根）且边界清晰，合规即输出 approve，小瑕疵可 revise 修正，拿不准或风险高则输出 escalate。\n" +
      "3. 裁决时必须遵守下方给出的全局规则、空间研究目标与空间专属规则（如收录边界、目录归属与页面粒度约束）。\n" +
      "4. 保守原则：有任何不确定、疑似删除/覆盖风险或 schema 疑问，优先输出 escalate 转交人工。";

  const ruleParts: string[] = [baseSystemPrompt];
  if (input.structurePolicyMode) {
    ruleParts.push(
      isEn
        ? `Effective structure_policy_mode: \`${input.structurePolicyMode}\``
        : `当前生效目录策略（structure_policy_mode）：\`${input.structurePolicyMode}\``,
    );
  }
  const globalRules = truncateReviewRule(input.globalRules);
  if (globalRules) {
    ruleParts.push(`${isEn ? "## Global Rules" : "## 全局通用规则"}\n\n${globalRules}`);
  }
  const spacePurpose = truncateReviewRule(input.spacePurpose);
  if (spacePurpose) {
    ruleParts.push(`${isEn ? "## Space Purpose & Inclusion Scope" : "## 空间研究目标与收录边界"}\n\n${spacePurpose}`);
  }
  const spaceRules = truncateReviewRule(input.spaceRules);
  if (spaceRules) {
    ruleParts.push(`${isEn ? "## Space Rules" : "## 空间专属规则"}\n\n${spaceRules}`);
  }
  const systemPrompt = ruleParts.join("\n\n");

  const sourcePreview =
    input.sourceContent.length > MAX_SOURCE_CHARS
      ? `${input.sourceContent.slice(0, MAX_SOURCE_CHARS)}\n...(truncated)`
      : input.sourceContent;

  const userPrompt = (
    isEn
      ? [
          `Source file: **${input.sourceName}**`,
          `Trigger type: \`${input.triggerCode}\``,
          `Trigger reason: ${input.triggerReason}`,
          input.folderTreeContext ? input.folderTreeContext : "Current folder tree: no registered folders",
          `Page plan to review:\n\`\`\`json\n${JSON.stringify(input.plan, null, 2)}\n\`\`\``,
          `Source preview:\n${sourcePreview}`,
        ]
      : [
          `源文件：**${input.sourceName}**`,
          `触发类型：\`${input.triggerCode}\``,
          `触发原因：${input.triggerReason}`,
          input.folderTreeContext ? input.folderTreeContext : "当前目录树：暂无已登记目录",
          `待评审 page plan：\n\`\`\`json\n${JSON.stringify(input.plan, null, 2)}\n\`\`\``,
          `原始内容摘要：\n${sourcePreview}`,
        ]
  ).join("\n\n");

  let rawText = "";
  try {
    const res = await input.runner.runTextTurn({
      step: "auto_review",
      purpose: "review",
      systemPrompt,
      userPrompt,
      temperature: 0,
      recorder: input.recorder,
    });
    rawText = res.text ?? "";
  } catch (error) {
    return {
      decision: "escalate",
      reason: `自动评审调用失败，已转人工审阅：${errorMessage(error)}`,
      rawText,
    };
  }

  const parsed = parseJsonWithRepair<RawAutoReviewResponse>(
    rawText,
    (val) => val !== null && typeof val === "object" && !Array.isArray(val) && "decision" in val,
  );
  if (!parsed) {
    return {
      decision: "escalate",
      reason: "自动评审输出无法解析为有效 JSON，已转人工审阅",
      rawText,
    };
  }

  const rawDecision = typeof parsed.value.decision === "string" ? parsed.value.decision.trim().toLowerCase() : "";
  const reason =
    typeof parsed.value.reason === "string" && parsed.value.reason.trim()
      ? parsed.value.reason.trim()
      : "自动评审未提供说明";

  if (rawDecision === "approve") {
    return { decision: "approve", reason, rawText };
  }
  if (rawDecision === "escalate") {
    return { decision: "escalate", reason, rawText };
  }
  if (rawDecision === "revise") {
    if (!parsed.value.revised_plan || typeof parsed.value.revised_plan !== "object") {
      return {
        decision: "escalate",
        reason: `自动评审选择 revise 但缺少 revised_plan，已转人工审阅（原说明：${reason}）`,
        rawText,
      };
    }
    try {
      const revisedPlan = parseAnalysisPagePlan(JSON.stringify(parsed.value.revised_plan), {
        enforceReviewThreshold: false,
      });
      return { decision: "revise", reason, revisedPlan, rawText };
    } catch (error) {
      return {
        decision: "escalate",
        reason: `自动评审修订计划未通过格式校验，已转人工审阅：${errorMessage(error)}`,
        rawText,
      };
    }
  }

  return {
    decision: "escalate",
    reason: `自动评审返回未知裁决 "${rawDecision || "(empty)"}"，已转人工审阅`,
    rawText,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
