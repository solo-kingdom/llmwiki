import {
  MIRROR_CATEGORY_KEYS,
  MIRROR_DISABLED_MESSAGE,
  collectFlowSpecRefIds,
  evaluateMirrorItemFolderPlacement,
  extractDerivedLinksFromCanvasPayload,
  extractDerivedLinksFromFlowSpec,
  findCanvasNestingCycleInSpace,
  hydrateCanvasItem,
  hydrateFlowSpec,
  importCanvasModules,
  importFlowAtlasSpec,
  isMirrorAtlasCategory,
  isMirrorCanvasCategory,
  isSpaceMirrorEnabled,
  layoutAtlasSpec,
  layoutCanvasPayload,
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
  type MirrorAtlasCategory,
} from "../mirror/index.js";
import type { ApiContext } from "../api/context.js";
import { hybridMirrorSearchDetailed, normalizeSearchMode } from "../api/search.js";
import type { Store } from "../store/interfaces.js";
import type { MirrorLinkTargetType, SpaceRole } from "../store/types.js";
import { resolveMcpSpace } from "./tools.js";
import type { McpCallContext, Tool, ToolHandler } from "./types.js";

const READONLY_MIRROR_TOOLS = new Set([
  "mirror_tree",
  "mirror_read",
  "mirror_search",
  "mirror_references",
  "mirror_layout_spec",
  "mirror_layout_canvas",
]);

export function registerMirrorTools(
  register: (tool: Tool, handler: ToolHandler) => void,
  rootDb: Store,
  wakeEmbeddingWorker?: ((options?: { resetBackoff?: boolean }) => void) | null,
): void {
  const reg = (
    tool: Tool,
    fn: (args: Record<string, unknown>, db: Store) => Promise<string>,
  ) => {
    const props = (tool.inputSchema.properties ?? {}) as Record<string, unknown>;
    const scopedTool: Tool = {
      ...tool,
      inputSchema: {
        ...tool.inputSchema,
        properties: {
          space: { type: "string", description: "Optional target space ID (1 Space = 1 Mirror)" },
          ...props,
        },
      },
    };
    const requiredRole: SpaceRole = READONLY_MIRROR_TOOLS.has(tool.name) ? "r" : "rw";
    register(scopedTool, async (args: Record<string, unknown>, callCtx?: McpCallContext) => {
      const resolved = resolveMcpSpace(rootDb, args, callCtx, requiredRole);
      if (resolved.error) return resolved.error;
      if (!READONLY_MIRROR_TOOLS.has(tool.name) && !(await isSpaceMirrorEnabled(resolved.db))) {
        return JSON.stringify({ error: MIRROR_DISABLED_MESSAGE }, null, 2);
      }
      try {
        return await fn(args, resolved.db);
      } catch (err) {
        return `Error: ${err instanceof Error ? err.message : String(err)}`;
      }
    });
  };

  reg(
    {
      name: "mirror_tree",
      description:
        "Return the Mirror digital-twin overview and directory tree (8 fixed categories: 1 Free Canvas module dimension [canvas] + 2 Flow Atlas categories [architecture, flows] + 5 structured registries [entities, enums, configs, data, interfaces]).",
      inputSchema: {
        type: "object",
        properties: {
          category: {
            type: "string",
            enum: [...MIRROR_CATEGORY_KEYS],
            description: "Optional filter to a single fixed category",
          },
        },
      },
    },
    async (args, db) => {
      if (typeof db.getMirrorTree !== "function") return "Error: mirror not supported";
      const tree = await db.getMirrorTree();
      const cat = typeof args.category === "string" && args.category.trim()
        ? parseMirrorCategory(args.category)
        : undefined;
      const folders = cat ? tree.folders.filter((f) => f.category === cat) : tree.folders;
      const items = cat ? tree.items.filter((i) => i.category === cat) : tree.items;
      return JSON.stringify({ space_id: tree.space_id, folders, items }, null, 2);
    },
  );

  reg(
    {
      name: "mirror_read",
      description:
        "Read a Mirror item by id or by (category + slug). For canvas, set resolve=true (and optional depth=1..4) to recursively hydrate referenced/nested modules, registries, wiki docs, and used_by backlinks. For architecture/flows, set resolve=true to hydrate referenced entities/enums/configs and drill-down breadcrumbs.",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string", description: "Mirror item ID" },
          category: { type: "string", enum: [...MIRROR_CATEGORY_KEYS] },
          slug: { type: "string", description: "Item slug within category" },
          resolve: { type: "boolean", description: "Hydrate references, nested canvas modules, and breadcrumbs" },
          depth: { type: "number", description: "Recursive hydration depth for canvas items (1-4, default 2)" },
        },
      },
    },
    async (args, db) => {
      if (typeof db.getMirrorItem !== "function" || typeof db.getMirrorItemBySlug !== "function") {
        return "Error: mirror not supported";
      }
      const id = typeof args.id === "string" ? args.id.trim() : "";
      const item = id
        ? await db.getMirrorItem(id)
        : typeof args.category === "string" && typeof args.slug === "string"
          ? await db.getMirrorItemBySlug(parseMirrorCategory(args.category), args.slug)
          : null;
      if (!item) return "Error: mirror item not found";
      if (args.resolve !== true) return JSON.stringify(item, null, 2);

      const references = typeof db.listMirrorLinks === "function" ? await db.listMirrorLinks(item.id) : { outgoing: [], incoming: [] };
      let hydrated: unknown;
      let canvasHydrated: unknown;
      let breadcrumbs: unknown;
      if (isMirrorCanvasCategory(item.category)) {
        const depth = typeof args.depth === "number" ? args.depth : 2;
        canvasHydrated = await hydrateCanvasItem(item, db, { depth, references });
      } else if (isMirrorAtlasCategory(item.category)) {
        const spec = (item.payload as { spec?: FlowAtlasSpec }).spec;
        if (spec && typeof db.batchGetMirrorItems === "function") {
          const refIds = collectFlowSpecRefIds(spec);
          const refItems = refIds.length > 0 ? await db.batchGetMirrorItems(refIds) : [];
          hydrated = hydrateFlowSpec(spec, new Map(refItems.map((r) => [r.id, r])));
        }
        if (typeof db.getMirrorFlowBreadcrumbs === "function") {
          breadcrumbs = await db.getMirrorFlowBreadcrumbs(item.id);
        }
      }
      return JSON.stringify(
        {
          ...item,
          references,
          ...(hydrated ? { hydrated } : {}),
          ...(canvasHydrated ? { canvas_hydrated: canvasHydrated } : {}),
          ...(breadcrumbs ? { breadcrumbs } : {}),
        },
        null,
        2,
      );
    },
  );

  reg(
    {
      name: "mirror_search",
      description: "Search across Mirror digital-twin items with hybrid/keyword/semantic mode and optional category, status, folder, or tag filters.",
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string", description: "Search keyword or natural language query" },
          mode: { type: "string", enum: ["hybrid", "keyword", "semantic"], description: "Search mode (default hybrid)" },
          category: { type: "string", enum: [...MIRROR_CATEGORY_KEYS] },
          status: { type: "string", enum: ["draft", "verified", "deprecated"] },
          folder: { type: "string" },
          tag: { type: "string" },
          limit: { type: "number" },
        },
      },
    },
    async (args, db) => {
      if (typeof db.searchMirrorItems !== "function") return "Error: mirror not supported";
      const mode = normalizeSearchMode(typeof args.mode === "string" ? args.mode : "hybrid");
      const detailed = await hybridMirrorSearchDetailed(
        { db, globalDb: rootDb } as ApiContext,
        String(args.query ?? ""),
        typeof args.limit === "number" ? args.limit : 20,
        {
          category: typeof args.category === "string" && args.category.trim() ? parseMirrorCategory(args.category) : undefined,
          status: typeof args.status === "string" && args.status.trim() ? (args.status as "draft" | "verified" | "deprecated") : undefined,
          folder: typeof args.folder === "string" ? args.folder : undefined,
          tags: typeof args.tag === "string" && args.tag.trim() ? [args.tag.trim()] : undefined,
        },
        mode,
        db,
      );
      return JSON.stringify(
        {
          total: detailed.results.length,
          effective_mode: detailed.effectiveMode,
          ...(detailed.degradedReason ? { degraded_reason: detailed.degradedReason } : {}),
          results: detailed.results,
        },
        null,
        2,
      );
    },
  );

  reg(
    {
      name: "mirror_references",
      description: "List outgoing links and incoming backlinks (referencing flows, nodes, Wiki pages, archives) for a Mirror item.",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string", description: "Mirror item ID" },
        },
        required: ["id"],
      },
    },
    async (args, db) => {
      if (typeof db.listMirrorLinks !== "function") return "Error: mirror not supported";
      const refs = await db.listMirrorLinks(String(args.id ?? ""));
      return JSON.stringify(refs, null, 2);
    },
  );

  reg(
    {
      name: "mirror_upsert",
      description:
        "Create or update a Mirror item (by id or category+slug). Prefer mirror_import_flow_spec for creating architecture/flows atlases. Before writing to the 5 structured registries (entities/enums/configs/data/interfaces), call mirror_tree (and space_rules) first and pass a registered folder_path (required under enforce policy; create missing folders via mirror_folder with Chinese display_name and description first). Before writing to architecture, confirm the content truly requires an architecture diagram (multi-component topology, layers, boundaries, or dependencies): single-service cards, prose architecture docs/ADRs, or empty shells are rejected and belong in Wiki (linked via mirror_link) or a structured registry.",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string", description: "Existing item ID to update (optional)" },
          category: { type: "string", enum: [...MIRROR_CATEGORY_KEYS] },
          slug: { type: "string" },
          title: { type: "string" },
          subtitle: { type: "string" },
          folder_path: {
            type: "string",
            description:
              "Registered subfolder path under category (e.g. 'trade'). Required for entities/enums/configs/data/interfaces under enforce policy; inspect existing folders with mirror_tree first.",
          },
          plain: { type: "string", description: "Plain-language 1-3 sentence explanation" },
          aliases: { type: "array", items: { type: "string" } },
          source_ref: { type: "string", description: "Source code / table / config location" },
          status: { type: "string", enum: ["draft", "verified", "deprecated"] },
          verified_at: { type: "string", description: "YYYY-MM-DD" },
          tags: { type: "array", items: { type: "string" } },
          parent_flow_id: { type: "string", description: "Parent flow item ID for hierarchical flows" },
          payload: { type: "object", description: "Category-specific structured payload" },
          markdown_body: { type: "string" },
          expected_version: { type: "number" },
        },
        required: ["category", "slug", "title"],
      },
    },
    async (args, db) => {
      if (
        typeof db.createMirrorItem !== "function" ||
        typeof db.updateMirrorItem !== "function" ||
        typeof db.getMirrorItemBySlug !== "function"
      ) {
        return "Error: mirror not supported";
      }
      const category = parseMirrorCategory(String(args.category ?? ""));
      const slug = String(args.slug ?? "");
      const title = String(args.title ?? "");
      const hasPayload = args.payload !== undefined;
      let payload = (args.payload && typeof args.payload === "object" && !Array.isArray(args.payload)
        ? args.payload
        : {}) as Record<string, unknown>;

      const id = typeof args.id === "string" && args.id.trim() ? args.id.trim() : "";
      const existing = id ? await db.getMirrorItem?.(id) : await db.getMirrorItemBySlug(category, slug);
      const effectiveMarkdown =
        typeof args.markdown_body === "string" ? args.markdown_body : (existing?.markdown_body ?? "");

      if (isMirrorCanvasCategory(category) && (!existing || hasPayload)) {
        if (needsCanvasAutoLayout(payload)) {
          try {
            payload = layoutCanvasPayload(payload) as unknown as Record<string, unknown>;
          } catch {
            // fall through to structured validation
          }
        }
        const check = validateCanvasPayload(payload, {
          selfId: existing?.id,
          selfSlug: slug,
          markdownBody: effectiveMarkdown,
        });
        if (!check.valid) {
          const first = check.errors[0];
          return JSON.stringify(
            {
              error: first ? `[${first.code}] ${first.message}` : "invalid canvas payload",
              validation: check,
            },
            null,
            2,
          );
        }
        const cycle = await findCanvasNestingCycleInSpace(db, [
          { id: existing?.id, slug, title: title || slug, payload },
        ]);
        if (cycle) {
          return JSON.stringify(
            {
              error: `[CANVAS_NESTING_CYCLE] nested canvas cycle detected: ${cycle.join(" -> ")}`,
              cycle,
            },
            null,
            2,
          );
        }
      } else if (isMirrorAtlasCategory(category) && (!existing || hasPayload)) {
        const check = validateMirrorAtlasPayload(category, payload, effectiveMarkdown);
        if (!check.valid) {
          const first = check.errors[0];
          return JSON.stringify(
            {
              error: first ? `[${first.code}] ${first.message}` : "invalid atlas spec",
              validation: check,
            },
            null,
            2,
          );
        }
      }

      let validatedFolderPath: string | undefined;
      if (existing) {
        if (typeof args.folder_path === "string") {
          const placement = await evaluateMirrorItemFolderPlacement(db, {
            category,
            folderPath: args.folder_path,
          });
          validatedFolderPath = placement.folderPath;
        }
      } else {
        const placement = await evaluateMirrorItemFolderPlacement(db, {
          category,
          folderPath: typeof args.folder_path === "string" ? args.folder_path : "",
        });
        validatedFolderPath = placement.folderPath;
      }

      const saved = existing
        ? await db.updateMirrorItem(existing.id, {
            slug,
            title,
            subtitle: typeof args.subtitle === "string" ? args.subtitle : undefined,
            folder_path: validatedFolderPath,
            plain: typeof args.plain === "string" ? args.plain : undefined,
            aliases: Array.isArray(args.aliases) ? (args.aliases as string[]) : undefined,
            source_ref: typeof args.source_ref === "string" ? args.source_ref : undefined,
            status: typeof args.status === "string" ? (args.status as "draft" | "verified" | "deprecated") : undefined,
            verified_at: typeof args.verified_at === "string" ? args.verified_at : undefined,
            tags: Array.isArray(args.tags) ? (args.tags as string[]) : undefined,
            parent_flow_id: typeof args.parent_flow_id === "string" ? args.parent_flow_id : undefined,
            payload: args.payload !== undefined ? payload : undefined,
            markdown_body: typeof args.markdown_body === "string" ? args.markdown_body : undefined,
            expected_version: typeof args.expected_version === "number" ? args.expected_version : undefined,
          })
        : await db.createMirrorItem({
            category,
            slug,
            title,
            subtitle: typeof args.subtitle === "string" ? args.subtitle : "",
            folder_path: validatedFolderPath ?? "",
            plain: typeof args.plain === "string" ? args.plain : "",
            aliases: Array.isArray(args.aliases) ? (args.aliases as string[]) : [],
            source_ref: typeof args.source_ref === "string" ? args.source_ref : "",
            status: typeof args.status === "string" ? (args.status as "draft" | "verified" | "deprecated") : "draft",
            verified_at: typeof args.verified_at === "string" ? args.verified_at : "",
            tags: Array.isArray(args.tags) ? (args.tags as string[]) : [],
            parent_flow_id: typeof args.parent_flow_id === "string" ? args.parent_flow_id : null,
            payload,
            markdown_body: typeof args.markdown_body === "string" ? args.markdown_body : "",
          });

      if (saved && isMirrorCanvasCategory(saved.category) && typeof db.syncAutoMirrorLinks === "function") {
        await db.syncAutoMirrorLinks(
          saved.id,
          extractDerivedLinksFromCanvasPayload(saved.payload as CanvasModulePayload),
        );
      } else if (saved && isMirrorAtlasCategory(saved.category) && typeof db.syncAutoMirrorLinks === "function") {
        const spec = (saved.payload as { spec?: FlowAtlasSpec }).spec;
        if (spec) {
          await db.syncAutoMirrorLinks(saved.id, extractDerivedLinksFromFlowSpec(spec));
        }
      }
      if (saved) {
        wakeEmbeddingWorker?.();
      }
      return JSON.stringify(saved, null, 2);
    },
  );

  reg(
    {
      name: "mirror_delete",
      description: "Soft-delete a Mirror item and clean up its links.",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string", description: "Mirror item ID" },
        },
        required: ["id"],
      },
    },
    async (args, db) => {
      if (typeof db.deleteMirrorItem !== "function") return "Error: mirror not supported";
      const ok = await db.deleteMirrorItem(String(args.id ?? ""));
      return JSON.stringify({ deleted: ok, id: args.id });
    },
  );

  reg(
    {
      name: "mirror_folder",
      description:
        "Create, update, move, or delete a custom subfolder under one of the 7 fixed Mirror categories. Under enforce policy, path segments must be lowercase English kebab-case and display_name must be a non-empty human-readable label (not a bare slug); create parent folders top-down first.",
      inputSchema: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["create", "update", "move", "delete"] },
          category: { type: "string", enum: [...MIRROR_CATEGORY_KEYS] },
          path: { type: "string" },
          to: { type: "string", description: "Target path when action=move" },
          display_name: { type: "string", description: "Human-readable folder label (required on create under enforce policy)" },
          description: { type: "string", description: "Folder scope & boundaries" },
          exist_ok: { type: "boolean" },
          mode: { type: "string", enum: ["empty", "move_to_parent", "cascade"] },
        },
        required: ["action", "category", "path"],
      },
    },
    async (args, db) => {
      const action = String(args.action ?? "");
      const category = parseMirrorCategory(String(args.category ?? ""));
      const path = String(args.path ?? "");
      if (action === "create") {
        const displayName = typeof args.display_name === "string" ? args.display_name : "";
        const existOk = args.exist_ok !== false;
        const checked = await validateMirrorFolderMutation(db, {
          action: "create",
          category,
          path,
          displayName,
          existOk,
        });
        const res = await db.createMirrorFolder?.(
          checked.category,
          checked.normPath,
          displayName,
          String(args.description ?? ""),
          existOk,
        );
        return JSON.stringify(res, null, 2);
      }
      if (action === "update") {
        const displayName = typeof args.display_name === "string" ? args.display_name : undefined;
        const checked = await validateMirrorFolderMutation(db, {
          action: "update",
          category,
          path,
          displayName,
        });
        const res = await db.updateMirrorFolder?.(checked.category, checked.normPath, {
          display_name: displayName,
          description: typeof args.description === "string" ? args.description : undefined,
        });
        return JSON.stringify(res, null, 2);
      }
      if (action === "move") {
        const to = String(args.to ?? "");
        const checked = await validateMirrorFolderMutation(db, {
          action: "move",
          category,
          path,
          toPath: to,
        });
        const res = await db.moveMirrorFolder?.(checked.category, checked.normPath, checked.normToPath ?? to, "merge");
        return JSON.stringify(res, null, 2);
      }
      if (action === "delete") {
        const mode = (args.mode === "move_to_parent" || args.mode === "cascade" ? args.mode : "empty") as
          | "empty"
          | "move_to_parent"
          | "cascade";
        const checked = await validateMirrorFolderMutation(db, {
          action: "delete",
          category,
          path,
          deleteMode: mode,
        });
        const res = await db.deleteMirrorFolder?.(checked.category, checked.normPath, mode);
        return JSON.stringify(res, null, 2);
      }
      return `Error: unsupported action "${action}"`;
    },
  );

  reg(
    {
      name: "mirror_link",
      description: "Create or delete a manual link between a Mirror item and another Mirror item, Wiki document, or Archive file.",
      inputSchema: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["create", "delete"] },
          source_item_id: { type: "string" },
          target_type: { type: "string", enum: ["mirror_item", "wiki_document", "archive_file"] },
          target_id: { type: "string" },
          relation: { type: "string" },
          link_id: { type: "string", description: "Link ID when action=delete" },
        },
        required: ["action"],
      },
    },
    async (args, db) => {
      if (args.action === "delete") {
        const ok = await db.deleteMirrorLink?.(String(args.link_id ?? ""));
        return JSON.stringify({ deleted: Boolean(ok), id: args.link_id });
      }
      const link = await db.createMirrorLink?.({
        source_item_id: String(args.source_item_id ?? ""),
        target_type: String(args.target_type ?? "mirror_item") as MirrorLinkTargetType,
        target_id: String(args.target_id ?? ""),
        relation: typeof args.relation === "string" ? args.relation : "references",
      });
      return JSON.stringify(link, null, 2);
    },
  );

  reg(
    {
      name: "mirror_layout_spec",
      description:
        "Run built-in deterministic auto-layout and validation on a logical Flow Atlas (meta.diagramType='flow', 1D left-to-right swimlanes) or Architecture Atlas (meta.diagramType='architecture', 2D horizontal layers x nested domain zones) spec without persisting anything. No external layout script required.",
      inputSchema: {
        type: "object",
        properties: {
          spec: {
            type: "object",
            description:
              "Logical or coordinate-materialized atlas spec JSON (meta.diagramType: 'flow' | 'architecture').",
          },
          category: {
            type: "string",
            enum: ["flows", "architecture"],
            description: "Optional target category for diagram-essence validation",
          },
          force: {
            type: "boolean",
            description: "Force recomputing all pixel coordinates and edge routes even when already present",
          },
        },
        required: ["spec"],
      },
    },
    async (args) => {
      const category: MirrorAtlasCategory | undefined =
        args.category === "architecture" || args.category === "flows" ? args.category : undefined;
      const force = args.force === true;
      const laidOut = layoutAtlasSpec(args.spec, { force });
      const validation = validateFlowAtlasSpec(laidOut, { category });
      return JSON.stringify({ spec: laidOut, validation }, null, 2);
    },
  );

  reg(
    {
      name: "mirror_import_flow_spec",
      description:
        "Import a Flow Atlas (meta.diagramType='flow'), 2D Architecture Atlas (meta.diagramType='architecture'), or Wide Matrix Atlas (meta.diagramType='matrix') spec into Mirror (target_category: flows or architecture). Accepts logical specs without pixel coordinates and runs built-in server-side deterministic auto-layout by default for flow/architecture (auto_layout=true; set force_layout=true to recompute coordinates). Before importing with extract_assets=true (default), call mirror_tree (and space_rules) first and pass a registered folder_path (or asset_folder_path / asset_folders) for extracted entities/enums/configs/data/interfaces.",
      inputSchema: {
        type: "object",
        properties: {
          spec: {
            type: "object",
            description:
              "Logical or coordinate-materialized atlas spec JSON (meta.diagramType: 'flow' | 'architecture' | 'matrix'; x/y/w/h are computed automatically for flow/architecture when omitted).",
          },
          target_category: {
            type: "string",
            enum: ["flows", "architecture"],
            description:
              "Target atlas category (default: flows for execution/data flows; use architecture for system/subdomain architecture topology)",
          },
          slug: { type: "string" },
          title: { type: "string" },
          subtitle: { type: "string" },
          plain: {
            type: "string",
            description: "Optional explicit plain-language summary (falls back to subtitle/meta.subtitle only when empty)",
          },
          folder_path: {
            type: "string",
            description:
              "Default registered folder_path for extracted registry assets (entities/enums/configs/data/interfaces). Required when extract_assets=true under enforce policy.",
          },
          asset_folder_path: {
            type: "string",
            description:
              "Explicit alias for default target folder of extracted registry assets (takes precedence over folder_path).",
          },
          asset_folders: {
            type: "object",
            additionalProperties: { type: "string" },
            description:
              "Optional per-asset folder override map keyed by slug, config key, concept id, or concept name (e.g. {'shared-entity': 'shared-common'}).",
          },
          parent_flow_id: { type: "string" },
          parent_flow_slug: {
            type: "string",
            description: "Same-space slug of the parent atlas (resolved to parent_flow_id when parent_flow_id is omitted)",
          },
          extract_assets: { type: "boolean" },
          conflict_strategy: { type: "string", enum: ["reuse", "update", "skip"] },
          dry_run: { type: "boolean" },
          auto_layout: {
            type: "boolean",
            description: "Run built-in deterministic auto-layout when coordinates are omitted (default: true)",
          },
          force_layout: {
            type: "boolean",
            description: "Force recomputing all coordinates and edge routes even when already present",
          },
        },
        required: ["spec"],
      },
    },
    async (args, db) => {
      if (
        typeof db.getMirrorItemBySlug !== "function" ||
        typeof db.createMirrorItem !== "function" ||
        typeof db.updateMirrorItem !== "function" ||
        typeof db.syncAutoMirrorLinks !== "function" ||
        typeof db.createMirrorFolder !== "function"
      ) {
        return "Error: mirror not supported";
      }
      const targetCategory: MirrorAtlasCategory =
        args.target_category === "architecture" ? "architecture" : "flows";
      const assetFolders =
        args.asset_folders && typeof args.asset_folders === "object" && !Array.isArray(args.asset_folders)
          ? Object.fromEntries(
              Object.entries(args.asset_folders as Record<string, unknown>).filter(
                (entry): entry is [string, string] => typeof entry[1] === "string",
              ),
            )
          : undefined;
      const res = await importFlowAtlasSpec(
        {
          spaceId: db.spaceId,
          getConfig: typeof db.getConfig === "function" ? db.getConfig.bind(db) : undefined,
          getSpace: typeof db.getSpace === "function" ? db.getSpace.bind(db) : undefined,
          listMirrorFolders: typeof db.listMirrorFolders === "function" ? db.listMirrorFolders.bind(db) : undefined,
          getMirrorItemBySlug: db.getMirrorItemBySlug.bind(db),
          createMirrorItem: db.createMirrorItem.bind(db),
          updateMirrorItem: db.updateMirrorItem.bind(db),
          syncAutoMirrorLinks: db.syncAutoMirrorLinks.bind(db),
          createMirrorFolder: db.createMirrorFolder.bind(db),
        },
        {
          spec: args.spec,
          target_category: targetCategory,
          slug: typeof args.slug === "string" ? args.slug : undefined,
          title: typeof args.title === "string" ? args.title : undefined,
          subtitle: typeof args.subtitle === "string" ? args.subtitle : undefined,
          plain: typeof args.plain === "string" ? args.plain : undefined,
          folder_path: typeof args.folder_path === "string" ? args.folder_path : "",
          asset_folder_path: typeof args.asset_folder_path === "string" ? args.asset_folder_path : undefined,
          asset_folders: assetFolders,
          parent_flow_id: typeof args.parent_flow_id === "string" ? args.parent_flow_id : undefined,
          parent_flow_slug: typeof args.parent_flow_slug === "string" ? args.parent_flow_slug : undefined,
          extract_assets: args.extract_assets !== false,
          conflict_strategy:
            args.conflict_strategy === "update" || args.conflict_strategy === "skip"
              ? (args.conflict_strategy as FlowImportConflictStrategy)
              : "reuse",
          dry_run: args.dry_run === true,
          auto_layout: args.auto_layout !== false,
          force_layout: args.force_layout === true,
        },
      );
      if (!res.dry_run && res.validation.valid) {
        wakeEmbeddingWorker?.();
      }
      return JSON.stringify(res, null, 2);
    },
  );

  reg(
    {
      name: "mirror_layout_canvas",
      description:
        "Run built-in deterministic auto-layout and validation on a Free Canvas module payload (category='canvas') without persisting anything. Computes 12px-snapped positions, group boxes, and nested container dimensions when x/y/w/h are omitted.",
      inputSchema: {
        type: "object",
        properties: {
          payload: {
            type: "object",
            description: "Free Canvas module payload ({ moduleKind, logic?, canvas?: { groups?, nodes, edges } }).",
          },
          force: { type: "boolean", description: "Force recomputing all node and group coordinates" },
        },
        required: ["payload"],
      },
    },
    async (args) => {
      const force = args.force === true;
      const layoutApplied = force || needsCanvasAutoLayout(args.payload);
      const laidOut = layoutCanvasPayload(args.payload, { force });
      const validation = validateCanvasPayload(laidOut);
      return JSON.stringify({ payload: laidOut, layout_applied: layoutApplied, validation }, null, 2);
    },
  );

  reg(
    {
      name: "mirror_import_canvas",
      description:
        "Declaratively batch-import 1-100 interconnected Free Canvas module entities (category='canvas') into Mirror. Modules can reference or nest each other by targetSlug without hand-computed pixel coordinates; validates schemas, prevents nesting cycles across the space, auto-layouts missing coordinates, resolves forward references, and syncs mirror_links. Supports dry_run=true.",
      inputSchema: {
        type: "object",
        properties: {
          modules: {
            type: "array",
            description: "Array of 1-100 canvas module definitions ({ slug?, title, subtitle?, plain?, folder_path?, status?, tags?, payload, markdown_body? }).",
            items: { type: "object" },
          },
          folder_path: {
            type: "string",
            description: "Optional default registered project/domain folder_path under canvas (empty allowed for top-level entry canvases).",
          },
          status: { type: "string", enum: ["draft", "verified", "deprecated"] },
          verified_at: { type: "string" },
          tags: { type: "array", items: { type: "string" } },
          conflict_strategy: { type: "string", enum: ["update", "reuse", "skip"] },
          dry_run: { type: "boolean" },
          auto_layout: { type: "boolean" },
          force_layout: { type: "boolean" },
        },
        required: ["modules"],
      },
    },
    async (args, db) => {
      if (
        typeof db.getMirrorItemBySlug !== "function" ||
        typeof db.createMirrorItem !== "function" ||
        typeof db.updateMirrorItem !== "function" ||
        typeof db.syncAutoMirrorLinks !== "function"
      ) {
        return "Error: mirror not supported";
      }
      if (!Array.isArray(args.modules)) {
        return "Error: modules array is required";
      }
      const strategy: CanvasImportConflictStrategy =
        args.conflict_strategy === "reuse" || args.conflict_strategy === "skip"
          ? args.conflict_strategy
          : "update";
      const res = await importCanvasModules(
        {
          spaceId: db.spaceId,
          getConfig: typeof db.getConfig === "function" ? db.getConfig.bind(db) : undefined,
          getSpace: typeof db.getSpace === "function" ? db.getSpace.bind(db) : undefined,
          listMirrorFolders: typeof db.listMirrorFolders === "function" ? db.listMirrorFolders.bind(db) : undefined,
          listMirrorItems: typeof db.listMirrorItems === "function" ? db.listMirrorItems.bind(db) : undefined,
          batchGetMirrorItems: typeof db.batchGetMirrorItems === "function" ? db.batchGetMirrorItems.bind(db) : undefined,
          getMirrorItem: typeof db.getMirrorItem === "function" ? db.getMirrorItem.bind(db) : undefined,
          getMirrorItemBySlug: db.getMirrorItemBySlug.bind(db),
          createMirrorItem: db.createMirrorItem.bind(db),
          updateMirrorItem: db.updateMirrorItem.bind(db),
          syncAutoMirrorLinks: db.syncAutoMirrorLinks.bind(db),
          getDocumentByRelativePath:
            typeof db.getDocumentByRelativePath === "function" ? db.getDocumentByRelativePath.bind(db) : undefined,
        },
        {
          modules: args.modules as CanvasImportModuleInput[],
          folder_path: typeof args.folder_path === "string" ? args.folder_path : "",
          status:
            args.status === "draft" || args.status === "verified" || args.status === "deprecated"
              ? args.status
              : "verified",
          verified_at: typeof args.verified_at === "string" ? args.verified_at : "",
          tags: Array.isArray(args.tags) ? (args.tags as string[]) : [],
          conflict_strategy: strategy,
          dry_run: args.dry_run === true,
          auto_layout: args.auto_layout !== false,
          force_layout: args.force_layout === true,
        },
      );
      if (!res.dry_run && res.valid) {
        wakeEmbeddingWorker?.();
      }
      return JSON.stringify(res, null, 2);
    },
  );
}
