import { createHash } from "node:crypto";
import path from "node:path";
import type { StructureMigrationEntry } from "../cli/migrate_structure.js";
import type { Store } from "../store/interfaces.js";
import type { Document, WikiFolderWithCounts } from "../store/types.js";
import { LEGACY_TYPE_ROOTS } from "./placement_policy.js";
import { executeWikiBatch, type BatchDocOp } from "./wiki_batch.js";
import {
  folderPathFromWikiRelPath,
  isCanonicalSlugSegment,
  isFolderOverviewPath,
  isWikiSystemPath,
  validateFolderPath,
  WIKI_TOPIC_MAX_DEPTH,
} from "./wiki_org.js";

export const DEFAULT_AUTO_CLUSTER_MIN_SIZE = 3;
export const DEFAULT_AUTO_CLUSTER_OVERCROWDED_THRESHOLD = 12;

export interface OvercrowdedFolderInfo {
  kind: "wiki" | "archive";
  path: string;
  direct_count: number;
  threshold: number;
}

export interface ClusterFolderMeta {
  path: string;
  display_name: string;
  description: string;
  sort_order: number;
  needs_llm_naming?: boolean;
}

export interface ClusterPlanResult {
  folder: string;
  total_docs: number;
  clusters: ClusterFolderMeta[];
  entries: StructureMigrationEntry[];
  unassigned: string[];
}

export interface ClusterCandidateInfo {
  path: string;
  direct_count: number;
  reason: "overcrowded" | "cluster_detected" | "both";
  candidate_clusters: Array<{ label: string; slug: string; count: number }>;
}

export interface ApplyAutoClusterMoveOp {
  id?: string;
  path?: string;
  target_folder: string;
  filename?: string;
}

export interface ApplyAutoClusterInput {
  folder: string;
  clusters?: ClusterFolderMeta[];
  moves: ApplyAutoClusterMoveOp[];
  dry_run?: boolean;
  change_set_kind?: "manual" | "ingest" | "review_apply";
  summary?: string;
  actor?: string;
}

export interface ApplyAutoClusterResult {
  dry_run: boolean;
  ok: true;
  created_folders: string[];
  change_set_id: string;
  moved_count: number;
  rewritten_link_pages: string[];
  results: Array<{
    op_index: number;
    document_id: string;
    relative_path: string;
    old_relative_path?: string;
  }>;
}

export async function detectOvercrowdedFolders(
  db: Store,
  options: { wikiThreshold?: number; archiveThreshold?: number } = {},
): Promise<OvercrowdedFolderInfo[]> {
  const wikiThreshold = options.wikiThreshold ?? DEFAULT_AUTO_CLUSTER_OVERCROWDED_THRESHOLD;
  const archiveThreshold = options.archiveThreshold ?? 30;
  const result: OvercrowdedFolderInfo[] = [];

  if (typeof db.listFolders === "function") {
    const folders = await db.listFolders(true);
    for (const f of folders) {
      if (f.direct_count > wikiThreshold) {
        result.push({
          kind: "wiki",
          path: f.path,
          direct_count: f.direct_count,
          threshold: wikiThreshold,
        });
      }
    }
  }

  if (typeof db.listArchiveFolders === "function") {
    const afolders = await db.listArchiveFolders();
    for (const f of afolders) {
      if (f.direct_count > archiveThreshold) {
        result.push({
          kind: "archive",
          path: f.path,
          direct_count: f.direct_count,
          threshold: archiveThreshold,
        });
      }
    }
  }

  return result.sort((a, b) => b.direct_count - a.direct_count);
}

export function cleanWikiFolderPath(raw: string): string {
  return raw.trim().replace(/^\/+|\/+$/g, "").replace(/^wiki\//, "");
}

export function isLegacyOrSystemTopicFolder(folderPath: string): boolean {
  const clean = cleanWikiFolderPath(folderPath);
  if (!clean) return false;
  const root = clean.split("/")[0]?.toLowerCase() ?? "";
  return LEGACY_TYPE_ROOTS.has(root) || ["templates", "sources", "raw"].includes(root);
}

export function listDirectActiveWikiDocs(docs: readonly Document[], cleanFolder: string): Document[] {
  return docs.filter(
    (d) =>
      d.source_kind === "wiki" &&
      !d.archived_at &&
      !d.deleted_at &&
      !isWikiSystemPath(d.relative_path) &&
      !isFolderOverviewPath(d.relative_path) &&
      folderPathFromWikiRelPath(d.relative_path) === cleanFolder,
  );
}

function toAsciiKebab(raw: string): string {
  return raw
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function shortStableHash(raw: string): string {
  return createHash("sha1").update(raw.normalize("NFKC").trim().toLowerCase(), "utf8").digest("hex").slice(0, 6);
}

function toCanonicalClusterSlug(rawLabel: string, fallbackSeed = ""): { slug: string; needsLlmNaming: boolean } {
  const hasNonAscii = /[^\x00-\x7f]/.test(rawLabel);
  const ascii = toAsciiKebab(rawLabel);
  if (!hasNonAscii && ascii && isCanonicalSlugSegment(ascii) && ascii.length >= 2) {
    return { slug: ascii, needsLlmNaming: false };
  }
  if (fallbackSeed && !/[^\x00-\x7f]/.test(fallbackSeed)) {
    const seedAscii = toAsciiKebab(fallbackSeed);
    if (seedAscii && isCanonicalSlugSegment(seedAscii) && seedAscii.length >= 2) {
      return { slug: seedAscii, needsLlmNaming: false };
    }
  }
  const hash = shortStableHash(rawLabel || fallbackSeed || "cluster");
  const slug = ascii && isCanonicalSlugSegment(ascii) ? `${ascii}-${hash}` : `topic-${hash}`;
  return {
    slug,
    needsLlmNaming: true,
  };
}

function extractTitleThemePrefix(doc: Document): string {
  const title = (doc.title || "").trim();
  if (!title) return "";
  const colonMatch = title.match(/^(.{2,40}?)\s*(?:：|:|—| - )\s*.+$/);
  if (colonMatch?.[1]) {
    return colonMatch[1].trim();
  }
  return "";
}

function extractFilenameTokens(doc: Document, parentFolder: string): string[] {
  const stem = path.posix.basename(doc.relative_path, ".md").toLowerCase();
  const tokens = stem.split("-").filter(Boolean);
  if (tokens.length < 3) return tokens;
  const parentTokens = new Set(parentFolder.split("/").flatMap((s) => s.toLowerCase().split("-")).filter(Boolean));
  let idx = 0;
  while (idx < tokens.length - 2 && parentTokens.has(tokens[idx]!)) {
    idx += 1;
  }
  return tokens.slice(idx);
}

function commonFilenamePrefix(docs: readonly Document[], parentFolder: string): string {
  if (docs.length < 2) return "";
  const tokenLists = docs.map((d) => extractFilenameTokens(d, parentFolder));
  const first = tokenLists[0];
  if (!first || first.length < 2) return "";
  let prefixLen = 0;
  for (let i = 0; i < first.length; i += 1) {
    const tok = first[i];
    if (tokenLists.every((list) => list[i] === tok)) {
      prefixLen += 1;
    } else {
      break;
    }
  }
  if (prefixLen < 2) return "";
  return first.slice(0, Math.min(prefixLen, 4)).join("-");
}

interface CandidateBucket {
  key: string;
  label: string;
  slug: string;
  needsLlmNaming: boolean;
  docs: Document[];
}

/**
 * Deterministic fanout clustering: groups direct documents under `folderPath`
 * by title theme prefix, specific tags, or common filename prefix, creating
 * subfolders for clusters with >= `minClusterSize` pages (capped at depth 4).
 */
export function buildDeterministicClusterPlan(
  docs: Document[],
  folderPath: string,
  options: { minClusterSize?: number; maxClusters?: number; batch?: string; docLang?: string } = {},
): ClusterPlanResult {
  const docLang = options.docLang === "en" ? "en" : "zh";
  const cleanFolder = cleanWikiFolderPath(folderPath);
  const depth = cleanFolder ? cleanFolder.split("/").length : 0;
  if (depth >= WIKI_TOPIC_MAX_DEPTH) {
    return { folder: cleanFolder, total_docs: 0, clusters: [], entries: [], unassigned: [] };
  }

  const minClusterSize = options.minClusterSize ?? DEFAULT_AUTO_CLUSTER_MIN_SIZE;
  const maxClusters = options.maxClusters ?? 6;
  const batch = options.batch ?? `auto-cluster-${cleanFolder.replace(/\//g, "-")}`;
  const directDocs = listDirectActiveWikiDocs(docs, cleanFolder);
  if (directDocs.length < minClusterSize) {
    return {
      folder: cleanFolder,
      total_docs: directDocs.length,
      clusters: [],
      entries: [],
      unassigned: directDocs.map((d) => d.relative_path),
    };
  }

  const parentSegs = new Set(cleanFolder.split("/").map((s) => s.toLowerCase()));

  // Signal 1: Full title theme prefix before colon / dash (e.g. "FEG 创意在离线数据流：...")
  const titleBuckets = new Map<string, Document[]>();
  for (const doc of directDocs) {
    const prefix = extractTitleThemePrefix(doc);
    if (!prefix) continue;
    const norm = prefix.normalize("NFKC").toLowerCase();
    const list = titleBuckets.get(norm) ?? [];
    list.push(doc);
    titleBuckets.set(norm, list);
  }

  // Signal 2: Specific tags (scan all tags, skip broad tags covering >80% docs or matching folder segment)
  const tagCounts = new Map<string, { label: string; docs: Document[] }>();
  for (const doc of directDocs) {
    const seen = new Set<string>();
    for (const rawTag of doc.tags ?? []) {
      const label = rawTag.trim();
      if (!label) continue;
      const norm = label.normalize("NFKC").toLowerCase();
      if (seen.has(norm)) continue;
      seen.add(norm);
      if (parentSegs.has(toAsciiKebab(label))) continue;
      const entry = tagCounts.get(norm) ?? { label, docs: [] };
      entry.docs.push(doc);
      tagCounts.set(norm, entry);
    }
  }
  const maxTagCoverage = Math.max(minClusterSize, Math.floor(directDocs.length * 0.85));

  // Signal 3: Common 2+ token kebab-case filename prefix
  const fnPrefixBuckets = new Map<string, Document[]>();
  for (const doc of directDocs) {
    const tokens = extractFilenameTokens(doc, cleanFolder);
    if (tokens.length < 2) continue;
    const twoTok = tokens.slice(0, 2).join("-");
    const list = fnPrefixBuckets.get(twoTok) ?? [];
    list.push(doc);
    fnPrefixBuckets.set(twoTok, list);
  }

  const assignedDocIds = new Set<string>();
  const usedSlugs = new Set<string>();
  const chosenBuckets: CandidateBucket[] = [];

  // Prefer strong title theme prefixes first (>= minClusterSize)
  const sortedTitleGroups = [...titleBuckets.entries()]
    .filter(([, group]) => group.length >= minClusterSize)
    .sort((a, b) => b[1].length - a[1].length);

  for (const [norm, group] of sortedTitleGroups) {
    if (chosenBuckets.length >= maxClusters) break;
    const available = group.filter((d) => !assignedDocIds.has(d.id));
    if (available.length < minClusterSize) continue;
    const displayLabel = extractTitleThemePrefix(available[0]!) || norm;
    const fnPrefix = commonFilenamePrefix(available, cleanFolder);
    const { slug: rawSlug, needsLlmNaming } = toCanonicalClusterSlug(fnPrefix || displayLabel, displayLabel);
    let slug = rawSlug;
    if (usedSlugs.has(slug)) slug = `${rawSlug}-${shortStableHash(displayLabel).slice(0, 3)}`;
    usedSlugs.add(slug);
    for (const d of available) assignedDocIds.add(d.id);
    chosenBuckets.push({ key: norm, label: displayLabel, slug, needsLlmNaming, docs: available });
  }

  // Next, specific tags (>= minClusterSize, not overly broad)
  const sortedTagGroups = [...tagCounts.entries()]
    .filter(([, group]) => group.docs.length >= minClusterSize && group.docs.length <= maxTagCoverage)
    .sort((a, b) => b[1].docs.length - a[1].docs.length);

  for (const [norm, group] of sortedTagGroups) {
    if (chosenBuckets.length >= maxClusters) break;
    const available = group.docs.filter((d) => !assignedDocIds.has(d.id));
    if (available.length < minClusterSize) continue;
    const fnPrefix = commonFilenamePrefix(available, cleanFolder);
    const { slug: rawSlug, needsLlmNaming } = toCanonicalClusterSlug(group.label, fnPrefix || group.label);
    let slug = rawSlug;
    if (usedSlugs.has(slug)) slug = `${rawSlug}-${shortStableHash(group.label).slice(0, 3)}`;
    usedSlugs.add(slug);
    for (const d of available) assignedDocIds.add(d.id);
    chosenBuckets.push({ key: norm, label: group.label, slug, needsLlmNaming, docs: available });
  }

  // Finally, common filename prefixes (>= minClusterSize)
  const sortedFnGroups = [...fnPrefixBuckets.entries()]
    .filter(([, group]) => group.length >= minClusterSize && group.length <= maxTagCoverage)
    .sort((a, b) => b[1].length - a[1].length);

  for (const [prefix, group] of sortedFnGroups) {
    if (chosenBuckets.length >= maxClusters) break;
    const available = group.filter((d) => !assignedDocIds.has(d.id));
    if (available.length < minClusterSize) continue;
    const tighter = commonFilenamePrefix(available, cleanFolder) || prefix;
    const { slug: rawSlug } = toCanonicalClusterSlug(tighter, prefix);
    let slug = rawSlug;
    if (usedSlugs.has(slug)) slug = `${rawSlug}-${shortStableHash(prefix).slice(0, 3)}`;
    usedSlugs.add(slug);
    for (const d of available) assignedDocIds.add(d.id);
    chosenBuckets.push({ key: prefix, label: tighter, slug, needsLlmNaming: false, docs: available });
  }

  const clusters: ClusterFolderMeta[] = [];
  const entries: StructureMigrationEntry[] = [];

  chosenBuckets.forEach((group, idx) => {
    const targetFolder = cleanFolder ? `${cleanFolder}/${group.slug}` : group.slug;
    clusters.push({
      path: targetFolder,
      display_name: group.label,
      description:
        docLang === "en"
          ? `Auto-clustered subgroup: covers pages related to ${group.label} (${group.docs.length} pages).`
          : `自动聚类子组：收录 ${group.label} 相关主题页面（${group.docs.length} 页）。`,
      sort_order: (idx + 1) * 10,
      ...(group.needsLlmNaming ? { needs_llm_naming: true } : {}),
    });
    for (const doc of group.docs) {
      const filename = path.posix.basename(doc.relative_path);
      entries.push({
        batch,
        document_id: doc.id,
        old_path: doc.relative_path,
        new_path: `wiki/${targetFolder}/${filename}`,
        old_type: doc.page_type || "concept",
        new_type: doc.page_type || "concept",
        action: "move",
        rationale:
          docLang === "en"
            ? `Clustered into ${targetFolder} (${group.label})`
            : `按主题聚类归入 ${targetFolder}（${group.label}）`,
        confidence: "medium",
        status: "pending",
        ...(doc.content_hash ? { content_hash: doc.content_hash } : {}),
      });
    }
  });

  const unassigned = directDocs
    .filter((d) => !assignedDocIds.has(d.id))
    .map((d) => d.relative_path);

  return {
    folder: cleanFolder,
    total_docs: directDocs.length,
    clusters,
    entries,
    unassigned,
  };
}

/**
 * Zero-LLM dual-signal detector: flags folders that are overcrowded OR contain
 * at least one deterministic thematic cluster (>= minClusterSize docs).
 */
export function detectClusterCandidates(
  docs: Document[],
  folders: readonly WikiFolderWithCounts[],
  options: {
    targetFolders?: readonly string[];
    minClusterSize?: number;
    overcrowdedThreshold?: number;
    docLang?: string;
  } = {},
): ClusterCandidateInfo[] {
  const minClusterSize = options.minClusterSize ?? DEFAULT_AUTO_CLUSTER_MIN_SIZE;
  const overcrowdedThreshold = options.overcrowdedThreshold ?? DEFAULT_AUTO_CLUSTER_OVERCROWDED_THRESHOLD;
  const targetSet = options.targetFolders
    ? new Set(options.targetFolders.map(cleanWikiFolderPath).filter(Boolean))
    : null;

  const folderPaths = new Set<string>();
  for (const f of folders) {
    const clean = cleanWikiFolderPath(f.path);
    if (clean) folderPaths.add(clean);
  }
  for (const d of docs) {
    if (d.source_kind !== "wiki" || d.archived_at || d.deleted_at) continue;
    const f = folderPathFromWikiRelPath(d.relative_path);
    if (f) folderPaths.add(f);
  }

  const folderCountByPath = new Map(folders.map((f) => [cleanWikiFolderPath(f.path), f.direct_count]));
  const results: ClusterCandidateInfo[] = [];

  for (const folder of [...folderPaths].sort()) {
    if (targetSet && !targetSet.has(folder)) continue;
    if (isLegacyOrSystemTopicFolder(folder)) continue;
    const depth = folder.split("/").length;
    if (depth >= WIKI_TOPIC_MAX_DEPTH) continue;

    const directDocs = listDirectActiveWikiDocs(docs, folder);
    const directCount = Math.max(directDocs.length, folderCountByPath.get(folder) ?? 0);
    const plan = buildDeterministicClusterPlan(directDocs, folder, {
      minClusterSize,
      docLang: options.docLang,
    });
    const overcrowded = directCount >= overcrowdedThreshold;
    const hasClusters = plan.clusters.length > 0;
    if (!overcrowded && !hasClusters) continue;

    const clusterCounts = new Map<string, number>();
    for (const entry of plan.entries) {
      const target = folderPathFromWikiRelPath(entry.new_path);
      clusterCounts.set(target, (clusterCounts.get(target) ?? 0) + 1);
    }

    results.push({
      path: folder,
      direct_count: directCount,
      reason: overcrowded && hasClusters ? "both" : overcrowded ? "overcrowded" : "cluster_detected",
      candidate_clusters: plan.clusters.map((c) => ({
        label: c.display_name,
        slug: c.path.split("/").pop() ?? c.path,
        count: clusterCounts.get(c.path) ?? 0,
      })),
    });
  }

  return results.sort((a, b) => b.direct_count - a.direct_count);
}

/**
 * Atomically creates missing target folders and moves clustered documents in a single change_set,
 * rewriting all wiki links and rolling back newly created empty folders if the batch fails.
 */
export async function applyAutoClusterPlan(
  db: Store,
  input: ApplyAutoClusterInput,
): Promise<ApplyAutoClusterResult> {
  const cleanFolder = cleanWikiFolderPath(input.folder);
  if (!cleanFolder) {
    throw new Error("folder is required");
  }
  if (!Array.isArray(input.moves) || input.moves.length === 0) {
    throw new Error("moves must be a non-empty array");
  }

  const clusterMetaByPath = new Map<string, ClusterFolderMeta>();
  for (const meta of input.clusters ?? []) {
    const cleanTarget = cleanWikiFolderPath(meta.path);
    if (cleanTarget) clusterMetaByPath.set(cleanTarget, { ...meta, path: cleanTarget });
  }

  const targetFolders = new Set<string>();
  const ops: BatchDocOp[] = input.moves.map((move) => {
    const targetFolder = validateFolderPath(cleanWikiFolderPath(move.target_folder));
    const segments = targetFolder.split("/");
    if (segments.length > WIKI_TOPIC_MAX_DEPTH) {
      throw new Error(`target folder exceeds max depth (${WIKI_TOPIC_MAX_DEPTH}): ${targetFolder}`);
    }
    if (!segments.every((seg) => isCanonicalSlugSegment(seg))) {
      throw new Error(`target folder must use lowercase English kebab-case slugs: ${targetFolder}`);
    }
    if (isLegacyOrSystemTopicFolder(targetFolder)) {
      throw new Error(`target folder cannot be a legacy or reserved root: ${targetFolder}`);
    }
    targetFolders.add(targetFolder);
    return {
      op: "move",
      ...(move.id ? { id: move.id } : {}),
      ...(move.path ? { path: move.path } : {}),
      target_folder: targetFolder,
      ...(move.filename ? { filename: move.filename } : {}),
    };
  });

  const summary =
    (input.summary ?? "").trim() ||
    `auto-cluster ${cleanFolder} (${ops.length} page(s) into ${targetFolders.size} subgroup(s))`;
  const actor = input.actor ?? "api";

  // Pre-validate conflicts & path policies before creating any folders
  // (targetFolders are created right after dry_run validation succeeds)
  const dryPreview = await executeWikiBatch(
    db,
    { ops, summary, dry_run: true, change_set_kind: input.change_set_kind ?? "manual" },
    actor,
    { plannedFolders: targetFolders },
  );
  if (input.dry_run) {
    return {
      dry_run: true,
      ok: true,
      created_folders: [],
      change_set_id: "",
      moved_count: dryPreview.results.length,
      rewritten_link_pages: dryPreview.rewritten_link_pages,
      results: dryPreview.results.map((r) => ({
        op_index: r.op_index,
        document_id: r.document_id,
        relative_path: r.relative_path,
        ...(r.old_relative_path ? { old_relative_path: r.old_relative_path } : {}),
      })),
    };
  }

  const existingFolders =
    typeof db.listFolders === "function" ? await db.listFolders(true).catch(() => []) : [];
  const existingSet = new Set(existingFolders.map((f) => f.path));
  const createdFolders: string[] = [];

  if (typeof db.createFolder === "function") {
    for (const targetFolder of [...targetFolders].sort()) {
      const parts = targetFolder.split("/");
      for (let i = 1; i <= parts.length; i += 1) {
        const prefix = parts.slice(0, i).join("/");
        if (existingSet.has(prefix)) continue;
        const meta = clusterMetaByPath.get(prefix);
        await db.createFolder({
          path: prefix,
          display_name: meta?.display_name || parts[i - 1]!,
          description: meta?.description || "",
          ...(meta?.sort_order !== undefined ? { sort_order: meta.sort_order } : {}),
        });
        existingSet.add(prefix);
        createdFolders.push(prefix);
      }
    }
  }

  try {
    const batchResult = await executeWikiBatch(
      db,
      {
        ops,
        summary,
        dry_run: false,
        change_set_kind: input.change_set_kind ?? "manual",
      },
      actor,
    );
    return {
      dry_run: false,
      ok: true,
      created_folders: createdFolders,
      change_set_id: batchResult.change_set_id ?? "",
      moved_count: batchResult.results.length,
      rewritten_link_pages: batchResult.rewritten_link_pages,
      results: batchResult.results.map((r) => ({
        op_index: r.op_index,
        document_id: r.document_id,
        relative_path: r.relative_path,
        ...(r.old_relative_path ? { old_relative_path: r.old_relative_path } : {}),
      })),
    };
  } catch (error) {
    if (createdFolders.length > 0 && typeof db.deleteFolder === "function") {
      for (const created of [...createdFolders].reverse()) {
        await db.deleteFolder(created, "empty").catch(() => undefined);
      }
    }
    throw error;
  }
}
