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
      async getConfig() {
        return "";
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
      publicWiki: false,
      noMcp: false,
      mcpAllowWrite: true,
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
        payload: { spec: { meta: { title: "下单校验子链路", width: 1200, height: 500 }, lanes: [], services: [], nodes: [], edges: [], concepts: [] } },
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

    // 7. Built-in skill llmwiki-mirror is served (EN & ZH aligned with flow-atlas workflow)
    const skillRes = await app.request("/skills/llmwiki-mirror.zh.md");
    expect(skillRes.status).toBe(200);
    const skillZh = await skillRes.text();
    expect(skillZh).toContain("蓝图");
    expect(skillZh).toContain("meta.mode");
    expect(skillZh).toContain("build_atlas.py");
    expect(skillZh).not.toContain("solo-skills");

    const skillEnRes = await app.request("/skills/llmwiki-mirror.md");
    expect(skillEnRes.status).toBe(200);
    const skillEn = await skillEnRes.text();
    expect(skillEn).toContain("meta.mode");
    expect(skillEn).toContain("build_atlas.py");
    expect(skillEn).not.toContain("solo-skills");

    const entryZhRes = await app.request("/skills/llmwiki.zh.md");
    expect(entryZhRes.status).toBe(200);
    expect(await entryZhRes.text()).toContain("llmwiki-mirror.zh.md");

    const entryEnRes = await app.request("/skill.md");
    expect(entryEnRes.status).toBe(200);
    expect(await entryEnRes.text()).toContain("llmwiki-mirror.md");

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
        payload: { spec: { meta: { title: "交易子域架构", width: 1200, height: 500 }, lanes: [], services: [], nodes: [], edges: [], concepts: [] } },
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
  });
});
