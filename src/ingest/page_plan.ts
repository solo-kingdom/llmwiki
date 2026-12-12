import path from "node:path";
import { findCanonicalPageConflict } from "../engine/canonical.js";
import { parseFrontmatter } from "../engine/frontmatter.js";
import { LEGACY_TYPE_ROOTS, resolveSpaceIngestPolicy } from "../engine/placement_policy.js";
import {
  folderPathFromWikiRelPath,
  isCanonicalSlugSegment,
  isCanonicalWikiSlugPath,
  isValidPageType,
  normalizeWikiRelPath,
  RESERVED_TOP_LEVEL_WIKI_PAGES,
  validateWikiWritePath,
  WIKI_TOPIC_MAX_DEPTH,
  WIKI_TOPIC_MIN_DEPTH,
} from "../engine/wiki_org.js";
import type { Store } from "../store/interfaces.js";
import type { Document } from "../store/types.js";
import { normalizeWikiFilePath } from "./fileblocks.js";
import { extractJsonCandidates, parseJsonWithRepair } from "./json_repair.js";
import type { JobRecorder } from "./types.js";

export interface PagePlanRelation {
  target: string;
  kind: string;
}

export interface PagePlanPage {
  path: string;
  action: "create" | "update";
  type: string;
  title: string;
  document_id?: string;
  reuse_reason?: string;
  relations: PagePlanRelation[];
  mirror_refs?: string[];
}

export interface PagePlanProposedFolder {
  path: string;
  display_name: string;
  description: string;
}

export interface AnalysisPagePlan {
  summary: string;
  pages: PagePlanPage[];
  proposed_folders?: PagePlanProposedFolder[];
}

export type ReviewTriggerCode =
  | "page_threshold"
  | "concept_threshold"
  | "folder_review"
  | "auto_review_escalated";

export interface PagePlanReviewMeta {
  reasonCode?: ReviewTriggerCode;
  reasonDetail?: string;
  autoReviewNote?: string;
}

export class GenerationPlanMismatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GenerationPlanMismatchError";
  }
}

export class PagePlanReviewRequiredError extends Error {
  readonly reasonCode?: ReviewTriggerCode;
  readonly reasonDetail?: string;
  readonly autoReviewNote?: string;

  constructor(
    message: string,
    readonly plan?: AnalysisPagePlan,
    meta: PagePlanReviewMeta = {},
  ) {
    super(message);
    this.name = "PagePlanReviewRequiredError";
    this.reasonCode = meta.reasonCode;
    this.reasonDetail = meta.reasonDetail;
    this.autoReviewNote = meta.autoReviewNote;
  }
}

interface RawPagePlan {
  summary?: unknown;
  pages?: unknown;
  proposed_folders?: unknown;
}

export function parseAnalysisPagePlan(
  raw: string,
  options: { enforceReviewThreshold?: boolean; existingFolderPaths?: ReadonlySet<string> } = {},
): AnalysisPagePlan {
  if (!raw.trim()) throw new Error("analysis is empty; refusing generation and apply");
  const candidates = extractJsonCandidates(raw);
  if (candidates.length === 0) throw new Error("analysis has no valid page plan; refusing generation and apply");
  const isObject = (value: unknown): value is Record<string, unknown> =>
    Boolean(value) && typeof value === "object" && !Array.isArray(value);
  const result =
    parseJsonWithRepair<RawPagePlan>(raw, (value) => isObject(value) && "pages" in value) ??
    parseJsonWithRepair<RawPagePlan>(raw, isObject);
  if (!result) {
    try {
      JSON.parse(candidates[0]!);
    } catch (error) {
      throw new Error(`analysis page plan is invalid JSON: ${errorMessage(error)}`);
    }
    throw new Error("analysis has no valid page plan; refusing generation and apply");
  }
  const parsed = result.value;
  if (!Array.isArray(parsed.pages) || parsed.pages.length === 0) {
    throw new Error("analysis page plan must contain at least one page");
  }

  const paths = new Set<string>();
  const pages = parsed.pages.map((value, index) => parsePage(value, index, paths));
  const proposedFolders = parseProposedFolders(parsed.proposed_folders, options.existingFolderPaths);
  const plan: AnalysisPagePlan = {
    summary: typeof parsed.summary === "string" ? parsed.summary.trim() : "",
    pages,
    ...(proposedFolders.length > 0 ? { proposed_folders: proposedFolders } : {}),
  };
  if (options.enforceReviewThreshold !== false) assertPagePlanReviewThreshold(plan);
  return plan;
}

function planPageToCanonicalCandidate(page: PagePlanPage, existing: Document | null): Document {
  return {
    id: existing?.id ?? "",
    user_id: existing?.user_id ?? "default",
    filename: path.posix.basename(page.path),
    title: page.title,
    path: page.path,
    file_type: "md",
    file_size: 0,
    document_number: 0,
    status: "ready",
    page_count: 0,
    content: "",
    tags: [],
    date: "",
    metadata: "{}",
    error_message: "",
    version: 0,
    parser: "",
    content_hash: "",
    stale_since: "",
    highlights: "[]",
    created_at: "",
    updated_at: "",
    relative_path: page.path,
    source_kind: "wiki",
    aliases: existing?.aliases ?? [],
  };
}

export async function validateAnalysisPagePlanAgainstStore(
  plan: AnalysisPagePlan,
  db: Store | null,
): Promise<void> {
  if (!db) return;
  const policy = await resolveSpaceIngestPolicy(db);
  const existingDocs =
    typeof db.listDocumentsFiltered === "function"
      ? ((await db.listDocumentsFiltered({ source_kind: "wiki" })) ?? [])
      : [];
  const accepted: Document[] = [];
  const canonicalConflicts: string[] = [];

  for (const page of plan.pages) {
    const existing = await db.getDocumentByRelativePath(page.path);
    if (page.action === "create" && existing) {
      throw new Error(`page plan create 目标已存在，应改为 update（document_id=${existing.id}）: ${page.path}`);
    }
    if (page.action === "update" && !existing) {
      throw new Error(`page plan update 目标不存在: ${page.path}`);
    }
    if (existing && page.document_id && existing.id !== page.document_id) {
      throw new Error(`page plan document_id 与 path 不匹配: ${page.path}`);
    }
    if (policy.structurePolicyMode !== "legacy" && page.action === "create") {
      const firstSeg = page.path.replace(/^wiki\//, "").split("/")[0]?.toLowerCase() ?? "";
      if (policy.structurePolicyMode === "enforce" && LEGACY_TYPE_ROOTS.has(firstSeg)) {
        throw new Error(`page plan 新业务页禁止写入 legacy 类型根: ${page.path}`);
      }
      if (!isCanonicalWikiSlugPath(page.path)) {
        throw new Error(
          `page plan pages[].path 必须使用全英文小写 kebab-case slug（^[a-z0-9]+(?:-[a-z0-9]+)*$），中文标题放 title: ${page.path}`,
        );
      }
    }

    const candidate = planPageToCanonicalCandidate(page, existing);
    const conflict = findCanonicalPageConflict(candidate, [...existingDocs, ...accepted]);
    if (conflict) {
      canonicalConflicts.push(
        conflict.id
          ? `canonical 冲突：${page.path} 与已有规范页 ${conflict.relative_path}（document_id=${conflict.id}）重名，应改为 update 该已有路径（若计划中已包含该路径则合并为单条 update）`
          : `canonical 冲突：${page.path} 与同计划内 ${conflict.relative_path} 重名，请合并为单页或改用不同规范名与标题`,
      );
      continue;
    }
    accepted.push(candidate);
  }

  if (canonicalConflicts.length > 0) {
    throw new Error(`page plan ${canonicalConflicts.join("；")}`);
  }
}

export function assertGenerationMatchesPagePlan(
  blocks: Map<string, string>,
  plan: AnalysisPagePlan,
): void {
  const expected = new Map(plan.pages.map((page) => [page.path, page]));
  for (const [rawPath] of blocks) {
    const relPath = normalizeWikiFilePath(rawPath);
    if (!expected.has(relPath)) throw new GenerationPlanMismatchError(`生成路径未包含在 page plan 中: ${relPath}`);
  }
  for (const page of plan.pages) {
    const content = blocks.get(page.path);
    if (content === undefined) throw new GenerationPlanMismatchError(`生成结果缺少 page plan 页面: ${page.path}`);
    const fm = parseFrontmatter(content);
    if (fm.type !== page.type) {
      throw new GenerationPlanMismatchError(`页面 type 偏离 page plan: ${page.path}，期望 ${page.type}，实际 ${fm.type || "(missing)"}`);
    }
    if ((fm.title ?? "").trim() !== page.title) {
      throw new GenerationPlanMismatchError(`页面 title 偏离 page plan: ${page.path}`);
    }
  }
}

export const WIKI_PROPOSED_MIN_DEPTH = WIKI_TOPIC_MIN_DEPTH;
export const WIKI_PROPOSED_MAX_DEPTH = WIKI_TOPIC_MAX_DEPTH;
export const PAGE_PLAN_MAX_NEW_ENTITIES = 8;
export const PAGE_PLAN_MAX_NEW_NON_ENTITY_BUSINESS = 3;
export const PAGE_PLAN_MAX_NEW_CONCEPTS = 2;
export const PAGE_PLAN_MAX_NEW_TOTAL = 10;

const COMPOUND_ENTITY_TITLE_RE =
  /(?:[\/&]|(?:与|和|及).*(?:拆分|对比|比较|口径|盘点|归属|汇总|映射|转换|差异|处理)|(?:实体拆分|配置口径|字段血缘盘点|路径处理|宿主归属|全链路|排查复盘|全景梳理)$)/;

export function assertAtomicEntityTitle(title: string): void {
  const trimmed = title.trim();
  if (COMPOUND_ENTITY_TITLE_RE.test(trimmed)) {
    throw new Error(
      `page plan entity title must be a single canonical proper noun (no compound/report title): "${trimmed}". Split into separate atomic entity pages and link them from a synthesis/comparison page.`,
    );
  }
}

function parsePage(value: unknown, index: number, paths: Set<string>): PagePlanPage {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`page plan pages[${index}] must be an object`);
  }
  const raw = value as Record<string, unknown>;
  const action = stringField(raw.action).toLowerCase();
  if (action !== "create" && action !== "update") {
    throw new Error(`page plan pages[${index}].action must be create or update`);
  }
  const type = stringField(raw.type).toLowerCase();
  if (!isValidPageType(type) || type === "page") {
    throw new Error(`page plan pages[${index}].type is invalid: ${type || "(missing)"}`);
  }
  const title = stringField(raw.title);
  if (!title) throw new Error(`page plan pages[${index}].title is required`);
  if (type === "entity" && (title.toUpperCase().includes("REDACTED") || stringField(raw.path).toUpperCase().includes("REDACTED"))) {
    throw new Error(`page plan entity must not use REDACTED placeholder: ${title}`);
  }
  if (type === "entity" && action === "create") {
    assertAtomicEntityTitle(title);
  }
  const relPath = normalizeWikiRelPath(normalizeWikiFilePath(stringField(raw.path)));
  validateWikiWritePath(relPath);
  if (paths.has(relPath)) throw new Error(`page plan contains duplicate path: ${relPath}`);
  paths.add(relPath);

  const reuseReason = stringField(raw.reuse_reason);
  if (action === "create" && !reuseReason) {
    throw new Error(`page plan create requires reuse_reason: ${relPath}`);
  }
  const documentID = stringField(raw.document_id);
  if (action === "update" && !relPath && !documentID) {
    throw new Error(`page plan update requires an existing document_id/path at pages[${index}]`);
  }

  const relations = parseRelations(raw.relations, index);
  const mirrorRefs = parseMirrorRefs(raw.mirror_refs, index);
  return {
    path: relPath,
    action,
    type,
    title,
    ...(documentID ? { document_id: documentID } : {}),
    ...(reuseReason ? { reuse_reason: reuseReason } : {}),
    relations,
    ...(mirrorRefs.length > 0 ? { mirror_refs: mirrorRefs } : {}),
  };
}

function parseMirrorRefs(value: unknown, pageIndex: number): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw new Error(`page plan pages[${pageIndex}].mirror_refs must be an array`);
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") continue;
    let clean = entry.trim();
    if (clean.startsWith("[[") && clean.endsWith("]]")) {
      clean = clean.slice(2, -2).trim();
    }
    const pipeIdx = clean.indexOf("|");
    if (pipeIdx >= 0) clean = clean.slice(0, pipeIdx).trim();
    clean = clean.replace(/^(?:blueprint|mirror):/i, "").replace(/^\/+|\/+$/g, "").toLowerCase();
    if (!clean || !clean.includes("/") || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

function parseRelations(value: unknown, pageIndex: number): PagePlanRelation[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(`page plan pages[${pageIndex}].relations must be an array`);
  return value.map((entry, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error(`page plan pages[${pageIndex}].relations[${index}] must be an object`);
    }
    const raw = entry as Record<string, unknown>;
    const target = stringField(raw.target);
    const kind = stringField(raw.kind);
    if (!target || !kind) {
      throw new Error(`page plan relation requires target and kind at pages[${pageIndex}].relations[${index}]`);
    }
    return { target, kind };
  });
}

function normalizeProposedFolderPath(raw: string): string {
  return raw.trim().replace(/^wiki\//, "").replace(/^\/+|\/+$/g, "");
}

function parseProposedFolders(
  value: unknown,
  existingFolderPaths?: ReadonlySet<string>,
): PagePlanProposedFolder[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error("page plan proposed_folders must be an array");

  const deeperPaths = new Set<string>();
  for (const entry of value) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const rawPath = normalizeProposedFolderPath(stringField((entry as Record<string, unknown>).path));
    const parts = rawPath.split("/").filter(Boolean);
    if (parts.length >= WIKI_PROPOSED_MIN_DEPTH && parts.length <= WIKI_PROPOSED_MAX_DEPTH) {
      deeperPaths.add(rawPath);
    }
  }

  const seen = new Set<string>();
  const out: PagePlanProposedFolder[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const entry = value[index];
    if (typeof entry === "string") {
      const candidatePath = normalizeProposedFolderPath(entry);
      if (candidatePath && existingFolderPaths?.has(candidatePath)) {
        continue;
      }
      throw new Error(`page plan proposed_folders[${index}] must be an object`);
    }
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error(`page plan proposed_folders[${index}] must be an object`);
    }
    const raw = entry as Record<string, unknown>;
    const rawPath = normalizeProposedFolderPath(stringField(raw.path));
    const parts = rawPath.split("/").filter(Boolean);
    const isCoveredAncestor =
      parts.length === 1 && [...deeperPaths].some((p) => p.startsWith(`${rawPath}/`));
    const displayName = stringField(raw.display_name);
    const description = stringField(raw.description);
    if (!rawPath || !displayName || !description) {
      throw new Error(`page plan proposed_folders[${index}] requires path, display_name, and description`);
    }
    if (
      !isCoveredAncestor &&
      (parts.length < WIKI_PROPOSED_MIN_DEPTH || parts.length > WIKI_PROPOSED_MAX_DEPTH)
    ) {
      throw new Error(
        `page plan proposed_folders[${index}] must be a ${WIKI_PROPOSED_MIN_DEPTH}-${WIKI_PROPOSED_MAX_DEPTH} level knowledge-domain path: ${rawPath}`,
      );
    }
    if (LEGACY_TYPE_ROOTS.has(parts[0]!.toLowerCase())) {
      throw new Error(
        `page plan proposed_folders[${index}] must not start with legacy type root "${parts[0]}": ${rawPath}`,
      );
    }
    if (!parts.every((seg) => isCanonicalSlugSegment(seg))) {
      throw new Error(
        `page plan proposed_folders[${index}] path must use lowercase English kebab-case slugs: ${rawPath}`,
      );
    }
    if (seen.has(rawPath)) {
      throw new Error(`page plan proposed_folders contains duplicate path: ${rawPath}`);
    }
    seen.add(rawPath);
    out.push({ path: rawPath, display_name: displayName, description });
  }
  return out;
}

export function assertBlocksMatchApprovedPlan(
  blocks: Map<string, string>,
  planJson: string,
): void {
  let parsed: { changes?: Array<{ path?: string; to_path?: string }> };
  try {
    parsed = JSON.parse(planJson) as { changes?: Array<{ path?: string; to_path?: string }> };
  } catch {
    return;
  }
  const changes = parsed.changes;
  if (!Array.isArray(changes) || changes.length === 0) return;
  const allowed = new Set<string>();
  for (const ch of changes) {
    if (typeof ch.path === "string" && ch.path.trim()) {
      try {
        allowed.add(normalizeWikiRelPath(normalizeWikiFilePath(ch.path)));
      } catch {
        // ignore
      }
    }
    if (typeof ch.to_path === "string" && ch.to_path.trim()) {
      try {
        allowed.add(normalizeWikiRelPath(normalizeWikiFilePath(ch.to_path)));
      } catch {
        // ignore
      }
    }
  }
  if (allowed.size === 0) return;
  for (const [rawPath, content] of blocks) {
    if (content === "---DELETE---\n") continue;
    const rel = normalizeWikiRelPath(normalizeWikiFilePath(rawPath));
    if (!allowed.has(rel)) {
      throw new GenerationPlanMismatchError(`生成路径未包含在已批准计划中: ${rel}`);
    }
  }
}

export function detectPagePlanThresholdIssue(
  plan: AnalysisPagePlan,
): { code: "page_threshold" | "concept_threshold"; message: string } | null {
  const pages = plan.pages;
  const business = pages.filter((page) => page.action === "create" && page.type !== "source");
  const entities = business.filter((page) => page.type === "entity");
  const nonEntityBusiness = business.filter((page) => page.type !== "entity");
  if (entities.length > PAGE_PLAN_MAX_NEW_ENTITIES) {
    return {
      code: "page_threshold",
      message: `一个 source 计划新增 ${entities.length} 个 entity 页，超过 ${PAGE_PLAN_MAX_NEW_ENTITIES} 个，必须转入 review 并逐页确认 reuse_reason`,
    };
  }
  if (nonEntityBusiness.length > PAGE_PLAN_MAX_NEW_NON_ENTITY_BUSINESS) {
    return {
      code: "page_threshold",
      message: `一个 source 计划新增 ${nonEntityBusiness.length} 个非 entity 业务页，超过 ${PAGE_PLAN_MAX_NEW_NON_ENTITY_BUSINESS} 个，必须转入 review 并逐页确认 reuse_reason`,
    };
  }
  if (business.length > PAGE_PLAN_MAX_NEW_TOTAL) {
    return {
      code: "page_threshold",
      message: `一个 source 计划新增总计 ${business.length} 个业务页，超过 ${PAGE_PLAN_MAX_NEW_TOTAL} 个，必须转入 review 并逐页确认 reuse_reason`,
    };
  }
  const concepts = business.filter((page) => page.type === "concept").length;
  if (concepts > PAGE_PLAN_MAX_NEW_CONCEPTS) {
    return {
      code: "concept_threshold",
      message: `一个 source 计划包含 ${concepts} 个 concept，超过 ${PAGE_PLAN_MAX_NEW_CONCEPTS} 个，必须转入 review 并逐页确认 reuse_reason`,
    };
  }
  return null;
}

export function assertPagePlanReviewThreshold(plan: AnalysisPagePlan): void {
  const issue = detectPagePlanThresholdIssue(plan);
  if (issue) {
    throw new PagePlanReviewRequiredError(issue.message, plan, {
      reasonCode: issue.code,
      reasonDetail: issue.message,
    });
  }
}

export async function ensureProposedFolders(
  db: Store | null,
  proposedFolders: readonly PagePlanProposedFolder[] | undefined,
  recorder?: JobRecorder | null,
): Promise<string[]> {
  if (!db || !proposedFolders || proposedFolders.length === 0) return [];
  if (typeof db.createFolder !== "function") return [];

  const existingFolders =
    typeof db.listFolders === "function" ? await db.listFolders(true).catch(() => []) : [];
  const existingMap = new Map(existingFolders.map((f) => [f.path, f]));
  const metaByPath = new Map<string, PagePlanProposedFolder>();
  for (const proposed of proposedFolders) {
    const cleanPath = proposed.path.replace(/^wiki\//, "").replace(/^\/+|\/+$/g, "");
    const parts = cleanPath.split("/").filter(Boolean);
    if (parts.length === 0 || parts.length > WIKI_PROPOSED_MAX_DEPTH) continue;
    if (
      !parts.every((seg) => isCanonicalSlugSegment(seg)) ||
      LEGACY_TYPE_ROOTS.has(parts[0]!.toLowerCase())
    ) {
      continue;
    }
    metaByPath.set(cleanPath, { ...proposed, path: cleanPath });
  }
  const created: string[] = [];

  for (const proposed of proposedFolders) {
    const cleanPath = proposed.path.replace(/^wiki\//, "").replace(/^\/+|\/+$/g, "");
    const parts = cleanPath.split("/").filter(Boolean);
    if (parts.length < WIKI_PROPOSED_MIN_DEPTH || parts.length > WIKI_PROPOSED_MAX_DEPTH) continue;
    if (
      !parts.every((seg) => isCanonicalSlugSegment(seg)) ||
      LEGACY_TYPE_ROOTS.has(parts[0]!.toLowerCase())
    ) {
      continue;
    }

    for (let i = 1; i <= parts.length; i += 1) {
      const prefix = parts.slice(0, i).join("/");
      const isLeaf = i === parts.length;
      const meta = metaByPath.get(prefix) ?? (isLeaf ? proposed : undefined);
      const existing = existingMap.get(prefix);
      if (!existing) {
        const displayName = (meta?.display_name ?? "").trim() || parts[i - 1]!;
        const description = (meta?.description ?? "").trim();
        await db.createFolder({
          path: prefix,
          display_name: displayName,
          description,
        });
        existingMap.set(prefix, {
          path: prefix,
          display_name: displayName,
          description,
          sort_order: 0,
          created_at: "",
          updated_at: "",
          direct_count: 0,
          total_count: 0,
        });
        created.push(prefix);
        if (isLeaf || meta) {
          recorder?.record("analysis", "info", `created folder: ${prefix}`, (meta ?? proposed) as unknown as Record<string, unknown>);
        }
      } else if (meta && typeof db.updateFolder === "function") {
        const seg = parts[i - 1]!;
        const currentDn = (existing.display_name ?? "").trim();
        const needsDn = (!currentDn || currentDn === seg) && Boolean(meta.display_name.trim()) && meta.display_name.trim() !== seg;
        const needsDesc = !(existing.description ?? "").trim() && Boolean(meta.description.trim());
        if (needsDn || needsDesc) {
          await db.updateFolder(prefix, {
            ...(needsDn ? { display_name: meta.display_name.trim() } : {}),
            ...(needsDesc ? { description: meta.description.trim() } : {}),
          });
          if (needsDn) existing.display_name = meta.display_name.trim();
          if (needsDesc) existing.description = meta.description.trim();
        }
      }
    }
  }
  return created;
}

export async function ensureApprovedPlanFolders(
  db: Store | null,
  planJson: string,
  recorder?: JobRecorder | null,
): Promise<string[]> {
  if (!db || typeof db.createFolder !== "function" || !planJson.trim()) return [];
  let parsed: {
    proposed_folders?: unknown;
    changes?: Array<{ path?: string; to_path?: string }>;
  };
  try {
    parsed = JSON.parse(planJson) as {
      proposed_folders?: unknown;
      changes?: Array<{ path?: string; to_path?: string }>;
    };
  } catch {
    return [];
  }

  const created: string[] = [];
  if (Array.isArray(parsed.proposed_folders) && parsed.proposed_folders.length > 0) {
    try {
      const validFolders = parseProposedFolders(parsed.proposed_folders);
      created.push(...(await ensureProposedFolders(db, validFolders, recorder)));
    } catch {
      // Ignore malformed proposed_folders entries; path-derived fallback below handles valid 2-level targets.
    }
  }

  const existingFolders =
    typeof db.listFolders === "function" ? await db.listFolders(true).catch(() => []) : [];
  const folderSet = new Set(existingFolders.map((f) => f.path));

  for (const ch of parsed.changes ?? []) {
    for (const rawTarget of [ch.path, ch.to_path]) {
      if (typeof rawTarget !== "string" || !rawTarget.trim()) continue;
      let relPath = "";
      try {
        relPath = normalizeWikiRelPath(normalizeWikiFilePath(rawTarget));
      } catch {
        continue;
      }
      if (RESERVED_TOP_LEVEL_WIKI_PAGES.has(relPath) || relPath.startsWith("wiki/sources/")) {
        continue;
      }
      const folder = folderPathFromWikiRelPath(relPath);
      const parts = folder ? folder.split("/").filter(Boolean) : [];
      if (parts.length < WIKI_PROPOSED_MIN_DEPTH || parts.length > WIKI_PROPOSED_MAX_DEPTH) continue;
      if (
        !parts.every((seg) => isCanonicalSlugSegment(seg)) ||
        LEGACY_TYPE_ROOTS.has(parts[0]!.toLowerCase())
      ) {
        continue;
      }
      for (let i = 1; i <= parts.length; i += 1) {
        const prefix = parts.slice(0, i).join("/");
        if (!folderSet.has(prefix)) {
          await db.createFolder({ path: prefix, display_name: parts[i - 1]!, description: "" });
          folderSet.add(prefix);
          created.push(prefix);
          if (i === parts.length) {
            recorder?.record("apply_files", "info", `auto-registered approved folder: ${prefix}`, null);
          }
        }
      }
    }
  }
  return created;
}

function stringField(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
