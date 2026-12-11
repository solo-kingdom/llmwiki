import path from "node:path";
import type { StructureMigrationEntry } from "../cli/migrate_structure.js";
import { truncateUtf8 } from "../ingest/prompts.js";
import type { IngestRunner } from "../harness/ingest_runner.js";
import { parseJsonWithRepair } from "../ingest/json_repair.js";
import type { JobRecorder } from "../ingest/types.js";
import type { Document, WikiFolder, WikiFolderWithCounts } from "../store/types.js";
import {
  buildDeterministicClusterPlan,
  cleanWikiFolderPath,
  DEFAULT_AUTO_CLUSTER_MIN_SIZE,
  isLegacyOrSystemTopicFolder,
  listDirectActiveWikiDocs,
  type ClusterFolderMeta,
  type ClusterPlanResult,
} from "./auto_cluster.js";
import { isCanonicalSlugSegment, WIKI_TOPIC_MAX_DEPTH } from "./wiki_org.js";

export type ClusterPlanMode = "auto" | "llm" | "deterministic";

export interface SemanticClusterPlanResult extends ClusterPlanResult {
  mode: "llm" | "deterministic";
  rationale?: string;
  fallback_reason?: string;
}

export interface SemanticClusterOptions {
  runner?: IngestRunner | null;
  existingSubfolders?: readonly WikiFolderWithCounts[];
  folderMeta?: WikiFolder | null;
  minClusterSize?: number;
  maxClusters?: number;
  docLang?: "zh" | "en";
  mode?: ClusterPlanMode;
  batch?: string;
  recorder?: JobRecorder | null;
  globalRules?: string;
  spacePurpose?: string;
  spaceRules?: string;
}

interface RawLlmClusterItem {
  slug?: unknown;
  display_name?: unknown;
  description?: unknown;
  doc_ids?: unknown;
  rationale?: unknown;
}

interface RawLlmClusterResponse {
  clusters?: unknown;
  rationale?: unknown;
}

const DISALLOWED_BUCKET_SLUGS = new Set(["misc", "misc-group", "general", "other", "others", "uncategorized"]);

export async function buildSemanticClusterPlan(
  docs: Document[],
  folderPath: string,
  options: SemanticClusterOptions = {},
): Promise<SemanticClusterPlanResult> {
  const docLang = options.docLang === "en" ? "en" : "zh";
  const cleanFolder = cleanWikiFolderPath(folderPath);
  const minClusterSize = options.minClusterSize ?? DEFAULT_AUTO_CLUSTER_MIN_SIZE;
  const maxClusters = options.maxClusters ?? 6;
  const mode = options.mode ?? "auto";

  const detPlan = buildDeterministicClusterPlan(docs, cleanFolder, {
    minClusterSize,
    maxClusters,
    batch: options.batch,
    docLang,
  });

  const depth = cleanFolder ? cleanFolder.split("/").length : 0;
  if (mode === "deterministic" || !options.runner || depth >= WIKI_TOPIC_MAX_DEPTH || isLegacyOrSystemTopicFolder(cleanFolder)) {
    return {
      ...detPlan,
      mode: "deterministic",
    };
  }

  const directDocs = listDirectActiveWikiDocs(docs, cleanFolder);
  if (directDocs.length < minClusterSize) {
    return {
      ...detPlan,
      mode: "deterministic",
    };
  }

  const isEn = docLang === "en";
  const docById = new Map(directDocs.map((d) => [d.id, d]));
  const existingSubfolderNames = (options.existingSubfolders ?? [])
    .map((f) => cleanWikiFolderPath(f.path))
    .filter((p) => p.startsWith(`${cleanFolder}/`) && !p.slice(cleanFolder.length + 1).includes("/"))
    .map((p) => {
      const seg = p.split("/").pop() ?? p;
      const meta = options.existingSubfolders?.find((f) => cleanWikiFolderPath(f.path) === p);
      return `- ${seg} (${meta?.display_name || seg}): ${meta?.description || (isEn ? "No description" : "暂无说明")}`;
    });

  const docSummaries = directDocs.slice(0, 60).map((d) => ({
    id: d.id,
    filename: d.filename,
    title: d.title || d.filename,
    type: d.page_type || "page",
    tags: (d.tags ?? []).slice(0, 5),
    summary: (d.content ?? "").replace(/^---[\s\S]*?---\s*/, "").replace(/\s+/g, " ").trim().slice(0, 120),
  }));

  const detHints = detPlan.clusters.map((c) => ({
    suggested_slug: c.path.split("/").pop(),
    display_name: c.display_name,
    count: detPlan.entries.filter((e) => e.new_path.startsWith(`wiki/${c.path}/`)).length,
  }));

  const baseSystemPrompt = isEn
    ? `You are a wiki taxonomy architect. Group closely related pages inside folder "wiki/${cleanFolder}/" into 1-${maxClusters} cohesive subfolders.
Output ONLY a single valid RFC 8259 fenced \`\`\`json block starting directly with \`{\`:
{"rationale":"<=100 chars","clusters":[{"slug":"lowercase-kebab-case","display_name":"Short Name","description":"Covers ...; excludes ...","doc_ids":["id1","id2","id3"],"rationale":"why grouped"}]}
Rules:
1. Every slug MUST be lowercase English kebab-case (^[a-z0-9]+(?:-[a-z0-9]+)*$); NEVER use misc, general, other, or type names (entities/concepts/experiences).
2. Each cluster MUST contain at least ${minClusterSize} doc_ids from the provided list, with no duplicates across clusters.
3. Do NOT force unrelated outlier pages into any cluster — leave outliers unassigned.
4. Reuse an existing subfolder slug if it fits cleanly; keep total folder depth <= ${WIKI_TOPIC_MAX_DEPTH}.`
    : `你是知识库目录架构师。请分析目录 \`wiki/${cleanFolder}/\` 下的直属页面，将主题高度聚合的页面归入 1–${maxClusters} 个语义子目录。
只输出一个合法 RFC 8259 围栏 \`\`\`json 代码块（首行直接以 \`{\` 开头）：
{"rationale":"<=100字总体说明","clusters":[{"slug":"lowercase-kebab-case","display_name":"中文短名","description":"收什么/不收什么","doc_ids":["id1","id2","id3"],"rationale":"归组依据"}]}
强制规则：
1. slug 必须为全英文小写 kebab-case（^[a-z0-9]+(?:-[a-z0-9]+)*$），严禁使用 misc/general/other 或 entities/concepts/experiences 等类型词。
2. 每个聚类必须包含至少 ${minClusterSize} 个来自列表的 doc_ids，且同一个 doc_id 不能出现在多个聚类中。
3. 零散页面不要强行塞入子目录，保留在原目录即可。
4. 若已有同义子目录可直接复用其 slug；目录总深度不得超过 ${WIKI_TOPIC_MAX_DEPTH} 层。`;

  const spaceGuidanceParts: string[] = [];
  const trimmedGlobalRules = (options.globalRules ?? "").trim();
  const trimmedPurpose = (options.spacePurpose ?? "").trim();
  const trimmedRules = (options.spaceRules ?? "").trim();
  const MAX_CLUSTER_RULE_LEN = 4000;
  if (trimmedGlobalRules) {
    spaceGuidanceParts.push(
      `${isEn ? "## Global Rules (Applies to All Spaces)" : "## 全局通用规则（所有空间共同遵守）"}\n\n${truncateUtf8(trimmedGlobalRules, MAX_CLUSTER_RULE_LEN)}`,
    );
  }
  if (trimmedPurpose) {
    spaceGuidanceParts.push(
      `${isEn ? "## Space Purpose & Inclusion Scope" : "## 空间定位与收录边界"}\n\n${truncateUtf8(trimmedPurpose, MAX_CLUSTER_RULE_LEN)}`,
    );
  }
  if (trimmedRules) {
    spaceGuidanceParts.push(
      `${isEn ? "## Space-Specific Rules (Overrides & Additions)" : "## 空间专属规则（差异与补充）"}\n\n${truncateUtf8(trimmedRules, MAX_CLUSTER_RULE_LEN)}`,
    );
  }
  const systemPrompt =
    spaceGuidanceParts.length > 0
      ? `${baseSystemPrompt}\n\n${spaceGuidanceParts.join("\n\n")}`
      : baseSystemPrompt;

  const userPrompt = [
    isEn ? `Target folder: wiki/${cleanFolder}/` : `目标目录：wiki/${cleanFolder}/`,
    options.folderMeta?.description
      ? `${isEn ? "Folder description" : "目录说明"}: ${options.folderMeta.description}`
      : "",
    existingSubfolderNames.length > 0
      ? `${isEn ? "Existing direct subfolders" : "已有直接子目录"}:\n${existingSubfolderNames.join("\n")}`
      : "",
    detHints.length > 0
      ? `${isEn ? "Heuristic cluster hints" : "启发式候选线索"}: ${JSON.stringify(detHints)}`
      : "",
    `${isEn ? "Direct documents" : "直属页面列表"} (${directDocs.length}):\n${JSON.stringify(docSummaries, null, 2)}`,
  ]
    .filter(Boolean)
    .join("\n\n");

  let rawText = "";
  try {
    const res = await options.runner.runTextTurn({
      step: "auto_cluster",
      purpose: "review",
      systemPrompt,
      userPrompt,
      temperature: 0.1,
      recorder: options.recorder,
    });
    rawText = res.text ?? "";
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    if (mode === "llm") throw new Error(`LLM semantic clustering failed: ${reason}`);
    return { ...detPlan, mode: "deterministic", fallback_reason: reason };
  }

  const parsed = parseJsonWithRepair<RawLlmClusterResponse>(
    rawText,
    (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v) && Array.isArray((v as RawLlmClusterResponse).clusters),
  );
  if (!parsed || !Array.isArray(parsed.value.clusters)) {
    const reason = "LLM clustering output is not valid JSON";
    if (mode === "llm") throw new Error(reason);
    return { ...detPlan, mode: "deterministic", fallback_reason: reason };
  }

  const batch = options.batch ?? `auto-cluster-${cleanFolder.replace(/\//g, "-")}`;
  const clusters: ClusterFolderMeta[] = [];
  const entries: StructureMigrationEntry[] = [];
  const assignedIds = new Set<string>();
  const usedSlugs = new Set<string>();

  for (const rawItem of parsed.value.clusters) {
    if (clusters.length >= maxClusters) break;
    if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) continue;
    const item = rawItem as RawLlmClusterItem;
    const slug = typeof item.slug === "string" ? item.slug.trim().toLowerCase() : "";
    if (!slug || !isCanonicalSlugSegment(slug) || DISALLOWED_BUCKET_SLUGS.has(slug) || usedSlugs.has(slug)) {
      continue;
    }
    const targetFolder = cleanFolder ? `${cleanFolder}/${slug}` : slug;
    if (targetFolder.split("/").length > WIKI_TOPIC_MAX_DEPTH) continue;

    const rawDocIds = Array.isArray(item.doc_ids) ? item.doc_ids : [];
    const validDocs: Document[] = [];
    for (const rawId of rawDocIds) {
      if (typeof rawId !== "string") continue;
      const doc = docById.get(rawId.trim());
      if (!doc || assignedIds.has(doc.id)) continue;
      validDocs.push(doc);
    }
    if (validDocs.length < minClusterSize) continue;

    usedSlugs.add(slug);
    for (const d of validDocs) assignedIds.add(d.id);

    const displayName =
      typeof item.display_name === "string" && item.display_name.trim()
        ? item.display_name.trim()
        : slug;
    const description =
      typeof item.description === "string" && item.description.trim()
        ? item.description.trim()
        : isEn
          ? `Semantic subgroup: covers pages related to ${displayName} (${validDocs.length} pages).`
          : `语义聚类子组：收录 ${displayName} 相关主题页面（${validDocs.length} 页）。`;
    const itemRationale =
      typeof item.rationale === "string" && item.rationale.trim()
        ? item.rationale.trim()
        : isEn
          ? `Clustered into ${targetFolder} (${displayName})`
          : `按语义聚类归入 ${targetFolder}（${displayName}）`;

    clusters.push({
      path: targetFolder,
      display_name: displayName,
      description,
      sort_order: (clusters.length + 1) * 10,
    });

    for (const doc of validDocs) {
      const filename = path.posix.basename(doc.relative_path);
      entries.push({
        batch,
        document_id: doc.id,
        old_path: doc.relative_path,
        new_path: `wiki/${targetFolder}/${filename}`,
        old_type: doc.page_type || "concept",
        new_type: doc.page_type || "concept",
        action: "move",
        rationale: itemRationale,
        confidence: "high",
        status: "pending",
        ...(doc.content_hash ? { content_hash: doc.content_hash } : {}),
      });
    }
  }

  if (clusters.length === 0 && detPlan.clusters.length > 0 && mode === "auto") {
    return {
      ...detPlan,
      mode: "deterministic",
      fallback_reason: "LLM returned no valid clusters meeting constraints",
    };
  }

  const unassigned = directDocs
    .filter((d) => !assignedIds.has(d.id))
    .map((d) => d.relative_path);

  return {
    folder: cleanFolder,
    total_docs: directDocs.length,
    clusters,
    entries,
    unassigned,
    mode: "llm",
    ...(typeof parsed.value.rationale === "string" && parsed.value.rationale.trim()
      ? { rationale: parsed.value.rationale.trim() }
      : {}),
  };
}
