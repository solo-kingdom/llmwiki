import { isBareSlugDisplayName } from "../archive/path_policy.js";
import { resolveSpaceIngestPolicy, type StructurePolicyMode } from "../engine/placement_policy.js";
import { isCanonicalSlugSegment } from "../engine/wiki_org.js";
import type { Store } from "../store/interfaces.js";
import { MirrorValidationError } from "../store/postgres/mirror.js";
import type { MirrorCategoryType, MirrorFolderWithCounts } from "../store/types.js";
import {
  ancestorMirrorFolderPaths,
  hasMirrorInteractiveCanvas,
  isMirrorAtlasCategory,
  normalizeMirrorFolderPath,
  parseMirrorCategory,
} from "./categories.js";

export type MirrorPolicyStore = Partial<
  Pick<Store, "spaceId" | "getConfig" | "getSpace" | "listMirrorFolders">
>;

export interface MirrorFolderEntryLike {
  category?: MirrorCategoryType;
  path: string;
  display_name?: string;
}

export interface MirrorFolderPlacementResult {
  folderPath: string;
  mode: StructurePolicyMode;
  warnings: string[];
}

export function formatMirrorFolderHint(folders: ReadonlyArray<MirrorFolderEntryLike>, limit = 15): string {
  return folders
    .slice(0, limit)
    .map((f) => {
      const p = normalizeMirrorFolderPath(f.path);
      const dn = (f.display_name ?? "").trim();
      return dn ? `${p} (${dn})` : p;
    })
    .filter(Boolean)
    .join(", ");
}

export function validateMirrorFolderSegments(normPath: string, mode: StructurePolicyMode): void {
  if (mode === "legacy" || !normPath) return;
  for (const seg of normPath.split("/")) {
    if (!isCanonicalSlugSegment(seg)) {
      throw new MirrorValidationError(
        `mirror folder segment "${seg}" must be lowercase English kebab-case (^[a-z0-9]+(?:-[a-z0-9]+)*$); put human-readable labels in display_name`,
      );
    }
  }
}

export async function validateMirrorFolderMutation(
  db: MirrorPolicyStore | null | undefined,
  options: {
    action: "create" | "update" | "move" | "delete";
    category: string;
    path: string;
    toPath?: string;
    displayName?: string;
    existOk?: boolean;
    deleteMode?: "empty" | "move_to_parent" | "cascade";
  },
): Promise<{
  category: MirrorCategoryType;
  normPath: string;
  normToPath?: string;
  mode: StructurePolicyMode;
}> {
  const category = parseMirrorCategory(options.category);
  const normPath = normalizeMirrorFolderPath(options.path);
  const normToPath = options.toPath !== undefined ? normalizeMirrorFolderPath(options.toPath) : undefined;
  const policy = await resolveSpaceIngestPolicy(db);
  const mode = policy.structurePolicyMode;

  if (options.action === "create") {
    if (!normPath) {
      throw new MirrorValidationError("folder path cannot be empty");
    }
    validateMirrorFolderSegments(normPath, mode);
    if (mode === "enforce") {
      const existingFolders =
        typeof db?.listMirrorFolders === "function"
          ? await db.listMirrorFolders(category).catch(() => [] as MirrorFolderWithCounts[])
          : [];
      const registered = new Set(existingFolders.map((f) => normalizeMirrorFolderPath(f.path)));
      const alreadyExists = registered.has(normPath);
      if (!(options.existOk && alreadyExists)) {
        if (isBareSlugDisplayName(options.displayName ?? "", normPath)) {
          throw new MirrorValidationError(
            `display_name is required for mirror folder "${category}/${normPath}" under enforce policy (do not leave empty or bare English slug)`,
          );
        }
        const ancestors = ancestorMirrorFolderPaths(normPath).slice(0, -1);
        const missingAncestors = ancestors.filter((anc) => !registered.has(anc));
        if (missingAncestors.length > 0 && typeof db?.listMirrorFolders === "function") {
          throw new MirrorValidationError(
            `parent mirror folder(s) [${missingAncestors.join(", ")}] under "${category}" must be created with display_name first under enforce policy`,
          );
        }
      }
    }
  } else if (options.action === "update") {
    if (!normPath) {
      throw new MirrorValidationError("folder path cannot be empty");
    }
    if (mode === "enforce" && options.displayName !== undefined && isBareSlugDisplayName(options.displayName, normPath)) {
      throw new MirrorValidationError(
        `display_name cannot be empty or bare English slug for mirror folder "${category}/${normPath}" under enforce policy`,
      );
    }
  } else if (options.action === "move") {
    if (!normPath || !normToPath) {
      throw new MirrorValidationError("from and to folder paths are required");
    }
    validateMirrorFolderSegments(normToPath, mode);
    if (mode === "enforce" && typeof db?.listMirrorFolders === "function") {
      const existingFolders = await db.listMirrorFolders(category).catch(() => [] as MirrorFolderWithCounts[]);
      const registered = new Set(existingFolders.map((f) => normalizeMirrorFolderPath(f.path)));
      const ancestors = ancestorMirrorFolderPaths(normToPath).slice(0, -1);
      const missingAncestors = ancestors.filter((anc) => !registered.has(anc));
      if (missingAncestors.length > 0) {
        throw new MirrorValidationError(
          `target parent mirror folder(s) [${missingAncestors.join(", ")}] under "${category}" must be created with display_name first under enforce policy`,
        );
      }
    }
  } else if (options.action === "delete") {
    if (!normPath) {
      throw new MirrorValidationError("cannot delete fixed top-level category");
    }
    if (
      mode === "enforce" &&
      !hasMirrorInteractiveCanvas(category) &&
      options.deleteMode === "move_to_parent" &&
      !normPath.includes("/")
    ) {
      throw new MirrorValidationError(
        `cannot use move_to_parent on top-level mirror folder "${category}/${normPath}" under enforce policy (would drop registry items into root); move items to another registered folder or use mode=empty/cascade`,
      );
    }
  }

  return { category, normPath, normToPath, mode };
}

export async function evaluateMirrorItemFolderPlacement(
  db: MirrorPolicyStore | null | undefined,
  options: {
    category: MirrorCategoryType;
    folderPath: string;
    knownFolders?: ReadonlyArray<MirrorFolderEntryLike>;
    modeOverride?: StructurePolicyMode;
  },
): Promise<MirrorFolderPlacementResult> {
  const category = parseMirrorCategory(options.category);
  const norm = normalizeMirrorFolderPath(options.folderPath ?? "");
  const mode = options.modeOverride ?? (await resolveSpaceIngestPolicy(db)).structurePolicyMode;
  const warnings: string[] = [];

  if (mode === "legacy") {
    return { folderPath: norm, mode, warnings };
  }

  validateMirrorFolderSegments(norm, mode);

  // Canvas & Atlas categories allow root-level entry items (empty folder_path),
  // while a non-empty folder_path (e.g., project/domain grouping) must be registered under enforce.
  if (hasMirrorInteractiveCanvas(category)) {
    if (!norm) {
      return { folderPath: norm, mode, warnings };
    }
    const folders =
      options.knownFolders ??
      (typeof db?.listMirrorFolders === "function"
        ? await db.listMirrorFolders(category).catch(() => [] as MirrorFolderWithCounts[])
        : null);
    if (folders) {
      const registered = new Set(folders.map((f) => normalizeMirrorFolderPath(f.path)));
      if (!registered.has(norm)) {
        const hint = formatMirrorFolderHint(folders);
        const msg = `mirror folder "${category}/${norm}" is not registered under enforce policy. Reuse an existing folder${hint ? ` [${hint}]` : ""} or create it explicitly via POST /api/v1/mirror/folders with display_name and description first.`;
        if (mode === "enforce") {
          throw new MirrorValidationError(msg);
        }
        warnings.push(msg);
      }
    }
    return { folderPath: norm, mode, warnings };
  }

  // 5 structured registry categories (entities / enums / configs / data / interfaces)
  const folders =
    options.knownFolders ??
    (typeof db?.listMirrorFolders === "function"
      ? await db.listMirrorFolders(category).catch(() => [] as MirrorFolderWithCounts[])
      : []);
  const registered = new Set(folders.map((f) => normalizeMirrorFolderPath(f.path)));
  const hint = formatMirrorFolderHint(folders);

  if (!norm) {
    const msg = hint
      ? `folder_path is required for mirror category "${category}" under ${mode} policy. Reuse an existing folder [${hint}] or create one via POST /api/v1/mirror/folders (with display_name and description) first.`
      : `folder_path is required for mirror category "${category}" under ${mode} policy, and no folders are registered yet. Create a folder via POST /api/v1/mirror/folders (with lowercase kebab-case path, display_name, and description) before creating items.`;
    if (mode === "enforce") {
      throw new MirrorValidationError(msg);
    }
    warnings.push(msg);
    return { folderPath: norm, mode, warnings };
  }

  if (!registered.has(norm)) {
    const msg = `mirror folder "${category}/${norm}" is not registered under ${mode} policy. Reuse an existing folder${hint ? ` [${hint}]` : ""} or create it explicitly via POST /api/v1/mirror/folders with display_name and description first.`;
    if (mode === "enforce") {
      throw new MirrorValidationError(msg);
    }
    warnings.push(msg);
  }

  return { folderPath: norm, mode, warnings };
}
