import { FolderValidationError } from "../store/postgres/folders.js";
import {
  ancestorFolderPaths,
  folderPathFromWikiRelPath,
  isCanonicalSlugSegment,
  isCanonicalWikiSlugPath,
  isFolderOverviewPath,
  normalizeFolderPath,
  normalizeWikiRelPath,
  RESERVED_TOP_LEVEL_WIKI_PAGES,
  validateFolderPath,
  validateWikiWritePath,
  WIKI_TOPIC_MAX_DEPTH,
  WIKI_TOPIC_MIN_DEPTH,
  wikiSubdirFromPath,
} from "./wiki_org.js";
import type { Store } from "../store/interfaces.js";
import {
  CONFIG_DOC_LANGUAGE,
  CONFIG_INGEST_REVIEW_MODE,
  DEFAULT_INGEST_REVIEW_MODE,
  DEFAULT_SPACE_ID,
  type DocLanguage,
  type IngestReviewMode,
} from "../store/types.js";

export const CONFIG_STRUCTURE_POLICY_MODE = "structure_policy_mode";

export const STRUCTURE_POLICY_MODES = ["legacy", "report", "enforce"] as const;
export type StructurePolicyMode = (typeof STRUCTURE_POLICY_MODES)[number];
export const DEFAULT_STRUCTURE_POLICY_MODE: StructurePolicyMode = "report";

export const OPEN_AUTO_FOLDER_DOMAINS = new Set<string>();

export type WikiWriteOrigin =
  | "auto_ingest"
  | "manual"
  | "migration"
  | "rollback"
  | "reindex";

export interface WikiPlacementContext {
  mode: StructurePolicyMode;
  origin: WikiWriteOrigin;
  existing: boolean;
  folders: ReadonlySet<string>;
}

export interface WikiPlacementDecision {
  path: string;
  legacy: boolean;
  warnings: string[];
}

export const LEGACY_TYPE_ROOTS = new Set([
  "concepts",
  "entities",
  "devices",
  "synthesis",
  "comparisons",
  "queries",
  "experiences",
  "ledgers",
]);

export function parseStructurePolicyMode(raw: string): StructurePolicyMode {
  const value = raw.trim().toLowerCase();
  if (!value) return DEFAULT_STRUCTURE_POLICY_MODE;
  if (value === "legacy" || value === "report" || value === "enforce") return value;
  throw new Error(`structure_policy_mode must be legacy, report, or enforce; got "${raw}"`);
}

export function parseIngestReviewMode(
  raw: string,
  options: { allowEmpty?: boolean } = {},
): IngestReviewMode | "" {
  const value = raw.trim().toLowerCase();
  if (!value) {
    if (options.allowEmpty) return "";
    return DEFAULT_INGEST_REVIEW_MODE;
  }
  if (value === "skip" || value === "auto") return value;
  throw new Error(`ingest_review_mode must be auto or skip; got "${raw}"`);
}

export function parseDocLanguage(
  raw: string,
  options: { allowEmpty?: boolean } = {},
): "" | DocLanguage {
  const value = raw.trim().toLowerCase();
  if (!value) {
    return options.allowEmpty ? "" : "zh";
  }
  if (value === "zh" || value === "en") return value;
  throw new Error(`doc_language must be 'zh' or 'en'; got "${raw}"`);
}

export interface ResolvedSpaceDocLanguage {
  effective: DocLanguage;
  own: "" | DocLanguage;
  global: DocLanguage;
}

export async function resolveSpaceDocLanguage(
  db: Partial<Pick<Store, "spaceId" | "getConfig" | "getSpace">> | null | undefined,
): Promise<ResolvedSpaceDocLanguage> {
  if (!db) {
    return { effective: "zh", own: "", global: "zh" };
  }
  const spaceId = (db.spaceId ?? "").trim() || DEFAULT_SPACE_ID;
  const [space, rawGlobal] = await Promise.all([
    typeof db.getSpace === "function" ? db.getSpace(spaceId).catch(() => null) : Promise.resolve(null),
    typeof db.getConfig === "function" ? db.getConfig(CONFIG_DOC_LANGUAGE).catch(() => "") : Promise.resolve(""),
  ]);
  const globalLang: DocLanguage = rawGlobal.trim().toLowerCase() === "en" ? "en" : "zh";
  const ownRaw = (space?.doc_language ?? "").trim().toLowerCase();
  const own: "" | DocLanguage = ownRaw === "zh" || ownRaw === "en" ? ownRaw : "";
  return {
    effective: own || globalLang,
    own,
    global: globalLang,
  };
}

export async function resolveEffectiveDocLanguage(
  db: Partial<Pick<Store, "spaceId" | "getConfig" | "getSpace">> | null | undefined,
): Promise<DocLanguage> {
  return (await resolveSpaceDocLanguage(db)).effective;
}

export function normalizeOpenAutoFolderDomains(domains: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of domains) {
    const clean = item.trim().toLowerCase();
    if (!clean) continue;
    if (clean !== "*" && !isCanonicalSlugSegment(clean)) {
      throw new Error(`invalid open auto folder domain: "${item}" (must be "*" or lowercase kebab-case slug)`);
    }
    if (!seen.has(clean)) {
      seen.add(clean);
      result.push(clean);
    }
  }
  return result;
}

export function isDomainOpenForAutoFolder(
  domain: string,
  openDomains: readonly string[] | "*",
): boolean {
  if (openDomains === "*") return true;
  const normalized = domain.trim().toLowerCase();
  return openDomains.includes("*") || openDomains.includes(normalized);
}

export interface ResolvedSpaceIngestPolicy {
  spaceId: string;
  structurePolicyMode: StructurePolicyMode;
  structurePolicyModeOwn: "" | StructurePolicyMode;
  globalStructurePolicyMode: StructurePolicyMode;
  openAutoFolderDomains: string[] | "*";
  openAutoFolderDomainsOwn: string[] | null;
  ingestReviewMode: IngestReviewMode;
  ingestReviewModeOwn: "" | IngestReviewMode;
  globalIngestReviewMode: IngestReviewMode;
}

export async function resolveSpaceIngestPolicy(
  db: Partial<Pick<Store, "spaceId" | "getConfig" | "getSpace">> | null | undefined,
): Promise<ResolvedSpaceIngestPolicy> {
  if (!db) {
    return {
      spaceId: DEFAULT_SPACE_ID,
      structurePolicyMode: DEFAULT_STRUCTURE_POLICY_MODE,
      structurePolicyModeOwn: "",
      globalStructurePolicyMode: DEFAULT_STRUCTURE_POLICY_MODE,
      openAutoFolderDomains: "*",
      openAutoFolderDomainsOwn: null,
      ingestReviewMode: DEFAULT_INGEST_REVIEW_MODE,
      ingestReviewModeOwn: "",
      globalIngestReviewMode: DEFAULT_INGEST_REVIEW_MODE,
    };
  }
  const spaceId = (db.spaceId ?? "").trim() || DEFAULT_SPACE_ID;
  const [space, rawGlobalMode, rawGlobalReview] = await Promise.all([
    typeof db.getSpace === "function" ? db.getSpace(spaceId).catch(() => null) : Promise.resolve(null),
    typeof db.getConfig === "function"
      ? db.getConfig(CONFIG_STRUCTURE_POLICY_MODE).catch(() => "")
      : Promise.resolve(""),
    typeof db.getConfig === "function"
      ? db.getConfig(CONFIG_INGEST_REVIEW_MODE).catch(() => "")
      : Promise.resolve(""),
  ]);

  let globalStructurePolicyMode: StructurePolicyMode = DEFAULT_STRUCTURE_POLICY_MODE;
  try {
    globalStructurePolicyMode = parseStructurePolicyMode(rawGlobalMode);
  } catch {
    globalStructurePolicyMode = DEFAULT_STRUCTURE_POLICY_MODE;
  }

  let structurePolicyModeOwn: "" | StructurePolicyMode = "";
  if (space?.structure_policy_mode?.trim()) {
    try {
      structurePolicyModeOwn = parseStructurePolicyMode(space.structure_policy_mode);
    } catch {
      structurePolicyModeOwn = "";
    }
  }
  const structurePolicyMode: StructurePolicyMode = structurePolicyModeOwn || globalStructurePolicyMode;

  let openAutoFolderDomains: string[] | "*";
  let openAutoFolderDomainsOwn: string[] | null = null;
  if (Array.isArray(space?.open_auto_folder_domains)) {
    const normalized = normalizeOpenAutoFolderDomains(space.open_auto_folder_domains);
    openAutoFolderDomainsOwn = normalized;
    openAutoFolderDomains = normalized.includes("*") ? "*" : normalized;
  } else {
    openAutoFolderDomains = structurePolicyMode === "enforce" ? [] : "*";
  }

  let globalIngestReviewMode: IngestReviewMode = DEFAULT_INGEST_REVIEW_MODE;
  const trimmedGlobalReview = rawGlobalReview.trim().toLowerCase();
  if (trimmedGlobalReview === "manual") {
    globalIngestReviewMode = "auto";
  } else {
    try {
      globalIngestReviewMode = (parseIngestReviewMode(rawGlobalReview) || DEFAULT_INGEST_REVIEW_MODE) as IngestReviewMode;
    } catch {
      globalIngestReviewMode = DEFAULT_INGEST_REVIEW_MODE;
    }
  }

  let ingestReviewModeOwn: "" | IngestReviewMode = "";
  const trimmedSpaceReview = space?.ingest_review_mode?.trim().toLowerCase() ?? "";
  if (trimmedSpaceReview === "manual") {
    ingestReviewModeOwn = "auto";
  } else if (trimmedSpaceReview) {
    try {
      ingestReviewModeOwn = parseIngestReviewMode(trimmedSpaceReview, { allowEmpty: true });
    } catch {
      ingestReviewModeOwn = "";
    }
  }
  const ingestReviewMode: IngestReviewMode = ingestReviewModeOwn || globalIngestReviewMode;

  return {
    spaceId,
    structurePolicyMode,
    structurePolicyModeOwn,
    globalStructurePolicyMode,
    openAutoFolderDomains,
    openAutoFolderDomainsOwn,
    ingestReviewMode,
    ingestReviewModeOwn,
    globalIngestReviewMode,
  };
}

export function writeOriginForChangeSet(kind: string): WikiWriteOrigin {
  switch (kind.trim().toLowerCase()) {
    case "ingest":
    case "review_apply":
      return "auto_ingest";
    case "import":
    case "migration":
      return "migration";
    case "rollback":
      return "rollback";
    case "reindex":
      return "reindex";
    default:
      return "manual";
  }
}

export function evaluateWikiPlacement(
  relPath: string,
  context: WikiPlacementContext,
): WikiPlacementDecision {
  const normalized = normalizeWikiRelPath(relPath);
  validateWikiWritePath(normalized);
  const decision: WikiPlacementDecision = { path: normalized, legacy: false, warnings: [] };
  if (
    RESERVED_TOP_LEVEL_WIKI_PAGES.has(normalized) ||
    normalized.startsWith("wiki/sources/") ||
    context.origin === "migration" ||
    context.origin === "rollback" ||
    context.origin === "reindex" ||
    context.mode === "legacy"
  ) {
    return decision;
  }

  decision.legacy = LEGACY_TYPE_ROOTS.has(wikiSubdirFromPath(normalized).toLowerCase());
  if (decision.legacy) {
    if (context.existing) {
      decision.warnings.push(`旧页面原地更新，允许保留 legacy 路径直至迁移: ${normalized}`);
      return decision;
    }
    if (context.mode === "enforce" && context.origin === "auto_ingest") {
      throw new Error(`新自动业务页禁止写入 legacy 类型根: ${normalized}`);
    }
    if (context.origin === "manual") {
      throw new Error(`新业务页禁止写入 legacy 类型根，请放入英文小写 kebab-case 主题目录: ${normalized}`);
    }
    decision.warnings.push(`legacy 类型根仅用于兼容，请迁移到主题域/主题组: ${normalized}`);
    return decision;
  }

  if (!context.existing && !isFolderOverviewPath(normalized) && !isCanonicalWikiSlugPath(normalized)) {
    throw new Error(
      `Wiki 路径必须使用全英文小写 kebab-case slug（^[a-z0-9]+(?:-[a-z0-9]+)*$），中文标题请写入 title/display_name: ${normalized}`,
    );
  }

  if (context.mode !== "enforce" || context.existing) {
    return decision;
  }
  const folder = folderPathFromWikiRelPath(normalized);
  const depth = folder ? folder.split("/").length : 0;
  if (depth < WIKI_TOPIC_MIN_DEPTH || depth > WIKI_TOPIC_MAX_DEPTH) {
    throw new Error(`新业务页必须位于已登记的主题域/主题组（2–4 层金字塔路径）: ${normalized}`);
  }
  if (!context.folders.has(folder)) {
    throw new Error(
      `目标主题目录未登记，请先通过 POST /api/v1/folders 显式创建并填写中文 display_name 与边界 description: ${folder}`,
    );
  }
  return decision;
}

export async function assertCanonicalWikiFolderPath(
  db: Partial<Pick<Store, "spaceId" | "getConfig" | "getSpace">> | null | undefined,
  rawFolderPath: string,
  options: { allowEmpty?: boolean } = {},
): Promise<string> {
  const clean = normalizeFolderPath(rawFolderPath);
  if (!clean) {
    if (options.allowEmpty) return "";
    throw new FolderValidationError("folder path is required");
  }
  let validated: string;
  try {
    validated = validateFolderPath(clean);
  } catch (error) {
    throw new FolderValidationError(error instanceof Error ? error.message : String(error));
  }
  const policy = await resolveSpaceIngestPolicy(db);
  if (policy.structurePolicyMode === "legacy") return validated;
  const parts = validated.split("/");
  for (const seg of parts) {
    if (!isCanonicalSlugSegment(seg)) {
      throw new FolderValidationError(
        `Wiki 目录段 "${seg}" 必须使用全英文小写 kebab-case slug（^[a-z0-9]+(?:-[a-z0-9]+)*$），中文名称请写入 display_name`,
      );
    }
  }
  return validated;
}

export async function assertCanonicalWikiWritePath(
  db: Partial<Pick<Store, "spaceId" | "getConfig" | "getSpace" | "listFolders">> | null | undefined,
  relPath: string,
  options: { existing?: boolean; origin?: WikiWriteOrigin; plannedFolders?: Iterable<string> } = {},
): Promise<WikiPlacementDecision> {
  const normalized = normalizeWikiRelPath(relPath);
  validateWikiWritePath(normalized);
  const policy = await resolveSpaceIngestPolicy(db);
  const folders =
    typeof db?.listFolders === "function"
      ? new Set((await db.listFolders(true).catch(() => [])).map((f) => f.path))
      : new Set<string>();
  if (options.plannedFolders) {
    for (const rawFolder of options.plannedFolders) {
      const clean = normalizeFolderPath(rawFolder);
      if (clean) folders.add(clean);
    }
  }
  return evaluateWikiPlacement(normalized, {
    mode: policy.structurePolicyMode,
    origin: options.origin ?? "manual",
    existing: Boolean(options.existing),
    folders,
  });
}

function isBareWikiFolderDisplayName(displayName: string | undefined | null, folderPath: string): boolean {
  const dn = (displayName ?? "").trim();
  if (!dn) return true;
  const norm = normalizeFolderPath(folderPath);
  if (!norm) return false;
  const leaf = norm.split("/").pop() ?? norm;
  const lower = dn.toLowerCase();
  return lower === leaf.toLowerCase() || lower === norm.toLowerCase();
}

export async function validateWikiFolderEnforceMutation(
  db: Partial<Pick<Store, "spaceId" | "getConfig" | "getSpace" | "getFolder">> | null | undefined,
  options: {
    action: "create" | "update" | "delete";
    path: string;
    displayName?: string;
    providedAncestorPaths?: ReadonlySet<string>;
    deleteMode?: "empty" | "move_to_parent" | "cascade";
    targetFolder?: string;
  },
): Promise<{ canonicalPath: string; mode: StructurePolicyMode }> {
  const canonicalPath =
    options.action === "create"
      ? await assertCanonicalWikiFolderPath(db, options.path)
      : normalizeFolderPath(options.path);
  const policy = await resolveSpaceIngestPolicy(db);
  const mode = policy.structurePolicyMode;
  if (mode !== "enforce") {
    return { canonicalPath, mode };
  }

  if (options.action === "create") {
    if (isBareWikiFolderDisplayName(options.displayName, canonicalPath)) {
      throw new FolderValidationError(
        `display_name is required for folder "${canonicalPath}" under enforce policy (do not leave empty or bare English slug)`,
      );
    }
    const parentPaths = ancestorFolderPaths(canonicalPath).slice(0, -1);
    for (const parentPath of parentPaths) {
      if (options.providedAncestorPaths?.has(parentPath)) continue;
      const existingParent =
        typeof db?.getFolder === "function"
          ? await db.getFolder(parentPath).catch(() => null)
          : null;
      if (!existingParent) {
        throw new FolderValidationError(
          `parent folder "${parentPath}" does not exist under enforce policy; create it with display_name first or pass ancestors[]`,
        );
      }
    }
  } else if (options.action === "update") {
    if (options.displayName !== undefined && isBareWikiFolderDisplayName(options.displayName, canonicalPath)) {
      throw new FolderValidationError(
        `display_name cannot be empty or bare English slug for folder "${canonicalPath}" under enforce policy`,
      );
    }
  } else if (options.action === "delete") {
    const cleanTarget = normalizeFolderPath(options.targetFolder ?? "");
    if (options.deleteMode === "move_to_parent" && !cleanTarget && !canonicalPath.includes("/")) {
      throw new FolderValidationError(
        `cannot use move_to_parent on top-level folder "${canonicalPath}" under enforce policy without explicit target_folder (would drop pages into wiki root)`,
      );
    }
  }

  return { canonicalPath, mode };
}
