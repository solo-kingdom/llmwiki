import { isMirrorCategory, normalizeMirrorSlug, type MirrorCategory } from "./categories.js";
import { relationForCategory, type DerivedMirrorLinkInput, type HydratedFlowRefSummary } from "./flow_hydrator.js";
import type { CanvasModulePayload, CanvasNode } from "./payload_schema.js";
import type { Document, MirrorItem, MirrorLinkView } from "../store/types.js";

export const MAX_CANVAS_HYDRATE_ITEMS = 200;
export const DEFAULT_CANVAS_HYDRATE_DEPTH = 2;
export const MAX_CANVAS_HYDRATE_DEPTH = 4;

export interface CanvasModuleStats {
  childCount: number;
  nestedCount: number;
  edgeCount: number;
  groupCount: number;
  ruleCount: number;
  stepCount: number;
}

export interface CanvasHydratedModule {
  id: string;
  slug: string;
  title: string;
  subtitle: string;
  plain: string;
  folder_path: string;
  status: string;
  source_ref: string;
  verified_at: string;
  tags: string[];
  version: number;
  payload: CanvasModulePayload;
  stats: CanvasModuleStats;
}

export interface CanvasHydratedWikiDoc {
  id: string;
  title: string;
  relative_path: string;
  page_type?: string;
  updated_at: string;
}

export interface CanvasUsedByEntry {
  link_id: string;
  source_item_id: string;
  source_category?: MirrorCategory;
  source_slug?: string;
  source_title: string;
  relation: string;
  node_id?: string;
  display_mode?: string;
  role_label?: string;
}

export interface CanvasHydratedResult {
  depth: number;
  truncated: boolean;
  total_resolved: number;
  /** Hydrated copy of the root item payload (with targetSlug lazily resolved to targetId where found). */
  payload: CanvasModulePayload;
  /** Referenced and nested canvas module entities keyed by item ID. */
  modules: Record<string, CanvasHydratedModule>;
  /** Referenced non-canvas Mirror items (registries, flows, architectures) keyed by item ID. */
  mirror_items: Record<string, HydratedFlowRefSummary>;
  /** Referenced Wiki documents keyed by document ID. */
  wiki_docs: Record<string, CanvasHydratedWikiDoc>;
  /** Upstream canvas/mirror items referencing or nesting this module. */
  used_by: CanvasUsedByEntry[];
}

export interface CanvasDerivedLinkInput {
  target_type: "mirror_item" | "wiki_document";
  target_id: string;
  relation: string;
  meta: Record<string, unknown>;
}

export function computeCanvasModuleStats(payload: CanvasModulePayload | Record<string, unknown> | undefined): CanvasModuleStats {
  const p = (payload ?? {}) as CanvasModulePayload;
  const nodes = p.canvas?.nodes ?? [];
  const edges = p.canvas?.edges ?? [];
  const groups = p.canvas?.groups ?? [];
  const rules = p.logic?.rules ?? [];
  const steps = p.logic?.steps ?? [];
  let nestedCount = 0;
  for (const n of nodes) {
    if (n.nodeType === "module" && n.displayMode === "nested") nestedCount += 1;
  }
  return {
    childCount: nodes.length,
    nestedCount,
    edgeCount: edges.length,
    groupCount: groups.length,
    ruleCount: rules.length,
    stepCount: steps.length,
  };
}

/**
 * Extract all auto-derived mirror_links declared by a Free Canvas module payload.
 */
export function extractDerivedLinksFromCanvasPayload(
  payload: CanvasModulePayload | Record<string, unknown> | undefined,
): Array<DerivedMirrorLinkInput | CanvasDerivedLinkInput> {
  const nodes = ((payload as CanvasModulePayload | undefined)?.canvas?.nodes ?? []) as CanvasNode[];
  const out: CanvasDerivedLinkInput[] = [];
  const seen = new Set<string>();

  for (const node of nodes) {
    const targetId = node.targetId?.trim() ?? "";
    if (!targetId) continue;

    if (node.nodeType === "module") {
      const relation = node.displayMode === "nested" ? "nests_module" : "references_module";
      const key = `mirror_item|${targetId}|${relation}|${node.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        target_type: "mirror_item",
        target_id: targetId,
        relation,
        meta: {
          nodeId: node.id,
          displayMode: node.displayMode ?? "card",
          ...(node.roleLabel ? { roleLabel: node.roleLabel } : {}),
        },
      });
    } else if (node.nodeType === "mirror_item") {
      const relation = relationForCategory(node.targetCategory);
      const key = `mirror_item|${targetId}|${relation}|${node.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        target_type: "mirror_item",
        target_id: targetId,
        relation,
        meta: {
          nodeId: node.id,
          ...(node.targetCategory ? { targetCategory: node.targetCategory } : {}),
          ...(node.roleLabel ? { roleLabel: node.roleLabel } : {}),
        },
      });
    } else if (node.nodeType === "wiki_document") {
      const key = `wiki_document|${targetId}|references_wiki|${node.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        target_type: "wiki_document",
        target_id: targetId,
        relation: "references_wiki",
        meta: {
          nodeId: node.id,
          ...(node.roleLabel ? { roleLabel: node.roleLabel } : {}),
        },
      });
    }
  }

  return out;
}

export interface CanvasPayloadRefSummary {
  moduleIds: string[];
  moduleSlugs: string[];
  mirrorItemIds: string[];
  mirrorItemSlugPairs: Array<{ category: MirrorCategory; slug: string }>;
  wikiDocIds: string[];
  wikiDocPaths: string[];
}

export function collectCanvasPayloadRefs(
  payload: CanvasModulePayload | Record<string, unknown> | undefined,
): CanvasPayloadRefSummary {
  const nodes = ((payload as CanvasModulePayload | undefined)?.canvas?.nodes ?? []) as CanvasNode[];
  const moduleIds = new Set<string>();
  const moduleSlugs = new Set<string>();
  const mirrorItemIds = new Set<string>();
  const mirrorItemPairMap = new Map<string, { category: MirrorCategory; slug: string }>();
  const wikiDocIds = new Set<string>();
  const wikiDocPaths = new Set<string>();

  for (const node of nodes) {
    const tid = node.targetId?.trim() ?? "";
    const tslug = node.targetSlug?.trim() ?? "";
    if (node.nodeType === "module") {
      if (tid) moduleIds.add(tid);
      else if (tslug) {
        try {
          moduleSlugs.add(normalizeMirrorSlug(tslug));
        } catch {
          // ignore malformed
        }
      }
    } else if (node.nodeType === "mirror_item") {
      if (tid) mirrorItemIds.add(tid);
      else if (tslug && node.targetCategory) {
        const cat = node.targetCategory.trim().toLowerCase();
        if (isMirrorCategory(cat)) {
          try {
            const normSlug = normalizeMirrorSlug(tslug);
            mirrorItemPairMap.set(`${cat}/${normSlug}`, { category: cat, slug: normSlug });
          } catch {
            // ignore malformed
          }
        }
      }
    } else if (node.nodeType === "wiki_document") {
      if (tid) wikiDocIds.add(tid);
      else if (tslug) wikiDocPaths.add(tslug);
    }
  }

  return {
    moduleIds: [...moduleIds],
    moduleSlugs: [...moduleSlugs],
    mirrorItemIds: [...mirrorItemIds],
    mirrorItemSlugPairs: [...mirrorItemPairMap.values()],
    wikiDocIds: [...wikiDocIds],
    wikiDocPaths: [...wikiDocPaths],
  };
}

export interface CanvasHydrationStore {
  batchGetMirrorItems?: (ids: string[]) => Promise<MirrorItem[]>;
  getMirrorItemBySlug?: (category: MirrorCategory, slug: string) => Promise<MirrorItem | null>;
  getDocument?: (id: string) => Promise<Document | null>;
  getDocumentByRelativePath?: (path: string) => Promise<Document | null>;
}

function toHydratedRefSummary(item: MirrorItem): HydratedFlowRefSummary {
  return {
    id: item.id,
    category: item.category,
    slug: item.slug,
    title: item.title,
    subtitle: item.subtitle,
    plain: item.plain,
    status: item.status,
    source_ref: item.source_ref,
    verified_at: item.verified_at,
  };
}

function toHydratedModule(item: MirrorItem, payload: CanvasModulePayload): CanvasHydratedModule {
  return {
    id: item.id,
    slug: item.slug,
    title: item.title,
    subtitle: item.subtitle,
    plain: item.plain,
    folder_path: item.folder_path,
    status: item.status,
    source_ref: item.source_ref,
    verified_at: item.verified_at,
    tags: item.tags,
    version: item.version,
    payload,
    stats: computeCanvasModuleStats(payload),
  };
}

function resolvePayloadSlugs(
  payload: CanvasModulePayload,
  moduleBySlug: ReadonlyMap<string, MirrorItem>,
  mirrorByCatSlug: ReadonlyMap<string, MirrorItem>,
  wikiByPath: ReadonlyMap<string, Document>,
): CanvasModulePayload {
  if (!payload.canvas?.nodes?.length) return payload;
  let changed = false;
  const nextNodes = payload.canvas.nodes.map((node) => {
    if (node.targetId?.trim() || !node.targetSlug?.trim()) return node;
    const rawSlug = node.targetSlug.trim();
    if (node.nodeType === "module") {
      try {
        const hit = moduleBySlug.get(normalizeMirrorSlug(rawSlug));
        if (hit) {
          changed = true;
          return { ...node, targetId: hit.id, targetCategory: "canvas", targetSlug: hit.slug };
        }
      } catch {
        return node;
      }
    } else if (node.nodeType === "mirror_item" && node.targetCategory) {
      const cat = node.targetCategory.trim().toLowerCase();
      try {
        const hit = mirrorByCatSlug.get(`${cat}/${normalizeMirrorSlug(rawSlug)}`);
        if (hit) {
          changed = true;
          return { ...node, targetId: hit.id, targetCategory: hit.category, targetSlug: hit.slug };
        }
      } catch {
        return node;
      }
    } else if (node.nodeType === "wiki_document") {
      const hit = wikiByPath.get(rawSlug);
      if (hit) {
        changed = true;
        return { ...node, targetId: hit.id };
      }
    }
    return node;
  });
  if (!changed) return payload;
  return {
    ...payload,
    canvas: {
      ...payload.canvas,
      nodes: nextNodes,
    },
  };
}

export function extractUsedByFromReferences(
  references?: { outgoing: MirrorLinkView[]; incoming: MirrorLinkView[] },
): CanvasUsedByEntry[] {
  const out: CanvasUsedByEntry[] = [];
  for (const link of references?.incoming ?? []) {
    const meta = link.meta ?? {};
    out.push({
      link_id: link.id,
      source_item_id: link.source_item_id,
      source_category: link.peer_category,
      source_slug: link.peer_slug,
      source_title: link.peer_title,
      relation: link.relation,
      ...(typeof meta.nodeId === "string" && meta.nodeId ? { node_id: meta.nodeId } : {}),
      ...(typeof meta.displayMode === "string" && meta.displayMode ? { display_mode: meta.displayMode } : {}),
      ...(typeof meta.roleLabel === "string" && meta.roleLabel ? { role_label: meta.roleLabel } : {}),
    });
  }
  return out;
}

/**
 * BFS recursive hydration for a Free Canvas module entity.
 * Fetches referenced modules, Mirror dictionary/atlas items, and Wiki docs in O(depth) batches
 * with strict cycle safety and MAX_CANVAS_HYDRATE_ITEMS fan-out guard.
 */
export async function hydrateCanvasItem(
  rootItem: MirrorItem,
  store: CanvasHydrationStore,
  options: {
    depth?: number;
    references?: { outgoing: MirrorLinkView[]; incoming: MirrorLinkView[] };
  } = {},
): Promise<CanvasHydratedResult> {
  const rawDepth = typeof options.depth === "number" && Number.isFinite(options.depth)
    ? Math.floor(options.depth)
    : DEFAULT_CANVAS_HYDRATE_DEPTH;
  const maxDepth = Math.min(Math.max(rawDepth, 1), MAX_CANVAS_HYDRATE_DEPTH);

  const rootPayload = structuredClone((rootItem.payload ?? {}) as CanvasModulePayload);
  const modules: Record<string, CanvasHydratedModule> = {};
  const mirrorItems: Record<string, HydratedFlowRefSummary> = {};
  const wikiDocs: Record<string, CanvasHydratedWikiDoc> = {};

  const visitedModuleIds = new Set<string>([rootItem.id]);
  const resolvedMirrorIds = new Set<string>([rootItem.id]);
  const resolvedWikiIds = new Set<string>();
  const moduleBySlug = new Map<string, MirrorItem>([[rootItem.slug, rootItem]]);
  const mirrorByCatSlug = new Map<string, MirrorItem>();
  const wikiByPath = new Map<string, Document>();

  let totalResolved = 0;
  let truncated = false;

  const canResolveMore = () => totalResolved < MAX_CANVAS_HYDRATE_ITEMS;

  // Frontier holds module payloads whose outgoing references should be hydrated at the current BFS level
  let frontier: Array<{ item: MirrorItem; payload: CanvasModulePayload; isRoot: boolean }> = [
    { item: rootItem, payload: rootPayload, isRoot: true },
  ];
  let hydratedRootPayload = rootPayload;

  for (let level = 1; level <= maxDepth && frontier.length > 0; level += 1) {
    const pendingMirrorIds = new Set<string>();
    const pendingModuleSlugs = new Set<string>();
    const pendingMirrorPairs = new Map<string, { category: MirrorCategory; slug: string }>();
    const pendingWikiIds = new Set<string>();
    const pendingWikiPaths = new Set<string>();

    for (const entry of frontier) {
      const refs = collectCanvasPayloadRefs(entry.payload);
      for (const id of refs.moduleIds) {
        if (!resolvedMirrorIds.has(id)) pendingMirrorIds.add(id);
      }
      for (const id of refs.mirrorItemIds) {
        if (!resolvedMirrorIds.has(id)) pendingMirrorIds.add(id);
      }
      for (const slug of refs.moduleSlugs) {
        if (!moduleBySlug.has(slug)) pendingModuleSlugs.add(slug);
      }
      for (const pair of refs.mirrorItemSlugPairs) {
        const key = `${pair.category}/${pair.slug}`;
        if (!mirrorByCatSlug.has(key)) pendingMirrorPairs.set(key, pair);
      }
      for (const id of refs.wikiDocIds) {
        if (!resolvedWikiIds.has(id)) pendingWikiIds.add(id);
      }
      for (const relPath of refs.wikiDocPaths) {
        if (!wikiByPath.has(relPath)) pendingWikiPaths.add(relPath);
      }
    }

    const fetchedMirrorItems: MirrorItem[] = [];

    // Batch fetch by ID
    if (pendingMirrorIds.size > 0 && typeof store.batchGetMirrorItems === "function") {
      const remainingBudget = Math.max(0, MAX_CANVAS_HYDRATE_ITEMS - totalResolved);
      const idList = [...pendingMirrorIds];
      if (idList.length > remainingBudget) {
        truncated = true;
      }
      const batchSlice = idList.slice(0, remainingBudget);
      for (let i = 0; i < batchSlice.length; i += 100) {
        const chunk = batchSlice.slice(i, i + 100);
        const rows = await store.batchGetMirrorItems(chunk);
        fetchedMirrorItems.push(...rows);
      }
    }

    // Lazy slug fetches (when declarative nodes omit targetId)
    if (typeof store.getMirrorItemBySlug === "function") {
      for (const slug of pendingModuleSlugs) {
        if (!canResolveMore()) {
          truncated = true;
          break;
        }
        const hit = await store.getMirrorItemBySlug("canvas", slug).catch(() => null);
        if (hit && !hit.deleted_at) {
          moduleBySlug.set(slug, hit);
          fetchedMirrorItems.push(hit);
        }
      }
      for (const [key, pair] of pendingMirrorPairs) {
        if (!canResolveMore()) {
          truncated = true;
          break;
        }
        const hit = await store.getMirrorItemBySlug(pair.category, pair.slug).catch(() => null);
        if (hit && !hit.deleted_at) {
          mirrorByCatSlug.set(key, hit);
          fetchedMirrorItems.push(hit);
        }
      }
    }

    // Wiki documents referenced on canvas
    if (typeof store.getDocument === "function") {
      for (const docId of pendingWikiIds) {
        if (!canResolveMore()) {
          truncated = true;
          break;
        }
        resolvedWikiIds.add(docId);
        const doc = await store.getDocument(docId).catch(() => null);
        if (doc && !doc.deleted_at && !doc.archived_at) {
          wikiDocs[doc.id] = {
            id: doc.id,
            title: doc.title || doc.filename,
            relative_path: doc.relative_path || doc.path || doc.filename,
            page_type: doc.page_type,
            updated_at: doc.updated_at,
          };
          totalResolved += 1;
        }
      }
    }
    if (typeof store.getDocumentByRelativePath === "function") {
      for (const relPath of pendingWikiPaths) {
        if (!canResolveMore()) {
          truncated = true;
          break;
        }
        const doc = await store.getDocumentByRelativePath(relPath).catch(() => null);
        if (doc && !doc.deleted_at && !doc.archived_at) {
          wikiByPath.set(relPath, doc);
          if (!resolvedWikiIds.has(doc.id)) {
            resolvedWikiIds.add(doc.id);
            wikiDocs[doc.id] = {
              id: doc.id,
              title: doc.title || doc.filename,
              relative_path: doc.relative_path || doc.path || doc.filename,
              page_type: doc.page_type,
              updated_at: doc.updated_at,
            };
            totalResolved += 1;
          }
        }
      }
    }

    // Index fetched mirror items
    const nextFrontier: Array<{ item: MirrorItem; payload: CanvasModulePayload; isRoot: boolean }> = [];
    for (const fetched of fetchedMirrorItems) {
      if (fetched.deleted_at) continue;
      if (resolvedMirrorIds.has(fetched.id)) continue;
      if (!canResolveMore()) {
        truncated = true;
        break;
      }
      resolvedMirrorIds.add(fetched.id);
      totalResolved += 1;

      if (fetched.category === "canvas") {
        moduleBySlug.set(fetched.slug, fetched);
        const childPayload = structuredClone((fetched.payload ?? {}) as CanvasModulePayload);
        modules[fetched.id] = toHydratedModule(fetched, childPayload);
        if (!visitedModuleIds.has(fetched.id)) {
          visitedModuleIds.add(fetched.id);
          if (level < maxDepth) {
            nextFrontier.push({ item: fetched, payload: childPayload, isRoot: false });
          }
        }
      } else {
        mirrorByCatSlug.set(`${fetched.category}/${fetched.slug}`, fetched);
        mirrorItems[fetched.id] = toHydratedRefSummary(fetched);
      }
    }

    // Patch slug -> id references on current frontier payloads
    for (const entry of frontier) {
      const patched = resolvePayloadSlugs(entry.payload, moduleBySlug, mirrorByCatSlug, wikiByPath);
      if (entry.isRoot) {
        hydratedRootPayload = patched;
      } else if (modules[entry.item.id]) {
        modules[entry.item.id] = toHydratedModule(entry.item, patched);
      }
    }

    frontier = nextFrontier;
  }

  return {
    depth: maxDepth,
    truncated,
    total_resolved: totalResolved,
    payload: hydratedRootPayload,
    modules,
    mirror_items: mirrorItems,
    wiki_docs: wikiDocs,
    used_by: extractUsedByFromReferences(options.references),
  };
}
