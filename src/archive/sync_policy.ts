import type { Store } from "../store/interfaces.js";
import { ArchiveValidationError, normalizeArchiveFolderPath } from "../store/postgres/archives.js";
import {
  CONFIG_ARCHIVE_DEFAULT_SYNC_POLICY,
  DEFAULT_ARCHIVE_DEFAULT_SYNC_POLICY,
  DEFAULT_SPACE_ID,
  type ArchiveDefaultSyncPolicy,
  type ArchiveFile,
  type ArchiveFolder,
  type ArchiveNodeMetadata,
  type ArchiveNodeSyncPolicy,
} from "../store/types.js";

const VALID_DEFAULT_POLICIES = new Set<ArchiveDefaultSyncPolicy>(["auto", "manual", "ignore"]);
const VALID_NODE_POLICIES = new Set<ArchiveNodeSyncPolicy>(["inherit", "auto", "manual", "ignore"]);

export function parseArchiveDefaultSyncPolicy(
  raw: string,
  options: { allowEmpty?: boolean } = {},
): ArchiveDefaultSyncPolicy {
  const clean = raw.trim().toLowerCase();
  if (!clean) {
    if (options.allowEmpty) return DEFAULT_ARCHIVE_DEFAULT_SYNC_POLICY;
    throw new ArchiveValidationError("archive_default_sync_policy must be auto, manual, or ignore");
  }
  if (!VALID_DEFAULT_POLICIES.has(clean as ArchiveDefaultSyncPolicy)) {
    throw new ArchiveValidationError(
      `invalid archive_default_sync_policy "${raw}": must be auto, manual, or ignore`,
    );
  }
  return clean as ArchiveDefaultSyncPolicy;
}

export function parseSpaceArchiveDefaultSyncPolicy(raw: string): "" | ArchiveDefaultSyncPolicy {
  const clean = raw.trim().toLowerCase();
  if (!clean) return "";
  if (!VALID_DEFAULT_POLICIES.has(clean as ArchiveDefaultSyncPolicy)) {
    throw new ArchiveValidationError(
      `invalid archive_default_sync_policy "${raw}": must be auto, manual, ignore, or empty`,
    );
  }
  return clean as ArchiveDefaultSyncPolicy;
}

export function parseArchiveNodeSyncPolicy(
  raw: string,
  options: { allowEmpty?: boolean } = {},
): ArchiveNodeSyncPolicy {
  const clean = raw.trim().toLowerCase();
  if (!clean) {
    if (options.allowEmpty) return "inherit";
    throw new ArchiveValidationError("sync_policy must be inherit, auto, manual, or ignore");
  }
  if (!VALID_NODE_POLICIES.has(clean as ArchiveNodeSyncPolicy)) {
    throw new ArchiveValidationError(
      `invalid sync_policy "${raw}": must be inherit, auto, manual, or ignore`,
    );
  }
  return clean as ArchiveNodeSyncPolicy;
}

export function normalizeArchiveTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    throw new ArchiveValidationError("tags must be a string array");
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") {
      throw new ArchiveValidationError("tags must be a string array");
    }
    const clean = item.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

export function normalizeArchiveMetadata(raw: unknown): ArchiveNodeMetadata {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ArchiveValidationError("metadata must be a JSON object");
  }
  const out: ArchiveNodeMetadata = { ...(raw as Record<string, unknown>) };
  if (typeof out.wiki_folder_hint === "string") {
    const trimmed = out.wiki_folder_hint.trim().replace(/^\/+|\/+$/g, "");
    if (trimmed) out.wiki_folder_hint = trimmed;
    else delete out.wiki_folder_hint;
  }
  if (typeof out.page_type_hint === "string") {
    const trimmed = out.page_type_hint.trim().toLowerCase();
    if (trimmed) out.page_type_hint = trimmed;
    else delete out.page_type_hint;
  }
  return out;
}

/**
 * Resolve effective archive sync policy along the hierarchy:
 * file explicit policy -> nearest ancestor folder explicit policy (deepest first) -> space default policy.
 */
export function resolveEffectiveArchiveSyncPolicy(input: {
  filePolicy?: ArchiveNodeSyncPolicy | string;
  folderPath?: string;
  folderPolicies: Map<string, ArchiveNodeSyncPolicy | string> | Record<string, ArchiveNodeSyncPolicy | string>;
  spaceDefaultPolicy?: ArchiveDefaultSyncPolicy | string;
}): ArchiveDefaultSyncPolicy {
  const filePolicy = parseArchiveNodeSyncPolicy(String(input.filePolicy ?? ""), { allowEmpty: true });
  if (filePolicy !== "inherit") return filePolicy;

  const normFolder = normalizeArchiveFolderPath(input.folderPath ?? "");
  if (normFolder) {
    const parts = normFolder.split("/");
    for (let i = parts.length; i >= 1; i -= 1) {
      const candidate = parts.slice(0, i).join("/");
      const rawFolderPolicy =
        input.folderPolicies instanceof Map
          ? input.folderPolicies.get(candidate)
          : input.folderPolicies[candidate];
      if (!rawFolderPolicy) continue;
      const folderPolicy = parseArchiveNodeSyncPolicy(String(rawFolderPolicy), { allowEmpty: true });
      if (folderPolicy !== "inherit") return folderPolicy;
    }
  }

  return parseArchiveDefaultSyncPolicy(String(input.spaceDefaultPolicy ?? ""), { allowEmpty: true });
}

export function buildFolderPolicyMap(
  folders: Array<Pick<ArchiveFolder, "path" | "sync_policy">>,
): Map<string, ArchiveNodeSyncPolicy> {
  const map = new Map<string, ArchiveNodeSyncPolicy>();
  for (const folder of folders) {
    if (!folder.path) continue;
    map.set(folder.path, folder.sync_policy ?? "inherit");
  }
  return map;
}

export interface ResolvedSpaceArchiveSyncPolicy {
  effective: ArchiveDefaultSyncPolicy;
  own: "" | ArchiveDefaultSyncPolicy;
  global: ArchiveDefaultSyncPolicy;
}

export async function resolveSpaceArchiveSyncPolicy(
  db: Partial<Pick<Store, "spaceId" | "getSpace" | "getConfig">> | null | undefined,
): Promise<ResolvedSpaceArchiveSyncPolicy> {
  if (!db) {
    return {
      effective: DEFAULT_ARCHIVE_DEFAULT_SYNC_POLICY,
      own: "",
      global: DEFAULT_ARCHIVE_DEFAULT_SYNC_POLICY,
    };
  }
  const sid = (db.spaceId ?? "").trim() || DEFAULT_SPACE_ID;
  const [space, rawGlobal] = await Promise.all([
    typeof db.getSpace === "function" ? db.getSpace(sid).catch(() => null) : Promise.resolve(null),
    typeof db.getConfig === "function"
      ? db.getConfig(CONFIG_ARCHIVE_DEFAULT_SYNC_POLICY).catch(() => "")
      : Promise.resolve(""),
  ]);
  let globalPolicy: ArchiveDefaultSyncPolicy = DEFAULT_ARCHIVE_DEFAULT_SYNC_POLICY;
  try {
    globalPolicy = parseArchiveDefaultSyncPolicy(rawGlobal, { allowEmpty: true });
  } catch {
    globalPolicy = DEFAULT_ARCHIVE_DEFAULT_SYNC_POLICY;
  }
  let ownPolicy: "" | ArchiveDefaultSyncPolicy = "";
  try {
    ownPolicy = parseSpaceArchiveDefaultSyncPolicy(String(space?.archive_default_sync_policy ?? ""));
  } catch {
    ownPolicy = "";
  }
  return {
    effective: ownPolicy || globalPolicy,
    own: ownPolicy,
    global: globalPolicy,
  };
}

export async function resolveSpaceArchiveDefaultSyncPolicy(
  db: Partial<Pick<Store, "spaceId" | "getSpace" | "getConfig">>,
): Promise<ArchiveDefaultSyncPolicy> {
  return (await resolveSpaceArchiveSyncPolicy(db)).effective;
}

export async function resolveArchiveEffectiveSyncPolicyFromStore(
  db: Pick<Store, "spaceId" | "getSpace" | "listArchiveFolders">,
  file: Pick<ArchiveFile, "folder_path" | "sync_policy">,
): Promise<ArchiveDefaultSyncPolicy> {
  const [folders, spaceDefault] = await Promise.all([
    typeof db.listArchiveFolders === "function" ? db.listArchiveFolders().catch(() => []) : Promise.resolve([]),
    resolveSpaceArchiveDefaultSyncPolicy(db),
  ]);
  return resolveEffectiveArchiveSyncPolicy({
    filePolicy: file.sync_policy,
    folderPath: file.folder_path,
    folderPolicies: buildFolderPolicyMap(folders),
    spaceDefaultPolicy: spaceDefault,
  });
}
