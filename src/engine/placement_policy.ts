import {
  folderPathFromWikiRelPath,
  isCanonicalSlugSegment,
  isCanonicalWikiSlugPath,
  isFolderOverviewPath,
  normalizeWikiRelPath,
  RESERVED_TOP_LEVEL_WIKI_PAGES,
  validateWikiWritePath,
  wikiSubdirFromPath,
} from "./wiki_org.js";
import type { Store } from "../store/interfaces.js";
import {
  CONFIG_DOC_LANGUAGE,
  CONFIG_INGEST_REVIEW_MODE,
  DEFAULT_SPACE_ID,
  type DocLanguage,
  type IngestReviewMode,
} from "../store/types.js";

export const CONFIG_STRUCTURE_POLICY_MODE = "structure_policy_mode";

export const STRUCTURE_POLICY_MODES = ["legacy", "report", "enforce"] as const;
export type StructurePolicyMode = (typeof STRUCTURE_POLICY_MODES)[number];

export const OPEN_AUTO_FOLDER_DOMAINS = new Set(["products"]);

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
  if (!value) return "legacy";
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
    return "manual";
  }
  if (value === "skip" || value === "manual" || value === "auto") return value;
  throw new Error(`ingest_review_mode must be skip, manual, or auto; got "${raw}"`);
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
  openAutoFolderDomains: string[] | "*";
  openAutoFolderDomainsOwn: string[] | null;
  ingestReviewMode: IngestReviewMode;
  ingestReviewModeOwn: "" | IngestReviewMode;
}

export async function resolveSpaceIngestPolicy(
  db: Partial<Pick<Store, "spaceId" | "getConfig" | "getSpace">> | null | undefined,
): Promise<ResolvedSpaceIngestPolicy> {
  if (!db) {
    return {
      spaceId: DEFAULT_SPACE_ID,
      structurePolicyMode: "legacy",
      openAutoFolderDomains: ["products"],
      openAutoFolderDomainsOwn: null,
      ingestReviewMode: "manual",
      ingestReviewModeOwn: "",
    };
  }
  const spaceId = (db.spaceId ?? "").trim() || DEFAULT_SPACE_ID;
  const isDefault = spaceId === DEFAULT_SPACE_ID;
  const space =
    typeof db.getSpace === "function" ? await db.getSpace(spaceId).catch(() => null) : null;

  let structurePolicyMode: StructurePolicyMode | null = null;
  if (space?.structure_policy_mode?.trim()) {
    try {
      structurePolicyMode = parseStructurePolicyMode(space.structure_policy_mode);
    } catch {
      structurePolicyMode = null;
    }
  }
  if (!structurePolicyMode) {
    if (isDefault || !space) {
      const rawGlobalMode =
        typeof db.getConfig === "function"
          ? await db.getConfig(CONFIG_STRUCTURE_POLICY_MODE).catch(() => "")
          : "";
      try {
        structurePolicyMode = parseStructurePolicyMode(rawGlobalMode);
      } catch {
        structurePolicyMode = "legacy";
      }
    } else {
      structurePolicyMode = "report";
    }
  }

  let openAutoFolderDomains: string[] | "*";
  let openAutoFolderDomainsOwn: string[] | null = null;
  if (Array.isArray(space?.open_auto_folder_domains)) {
    const normalized = normalizeOpenAutoFolderDomains(space.open_auto_folder_domains);
    openAutoFolderDomainsOwn = normalized;
    openAutoFolderDomains = normalized.includes("*") ? "*" : normalized;
  } else if (isDefault || !space) {
    openAutoFolderDomains = ["products"];
  } else {
    openAutoFolderDomains = structurePolicyMode === "enforce" ? [] : "*";
  }

  let ingestReviewModeOwn: "" | IngestReviewMode = "";
  let ingestReviewMode: IngestReviewMode;
  if (space?.ingest_review_mode?.trim()) {
    const parsed = parseIngestReviewMode(space.ingest_review_mode, { allowEmpty: true });
    ingestReviewModeOwn = parsed;
    ingestReviewMode = parsed || "manual";
  } else {
    const rawGlobalReview =
      typeof db.getConfig === "function"
        ? await db.getConfig(CONFIG_INGEST_REVIEW_MODE).catch(() => "")
        : "";
    try {
      ingestReviewMode = parseIngestReviewMode(rawGlobalReview) as IngestReviewMode;
    } catch {
      ingestReviewMode = "manual";
    }
  }

  return {
    spaceId,
    structurePolicyMode,
    openAutoFolderDomains,
    openAutoFolderDomainsOwn,
    ingestReviewMode,
    ingestReviewModeOwn,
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
    if (context.origin === "auto_ingest" && context.existing) {
      decision.warnings.push(`旧页面原地更新，允许保留 legacy 路径直至迁移: ${normalized}`);
      return decision;
    }
    if (context.mode === "enforce" && context.origin === "auto_ingest") {
      throw new Error(`新自动业务页禁止写入 legacy 类型根: ${normalized}`);
    }
    decision.warnings.push(`legacy 类型根仅用于兼容，请迁移到主题域/主题组: ${normalized}`);
    return decision;
  }

  if (context.mode !== "enforce" || context.origin !== "auto_ingest" || context.existing) {
    if (
      context.mode === "report" &&
      context.origin === "auto_ingest" &&
      !context.existing &&
      !isCanonicalWikiSlugPath(normalized)
    ) {
      decision.warnings.push(`路径不符合 A1 英文 kebab-case slug 规范: ${normalized}`);
    }
    return decision;
  }
  const folder = folderPathFromWikiRelPath(normalized);
  const depth = folder ? folder.split("/").length : 0;
  if (depth < 2 || depth > 3) {
    throw new Error(`新自动业务页必须位于已登记的主题域/主题组（默认两层，例外最多三层）: ${normalized}`);
  }
  if (!context.folders.has(folder)) {
    throw new Error(`目标主题组未登记，自动 job 不得直接创建新主题目录: ${folder}`);
  }
  if (!isFolderOverviewPath(normalized) && !isCanonicalWikiSlugPath(normalized)) {
    throw new Error(`新自动业务页路径必须符合全英文小写 kebab-case slug 规范: ${normalized}`);
  }
  return decision;
}
