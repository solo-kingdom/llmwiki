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
import { extractDerivedLinksFromFlowSpec } from "./flow_hydrator.js";
import { validateFlowAtlasSpec, type FlowValidationResult } from "./flow_validator.js";
import { FlowAtlasSpecSchema, type FlowAtlasSpec } from "./payload_schema.js";
import type { MirrorStore } from "../store/interfaces.js";
import type { MirrorItem } from "../store/types.js";

export type FlowImportConflictStrategy = "reuse" | "update" | "skip";

export interface FlowImportOptions {
  spec: unknown;
  target_category?: MirrorAtlasCategory;
  slug?: string;
  title?: string;
  subtitle?: string;
  folder_path?: string;
  parent_flow_id?: string | null;
  status?: MirrorItemStatus;
  verified_at?: string;
  tags?: string[];
  extract_assets?: boolean;
  conflict_strategy?: FlowImportConflictStrategy;
  dry_run?: boolean;
  allow_warnings?: boolean;
}

export interface FlowImportPlannedAction {
  category: MirrorCategory;
  slug: string;
  title: string;
  action: "create" | "reuse" | "update" | "skip";
  item_id?: string;
}

export interface FlowImportResult {
  dry_run: boolean;
  validation: FlowValidationResult;
  flow_item?: MirrorItem;
  actions: FlowImportPlannedAction[];
  summary: {
    created: number;
    reused: number;
    updated: number;
    skipped: number;
  };
}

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

/**
 * Import a standard flow-atlas spec into a Mirror Atlas category ("flows" or "architecture"):
 * - Validates the FlowAtlasSpec
 * - Optionally extracts & deduplicates configs -> configs and registry concepts
 *   -> entities / enums / configs / data / interfaces (keeping services/id/transform inline)
 * - Wires refItemId back into the spec so the atlas live-hydrates from the Mirror SSOT
 * - Persists the target atlas item and rebuilds auto-derived mirror_links
 */
export async function importFlowAtlasSpec(
  store: Required<Pick<
    MirrorStore,
    | "getMirrorItemBySlug"
    | "createMirrorItem"
    | "updateMirrorItem"
    | "syncAutoMirrorLinks"
    | "createMirrorFolder"
  >>,
  options: FlowImportOptions,
): Promise<FlowImportResult> {
  const targetCategory: MirrorAtlasCategory =
    options.target_category && isMirrorAtlasCategory(options.target_category)
      ? options.target_category
      : "flows";
  const validation = validateFlowAtlasSpec(options.spec, { category: targetCategory });
  if (!validation.valid) {
    return {
      dry_run: Boolean(options.dry_run),
      validation,
      actions: [],
      summary: { created: 0, reused: 0, updated: 0, skipped: 0 },
    };
  }
  const parsedSpec: FlowAtlasSpec = FlowAtlasSpecSchema.parse(options.spec);
  const folderPath = normalizeMirrorFolderPath(options.folder_path ?? "");
  const extractAssets = options.extract_assets !== false;
  const strategy: FlowImportConflictStrategy = options.conflict_strategy ?? "reuse";
  const dryRun = Boolean(options.dry_run);
  const status: MirrorItemStatus = options.status ?? "verified";
  const verifiedAt = options.verified_at ?? "";
  const baseTags = options.tags ?? [];

  const actions: FlowImportPlannedAction[] = [];
  const summary = { created: 0, reused: 0, updated: 0, skipped: 0 };

  const upsertAsset = async (asset: {
    category: MirrorRegistryCategory;
    slug: string;
    title: string;
    subtitle?: string;
    plain?: string;
    aliases?: string[];
    source_ref?: string;
    verified_at?: string;
    payload: Record<string, unknown>;
    markdown_body?: string;
  }): Promise<string | undefined> => {
    const cleanSlug = normalizeMirrorSlug(asset.slug);
    const existing = await store.getMirrorItemBySlug(asset.category, cleanSlug);
    if (existing) {
      if (strategy === "reuse") {
        actions.push({
          category: asset.category,
          slug: cleanSlug,
          title: existing.title,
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
          action: "skip",
          item_id: existing.id,
        });
        summary.skipped += 1;
        return existing.id;
      }
      actions.push({
        category: asset.category,
        slug: cleanSlug,
        title: asset.title,
        action: "update",
        item_id: existing.id,
      });
      summary.updated += 1;
      if (dryRun) return existing.id;
      const updated = await store.updateMirrorItem(existing.id, {
        title: asset.title,
        subtitle: asset.subtitle ?? existing.subtitle,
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
      action: "create",
    });
    summary.created += 1;
    if (dryRun) return undefined;
    if (folderPath) {
      await store.createMirrorFolder(asset.category, folderPath, "", "", true);
    }
    const created = await store.createMirrorItem({
      category: asset.category,
      folder_path: folderPath,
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
    actions[actions.length - 1]!.item_id = created.id;
    return created.id;
  };

  const wiredSpec: FlowAtlasSpec = JSON.parse(JSON.stringify(parsedSpec)) as FlowAtlasSpec;
  const configKeyToItemId = new Map<string, string>();
  const slugLookup = new Map<string, { id: string; category: MirrorCategory; slug: string }>();

  if (extractAssets) {
    // 1. Top-level configs{} -> configs
    for (const [cfgKey, cfg] of Object.entries(wiredSpec.configs ?? {})) {
      const slug = slugifyMirrorName(cfgKey, "cfg");
      const id = await upsertAsset({
        category: "configs",
        slug,
        title: cfg.title || cfgKey,
        plain: cfg.note ?? "",
        source_ref: cfg.source ?? "",
        verified_at: cfg.verifiedAt ?? verifiedAt,
        payload: {
          format: cfg.format ?? "json",
          location: cfg.source ?? "",
          content: cfg.content ?? "",
          note: cfg.note ?? "",
        },
      });
      if (id) {
        cfg.refItemId = id;
        cfg.refSlug = slug;
        configKeyToItemId.set(cfgKey, id);
        slugLookup.set(cfgKey.toLowerCase(), { id, category: "configs", slug });
      } else if (dryRun) {
        configKeyToItemId.set(cfgKey, "__dry_run__");
      }
    }

    // 2. Concepts[] -> entities / enums / configs / data / interfaces
    for (const concept of wiredSpec.concepts ?? []) {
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

      const slug = slugifyMirrorName(concept.name || concept.id, targetCat.slice(0, 3));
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

      const id = await upsertAsset({
        category: targetCat,
        slug,
        title: concept.name,
        plain: concept.plain ?? "",
        aliases: parseAliases(concept.alias),
        source_ref: concept.source ?? "",
        payload,
        markdown_body: concept.desc ?? "",
      });
      if (id) {
        concept.refItemId = id;
        concept.refCategory = targetCat;
        concept.refSlug = slug;
        slugLookup.set(concept.name.toLowerCase(), { id, category: targetCat, slug });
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
  }

  // 4. Upsert the atlas item itself ("flows" or "architecture")
  const fallbackTitle = targetCategory === "architecture" ? "Untitled Architecture" : "Untitled Flow";
  const slugPrefix = targetCategory === "architecture" ? "arch" : "flow";
  const flowTitle = (options.title ?? wiredSpec.meta.title ?? fallbackTitle).trim() || fallbackTitle;
  const flowSubtitle = (options.subtitle ?? wiredSpec.meta.subtitle ?? "").trim();
  const flowSlug = normalizeMirrorSlug(options.slug || slugifyMirrorName(flowTitle, slugPrefix));
  const existingFlow = await store.getMirrorItemBySlug(targetCategory, flowSlug);

  let flowItem: MirrorItem | undefined;
  if (existingFlow) {
    actions.push({
      category: targetCategory,
      slug: flowSlug,
      title: flowTitle,
      action: "update",
      item_id: existingFlow.id,
    });
    summary.updated += 1;
    if (!dryRun) {
      flowItem =
        (await store.updateMirrorItem(existingFlow.id, {
          title: flowTitle,
          subtitle: flowSubtitle,
          folder_path: folderPath || existingFlow.folder_path,
          parent_flow_id:
            options.parent_flow_id !== undefined ? options.parent_flow_id : existingFlow.parent_flow_id,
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
      action: "create",
    });
    summary.created += 1;
    if (!dryRun) {
      if (folderPath) {
        await store.createMirrorFolder(targetCategory, folderPath, "", "", true);
      }
      flowItem = await store.createMirrorItem({
        category: targetCategory,
        folder_path: folderPath,
        slug: flowSlug,
        title: flowTitle,
        subtitle: flowSubtitle,
        plain: flowSubtitle,
        status,
        verified_at: verifiedAt,
        tags: baseTags,
        parent_flow_id: options.parent_flow_id ?? null,
        payload: { spec: wiredSpec },
      });
      actions[actions.length - 1]!.item_id = flowItem.id;
    }
  }

  if (!dryRun && flowItem) {
    const derivedLinks = extractDerivedLinksFromFlowSpec(wiredSpec);
    await store.syncAutoMirrorLinks(flowItem.id, derivedLinks);
  }

  return {
    dry_run: dryRun,
    validation,
    flow_item: flowItem,
    actions,
    summary,
  };
}
