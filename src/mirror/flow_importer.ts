import { resolveSpaceIngestPolicy } from "../engine/placement_policy.js";
import type { MirrorStore, Store } from "../store/interfaces.js";
import type { Document, MirrorFolderWithCounts, MirrorItem } from "../store/types.js";
import {
  isMirrorAtlasCategory,
  normalizeMirrorFolderPath,
  normalizeMirrorSlug,
  slugifyMirrorName,
  type MirrorAtlasCategory,
  type MirrorCategory,
  type MirrorItemStatus,
  type MirrorRegistryCategory,
} from "./categories.js";
import { layoutAtlasSpec, needsAutoLayout } from "./atlas_layout.js";
import { extractDerivedLinksFromFlowSpec } from "./flow_hydrator.js";
import { validateFlowAtlasSpec, type FlowValidationIssue, type FlowValidationResult } from "./flow_validator.js";
import { FlowAtlasSpecSchema, type FlowAtlasSpec } from "./payload_schema.js";
import { evaluateMirrorItemFolderPlacement, type MirrorPolicyStore } from "./placement_policy.js";

export type FlowImportConflictStrategy = "reuse" | "update" | "skip";

export interface FlowImportOptions {
  spec: unknown;
  target_category?: MirrorAtlasCategory;
  slug?: string;
  title?: string;
  subtitle?: string;
  /** Optional explicit plain-language summary; falls back to subtitle/meta.subtitle only when empty. */
  plain?: string;
  /** Default target folder for extracted registry assets (entities/enums/configs/data/interfaces). */
  folder_path?: string;
  /** Explicit alias for default target folder of extracted registry assets (takes precedence over folder_path). */
  asset_folder_path?: string;
  /** Optional per-asset folder override keyed by slug, config key, concept id, or concept name. */
  asset_folders?: Record<string, string>;
  parent_flow_id?: string | null;
  /** Same-space slug of the parent atlas (resolved to parent_flow_id when parent_flow_id is omitted). */
  parent_flow_slug?: string;
  status?: MirrorItemStatus;
  verified_at?: string;
  tags?: string[];
  extract_assets?: boolean;
  conflict_strategy?: FlowImportConflictStrategy;
  dry_run?: boolean;
  allow_warnings?: boolean;
  /** Optional archive_file_id provenance to link to the imported atlas item. */
  archive_file_id?: string;
  /** Run built-in deterministic auto-layout when coordinates are omitted (default: true). */
  auto_layout?: boolean;
  /** Force recomputing all coordinates and edge routes even when already present. */
  force_layout?: boolean;
  /** Optional wiki document IDs or relative paths to attach via documented_by mirror_links. */
  documented_by?: string[];
}

export interface FlowImportLinkedDocument {
  doc_id: string;
  relative_path: string;
  action: "create" | "reuse";
  link_id?: string;
}

export interface FlowImportPlannedAction {
  category: MirrorCategory;
  slug: string;
  title: string;
  folder_path: string;
  action: "create" | "reuse" | "update" | "skip";
  item_id?: string;
}

export interface FlowImportResult {
  dry_run: boolean;
  layout_applied?: boolean;
  validation: FlowValidationResult;
  flow_item?: MirrorItem;
  archive_file_id?: string;
  actions: FlowImportPlannedAction[];
  linked_documents?: FlowImportLinkedDocument[];
  summary: {
    created: number;
    reused: number;
    updated: number;
    skipped: number;
  };
}

export interface FlowImportBatchResult {
  dry_run: boolean;
  valid: boolean;
  items: FlowImportResult[];
  summary: {
    created: number;
    reused: number;
    updated: number;
    skipped: number;
  };
}

export type FlowImportStore = Required<
  Pick<
    MirrorStore,
    | "getMirrorItemBySlug"
    | "createMirrorItem"
    | "updateMirrorItem"
    | "syncAutoMirrorLinks"
    | "createMirrorFolder"
  >
> &
  Partial<Pick<MirrorStore, "listMirrorFolders" | "createMirrorLink" | "listMirrorLinks">> &
  Partial<Pick<Store, "spaceId" | "getConfig" | "getSpace" | "getDocument" | "getDocumentByRelativePath">>;

/**
 * Map a Flow Atlas concept category into one of the 5 structured Mirror registry categories.
 * Returns null for narrative/inline-only concept types (e.g. id, transform, rule, service)
 * which stay inside the Flow Atlas spec instead of creating separate Mirror document records.
 */
function conceptCategoryToRegistryCategory(cat: string): MirrorRegistryCategory | null {
  const clean = cat.trim().toLowerCase();
  switch (clean) {
    case "entity":
    case "entities":
      return "entities";
    case "enum":
    case "enums":
      return "enums";
    case "config":
    case "configs":
      return "configs";
    case "data":
    case "table":
      return "data";
    case "interface":
    case "interfaces":
    case "protocol":
      return "interfaces";
    default:
      return null;
  }
}

function parseAliases(raw?: string): string[] {
  if (!raw?.trim()) return [];
  return raw
    .split(/[,，、;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function resolveOverrideFolder(
  overrides: Record<string, string> | undefined,
  keys: Array<string | undefined>,
  entryFolderPath: string | undefined,
  defaultFolder: string,
): string {
  if (overrides) {
    for (const k of keys) {
      if (!k) continue;
      const direct = overrides[k];
      if (typeof direct === "string" && direct.trim()) {
        return normalizeMirrorFolderPath(direct);
      }
    }
  }
  if (typeof entryFolderPath === "string" && entryFolderPath.trim()) {
    return normalizeMirrorFolderPath(entryFolderPath);
  }
  return defaultFolder;
}

async function resolveAtlasItemBySlug(
  store: Pick<FlowImportStore, "getMirrorItemBySlug">,
  rawSlug: string,
  preferredCategory: MirrorAtlasCategory = "flows",
): Promise<MirrorItem | null> {
  const clean = normalizeMirrorSlug(rawSlug);
  if (!clean) return null;
  const secondaryCategory: MirrorAtlasCategory = preferredCategory === "flows" ? "architecture" : "flows";
  const first = await store.getMirrorItemBySlug(preferredCategory, clean);
  if (first) return first;
  return await store.getMirrorItemBySlug(secondaryCategory, clean);
}

/**
 * Import a standard flow-atlas spec into a Mirror Atlas category ("flows" or "architecture"):
 * - Validates the FlowAtlasSpec (including structure policy folder placement for extracted assets)
 * - Optionally extracts & deduplicates configs -> configs and registry concepts
 *   -> entities / enums / configs / data / interfaces (keeping services/id/transform inline)
 * - Wires refItemId back into the spec so the atlas live-hydrates from the Mirror SSOT
 * - Persists the target atlas item and rebuilds auto-derived mirror_links
 */
export async function importFlowAtlasSpec(
  store: FlowImportStore,
  options: FlowImportOptions,
): Promise<FlowImportResult> {
  const targetCategory: MirrorAtlasCategory =
    options.target_category && isMirrorAtlasCategory(options.target_category)
      ? options.target_category
      : "flows";

  const shouldForceLayout = options.force_layout === true;
  const shouldAutoLayout = shouldForceLayout || (options.auto_layout !== false && needsAutoLayout(options.spec));
  let specToValidate: unknown = options.spec;
  let layoutApplied = false;
  if (shouldAutoLayout) {
    try {
      specToValidate = layoutAtlasSpec(options.spec, { force: shouldForceLayout });
      layoutApplied = true;
    } catch {
      // Let validateFlowAtlasSpec surface structured schema validation errors
      specToValidate = options.spec;
    }
  }

  const validation = validateFlowAtlasSpec(specToValidate, { category: targetCategory });
  if (!validation.valid) {
    return {
      dry_run: Boolean(options.dry_run),
      layout_applied: layoutApplied,
      validation,
      actions: [],
      summary: { created: 0, reused: 0, updated: 0, skipped: 0 },
    };
  }
  const parsedSpec: FlowAtlasSpec = FlowAtlasSpecSchema.parse(specToValidate);
  const rawDefaultFolder = options.asset_folder_path ?? options.folder_path ?? "";
  const defaultAssetFolder = normalizeMirrorFolderPath(rawDefaultFolder);
  const extractAssets = options.extract_assets !== false;
  const strategy: FlowImportConflictStrategy = options.conflict_strategy ?? "reuse";
  const dryRun = Boolean(options.dry_run);
  const status: MirrorItemStatus = options.status ?? "verified";
  const verifiedAt = options.verified_at ?? "";
  const baseTags = options.tags ?? [];
  const assetFoldersOverride = options.asset_folders;

  const policyStore: MirrorPolicyStore = store;
  const policy = await resolveSpaceIngestPolicy(policyStore);
  const policyMode = policy.structurePolicyMode;
  const allFolders: MirrorFolderWithCounts[] | null =
    typeof store.listMirrorFolders === "function"
      ? await store.listMirrorFolders().catch(() => [] as MirrorFolderWithCounts[])
      : null;
  const foldersByCategory = new Map<MirrorCategory, MirrorFolderWithCounts[]>();
  if (allFolders) {
    for (const f of allFolders) {
      const list = foldersByCategory.get(f.category) ?? [];
      list.push(f);
      foldersByCategory.set(f.category, list);
    }
  }

  // Collect candidate registry assets up front so folder placement validation runs
  // atomically before any writes (and surfaces full errors/warnings in dry_run).
  interface PreparedAsset {
    kind: "config" | "concept";
    configKey?: string;
    conceptIdx?: number;
    category: MirrorRegistryCategory;
    slug: string;
    title: string;
    subtitle?: string;
    plain?: string;
    aliases?: string[];
    source_ref?: string;
    verified_at?: string;
    folder_path: string;
    payload: Record<string, unknown>;
    markdown_body?: string;
  }

  const wiredSpec: FlowAtlasSpec = JSON.parse(JSON.stringify(parsedSpec)) as FlowAtlasSpec;
  const preparedAssets: PreparedAsset[] = [];
  const configKeysSet = new Set<string>();

  if (extractAssets) {
    for (const [cfgKey, cfg] of Object.entries(wiredSpec.configs ?? {})) {
      const slug = normalizeMirrorSlug(slugifyMirrorName(cfgKey, "cfg"));
      configKeysSet.add(cfgKey);
      const assetFolder = resolveOverrideFolder(
        assetFoldersOverride,
        [slug, cfgKey, cfg.title],
        cfg.folder_path,
        defaultAssetFolder,
      );
      preparedAssets.push({
        kind: "config",
        configKey: cfgKey,
        category: "configs",
        slug,
        title: cfg.title || cfgKey,
        plain: cfg.note ?? "",
        source_ref: cfg.source ?? "",
        verified_at: cfg.verifiedAt ?? verifiedAt,
        folder_path: assetFolder,
        payload: {
          format: cfg.format ?? "json",
          location: cfg.source ?? "",
          content: cfg.content ?? "",
          note: cfg.note ?? "",
        },
      });
    }

    for (let idx = 0; idx < (wiredSpec.concepts ?? []).length; idx++) {
      const concept = wiredSpec.concepts[idx]!;
      const targetCat = conceptCategoryToRegistryCategory(concept.cat);
      if (!targetCat) continue;
      if (targetCat === "configs" && concept.configRef && configKeysSet.has(concept.configRef)) {
        continue;
      }

      const slug = normalizeMirrorSlug(slugifyMirrorName(concept.name || concept.id, targetCat.slice(0, 3)));
      const assetFolder = resolveOverrideFolder(
        assetFoldersOverride,
        [slug, concept.id, concept.name],
        concept.folder_path,
        defaultAssetFolder,
      );
      let payload: Record<string, unknown> = {};
      if (targetCat === "entities") {
        payload = {
          kind: "domain",
          schemaCode: concept.code ?? "",
          storage: concept.storage ?? [],
          fields: (concept.fields ?? []).map((row) => ({
            name: row[0] ?? "",
            type: row[1] ?? "string",
            desc: row[2] ?? "",
            ...(row[3] ? { alias: row[3] } : {}),
          })),
        };
      } else if (targetCat === "enums") {
        payload = {
          valueType: "string",
          values: (concept.values ?? []).map((row) => ({
            value: row[0] ?? "",
            name: row[1] ?? "",
            desc: row[2] ?? "",
            status: "active",
          })),
        };
      } else if (targetCat === "configs") {
        payload = {
          format: "json",
          location: concept.source ?? "",
          content: concept.code ?? "",
          note: concept.desc ?? "",
        };
      } else if (targetCat === "data") {
        payload = {
          dataKind: "table_schema",
          storage: concept.source ?? "",
          note: concept.desc ?? "",
        };
      } else if (targetCat === "interfaces") {
        payload = {
          protocol: "http",
          endpoint: concept.source ?? "",
          requestSchema: concept.code ?? "",
        };
      }

      preparedAssets.push({
        kind: "concept",
        conceptIdx: idx,
        category: targetCat,
        slug,
        title: concept.name,
        plain: concept.plain ?? "",
        aliases: parseAliases(concept.alias),
        source_ref: concept.source ?? "",
        folder_path: assetFolder,
        payload,
        markdown_body: concept.desc ?? "",
      });
    }
  }

  // Pre-flight folder placement check for every asset that will create or update folder_path
  const existingByKey = new Map<string, MirrorItem | null>();
  const placementErrors: FlowValidationIssue[] = [];
  const placementWarnings: FlowValidationIssue[] = [];

  for (const asset of preparedAssets) {
    const key = `${asset.category}|${asset.slug}`;
    let existing = existingByKey.get(key);
    if (existing === undefined) {
      existing = await store.getMirrorItemBySlug(asset.category, asset.slug);
      existingByKey.set(key, existing);
    }

    const needsFolderCheck =
      !existing || (strategy === "update" && Boolean(asset.folder_path));
    if (!needsFolderCheck) continue;

    const knownFolders = foldersByCategory.get(asset.category) ?? [];
    try {
      const checked = await evaluateMirrorItemFolderPlacement(policyStore, {
        category: asset.category,
        folderPath: asset.folder_path,
        knownFolders,
        modeOverride: policyMode,
      });
      for (const warn of checked.warnings) {
        placementWarnings.push({
          severity: "warning",
          code: asset.folder_path ? "MIRROR_FOLDER_UNREGISTERED" : "MIRROR_FOLDER_REQUIRED",
          target: `${asset.category}/${asset.slug}`,
          message: warn,
        });
      }
    } catch (err) {
      placementErrors.push({
        severity: "error",
        code: asset.folder_path ? "MIRROR_FOLDER_UNREGISTERED" : "MIRROR_FOLDER_REQUIRED",
        target: `${asset.category}/${asset.slug}`,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const docByRefs = (options.documented_by ?? []).map((s) => s.trim()).filter(Boolean);
  const resolvedDocTargets: Document[] = [];
  if (docByRefs.length > 0) {
    const seenDocIds = new Set<string>();
    for (const rawRef of docByRefs) {
      let found: Document | null = null;
      if (typeof store.getDocument === "function") {
        found = await store.getDocument(rawRef).catch(() => null);
      }
      if (!found && typeof store.getDocumentByRelativePath === "function") {
        const cleanRef = rawRef.replace(/^\/+/, "");
        found = await store.getDocumentByRelativePath(cleanRef).catch(() => null);
        if (!found && !cleanRef.startsWith("wiki/")) {
          found = await store.getDocumentByRelativePath(`wiki/${cleanRef}`).catch(() => null);
        }
      }
      if (!found) {
        placementErrors.push({
          severity: "error",
          code: "DOCUMENTED_BY_NOT_FOUND",
          target: rawRef,
          message: `documented_by target wiki document not found: "${rawRef}"`,
        });
        continue;
      }
      if (!seenDocIds.has(found.id)) {
        seenDocIds.add(found.id);
        resolvedDocTargets.push(found);
      }
    }
  }

  if (placementWarnings.length > 0) {
    validation.warnings.push(...placementWarnings);
  }
  if (placementErrors.length > 0) {
    validation.errors.push(...placementErrors);
    validation.valid = false;
    return {
      dry_run: dryRun,
      validation,
      actions: [],
      summary: { created: 0, reused: 0, updated: 0, skipped: 0 },
    };
  }

  const actions: FlowImportPlannedAction[] = [];
  const summary = { created: 0, reused: 0, updated: 0, skipped: 0 };

  const upsertAsset = async (asset: PreparedAsset): Promise<string | undefined> => {
    const cleanSlug = asset.slug;
    const key = `${asset.category}|${cleanSlug}`;
    const existing = existingByKey.get(key) ?? (await store.getMirrorItemBySlug(asset.category, cleanSlug));
    if (existing) {
      if (strategy === "reuse") {
        actions.push({
          category: asset.category,
          slug: cleanSlug,
          title: existing.title,
          folder_path: existing.folder_path,
          action: "reuse",
          item_id: existing.id,
        });
        summary.reused += 1;
        return existing.id;
      }
      if (strategy === "skip") {
        actions.push({
          category: asset.category,
          slug: cleanSlug,
          title: existing.title,
          folder_path: existing.folder_path,
          action: "skip",
          item_id: existing.id,
        });
        summary.skipped += 1;
        return existing.id;
      }
      const nextFolder = asset.folder_path || existing.folder_path;
      actions.push({
        category: asset.category,
        slug: cleanSlug,
        title: asset.title,
        folder_path: nextFolder,
        action: "update",
        item_id: existing.id,
      });
      summary.updated += 1;
      if (dryRun) return existing.id;
      if (policyMode !== "enforce" && nextFolder) {
        await store.createMirrorFolder(asset.category, nextFolder, "", "", true);
      }
      const updated = await store.updateMirrorItem(existing.id, {
        title: asset.title,
        subtitle: asset.subtitle ?? existing.subtitle,
        folder_path: nextFolder !== existing.folder_path ? nextFolder : undefined,
        plain: asset.plain || existing.plain,
        aliases: asset.aliases?.length ? asset.aliases : existing.aliases,
        source_ref: asset.source_ref || existing.source_ref,
        verified_at: asset.verified_at || existing.verified_at,
        payload: asset.payload,
        markdown_body: asset.markdown_body ?? existing.markdown_body,
      });
      return updated?.id ?? existing.id;
    }

    actions.push({
      category: asset.category,
      slug: cleanSlug,
      title: asset.title,
      folder_path: asset.folder_path,
      action: "create",
    });
    summary.created += 1;
    if (dryRun) return undefined;
    if (policyMode !== "enforce" && asset.folder_path) {
      await store.createMirrorFolder(asset.category, asset.folder_path, "", "", true);
    }
    const created = await store.createMirrorItem({
      category: asset.category,
      folder_path: asset.folder_path,
      slug: cleanSlug,
      title: asset.title,
      subtitle: asset.subtitle ?? "",
      plain: asset.plain ?? "",
      aliases: asset.aliases ?? [],
      source_ref: asset.source_ref ?? "",
      status,
      verified_at: asset.verified_at ?? verifiedAt,
      tags: baseTags,
      payload: asset.payload,
      markdown_body: asset.markdown_body ?? "",
    });
    existingByKey.set(key, created);
    actions[actions.length - 1]!.item_id = created.id;
    return created.id;
  };

  const configKeyToItemId = new Map<string, string>();
  const slugLookup = new Map<string, { id: string; category: MirrorCategory; slug: string }>();

  if (extractAssets) {
    // 1. Top-level configs{} -> configs
    for (const asset of preparedAssets) {
      if (asset.kind !== "config" || !asset.configKey) continue;
      const cfgKey = asset.configKey;
      const cfg = wiredSpec.configs?.[cfgKey];
      if (!cfg) continue;
      const id = await upsertAsset(asset);
      if (id) {
        cfg.refItemId = id;
        cfg.refSlug = asset.slug;
        configKeyToItemId.set(cfgKey, id);
        slugLookup.set(cfgKey.toLowerCase(), { id, category: "configs", slug: asset.slug });
      } else if (dryRun) {
        configKeyToItemId.set(cfgKey, "__dry_run__");
      }
    }

    // 2. Concepts[] -> entities / enums / configs / data / interfaces
    const conceptAssetByIdx = new Map<number, PreparedAsset>();
    for (const asset of preparedAssets) {
      if (asset.kind === "concept" && asset.conceptIdx !== undefined) {
        conceptAssetByIdx.set(asset.conceptIdx, asset);
      }
    }

    for (let idx = 0; idx < (wiredSpec.concepts ?? []).length; idx++) {
      const concept = wiredSpec.concepts[idx]!;
      const targetCat = conceptCategoryToRegistryCategory(concept.cat);
      if (!targetCat) continue;

      if (targetCat === "configs" && concept.configRef && configKeyToItemId.has(concept.configRef)) {
        const cfgItemId = configKeyToItemId.get(concept.configRef)!;
        concept.refItemId = cfgItemId;
        concept.refCategory = "configs";
        concept.refSlug = slugifyMirrorName(concept.configRef, "cfg");
        slugLookup.set(concept.name.toLowerCase(), {
          id: cfgItemId,
          category: "configs",
          slug: concept.refSlug,
        });
        continue;
      }

      const asset = conceptAssetByIdx.get(idx);
      if (!asset) continue;
      const id = await upsertAsset(asset);
      if (id) {
        concept.refItemId = id;
        concept.refCategory = asset.category;
        concept.refSlug = asset.slug;
        slugLookup.set(concept.name.toLowerCase(), { id, category: asset.category, slug: asset.slug });
      }
    }

    // 3. Auto-bind nodes to matching extracted entities/configs when not explicitly bound
    for (const node of wiredSpec.nodes ?? []) {
      if (node.refItemId) continue;
      if (node.kind === "config" && node.configRef && configKeyToItemId.has(node.configRef)) {
        node.refItemId = configKeyToItemId.get(node.configRef);
        node.refCategory = "configs";
        node.refSlug = slugifyMirrorName(node.configRef, "cfg");
        continue;
      }
      const match = slugLookup.get(node.entity.toLowerCase());
      if (match) {
        node.refItemId = match.id;
        node.refCategory = match.category;
        node.refSlug = match.slug;
      }
    }

    // 3a. Auto-bind matrix columns & linkage columns to matching extracted entities
    for (const col of wiredSpec.matrix?.columns ?? []) {
      if (col.refItemId) continue;
      const match = slugLookup.get(col.entity.toLowerCase());
      if (match) {
        col.refItemId = match.id;
        col.refCategory = match.category;
        col.refSlug = match.slug;
      }
    }
    for (const lcol of wiredSpec.matrix?.linkage?.columns ?? []) {
      if (lcol.refItemId) continue;
      const match = slugLookup.get(lcol.entity.toLowerCase());
      if (match) {
        lcol.refItemId = match.id;
        lcol.refCategory = match.category;
        lcol.refSlug = match.slug;
      }
    }
  }

  // 3b. Resolve node & matrix column drillDownFlowSlug -> drillDownFlowId when target already exists in this space
  for (const node of wiredSpec.nodes ?? []) {
    if (!node.drillDownFlowId && node.drillDownFlowSlug?.trim()) {
      const target = await resolveAtlasItemBySlug(store, node.drillDownFlowSlug, "flows");
      if (target) {
        node.drillDownFlowId = target.id;
      }
    }
  }
  for (const col of wiredSpec.matrix?.columns ?? []) {
    if (!col.drillDownFlowId && col.drillDownFlowSlug?.trim()) {
      const target = await resolveAtlasItemBySlug(store, col.drillDownFlowSlug, "flows");
      if (target) {
        col.drillDownFlowId = target.id;
      }
    }
  }

  // 4. Upsert the atlas item itself ("flows" or "architecture")
  // Atlas items are rendered by parent_flow_id in the sidebar (not by mirror_folders),
  // so avoid implicitly creating empty-display_name folders under architecture/flows.
  const fallbackTitle = targetCategory === "architecture" ? "Untitled Architecture" : "Untitled Flow";
  const slugPrefix = targetCategory === "architecture" ? "arch" : "flow";
  const flowTitle = (options.title ?? wiredSpec.meta.title ?? fallbackTitle).trim() || fallbackTitle;
  const flowSubtitle = (options.subtitle ?? wiredSpec.meta.subtitle ?? "").trim();
  const explicitPlain = typeof options.plain === "string" ? options.plain.trim() : undefined;
  const flowSlug = normalizeMirrorSlug(options.slug || slugifyMirrorName(flowTitle, slugPrefix));
  const existingFlow = await store.getMirrorItemBySlug(targetCategory, flowSlug);

  let resolvedParentFlowId: string | null | undefined = options.parent_flow_id;
  if (resolvedParentFlowId === undefined && options.parent_flow_slug?.trim()) {
    const parentItem = await resolveAtlasItemBySlug(store, options.parent_flow_slug, targetCategory);
    if (parentItem) {
      resolvedParentFlowId = parentItem.id;
    }
  }

  const registeredAtlasFolders = new Set(
    (foldersByCategory.get(targetCategory) ?? []).map((f) => normalizeMirrorFolderPath(f.path)),
  );
  const atlasFolderPath =
    policyMode === "legacy"
      ? defaultAssetFolder
      : defaultAssetFolder && registeredAtlasFolders.has(defaultAssetFolder)
        ? defaultAssetFolder
        : "";

  let flowItem: MirrorItem | undefined;
  if (existingFlow) {
    const nextFlowFolder = atlasFolderPath || existingFlow.folder_path;
    actions.push({
      category: targetCategory,
      slug: flowSlug,
      title: flowTitle,
      folder_path: nextFlowFolder,
      action: "update",
      item_id: existingFlow.id,
    });
    summary.updated += 1;
    if (!dryRun) {
      flowItem =
        (await store.updateMirrorItem(existingFlow.id, {
          title: flowTitle,
          subtitle: flowSubtitle,
          plain: explicitPlain ? explicitPlain : existingFlow.plain || flowSubtitle,
          folder_path: nextFlowFolder,
          parent_flow_id:
            resolvedParentFlowId !== undefined ? resolvedParentFlowId : existingFlow.parent_flow_id,
          status,
          verified_at: verifiedAt || existingFlow.verified_at,
          tags: baseTags.length > 0 ? baseTags : existingFlow.tags,
          payload: { spec: wiredSpec },
        })) ?? undefined;
    }
  } else {
    actions.push({
      category: targetCategory,
      slug: flowSlug,
      title: flowTitle,
      folder_path: atlasFolderPath,
      action: "create",
    });
    summary.created += 1;
    if (!dryRun) {
      if (policyMode === "legacy" && atlasFolderPath) {
        await store.createMirrorFolder(targetCategory, atlasFolderPath, "", "", true);
      }
      flowItem = await store.createMirrorItem({
        category: targetCategory,
        folder_path: atlasFolderPath,
        slug: flowSlug,
        title: flowTitle,
        subtitle: flowSubtitle,
        plain: explicitPlain ? explicitPlain : flowSubtitle,
        status,
        verified_at: verifiedAt,
        tags: baseTags,
        parent_flow_id: resolvedParentFlowId ?? null,
        payload: { spec: wiredSpec },
      });
      actions[actions.length - 1]!.item_id = flowItem.id;
    }
  }

  const archiveFileId = (options.archive_file_id ?? "").trim() || undefined;
  if (!dryRun && flowItem) {
    const derivedLinks = extractDerivedLinksFromFlowSpec(wiredSpec);
    await store.syncAutoMirrorLinks(flowItem.id, derivedLinks);
    if (archiveFileId && typeof store.createMirrorLink === "function") {
      await store.createMirrorLink({
        source_item_id: flowItem.id,
        target_type: "archive_file",
        target_id: archiveFileId,
        relation: "sourced_from",
        meta: { source: "flow_import" },
      });
    }
  }

  let linkedDocuments: FlowImportLinkedDocument[] | undefined;
  if (resolvedDocTargets.length > 0) {
    linkedDocuments = [];
    const existingOutgoing =
      !dryRun && flowItem && typeof store.listMirrorLinks === "function"
        ? (await store.listMirrorLinks(flowItem.id).catch(() => ({ outgoing: [], incoming: [] }))).outgoing
        : [];
    for (const targetDoc of resolvedDocTargets) {
      const existingLink = existingOutgoing.find(
        (l) => l.relation === "documented_by" && l.target_type === "wiki_document" && l.target_id === targetDoc.id,
      );
      if (existingLink) {
        linkedDocuments.push({
          doc_id: targetDoc.id,
          relative_path: targetDoc.relative_path,
          action: "reuse",
          link_id: existingLink.id,
        });
      } else if (!dryRun && flowItem && typeof store.createMirrorLink === "function") {
        const createdLink = await store.createMirrorLink({
          source_item_id: flowItem.id,
          target_type: "wiki_document",
          target_id: targetDoc.id,
          relation: "documented_by",
        });
        linkedDocuments.push({
          doc_id: targetDoc.id,
          relative_path: targetDoc.relative_path,
          action: "create",
          link_id: createdLink.id,
        });
      } else {
        linkedDocuments.push({
          doc_id: targetDoc.id,
          relative_path: targetDoc.relative_path,
          action: "create",
        });
      }
    }
  }

  return {
    dry_run: dryRun,
    layout_applied: layoutApplied,
    validation,
    flow_item: flowItem,
    ...(archiveFileId ? { archive_file_id: archiveFileId } : {}),
    actions,
    ...(linkedDocuments ? { linked_documents: linkedDocuments } : {}),
    summary,
  };
}

/**
 * Import a batch of interrelated Flow/Architecture specs (e.g. L0 + L1 trees) in one call.
 * Validates all items upfront before mutating, imports them in order, then runs a second pass
 * to resolve forward-referenced drillDownFlowSlug and parent_flow_slug targets created later
 * in the same batch and sync auto-derived mirror_links.
 */
export async function importFlowAtlasSpecBatch(
  store: FlowImportStore,
  items: FlowImportOptions[],
): Promise<FlowImportBatchResult> {
  const dryRun = items.every((it) => Boolean(it.dry_run));

  const sumResults = (results: FlowImportResult[]) =>
    results.reduce(
      (acc, r) => ({
        created: acc.created + r.summary.created,
        reused: acc.reused + r.summary.reused,
        updated: acc.updated + r.summary.updated,
        skipped: acc.skipped + r.summary.skipped,
      }),
      { created: 0, reused: 0, updated: 0, skipped: 0 },
    );

  // Pre-validate all specs in dry_run mode so invalid batches never cause partial writes.
  if (!dryRun) {
    const precheck: FlowImportResult[] = [];
    for (const opt of items) {
      precheck.push(await importFlowAtlasSpec(store, { ...opt, dry_run: true }));
    }
    if (precheck.some((r) => !r.validation.valid)) {
      return {
        dry_run: false,
        valid: false,
        items: precheck,
        summary: { created: 0, reused: 0, updated: 0, skipped: 0 },
      };
    }
  }

  // Pass 1: import each item sequentially
  const results: FlowImportResult[] = [];
  for (const opt of items) {
    results.push(await importFlowAtlasSpec(store, opt));
  }

  const valid = results.every((r) => r.validation.valid);
  if (!valid || dryRun) {
    return {
      dry_run: dryRun,
      valid,
      items: results,
      summary: sumResults(results),
    };
  }

  // Pass 2: resolve forward drillDownFlowSlug / parent_flow_slug references within the batch
  for (let i = 0; i < results.length; i += 1) {
    const res = results[i]!;
    const opt = items[i]!;
    const flowItem = res.flow_item;
    if (!flowItem || opt.dry_run) continue;

    const spec = (flowItem.payload as { spec?: FlowAtlasSpec }).spec;
    let specChanged = false;
    if (spec?.nodes?.length) {
      for (const node of spec.nodes) {
        if (!node.drillDownFlowId && node.drillDownFlowSlug?.trim()) {
          const target = await resolveAtlasItemBySlug(store, node.drillDownFlowSlug, "flows");
          if (target) {
            node.drillDownFlowId = target.id;
            specChanged = true;
          }
        }
      }
    }

    let nextParentId: string | undefined;
    if (!flowItem.parent_flow_id && opt.parent_flow_id === undefined && opt.parent_flow_slug?.trim()) {
      const parentItem = await resolveAtlasItemBySlug(
        store,
        opt.parent_flow_slug,
        opt.target_category && isMirrorAtlasCategory(opt.target_category) ? opt.target_category : "flows",
      );
      if (parentItem && parentItem.id !== flowItem.id) {
        nextParentId = parentItem.id;
      }
    }

    if (specChanged || nextParentId !== undefined) {
      const updated = await store.updateMirrorItem(flowItem.id, {
        ...(nextParentId !== undefined ? { parent_flow_id: nextParentId } : {}),
        ...(specChanged && spec ? { payload: { spec } } : {}),
      });
      if (updated) {
        res.flow_item = updated;
      }
      if (specChanged && spec) {
        await store.syncAutoMirrorLinks(flowItem.id, extractDerivedLinksFromFlowSpec(spec));
      }
    }
  }

  return {
    dry_run: false,
    valid: true,
    items: results,
    summary: sumResults(results),
  };
}
