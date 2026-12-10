import { describe, expect, it } from "vitest";
import type { Store } from "../store/interfaces.js";
import type { Document, WikiFolderWithCounts } from "../store/types.js";
import {
  applyAutoClusterPlan,
  buildDeterministicClusterPlan,
  detectClusterCandidates,
  detectOvercrowdedFolders,
} from "./auto_cluster.js";

function doc(
  id: string,
  relPath: string,
  tags: string[],
  title = id,
  content = "body",
): Document {
  return {
    id,
    user_id: "default",
    filename: relPath.split("/").pop()!,
    title,
    path: `/${relPath.split("/").slice(0, -1).join("/")}/`,
    relative_path: relPath,
    source_kind: "wiki",
    file_type: "md",
    file_size: 100,
    document_number: 1,
    status: "ready",
    page_count: 0,
    content,
    tags,
    date: "",
    metadata: "{}",
    error_message: "",
    version: 1,
    parser: "",
    content_hash: `hash-${id}`,
    stale_since: "",
    highlights: "[]",
    created_at: "",
    updated_at: "",
    page_type: "synthesis",
  };
}

describe("auto_cluster", () => {
  it("detects overcrowded wiki folders above threshold", async () => {
    const db = {
      listFolders: async () => [
        { path: "system-network/proxy-dns", direct_count: 25, doc_count: 25, display_name: "代理与 DNS" },
        { path: "products/llmwiki", direct_count: 5, doc_count: 5, display_name: "llmwiki" },
      ] as unknown as WikiFolderWithCounts[],
      listArchiveFolders: async () => [],
    } as unknown as Store;

    const hits = await detectOvercrowdedFolders(db, { wikiThreshold: 20 });
    expect(hits).toHaveLength(1);
    expect(hits[0]?.path).toBe("system-network/proxy-dns");
  });

  it("clusters documents by shared tags and emits kebab-case subfolder entries", () => {
    const docs = [
      doc("1", "wiki/system-network/proxy-dns/a.md", ["clash", "dns"]),
      doc("2", "wiki/system-network/proxy-dns/b.md", ["clash", "tun"]),
      doc("3", "wiki/system-network/proxy-dns/c.md", ["clash", "rules"]),
      doc("4", "wiki/system-network/proxy-dns/d.md", ["wireguard"]),
    ];
    const plan = buildDeterministicClusterPlan(docs, "system-network/proxy-dns", { minClusterSize: 3 });
    expect(plan.clusters).toHaveLength(1);
    expect(plan.clusters[0]?.path).toBe("system-network/proxy-dns/clash");
    expect(plan.entries).toHaveLength(3);
    expect(plan.entries.every((e) => e.new_path.startsWith("wiki/system-network/proxy-dns/clash/"))).toBe(true);
  });

  it("clusters depth-3 folders into depth-4 subfolders and groups full Chinese colon title prefixes", () => {
    const docs = [
      doc(
        "d1",
        "wiki/data-ads/ad-creative/pipeline/feg-creative-offline-boundaries.md",
        ["feg", "创意"],
        "FEG 创意在离线数据流：服务边界与端到端链路",
      ),
      doc(
        "d2",
        "wiki/data-ads/ad-creative/pipeline/feg-creative-offline-ids.md",
        ["feg", "创意"],
        "FEG 创意在离线数据流：核心 ID 与枚举字典",
      ),
      doc(
        "d3",
        "wiki/data-ads/ad-creative/pipeline/feg-creative-offline-config.md",
        ["feg", "创意"],
        "FEG 创意在离线数据流：配置存放与数据样例总览",
      ),
      doc(
        "d4",
        "wiki/data-ads/ad-creative/pipeline/feg-creative-offline-transforms.md",
        ["feg", "创意"],
        "FEG 创意在离线数据流：协议与架构转换清单",
      ),
      doc(
        "d5",
        "wiki/data-ads/ad-creative/pipeline/feg-creative-online-flow.md",
        ["feg", "创意"],
        "FEG 创意在线链路：数据视角实体、配置与六阶段填槽流程",
      ),
    ];

    const plan = buildDeterministicClusterPlan(docs, "data-ads/ad-creative/pipeline", { minClusterSize: 3 });
    expect(plan.clusters).toHaveLength(1);
    expect(plan.clusters[0]?.path).toBe("data-ads/ad-creative/pipeline/feg-creative-offline");
    expect(plan.clusters[0]?.display_name).toBe("FEG 创意在离线数据流");
    expect(plan.entries).toHaveLength(4);
    expect(plan.unassigned).toEqual(["wiki/data-ads/ad-creative/pipeline/feg-creative-online-flow.md"]);

    const candidates = detectClusterCandidates(docs, [], {
      targetFolders: ["data-ads/ad-creative/pipeline"],
      minClusterSize: 3,
      overcrowdedThreshold: 12,
    });
    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.reason).toBe("cluster_detected");
    expect(candidates[0]?.candidate_clusters[0]?.count).toBe(4);
  });

  it("gives distinct pure Chinese title prefixes unique slugs instead of collapsing into misc-group", () => {
    const docs = [
      doc("a1", "wiki/data-ads/ad-creative/p1.md", [], "创意素材同步：流程一"),
      doc("a2", "wiki/data-ads/ad-creative/p2.md", [], "创意素材同步：流程二"),
      doc("a3", "wiki/data-ads/ad-creative/p3.md", [], "创意素材同步：流程三"),
      doc("b1", "wiki/data-ads/ad-creative/q1.md", [], "投放预算校验：规则一"),
      doc("b2", "wiki/data-ads/ad-creative/q2.md", [], "投放预算校验：规则二"),
      doc("b3", "wiki/data-ads/ad-creative/q3.md", [], "投放预算校验：规则三"),
    ];
    const plan = buildDeterministicClusterPlan(docs, "data-ads/ad-creative", { minClusterSize: 3 });
    expect(plan.clusters).toHaveLength(2);
    expect(plan.clusters[0]?.path).not.toBe(plan.clusters[1]?.path);
    expect(plan.clusters.every((c) => !c.path.endsWith("/misc-group"))).toBe(true);
    expect(plan.clusters.map((c) => c.display_name).sort()).toEqual(["创意素材同步", "投放预算校验"]);
  });

  it("supports dry_run and atomic applyAutoClusterPlan with folder creation and link rewrite", async () => {
    const docsMap = new Map<string, Document>([
      ["1", doc("1", "wiki/data-ads/ad-creative/a.md", [], "FEG 创意在离线数据流：A")],
      ["2", doc("2", "wiki/data-ads/ad-creative/b.md", [], "FEG 创意在离线数据流：B")],
      ["3", doc("3", "wiki/data-ads/ad-creative/c.md", [], "FEG 创意在离线数据流：C")],
      [
        "ref",
        doc(
          "ref",
          "wiki/data-ads/ad-creative/index.md",
          [],
          "索引",
          "见 [[wiki/data-ads/ad-creative/a.md|A]]。",
        ),
      ],
    ]);
    const folders = [{ path: "data-ads", display_name: "广告数据", description: "", sort_order: 0, created_at: "", updated_at: "", direct_count: 0, total_count: 4 },
      { path: "data-ads/ad-creative", display_name: "广告创意", description: "", sort_order: 0, created_at: "", updated_at: "", direct_count: 4, total_count: 4 }];
    const createdFolders: string[] = [];
    let appliedKind = "";

    const db = {
      spaceId: "default",
      getConfig: async () => "",
      getSpace: async () => null,
      listFolders: async () => folders as unknown as WikiFolderWithCounts[],
      createFolder: async (input: { path: string; display_name?: string; description?: string; sort_order?: number }) => {
        createdFolders.push(input.path);
        folders.push({ ...input, display_name: input.display_name ?? "", description: input.description ?? "", sort_order: input.sort_order ?? 0, created_at: "", updated_at: "", direct_count: 0, total_count: 0 });
        return folders[folders.length - 1]!;
      },
      getDocument: async (id: string) => docsMap.get(id) ?? null,
      getDocumentByRelativePath: async (rel: string) => [...docsMap.values()].find((d) => d.relative_path === rel) ?? null,
      listDocumentsFiltered: async () => [...docsMap.values()],
      listDocumentsWithContent: async () => [...docsMap.values()],
      applyChangeSet: async (cs: { id: string; kind: string }, writes: Array<{ relative_path: string; document: Document | null }>) => {
        appliedKind = cs.kind;
        for (const w of writes) {
          if (w.document) docsMap.set(w.document.id, w.document);
        }
      },
    } as unknown as Store;

    const moves = [
      { id: "1", target_folder: "data-ads/ad-creative/offline-flow" },
      { id: "2", target_folder: "data-ads/ad-creative/offline-flow" },
      { id: "3", target_folder: "data-ads/ad-creative/offline-flow" },
    ];
    const clusters = [
      {
        path: "data-ads/ad-creative/offline-flow",
        display_name: "FEG 创意在离线数据流",
        description: "收录创意在离线数据流文档",
        sort_order: 10,
      },
    ];

    const dry = await applyAutoClusterPlan(db, { folder: "data-ads/ad-creative", clusters, moves, dry_run: true });
    expect(dry.dry_run).toBe(true);
    expect(dry.moved_count).toBe(3);
    expect(dry.rewritten_link_pages).toEqual(["wiki/data-ads/ad-creative/index.md"]);
    expect(createdFolders).toHaveLength(0);

    const applied = await applyAutoClusterPlan(db, {
      folder: "data-ads/ad-creative",
      clusters,
      moves,
      change_set_kind: "ingest",
    });
    expect(applied.dry_run).toBe(false);
    expect(applied.created_folders).toEqual(["data-ads/ad-creative/offline-flow"]);
    expect(applied.moved_count).toBe(3);
    expect(appliedKind).toBe("ingest");
    expect(docsMap.get("ref")?.content).toContain("wiki/data-ads/ad-creative/offline-flow/a.md");
  });

  it("supports dry_run and applyAutoClusterPlan in enforce mode when creating new cluster subfolders", async () => {
    const docsMap = new Map<string, Document>([
      ["1", doc("1", "wiki/system-network/proxy-dns/a.md", ["clash"], "代理规则：A")],
      ["2", doc("2", "wiki/system-network/proxy-dns/b.md", ["clash"], "代理规则：B")],
      ["3", doc("3", "wiki/system-network/proxy-dns/c.md", ["clash"], "代理规则：C")],
    ]);
    const folders = [
      { path: "system-network", display_name: "系统网络", description: "", sort_order: 0, created_at: "", updated_at: "", direct_count: 0, total_count: 3 },
      { path: "system-network/proxy-dns", display_name: "代理与 DNS", description: "", sort_order: 0, created_at: "", updated_at: "", direct_count: 3, total_count: 3 },
    ];
    const createdFolders: string[] = [];

    const db = {
      spaceId: "team-space",
      getConfig: async () => "",
      getSpace: async () => ({
        id: "team-space",
        structure_policy_mode: "enforce",
      }),
      listFolders: async () => folders as unknown as WikiFolderWithCounts[],
      createFolder: async (input: { path: string; display_name?: string; description?: string; sort_order?: number }) => {
        createdFolders.push(input.path);
        folders.push({
          ...input,
          display_name: input.display_name ?? "",
          description: input.description ?? "",
          sort_order: input.sort_order ?? 0,
          created_at: "",
          updated_at: "",
          direct_count: 0,
          total_count: 0,
        });
        return folders[folders.length - 1]!;
      },
      getDocument: async (id: string) => docsMap.get(id) ?? null,
      getDocumentByRelativePath: async (rel: string) => [...docsMap.values()].find((d) => d.relative_path === rel) ?? null,
      listDocumentsFiltered: async () => [...docsMap.values()],
      listDocumentsWithContent: async () => [...docsMap.values()],
      applyChangeSet: async (_cs: { id: string; kind: string }, writes: Array<{ relative_path: string; document: Document | null }>) => {
        for (const w of writes) {
          if (w.document) docsMap.set(w.document.id, w.document);
        }
      },
    } as unknown as Store;

    const moves = [
      { id: "1", target_folder: "system-network/proxy-dns/clash-rules" },
      { id: "2", target_folder: "system-network/proxy-dns/clash-rules" },
      { id: "3", target_folder: "system-network/proxy-dns/clash-rules" },
    ];
    const clusters = [
      {
        path: "system-network/proxy-dns/clash-rules",
        display_name: "代理规则",
        description: "收录代理分流规则相关页面",
        sort_order: 10,
      },
    ];

    const dry = await applyAutoClusterPlan(db, {
      folder: "system-network/proxy-dns",
      clusters,
      moves,
      dry_run: true,
    });
    expect(dry.dry_run).toBe(true);
    expect(dry.moved_count).toBe(3);
    expect(createdFolders).toHaveLength(0);

    const applied = await applyAutoClusterPlan(db, {
      folder: "system-network/proxy-dns",
      clusters,
      moves,
      change_set_kind: "ingest",
    });
    expect(applied.dry_run).toBe(false);
    expect(applied.created_folders).toEqual(["system-network/proxy-dns/clash-rules"]);
    expect(applied.moved_count).toBe(3);
    expect([...docsMap.values()].every((d) => d.relative_path.startsWith("wiki/system-network/proxy-dns/clash-rules/"))).toBe(true);

    // Depth-1 target folder must still be rejected in enforce mode without creating folders
    const beforeCount = createdFolders.length;
    await expect(
      applyAutoClusterPlan(db, {
        folder: "system-network/proxy-dns",
        moves: [{ id: "1", target_folder: "system-network" }],
      }),
    ).rejects.toThrow("2–4 层金字塔路径");
    expect(createdFolders).toHaveLength(beforeCount);
  });
});
