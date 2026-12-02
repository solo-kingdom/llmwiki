import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Client } from "../llm/client.js";
import type { Store } from "../store/interfaces.js";
import type { StreamEvent } from "../llm/types.js";
import { Pipeline } from "./pipeline.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function workspace(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "llmwiki-pipeline-plan-"));
  tempDirs.push(dir);
  return dir;
}

const source = {
  kind: "text" as const,
  canonicalPath: "source.md",
  originalName: "source.md",
  sourceRef: "",
  content: new TextEncoder().encode("Provider 协议错配返回 401。"),
};

function client(analysis: string, generated: string, onGenerate?: () => void): Client {
  return {
    model: "fake",
    onRetry: null,
    chat: async () => ({ content: "", reasoningContent: "", toolCalls: [] }),
    streamChat: async function* (messages: Array<{ role: string; content?: string }>): AsyncGenerator<StreamEvent> {
      const user = messages.find((message) => message.role === "user")?.content ?? "";
      const generation = user.includes("请按 FILE 块格式生成 wiki 页面");
      if (generation) onGenerate?.();
      yield { type: "token", content: generation ? generated : analysis };
      yield { type: "done" };
    },
  } as unknown as Client;
}

const pagePath = "wiki/产品与项目/llmwiki/Provider协议错配导致401.md";
const plan = JSON.stringify({
  pages: [{
    path: pagePath,
    action: "create",
    type: "experience",
    title: "Provider协议错配导致401",
    reuse_reason: "相同症状可复用",
  }],
});
const file = `---FILE: ${pagePath}\n---\ntitle: Provider协议错配导致401\ntype: experience\n---\n# Provider协议错配导致401\n\n## 经验结论\n检查协议。\n---END FILE---\n`;

function mockStore(): Store {
  return {
    getConfig: async () => "",
    listFolders: async () => [],
    listDocumentsFiltered: async () => [],
    getDocumentByRelativePath: async () => null,
    applyChangeSet: vi.fn().mockResolvedValue(undefined),
    replaceReferenceEntriesInTx: vi.fn().mockResolvedValue(undefined),
    listReferenceEntries: vi.fn().mockResolvedValue([]),
    replaceReferencesInTx: vi.fn().mockResolvedValue(undefined),
  } as unknown as Store;
}

describe("Pipeline page plan gate", () => {
  it("does not call generation or write files when analysis is empty", async () => {
    let generated = false;
    const pipeline = new Pipeline("", mockStore(), client("", file, () => { generated = true; }));
    pipeline.setToolLoopConfig({ maxRounds: 0, maxToolCallsPerRound: 0 });

    await expect(pipeline.ingestNormalized(source)).rejects.toThrow("analysis is empty");
    expect(generated).toBe(false);
  });

  it("generates only from a valid analysis page plan", async () => {
    const pipeline = new Pipeline("", mockStore(), client(plan, file));
    pipeline.setToolLoopConfig({ maxRounds: 0, maxToolCallsPerRound: 0 });

    await expect(pipeline.ingestNormalized(source)).resolves.toEqual([pagePath]);
  });

  it("rejects a new legacy page before applyChangeSet in enforce mode", async () => {
    const legacyPath = "wiki/concepts/Provider协议错配导致401.md";
    const legacyPlan = JSON.stringify({
      pages: [{
        path: legacyPath,
        action: "create",
        type: "experience",
        title: "Provider协议错配导致401",
        reuse_reason: "相同症状可复用",
      }],
    });
    const legacyFile = file.replaceAll(pagePath, legacyPath);
    const applyChangeSet = vi.fn();
    const db = {
      getConfig: async (key: string) => key === "structure_policy_mode" ? "enforce" : "",
      listFolders: async () => [],
      listDocumentsFiltered: async () => [],
      getDocumentByRelativePath: async () => null,
      applyChangeSet,
    } as unknown as Store;
    const pipeline = new Pipeline(await workspace(), db, client(legacyPlan, legacyFile));
    pipeline.setChangeSetMeta("ingest", "job-enforce", "", "source.md", "source");
    pipeline.setToolLoopConfig({ maxRounds: 0, maxToolCallsPerRound: 0 });

    await expect(pipeline.ingestNormalized(source)).rejects.toThrow("legacy 类型根");
    expect(applyChangeSet).not.toHaveBeenCalled();
  });

  it("does not silently fallback to tool-free stream when analysis tool loop fails", async () => {
    const failingClient = {
      model: "fake",
      onRetry: null,
      chat: async () => {
        throw new Error("tool loop exploded");
      },
      streamChat: async function* () {
        yield { type: "token", content: plan };
        yield { type: "done" };
      },
    } as unknown as Client;
    const db = {
      getConfig: async () => "",
      listFolders: async () => [],
      listDocumentsFiltered: async () => [],
      getDocumentByRelativePath: async () => null,
    } as unknown as Store;
    const pipeline = new Pipeline(await workspace(), db, failingClient);
    pipeline.setToolLoopConfig({ maxRounds: 2, maxToolCallsPerRound: 2 });

    await expect(pipeline.ingestNormalized(source)).rejects.toThrow("analysis tool loop failed");
  });

  it("applyFromPlan does not re-run analysis and enforces approved plan", async () => {
    const streamCalls: string[] = [];
    const customClient = {
      model: "fake",
      onRetry: null,
      chat: async () => ({ content: "", reasoningContent: "", toolCalls: [] }),
      streamChat: async function* (messages: Array<{ role: string; content?: string }>): AsyncGenerator<StreamEvent> {
        const user = messages.find((m) => m.role === "user")?.content ?? "";
        streamCalls.push(user);
        yield { type: "token", content: file };
        yield { type: "done" };
      },
    } as unknown as Client;
    const pipeline = new Pipeline("", mockStore(), customClient);
    pipeline.setToolLoopConfig({ maxRounds: 0, maxToolCallsPerRound: 0 });

    const result = await pipeline.applyFromPlan(source, plan);
    expect(result).toEqual({ written: [pagePath], deleted: [] });
    expect(streamCalls).toHaveLength(1);
    expect(streamCalls[0]).toContain("已批准计划");
  });

  it("parses analysis with unescaped double quotes without triggering LLM repair retry", async () => {
    let analysisCalls = 0;
    const dirtyAnalysis = `\`\`\`json
{
  "summary": "修复 "wiki 页面写入探针" 顺序问题",
  "pages": [{
    "path": "${pagePath}",
    "action": "create",
    "type": "experience",
    "title": "Provider协议错配导致401",
    "reuse_reason": "相同症状可复用"
  }]
}
\`\`\``;
    const customClient = {
      model: "fake",
      onRetry: null,
      chat: async () => ({ content: "", reasoningContent: "", toolCalls: [] }),
      streamChat: async function* (messages: Array<{ role: string; content?: string }>): AsyncGenerator<StreamEvent> {
        const user = messages.find((m) => m.role === "user")?.content ?? "";
        const isGeneration = user.includes("请按 FILE 块格式生成 wiki 页面");
        if (!isGeneration) analysisCalls += 1;
        yield { type: "token", content: isGeneration ? file : dirtyAnalysis };
        yield { type: "done" };
      },
    } as unknown as Client;
    const pipeline = new Pipeline("", mockStore(), customClient);
    pipeline.setToolLoopConfig({ maxRounds: 0, maxToolCallsPerRound: 0 });

    await expect(pipeline.ingestNormalized(source)).resolves.toEqual([pagePath]);
    expect(analysisCalls).toBe(1);
  });

  it("retries once tool-free when non-empty analysis JSON cannot be deterministically repaired", async () => {
    const streamPrompts: string[] = [];
    const brokenTruncated = `\`\`\`json\n{"summary": "broken", "pages": [{"path": "${pagePath}"`;
    const customClient = {
      model: "fake",
      onRetry: null,
      chat: async () => ({ content: "", reasoningContent: "", toolCalls: [] }),
      streamChat: async function* (messages: Array<{ role: string; content?: string }>): AsyncGenerator<StreamEvent> {
        const user = messages.find((m) => m.role === "user")?.content ?? "";
        streamPrompts.push(user);
        if (user.includes("请按 FILE 块格式生成 wiki 页面")) {
          yield { type: "token", content: file };
        } else if (user.includes("请修复以下 analysis 输出中的 JSON page plan")) {
          yield { type: "token", content: `\`\`\`json\n${plan}\n\`\`\`` };
        } else {
          yield { type: "token", content: brokenTruncated };
        }
        yield { type: "done" };
      },
    } as unknown as Client;
    const pipeline = new Pipeline("", mockStore(), customClient);
    pipeline.setToolLoopConfig({ maxRounds: 0, maxToolCallsPerRound: 0 });

    await expect(pipeline.ingestNormalized(source)).resolves.toEqual([pagePath]);
    expect(streamPrompts).toHaveLength(3);
    expect(streamPrompts[1]).toContain("请修复以下 analysis 输出中的 JSON page plan");
  });

  it("does not trigger JSON repair retry when PagePlanReviewRequiredError is thrown", async () => {
    let repairCalled = false;
    const manyPages = JSON.stringify({
      summary: "too many pages",
      pages: [1, 2, 3, 4].map((index) => ({
        path: `wiki/system-network/proxy-dns/exp-${index}.md`,
        action: "create",
        type: "experience",
        title: `经验${index}`,
        reuse_reason: "可复用",
      })),
    });
    const customClient = {
      model: "fake",
      onRetry: null,
      chat: async () => ({ content: "", reasoningContent: "", toolCalls: [] }),
      streamChat: async function* (messages: Array<{ role: string; content?: string }>): AsyncGenerator<StreamEvent> {
        const user = messages.find((m) => m.role === "user")?.content ?? "";
        if (user.includes("请修复以下 analysis 输出中的 JSON page plan")) repairCalled = true;
        yield { type: "token", content: manyPages };
        yield { type: "done" };
      },
    } as unknown as Client;
    const pipeline = new Pipeline("", mockStore(), customClient);
    pipeline.setToolLoopConfig({ maxRounds: 0, maxToolCallsPerRound: 0 });

    await expect(pipeline.ingestNormalized(source)).rejects.toThrow("必须转入 review");
    expect(repairCalled).toBe(false);
  });

  it("uses 16384 maxTokens for analyze, analysis_repair, and generatePlan", async () => {
    const tokenBudgets: number[] = [];
    const brokenTruncated = `\`\`\`json\n{"summary": "broken", "pages": [{"path": "${pagePath}"`;
    const customClient = {
      model: "fake",
      onRetry: null,
      chat: async () => ({ content: "", reasoningContent: "", toolCalls: [] }),
      streamChat: async function* (
        messages: Array<{ role: string; content?: string }>,
        _temp: number,
        maxTokens: number,
      ): AsyncGenerator<StreamEvent> {
        tokenBudgets.push(maxTokens);
        const user = messages.find((m) => m.role === "user")?.content ?? "";
        if (user.includes("请按 FILE 块格式生成 wiki 页面")) {
          yield { type: "token", content: file };
        } else if (user.includes("请修复以下 analysis 输出中的 JSON page plan")) {
          yield { type: "token", content: `\`\`\`json\n${plan}\n\`\`\`` };
        } else {
          yield { type: "token", content: brokenTruncated };
        }
        yield { type: "done" };
      },
    } as unknown as Client;
    const pipeline = new Pipeline("", mockStore(), customClient);
    pipeline.setToolLoopConfig({ maxRounds: 0, maxToolCallsPerRound: 0 });
    await expect(pipeline.ingestNormalized(source)).resolves.toEqual([pagePath]);
    expect(tokenBudgets.slice(0, 2)).toEqual([16384, 16384]);

    const planBudgets: number[] = [];
    const planClient = {
      model: "fake",
      onRetry: null,
      chat: async () => ({ content: "", reasoningContent: "", toolCalls: [] }),
      streamChat: async function* (
        messages: Array<{ role: string; content?: string }>,
        _temp: number,
        maxTokens: number,
      ): AsyncGenerator<StreamEvent> {
        const user = messages.find((m) => m.role === "user")?.content ?? "";
        planBudgets.push(maxTokens);
        if (user.includes("分析：")) {
          yield { type: "token", content: `Markdown plan\n\n\`\`\`json\n{"summary":"ok","changes":[]}\n\`\`\`` };
        } else {
          yield { type: "token", content: plan };
        }
        yield { type: "done" };
      },
    } as unknown as Client;
    const planPipeline = new Pipeline("", mockStore(), planClient);
    planPipeline.setToolLoopConfig({ maxRounds: 0, maxToolCallsPerRound: 0 });
    await planPipeline.planOnly(source, "");
    expect(planBudgets).toEqual([16384, 16384]);
  });

  it("reports empty repair output distinctly instead of masking as analysis is empty", async () => {
    const events: Array<{ step: string; phase: string; message: string }> = [];
    const brokenTruncated = `\`\`\`json\n{"summary": "broken", "pages": [{"path": "${pagePath}"`;
    const customClient = {
      model: "fake",
      onRetry: null,
      chat: async () => ({ content: "", reasoningContent: "", toolCalls: [] }),
      streamChat: async function* (messages: Array<{ role: string; content?: string }>): AsyncGenerator<StreamEvent> {
        const user = messages.find((m) => m.role === "user")?.content ?? "";
        if (user.includes("请修复以下 analysis 输出中的 JSON page plan")) {
          yield { type: "token", content: "" };
          yield { type: "done", stopReason: "max_tokens" };
          return;
        }
        yield { type: "token", content: brokenTruncated };
        yield { type: "done" };
      },
    } as unknown as Client;
    const pipeline = new Pipeline("", mockStore(), customClient);
    pipeline.setToolLoopConfig({ maxRounds: 0, maxToolCallsPerRound: 0 });
    pipeline.setJobRecorder({
      record(step, phase, message) {
        events.push({ step, phase, message });
      },
    });

    await expect(pipeline.ingestNormalized(source)).rejects.toThrow("analysis page plan repair returned empty output");
    expect(events).toContainEqual(expect.objectContaining({ step: "analysis_repair", phase: "request" }));
    expect(events).toContainEqual(expect.objectContaining({ step: "analysis_repair", phase: "warn" }));
  });

  it("validates store conflicts before review thresholds so mislabeled creates repair into updates", async () => {
    const existingPath = "wiki/system-network/proxy-dns/existing.md";
    const newPaths = [
      "wiki/system-network/proxy-dns/new-1.md",
      "wiki/system-network/proxy-dns/new-2.md",
      "wiki/system-network/proxy-dns/new-3.md",
    ];
    const fourCreatesPlan = JSON.stringify({
      summary: "four creates",
      pages: [existingPath, ...newPaths].map((p, i) => ({
        path: p,
        action: "create",
        type: "experience",
        title: `页面${i}`,
        reuse_reason: "独立经验",
      })),
    });
    const repairedThreeCreatesOneUpdate = JSON.stringify({
      summary: "three creates one update",
      pages: [
        {
          path: existingPath,
          action: "update",
          type: "experience",
          title: "页面0",
          document_id: "doc-existing-1",
        },
        ...newPaths.map((p, i) => ({
          path: p,
          action: "create",
          type: "experience",
          title: `页面${i + 1}`,
          reuse_reason: "独立经验",
        })),
      ],
    });
    const generatedFiles = [existingPath, ...newPaths]
      .map((p, i) => `---FILE: ${p}\n---\ntitle: 页面${i}\ntype: experience\n---\n# 页面${i}\n正文\n---END FILE---\n`)
      .join("\n");

    const db = {
      ...mockStore(),
      getDocumentByRelativePath: async (p: string) => (p === existingPath ? { id: "doc-existing-1", content: "old" } : null),
    } as unknown as Store;

    const repairPrompts: string[] = [];
    const customClient = {
      model: "fake",
      onRetry: null,
      chat: async () => ({ content: "", reasoningContent: "", toolCalls: [] }),
      streamChat: async function* (messages: Array<{ role: string; content?: string }>): AsyncGenerator<StreamEvent> {
        const user = messages.find((m) => m.role === "user")?.content ?? "";
        if (user.includes("请按 FILE 块格式生成 wiki 页面")) {
          yield { type: "token", content: generatedFiles };
        } else if (user.includes("请修复以下 analysis 输出中的 JSON page plan")) {
          repairPrompts.push(user);
          yield { type: "token", content: `\`\`\`json\n${repairedThreeCreatesOneUpdate}\n\`\`\`` };
        } else {
          yield { type: "token", content: `\`\`\`json\n${fourCreatesPlan}\n\`\`\`` };
        }
        yield { type: "done" };
      },
    } as unknown as Client;

    const pipeline = new Pipeline("", db, customClient);
    pipeline.setToolLoopConfig({ maxRounds: 0, maxToolCallsPerRound: 0 });
    const written = await pipeline.ingestNormalized(source);
    expect(written).toHaveLength(4);
    expect(repairPrompts).toHaveLength(1);
    expect(repairPrompts[0]).toContain("document_id=doc-existing-1");
  });

  it("retries tool-free JSON repair when planOnly encounters truncated plan JSON", async () => {
    const customClient = {
      model: "fake",
      onRetry: null,
      chat: async () => ({ content: "", reasoningContent: "", toolCalls: [] }),
      streamChat: async function* (messages: Array<{ role: string; content?: string }>): AsyncGenerator<StreamEvent> {
        const user = messages.find((m) => m.role === "user")?.content ?? "";
        if (user.includes("请修复以下 review plan")) {
          yield {
            type: "token",
            content: '已修复。\n\n```json\n{"summary":"repaired plan","changes":[{"path":"wiki/system-network/proxy-dns/a.md","action":"update","rationale":"ok"}]}\n```',
          };
        } else if (user.includes("分析：")) {
          yield {
            type: "token",
            content: '计划说明\n\n```json\n{"summary":"truncated","changes":[{"path":"wiki/system-network/proxy-dns/a.md"',
          };
        } else {
          yield { type: "token", content: plan };
        }
        yield { type: "done" };
      },
    } as unknown as Client;

    const pipeline = new Pipeline("", mockStore(), customClient);
    pipeline.setToolLoopConfig({ maxRounds: 0, maxToolCallsPerRound: 0 });
    const res = await pipeline.planOnly(source, "");
    expect(JSON.parse(res.planJson)).toEqual({
      summary: "repaired plan",
      changes: [{ path: "wiki/system-network/proxy-dns/a.md", action: "update", rationale: "ok" }],
    });
  });
});
