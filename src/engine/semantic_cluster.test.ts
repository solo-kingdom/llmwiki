import { describe, expect, it } from "vitest";
import type { IngestRunner } from "../harness/ingest_runner.js";
import type { Document } from "../store/types.js";
import { buildSemanticClusterPlan } from "./semantic_cluster.js";

function doc(id: string, relPath: string, title: string, tags: string[] = []): Document {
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
    content: `内容：${title}`,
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

describe("semantic_cluster", () => {
  const sampleDocs = [
    doc("1", "wiki/data-ads/ad-creative/p1.md", "FEG 创意在离线数据流：服务边界与端到端链路"),
    doc("2", "wiki/data-ads/ad-creative/p2.md", "FEG 创意在离线数据流：核心 ID 与枚举字典"),
    doc("3", "wiki/data-ads/ad-creative/p3.md", "FEG 创意在离线数据流：配置存放与数据样例总览"),
    doc("4", "wiki/data-ads/ad-creative/p4.md", "FEG 创意在线链路：六阶段填槽流程"),
  ];

  it("uses LLM semantic clustering when runner returns valid JSON", async () => {
    const runner = {
      model: "test-model",
      runStep: async () => {
        throw new Error("not used");
      },
      runTextTurn: async () => ({
        text: "```json\n" + JSON.stringify({
          rationale: "按在离线创意链路聚拢",
          clusters: [
            {
              slug: "creative-offline-dataflow",
              display_name: "创意在离线数据流",
              description: "收录 FEG 创意在离线数据流系列文档，不含纯在线填槽流程",
              doc_ids: ["1", "2", "3"],
              rationale: "同属创意在离线数据流专题",
            },
          ],
        }) + "\n```",
        stopReason: "stop",
        truncated: false,
        maxTokensUsed: 1024,
      }),
    } as unknown as IngestRunner;

    const plan = await buildSemanticClusterPlan(sampleDocs, "data-ads/ad-creative", {
      runner,
      minClusterSize: 3,
      mode: "auto",
    });

    expect(plan.mode).toBe("llm");
    expect(plan.rationale).toBe("按在离线创意链路聚拢");
    expect(plan.clusters).toHaveLength(1);
    expect(plan.clusters[0]?.path).toBe("data-ads/ad-creative/creative-offline-dataflow");
    expect(plan.clusters[0]?.display_name).toBe("创意在离线数据流");
    expect(plan.entries).toHaveLength(3);
    expect(plan.unassigned).toEqual(["wiki/data-ads/ad-creative/p4.md"]);
  });

  it("falls back to deterministic clustering in auto mode when LLM fails or outputs invalid slugs", async () => {
    const failingRunner = {
      model: "test-model",
      runStep: async () => {
        throw new Error("not used");
      },
      runTextTurn: async () => {
        throw new Error("upstream timeout");
      },
    } as unknown as IngestRunner;

    const plan = await buildSemanticClusterPlan(sampleDocs, "data-ads/ad-creative", {
      runner: failingRunner,
      minClusterSize: 3,
      mode: "auto",
    });

    expect(plan.mode).toBe("deterministic");
    expect(plan.fallback_reason).toContain("upstream timeout");
    expect(plan.clusters).toHaveLength(1);
    expect(plan.entries).toHaveLength(3);
  });
});
