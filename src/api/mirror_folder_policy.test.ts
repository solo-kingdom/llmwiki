import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { lintDocuments } from "../engine/lint.js";
import {
  LINT_CODE_MIRROR_DANGLING_LINK,
  LINT_CODE_MIRROR_FOLDER_METADATA_MISSING,
  LINT_CODE_MIRROR_ITEM_UNCATEGORIZED,
  LINT_CODE_MIRROR_ORPHAN_FOLDER,
} from "../engine/lint_types.js";
import { loadSpaceRulesView } from "../engine/space_rules.js";
import { normalizeMirrorFolderPath, normalizeMirrorSlug, parseMirrorCategory } from "../mirror/categories.js";
import { registerMirrorTools } from "../mcp/mirror_tools.js";
import { defaultToolPolicy } from "../mcp/policy.js";
import { McpServer } from "../mcp/server.js";
import { createApp } from "../server/app.js";
import type { MirrorItemCreateInput, MirrorItemListFilter, MirrorItemUpdatePatch, Store } from "../store/interfaces.js";
import { MirrorConflictError, MirrorNotFoundError } from "../store/postgres/mirror.js";
import type {
  MirrorCategoryType,
  MirrorFolder,
  MirrorItem,
  MirrorLink,
  Space,
} from "../store/types.js";

function sampleFlowSpec(overrides?: { conceptFolder?: string }) {
  return {
    meta: { title: "订单支付主流程", subtitle: "下单到支付路由", width: 1600, height: 600 },
    configs: {
      cfg_pay_route: {
        title: "PayRouteConfig",
        source: "order-service/route.go",
        format: "json",
        content: '{"enable_primary_route":true}',
      },
    },
    lanes: [{ id: "lane_main", label: "交易主干", x: 40, y: 80, w: 1500, h: 460 }],
    services: [{ id: "svc_order", name: "order-service", desc: "交易核心服务", nodes: ["n_order", "n_pay"] }],
    nodes: [
      {
        id: "n_order",
        entity: "OrderDraft",
        name: "订单草稿",
        kind: "entity",
        lane: "lane_main",
        x: 100,
        y: 160,
        w: 220,
        h: 92,
      },
      {
        id: "n_pay",
        entity: "PayExec",
        name: "支付执行",
        kind: "process",
        lane: "lane_main",
        x: 460,
        y: 160,
        w: 220,
        h: 92,
        configRef: "cfg_pay_route",
      },
    ],
    edges: [{ id: "e_1", from: "n_order", to: "n_pay", label: "提交支付" }],
    concepts: [
      {
        id: "c_order",
        cat: "entity",
        name: "OrderDraft",
        plain: "待支付订单对象",
        nodes: ["n_order"],
        desc: "基础实体",
      },
      {
        id: "c_shared_enum",
        cat: "enum",
        name: "OrderStatusEnum",
        plain: "订单状态枚举",
        nodes: ["n_pay"],
        desc: "跨链路共享状态",
        ...(overrides?.conceptFolder ? { folder_path: overrides.conceptFolder } : {}),
        values: [["1", "PENDING", "待支付"]],
      },
    ],
  };
}

function createEnforceMirrorStore(mode: "enforce" | "report" | "legacy" = "enforce") {
  const space: Space = {
    id: "trade-space",
    name: "交易知识库",
    description: "交易系统空间",
    kind: "private",
    visibility: "private",
    allow_public: false,
    purpose: "交易系统架构与字典",
    rules: "",
    prompts_step_appends: "",
    rules_supplement: "",
    structure_policy_mode: mode,
    storage_config: {},
    redaction_terms: [],
    notify_policy: "full",
    sort_order: 0,
    archived_at: "",
    created_at: "2026-12-09T00:00:00Z",
    updated_at: "2026-12-09T00:00:00Z",
    mirror_enabled: true,
  };
  const folders = new Map<string, MirrorFolder>();
  const items = new Map<string, MirrorItem>();
  const links = new Map<string, MirrorLink>();
  const config = new Map<string, string>([
    ["mcp_enabled", "true"],
    ["mcp_allow_write", "true"],
  ]);

  const buildScoped = (spaceId: string): Store => {
    const store = {
      spaceId,
      forSpace(next: string) {
        return buildScoped(next);
      },
      async listSpaces() {
        return [space];
      },
      async getSpace(id: string) {
        return id === space.id ? space : null;
      },
      async listSpaceMounts() {
        return [];
      },
      async listMountedSpaces() {
        return [];
      },
      async getConfig(key: string) {
        return config.get(key) ?? "";
      },
      async setConfig(key: string, value: string) {
        config.set(key, value);
      },
      async listDocumentsWithContent() {
        return [];
      },
      async listFolders() {
        return [];
      },
      async listArchiveFolders() {
        return [];
      },
      async listArchiveFiles() {
        return [];
      },
      async logActivity() {},
      async listMirrorFolders(category?: MirrorCategoryType) {
        return [...folders.values()]
          .filter((f) => f.space_id === spaceId && (!category || f.category === category))
          .map((f) => ({ ...f, direct_count: 0, total_count: 0 }));
      },
      async createMirrorFolder(
        category: MirrorCategoryType,
        rawPath: string,
        displayName = "",
        description = "",
        existOk = false,
      ) {
        const cat = parseMirrorCategory(category);
        const norm = normalizeMirrorFolderPath(rawPath);
        const key = `${spaceId}|${cat}|${norm}`;
        const existing = folders.get(key);
        if (existing) {
          if (existOk) return existing;
          throw new MirrorConflictError(`exists: ${key}`);
        }
        const created: MirrorFolder = {
          id: randomUUID(),
          space_id: spaceId,
          category: cat,
          path: norm,
          display_name: displayName.trim(),
          description: description.trim(),
          sort_order: 0,
          created_at: "2026-12-11T00:00:00Z",
          updated_at: "2026-12-11T00:00:00Z",
        };
        folders.set(key, created);
        return created;
      },
      async updateMirrorFolder(
        category: MirrorCategoryType,
        rawPath: string,
        patch: { display_name?: string; description?: string; sort_order?: number },
      ) {
        const key = `${spaceId}|${parseMirrorCategory(category)}|${normalizeMirrorFolderPath(rawPath)}`;
        const cur = folders.get(key);
        if (!cur) return null;
        const next: MirrorFolder = {
          ...cur,
          display_name: patch.display_name !== undefined ? patch.display_name.trim() : cur.display_name,
          description: patch.description !== undefined ? patch.description.trim() : cur.description,
          sort_order: patch.sort_order !== undefined ? patch.sort_order : cur.sort_order,
        };
        folders.set(key, next);
        return next;
      },
      async moveMirrorFolder(category: MirrorCategoryType, from: string, to: string) {
        const cat = parseMirrorCategory(category);
        const fromNorm = normalizeMirrorFolderPath(from);
        const toNorm = normalizeMirrorFolderPath(to);
        const srcKey = `${spaceId}|${cat}|${fromNorm}`;
        const cur = folders.get(srcKey);
        if (!cur) throw new MirrorNotFoundError("not found");
        folders.delete(srcKey);
        folders.set(`${spaceId}|${cat}|${toNorm}`, { ...cur, path: toNorm });
        return { category: cat, from: fromNorm, to: toNorm, folders_moved: 1, items_moved: 0 };
      },
      async deleteMirrorFolder(category: MirrorCategoryType, rawPath: string, mode: string) {
        const key = `${spaceId}|${parseMirrorCategory(category)}|${normalizeMirrorFolderPath(rawPath)}`;
        folders.delete(key);
        return { category: parseMirrorCategory(category), path: normalizeMirrorFolderPath(rawPath), folders_deleted: 1, items_affected: 0, mode };
      },
      async listMirrorItems(filter: MirrorItemListFilter = {}) {
        return [...items.values()].filter(
          (i) => i.space_id === spaceId && (!filter.category || i.category === filter.category),
        );
      },
      async getMirrorTree() {
        return {
          space_id: spaceId,
          folders: await store.listMirrorFolders!(),
          items: await store.listMirrorItems!(),
        };
      },
      async getMirrorItem(id: string) {
        return items.get(id) ?? null;
      },
      async getMirrorItemBySlug(category: MirrorCategoryType, slug: string) {
        const cleanCat = parseMirrorCategory(category);
        const cleanSlug = normalizeMirrorSlug(slug);
        return [...items.values()].find(
          (i) => i.space_id === spaceId && i.category === cleanCat && i.slug === cleanSlug,
        ) ?? null;
      },
      async createMirrorItem(input: MirrorItemCreateInput) {
        const created: MirrorItem = {
          id: input.id ?? randomUUID(),
          space_id: spaceId,
          category: parseMirrorCategory(input.category),
          folder_path: normalizeMirrorFolderPath(input.folder_path ?? ""),
          slug: normalizeMirrorSlug(input.slug),
          title: input.title,
          subtitle: input.subtitle ?? "",
          plain: input.plain ?? "",
          aliases: input.aliases ?? [],
          source_ref: input.source_ref ?? "",
          status: input.status ?? "draft",
          verified_at: input.verified_at ?? "",
          tags: input.tags ?? [],
          parent_flow_id: input.parent_flow_id ?? null,
          sort_order: input.sort_order ?? 0,
          payload: input.payload ?? {},
          markdown_body: input.markdown_body ?? "",
          version: 1,
          created_at: "2026-12-11T00:00:00Z",
          updated_at: "2026-12-11T00:00:00Z",
        };
        items.set(created.id, created);
        return created;
      },
      async updateMirrorItem(id: string, patch: MirrorItemUpdatePatch) {
        const cur = items.get(id);
        if (!cur) return null;
        const next: MirrorItem = {
          ...cur,
          folder_path:
            patch.folder_path !== undefined
              ? normalizeMirrorFolderPath(patch.folder_path)
              : cur.folder_path,
          slug: patch.slug !== undefined ? normalizeMirrorSlug(patch.slug) : cur.slug,
          title: patch.title !== undefined ? patch.title : cur.title,
          plain: patch.plain !== undefined ? patch.plain : cur.plain,
          payload: patch.payload !== undefined ? patch.payload : cur.payload,
          markdown_body: patch.markdown_body !== undefined ? patch.markdown_body : cur.markdown_body,
          version: cur.version + 1,
        };
        items.set(id, next);
        return next;
      },
      async deleteMirrorItem(id: string) {
        return items.delete(id);
      },
      async syncAutoMirrorLinks(sourceId: string, derived: Array<{ target_type: string; target_id: string; relation: string }>) {
        for (const [k, v] of links.entries()) {
          if (v.source_item_id === sourceId && v.auto_derived) links.delete(k);
        }
        for (const d of derived) {
          const id = randomUUID();
          links.set(id, {
            id,
            space_id: spaceId,
            source_item_id: sourceId,
            target_type: d.target_type as "mirror_item",
            target_id: d.target_id,
            relation: d.relation,
            auto_derived: true,
            meta: {},
            created_at: "2026-12-11T00:00:00Z",
          });
        }
      },
      async listMirrorLinks() {
        return { outgoing: [], incoming: [] };
      },
      async listMirrorDeadLinks() {
        return [...links.values()]
          .filter((l) => l.target_type === "mirror_item" && !items.has(l.target_id))
          .map((l) => {
            const src = items.get(l.source_item_id);
            return {
              id: l.id,
              source_item_id: l.source_item_id,
              source_category: src?.category ?? ("flows" as MirrorCategoryType),
              source_slug: src?.slug ?? "unknown",
              source_title: src?.title ?? "Unknown",
              target_type: l.target_type,
              target_id: l.target_id,
              relation: l.relation,
              auto_derived: l.auto_derived,
            };
          });
      },
    } as unknown as Store;
    return store;
  };

  return { store: buildScoped("trade-space"), folders, items, space };
}

describe("Mirror folder placement policy, import-spec, MCP parity, space_rules & lint", () => {
  it("enforces folder registration across HTTP item, batch, folder, and import-spec endpoints", async () => {
    const { store, folders, items } = createEnforceMirrorStore("enforce");
    const app = createApp({ db: store, workspace: "/tmp/test-mirror-policy" });
    const headers = { "content-type": "application/json", "x-llmwiki-space": "trade-space" };

    // 1. Cold-start enforce rejects creating dictionary item without folder_path
    const emptyCreate = await app.request("/api/v1/mirror/items", {
      method: "POST",
      headers,
      body: JSON.stringify({
        category: "entities",
        slug: "order-draft",
        title: "OrderDraft",
        payload: { kind: "domain", fields: [] },
      }),
    });
    expect(emptyCreate.status).toBe(400);
    expect(await emptyCreate.text()).toContain("folder_path is required");

    // 2. Rejects unregistered folder_path without implicitly creating a folder
    const unregCreate = await app.request("/api/v1/mirror/items", {
      method: "POST",
      headers,
      body: JSON.stringify({
        category: "entities",
        folder_path: "trade",
        slug: "order-draft",
        title: "OrderDraft",
        payload: { kind: "domain", fields: [] },
      }),
    });
    expect(unregCreate.status).toBe(400);
    expect(await unregCreate.text()).toContain("not registered");
    expect(folders.size).toBe(0);

    // 3. Rejects creating folder with missing parent or bare-slug display_name
    const bareFolder = await app.request("/api/v1/mirror/folders", {
      method: "POST",
      headers,
      body: JSON.stringify({ category: "entities", path: "trade", display_name: "trade" }),
    });
    expect(bareFolder.status).toBe(400);

    const missingParent = await app.request("/api/v1/mirror/folders", {
      method: "POST",
      headers,
      body: JSON.stringify({ category: "entities", path: "trade/payment", display_name: "支付" }),
    });
    expect(missingParent.status).toBe(400);
    expect(await missingParent.text()).toContain("parent mirror folder");

    // 4. Register valid folders across configs / entities / enums
    for (const [category, path, display_name, description] of [
      ["configs", "trade", "交易", "交易配置"],
      ["entities", "trade", "交易", "交易实体"],
      ["enums", "trade", "交易", "交易枚举"],
      ["enums", "shared-common", "跨链路共享", "跨子域共享枚举"],
    ] as const) {
      const r = await app.request("/api/v1/mirror/folders", {
        method: "POST",
        headers,
        body: JSON.stringify({ category, path, display_name, description }),
      });
      expect(r.status).toBe(201);
    }

    // Rejects clearing display_name via PATCH /mirror/folders
    const clearDn = await app.request("/api/v1/mirror/folders", {
      method: "PATCH",
      headers,
      body: JSON.stringify({ category: "entities", path: "trade", display_name: "" }),
    });
    expect(clearDn.status).toBe(400);

    // Rejects non-kebab move target
    const badMove = await app.request("/api/v1/mirror/folders/move", {
      method: "POST",
      headers,
      body: JSON.stringify({ category: "entities", from: "trade", to: "Bad_Name" }),
    });
    expect(badMove.status).toBe(400);

    // 5. Batch endpoint pre-validates atomically (no partial writes when op #2 fails)
    const badBatch = await app.request("/api/v1/mirror/items/batch", {
      method: "POST",
      headers,
      body: JSON.stringify({
        operations: [
          {
            action: "upsert",
            category: "entities",
            folder_path: "trade",
            slug: "valid-first",
            title: "ValidFirst",
            payload: { kind: "domain", fields: [] },
          },
          {
            action: "upsert",
            category: "entities",
            folder_path: "",
            slug: "invalid-second",
            title: "InvalidSecond",
            payload: { kind: "domain", fields: [] },
          },
        ],
      }),
    });
    expect(badBatch.status).toBe(400);
    expect(items.size).toBe(0);

    // 6. import-spec dry_run rejects empty folder_path and surfaces available folders
    const dryFail = await app.request("/api/v1/mirror/flows/import-spec", {
      method: "POST",
      headers,
      body: JSON.stringify({
        spec: sampleFlowSpec(),
        slug: "order-pay-flow",
        dry_run: true,
      }),
    });
    expect(dryFail.status).toBe(400);
    const dryFailJson = (await dryFail.json()) as {
      validation: { valid: boolean; errors: Array<{ code: string; message: string }> };
    };
    expect(dryFailJson.validation.valid).toBe(false);
    expect(dryFailJson.validation.errors.some((e) => e.code === "MIRROR_FOLDER_REQUIRED")).toBe(true);
    expect(dryFailJson.validation.errors[0]?.message).toContain("trade (交易)");
    expect(items.size).toBe(0);

    // 7. import-spec succeeds with default folder_path + per-concept override, without polluting flows folders
    const dryOk = await app.request("/api/v1/mirror/flows/import-spec", {
      method: "POST",
      headers,
      body: JSON.stringify({
        spec: sampleFlowSpec({ conceptFolder: "shared-common" }),
        slug: "order-pay-flow",
        folder_path: "trade",
        dry_run: true,
      }),
    });
    expect(dryOk.status).toBe(200);
    const dryOkJson = (await dryOk.json()) as {
      actions: Array<{ category: string; slug: string; folder_path: string }>;
    };
    expect(dryOkJson.actions.find((a) => a.category === "configs")?.folder_path).toBe("trade");
    expect(dryOkJson.actions.find((a) => a.category === "entities")?.folder_path).toBe("trade");
    expect(dryOkJson.actions.find((a) => a.category === "enums")?.folder_path).toBe("shared-common");

    const importOk = await app.request("/api/v1/mirror/flows/import-spec", {
      method: "POST",
      headers,
      body: JSON.stringify({
        spec: sampleFlowSpec({ conceptFolder: "shared-common" }),
        slug: "order-pay-flow",
        folder_path: "trade",
      }),
    });
    expect(importOk.status).toBe(201);
    const allItems = [...items.values()];
    const entityItem = allItems.find((i) => i.category === "entities")!;
    const enumItem = allItems.find((i) => i.category === "enums")!;
    const flowItem = allItems.find((i) => i.category === "flows")!;
    expect(entityItem.folder_path).toBe("trade");
    expect(enumItem.folder_path).toBe("shared-common");
    expect(flowItem.folder_path).toBe("");
    // No bogus empty-display_name folder created under flows
    expect([...folders.values()].filter((f) => f.category === "flows")).toHaveLength(0);

    // 8. PATCH item cannot clear folder_path back to ""
    const clearFolder = await app.request(`/api/v1/mirror/items/${entityItem.id}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ folder_path: "" }),
    });
    expect(clearFolder.status).toBe(400);

    // 9. import-spec asset_folders override + conflict_strategy: "update" moves existing item folder
    const updateImport = await app.request("/api/v1/mirror/flows/import-spec", {
      method: "POST",
      headers,
      body: JSON.stringify({
        spec: sampleFlowSpec(),
        slug: "order-pay-flow",
        asset_folder_path: "trade",
        asset_folders: { "order-status-enum": "trade" },
        conflict_strategy: "update",
      }),
    });
    expect(updateImport.status).toBe(201);
    const movedEnum = await store.getMirrorItem!(enumItem.id);
    expect(movedEnum?.folder_path).toBe("trade");

    // 10. Deleting top-level registry folder with move_to_parent is rejected under enforce
    const badDelTop = await app.request("/api/v1/mirror/folders", {
      method: "DELETE",
      headers,
      body: JSON.stringify({ category: "entities", path: "trade", mode: "move_to_parent" }),
    });
    expect(badDelTop.status).toBe(400);
    expect(await badDelTop.text()).toContain("move_to_parent");

    // Deleting a nested subfolder with move_to_parent is allowed
    const subCreate = await app.request("/api/v1/mirror/folders", {
      method: "POST",
      headers,
      body: JSON.stringify({ category: "entities", path: "trade/sub", display_name: "子域" }),
    });
    expect(subCreate.status).toBe(201);
    const okDelSub = await app.request("/api/v1/mirror/folders", {
      method: "DELETE",
      headers,
      body: JSON.stringify({ category: "entities", path: "trade/sub", mode: "move_to_parent" }),
    });
    expect(okDelSub.status).toBe(200);
  });

  it("enforces parity in MCP mirror_folder, mirror_upsert, and mirror_import_flow_spec", async () => {
    const { store } = createEnforceMirrorStore("enforce");
    const server = new McpServer("llmwiki", "");
    server.setToolPolicy(defaultToolPolicy(true));
    let wakeCalls = 0;
    registerMirrorTools((t, h) => server.registerTool(t, h), store, () => {
      wakeCalls += 1;
    });

    const call = async (name: string, args: Record<string, unknown>) => {
      const resp = await server.handleRequest({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: { space: "trade-space", ...args } },
      });
      return ((resp?.result as { content?: Array<{ text?: string }> })?.content?.[0]?.text ?? "");
    };

    // mirror_folder rejects missing display_name under enforce
    const badFolderRes = await call("mirror_folder", {
      action: "create",
      category: "entities",
      path: "trade",
      display_name: "",
    });
    expect(badFolderRes).toContain("Error:");
    expect(badFolderRes).toContain("display_name is required");

    // Create valid folder via MCP
    const okFolderRes = await call("mirror_folder", {
      action: "create",
      category: "entities",
      path: "trade",
      display_name: "交易",
      description: "交易域实体",
    });
    expect(okFolderRes).not.toContain("Error:");

    // mirror_upsert rejects empty folder_path
    const badUpsert = await call("mirror_upsert", {
      category: "entities",
      slug: "foo-entity",
      title: "FooEntity",
    });
    expect(badUpsert).toContain("Error:");
    expect(badUpsert).toContain("folder_path is required");

    // mirror_upsert succeeds with registered folder_path and wakes embedding worker
    const okUpsert = await call("mirror_upsert", {
      category: "entities",
      folder_path: "trade",
      slug: "foo-entity",
      title: "FooEntity",
    });
    expect(okUpsert).toContain('"folder_path": "trade"');
    expect(wakeCalls).toBe(1);

    // mirror_folder delete top-level with move_to_parent is rejected under enforce
    const badDelMcp = await call("mirror_folder", {
      action: "delete",
      category: "entities",
      path: "trade",
      mode: "move_to_parent",
    });
    expect(badDelMcp).toContain("Error:");
    expect(badDelMcp).toContain("move_to_parent");

    // mirror_import_flow_spec rejects missing folder_path under enforce without waking embeddings
    const badImport = await call("mirror_import_flow_spec", {
      spec: sampleFlowSpec(),
      slug: "mcp-flow",
    });
    expect(badImport).toContain("MIRROR_FOLDER_REQUIRED");
    expect(wakeCalls).toBe(1);
  });

  it("exposes mirror folders in space_rules and flags uncategorized items, orphan folders, dead links & bare folders in lint", async () => {
    const { store } = createEnforceMirrorStore("enforce");
    await store.createMirrorFolder!("entities", "trade", "交易", "交易实体", true);
    await store.createMirrorFolder!("configs", "trade", "交易", "交易配置", true);
    await store.createMirrorFolder!("enums", "bare-folder", "", "", true);
    await store.createMirrorItem!({
      category: "entities",
      folder_path: "",
      slug: "stray-entity",
      title: "StrayEntity",
      payload: { kind: "domain", fields: [] },
    });
    await store.createMirrorItem!({
      category: "entities",
      folder_path: "ghost-dir",
      slug: "orphan-folder-entity",
      title: "OrphanFolderEntity",
      payload: { kind: "domain", fields: [] },
    });
    const flow = await store.createMirrorItem!({
      category: "flows",
      folder_path: "",
      slug: "sample-flow",
      title: "SampleFlow",
      payload: { spec: sampleFlowSpec() },
    });
    await store.syncAutoMirrorLinks!(flow.id, [
      { target_type: "mirror_item", target_id: "missing-target-id", relation: "references", meta: {} },
    ]);

    // space_rules includes L0 blueprint folder contract and registered mirror_folders summary
    // even when queried via a root store scoped to a different space (e.g. default -> trade-space)
    const rootDb = store.forSpace!("default");
    const rulesView = await loadSpaceRulesView(rootDb, "trade-space");
    expect(rulesView.mirror_folders?.find((f) => f.path === "trade")?.categories).toEqual(["entities", "configs"]);
    expect(rulesView.rendered_markdown).toContain("蓝图字典目录规范");
    expect(rulesView.rendered_markdown).toContain("蓝图已有字典目录");
    expect(rulesView.rendered_markdown).toContain("`trade`（交易）");

    // lint detects uncategorized item, orphan folder, dead link, and missing folder metadata
    const report = await lintDocuments(store);
    const uncat = report.issues.find((i) => i.code === LINT_CODE_MIRROR_ITEM_UNCATEGORIZED);
    expect(uncat).toBeDefined();
    expect(uncat?.severity).toBe("error");
    expect(uncat?.path).toBe("mirror/entities/stray-entity");

    const orphan = report.issues.find((i) => i.code === LINT_CODE_MIRROR_ORPHAN_FOLDER);
    expect(orphan).toBeDefined();
    expect(orphan?.severity).toBe("error");
    expect(orphan?.path).toBe("mirror/entities/orphan-folder-entity");

    const deadLink = report.issues.find((i) => i.code === LINT_CODE_MIRROR_DANGLING_LINK);
    expect(deadLink).toBeDefined();
    expect(deadLink?.severity).toBe("error");
    expect(deadLink?.path).toBe("mirror/flows/sample-flow");

    const metaMissing = report.issues.find((i) => i.code === LINT_CODE_MIRROR_FOLDER_METADATA_MISSING);
    expect(metaMissing).toBeDefined();
    expect(metaMissing?.path).toBe("mirror/enums/bare-folder");
  });
});
