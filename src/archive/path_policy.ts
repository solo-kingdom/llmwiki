import path from "node:path";
import { LEGACY_TYPE_ROOTS, resolveSpaceIngestPolicy } from "../engine/placement_policy.js";
import type { Store } from "../store/interfaces.js";
import {
  ancestorArchiveFolderPaths,
  ArchiveValidationError,
  normalizeArchiveFolderPath,
} from "../store/postgres/archives.js";

export const ARCHIVE_MAX_FOLDER_DEPTH = 4;
export const ARCHIVE_SLUG_SEGMENT_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const SYSTEM_AUTO_ARCHIVE_PATTERNS = [
  /^inbox$/,
  /^inbox\/\d{4}-\d{2}$/,
  /^ingest\/(?:texts|uploads|conversations|sessions)\/\d{4}-\d{2}$/,
  /^ingest\/sessions\/\d{4}-\d{2}\/attachments$/,
];

/**
 * Only `inbox` remains as the system fallback archive folder.
 * Content classification ("knowledge" / "experience") lives in `ArchiveFile.tags`,
 * while archive folders follow the knowledge-domain pyramid (2-4 levels).
 */
export const DEFAULT_SEMANTIC_ARCHIVE_FOLDERS: Record<string, { display_name: string; description: string }> = {
  inbox: {
    display_name: "收件箱",
    description: "未指定知识域路径的待整理原始文档（知识/经验请通过标签标记，目录按知识域组织）",
  },
};

const KNOWLEDGE_PAGE_TYPES = new Set([
  "entity",
  "concept",
  "source",
  "synthesis",
  "comparison",
  "query",
  "ledger",
  "page",
]);

export function isDefaultSemanticArchiveFolder(folderPath: string): boolean {
  const norm = normalizeArchiveFolderPath(folderPath);
  return Object.prototype.hasOwnProperty.call(DEFAULT_SEMANTIC_ARCHIVE_FOLDERS, norm);
}

export function getDefaultSemanticArchiveFolderMeta(
  folderPath: string,
): { display_name: string; description: string } | null {
  const norm = normalizeArchiveFolderPath(folderPath);
  return DEFAULT_SEMANTIC_ARCHIVE_FOLDERS[norm] ?? null;
}

function extractDomainFolderFromTarget(raw?: string | null): string {
  const cleaned = (raw ?? "").trim().replace(/^\/+/, "").replace(/^wiki\//, "").replace(/\/+$/, "");
  if (!cleaned) return "";
  const folder = cleaned.endsWith(".md") ? cleaned.slice(0, Math.max(0, cleaned.lastIndexOf("/"))) : cleaned;
  if (!folder) return "";
  try {
    const norm = normalizeArchiveFolderPath(folder);
    const parts = norm.split("/").filter(Boolean);
    if (parts.length === 0 || parts.length > ARCHIVE_MAX_FOLDER_DEPTH) return "";
    if (LEGACY_TYPE_ROOTS.has(parts[0]!.toLowerCase())) return "";
    if (!parts.every((seg) => ARCHIVE_SLUG_SEGMENT_RE.test(seg))) return "";
    return norm;
  } catch {
    return "";
  }
}

export function resolveDefaultTextIngestArchiveFolder(
  hints?: { page_type?: string; target_folder?: string } | null,
  _pageType?: string,
  targetPath?: string,
): string {
  const fromHint = extractDomainFolderFromTarget(hints?.target_folder);
  if (fromHint) return fromHint;
  const fromTarget = extractDomainFolderFromTarget(targetPath);
  if (fromTarget) return fromTarget;
  return "inbox";
}

export function resolveDefaultArchiveTags(
  hints?: { page_type?: string; experience_kind?: string; tags?: string[] } | null,
  pageType?: string,
  explicitTags?: string[],
): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (raw?: string) => {
    const val = (raw ?? "").trim();
    if (!val) return;
    const key = val.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(val);
  };
  for (const t of explicitTags ?? []) add(t);
  for (const t of hints?.tags ?? []) add(t);

  const pt = (hints?.page_type || pageType || "").trim().toLowerCase();
  if (pt === "experience") {
    add("experience");
    if (hints?.experience_kind) add(hints.experience_kind);
  } else if (pt && KNOWLEDGE_PAGE_TYPES.has(pt)) {
    add("knowledge");
  }
  return out;
}

export function isBareSlugDisplayName(
  displayName: string | undefined | null,
  folderPath: string,
): boolean {
  const trimmed = (displayName ?? "").trim();
  if (!trimmed) return true;
  const norm = normalizeArchiveFolderPath(folderPath);
  if (!norm) return false;
  const seg = path.posix.basename(norm);
  return trimmed === seg && ARCHIVE_SLUG_SEGMENT_RE.test(trimmed);
}

/**
 * Sync Chinese/human-readable display_name & description from matching `wiki_folders`
 * into `archive_folders` across every ancestor segment, only filling missing or bare-slug
 * archive metadata so manually curated archive labels are never overwritten.
 */
export async function syncArchiveFolderMetaFromWiki(
  db:
    | Partial<
        Pick<
          Store,
          "getFolder" | "getArchiveFolder" | "createArchiveFolder" | "updateArchiveFolder"
        >
      >
    | null
    | undefined,
  folderPath: string,
): Promise<void> {
  if (!db || typeof db.getFolder !== "function") return;
  let norm: string;
  try {
    norm = normalizeArchiveFolderPath(folderPath);
  } catch {
    return;
  }
  if (!norm || isSystemAutoArchiveFolder(norm) || isDefaultSemanticArchiveFolder(norm)) return;

  const ancestors = ancestorArchiveFolderPaths(norm);
  for (const anc of ancestors) {
    try {
      const wikiFolder = await db.getFolder(anc);
      if (!wikiFolder) continue;
      const wikiDn = (wikiFolder.display_name ?? "").trim();
      const wikiDesc = (wikiFolder.description ?? "").trim();
      const hasUsefulDn = Boolean(wikiDn) && !isBareSlugDisplayName(wikiDn, anc);
      if (!hasUsefulDn && !wikiDesc) continue;

      const existing =
        typeof db.getArchiveFolder === "function" ? await db.getArchiveFolder(anc) : null;
      if (!existing) {
        if (typeof db.createArchiveFolder === "function") {
          await db.createArchiveFolder({
            path: anc,
            ...(hasUsefulDn ? { display_name: wikiDn } : {}),
            ...(wikiDesc ? { description: wikiDesc } : {}),
          });
        }
        continue;
      }
      if (typeof db.updateArchiveFolder !== "function") continue;
      const needsDn = hasUsefulDn && isBareSlugDisplayName(existing.display_name, anc);
      const needsDesc = Boolean(wikiDesc) && !(existing.description ?? "").trim();
      if (needsDn || needsDesc) {
        await db.updateArchiveFolder(anc, {
          ...(needsDn ? { display_name: wikiDn } : {}),
          ...(needsDesc ? { description: wikiDesc } : {}),
        });
      }
    } catch {
      // 容错：目录元数据同步失败不阻断文件/目录主流程
    }
  }
}

export async function ensureDefaultSemanticArchiveFolderMeta(
  db: Partial<Pick<Store, "getArchiveFolder" | "createArchiveFolder" | "updateArchiveFolder">> | null | undefined,
  folderPath: string,
): Promise<void> {
  if (!db) return;
  const norm = normalizeArchiveFolderPath(folderPath);
  const meta = getDefaultSemanticArchiveFolderMeta(norm);
  if (!meta) return;
  try {
    const existing = typeof db.getArchiveFolder === "function" ? await db.getArchiveFolder(norm) : null;
    if (!existing) {
      if (typeof db.createArchiveFolder === "function") {
        await db.createArchiveFolder({
          path: norm,
          display_name: meta.display_name,
          description: meta.description,
        });
      }
      return;
    }
    if (!existing.description?.trim() && typeof db.updateArchiveFolder === "function") {
      await db.updateArchiveFolder(norm, {
        display_name: existing.display_name?.trim() ? existing.display_name : meta.display_name,
        description: meta.description,
      });
    }
  } catch {
    // 容错：目录元数据补齐失败不阻断摄入主流程
  }
}

export function isCanonicalArchiveFolderPath(raw: string): boolean {
  const norm = normalizeArchiveFolderPath(raw);
  if (!norm) return true;
  const parts = norm.split("/");
  if (parts.length > ARCHIVE_MAX_FOLDER_DEPTH) return false;
  return parts.every((seg) => ARCHIVE_SLUG_SEGMENT_RE.test(seg));
}

export function validateCanonicalArchiveFolderPath(
  raw: string,
  options: { allowEmpty?: boolean } = {},
): string {
  const norm = normalizeArchiveFolderPath(raw);
  if (!norm) {
    if (options.allowEmpty) return "";
    throw new ArchiveValidationError("archive folder path cannot be empty");
  }
  const parts = norm.split("/");
  if (parts.length > ARCHIVE_MAX_FOLDER_DEPTH) {
    throw new ArchiveValidationError(
      `archive folder depth exceeds maximum (${ARCHIVE_MAX_FOLDER_DEPTH}): ${norm}`,
    );
  }
  for (const seg of parts) {
    if (!ARCHIVE_SLUG_SEGMENT_RE.test(seg)) {
      throw new ArchiveValidationError(
        `archive folder segment "${seg}" must be lowercase English kebab-case (^[a-z0-9]+(?:-[a-z0-9]+)*$); put Chinese labels in display_name`,
      );
    }
  }
  return norm;
}

export function isSystemAutoArchiveFolder(folderPath: string): boolean {
  const norm = normalizeArchiveFolderPath(folderPath);
  return SYSTEM_AUTO_ARCHIVE_PATTERNS.some((re) => re.test(norm));
}

export function defaultDirectUploadFolder(now = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  return `inbox/${year}-${month}`;
}

export function defaultSessionAttachmentsFolder(now = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  return `ingest/sessions/${year}-${month}/attachments`;
}

export async function evaluateArchiveFolderPlacement(
  db: Partial<Pick<Store, "spaceId" | "getConfig" | "getSpace" | "listArchiveFolders">> | null | undefined,
  rawFolderPath: string,
  options: {
    origin: "upload" | "ingest" | "move" | "folder_create";
    allowEmpty?: boolean;
  },
): Promise<string> {
  const norm = validateCanonicalArchiveFolderPath(rawFolderPath, {
    allowEmpty: options.allowEmpty,
  });
  if (!db || (options.origin !== "upload" && options.origin !== "ingest" && options.origin !== "move")) {
    return norm;
  }
  const policy = await resolveSpaceIngestPolicy(db);
  if (!norm) {
    if (options.origin === "move" && policy.structurePolicyMode === "enforce") {
      throw new ArchiveValidationError(
        "archive folder_path cannot be empty when moving files under enforce policy; specify a registered folder",
      );
    }
    return norm;
  }
  if (isSystemAutoArchiveFolder(norm) || isDefaultSemanticArchiveFolder(norm)) return norm;

  if (policy.structurePolicyMode !== "enforce") {
    return norm;
  }
  if (typeof db.listArchiveFolders !== "function") {
    return norm;
  }

  const folders = await db.listArchiveFolders().catch(() => []);
  const registered = new Set(folders.map((f) => normalizeArchiveFolderPath(f.path)));
  if (registered.has(norm)) {
    return norm;
  }

  const available = folders
    .slice(0, 15)
    .map((f) => (f.display_name ? `${f.path} (${f.display_name})` : f.path))
    .join(", ");
  throw new ArchiveValidationError(
    `archive folder "${norm}" is not registered under enforce policy. Reuse an existing folder${available ? ` [${available}]` : ""} or create it explicitly with a description first.`,
  );
}

export async function validateArchiveFolderEnforceMutation(
  db: Partial<Pick<Store, "spaceId" | "getConfig" | "getSpace" | "getArchiveFolder" | "getFolder">> | null | undefined,
  options: {
    action: "create" | "update" | "delete";
    path: string;
    displayName?: string;
    description?: string;
    providedAncestorPaths?: ReadonlySet<string>;
    deleteMode?: "empty" | "move_to_parent" | "cascade";
    targetFolder?: string;
  },
): Promise<{
  canonicalPath: string;
  resolvedDisplayName: string;
  resolvedDescription: string;
}> {
  const canonicalPath =
    options.action === "create"
      ? validateCanonicalArchiveFolderPath(options.path)
      : normalizeArchiveFolderPath(options.path);
  const policy = await resolveSpaceIngestPolicy(db);
  const isSystemFolder = isSystemAutoArchiveFolder(canonicalPath);

  let resolvedDisplayName = (options.displayName ?? "").trim();
  let resolvedDescription = (options.description ?? "").trim();

  if (options.action === "create") {
    if ((!resolvedDisplayName || !resolvedDescription) && typeof db?.getFolder === "function") {
      const wikiMatch = await db.getFolder(canonicalPath).catch(() => null);
      if (wikiMatch) {
        if (!resolvedDisplayName && !isBareSlugDisplayName(wikiMatch.display_name, canonicalPath)) {
          resolvedDisplayName = wikiMatch.display_name.trim();
        }
        if (!resolvedDescription && wikiMatch.description?.trim()) {
          resolvedDescription = wikiMatch.description.trim();
        }
      }
    }
    if (policy.structurePolicyMode === "enforce" && !isSystemFolder) {
      if (isBareSlugDisplayName(resolvedDisplayName, canonicalPath)) {
        throw new ArchiveValidationError(
          `display_name is required for archive folder "${canonicalPath}" under enforce policy (do not leave empty or bare English slug)`,
        );
      }
      const parentPaths = ancestorArchiveFolderPaths(canonicalPath).slice(0, -1);
      for (const parentPath of parentPaths) {
        if (options.providedAncestorPaths?.has(parentPath)) continue;
        const existingParent =
          typeof db?.getArchiveFolder === "function"
            ? await db.getArchiveFolder(parentPath).catch(() => null)
            : null;
        if (existingParent) continue;
        const wikiParent =
          typeof db?.getFolder === "function"
            ? await db.getFolder(parentPath).catch(() => null)
            : null;
        const wikiParentDn =
          wikiParent && !isBareSlugDisplayName(wikiParent.display_name, parentPath)
            ? wikiParent.display_name.trim()
            : "";
        if (!wikiParentDn) {
          throw new ArchiveValidationError(
            `parent archive folder "${parentPath}" does not exist under enforce policy; create it with display_name first or pass ancestors[]`,
          );
        }
      }
    }
  } else if (options.action === "update") {
    if (
      policy.structurePolicyMode === "enforce" &&
      !isSystemFolder &&
      options.displayName !== undefined &&
      isBareSlugDisplayName(options.displayName, canonicalPath)
    ) {
      throw new ArchiveValidationError(
        `display_name cannot be empty or bare English slug for archive folder "${canonicalPath}" under enforce policy`,
      );
    }
  } else if (options.action === "delete") {
    const cleanTarget = normalizeArchiveFolderPath(options.targetFolder ?? "");
    if (
      policy.structurePolicyMode === "enforce" &&
      !isSystemFolder &&
      options.deleteMode === "move_to_parent" &&
      !cleanTarget &&
      !canonicalPath.includes("/")
    ) {
      throw new ArchiveValidationError(
        `cannot use move_to_parent on top-level archive folder "${canonicalPath}" under enforce policy without explicit target_folder (would drop files into archive root)`,
      );
    }
  }

  return { canonicalPath, resolvedDisplayName, resolvedDescription };
}
