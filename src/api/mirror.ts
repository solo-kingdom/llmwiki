import type { Context } from "hono";
import { record } from "../activity/index.js";
import { ArchiveStorageService } from "../archive/storage.js";
import {
  MIRROR_CATEGORIES,
  MIRROR_DISABLED_MESSAGE,
  collectFlowSpecDrillDownSlugs,
  collectFlowSpecRefIds,
  evaluateMirrorItemFolderPlacement,
  extractDerivedLinksFromCanvasPayload,
  extractDerivedLinksFromFlowSpec,
  findCanvasNestingCycleInSpace,
  hydrateCanvasItem,
  hydrateFlowSpec,
  importCanvasModules,
  importFlowAtlasSpec,
  importFlowAtlasSpecBatch,
  isMirrorAtlasCategory,
  isMirrorCanvasCategory,
  isSpaceMirrorEnabled,
  layoutAtlasSpec,
  layoutCanvasPayload,
  needsAutoLayout,
  needsCanvasAutoLayout,
  parseMirrorCategory,
  validateCanvasPayload,
  validateFlowAtlasSpec,
  validateMirrorAtlasPayload,
  validateMirrorFolderMutation,
  type CanvasImportConflictStrategy,
  type CanvasImportModuleInput,
  type CanvasModulePayload,
  type FlowAtlasSpec,
  type FlowImportConflictStrategy,
  type FlowImportOptions,
  type MirrorAtlasCategory,
} from "../mirror/index.js";
import { hybridMirrorSearchDetailed, normalizeSearchMode } from "./search.js";
import {
  MirrorConflictError,
  MirrorNotFoundError,
  MirrorValidationError,
} from "../store/postgres/mirror.js";
import type {
  FolderDeleteMode,
  MirrorCategoryType,
  MirrorItemStatusType,
  MirrorLinkTargetType,
} from "../store/types.js";
import { getID, parseQueryInt, readJsonBody, writeError, writeJson, type ApiContext } from "./context.js";

const VALID_DELETE_MODES = new Set<FolderDeleteMode>(["empty", "move_to_parent", "cascade"]);
const VALID_LINK_TARGETS = new Set<MirrorLinkTargetType>(["mirror_item", "wiki_document", "archive_file"]);
const VALID_CONFLICT_STRATEGIES = new Set<FlowImportConflictStrategy>(["reuse", "update", "skip"]);

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function handleMirrorError(c: Context, err: unknown): Response {
  if (err instanceof MirrorValidationError) return writeError(c, 400, err.message);
  if (err instanceof MirrorNotFoundError) return writeError(c, 404, err.message);
  if (err instanceof MirrorConflictError) return writeError(c, 409, err.message);
  return writeError(c, 500, errorMessage(err));
}

function parseOptionalCategory(raw?: string): MirrorCategoryType | undefined {
  if (!raw?.trim()) return undefined;
  try {
    return parseMirrorCategory(raw);
  } catch (err) {
    throw new MirrorValidationError(errorMessage(err));
  }
}

function parseOptionalStatus(raw?: string): MirrorItemStatusType | undefined {
  const clean = (raw ?? "").trim().toLowerCase();
  if (!clean) return undefined;
  if (clean === "draft" || clean === "verified" || clean === "deprecated") return clean;
  throw new MirrorValidationError(`invalid status "${raw}"`);
}

function parseStringArray(val: unknown): string[] | undefined {
  if (val === undefined) return undefined;
  if (!Array.isArray(val) || val.some((v) => typeof v !== "string")) {
    throw new MirrorValidationError("expected an array of strings");
  }
  return val as string[];
}

function parseStringRecord(val: unknown): Record<string, string> | undefined {
  if (val === undefined) return undefined;
  if (!val || typeof val !== "object" || Array.isArray(val)) {
    throw new MirrorValidationError("expected an object mapping keys to strings");
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
    if (typeof v !== "string") {
      throw new MirrorValidationError(`expected string value for "${k}"`);
    }
    out[k] = v;
  }
  return out;
}

export function mirrorApi(ctx: ApiContext) {
  return {
    async getMirrorOverview(c: Context): Promise<Response> {
      if (typeof ctx.db.getMirrorOverview !== "function") {
        return writeError(c, 501, "mirror is not supported by this store");
      }
      try {
        const overview = await ctx.db.getMirrorOverview();
        return writeJson(c, 200, { ...overview, fixed_categories: MIRROR_CATEGORIES });
      } catch (err) {
        return handleMirrorError(c, err);
      }
    },

    async getMirrorTree(c: Context): Promise<Response> {
      if (typeof ctx.db.getMirrorTree !== "function") {
        return writeError(c, 501, "mirror is not supported by this store");
      }
      try {
        const tree = await ctx.db.getMirrorTree();
        return writeJson(c, 200, { ...tree, fixed_categories: MIRROR_CATEGORIES });
      } catch (err) {
        return handleMirrorError(c, err);
      }
    },

    async createMirrorFolder(c: Context): Promise<Response> {
      if (typeof ctx.db.createMirrorFolder !== "function") {
        return writeError(c, 501, "mirror is not supported by this store");
      }
      if (!(await isSpaceMirrorEnabled(ctx.db))) {
        return writeError(c, 403, MIRROR_DISABLED_MESSAGE);
      }
      const body = await readJsonBody<Record<string, unknown>>(c);
      if (!body) return writeError(c, 400, "invalid request body");
      try {
        const category = parseOptionalCategory(String(body.category ?? ""));
        if (!category) throw new MirrorValidationError("category is required");
        const path = typeof body.path === "string" ? body.path : "";
        const displayName = typeof body.display_name === "string" ? body.display_name : "";
        const description = typeof body.description === "string" ? body.description : "";
        const existOk = body.exist_ok === true;
        const checked = await validateMirrorFolderMutation(ctx.db, {
          action: "create",
          category,
          path,
          displayName,
          existOk,
        });
        const folder = await ctx.db.createMirrorFolder(
          checked.category,
          checked.normPath || path,
          displayName,
          description,
          existOk,
        );
        return writeJson(c, 201, folder);
      } catch (err) {
        return handleMirrorError(c, err);
      }
    },

    async updateMirrorFolder(c: Context): Promise<Response> {
      if (typeof ctx.db.updateMirrorFolder !== "function") {
        return writeError(c, 501, "mirror is not supported by this store");
      }
      if (!(await isSpaceMirrorEnabled(ctx.db))) {
        return writeError(c, 403, MIRROR_DISABLED_MESSAGE);
      }
      const body = await readJsonBody<Record<string, unknown>>(c);
      if (!body) return writeError(c, 400, "invalid request body");
      try {
        const category = parseOptionalCategory(String(body.category ?? ""));
        if (!category) throw new MirrorValidationError("category is required");
        const path = typeof body.path === "string" ? body.path : "";
        const patch: { display_name?: string; description?: string; sort_order?: number } = {};
        if (typeof body.display_name === "string") patch.display_name = body.display_name;
        if (typeof body.description === "string") patch.description = body.description;
        if (typeof body.sort_order === "number") patch.sort_order = body.sort_order;
        const checked = await validateMirrorFolderMutation(ctx.db, {
          action: "update",
          category,
          path,
          displayName: patch.display_name,
        });
        const updated = await ctx.db.updateMirrorFolder(checked.category, checked.normPath, patch);
        if (!updated) return writeError(c, 404, "mirror folder not found");
        return writeJson(c, 200, updated);
      } catch (err) {
        return handleMirrorError(c, err);
      }
    },

    async moveMirrorFolder(c: Context): Promise<Response> {
      if (typeof ctx.db.moveMirrorFolder !== "function") {
        return writeError(c, 501, "mirror is not supported by this store");
      }
      if (!(await isSpaceMirrorEnabled(ctx.db))) {
        return writeError(c, 403, MIRROR_DISABLED_MESSAGE);
      }
      const body = await readJsonBody<Record<string, unknown>>(c);
      if (!body) return writeError(c, 400, "invalid request body");
      try {
        const category = parseOptionalCategory(String(body.category ?? ""));
        if (!category) throw new MirrorValidationError("category is required");
        const fromPath = typeof body.from === "string" ? body.from : "";
        const toPath = typeof body.to === "string" ? body.to : "";
        const onConflict = body.on_conflict === "merge" ? "merge" : "error";
        const checked = await validateMirrorFolderMutation(ctx.db, {
          action: "move",
          category,
          path: fromPath,
          toPath,
        });
        const result = await ctx.db.moveMirrorFolder(
          checked.category,
          checked.normPath,
          checked.normToPath ?? toPath,
          onConflict,
        );
        return writeJson(c, 200, result);
      } catch (err) {
        return handleMirrorError(c, err);
      }
    },

    async deleteMirrorFolder(c: Context): Promise<Response> {
      if (typeof ctx.db.deleteMirrorFolder !== "function") {
        return writeError(c, 501, "mirror is not supported by this store");
      }
      if (!(await isSpaceMirrorEnabled(ctx.db))) {
        return writeError(c, 403, MIRROR_DISABLED_MESSAGE);
      }
      const body = (await readJsonBody<Record<string, unknown>>(c)) ?? {};
      try {
        const category = parseOptionalCategory(String(body.category ?? c.req.query("category") ?? ""));
        if (!category) throw new MirrorValidationError("category is required");
        const path = typeof body.path === "string" ? body.path : (c.req.query("path") ?? "");
        const rawMode = String(body.mode ?? c.req.query("mode") ?? "empty") as FolderDeleteMode;
        if (!VALID_DELETE_MODES.has(rawMode)) {
          throw new MirrorValidationError("mode must be empty, move_to_parent, or cascade");
        }
        const checked = await validateMirrorFolderMutation(ctx.db, {
          action: "delete",
          category,
          path,
          deleteMode: rawMode,
        });
        const result = await ctx.db.deleteMirrorFolder(checked.category, checked.normPath, rawMode);
        return writeJson(c, 200, result);
      } catch (err) {
        return handleMirrorError(c, err);
      }
    },

    async listMirrorItems(c: Context): Promise<Response> {
      if (typeof ctx.db.listMirrorItems !== "function") {
        return writeError(c, 501, "mirror is not supported by this store");
      }
      try {
        const category = parseOptionalCategory(c.req.query("category"));
        const status = parseOptionalStatus(c.req.query("status"));
        const folderParam = c.req.query("folder");
        const recursive = c.req.query("recursive") === "1" || c.req.query("recursive") === "true";
        const tag = c.req.query("tag") || undefined;
        const parentParam = c.req.query("parent_flow_id");
        const parentFlowId =
          parentParam === undefined ? undefined : parentParam === "null" || parentParam === "" ? null : parentParam;
        const limit = parseQueryInt(c, "limit", 200);
        const offset = parseQueryInt(c, "offset", 0);
        const items = await ctx.db.listMirrorItems({
          category,
          folder_path: folderParam !== undefined ? folderParam : undefined,
          recursive,
          status,
          tag,
          parent_flow_id: parentFlowId,
          limit,
          offset,
        });
        return writeJson(c, 200, { items, total: items.length });
      } catch (err) {
        return handleMirrorError(c, err);
      }
    },

    async getMirrorItemBySlug(c: Context): Promise<Response> {
      if (typeof ctx.db.getMirrorItemBySlug !== "function") {
        return writeError(c, 501, "mirror is not supported by this store");
      }
      try {
        const category = parseOptionalCategory(c.req.query("category"));
        const slug = (c.req.query("slug") ?? "").trim();
        if (!category || !slug) throw new MirrorValidationError("category and slug are required");
        const item = await ctx.db.getMirrorItemBySlug(category, slug);
        if (!item) return writeError(c, 404, "mirror item not found");
        return writeJson(c, 200, item);
      } catch (err) {
        return handleMirrorError(c, err);
      }
    },

    async getMirrorItem(c: Context): Promise<Response> {
      if (typeof ctx.db.getMirrorItem !== "function") {
        return writeError(c, 501, "mirror is not supported by this store");
      }
      const id = getID(c);
      if (!id) return writeError(c, 400, "id is required");
      try {
        const item = await ctx.db.getMirrorItem(id);
        if (!item) return writeError(c, 404, "mirror item not found");

        const resolve = c.req.query("resolve") === "1" || c.req.query("resolve") === "true";
        if (!resolve) {
          return writeJson(c, 200, item);
        }

        const references =
          typeof ctx.db.listMirrorLinks === "function"
            ? await ctx.db.listMirrorLinks(item.id)
            : { outgoing: [], incoming: [] };

        let hydrated: Record<string, unknown> | undefined;
        let canvasHydrated: Record<string, unknown> | undefined;
        let breadcrumbs: Array<{ id: string; slug: string; title: string }> | undefined;
        let childFlows: unknown[] | undefined;

        if (isMirrorCanvasCategory(item.category)) {
          const depth = parseQueryInt(c, "depth", 2);
          const res = await hydrateCanvasItem(item, ctx.db, { depth, references });
          canvasHydrated = res as unknown as Record<string, unknown>;
        } else if (isMirrorAtlasCategory(item.category)) {
          const spec = (item.payload as { spec?: FlowAtlasSpec }).spec;
          if (spec && typeof ctx.db.batchGetMirrorItems === "function") {
            const refIds = collectFlowSpecRefIds(spec);
            const refItems = refIds.length > 0 ? await ctx.db.batchGetMirrorItems(refIds) : [];
            const refMap = new Map(refItems.map((r) => [r.id, r]));
            const drillSlugs = collectFlowSpecDrillDownSlugs(spec);
            let slugMap: Map<string, (typeof refItems)[number]> | undefined;
            if (drillSlugs.length > 0 && typeof ctx.db.getMirrorItemBySlug === "function") {
              slugMap = new Map();
              for (const slug of drillSlugs) {
                const target =
                  (await ctx.db.getMirrorItemBySlug("flows", slug)) ??
                  (await ctx.db.getMirrorItemBySlug("architecture", slug));
                if (target) slugMap.set(slug, target);
              }
            }
            const res = hydrateFlowSpec(spec, refMap, slugMap);
            hydrated = {
              spec: res.spec,
              resolved_items: res.resolvedItems,
              drill_down_flows: res.drillDownFlows,
            };
          }
          if (typeof ctx.db.getMirrorFlowBreadcrumbs === "function") {
            breadcrumbs = await ctx.db.getMirrorFlowBreadcrumbs(item.id);
          }
          if (typeof ctx.db.listMirrorItems === "function") {
            childFlows = await ctx.db.listMirrorItems({ category: item.category, parent_flow_id: item.id });
          }
        }

        return writeJson(c, 200, {
          ...item,
          references,
          ...(hydrated ? { hydrated } : {}),
          ...(canvasHydrated ? { canvas_hydrated: canvasHydrated } : {}),
          ...(breadcrumbs ? { breadcrumbs } : {}),
          ...(childFlows ? { child_flows: childFlows } : {}),
        });
      } catch (err) {
        return handleMirrorError(c, err);
      }
    },

    async batchGetMirrorItems(c: Context): Promise<Response> {
      if (typeof ctx.db.batchGetMirrorItems !== "function") {
        return writeError(c, 501, "mirror is not supported by this store");
      }
      const body = await readJsonBody<Record<string, unknown>>(c);
      if (!body) return writeError(c, 400, "invalid request body");
      try {
        const ids = parseStringArray(body.ids) ?? [];
        if (ids.length > 100) throw new MirrorValidationError("at most 100 ids per batch-get");
        const items = await ctx.db.batchGetMirrorItems(ids);
        return writeJson(c, 200, { items });
      } catch (err) {
        return handleMirrorError(c, err);
      }
    },

    async createMirrorItem(c: Context): Promise<Response> {
      if (typeof ctx.db.createMirrorItem !== "function") {
        return writeError(c, 501, "mirror is not supported by this store");
      }
      if (!(await isSpaceMirrorEnabled(ctx.db))) {
        return writeError(c, 403, MIRROR_DISABLED_MESSAGE);
      }
      const body = await readJsonBody<Record<string, unknown>>(c);
      if (!body) return writeError(c, 400, "invalid request body");
      try {
        const category = parseOptionalCategory(String(body.category ?? ""));
        if (!category) throw new MirrorValidationError("category is required");
        const slug = typeof body.slug === "string" ? body.slug : "";
        const title = typeof body.title === "string" ? body.title : "";
        let payload =
          body.payload && typeof body.payload === "object" && !Array.isArray(body.payload)
            ? (body.payload as Record<string, unknown>)
            : {};

        const markdownBody = typeof body.markdown_body === "string" ? body.markdown_body : "";

        if (isMirrorCanvasCategory(category)) {
          if (needsCanvasAutoLayout(payload)) {
            try {
              payload = layoutCanvasPayload(payload) as unknown as Record<string, unknown>;
            } catch {
              // Let validateCanvasPayload return structured errors below
            }
          }
          const check = validateCanvasPayload(payload, {
            selfSlug: slug,
            markdownBody,
          });
          if (!check.valid) {
            const first = check.errors[0];
            return writeJson(c, 400, {
              error: first ? `[${first.code}] ${first.message}` : "invalid canvas payload",
              validation: check,
            });
          }
          const cycle = await findCanvasNestingCycleInSpace(ctx.db, [
            { slug, title: title || slug, payload },
          ]);
          if (cycle) {
            return writeJson(c, 400, {
              error: `[CANVAS_NESTING_CYCLE] nested canvas cycle detected: ${cycle.join(" -> ")}`,
              cycle,
            });
          }
        } else if (isMirrorAtlasCategory(category)) {
          const check = validateMirrorAtlasPayload(category, payload, markdownBody);
          if (!check.valid) {
            const first = check.errors[0];
            return writeJson(c, 400, {
              error: first ? `[${first.code}] ${first.message}` : "invalid atlas spec",
              validation: check,
            });
          }
        }

        const placement = await evaluateMirrorItemFolderPlacement(ctx.db, {
          category,
          folderPath: typeof body.folder_path === "string" ? body.folder_path : "",
        });

        const created = await ctx.db.createMirrorItem({
          category,
          folder_path: placement.folderPath,
          slug,
          title,
          subtitle: typeof body.subtitle === "string" ? body.subtitle : "",
          plain: typeof body.plain === "string" ? body.plain : "",
          aliases: parseStringArray(body.aliases) ?? [],
          source_ref: typeof body.source_ref === "string" ? body.source_ref : "",
          status: parseOptionalStatus(typeof body.status === "string" ? body.status : undefined) ?? "draft",
          verified_at: typeof body.verified_at === "string" ? body.verified_at : "",
          tags: parseStringArray(body.tags) ?? [],
          parent_flow_id:
            typeof body.parent_flow_id === "string"
              ? body.parent_flow_id
              : body.parent_flow_id === null
                ? null
                : undefined,
          sort_order: typeof body.sort_order === "number" ? body.sort_order : 0,
          payload,
          markdown_body: markdownBody,
        });

        if (isMirrorCanvasCategory(created.category) && typeof ctx.db.syncAutoMirrorLinks === "function") {
          const derived = extractDerivedLinksFromCanvasPayload(created.payload as CanvasModulePayload);
          await ctx.db.syncAutoMirrorLinks(created.id, derived);
        } else if (isMirrorAtlasCategory(created.category) && typeof ctx.db.syncAutoMirrorLinks === "function") {
          const spec = (created.payload as { spec?: FlowAtlasSpec }).spec;
          if (spec) {
            await ctx.db.syncAutoMirrorLinks(created.id, extractDerivedLinksFromFlowSpec(spec));
          }
        }

        ctx.wakeEmbeddingWorker?.();

        record(ctx.db, {
          level: "info",
          category: "system",
          action: "mirror_item_created",
          message: `创建蓝图条目 [${created.category}] ${created.title}`,
          resourceType: "mirror_item",
          resourceId: created.id,
          source: "api",
        });

        return writeJson(c, 201, created);
      } catch (err) {
        return handleMirrorError(c, err);
      }
    },

    async updateMirrorItem(c: Context): Promise<Response> {
      if (typeof ctx.db.updateMirrorItem !== "function" || typeof ctx.db.getMirrorItem !== "function") {
        return writeError(c, 501, "mirror is not supported by this store");
      }
      if (!(await isSpaceMirrorEnabled(ctx.db))) {
        return writeError(c, 403, MIRROR_DISABLED_MESSAGE);
      }
      const id = getID(c);
      if (!id) return writeError(c, 400, "id is required");
      const body = await readJsonBody<Record<string, unknown>>(c);
      if (!body) return writeError(c, 400, "invalid request body");
      try {
        const existing = await ctx.db.getMirrorItem(id);
        if (!existing) return writeError(c, 404, "mirror item not found");

        const hasRawPayload = body.payload !== undefined;
        const hasNodePatches = body.node_patches !== undefined;
        if (hasRawPayload && hasNodePatches) {
          throw new MirrorValidationError("cannot specify both payload and node_patches");
        }

        let payload: Record<string, unknown> | undefined;
        if (hasRawPayload) {
          if (body.payload && typeof body.payload === "object" && !Array.isArray(body.payload)) {
            payload = body.payload as Record<string, unknown>;
          } else {
            throw new MirrorValidationError("payload must be an object");
          }
        } else if (hasNodePatches) {
          if (!isMirrorAtlasCategory(existing.category)) {
            throw new MirrorValidationError("node_patches is only supported on architecture/flows items");
          }
          if (!Array.isArray(body.node_patches) || body.node_patches.length === 0) {
            throw new MirrorValidationError("node_patches must be a non-empty array");
          }
          const cloned = structuredClone((existing.payload ?? {}) as Record<string, unknown>);
          const specObj =
            cloned.spec && typeof cloned.spec === "object" && !Array.isArray(cloned.spec)
              ? (cloned.spec as Record<string, unknown>)
              : null;
          const nodes = Array.isArray(specObj?.nodes) ? (specObj.nodes as Array<Record<string, unknown>>) : null;
          if (!nodes) {
            throw new MirrorValidationError("existing atlas item has no payload.spec.nodes");
          }
          const nodeById = new Map<string, Record<string, unknown>>();
          for (const n of nodes) {
            if (typeof n?.id === "string" && n.id) nodeById.set(n.id, n);
          }
          for (const rawPatch of body.node_patches) {
            if (!rawPatch || typeof rawPatch !== "object" || Array.isArray(rawPatch)) {
              throw new MirrorValidationError("each entry in node_patches must be an object");
            }
            const patchObj = rawPatch as Record<string, unknown>;
            const nodeId = typeof patchObj.node_id === "string" ? patchObj.node_id.trim() : "";
            if (!nodeId) {
              throw new MirrorValidationError("node_patches entry requires node_id");
            }
            const targetNode = nodeById.get(nodeId);
            if (!targetNode) {
              throw new MirrorValidationError(`node_patches target node_id not found: "${nodeId}"`);
            }
            if ("drillDownFlowId" in patchObj) {
              const rawId = patchObj.drillDownFlowId;
              if (rawId === null || (typeof rawId === "string" && !rawId.trim())) {
                delete targetNode.drillDownFlowId;
                if (!("drillDownFlowSlug" in patchObj)) {
                  delete targetNode.drillDownFlowSlug;
                }
              } else if (typeof rawId === "string") {
                targetNode.drillDownFlowId = rawId.trim();
              } else {
                throw new MirrorValidationError(`node_patches[${nodeId}].drillDownFlowId must be string or null`);
              }
            }
            if ("drillDownFlowSlug" in patchObj) {
              const rawSlug = patchObj.drillDownFlowSlug;
              if (rawSlug === null || (typeof rawSlug === "string" && !rawSlug.trim())) {
                delete targetNode.drillDownFlowSlug;
              } else if (typeof rawSlug === "string") {
                targetNode.drillDownFlowSlug = rawSlug.trim();
              } else {
                throw new MirrorValidationError(`node_patches[${nodeId}].drillDownFlowSlug must be string or null`);
              }
            }
          }
          payload = cloned;
        }

        const nextMarkdown = typeof body.markdown_body === "string" ? body.markdown_body : existing.markdown_body;
        if (isMirrorCanvasCategory(existing.category) && payload !== undefined) {
          if (needsCanvasAutoLayout(payload)) {
            try {
              payload = layoutCanvasPayload(payload) as unknown as Record<string, unknown>;
            } catch {
              // Let validateCanvasPayload return structured errors below
            }
          }
          const nextSlug = typeof body.slug === "string" ? body.slug : existing.slug;
          const nextTitle = typeof body.title === "string" ? body.title : existing.title;
          const check = validateCanvasPayload(payload, {
            selfId: existing.id,
            selfSlug: nextSlug,
            markdownBody: nextMarkdown,
          });
          if (!check.valid) {
            const first = check.errors[0];
            return writeJson(c, 400, {
              error: first ? `[${first.code}] ${first.message}` : "invalid canvas payload",
              validation: check,
            });
          }
          if (hasRawPayload && typeof body.expected_version !== "number") {
            return writeJson(c, 428, {
              error: "expected_version is required when replacing canvas payload",
              code: "PRECONDITION_REQUIRED",
              current_version: existing.version,
            });
          }
          const cycle = await findCanvasNestingCycleInSpace(ctx.db, [
            { id: existing.id, slug: nextSlug, title: nextTitle, payload },
          ]);
          if (cycle) {
            return writeJson(c, 400, {
              error: `[CANVAS_NESTING_CYCLE] nested canvas cycle detected: ${cycle.join(" -> ")}`,
              cycle,
            });
          }
        } else if (isMirrorAtlasCategory(existing.category) && payload !== undefined) {
          const check = validateMirrorAtlasPayload(existing.category, payload, nextMarkdown);
          if (!check.valid) {
            const first = check.errors[0];
            return writeJson(c, 400, {
              error: first ? `[${first.code}] ${first.message}` : "invalid atlas spec",
              validation: check,
            });
          }
          if (hasRawPayload && typeof body.expected_version !== "number") {
            return writeJson(c, 428, {
              error: "expected_version is required when replacing atlas payload (or use node_patches for partial updates)",
              code: "PRECONDITION_REQUIRED",
              current_version: existing.version,
            });
          }
        }

        let nextFolderPath: string | undefined;
        if (typeof body.folder_path === "string") {
          const placement = await evaluateMirrorItemFolderPlacement(ctx.db, {
            category: existing.category,
            folderPath: body.folder_path,
          });
          nextFolderPath = placement.folderPath;
        }

        const updated = await ctx.db.updateMirrorItem(id, {
          folder_path: nextFolderPath,
          slug: typeof body.slug === "string" ? body.slug : undefined,
          title: typeof body.title === "string" ? body.title : undefined,
          subtitle: typeof body.subtitle === "string" ? body.subtitle : undefined,
          plain: typeof body.plain === "string" ? body.plain : undefined,
          aliases: parseStringArray(body.aliases),
          source_ref: typeof body.source_ref === "string" ? body.source_ref : undefined,
          status: parseOptionalStatus(typeof body.status === "string" ? body.status : undefined),
          verified_at: typeof body.verified_at === "string" ? body.verified_at : undefined,
          tags: parseStringArray(body.tags),
          parent_flow_id:
            body.parent_flow_id === undefined
              ? undefined
              : typeof body.parent_flow_id === "string"
                ? body.parent_flow_id
                : null,
          sort_order: typeof body.sort_order === "number" ? body.sort_order : undefined,
          payload,
          markdown_body: typeof body.markdown_body === "string" ? body.markdown_body : undefined,
          expected_version: typeof body.expected_version === "number" ? body.expected_version : undefined,
        });
        if (!updated) return writeError(c, 404, "mirror item not found");

        if (
          isMirrorCanvasCategory(updated.category) &&
          payload !== undefined &&
          typeof ctx.db.syncAutoMirrorLinks === "function"
        ) {
          const derived = extractDerivedLinksFromCanvasPayload(updated.payload as CanvasModulePayload);
          await ctx.db.syncAutoMirrorLinks(updated.id, derived);
        } else if (
          isMirrorAtlasCategory(updated.category) &&
          payload?.spec !== undefined &&
          typeof ctx.db.syncAutoMirrorLinks === "function"
        ) {
          const spec = (updated.payload as { spec?: FlowAtlasSpec }).spec;
          if (spec) {
            await ctx.db.syncAutoMirrorLinks(updated.id, extractDerivedLinksFromFlowSpec(spec));
          }
        }

        ctx.wakeEmbeddingWorker?.();

        return writeJson(c, 200, updated);
      } catch (err) {
        return handleMirrorError(c, err);
      }
    },

    async deleteMirrorItem(c: Context): Promise<Response> {
      if (typeof ctx.db.deleteMirrorItem !== "function") {
        return writeError(c, 501, "mirror is not supported by this store");
      }
      if (!(await isSpaceMirrorEnabled(ctx.db))) {
        return writeError(c, 403, MIRROR_DISABLED_MESSAGE);
      }
      const id = getID(c);
      if (!id) return writeError(c, 400, "id is required");
      try {
        const deleted = await ctx.db.deleteMirrorItem(id);
        if (!deleted) return writeError(c, 404, "mirror item not found");
        return writeJson(c, 200, { deleted: true, id });
      } catch (err) {
        return handleMirrorError(c, err);
      }
    },

    async batchMirrorItems(c: Context): Promise<Response> {
      if (
        typeof ctx.db.createMirrorItem !== "function" ||
        typeof ctx.db.updateMirrorItem !== "function" ||
        typeof ctx.db.deleteMirrorItem !== "function" ||
        typeof ctx.db.getMirrorItemBySlug !== "function"
      ) {
        return writeError(c, 501, "mirror is not supported by this store");
      }
      if (!(await isSpaceMirrorEnabled(ctx.db))) {
        return writeError(c, 403, MIRROR_DISABLED_MESSAGE);
      }
      const body = await readJsonBody<Record<string, unknown>>(c);
      if (!body || !Array.isArray(body.operations)) {
        return writeError(c, 400, "operations array is required");
      }
      if (body.operations.length > 100) {
        return writeError(c, 400, "at most 100 operations per batch");
      }
      const dryRun = body.dry_run === true;
      const results: Array<Record<string, unknown>> = [];

      try {
        // Pre-validate all operations before executing any mutations so partial writes never occur.
        type PreparedBatchOp =
          | {
              action: "upsert";
              category: MirrorCategoryType;
              slug: string;
              title: string;
              existing: Awaited<ReturnType<NonNullable<typeof ctx.db.getMirrorItemBySlug>>>;
              op: Record<string, unknown>;
              opPayload: Record<string, unknown> | undefined;
              validatedFolderPath: string | undefined;
            }
          | { action: "delete"; id: string };

        const preparedOps: PreparedBatchOp[] = [];
        for (const rawOp of body.operations) {
          if (!rawOp || typeof rawOp !== "object") {
            throw new MirrorValidationError("each operation must be an object");
          }
          const op = rawOp as Record<string, unknown>;
          const action = String(op.action ?? "").trim().toLowerCase();
          if (action === "upsert") {
            const category = parseOptionalCategory(String(op.category ?? ""));
            if (!category) throw new MirrorValidationError("upsert requires category");
            const slug = String(op.slug ?? "").trim();
            const title = String(op.title ?? "").trim();
            const existing = await ctx.db.getMirrorItemBySlug(category, slug);
            const hasOpPayload = op.payload !== undefined;
            const opPayload =
              op.payload && typeof op.payload === "object" && !Array.isArray(op.payload)
                ? (op.payload as Record<string, unknown>)
                : hasOpPayload
                  ? (() => {
                      throw new MirrorValidationError("payload must be an object");
                    })()
                  : undefined;
            const opMarkdown =
              typeof op.markdown_body === "string" ? op.markdown_body : (existing?.markdown_body ?? "");
            let resolvedOpPayload = opPayload;
            if (isMirrorCanvasCategory(category) && (!existing || hasOpPayload)) {
              const candidatePayload = resolvedOpPayload ?? {};
              if (needsCanvasAutoLayout(candidatePayload)) {
                try {
                  resolvedOpPayload = layoutCanvasPayload(candidatePayload) as unknown as Record<string, unknown>;
                } catch {
                  // Let validateCanvasPayload report exact error
                }
              }
              const check = validateCanvasPayload(resolvedOpPayload ?? candidatePayload, {
                selfId: existing?.id,
                selfSlug: slug,
                markdownBody: opMarkdown,
              });
              if (!check.valid) {
                const first = check.errors[0];
                throw new MirrorValidationError(
                  first
                    ? `[${first.code}] ${first.message}`
                    : `invalid canvas payload for "${slug}"`,
                );
              }
            } else if (isMirrorAtlasCategory(category) && (!existing || hasOpPayload)) {
              const check = validateMirrorAtlasPayload(category, opPayload ?? {}, opMarkdown);
              if (!check.valid) {
                const first = check.errors[0];
                throw new MirrorValidationError(
                  first
                    ? `[${first.code}] ${first.message}`
                    : `invalid ${category} diagram payload for "${slug}"`,
                );
              }
            }
            let validatedFolderPath: string | undefined;
            if (existing) {
              if (typeof op.folder_path === "string") {
                const placement = await evaluateMirrorItemFolderPlacement(ctx.db, {
                  category,
                  folderPath: op.folder_path,
                });
                validatedFolderPath = placement.folderPath;
              }
            } else {
              const placement = await evaluateMirrorItemFolderPlacement(ctx.db, {
                category,
                folderPath: typeof op.folder_path === "string" ? op.folder_path : "",
              });
              validatedFolderPath = placement.folderPath;
            }
            preparedOps.push({
              action: "upsert",
              category,
              slug,
              title,
              existing,
              op,
              opPayload: resolvedOpPayload,
              validatedFolderPath,
            });
          } else if (action === "delete") {
            const id = String(op.id ?? "").trim();
            if (!id) throw new MirrorValidationError("delete requires id");
            preparedOps.push({ action: "delete", id });
          } else {
            throw new MirrorValidationError(`unsupported batch action: "${action}"`);
          }
        }

        const canvasBatchCandidates = preparedOps
          .filter(
            (item): item is Extract<PreparedBatchOp, { action: "upsert" }> =>
              item.action === "upsert" && isMirrorCanvasCategory(item.category) && (!item.existing || item.opPayload !== undefined),
          )
          .map((item) => ({
            id: item.existing?.id,
            slug: item.slug,
            title: item.title || item.existing?.title || item.slug,
            payload: item.opPayload ?? {},
          }));
        if (canvasBatchCandidates.length > 0) {
          const cycle = await findCanvasNestingCycleInSpace(ctx.db, canvasBatchCandidates);
          if (cycle) {
            throw new MirrorValidationError(
              `[CANVAS_NESTING_CYCLE] nested canvas cycle detected: ${cycle.join(" -> ")}`,
            );
          }
        }

        for (const item of preparedOps) {
          if (item.action === "upsert") {
            const { category, slug, title, existing, op, opPayload, validatedFolderPath } = item;
            if (existing) {
              if (dryRun) {
                results.push({
                  action: "update",
                  category,
                  slug,
                  id: existing.id,
                  folder_path: validatedFolderPath ?? existing.folder_path,
                });
              } else {
                const updated = await ctx.db.updateMirrorItem(existing.id, {
                  title: title || existing.title,
                  subtitle: typeof op.subtitle === "string" ? op.subtitle : undefined,
                  folder_path: validatedFolderPath,
                  plain: typeof op.plain === "string" ? op.plain : undefined,
                  aliases: parseStringArray(op.aliases),
                  source_ref: typeof op.source_ref === "string" ? op.source_ref : undefined,
                  status: parseOptionalStatus(typeof op.status === "string" ? op.status : undefined),
                  verified_at: typeof op.verified_at === "string" ? op.verified_at : undefined,
                  tags: parseStringArray(op.tags),
                  payload: opPayload,
                  markdown_body: typeof op.markdown_body === "string" ? op.markdown_body : undefined,
                });
                if (
                  updated &&
                  isMirrorCanvasCategory(updated.category) &&
                  opPayload !== undefined &&
                  typeof ctx.db.syncAutoMirrorLinks === "function"
                ) {
                  await ctx.db.syncAutoMirrorLinks(
                    updated.id,
                    extractDerivedLinksFromCanvasPayload(updated.payload as CanvasModulePayload),
                  );
                } else if (
                  updated &&
                  isMirrorAtlasCategory(updated.category) &&
                  opPayload?.spec !== undefined &&
                  typeof ctx.db.syncAutoMirrorLinks === "function"
                ) {
                  const spec = (updated.payload as { spec?: FlowAtlasSpec }).spec;
                  if (spec) {
                    await ctx.db.syncAutoMirrorLinks(updated.id, extractDerivedLinksFromFlowSpec(spec));
                  }
                }
                results.push({ action: "update", category, slug, id: updated?.id ?? existing.id });
              }
            } else {
              if (dryRun) {
                results.push({ action: "create", category, slug, folder_path: validatedFolderPath ?? "" });
              } else {
                const created = await ctx.db.createMirrorItem({
                  category,
                  folder_path: validatedFolderPath ?? "",
                  slug,
                  title,
                  subtitle: typeof op.subtitle === "string" ? op.subtitle : "",
                  plain: typeof op.plain === "string" ? op.plain : "",
                  aliases: parseStringArray(op.aliases) ?? [],
                  source_ref: typeof op.source_ref === "string" ? op.source_ref : "",
                  status: parseOptionalStatus(typeof op.status === "string" ? op.status : undefined) ?? "draft",
                  verified_at: typeof op.verified_at === "string" ? op.verified_at : "",
                  tags: parseStringArray(op.tags) ?? [],
                  payload: opPayload ?? {},
                  markdown_body: typeof op.markdown_body === "string" ? op.markdown_body : "",
                });
                if (
                  isMirrorCanvasCategory(created.category) &&
                  typeof ctx.db.syncAutoMirrorLinks === "function"
                ) {
                  await ctx.db.syncAutoMirrorLinks(
                    created.id,
                    extractDerivedLinksFromCanvasPayload(created.payload as CanvasModulePayload),
                  );
                } else if (
                  isMirrorAtlasCategory(created.category) &&
                  typeof ctx.db.syncAutoMirrorLinks === "function"
                ) {
                  const spec = (created.payload as { spec?: FlowAtlasSpec }).spec;
                  if (spec) {
                    await ctx.db.syncAutoMirrorLinks(created.id, extractDerivedLinksFromFlowSpec(spec));
                  }
                }
                results.push({ action: "create", category, slug, id: created.id });
              }
            }
          } else {
            if (dryRun) {
              results.push({ action: "delete", id: item.id });
            } else {
              const deleted = await ctx.db.deleteMirrorItem(item.id);
              results.push({ action: "delete", id: item.id, deleted });
            }
          }
        }
        if (!dryRun && results.length > 0) {
          ctx.wakeEmbeddingWorker?.();
        }
        return writeJson(c, 200, { dry_run: dryRun, results });
      } catch (err) {
        return handleMirrorError(c, err);
      }
    },

    async listMirrorReferences(c: Context): Promise<Response> {
      if (typeof ctx.db.listMirrorLinks !== "function") {
        return writeError(c, 501, "mirror is not supported by this store");
      }
      const id = getID(c);
      if (!id) return writeError(c, 400, "id is required");
      try {
        const refs = await ctx.db.listMirrorLinks(id);
        return writeJson(c, 200, refs);
      } catch (err) {
        return handleMirrorError(c, err);
      }
    },

    async createMirrorLink(c: Context): Promise<Response> {
      if (typeof ctx.db.createMirrorLink !== "function") {
        return writeError(c, 501, "mirror is not supported by this store");
      }
      if (!(await isSpaceMirrorEnabled(ctx.db))) {
        return writeError(c, 403, MIRROR_DISABLED_MESSAGE);
      }
      const sourceId = getID(c);
      if (!sourceId) return writeError(c, 400, "id is required");
      const body = await readJsonBody<Record<string, unknown>>(c);
      if (!body) return writeError(c, 400, "invalid request body");
      try {
        const targetType = String(body.target_type ?? "mirror_item") as MirrorLinkTargetType;
        if (!VALID_LINK_TARGETS.has(targetType)) {
          throw new MirrorValidationError("target_type must be mirror_item, wiki_document, or archive_file");
        }
        const targetId = typeof body.target_id === "string" ? body.target_id.trim() : "";
        if (!targetId) {
          throw new MirrorValidationError("target_id is required");
        }
        if (typeof ctx.db.getMirrorItem === "function") {
          const src = await ctx.db.getMirrorItem(sourceId);
          if (!src || src.deleted_at) {
            return writeError(c, 404, `source mirror item not found: ${sourceId}`);
          }
        }
        if (targetType === "mirror_item" && typeof ctx.db.getMirrorItem === "function") {
          const target = await ctx.db.getMirrorItem(targetId);
          if (!target || target.deleted_at) {
            return writeError(c, 404, `target mirror item not found: ${targetId}`);
          }
        } else if (targetType === "wiki_document" && typeof ctx.db.getDocument === "function") {
          const target = await ctx.db.getDocument(targetId);
          if (!target || target.deleted_at) {
            return writeError(c, 404, `target wiki document not found: ${targetId}`);
          }
        } else if (targetType === "archive_file" && typeof ctx.db.getArchiveFile === "function") {
          const target = await ctx.db.getArchiveFile(targetId);
          if (!target || target.deleted_at) {
            return writeError(c, 404, `target archive file not found: ${targetId}`);
          }
        }
        const relation = typeof body.relation === "string" ? body.relation : "references";
        const meta =
          body.meta && typeof body.meta === "object" && !Array.isArray(body.meta)
            ? (body.meta as Record<string, unknown>)
            : {};
        const link = await ctx.db.createMirrorLink({
          source_item_id: sourceId,
          target_type: targetType,
          target_id: targetId,
          relation,
          meta,
        });
        return writeJson(c, 201, link);
      } catch (err) {
        return handleMirrorError(c, err);
      }
    },

    async deleteMirrorLink(c: Context): Promise<Response> {
      if (typeof ctx.db.deleteMirrorLink !== "function") {
        return writeError(c, 501, "mirror is not supported by this store");
      }
      if (!(await isSpaceMirrorEnabled(ctx.db))) {
        return writeError(c, 403, MIRROR_DISABLED_MESSAGE);
      }
      const linkId = getID(c, "linkId");
      if (!linkId) return writeError(c, 400, "linkId is required");
      try {
        const deleted = await ctx.db.deleteMirrorLink(linkId);
        if (!deleted) return writeError(c, 404, "mirror link not found");
        return writeJson(c, 200, { deleted: true, id: linkId });
      } catch (err) {
        return handleMirrorError(c, err);
      }
    },

    async layoutMirrorFlow(c: Context): Promise<Response> {
      const body = await readJsonBody<Record<string, unknown>>(c);
      if (!body) return writeError(c, 400, "invalid request body");
      const rawCat = typeof body.category === "string" ? body.category.trim().toLowerCase() : "";
      let category: MirrorAtlasCategory | undefined;
      if (rawCat) {
        if (rawCat !== "architecture" && rawCat !== "flows") {
          return writeError(c, 400, 'category must be "architecture" or "flows"');
        }
        category = rawCat;
      }
      const force = body.force === true || body.force_layout === true;
      const rawSpec = body.spec !== undefined ? body.spec : body;
      try {
        const layoutApplied = force || needsAutoLayout(rawSpec);
        const laidOut = layoutAtlasSpec(rawSpec, { force });
        const validation = validateFlowAtlasSpec(laidOut, { category });
        return writeJson(c, 200, {
          spec: laidOut,
          layout_applied: layoutApplied,
          diagram_type: validation.diagramType,
          validation,
        });
      } catch (err) {
        const validation = validateFlowAtlasSpec(rawSpec, { category });
        return writeJson(c, 400, {
          error: errorMessage(err),
          validation,
        });
      }
    },

    async validateMirrorFlow(c: Context): Promise<Response> {
      const body = await readJsonBody<Record<string, unknown>>(c);
      if (!body) return writeError(c, 400, "invalid request body");
      const rawCat = typeof body.category === "string" ? body.category.trim().toLowerCase() : "";
      let category: MirrorAtlasCategory | undefined;
      if (rawCat) {
        if (rawCat !== "architecture" && rawCat !== "flows") {
          return writeError(c, 400, 'category must be "architecture" or "flows"');
        }
        category = rawCat;
      }
      const markdownBody = typeof body.markdown_body === "string" ? body.markdown_body : undefined;
      const spec = body.spec !== undefined ? body.spec : body;
      const forceLayout = body.force_layout === true;
      const autoLayout = forceLayout || (body.auto_layout !== false && needsAutoLayout(spec));
      const validation = validateFlowAtlasSpec(spec, {
        category,
        markdownBody,
        autoLayout,
        forceLayout,
      });
      return writeJson(c, 200, validation);
    },

    async importMirrorFlowSpec(c: Context): Promise<Response> {
      if (
        typeof ctx.db.getMirrorItemBySlug !== "function" ||
        typeof ctx.db.createMirrorItem !== "function" ||
        typeof ctx.db.updateMirrorItem !== "function" ||
        typeof ctx.db.syncAutoMirrorLinks !== "function" ||
        typeof ctx.db.createMirrorFolder !== "function"
      ) {
        return writeError(c, 501, "mirror is not supported by this store");
      }
      if (!(await isSpaceMirrorEnabled(ctx.db))) {
        return writeError(c, 403, MIRROR_DISABLED_MESSAGE);
      }
      const body = await readJsonBody<Record<string, unknown>>(c);
      if (!body) return writeError(c, 400, "invalid request body");
      try {
        const rawArchiveFileId =
          typeof body.archive_file_id === "string" ? body.archive_file_id.trim() : "";
        const autoArchive = body.auto_archive === true;
        if (rawArchiveFileId && typeof ctx.db.getArchiveFile === "function") {
          const existingArchive = await ctx.db.getArchiveFile(rawArchiveFileId);
          if (!existingArchive || existingArchive.deleted_at) {
            return writeError(c, 404, `archive file not found: ${rawArchiveFileId}`);
          }
        }

        const importStore = {
          spaceId: ctx.db.spaceId,
          getConfig: typeof ctx.db.getConfig === "function" ? ctx.db.getConfig.bind(ctx.db) : undefined,
          getSpace: typeof ctx.db.getSpace === "function" ? ctx.db.getSpace.bind(ctx.db) : undefined,
          listMirrorFolders:
            typeof ctx.db.listMirrorFolders === "function" ? ctx.db.listMirrorFolders.bind(ctx.db) : undefined,
          getMirrorItemBySlug: ctx.db.getMirrorItemBySlug.bind(ctx.db),
          createMirrorItem: ctx.db.createMirrorItem.bind(ctx.db),
          updateMirrorItem: ctx.db.updateMirrorItem.bind(ctx.db),
          syncAutoMirrorLinks: ctx.db.syncAutoMirrorLinks.bind(ctx.db),
          createMirrorFolder: ctx.db.createMirrorFolder.bind(ctx.db),
          createMirrorLink:
            typeof ctx.db.createMirrorLink === "function" ? ctx.db.createMirrorLink.bind(ctx.db) : undefined,
          listMirrorLinks:
            typeof ctx.db.listMirrorLinks === "function" ? ctx.db.listMirrorLinks.bind(ctx.db) : undefined,
          getDocument: typeof ctx.db.getDocument === "function" ? ctx.db.getDocument.bind(ctx.db) : undefined,
          getDocumentByRelativePath:
            typeof ctx.db.getDocumentByRelativePath === "function"
              ? ctx.db.getDocumentByRelativePath.bind(ctx.db)
              : undefined,
        };

        const parseImportOptions = (
          entry: Record<string, unknown>,
          defaults?: Record<string, unknown>,
        ): FlowImportOptions => {
          const pick = (key: string) => (entry[key] !== undefined ? entry[key] : defaults?.[key]);
          const rawStrategy = String(pick("conflict_strategy") ?? "reuse") as FlowImportConflictStrategy;
          if (!VALID_CONFLICT_STRATEGIES.has(rawStrategy)) {
            throw new MirrorValidationError("conflict_strategy must be reuse, update, or skip");
          }
          const rawCatVal = pick("target_category");
          const rawTargetCategory =
            typeof rawCatVal === "string" ? rawCatVal.trim().toLowerCase() : "flows";
          if (rawTargetCategory !== "flows" && rawTargetCategory !== "architecture") {
            throw new MirrorValidationError('target_category must be "flows" or "architecture"');
          }
          const parentFlowIdVal = entry.parent_flow_id;
          const entryArchiveFileId =
            typeof pick("archive_file_id") === "string" ? String(pick("archive_file_id")).trim() : "";
          return {
            spec: entry.spec,
            target_category: rawTargetCategory,
            slug: typeof entry.slug === "string" ? entry.slug : undefined,
            title: typeof entry.title === "string" ? entry.title : undefined,
            subtitle: typeof entry.subtitle === "string" ? entry.subtitle : undefined,
            plain: typeof entry.plain === "string" ? entry.plain : undefined,
            folder_path: typeof pick("folder_path") === "string" ? String(pick("folder_path")) : "",
            asset_folder_path:
              typeof pick("asset_folder_path") === "string" ? String(pick("asset_folder_path")) : undefined,
            asset_folders: parseStringRecord(pick("asset_folders")),
            parent_flow_id:
              parentFlowIdVal === undefined
                ? undefined
                : typeof parentFlowIdVal === "string"
                  ? parentFlowIdVal
                  : null,
            parent_flow_slug:
              typeof entry.parent_flow_slug === "string" ? entry.parent_flow_slug : undefined,
            status:
              parseOptionalStatus(typeof pick("status") === "string" ? String(pick("status")) : undefined) ??
              "verified",
            verified_at: typeof pick("verified_at") === "string" ? String(pick("verified_at")) : "",
            tags: parseStringArray(pick("tags")) ?? [],
            extract_assets: pick("extract_assets") !== false,
            conflict_strategy: rawStrategy,
            dry_run: pick("dry_run") === true,
            archive_file_id: entryArchiveFileId || undefined,
            auto_layout: pick("auto_layout") !== false,
            force_layout: pick("force_layout") === true,
            documented_by:
              typeof entry.documented_by === "string"
                ? [entry.documented_by]
                : parseStringArray(entry.documented_by),
          };
        };

        if (Array.isArray(body.flows)) {
          if (body.flows.length === 0 || body.flows.length > 50) {
            throw new MirrorValidationError("flows must contain between 1 and 50 items");
          }
          const batchOptions: FlowImportOptions[] = body.flows.map((rawEntry) => {
            if (!rawEntry || typeof rawEntry !== "object" || Array.isArray(rawEntry)) {
              throw new MirrorValidationError("each entry in flows must be an object");
            }
            return parseImportOptions(rawEntry as Record<string, unknown>, body);
          });
          const batchResult = await importFlowAtlasSpecBatch(importStore, batchOptions);
          if (!batchResult.valid) {
            return writeJson(c, 400, batchResult);
          }
          if (!batchResult.dry_run) {
            ctx.wakeEmbeddingWorker?.();
            for (const itemRes of batchResult.items) {
              if (itemRes.flow_item) {
                record(ctx.db, {
                  level: "info",
                  category: "system",
                  action: "mirror_flow_imported",
                  message: `导入蓝图图谱 [${itemRes.flow_item.category}] ${itemRes.flow_item.title}（新建 ${itemRes.summary.created} / 复用 ${itemRes.summary.reused} / 更新 ${itemRes.summary.updated}）`,
                  resourceType: "mirror_item",
                  resourceId: itemRes.flow_item.id,
                  source: "api",
                });
              }
            }
          }
          return writeJson(c, batchResult.dry_run ? 200 : 201, batchResult);
        }

        const singleOptions = parseImportOptions(body);
        const targetCategory: MirrorAtlasCategory = singleOptions.target_category ?? "flows";
        const result = await importFlowAtlasSpec(importStore, singleOptions);
        if (!result.validation.valid) {
          return writeJson(c, 400, result);
        }
        let resolvedArchiveFileId = result.archive_file_id ?? (rawArchiveFileId || undefined);
        if (!result.dry_run) {
          if (
            !resolvedArchiveFileId &&
            autoArchive &&
            result.flow_item &&
            typeof ctx.db.createArchiveFile === "function"
          ) {
            const folderPath = `blueprint/${targetCategory}`;
            const specFilename = `${result.flow_item.slug}.spec.json`;
            if (typeof ctx.db.createArchiveFolder === "function") {
              await ctx.db
                .createArchiveFolder({
                  path: "blueprint",
                  display_name: "系统蓝图",
                  description: "系统蓝图导入留档（架构图谱与流程图谱原始规格文件）",
                  sync_policy: "ignore",
                })
                .catch(() => undefined);
              await ctx.db
                .createArchiveFolder({
                  path: folderPath,
                  display_name: targetCategory === "architecture" ? "架构图谱规格" : "流程图谱规格",
                  description:
                    targetCategory === "architecture"
                      ? "导入的架构图谱 spec.json 原始规格留档"
                      : "导入的流程图谱 flow-spec.json 原始规格留档",
                  sync_policy: "ignore",
                })
                .catch(() => undefined);
            }
            const archiveSvc = new ArchiveStorageService(ctx.db, ctx.workspace);
            const specBytes = new Uint8Array(Buffer.from(JSON.stringify(body.spec, null, 2), "utf8"));
            const archived = await archiveSvc.storeNewFile({
              folderPath,
              filename: specFilename,
              title: `${result.flow_item.title} (${targetCategory} spec)`,
              bytes: specBytes,
              mediaType: "application/json",
              origin: "upload",
              sourceRef: `mirror:${targetCategory}/${result.flow_item.slug}`,
              tags: ["blueprint", targetCategory],
              syncPolicy: "ignore",
              overwrite: true,
              autoRename: false,
            });
            resolvedArchiveFileId = archived.id;
            if (typeof ctx.db.createMirrorLink === "function") {
              await ctx.db.createMirrorLink({
                source_item_id: result.flow_item.id,
                target_type: "archive_file",
                target_id: archived.id,
                relation: "sourced_from",
                meta: { source: "flow_import", auto_archived: true },
              });
            }
          }
          ctx.wakeEmbeddingWorker?.();
          if (result.flow_item) {
            record(ctx.db, {
              level: "info",
              category: "system",
              action: "mirror_flow_imported",
              message: `导入蓝图图谱 [${result.flow_item.category}] ${result.flow_item.title}（新建 ${result.summary.created} / 复用 ${result.summary.reused} / 更新 ${result.summary.updated}）`,
              resourceType: "mirror_item",
              resourceId: result.flow_item.id,
              source: "api",
            });
          }
        }
        return writeJson(c, result.dry_run ? 200 : 201, {
          ...result,
          ...(resolvedArchiveFileId ? { archive_file_id: resolvedArchiveFileId } : {}),
        });
      } catch (err) {
        return handleMirrorError(c, err);
      }
    },

    async layoutMirrorCanvas(c: Context): Promise<Response> {
      const body = await readJsonBody<Record<string, unknown>>(c);
      if (!body) return writeError(c, 400, "invalid request body");
      const force = body.force === true || body.force_layout === true;
      const rawPayload = body.payload !== undefined ? body.payload : body;
      const selfId = typeof body.self_id === "string" ? body.self_id : undefined;
      const selfSlug = typeof body.self_slug === "string" ? body.self_slug : undefined;
      try {
        const layoutApplied = force || needsCanvasAutoLayout(rawPayload);
        const laidOut = layoutCanvasPayload(rawPayload, { force });
        const validation = validateCanvasPayload(laidOut, { selfId, selfSlug });
        return writeJson(c, 200, {
          payload: laidOut,
          layout_applied: layoutApplied,
          validation,
        });
      } catch (err) {
        const validation = validateCanvasPayload(rawPayload, { selfId, selfSlug, allowMissingCoords: true });
        return writeJson(c, 400, {
          error: errorMessage(err),
          validation,
        });
      }
    },

    async importMirrorCanvas(c: Context): Promise<Response> {
      if (
        typeof ctx.db.getMirrorItemBySlug !== "function" ||
        typeof ctx.db.createMirrorItem !== "function" ||
        typeof ctx.db.updateMirrorItem !== "function" ||
        typeof ctx.db.syncAutoMirrorLinks !== "function"
      ) {
        return writeError(c, 501, "mirror is not supported by this store");
      }
      if (!(await isSpaceMirrorEnabled(ctx.db))) {
        return writeError(c, 403, MIRROR_DISABLED_MESSAGE);
      }
      const body = await readJsonBody<Record<string, unknown>>(c);
      if (!body || !Array.isArray(body.modules)) {
        return writeError(c, 400, "modules array is required");
      }
      try {
        const rawStrategy = String(body.conflict_strategy ?? "update") as CanvasImportConflictStrategy;
        if (!VALID_CONFLICT_STRATEGIES.has(rawStrategy)) {
          throw new MirrorValidationError("conflict_strategy must be update, reuse, or skip");
        }
        const modules: CanvasImportModuleInput[] = body.modules.map((rawEntry) => {
          if (!rawEntry || typeof rawEntry !== "object" || Array.isArray(rawEntry)) {
            throw new MirrorValidationError("each entry in modules must be an object");
          }
          const entry = rawEntry as Record<string, unknown>;
          return {
            slug: typeof entry.slug === "string" ? entry.slug : undefined,
            title: typeof entry.title === "string" ? entry.title : "",
            subtitle: typeof entry.subtitle === "string" ? entry.subtitle : undefined,
            plain: typeof entry.plain === "string" ? entry.plain : undefined,
            aliases: parseStringArray(entry.aliases),
            source_ref: typeof entry.source_ref === "string" ? entry.source_ref : undefined,
            folder_path: typeof entry.folder_path === "string" ? entry.folder_path : undefined,
            status: parseOptionalStatus(typeof entry.status === "string" ? entry.status : undefined),
            verified_at: typeof entry.verified_at === "string" ? entry.verified_at : undefined,
            tags: parseStringArray(entry.tags),
            sort_order: typeof entry.sort_order === "number" ? entry.sort_order : undefined,
            markdown_body: typeof entry.markdown_body === "string" ? entry.markdown_body : undefined,
            payload:
              entry.payload && typeof entry.payload === "object" && !Array.isArray(entry.payload)
                ? (entry.payload as Record<string, unknown>)
                : {},
          };
        });

        const result = await importCanvasModules(
          {
            spaceId: ctx.db.spaceId,
            getConfig: typeof ctx.db.getConfig === "function" ? ctx.db.getConfig.bind(ctx.db) : undefined,
            getSpace: typeof ctx.db.getSpace === "function" ? ctx.db.getSpace.bind(ctx.db) : undefined,
            listMirrorFolders:
              typeof ctx.db.listMirrorFolders === "function" ? ctx.db.listMirrorFolders.bind(ctx.db) : undefined,
            listMirrorItems:
              typeof ctx.db.listMirrorItems === "function" ? ctx.db.listMirrorItems.bind(ctx.db) : undefined,
            batchGetMirrorItems:
              typeof ctx.db.batchGetMirrorItems === "function" ? ctx.db.batchGetMirrorItems.bind(ctx.db) : undefined,
            getMirrorItem:
              typeof ctx.db.getMirrorItem === "function" ? ctx.db.getMirrorItem.bind(ctx.db) : undefined,
            getMirrorItemBySlug: ctx.db.getMirrorItemBySlug.bind(ctx.db),
            createMirrorItem: ctx.db.createMirrorItem.bind(ctx.db),
            updateMirrorItem: ctx.db.updateMirrorItem.bind(ctx.db),
            syncAutoMirrorLinks: ctx.db.syncAutoMirrorLinks.bind(ctx.db),
            getDocumentByRelativePath:
              typeof ctx.db.getDocumentByRelativePath === "function"
                ? ctx.db.getDocumentByRelativePath.bind(ctx.db)
                : undefined,
          },
          {
            modules,
            folder_path: typeof body.folder_path === "string" ? body.folder_path : "",
            status: parseOptionalStatus(typeof body.status === "string" ? body.status : undefined) ?? "verified",
            verified_at: typeof body.verified_at === "string" ? body.verified_at : "",
            tags: parseStringArray(body.tags) ?? [],
            conflict_strategy: rawStrategy,
            dry_run: body.dry_run === true,
            auto_layout: body.auto_layout !== false,
            force_layout: body.force_layout === true,
          },
        );
        if (!result.valid) {
          return writeJson(c, 400, result);
        }
        if (!result.dry_run) {
          ctx.wakeEmbeddingWorker?.();
          record(ctx.db, {
            level: "info",
            category: "system",
            action: "mirror_canvas_imported",
            message: `批量导入蓝图自由画布模块 ${result.summary.total} 个（新建 ${result.summary.created} / 更新 ${result.summary.updated} / 复用 ${result.summary.reused}）`,
            resourceType: "mirror_item",
            resourceId: result.items[0]?.id ?? "",
            source: "api",
          });
        }
        return writeJson(c, result.dry_run ? 200 : 201, result);
      } catch (err) {
        return handleMirrorError(c, err);
      }
    },

    async searchMirror(c: Context): Promise<Response> {
      if (typeof ctx.db.searchMirrorItems !== "function") {
        return writeError(c, 501, "mirror is not supported by this store");
      }
      try {
        const query = c.req.query("q") ?? "";
        const category = parseOptionalCategory(c.req.query("category"));
        const status = parseOptionalStatus(c.req.query("status"));
        const folder = (c.req.query("folder") ?? "").trim() || undefined;
        const tag = (c.req.query("tag") ?? "").trim();
        const limit = parseQueryInt(c, "limit", 30);
        const mode = normalizeSearchMode(c.req.query("mode") ?? "hybrid");
        const detailed = await hybridMirrorSearchDetailed(
          ctx,
          query,
          limit,
          {
            category,
            status,
            folder,
            tags: tag ? [tag] : undefined,
          },
          mode,
        );
        return writeJson(c, 200, {
          query,
          mode,
          effective_mode: detailed.effectiveMode,
          ...(detailed.degradedReason ? { degraded_reason: detailed.degradedReason } : {}),
          results: detailed.results,
          total: detailed.results.length,
        });
      } catch (err) {
        return handleMirrorError(c, err);
      }
    },
  };
}
