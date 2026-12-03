import { resolveSpaceIngestPolicy } from "../engine/placement_policy.js";
import type { Store } from "../store/interfaces.js";
import { ArchiveValidationError, normalizeArchiveFolderPath } from "../store/postgres/archives.js";

export const ARCHIVE_MAX_FOLDER_DEPTH = 4;
export const ARCHIVE_SLUG_SEGMENT_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const SYSTEM_AUTO_ARCHIVE_PATTERNS = [
  /^inbox$/,
  /^inbox\/\d{4}-\d{2}$/,
  /^ingest\/(?:texts|uploads|conversations|sessions)\/\d{4}-\d{2}$/,
  /^ingest\/sessions\/\d{4}-\d{2}\/attachments$/,
];

export const DEFAULT_SEMANTIC_ARCHIVE_FOLDERS: Record<string, { display_name: string; description: string }> = {
  experience: {
    display_name: "经验",
    description: "排障复盘、踩坑与实践经验原始文档；不收纯资料文档",
  },
  knowledge: {
    display_name: "知识",
    description: "参考资料、机制分析、盘点与规范原始文档；不收排障坑记录",
  },
  inbox: {
    display_name: "收件箱",
    description: "未显式分类的待整理原始文档",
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

export function resolveDefaultTextIngestArchiveFolder(
  hints?: { page_type?: string } | null,
  pageType?: string,
): string {
  const pt = (hints?.page_type || pageType || "").trim().toLowerCase();
  if (pt === "experience") return "experience";
  if (pt && KNOWLEDGE_PAGE_TYPES.has(pt)) return "knowledge";
  return "inbox";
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
  if (!norm) return norm;
  if (!db || (options.origin !== "upload" && options.origin !== "ingest")) {
    return norm;
  }
  if (isSystemAutoArchiveFolder(norm) || isDefaultSemanticArchiveFolder(norm)) return norm;

  const policy = await resolveSpaceIngestPolicy(db);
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
