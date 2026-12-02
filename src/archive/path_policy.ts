import { resolveSpaceIngestPolicy } from "../engine/placement_policy.js";
import type { Store } from "../store/interfaces.js";
import { ArchiveValidationError, normalizeArchiveFolderPath } from "../store/postgres/archives.js";

export const ARCHIVE_MAX_FOLDER_DEPTH = 4;
export const ARCHIVE_SLUG_SEGMENT_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const SYSTEM_AUTO_ARCHIVE_PATTERNS = [
  /^inbox\/\d{4}-\d{2}$/,
  /^ingest\/(?:texts|uploads|conversations|sessions)\/\d{4}-\d{2}$/,
  /^ingest\/sessions\/\d{4}-\d{2}\/attachments$/,
];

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
  if (isSystemAutoArchiveFolder(norm)) return norm;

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
