import {
  isMirrorCategory,
  normalizeMirrorSlug,
  normalizeMirrorStatus,
  slugifyMirrorName,
  type MirrorCategory,
  type MirrorItemStatus,
} from "./categories.js";
import { extractDerivedLinksFromCanvasPayload } from "./canvas_hydrator.js";
import { layoutCanvasPayload, needsCanvasAutoLayout } from "./canvas_layout.js";
import {
  detectCanvasNestingCycle,
  extractNestedModuleTargets,
  validateCanvasPayload,
  type CanvasNestingGraphNode,
  type CanvasValidationResult,
} from "./canvas_validator.js";
import type { FlowValidationIssue } from "./flow_validator.js";
import type { CanvasModulePayload, CanvasNode } from "./payload_schema.js";
import { evaluateMirrorItemFolderPlacement, type MirrorPolicyStore } from "./placement_policy.js";
import type { Document, MirrorItem, MirrorItemSummary } from "../store/types.js";

export type CanvasImportConflictStrategy = "update" | "reuse" | "skip";

export const MAX_CANVAS_IMPORT_BATCH = 100;

export interface CanvasCycleCheckStore {
  listMirrorItems?: (filter: { category?: MirrorCategory }) => Promise<MirrorItemSummary[]>;
  batchGetMirrorItems?: (ids: string[]) => Promise<MirrorItem[]>;
  getMirrorItem?: (id: string) => Promise<MirrorItem | null>;
}

/**
 * Verify that applying one or more candidate canvas payloads to the current space
 * does not introduce any direct or indirect `displayMode="nested"` cycle.
 * Returns the human-readable cycle path array if a cycle would occur, or null if safe.
 */
export async function findCanvasNestingCycleInSpace(
  store: CanvasCycleCheckStore,
  candidates: ReadonlyArray<{
    id?: string;
    slug: string;
    title: string;
    payload: Record<string, unknown> | CanvasModulePayload;
  }>,
): Promise<string[] | null> {
  let existingFull: MirrorItem[] = [];
  if (typeof store.listMirrorItems === "function") {
    const summaries = await store.listMirrorItems({ category: "canvas" }).catch(() => []);
    if (summaries.length > 0) {
      if (typeof store.batchGetMirrorItems === "function") {
        for (let i = 0; i < summaries.length; i += 100) {
          const chunk = summaries.slice(i, i + 100).map((s) => s.id);
          const rows = await store.batchGetMirrorItems(chunk).catch(() => []);
          existingFull.push(...rows);
        }
      } else if (typeof store.getMirrorItem === "function") {
        const fetched = await Promise.all(summaries.map((s) => store.getMirrorItem!(s.id).catch(() => null)));
        existingFull = fetched.filter((x): x is MirrorItem => Boolean(x));
      }
    }
  }

  // Index existing active canvas items by ID and normalized slug
  const keyBySlug = new Map<string, string>();
  const merged = new Map<
    string,
    { key: string; label: string; payload: Record<string, unknown> | CanvasModulePayload }
  >();

  for (const item of existingFull) {
    if (item.deleted_at) continue;
    keyBySlug.set(item.slug.toLowerCase(), item.id);
    merged.set(item.id, {
      key: item.id,
      label: `${item.title} (${item.slug})`,
      payload: item.payload,
    });
  }

  // Register all candidate slugs -> stable keys before extracting nested targets
  const candidateKeys: Array<{
    key: string;
    label: string;
    payload: Record<string, unknown> | CanvasModulePayload;
  }> = [];

  for (const cand of candidates) {
    const normSlug = cand.slug.trim().toLowerCase();
    const existingKey = cand.id?.trim() || (normSlug ? keyBySlug.get(normSlug) : undefined);
    const key = existingKey || `slug:${normSlug}`;
    if (normSlug) keyBySlug.set(normSlug, key);
    candidateKeys.push({
      key,
      label: `${cand.title || normSlug} (${normSlug || key})`,
      payload: cand.payload,
    });
  }

  for (const entry of candidateKeys) {
    merged.set(entry.key, entry);
  }

  const graphNodes: CanvasNestingGraphNode[] = [];
  for (const entry of merged.values()) {
    graphNodes.push({
      key: entry.key,
      label: entry.label,
      nestedTargets: extractNestedModuleTargets(entry.payload, (slug) => keyBySlug.get(slug)),
    });
  }

  return detectCanvasNestingCycle(graphNodes);
}

export interface CanvasImportModuleInput {
  slug?: string;
  title: string;
  subtitle?: string;
  plain?: string;
  aliases?: string[];
  source_ref?: string;
  folder_path?: string;
  status?: MirrorItemStatus;
  verified_at?: string;
  tags?: string[];
  sort_order?: number;
  markdown_body?: string;
  payload: Record<string, unknown>;
}

export interface CanvasImportOptions {
  modules: CanvasImportModuleInput[];
  folder_path?: string;
  status?: MirrorItemStatus;
  verified_at?: string;
  tags?: string[];
  conflict_strategy?: CanvasImportConflictStrategy;
  dry_run?: boolean;
  auto_layout?: boolean;
  force_layout?: boolean;
}

export interface CanvasImportStore extends MirrorPolicyStore, CanvasCycleCheckStore {
  getMirrorItemBySlug: (category: MirrorCategory, slug: string) => Promise<MirrorItem | null>;
  createMirrorItem: (input: {
    category: MirrorCategory;
    folder_path: string;
    slug: string;
    title: string;
    subtitle?: string;
    plain?: string;
    aliases?: string[];
    source_ref?: string;
    status?: MirrorItemStatus;
    verified_at?: string;
    tags?: string[];
    sort_order?: number;
    payload: Record<string, unknown>;
    markdown_body?: string;
  }) => Promise<MirrorItem>;
  updateMirrorItem: (
    id: string,
    patch: {
      folder_path?: string;
      slug?: string;
      title?: string;
      subtitle?: string;
      plain?: string;
      aliases?: string[];
      source_ref?: string;
      status?: MirrorItemStatus;
      verified_at?: string;
      tags?: string[];
      sort_order?: number;
      payload?: Record<string, unknown>;
      markdown_body?: string;
    },
  ) => Promise<MirrorItem | null>;
  syncAutoMirrorLinks: (
    sourceItemId: string,
    links: Array<{
      target_type: "mirror_item" | "wiki_document" | "archive_file";
      target_id: string;
      relation: string;
      meta?: Record<string, unknown>;
    }>,
  ) => Promise<void>;
  getDocumentByRelativePath?: (path: string) => Promise<Document | null>;
}

export interface CanvasImportItemResult {
  slug: string;
  title: string;
  folder_path: string;
  action: "create" | "update" | "reuse" | "skip";
  id?: string;
  layout_applied: boolean;
  validation: CanvasValidationResult;
}

export interface CanvasImportResult {
  dry_run: boolean;
  valid: boolean;
  errors: FlowValidationIssue[];
  items: CanvasImportItemResult[];
  summary: {
    total: number;
    created: number;
    updated: number;
    reused: number;
    skipped: number;
  };
}

/**
 * Declarative two-phase batch importer for Free Canvas module graphs.
 * Agents can declare 1..100 interconnected modules using `targetSlug` without hand-computed pixel coords;
 * the importer validates schemas, checks folder placement, prevents nesting cycles across the whole space,
 * auto-layouts missing coordinates, resolves forward references, persists, and syncs auto-derived mirror_links.
 */
export async function importCanvasModules(
  store: CanvasImportStore,
  options: CanvasImportOptions,
): Promise<CanvasImportResult> {
  const dryRun = options.dry_run === true;
  const strategy: CanvasImportConflictStrategy = options.conflict_strategy ?? "update";
  const autoLayout = options.auto_layout !== false;
  const forceLayout = options.force_layout === true;
  const defaultFolder = options.folder_path ?? "";
  const defaultStatus = options.status ? normalizeMirrorStatus(options.status) : "verified";
  const defaultVerifiedAt = options.verified_at ?? "";
  const defaultTags = options.tags ?? [];

  const batchErrors: FlowValidationIssue[] = [];
  if (!Array.isArray(options.modules) || options.modules.length === 0) {
    batchErrors.push({
      severity: "error",
      code: "CANVAS_IMPORT_EMPTY",
      message: "modules must contain at least 1 module entry",
    });
    return {
      dry_run: dryRun,
      valid: false,
      errors: batchErrors,
      items: [],
      summary: { total: 0, created: 0, updated: 0, reused: 0, skipped: 0 },
    };
  }
  if (options.modules.length > MAX_CANVAS_IMPORT_BATCH) {
    batchErrors.push({
      severity: "error",
      code: "CANVAS_IMPORT_TOO_LARGE",
      message: `modules exceeds maximum batch size of ${MAX_CANVAS_IMPORT_BATCH} (got ${options.modules.length})`,
    });
    return {
      dry_run: dryRun,
      valid: false,
      errors: batchErrors,
      items: [],
      summary: { total: options.modules.length, created: 0, updated: 0, reused: 0, skipped: 0 },
    };
  }

  interface PreparedModule {
    input: CanvasImportModuleInput;
    slug: string;
    title: string;
    folderPath: string;
    status: MirrorItemStatus;
    verifiedAt: string;
    tags: string[];
    existing: MirrorItem | null;
    action: "create" | "update" | "reuse" | "skip";
    layoutApplied: boolean;
    validation: CanvasValidationResult;
  }

  const prepared: PreparedModule[] = [];
  const seenSlugs = new Set<string>();
  const knownFolders =
    typeof store.listMirrorFolders === "function"
      ? await store.listMirrorFolders("canvas").catch(() => [])
      : undefined;

  // Phase 0: Validate every entry, check placement & duplicates
  for (let i = 0; i < options.modules.length; i += 1) {
    const mod = options.modules[i]!;
    const title = (mod.title ?? "").trim();
    if (!title) {
      batchErrors.push({
        severity: "error",
        code: "CANVAS_TITLE_REQUIRED",
        message: `modules[${i}] requires a non-empty title`,
        target: `modules[${i}]`,
      });
      continue;
    }
    let slug: string;
    try {
      slug = mod.slug?.trim() ? normalizeMirrorSlug(mod.slug) : slugifyMirrorName(title, "canvas");
    } catch (err) {
      batchErrors.push({
        severity: "error",
        code: "CANVAS_INVALID_SLUG",
        message: `modules[${i}]: ${err instanceof Error ? err.message : String(err)}`,
        target: `modules[${i}]`,
      });
      continue;
    }

    if (seenSlugs.has(slug)) {
      batchErrors.push({
        severity: "error",
        code: "CANVAS_DUPLICATE_BATCH_SLUG",
        message: `duplicate module slug "${slug}" within import batch`,
        target: slug,
      });
      continue;
    }
    seenSlugs.add(slug);

    const rawFolder = mod.folder_path !== undefined ? mod.folder_path : defaultFolder;
    let folderPath = "";
    try {
      const placement = await evaluateMirrorItemFolderPlacement(store, {
        category: "canvas",
        folderPath: rawFolder,
        knownFolders,
      });
      folderPath = placement.folderPath;
    } catch (err) {
      batchErrors.push({
        severity: "error",
        code: "CANVAS_INVALID_FOLDER",
        message: `module "${slug}": ${err instanceof Error ? err.message : String(err)}`,
        target: slug,
      });
    }

    const existing = await store.getMirrorItemBySlug("canvas", slug).catch(() => null);
    let action: "create" | "update" | "reuse" | "skip" = "create";
    if (existing) {
      action = strategy === "update" ? "update" : strategy === "skip" ? "skip" : "reuse";
    }

    const layoutApplied =
      action !== "skip" && action !== "reuse" && (forceLayout || (autoLayout && needsCanvasAutoLayout(mod.payload)));
    const validation = validateCanvasPayload(mod.payload, {
      selfId: existing?.id,
      selfSlug: slug,
      markdownBody: mod.markdown_body,
      allowMissingCoords: autoLayout || forceLayout,
    });
    if (!validation.valid) {
      for (const err of validation.errors) {
        batchErrors.push({
          ...err,
          message: `module "${slug}": ${err.message}`,
          target: err.target ? `${slug}.${err.target}` : slug,
        });
      }
    }

    const modStatus = mod.status ? normalizeMirrorStatus(mod.status) : defaultStatus;
    const modTags = mod.tags ?? defaultTags;
    const modVerifiedAt = mod.verified_at !== undefined ? mod.verified_at : defaultVerifiedAt;

    prepared.push({
      input: mod,
      slug,
      title,
      folderPath,
      status: modStatus,
      verifiedAt: modVerifiedAt,
      tags: modTags,
      existing,
      action,
      layoutApplied,
      validation,
    });
  }

  // Whole-space cycle detection across all active candidates
  const activeCandidates = prepared
    .filter((p) => p.action === "create" || p.action === "update")
    .map((p) => ({
      id: p.existing?.id,
      slug: p.slug,
      title: p.title,
      payload: p.input.payload,
    }));

  if (batchErrors.length === 0 && activeCandidates.length > 0) {
    const cycle = await findCanvasNestingCycleInSpace(store, activeCandidates);
    if (cycle) {
      batchErrors.push({
        severity: "error",
        code: "CANVAS_NESTING_CYCLE",
        message: `nested canvas cycle detected: ${cycle.join(" -> ")}`,
      });
    }
  }

  const summary = {
    total: prepared.length,
    created: prepared.filter((p) => p.action === "create").length,
    updated: prepared.filter((p) => p.action === "update").length,
    reused: prepared.filter((p) => p.action === "reuse").length,
    skipped: prepared.filter((p) => p.action === "skip").length,
  };

  if (batchErrors.length > 0 || dryRun) {
    return {
      dry_run: dryRun,
      valid: batchErrors.length === 0,
      errors: batchErrors,
      items: prepared.map((p) => ({
        slug: p.slug,
        title: p.title,
        folder_path: p.folderPath,
        action: p.action,
        ...(p.existing ? { id: p.existing.id } : {}),
        layout_applied: p.layoutApplied,
        validation: p.validation,
      })),
      summary,
    };
  }

  // Phase 1: Ensure every batch module exists with an ID (placeholder payload for newly created modules until Pass 2 resolves forward slugs)
  const idBySlug = new Map<string, string>();
  const childCountByTarget = new Map<string, number>();
  for (const p of prepared) {
    const count = Array.isArray((p.input.payload as { canvas?: { nodes?: unknown[] } }).canvas?.nodes)
      ? ((p.input.payload as { canvas?: { nodes?: unknown[] } }).canvas!.nodes!.length)
      : 0;
    childCountByTarget.set(p.slug, count);
  }

  const persistedBySlug = new Map<string, MirrorItem>();
  for (const p of prepared) {
    if (p.action === "reuse" || p.action === "skip") {
      if (p.existing) {
        idBySlug.set(p.slug, p.existing.id);
        persistedBySlug.set(p.slug, p.existing);
      }
      continue;
    }
    if (p.action === "create") {
      const initialPayload: CanvasModulePayload = {
        moduleKind: (p.input.payload?.moduleKind as CanvasModulePayload["moduleKind"]) ?? "capability",
      };
      const created = await store.createMirrorItem({
        category: "canvas",
        folder_path: p.folderPath,
        slug: p.slug,
        title: p.title,
        subtitle: p.input.subtitle ?? "",
        plain: p.input.plain ?? "",
        aliases: p.input.aliases ?? [],
        source_ref: p.input.source_ref ?? "",
        status: p.status,
        verified_at: p.verifiedAt,
        tags: p.tags,
        sort_order: p.input.sort_order ?? 0,
        payload: initialPayload as unknown as Record<string, unknown>,
        markdown_body: p.input.markdown_body ?? "",
      });
      idBySlug.set(p.slug, created.id);
      persistedBySlug.set(p.slug, created);
      childCountByTarget.set(created.id, childCountByTarget.get(p.slug) ?? 0);
    } else if (p.existing) {
      idBySlug.set(p.slug, p.existing.id);
      persistedBySlug.set(p.slug, p.existing);
      childCountByTarget.set(p.existing.id, childCountByTarget.get(p.slug) ?? 0);
    }
  }

  // Phase 2: Resolve all targetSlug -> targetId, materialize auto-layout, persist final payload, and sync auto mirror_links
  const mirrorSlugCache = new Map<string, MirrorItem | null>();
  const wikiPathCache = new Map<string, Document | null>();

  const lookupMirrorSlug = async (cat: MirrorCategory, slug: string): Promise<MirrorItem | null> => {
    const norm = normalizeMirrorSlug(slug);
    const key = `${cat}/${norm}`;
    if (mirrorSlugCache.has(key)) return mirrorSlugCache.get(key) ?? null;
    const hit = await store.getMirrorItemBySlug(cat, norm).catch(() => null);
    mirrorSlugCache.set(key, hit);
    return hit;
  };

  const lookupWikiPath = async (relPath: string): Promise<Document | null> => {
    if (wikiPathCache.has(relPath)) return wikiPathCache.get(relPath) ?? null;
    const hit =
      typeof store.getDocumentByRelativePath === "function"
        ? await store.getDocumentByRelativePath(relPath).catch(() => null)
        : null;
    wikiPathCache.set(relPath, hit);
    return hit;
  };

  const results: CanvasImportItemResult[] = [];
  for (const p of prepared) {
    const current = persistedBySlug.get(p.slug);
    if (!current || p.action === "reuse" || p.action === "skip") {
      results.push({
        slug: p.slug,
        title: p.title,
        folder_path: p.folderPath,
        action: p.action,
        id: current?.id,
        layout_applied: false,
        validation: p.validation,
      });
      continue;
    }

    const cloned = structuredClone(p.input.payload) as Record<string, unknown>;
    const rawCanvas = cloned.canvas as { nodes?: Array<Record<string, unknown>> } | undefined;
    if (rawCanvas && Array.isArray(rawCanvas.nodes)) {
      for (const node of rawCanvas.nodes) {
        const nodeType = String(node.nodeType ?? "module");
        const existingTargetId = typeof node.targetId === "string" ? node.targetId.trim() : "";
        const rawTargetSlug = typeof node.targetSlug === "string" ? node.targetSlug.trim() : "";
        if (existingTargetId || !rawTargetSlug) continue;

        if (nodeType === "module") {
          try {
            const norm = normalizeMirrorSlug(rawTargetSlug);
            const batchId = idBySlug.get(norm);
            if (batchId) {
              node.targetId = batchId;
              node.targetCategory = "canvas";
              node.targetSlug = norm;
            } else {
              const hit = await lookupMirrorSlug("canvas", norm);
              if (hit) {
                node.targetId = hit.id;
                node.targetCategory = "canvas";
                node.targetSlug = hit.slug;
              }
            }
          } catch {
            // keep unresolved slug
          }
        } else if (nodeType === "mirror_item") {
          const catRaw = typeof node.targetCategory === "string" ? node.targetCategory.trim().toLowerCase() : "";
          if (isMirrorCategory(catRaw)) {
            try {
              const hit = await lookupMirrorSlug(catRaw, rawTargetSlug);
              if (hit) {
                node.targetId = hit.id;
                node.targetCategory = hit.category;
                node.targetSlug = hit.slug;
              }
            } catch {
              // keep unresolved slug
            }
          }
        } else if (nodeType === "wiki_document") {
          const doc = await lookupWikiPath(rawTargetSlug);
          if (doc && !doc.deleted_at && !doc.archived_at) {
            node.targetId = doc.id;
          }
        }
      }
    }

    const shouldLayout = forceLayout || (autoLayout && needsCanvasAutoLayout(cloned));
    const finalPayload: CanvasModulePayload = shouldLayout
      ? layoutCanvasPayload(cloned, { force: forceLayout, childCountByTarget })
      : (cloned as unknown as CanvasModulePayload);

    const finalValidation = validateCanvasPayload(finalPayload, {
      selfId: current.id,
      selfSlug: p.slug,
      markdownBody: p.input.markdown_body,
    });

    const updated = await store.updateMirrorItem(current.id, {
      folder_path: p.folderPath,
      title: p.title,
      subtitle: p.input.subtitle !== undefined ? p.input.subtitle : undefined,
      plain: p.input.plain !== undefined ? p.input.plain : undefined,
      aliases: p.input.aliases,
      source_ref: p.input.source_ref,
      status: p.status,
      verified_at: p.verifiedAt,
      tags: p.tags,
      sort_order: p.input.sort_order,
      payload: finalPayload as unknown as Record<string, unknown>,
      markdown_body: p.input.markdown_body,
    });

    const saved = updated ?? current;
    const derived = extractDerivedLinksFromCanvasPayload(saved.payload as CanvasModulePayload);
    await store.syncAutoMirrorLinks(
      saved.id,
      derived.map((l) => ({
        target_type: l.target_type,
        target_id: l.target_id,
        relation: l.relation,
        meta: l.meta,
      })),
    );

    results.push({
      slug: p.slug,
      title: saved.title,
      folder_path: saved.folder_path,
      action: p.action,
      id: saved.id,
      layout_applied: shouldLayout,
      validation: finalValidation,
    });
  }

  return {
    dry_run: false,
    valid: true,
    errors: [],
    items: results,
    summary,
  };
}
