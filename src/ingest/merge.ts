import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { rollForwardReviewAfter } from "../engine/frontmatter.js";
import type { IngestRunner } from "../harness/ingest_runner.js";
import { diffMergeBody } from "./diff_merge.js";
import { composeSystemPrompt } from "./prompts.js";
import type { MergeContext } from "./types.js";

const MERGE_MIN_BODY_RATIO = 0.7;
const WIKI_FRONTMATTER_RE = /^---[ \t]*\n([\s\S]+?\n)---[ \t]*\n([\s\S]*)$/;

const LOCKED_FRONTMATTER_KEYS = [
  "type",
  "title",
  "created",
  "origin",
  "captured_at",
  "archived_at",
  "archive_reason",
  "superseded_by",
];
const UNION_FRONTMATTER_KEYS = ["tags", "aliases", "sources", "related", "symptoms"];
const PREFER_NEW_IF_SET_KEYS = [
  "date",
  "description",
  "confidence",
  "status",
  "kind",
  "last_verified",
  "review_after",
];

function splitWikiPage(content: string): { frontmatter: string; body: string; hasFrontmatter: boolean } {
  const match = WIKI_FRONTMATTER_RE.exec(content);
  if (!match) return { frontmatter: "", body: content, hasFrontmatter: false };
  return { frontmatter: match[1] ?? "", body: match[2] ?? "", hasFrontmatter: true };
}

function joinWikiPage(frontmatter: string, body: string): string {
  if (!frontmatter) return body;
  return `---\n${frontmatter.replace(/\n$/, "")}\n---\n${body}`;
}

function parseYamlMap(text: string): Record<string, unknown> {
  const trimmed = text.trim();
  if (!trimmed) return {};
  try {
    const parsed = parseYaml(trimmed);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function marshalYamlMap(value: Record<string, unknown>): string {
  if (Object.keys(value).length === 0) return "";
  return stringifyYaml(value);
}

function isEmptyYamlValue(value: unknown): boolean {
  if (value == null) return true;
  if (typeof value === "string") return value.trim() === "";
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

function stringSliceFromYaml(value: unknown): string[] {
  if (value == null) return [];
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === "string" && item.trim() !== "");
  }
  if (typeof value === "string" && value.trim() !== "") return [value];
  return [];
}

function unionStringSlices(a: string[], b: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const slice of [a, b]) {
    for (const raw of slice) {
      const value = raw.trim();
      if (!value || seen.has(value)) continue;
      seen.add(value);
      out.push(value);
    }
  }
  return out;
}

export function mergeFrontmatter(
  oldYaml: string,
  newYaml: string,
  options: { unlockTypeAndTitle?: boolean } = {},
): string {
  const oldMap = parseYamlMap(oldYaml);
  const newMap = parseYamlMap(newYaml);
  const out: Record<string, unknown> = { ...oldMap, ...newMap };

  for (const key of LOCKED_FRONTMATTER_KEYS) {
    if (options.unlockTypeAndTitle && (key === "type" || key === "title")) continue;
    const value = oldMap[key];
    if (key in oldMap && !isEmptyYamlValue(value)) out[key] = value;
  }
  for (const key of UNION_FRONTMATTER_KEYS) {
    out[key] = unionStringSlices(stringSliceFromYaml(oldMap[key]), stringSliceFromYaml(newMap[key]));
  }
  for (const key of PREFER_NEW_IF_SET_KEYS) {
    if (key in newMap && !isEmptyYamlValue(newMap[key])) {
      out[key] = newMap[key];
    } else if (key in oldMap) {
      out[key] = oldMap[key];
    }
  }
  if (!isEmptyYamlValue(newMap.last_verified) && isEmptyYamlValue(newMap.review_after)) {
    const asIso = (v: unknown) =>
      v instanceof Date ? v.toISOString().slice(0, 10) : typeof v === "string" ? v.trim() : "";
    const rolled = rollForwardReviewAfter({
      oldLastVerified: asIso(oldMap.last_verified),
      oldReviewAfter: asIso(oldMap.review_after),
      newLastVerified: asIso(newMap.last_verified),
    });
    if (rolled) out.review_after = rolled;
  }
  return marshalYamlMap(out);
}

function runeLength(value: string): number {
  return [...value].length;
}

export async function mergeBodyLLM(
  runner: IngestRunner | null,
  docLang: string,
  recorder: MergeContext["recorder"],
  oldBody: string,
  newBody: string,
  rules?: { globalRules?: string; workspacePurpose?: string; workspaceRules?: string; rulesSupplement?: string },
): Promise<string> {
  if (!runner) throw new Error("LLM runner not configured for body merge");
  if (oldBody === newBody) return oldBody;

  const oldLen = runeLength(oldBody);
  const systemMessage = composeSystemPrompt("merge_body", {
    workspace: "",
    docLang,
    rulesSupplement: rules?.rulesSupplement ?? "",
    globalRules: rules?.globalRules,
    workspacePurpose: rules?.workspacePurpose,
    workspaceRules: rules?.workspaceRules,
  });
  const userMessage =
    docLang === "en"
      ? `Merge the following wiki page body, preserving all important existing information while integrating new content.\n` +
        `Output ONLY the full markdown body (without frontmatter).\n` +
        `Existing body length: ${oldLen} chars. Merged result must not be shorter than 70% of existing content.\n\n` +
        `## Existing Body\n\n${oldBody}\n\n## New Body\n\n${newBody}`
      : `合并以下 wiki 页面正文，保留旧内容所有重要信息，整合新内容增量。\n` +
        `仅输出完整 markdown 正文（不含 frontmatter）。\n` +
        `旧内容长度: ${oldLen} 字符。合并结果不得少于旧内容的 70%。\n\n` +
        `## 旧正文\n\n${oldBody}\n\n## 新正文\n\n${newBody}`;
  const { text } = await runner.runTextTurn({
    step: "merge_body",
    purpose: "merge",
    systemPrompt: systemMessage,
    userPrompt: userMessage,
    temperature: 0.1,
    recorder,
  });
  let result = text.trim();

  if (oldLen > 0) {
    let mergedLen = runeLength(result);
    const minLen = Math.floor(oldLen * MERGE_MIN_BODY_RATIO);
    if (mergedLen < minLen) {
      recorder?.record(
        "merge_body",
        "warn",
        `merge_body shrank to ${mergedLen}/${oldLen} chars (< 70%); retrying with stricter preservation prompt`,
        { merged_len: mergedLen, old_len: oldLen, min_len: minLen },
      );
      const retryPrompt =
        docLang === "en"
          ? `Your previous merge output was only ${mergedLen} chars, which is below the required 70% floor (${minLen} of ${oldLen} existing chars).\n` +
            `Do NOT summarize, condense, or drop existing paragraphs, commands, examples, or details. Keep the existing body virtually verbatim and weave in only the new additions.\n` +
            `Output ONLY the full markdown body (without frontmatter).\n\n` +
            `## Existing Body\n\n${oldBody}\n\n## New Body\n\n${newBody}`
          : `上次合并结果仅 ${mergedLen} 字符，低于旧正文 ${oldLen} 字符的 70% 下限（至少需要 ${minLen} 字符）。\n` +
            `禁止缩写、概括或删减旧正文中的段落、命令、样例与细节；请完整保留旧正文并仅增量融入新内容。\n` +
            `仅输出完整 markdown 正文（不含 frontmatter）。\n\n` +
            `## 旧正文\n\n${oldBody}\n\n## 新正文\n\n${newBody}`;
      const retry = await runner.runTextTurn({
        step: "merge_body_retry",
        purpose: "merge",
        systemPrompt: systemMessage,
        userPrompt: retryPrompt,
        temperature: 0,
        recorder,
      });
      result = retry.text.trim();
      mergedLen = runeLength(result);
    }
    if (mergedLen < minLen) {
      throw new Error(
        `merge body too aggressive: merged ${mergedLen} chars < 70% of old ${oldLen} chars`,
      );
    }
  }
  return result;
}

/** Returns null when the write should be skipped. */
export async function mergeWikiPageContent(
  oldContent: string | null,
  newContent: string,
  context: MergeContext,
  options: { unlockTypeAndTitle?: boolean } = {},
): Promise<string | null> {
  if (oldContent === null) return newContent;
  if (oldContent === newContent) return null;

  const oldPage = splitWikiPage(oldContent);
  const newPage = splitWikiPage(newContent);

  if (!oldPage.hasFrontmatter && !newPage.hasFrontmatter) {
    if (oldPage.body === newPage.body) return null;
    return diffMergeBody(context, oldPage.body, newPage.body);
  }

  const mergedFrontmatter = mergeFrontmatter(oldPage.frontmatter, newPage.frontmatter, options);
  let mergedBody = oldPage.body;
  if (oldPage.body !== newPage.body) {
    mergedBody = await diffMergeBody(context, oldPage.body, newPage.body);
  }
  return joinWikiPage(mergedFrontmatter, mergedBody);
}

export { splitWikiPage, joinWikiPage, MERGE_MIN_BODY_RATIO };
