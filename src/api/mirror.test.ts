import { randomUUID } from "node:crypto";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { MIRROR_CATEGORIES, buildMirrorSearchText, normalizeMirrorFolderPath, normalizeMirrorSlug, parseMirrorCategory } from "../mirror/categories.js";
import { McpServer } from "../mcp/server.js";
import { defaultToolPolicy } from "../mcp/policy.js";
import { registerMirrorTools } from "../mcp/mirror_tools.js";
import { createApp } from "../server/app.js";
import { MirrorConflictError, MirrorNotFoundError, MirrorValidationError } from "../store/postgres/mirror.js";
import type { MirrorItemCreateInput, MirrorItemListFilter, MirrorItemUpdatePatch, Store } from "../store/interfaces.js";
import type {
  MirrorCategoryType,
  MirrorFolder,
  MirrorItem,
  MirrorLink,
  MirrorLinkTargetType,
  MirrorSearchHit,
  MirrorSearchOptions,
  Space,
} from "../store/types.js";

function makeFlowSpec(drillDownFlowId?: string) {
  return {
    meta: { title: "电商交易主链路", subtitle: "下单到支付（通用示例）", width: 1600, height: 600 },
    configs: {
      pay_route_cfg: {
        title: "pay_route_cfg",
        source: "MySQL pay.route_rules",
        format: "json",
        content: '[{"channel":"primary","weight":80}]',
      },
    },
    lanes: [{ id: "lane_main", label: "交易主干", x: 40, y: 80, w: 1500, h: 460 }],
    services: [{ id: "svc_order", name: "order-svc", desc: "订单核心服务", nodes: ["n_order"] }],
    nodes: [
      {
        id: "n_order",
        entity: "OrderEntity",
        name: "订单实体",
        kind: "entity",
        lane: "lane_main",
        x: 100,
        y: 160,
        w: 220,
        h: 92,
        plain: "核心订单对象",
        ...(drillDownFlowId ? { drillDownFlowId } : {}),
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
        configRef: "pay_route_cfg",
      },
    ],
    edges: [{ id: "e_1", from: "n_order", to: "n_pay", label: "支付" }],
    concepts: [
      {
        id: "c_status",
        cat: "enum",
        name: "OrderStatus",
        plain: "订单状态枚举",
        nodes: ["n_order", "n_pay"],
        desc: "订单主状态",
        values: [
          ["0", "NEW", "新建"],
          ["1", "PAID", "已支付"],
        ],
      },
    ],
  };
}

function createFakeMirrorStore(): Store {
  const spaces = new Map<string, Space>([
    [
      "default",
      {
        id: "default",
        name: "默认空间",
        description: "",
        kind: "private",
        visibility: "private",
        allow_public: false,
        purpose: "",
        rules: "",
        prompts_step_appends: "",
        rules_supplement: "",
        structure_policy_mode: "",
        storage_config: {},
        redaction_terms: [],
        notify_policy: "full",
        sort_order: 0,
        archived_at: "",
        created_at: "2026-12-09T00:00:00Z",
        updated_at: "2026-12-09T00:00:00Z",
        mirror_enabled: true,
      },
    ],
  ]);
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
      async listSpaces() {
        return [...spaces.values()];
      },
      async getSpace(id: string) {
        return spaces.get(id) ?? null;
      },
      async createSpace(input: { id: string; name: string; mirror_enabled?: boolean }) {
        const s: Space = {
          ...spaces.get("default")!,
          id: input.id,
          name: input.name,
          mirror_enabled: Boolean(input.mirror_enabled),
        };
        spaces.set(s.id, s);
        return s;
      },
      async updateSpace(id: string, patch: Partial<Space>) {
        const cur = spaces.get(id);
        if (!cur) return null;
        const next = { ...cur, ...patch };
        spaces.set(id, next);
        return next;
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
      async findApiKeyByHash() {
        return null;
      },
      async touchApiKey() {},
      async insertActivityLog() {},
      async createActivityLog() {},
      async searchChunks() {
        return [];
      },
      async searchVector() {
        return [];
      },
      async searchArchiveFiles() {
        return [];
      },
      async getMirrorOverview() {
        const spaceItems = [...items.values()].filter((i) => i.space_id === spaceId);
        return {
          space_id: spaceId,
          total_items: spaceItems.length,
          verified_items: spaceItems.filter((i) => i.status === "verified").length,
          categories: MIRROR_CATEGORIES.map((c) => {
            const sub = spaceItems.filter((i) => i.category === c.key);
            return {
              category: c.key,
              label: c.label,
              description: c.description,
              total: sub.length,
              verified: sub.filter((i) => i.status === "verified").length,
              draft: sub.filter((i) => i.status === "draft").length,
              deprecated: sub.filter((i) => i.status === "deprecated").length,
            };
          }),
          top_flows: spaceItems.filter((i) => i.category === "flows" && !i.parent_flow_id),
          recent_items: spaceItems.slice(0, 10),
        };
      },
      async getMirrorTree() {
        const spaceFolders = [...folders.values()]
          .filter((f) => f.space_id === spaceId)
          .map((f) => ({ ...f, direct_count: 0, total_count: 0 }));
        const spaceItems = [...items.values()].filter((i) => i.space_id === spaceId);
        return { space_id: spaceId, folders: spaceFolders, items: spaceItems };
      },
      async createMirrorFolder(category: MirrorCategoryType, fp: string, displayName = "", description = "", existOk = false) {
        const norm = normalizeMirrorFolderPath(fp);
        const key = `${spaceId}|${category}|${norm}`;
        const existing = folders.get(key);
        if (existing) {
          if (existOk) return existing;
          throw new MirrorConflictError("folder exists");
        }
        const f: MirrorFolder = {
          id: randomUUID(),
          space_id: spaceId,
          category,
          path: norm,
          display_name: displayName,
          description,
          sort_order: 0,
          created_at: "2026-12-09T00:00:00Z",
          updated_at: "2026-12-09T00:00:00Z",
        };
        folders.set(key, f);
        return f;
      },
      async listMirrorItems(filter: MirrorItemListFilter = {}) {
        return [...items.values()].filter((i) => {
          if (i.space_id !== spaceId) return false;
          if (filter.category && i.category !== filter.category) return false;
          if (filter.parent_flow_id !== undefined && i.parent_flow_id !== filter.parent_flow_id) return false;
          return true;
        });
      },
      async getMirrorItem(id: string) {
        const item = items.get(id);
        return item && item.space_id === spaceId ? item : null;
      },
      async getMirrorItemBySlug(category: MirrorCategoryType, slug: string) {
        const clean = normalizeMirrorSlug(slug);
        for (const item of items.values()) {
          if (item.space_id === spaceId && item.category === category && item.slug === clean) return item;
        }
        return null;
      },
      async batchGetMirrorItems(ids: string[]) {
        return ids.map((id) => items.get(id)).filter((i): i is MirrorItem => Boolean(i && i.space_id === spaceId));
      },
      async createMirrorItem(input: MirrorItemCreateInput) {
        const cat = parseMirrorCategory(input.category);
        const slug = normalizeMirrorSlug(input.slug);
        for (const existing of items.values()) {
          if (existing.space_id === spaceId && existing.category === cat && existing.slug === slug) {
            throw new MirrorConflictError("duplicate slug");
          }
        }
        if (!input.title.trim()) throw new MirrorValidationError("title required");
        const item: MirrorItem = {
          id: input.id ?? randomUUID(),
          space_id: spaceId,
          category: cat,
          folder_path: normalizeMirrorFolderPath(input.folder_path ?? ""),
          slug,
          title: input.title.trim(),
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
          created_at: "2026-12-09T00:00:00Z",
          updated_at: "2026-12-09T00:00:00Z",
        };
        items.set(item.id, item);
        return item;
      },
      async updateMirrorItem(id: string, patch: MirrorItemUpdatePatch) {
        const cur = items.get(id);
        if (!cur || cur.space_id !== spaceId) return null;
        if (patch.expected_version !== undefined && patch.expected_version !== cur.version) {
          throw new MirrorConflictError("version mismatch");
        }
        const definedPatch = Object.fromEntries(
          Object.entries(patch).filter(([, v]) => v !== undefined),
        );
        const next: MirrorItem = {
          ...cur,
          ...definedPatch,
          version: cur.version + 1,
          updated_at: "2026-12-09T01:00:00Z",
        };
        items.set(id, next);
        return next;
      },
      async deleteMirrorItem(id: string) {
        const cur = items.get(id);
        if (!cur || cur.space_id !== spaceId) return false;
        items.delete(id);
        return true;
      },
      async searchMirrorItems(query: string, opts: MirrorSearchOptions = {}): Promise<MirrorSearchHit[]> {
        const q = query.trim().toLowerCase();
        return [...items.values()]
          .filter((i) => {
            if (i.space_id !== spaceId) return false;
            if (opts.category && i.category !== opts.category) return false;
            if (!q) return true;
            const hay = buildMirrorSearchText({
              slug: i.slug,
              title: i.title,
              plain: i.plain,
              aliases: i.aliases,
              payload: i.payload,
              markdown_body: i.markdown_body,
            }).toLowerCase();
            return hay.includes(q);
          })
          .map((i) => ({
            item_id: i.id,
            space_id: i.space_id,
            category: i.category,
            folder_path: i.folder_path,
            slug: i.slug,
            title: i.title,
            subtitle: i.subtitle,
            plain: i.plain,
            status: i.status,
            tags: i.tags,
            snippet: i.plain || i.title,
            score: 5,
            updated_at: i.updated_at,
          }));
      },
      async listMirrorLinks(itemId: string) {
        const all = [...links.values()].filter((l) => l.space_id === spaceId);
        return {
          outgoing: all
            .filter((l) => l.source_item_id === itemId)
            .map((l) => {
              const peer = items.get(l.target_id);
              return {
                ...l,
                direction: "outgoing" as const,
                peer_title: peer?.title ?? l.target_id,
                peer_category: peer?.category,
                peer_slug: peer?.slug,
              };
            }),
          incoming: all
            .filter((l) => l.target_type === "mirror_item" && l.target_id === itemId)
            .map((l) => {
              const peer = items.get(l.source_item_id);
              return {
                ...l,
                direction: "incoming" as const,
                peer_title: peer?.title ?? l.source_item_id,
                peer_category: peer?.category,
                peer_slug: peer?.slug,
              };
            }),
        };
      },
      async createMirrorLink(input: {
        source_item_id: string;
        target_type: MirrorLinkTargetType;
        target_id: string;
        relation?: string;
        meta?: Record<string, unknown>;
      }) {
        const link: MirrorLink = {
          id: randomUUID(),
          space_id: spaceId,
          source_item_id: input.source_item_id,
          target_type: input.target_type,
          target_id: input.target_id,
          relation: input.relation ?? "references",
          auto_derived: false,
          meta: input.meta ?? {},
          created_at: "2026-12-09T00:00:00Z",
        };
        links.set(link.id, link);
        return link;
      },
      async deleteMirrorLink(linkId: string) {
        return links.delete(linkId);
      },
      async syncAutoMirrorLinks(
        sourceItemId: string,
        nextLinks: Array<{ target_type: MirrorLinkTargetType; target_id: string; relation: string; meta?: Record<string, unknown> }>,
      ) {
        for (const [k, v] of links.entries()) {
          if (v.space_id === spaceId && v.source_item_id === sourceItemId && v.auto_derived) {
            links.delete(k);
          }
        }
        for (const l of nextLinks) {
          const link: MirrorLink = {
            id: randomUUID(),
            space_id: spaceId,
            source_item_id: sourceItemId,
            target_type: l.target_type,
            target_id: l.target_id,
            relation: l.relation,
            auto_derived: true,
            meta: l.meta ?? {},
            created_at: "2026-12-09T00:00:00Z",
          };
          links.set(link.id, link);
        }
      },
      async getDocument(id: string) {
        if (id === "doc-wiki-1") {
          return {
            id: "doc-wiki-1",
            relative_path: "wiki/data-pipeline/warehouse/catalog.md",
            filename: "catalog.md",
            title: "DW Catalog",
          };
        }
        return null;
      },
      async getDocumentByRelativePath(relPath: string) {
        if (relPath === "wiki/data-pipeline/warehouse/catalog.md") {
          return {
            id: "doc-wiki-1",
            relative_path: "wiki/data-pipeline/warehouse/catalog.md",
            filename: "catalog.md",
            title: "DW Catalog",
          };
        }
        return null;
      },
      async getMirrorFlowBreadcrumbs(flowId: string) {
        const trail: Array<{ id: string; slug: string; title: string }> = [];
        let cur: string | null = flowId;
        while (cur) {
          const item = items.get(cur);
          if (!item || item.space_id !== spaceId) break;
          trail.push({ id: item.id, slug: item.slug, title: item.title });
          cur = item.parent_flow_id;
        }
        return trail.reverse();
      },
      async deleteMirrorFolder() {
        throw new MirrorNotFoundError("not found");
      },
      forSpace: (nextSpace: string) => buildScoped(nextSpace),
      forSpaces: (spaceIds: string[]) => ({
        spaceIds,
        searchChunks: async () => [],
        searchVector: async () => [],
        searchArchiveFiles: async () => [],
        searchMirrorItems: async (q: string, opts?: MirrorSearchOptions) => {
          const out: MirrorSearchHit[] = [];
          for (const sid of spaceIds) {
            out.push(...(await buildScoped(sid).searchMirrorItems!(q, opts)));
          }
          return out;
        },
      }),
      close: async () => undefined,
    } as unknown as Store;
    return store;
  };

  return buildScoped("default");
}

describe("Mirror HTTP API, Unified Search, Spaces toggle, Skills & MCP", () => {
  it("supports space mirror_enabled, CRUD, flow import/hydration/breadcrumbs, backlinks, and unified search", async () => {
    const db = createFakeMirrorStore();
    const mcpServer = new McpServer("llmwiki", "test");
    mcpServer.setToolPolicy(defaultToolPolicy(true));
    registerMirrorTools((t, h) => mcpServer.registerTool(t, h), db);

    const app = createApp({
      db,
      token: "",
      workspace: "",
      webRoot: "",
      skillsRoot: path.resolve(process.cwd(), "skills"),
      harnessManager: null,
      mcpServer,
      statsCollector: null,
    });

    // 1. Create a new Mirror space with mirror_enabled: true
    const spaceRes = await app.request("/api/v1/spaces", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: "shop-twin", name: "电商蓝图", mirror_enabled: true }),
    });
    expect(spaceRes.status).toBe(201);
    const spaceJson = (await spaceRes.json()) as { id: string; mirror_enabled: boolean };
    expect(spaceJson.mirror_enabled).toBe(true);

    const hdr = { "Content-Type": "application/json", "X-LLMWiki-Space": "shop-twin" };

    // 2. Create child flow first, then import parent L0 flow referencing child via drillDownFlowId
    const childFlowRes = await app.request("/api/v1/mirror/items", {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({
        category: "flows",
        slug: "order-create-detail",
        title: "下单校验子链路",
        plain: "L1 子流程详图",
        payload: {
          spec: {
            meta: { title: "下单校验子链路", width: 1200, height: 500 },
            lanes: [{ id: "lane_sub", label: "下单域", x: 40, y: 80, w: 1100, h: 360 }],
            services: [],
            nodes: [
              { id: "n_in", entity: "CartInput", name: "购物车提交", kind: "entity", lane: "lane_sub", x: 80, y: 160, w: 200, h: 80, plain: "提交入参" },
              { id: "n_chk", entity: "StockCheck", name: "库存校验", kind: "process", lane: "lane_sub", x: 420, y: 160, w: 200, h: 80, plain: "预占库存" },
            ],
            edges: [{ id: "e_sub_1", from: "n_in", to: "n_chk", label: "校验" }],
            concepts: [],
          },
        },
      }),
    });
    expect(childFlowRes.status).toBe(201);
    const childFlow = (await childFlowRes.json()) as MirrorItem;

    // 3. Import parent L0 flow-spec.json
    const importRes = await app.request("/api/v1/mirror/flows/import-spec", {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({
        slug: "trade-e2e",
        folder_path: "trade",
        spec: makeFlowSpec(childFlow.id),
      }),
    });
    expect(importRes.status).toBe(201);
    const importData = (await importRes.json()) as { flow_item: MirrorItem; summary: { created: number } };
    expect(importData.summary.created).toBeGreaterThanOrEqual(3);
    const parentFlowId = importData.flow_item.id;

    // Link child flow parent_flow_id -> parentFlowId
    const reparentRes = await app.request(`/api/v1/mirror/items/${childFlow.id}`, {
      method: "PATCH",
      headers: hdr,
      body: JSON.stringify({ parent_flow_id: parentFlowId, expected_version: 1 }),
    });
    expect(reparentRes.status).toBe(200);

    // 4. Resolve parent flow: hydrated refs, drill_down_flows, child_flows, breadcrumbs
    const resolvedParentRes = await app.request(`/api/v1/mirror/items/${parentFlowId}?resolve=1`, { headers: hdr });
    expect(resolvedParentRes.status).toBe(200);
    const resolvedParent = (await resolvedParentRes.json()) as {
      hydrated: { drill_down_flows: Record<string, { slug: string }>; resolved_items: Record<string, { slug: string }> };
      child_flows: Array<{ id: string }>;
      breadcrumbs: Array<{ slug: string }>;
    };
    expect(resolvedParent.hydrated.drill_down_flows[childFlow.id]?.slug).toBe("order-create-detail");
    expect(Object.keys(resolvedParent.hydrated.resolved_items).length).toBeGreaterThanOrEqual(2);
    expect(resolvedParent.child_flows.map((f) => f.id)).toContain(childFlow.id);

    // Resolve child flow breadcrumbs -> [parent, child]
    const resolvedChildRes = await app.request(`/api/v1/mirror/items/${childFlow.id}?resolve=1`, { headers: hdr });
    const resolvedChild = (await resolvedChildRes.json()) as { breadcrumbs: Array<{ slug: string }> };
    expect(resolvedChild.breadcrumbs.map((b) => b.slug)).toEqual(["trade-e2e", "order-create-detail"]);

    // 5. Backlinks on extracted enum should point back to parent flow
    const enumRes = await app.request("/api/v1/mirror/items/by-slug?category=enums&slug=order-status", { headers: hdr });
    expect(enumRes.status).toBe(200);
    const enumItem = (await enumRes.json()) as MirrorItem;
    const refsRes = await app.request(`/api/v1/mirror/items/${enumItem.id}/references`, { headers: hdr });
    const refsData = (await refsRes.json()) as { incoming: Array<{ source_item_id: string }> };
    expect(refsData.incoming.some((l) => l.source_item_id === parentFlowId)).toBe(true);

    // 6. Unified search scope=mirror & scope=all
    const searchRes = await app.request("/api/v1/search?q=OrderStatus&scope=mirror", { headers: hdr });
    expect(searchRes.status).toBe(200);
    const searchData = (await searchRes.json()) as { mirror_results: MirrorSearchHit[]; mirror_total: number };
    expect(searchData.mirror_total).toBeGreaterThanOrEqual(1);
    expect(searchData.mirror_results[0]?.slug).toBe("order-status");

    // 7. Built-in skills llmwiki-mirror, llmwiki-arch-atlas, llmwiki-flow-atlas, llmwiki-matrix-atlas are served (self-contained, zero external scripts)
    const skillsIndexRes = await app.request("/api/v1/skills");
    expect(skillsIndexRes.status).toBe(200);
    const skillsIndex = (await skillsIndexRes.json()) as {
      skills: Array<{ name: string; url: string; url_zh?: string }>;
    };
    const skillNames = skillsIndex.skills.map((s) => s.name);
    expect(skillNames).toContain("llmwiki-mirror");
    expect(skillNames).toContain("llmwiki-arch-atlas");
    expect(skillNames).toContain("llmwiki-flow-atlas");
    expect(skillNames).toContain("llmwiki-matrix-atlas");

    const skillRes = await app.request("/skills/llmwiki-mirror.zh.md");
    expect(skillRes.status).toBe(200);
    const skillZh = await skillRes.text();
    expect(skillZh).toContain("蓝图");
    expect(skillZh).toContain("meta.mode");
    expect(skillZh).toContain("llmwiki-arch-atlas");
    expect(skillZh).toContain("llmwiki-flow-atlas");
    expect(skillZh).toContain("llmwiki-matrix-atlas");
    expect(skillZh).toContain("/api/v1/mirror/flows/layout");
    expect(skillZh).toContain("语义准入判断门");
    expect(skillZh).not.toContain("build_atlas.py");
    expect(skillZh).not.toContain("solo-skills");

    const skillEnRes = await app.request("/skills/llmwiki-mirror.md");
    expect(skillEnRes.status).toBe(200);
    const skillEn = await skillEnRes.text();
    expect(skillEn).toContain("meta.mode");
    expect(skillEn).toContain("llmwiki-arch-atlas");
    expect(skillEn).toContain("llmwiki-flow-atlas");
    expect(skillEn).toContain("llmwiki-matrix-atlas");
    expect(skillEn).toContain("/api/v1/mirror/flows/layout");
    expect(skillEn).toContain("Semantic Admission Gate");
    expect(skillEn).not.toContain("build_atlas.py");
    expect(skillEn).not.toContain("solo-skills");

    for (const path of [
      "/skills/llmwiki-arch-atlas.md",
      "/skills/llmwiki-arch-atlas.zh.md",
      "/skills/llmwiki-flow-atlas.md",
      "/skills/llmwiki-flow-atlas.zh.md",
      "/skills/llmwiki-matrix-atlas.md",
      "/skills/llmwiki-matrix-atlas.zh.md",
    ]) {
      const r = await app.request(path);
      expect(r.status, `expected 200 for ${path}`).toBe(200);
      const body = await r.text();
      expect(body).not.toContain("build_atlas.py");
      expect(body).not.toContain("solo-skills");
    }

    const entryZhRes = await app.request("/skills/llmwiki.zh.md");
    expect(entryZhRes.status).toBe(200);
    const entryZhText = await entryZhRes.text();
    expect(entryZhText).toContain("llmwiki-mirror.zh.md");
    expect(entryZhText).toContain("llmwiki-arch-atlas.zh.md");
    expect(entryZhText).toContain("llmwiki-flow-atlas.zh.md");
    expect(entryZhText).toContain("llmwiki-matrix-atlas.zh.md");

    const entryEnRes = await app.request("/skill.md");
    expect(entryEnRes.status).toBe(200);
    const entryEnText = await entryEnRes.text();
    expect(entryEnText).toContain("llmwiki-mirror.md");
    expect(entryEnText).toContain("llmwiki-arch-atlas.md");
    expect(entryEnText).toContain("llmwiki-flow-atlas.md");
    expect(entryEnText).toContain("llmwiki-matrix-atlas.md");

    // 7b. Validate, layout (pass-through), import, and resolve a Wide Matrix Atlas (diagramType="matrix") over HTTP
    const matrixSpec = {
      meta: {
        title: "Order Fulfillment Wide Matrix",
        subtitle: "Channel -> Warehouse -> Settlement",
        diagramType: "matrix",
        mode: "standard",
      },
      configs: {
        order_routing_rules: {
          title: "Order Routing Rules",
          source: "config/order_routing.json",
          format: "json",
          content: JSON.stringify([{ channel: "web", warehouse: "WH-EAST" }]),
        },
      },
      concepts: [
        { id: "c_order_draft", cat: "entity", name: "OrderDraft", plain: "Customer order draft" },
      ],
      matrix: {
        mergeCols: [0],
        columns: [
          { id: "c_in", num: "1", title: "Channel", entity: "OrderDraft", phase: "Intake", phaseTone: "indigo" },
          { id: "c_wh", num: "2", title: "Warehouse", entity: "FulfillmentPlan", phase: "Fulfillment", phaseTone: "emerald" },
        ],
        bridges: [
          {
            id: "b_route",
            afterCol: 0,
            short: "route",
            hopTag: "1->2",
            fromLabel: "OrderDraft",
            toLabel: "FulfillmentPlan",
            title: "Route to Warehouse",
            rules: ["Lookup warehouse via order_routing_rules"],
            configKeys: ["order_routing_rules"],
          },
        ],
        rows: [
          {
            id: "r_web",
            group: "Web",
            mergeKey: "web",
            cells: ["Web Storefront", "WH-EAST"],
            configMatchers: { order_routing_rules: ["web"] },
          },
        ],
      },
    };
    const matrixValRes = await app.request("/api/v1/mirror/flows/validate", {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({ category: "flows", spec: matrixSpec }),
    });
    expect(matrixValRes.status).toBe(200);
    const matrixValBody = (await matrixValRes.json()) as { valid: boolean; diagramType: string };
    expect(matrixValBody.valid).toBe(true);
    expect(matrixValBody.diagramType).toBe("matrix");

    const matrixImportRes = await app.request("/api/v1/mirror/flows/import-spec", {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({
        target_category: "flows",
        slug: "order-fulfillment-matrix",
        spec: matrixSpec,
      }),
    });
    expect(matrixImportRes.status).toBe(201);
    const matrixImported = (await matrixImportRes.json()) as { flow_item: MirrorItem };
    const matrixReadRes = await app.request(`/api/v1/mirror/items/${matrixImported.flow_item.id}?resolve=1`, { headers: hdr });
    expect(matrixReadRes.status).toBe(200);
    const matrixResolved = (await matrixReadRes.json()) as { hydrated?: { spec?: { meta?: { diagramType?: string }; matrix?: { columns?: Array<{ refItemId?: string }> } } } };
    expect(matrixResolved.hydrated?.spec?.meta?.diagramType).toBe("matrix");
    expect(matrixResolved.hydrated?.spec?.matrix?.columns?.[0]?.refItemId).toBeTruthy();

    // 8. Import an architecture Flow Atlas with hierarchy and verify resolve=1
    const archParentRes = await app.request("/api/v1/mirror/flows/import-spec", {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({
        target_category: "architecture",
        slug: "shop-overall-arch",
        title: "电商整体架构",
        spec: makeFlowSpec(parentFlowId),
      }),
    });
    expect(archParentRes.status).toBe(201);
    const archParent = ((await archParentRes.json()) as { flow_item: MirrorItem }).flow_item;
    expect(archParent.category).toBe("architecture");

    const archChildRes = await app.request("/api/v1/mirror/items", {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({
        category: "architecture",
        slug: "trade-sub-arch",
        title: "交易子域架构",
        parent_flow_id: archParent.id,
        payload: {
          spec: {
            meta: { title: "交易子域架构", width: 1200, height: 500 },
            lanes: [
              { id: "lane_api", label: "接口层", x: 40, y: 60, w: 1100, h: 180 },
              { id: "lane_domain", label: "领域层", x: 40, y: 260, w: 1100, h: 180 },
            ],
            services: [],
            nodes: [
              { id: "n_api", entity: "TradeGateway", name: "交易网关", kind: "hub", lane: "lane_api", x: 100, y: 100, w: 200, h: 80, plain: "统一交易入口" },
              { id: "n_dom", entity: "OrderEngine", name: "订单引擎", kind: "process", lane: "lane_domain", x: 100, y: 300, w: 200, h: 80, plain: "订单状态机核心" },
            ],
            edges: [{ id: "e_arch_1", from: "n_api", to: "n_dom", label: "RPC" }],
            concepts: [],
          },
        },
      }),
    });
    expect(archChildRes.status).toBe(201);
    const archChild = (await archChildRes.json()) as MirrorItem;

    const resolvedArchRes = await app.request(`/api/v1/mirror/items/${archParent.id}?resolve=1`, { headers: hdr });
    expect(resolvedArchRes.status).toBe(200);
    const resolvedArch = (await resolvedArchRes.json()) as {
      hydrated: { drill_down_flows: Record<string, { category: string; slug: string }> };
      child_flows: Array<{ id: string }>;
    };
    expect(resolvedArch.hydrated.drill_down_flows[parentFlowId]).toMatchObject({
      category: "flows",
      slug: "trade-e2e",
    });
    expect(resolvedArch.child_flows.map((c) => c.id)).toContain(archChild.id);

    // 9. MCP tool mirror_search works via POST /mcp
    const mcpRes = await app.request("/mcp", {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "mirror_search", arguments: { query: "OrderStatus", mode: "keyword" } },
      }),
    });
    expect(mcpRes.status).toBe(200);
    const mcpJson = (await mcpRes.json()) as { result: { content: Array<{ text: string }> } };
    expect(mcpJson.result.content[0]?.text).toContain("order-status");

    // 10. Chat local readonly tools (search scope=mirror & mirror_read coordinate-free summary)
    const { executeLocalReadonlyTool } = await import("../mcp/local_tools.js");
    const spaceDb = db.forSpace!("shop-twin");
    const localSearchOut = await executeLocalReadonlyTool("", spaceDb, "search", {
      mode: "search",
      query: "电商整体架构",
      scope: "mirror",
      search_mode: "keyword",
    });
    expect(localSearchOut).toContain("architecture/shop-overall-arch");

    const localReadOut = await executeLocalReadonlyTool("", spaceDb, "mirror_read", {
      category: "architecture",
      slug: "shop-overall-arch",
    });
    expect(localReadOut).toContain("# [Mirror/architecture] 电商整体架构");
    expect(localReadOut).toContain("## Nodes");
    expect(localReadOut).toContain("drill->flows/trade-e2e");

    // 11. Enforce canonical kebab-case path & display_name on mirror folder creation
    const nonKebabRes = await app.request("/api/v1/mirror/folders", {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({ category: "entities", path: "交易/订单", display_name: "交易订单" }),
    });
    expect(nonKebabRes.status).toBe(400);

    const validFolderRes = await app.request("/api/v1/mirror/folders", {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({ category: "entities", path: "trade/order", display_name: "交易订单", description: "订单域实体" }),
    });
    expect(validFolderRes.status).toBe(201);

    // 12. Guardrails: reject non-diagram writes to architecture across HTTP create, update, batch, import-spec, validate, and MCP upsert
    const missingSpecCreate = await app.request("/api/v1/mirror/items", {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({
        category: "architecture",
        slug: "prose-arch-doc",
        title: "一篇普通架构说明文档",
        markdown_body: "# 架构说明\n这里只有文字没有架构图。",
      }),
    });
    expect(missingSpecCreate.status).toBe(400);
    const missingSpecJson = (await missingSpecCreate.json()) as { error: string; validation: { errors: Array<{ code: string }> } };
    expect(missingSpecJson.error).toContain("ATLAS_SPEC_REQUIRED");
    expect(missingSpecJson.validation.errors[0]?.code).toBe("ATLAS_SPEC_REQUIRED");

    const legacyNodeSpec = {
      meta: { title: "单服务伪图", width: 1200, height: 520 },
      lanes: [{ id: "lane_main", label: "service", x: 40, y: 80, w: 1120, h: 380 }],
      services: [],
      nodes: [
        { id: "node_legacy", entity: "single-svc", name: "single-svc", kind: "process", lane: "lane_main", x: 120, y: 160, w: 260, h: 84 },
      ],
      edges: [],
      concepts: [],
    };

    const legacyCreate = await app.request("/api/v1/mirror/items", {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({
        category: "architecture",
        slug: "single-svc-stub",
        title: "single-svc",
        payload: { spec: legacyNodeSpec },
      }),
    });
    expect(legacyCreate.status).toBe(400);
    const legacyCreateJson = (await legacyCreate.json()) as { validation: { errors: Array<{ code: string }> } };
    expect(legacyCreateJson.validation.errors.map((e) => e.code)).toEqual(
      expect.arrayContaining(["ATLAS_LEGACY_PLACEHOLDER", "ATLAS_NOT_A_DIAGRAM"]),
    );

    // PATCH metadata-only on existing architecture succeeds, but PATCH with empty/legacy payload fails
    const metaPatch = await app.request(`/api/v1/mirror/items/${archChild.id}`, {
      method: "PATCH",
      headers: hdr,
      body: JSON.stringify({ tags: ["core-arch"] }),
    });
    expect(metaPatch.status).toBe(200);

    const badPayloadPatch = await app.request(`/api/v1/mirror/items/${archChild.id}`, {
      method: "PATCH",
      headers: hdr,
      body: JSON.stringify({ payload: { spec: legacyNodeSpec } }),
    });
    expect(badPayloadPatch.status).toBe(400);

    // Batch upsert cannot bypass diagram validation (even on dry_run)
    const badBatch = await app.request("/api/v1/mirror/items/batch", {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({
        dry_run: true,
        operations: [
          { action: "upsert", category: "architecture", slug: "batch-fake-arch", title: "批量假架构", payload: {} },
        ],
      }),
    });
    expect(badBatch.status).toBe(400);

    // import-spec into architecture rejects single-node stubs
    const badImport = await app.request("/api/v1/mirror/flows/import-spec", {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({
        target_category: "architecture",
        slug: "import-fake-arch",
        spec: legacyNodeSpec,
      }),
    });
    expect(badImport.status).toBe(400);

    // validate endpoint respects category & markdown_body
    const validateRes = await app.request("/api/v1/mirror/flows/validate", {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({
        category: "architecture",
        spec: legacyNodeSpec,
        markdown_body: "长文".repeat(1200),
      }),
    });
    expect(validateRes.status).toBe(200);
    const validateJson = (await validateRes.json()) as {
      valid: boolean;
      errors: Array<{ code: string }>;
      warnings: Array<{ code: string }>;
    };
    expect(validateJson.valid).toBe(false);
    expect(validateJson.errors.map((e) => e.code)).toContain("ATLAS_NOT_A_DIAGRAM");
    expect(validateJson.warnings.map((w) => w.code)).toContain("ATLAS_NARRATIVE_HEAVY");

    // MCP mirror_upsert also blocks non-diagram architecture creation
    const mcpBadUpsert = await app.request("/mcp", {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "mirror_upsert",
          arguments: {
            category: "architecture",
            slug: "mcp-prose-arch",
            title: "MCP 纯文字架构",
            markdown_body: "只有文字没有图",
          },
        },
      }),
    });
    expect(mcpBadUpsert.status).toBe(200);
    const mcpBadJson = (await mcpBadUpsert.json()) as { result: { content: Array<{ text: string }> } };
    expect(mcpBadJson.result.content[0]?.text).toContain("ATLAS_SPEC_REQUIRED");

    // 10. Built-in /api/v1/mirror/flows/layout + logical 2D architecture import + MCP mirror_layout_spec
    const logicalArch = {
      meta: {
        title: "示例多维分层系统架构",
        subtitle: "在线层 x 离线层 x 基础设施底座",
        diagramType: "architecture",
        mode: "standard",
      },
      lanes: [
        { id: "layer_online", label: "在线交易层", shortLabel: "在线层", role: "layer", band: 0 },
        { id: "zone_edge", label: "接入域", shortLabel: "接入", role: "zone", parent: "layer_online", col: 0 },
        { id: "zone_engine", label: "引擎域", shortLabel: "引擎", role: "zone", parent: "layer_online", col: 1 },
        { id: "layer_offline", label: "离线数据层", shortLabel: "离线层", role: "layer", band: 1 },
        { id: "layer_infra", label: "多云基础设施底座", shortLabel: "底座", role: "infra" },
      ],
      nodes: [
        { id: "n_gw", entity: "ApiGateway", name: "流量网关", kind: "process", archRole: "entry", lane: "zone_edge", milestone: true, plain: "统一流量入口" },
        { id: "n_eng", entity: "CoreEngine", name: "核心引擎", kind: "process", archRole: "engine", lane: "zone_engine", milestone: true, plain: "核心决策与计算" },
        { id: "n_dw", entity: "BatchWarehouse", name: "离线数仓", kind: "hub", archRole: "storage", lane: "layer_offline", plain: "离线分析与模型样本" },
        { id: "n_k8s", entity: "ClusterBase", name: "容器集群", kind: "hub", archRole: "infra", lane: "layer_infra", plain: "弹性编排与监控底座" },
      ],
      edges: [
        { id: "e_gw_eng", from: "n_gw", to: "n_eng", label: "RPC", edgeKind: "sync", plain: "同步请求" },
        { id: "e_eng_dw", from: "n_eng", to: "n_dw", edgeKind: "async", plain: "异步日志落仓" },
        { id: "e_dw_eng", from: "n_dw", to: "n_eng", label: "模型回推", dashed: true, edgeKind: "feedback", plain: "模型更新回流" },
      ],
      services: [],
      concepts: [],
    };

    const layoutRes = await app.request("/api/v1/mirror/flows/layout", {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({ category: "architecture", spec: logicalArch }),
    });
    expect(layoutRes.status).toBe(200);
    const layoutJson = (await layoutRes.json()) as {
      spec: { meta: { diagramType: string; width: number; height: number }; nodes: Array<{ x: number; y: number }> };
      layout_applied: boolean;
      diagram_type: string;
      validation: { valid: boolean; diagramType: string; errors: unknown[]; warnings: unknown[] };
    };
    expect(layoutJson.layout_applied).toBe(true);
    expect(layoutJson.diagram_type).toBe("architecture");
    expect(layoutJson.validation.valid).toBe(true);
    expect(layoutJson.validation.diagramType).toBe("architecture");
    expect(layoutJson.validation.errors).toEqual([]);
    expect(layoutJson.validation.warnings).toEqual([]);
    expect(layoutJson.spec.meta.diagramType).toBe("architecture");
    expect(layoutJson.spec.nodes.every((n) => typeof n.x === "number" && typeof n.y === "number")).toBe(true);

    // Import logical 2D architecture spec directly without pre-computed coordinates
    const archLogicalImportRes = await app.request("/api/v1/mirror/flows/import-spec", {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({
        target_category: "architecture",
        slug: "logical-2d-arch",
        spec: logicalArch,
      }),
    });
    expect(archLogicalImportRes.status).toBe(201);
    const archLogicalImportJson = (await archLogicalImportRes.json()) as {
      layout_applied: boolean;
      flow_item: { id: string; category: string; payload: { spec: { meta: { diagramType: string } } } };
    };
    expect(archLogicalImportJson.layout_applied).toBe(true);
    expect(archLogicalImportJson.flow_item.category).toBe("architecture");
    expect(archLogicalImportJson.flow_item.payload.spec.meta.diagramType).toBe("architecture");

    // MCP mirror_layout_spec works without mutating state
    const mcpLayoutRes = await app.request("/mcp", {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "mirror_layout_spec",
          arguments: { category: "architecture", spec: logicalArch },
        },
      }),
    });
    expect(mcpLayoutRes.status).toBe(200);
    const mcpLayoutJson = (await mcpLayoutRes.json()) as { result: { content: Array<{ text: string }> } };
    const mcpLayoutPayload = JSON.parse(mcpLayoutJson.result.content[0]!.text) as {
      validation: { valid: boolean; diagramType: string };
    };
    expect(mcpLayoutPayload.validation.valid).toBe(true);
    expect(mcpLayoutPayload.validation.diagramType).toBe("architecture");

    // 14. import-spec preserves explicit plain, supports batch flows[] + drillDownFlowSlug + parent_flow_slug,
    //     and ?resolve=1 lazily resolves drillDownFlowSlug when L0 is imported before L1
    const l0Spec = makeFlowSpec();
    (l0Spec.nodes[0] as Record<string, unknown>).drillDownFlowSlug = "batch-l1-subflow";
    const l1Spec = makeFlowSpec();
    l1Spec.meta.title = "批量子流程 L1";
    l1Spec.meta.subtitle = "L1 子流程默认副标题";

    const batchRes = await app.request("/api/v1/mirror/flows/import-spec", {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({
        extract_assets: false,
        flows: [
          {
            slug: "batch-l0-parent",
            title: "批量主流程 L0",
            plain: "显式传入的 L0 白话摘要",
            spec: l0Spec,
          },
          {
            slug: "batch-l1-subflow",
            title: "批量子流程 L1",
            parent_flow_slug: "batch-l0-parent",
            spec: l1Spec,
          },
        ],
      }),
    });
    expect(batchRes.status).toBe(201);
    const batchJson = (await batchRes.json()) as {
      valid: boolean;
      items: Array<{ flow_item: MirrorItem }>;
    };
    expect(batchJson.valid).toBe(true);
    expect(batchJson.items).toHaveLength(2);
    const batchL0 = batchJson.items[0]!.flow_item;
    const batchL1 = batchJson.items[1]!.flow_item;
    expect(batchL0.plain).toBe("显式传入的 L0 白话摘要");
    expect(batchL1.plain).toBe("L1 子流程默认副标题");
    expect(batchL1.parent_flow_id).toBe(batchL0.id);

    // Lazy resolve=1 for L0 imported BEFORE L1 (no batch)
    const lazyParentSpec = makeFlowSpec();
    (lazyParentSpec.nodes[0] as Record<string, unknown>).drillDownFlowSlug = "later-created-child";
    const lazyParentRes = await app.request("/api/v1/mirror/flows/import-spec", {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({
        slug: "lazy-parent-flow",
        plain: "先导入的父流程",
        extract_assets: false,
        spec: lazyParentSpec,
      }),
    });
    expect(lazyParentRes.status).toBe(201);
    const lazyParent = ((await lazyParentRes.json()) as { flow_item: MirrorItem }).flow_item;
    expect(lazyParent.plain).toBe("先导入的父流程");

    const laterChildRes = await app.request("/api/v1/mirror/flows/import-spec", {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({
        slug: "later-created-child",
        parent_flow_slug: "lazy-parent-flow",
        extract_assets: false,
        spec: makeFlowSpec(),
      }),
    });
    expect(laterChildRes.status).toBe(201);
    const laterChild = ((await laterChildRes.json()) as { flow_item: MirrorItem }).flow_item;
    expect(laterChild.parent_flow_id).toBe(lazyParent.id);

    const lazyResolvedRes = await app.request(`/api/v1/mirror/items/${lazyParent.id}?resolve=1`, { headers: hdr });
    expect(lazyResolvedRes.status).toBe(200);
    const lazyResolved = (await lazyResolvedRes.json()) as {
      hydrated: {
        spec: { nodes: Array<{ drillDownFlowId?: string }> };
        drill_down_flows: Record<string, { slug: string }>;
      };
    };
    expect(lazyResolved.hydrated.spec.nodes[0]?.drillDownFlowId).toBe(laterChild.id);
    expect(lazyResolved.hydrated.drill_down_flows[laterChild.id]?.slug).toBe("later-created-child");

    // 15. Full atlas payload PATCH requires expected_version (428), while node_patches merges cleanly
    const archId = archLogicalImportJson.flow_item.id;
    const noVerRes = await app.request(`/api/v1/mirror/items/${archId}`, {
      method: "PATCH",
      headers: hdr,
      body: JSON.stringify({ payload: { spec: layoutJson.spec } }),
    });
    expect(noVerRes.status).toBe(428);
    const noVerJson = (await noVerRes.json()) as { code: string; current_version: number };
    expect(noVerJson.code).toBe("PRECONDITION_REQUIRED");
    expect(noVerJson.current_version).toBe(1);

    // node_patches merges single node drillDownFlowId without touching sibling nodes
    const nodePatchRes = await app.request(`/api/v1/mirror/items/${archId}`, {
      method: "PATCH",
      headers: hdr,
      body: JSON.stringify({
        expected_version: 1,
        node_patches: [{ node_id: "n_dw", drillDownFlowId: parentFlowId, drillDownFlowSlug: "trade-e2e" }],
      }),
    });
    expect(nodePatchRes.status).toBe(200);
    const nodePatchJson = (await nodePatchRes.json()) as {
      version: number;
      payload: { spec: { nodes: Array<{ id: string; drillDownFlowId?: string; drillDownFlowSlug?: string }> } };
    };
    expect(nodePatchJson.version).toBe(2);
    const dwNode = nodePatchJson.payload.spec.nodes.find((n) => n.id === "n_dw");
    const gwNode = nodePatchJson.payload.spec.nodes.find((n) => n.id === "n_gw");
    expect(dwNode?.drillDownFlowId).toBe(parentFlowId);
    expect(dwNode?.drillDownFlowSlug).toBe("trade-e2e");
    expect(gwNode?.drillDownFlowId).toBeUndefined();

    // Stale expected_version on node_patches returns 409
    const staleNodePatchRes = await app.request(`/api/v1/mirror/items/${archId}`, {
      method: "PATCH",
      headers: hdr,
      body: JSON.stringify({
        expected_version: 1,
        node_patches: [{ node_id: "n_dw", drillDownFlowId: null }],
      }),
    });
    expect(staleNodePatchRes.status).toBe(409);

    // Unknown node_id returns 400
    const badNodePatchRes = await app.request(`/api/v1/mirror/items/${archId}`, {
      method: "PATCH",
      headers: hdr,
      body: JSON.stringify({
        node_patches: [{ node_id: "no_such_node", drillDownFlowId: parentFlowId }],
      }),
    });
    expect(badNodePatchRes.status).toBe(400);

    // 16. import-spec with documented_by validates missing doc on dry_run and creates/reuses link in one step
    const missingDocImport = await app.request("/api/v1/mirror/flows/import-spec", {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({
        target_category: "architecture",
        slug: "logical-2d-arch",
        spec: logicalArch,
        dry_run: true,
        documented_by: ["wiki/data-pipeline/warehouse/does-not-exist.md"],
      }),
    });
    expect(missingDocImport.status).toBe(400);
    const missingDocJson = (await missingDocImport.json()) as { validation: { errors: Array<{ code: string }> } };
    expect(missingDocJson.validation.errors.map((e) => e.code)).toContain("DOCUMENTED_BY_NOT_FOUND");

    const oneStepImport = await app.request("/api/v1/mirror/flows/import-spec", {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({
        target_category: "architecture",
        slug: "logical-2d-arch",
        spec: logicalArch,
        documented_by: ["data-pipeline/warehouse/catalog.md"],
      }),
    });
    expect(oneStepImport.status).toBe(201);
    const oneStepJson = (await oneStepImport.json()) as {
      linked_documents: Array<{ doc_id: string; relative_path: string; action: string; link_id?: string }>;
    };
    expect(oneStepJson.linked_documents).toHaveLength(1);
    expect(oneStepJson.linked_documents[0]?.doc_id).toBe("doc-wiki-1");
    expect(oneStepJson.linked_documents[0]?.action).toBe("create");
    expect(oneStepJson.linked_documents[0]?.link_id).toBeTruthy();

    // Re-importing same documented_by reuses existing link idempotently
    const oneStepReuse = await app.request("/api/v1/mirror/flows/import-spec", {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({
        target_category: "architecture",
        slug: "logical-2d-arch",
        spec: logicalArch,
        documented_by: ["doc-wiki-1"],
      }),
    });
    expect(oneStepReuse.status).toBe(201);
    const oneStepReuseJson = (await oneStepReuse.json()) as {
      linked_documents: Array<{ doc_id: string; action: string; link_id?: string }>;
    };
    expect(oneStepReuseJson.linked_documents[0]?.action).toBe("reuse");
    expect(oneStepReuseJson.linked_documents[0]?.link_id).toBe(oneStepJson.linked_documents[0]?.link_id);

    // 17. Free Canvas (category="canvas"): layout, declarative batch import, recursive hydration,
    //     multi-parent used_by, 428/409 optimistic lock, DFS cycle rejection, and MCP tools
    const canvasFolderRes = await app.request("/api/v1/mirror/folders", {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({
        category: "canvas",
        path: "commerce",
        display_name: "电商主业务",
        description: "电商履约与支付域自由画布模块",
      }),
    });
    expect(canvasFolderRes.status).toBe(201);

    const canvasLayoutRes = await app.request("/api/v1/mirror/canvas/layout", {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({
        payload: {
          moduleKind: "project",
          canvas: {
            groups: [{ id: "g_core", title: "核心域" }],
            nodes: [
              { id: "n1", nodeType: "module", targetSlug: "pay-core", displayMode: "nested", parentGroupId: "g_core" },
              { id: "n2", nodeType: "module", targetSlug: "risk-shared", displayMode: "card", parentGroupId: "g_core" },
            ],
            edges: [{ id: "e1", from: "n2", to: "n1", edgeKind: "control", label: "PASS" }],
          },
        },
      }),
    });
    expect(canvasLayoutRes.status).toBe(200);
    const canvasLayoutJson = (await canvasLayoutRes.json()) as {
      layout_applied: boolean;
      validation: { valid: boolean };
      payload: { canvas: { nodes: Array<{ x: number; y: number; w: number; h: number }> } };
    };
    expect(canvasLayoutJson.layout_applied).toBe(true);
    expect(canvasLayoutJson.validation.valid).toBe(true);
    expect(canvasLayoutJson.payload.canvas.nodes.every((n) => typeof n.x === "number" && n.w >= 120)).toBe(true);

    // Declarative batch import with forward slugs + multi-parent reuse of risk-shared
    const canvasImportPayload = {
      folder_path: "commerce",
      conflict_strategy: "update",
      modules: [
        {
          slug: "commerce-root",
          title: "多项目交易全景",
          folder_path: "",
          plain: "顶层总入口画布",
          payload: {
            moduleKind: "project",
            tone: "indigo",
            logic: { summary: "总览全链路业务" },
            canvas: {
              defaultExpandDepth: 2,
              groups: [{ id: "g_trade", title: "交易主干" }],
              nodes: [
                { id: "n_pay", nodeType: "module", targetSlug: "pay-core", displayMode: "nested", parentGroupId: "g_trade" },
                { id: "n_risk", nodeType: "module", targetSlug: "risk-shared", displayMode: "card", parentGroupId: "g_trade", roleLabel: "下单风控" },
              ],
              edges: [{ id: "e_rp", from: "n_risk", to: "n_pay", edgeKind: "control", label: "放行" }],
            },
          },
        },
        {
          slug: "pay-core",
          title: "支付清算核心",
          plain: "嵌套子模块示例",
          payload: {
            moduleKind: "domain",
            tone: "teal",
            logic: {
              rules: [{ id: "r1", title: "防重扣", condition: "order_id 已支付", action: "幂等返回", severity: "guard" }],
            },
            canvas: {
              nodes: [
                { id: "n_risk_pay", nodeType: "module", targetSlug: "risk-shared", displayMode: "card", roleLabel: "支付复核" },
              ],
              edges: [],
            },
          },
        },
        {
          slug: "risk-shared",
          title: "共享风控引擎",
          plain: "被多个画布共同引用的原子风控模块",
          payload: {
            moduleKind: "rule",
            tone: "amber",
            logic: {
              inputs: "RiskRequest",
              outputs: "PASS | REVIEW | REJECT",
              rules: [{ id: "r_hi", title: "大额复核", condition: "amount > 50000", action: "转人工复核", severity: "guard" }],
            },
          },
        },
      ],
    };

    const dryImportRes = await app.request("/api/v1/mirror/canvas/import", {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({ ...canvasImportPayload, dry_run: true }),
    });
    expect(dryImportRes.status).toBe(200);
    const dryImportJson = (await dryImportRes.json()) as { dry_run: boolean; valid: boolean; summary: { created: number } };
    expect(dryImportJson.dry_run).toBe(true);
    expect(dryImportJson.valid).toBe(true);
    expect(dryImportJson.summary.created).toBe(3);

    const realImportRes = await app.request("/api/v1/mirror/canvas/import", {
      method: "POST",
      headers: hdr,
      body: JSON.stringify(canvasImportPayload),
    });
    expect(realImportRes.status).toBe(201);
    const realImportJson = (await realImportRes.json()) as {
      valid: boolean;
      items: Array<{ slug: string; id: string }>;
    };
    expect(realImportJson.valid).toBe(true);
    const rootCanvasId = realImportJson.items.find((i) => i.slug === "commerce-root")!.id;
    const payCoreId = realImportJson.items.find((i) => i.slug === "pay-core")!.id;
    const riskSharedId = realImportJson.items.find((i) => i.slug === "risk-shared")!.id;

    // Resolve root canvas recursively (depth=2) -> gets pay-core AND risk-shared
    const rootResolveRes = await app.request(`/api/v1/mirror/items/${rootCanvasId}?resolve=1&depth=2`, { headers: hdr });
    expect(rootResolveRes.status).toBe(200);
    const rootResolved = (await rootResolveRes.json()) as {
      canvas_hydrated: {
        modules: Record<string, { title: string; stats: { ruleCount: number } }>;
        total_resolved: number;
      };
    };
    expect(rootResolved.canvas_hydrated.modules[payCoreId]?.title).toBe("支付清算核心");
    expect(rootResolved.canvas_hydrated.modules[riskSharedId]?.title).toBe("共享风控引擎");
    expect(rootResolved.canvas_hydrated.modules[riskSharedId]?.stats.ruleCount).toBe(1);

    // Multi-parent used_by on shared module lists BOTH commerce-root and pay-core
    const riskResolveRes = await app.request(`/api/v1/mirror/items/${riskSharedId}?resolve=1`, { headers: hdr });
    expect(riskResolveRes.status).toBe(200);
    const riskResolved = (await riskResolveRes.json()) as {
      version: number;
      canvas_hydrated: { used_by: Array<{ source_item_id: string; role_label?: string }> };
    };
    const usedByIds = riskResolved.canvas_hydrated.used_by.map((u) => u.source_item_id);
    expect(usedByIds).toContain(rootCanvasId);
    expect(usedByIds).toContain(payCoreId);

    // Replacing canvas payload without expected_version returns 428
    const missingVerCanvas = await app.request(`/api/v1/mirror/items/${riskSharedId}`, {
      method: "PATCH",
      headers: hdr,
      body: JSON.stringify({ payload: { moduleKind: "rule" } }),
    });
    expect(missingVerCanvas.status).toBe(428);

    // Attempting indirect nesting cycle (pay-core nesting commerce-root) is rejected with 400
    const payDetailRes = await app.request(`/api/v1/mirror/items/${payCoreId}`, { headers: hdr });
    const payDetail = (await payDetailRes.json()) as { version: number };
    const cyclePatchRes = await app.request(`/api/v1/mirror/items/${payCoreId}`, {
      method: "PATCH",
      headers: hdr,
      body: JSON.stringify({
        expected_version: payDetail.version,
        payload: {
          moduleKind: "domain",
          canvas: {
            gridSize: 12,
            defaultExpandDepth: 1,
            groups: [],
            nodes: [
              { id: "n_bad", nodeType: "module", targetId: rootCanvasId, displayMode: "nested", x: 60, y: 60, w: 360, h: 240 },
            ],
            edges: [],
          },
        },
      }),
    });
    expect(cyclePatchRes.status).toBe(400);
    const cyclePatchJson = (await cyclePatchRes.json()) as { error: string; cycle?: string[] };
    expect(cyclePatchJson.error).toContain("CANVAS_NESTING_CYCLE");
    expect(cyclePatchJson.cycle?.length).toBeGreaterThanOrEqual(3);

    // MCP mirror_layout_canvas and mirror_import_canvas work end-to-end
    const mcpCanvasLayoutRes = await app.request("/mcp", {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 10,
        method: "tools/call",
        params: {
          name: "mirror_layout_canvas",
          arguments: {
            payload: {
              moduleKind: "capability",
              canvas: {
                nodes: [{ id: "n_a", nodeType: "note", title: "Note A", body: "Hello" }],
                edges: [],
              },
            },
          },
        },
      }),
    });
    expect(mcpCanvasLayoutRes.status).toBe(200);
    const mcpCanvasLayoutJson = (await mcpCanvasLayoutRes.json()) as { result: { content: Array<{ text: string }> } };
    expect(JSON.parse(mcpCanvasLayoutJson.result.content[0]!.text).validation.valid).toBe(true);

    const mcpCanvasImportRes = await app.request("/mcp", {
      method: "POST",
      headers: hdr,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 11,
        method: "tools/call",
        params: {
          name: "mirror_import_canvas",
          arguments: {
            dry_run: true,
            modules: [{ slug: "mcp-mod", title: "MCP Module", payload: { moduleKind: "service" } }],
          },
        },
      }),
    });
    expect(mcpCanvasImportRes.status).toBe(200);
    const mcpCanvasImportJson = (await mcpCanvasImportRes.json()) as { result: { content: Array<{ text: string }> } };
    expect(JSON.parse(mcpCanvasImportJson.result.content[0]!.text).valid).toBe(true);
  });
});
