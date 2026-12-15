import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { IngestRunner, IngestStepInput, IngestStepResult } from "../harness/ingest_runner.js";
import type { Store } from "../store/interfaces.js";
import { GenerationPlanMismatchError } from "./page_plan.js";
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

function makeRunner(
  handler: (input: IngestStepInput) => Promise<string> | string,
): IngestRunner {
  const run = async (input: IngestStepInput): Promise<IngestStepResult> => {
    const text = await handler(input);
    return { text, stopReason: "completed", truncated: false, maxTokensUsed: 16384 };
  };
  return {
    model: "fake",
    runStep: run,
    runTextTurn: (input) => run({ ...input, tools: null, toolLoopConfig: null }),
  };
}

function clientRunner(analysis: string, generated: string, onGenerate?: () => void): IngestRunner {
  return makeRunner((input) => {
    const isGeneration = input.purpose === "generation";
    if (isGeneration) onGenerate?.();
    return isGeneration ? generated : analysis;
  });
}

const pagePath = "wiki/products/llmwiki/provider-protocol-mismatch-401.md";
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
    const pipeline = new Pipeline("", mockStore(), clientRunner("", file, () => { generated = true; }));
    pipeline.setToolLoopConfig({ maxRounds: 0, maxToolCallsPerRound: 0 });

    await expect(pipeline.ingestNormalized(source)).rejects.toThrow("analysis is empty");
    expect(generated).toBe(false);
  });

  it("generates only from a valid analysis page plan", async () => {
    const pipeline = new Pipeline("", mockStore(), clientRunner(plan, file));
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
    const pipeline = new Pipeline(await workspace(), db, clientRunner(legacyPlan, legacyFile));
    pipeline.setChangeSetMeta("ingest", "job-enforce", "", "source.md", "source");
    pipeline.setToolLoopConfig({ maxRounds: 0, maxToolCallsPerRound: 0 });

    await expect(pipeline.ingestNormalized(source)).rejects.toThrow("legacy 类型根");
    expect(applyChangeSet).not.toHaveBeenCalled();
  });

  it("does not silently fallback to tool-free stream when analysis tool loop fails", async () => {
    const failingRunner = makeRunner(async () => {
      throw new Error("tool loop exploded");
    });
    const db = {
      getConfig: async () => "",
      listFolders: async () => [],
      listDocumentsFiltered: async () => [],
      getDocumentByRelativePath: async () => null,
    } as unknown as Store;
    const pipeline = new Pipeline(await workspace(), db, failingRunner);
    pipeline.setToolLoopConfig({ maxRounds: 2, maxToolCallsPerRound: 2 });

    await expect(pipeline.ingestNormalized(source)).rejects.toThrow("analysis tool loop failed");
  });

  it("applyFromPlan does not re-run analysis and enforces approved plan", async () => {
    const prompts: string[] = [];
    const customRunner = makeRunner((input) => {
      prompts.push(input.userPrompt);
      return file;
    });
    const pipeline = new Pipeline("", mockStore(), customRunner);
    pipeline.setToolLoopConfig({ maxRounds: 0, maxToolCallsPerRound: 0 });

    const result = await pipeline.applyFromPlan(source, plan);
    expect(result).toEqual({ written: [pagePath], deleted: [] });
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("已批准计划");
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
    const customRunner = makeRunner((input) => {
      if (input.purpose !== "generation") analysisCalls += 1;
      return input.purpose === "generation" ? file : dirtyAnalysis;
    });
    const pipeline = new Pipeline("", mockStore(), customRunner);
    pipeline.setToolLoopConfig({ maxRounds: 0, maxToolCallsPerRound: 0 });

    await expect(pipeline.ingestNormalized(source)).resolves.toEqual([pagePath]);
    expect(analysisCalls).toBe(1);
  });

  it("retries once tool-free when non-empty analysis JSON cannot be deterministically repaired", async () => {
    const prompts: string[] = [];
    const brokenTruncated = `\`\`\`json\n{"summary": "broken", "pages": [{"path": "${pagePath}"`;
    const customRunner = makeRunner((input) => {
      prompts.push(input.userPrompt);
      if (input.purpose === "generation") return file;
      if (input.purpose === "repair") return `\`\`\`json\n${plan}\n\`\`\``;
      return brokenTruncated;
    });
    const pipeline = new Pipeline("", mockStore(), customRunner);
    pipeline.setToolLoopConfig({ maxRounds: 0, maxToolCallsPerRound: 0 });

    await expect(pipeline.ingestNormalized(source)).resolves.toEqual([pagePath]);
    expect(prompts).toHaveLength(3);
    expect(prompts[1]).toContain("请修复以下 analysis 输出中的 JSON page plan");
  });

  it("does not trigger JSON repair retry when threshold triggers auto review", async () => {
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
    const genBlocks = [1, 2, 3, 4]
      .map(
        (index) =>
          `---FILE: wiki/system-network/proxy-dns/exp-${index}.md\n---\ntitle: 经验${index}\ntype: experience\nkind: practice\nstatus: draft\n---\n# 经验${index}\n正文\n---END FILE---`,
      )
      .join("\n");
    const customRunner = makeRunner((input) => {
      if (input.purpose === "repair") repairCalled = true;
      if (input.purpose === "review") return '{"decision":"approve","reason":"ok"}';
      if (input.purpose === "generation") return genBlocks;
      return manyPages;
    });
    const pipeline = new Pipeline("", mockStore(), customRunner);
    pipeline.setToolLoopConfig({ maxRounds: 0, maxToolCallsPerRound: 0 });

    const written = await pipeline.ingestNormalized(source);
    expect(written).toHaveLength(4);
    expect(repairCalled).toBe(false);
  });

  it("passes semantic TurnPurpose (analysis, repair, plan, generation) to IngestRunner", async () => {
    const purposes: string[] = [];
    const brokenTruncated = `\`\`\`json\n{"summary": "broken", "pages": [{"path": "${pagePath}"`;
    const runner = makeRunner((input) => {
      purposes.push(`${input.step}:${input.purpose}`);
      if (input.purpose === "generation") return file;
      if (input.purpose === "repair") return `\`\`\`json\n${plan}\n\`\`\``;
      return brokenTruncated;
    });
    const pipeline = new Pipeline("", mockStore(), runner);
    pipeline.setToolLoopConfig({ maxRounds: 0, maxToolCallsPerRound: 0 });
    await expect(pipeline.ingestNormalized(source)).resolves.toEqual([pagePath]);
    expect(purposes).toEqual(["analysis:analysis", "analysis_repair:repair", "generation:generation"]);

    const planPurposes: string[] = [];
    const planRunner = makeRunner((input) => {
      planPurposes.push(`${input.step}:${input.purpose}`);
      if (input.purpose === "plan") {
        return 'Markdown plan\n\n```json\n{"summary":"ok","changes":[]}\n```';
      }
      return plan;
    });
    const planPipeline = new Pipeline("", mockStore(), planRunner);
    planPipeline.setToolLoopConfig({ maxRounds: 0, maxToolCallsPerRound: 0 });
    await planPipeline.planOnly(source, "");
    expect(planPurposes).toEqual(["analysis:analysis", "plan:plan"]);
  });

  it("reports empty repair output distinctly instead of masking as analysis is empty", async () => {
    const brokenTruncated = `\`\`\`json\n{"summary": "broken", "pages": [{"path": "${pagePath}"`;
    let repairCalls = 0;
    const customRunner = makeRunner((input) => {
      if (input.purpose === "repair") {
        repairCalls += 1;
        return "";
      }
      return brokenTruncated;
    });
    const pipeline = new Pipeline("", mockStore(), customRunner);
    pipeline.setToolLoopConfig({ maxRounds: 0, maxToolCallsPerRound: 0 });

    await expect(pipeline.ingestNormalized(source)).rejects.toThrow("analysis page plan repair returned empty output");
    expect(repairCalls).toBe(2);
  });

  it("retries analysis_repair once and succeeds when second repair attempt returns valid JSON", async () => {
    const brokenTruncated = `\`\`\`json\n{"summary": "broken", "pages": [{"path": "${pagePath}"`;
    let repairCalls = 0;
    const customRunner = makeRunner((input) => {
      if (input.purpose === "repair") {
        repairCalls += 1;
        return repairCalls === 1 ? "   " : `\`\`\`json\n${plan}\n\`\`\``;
      }
      if (input.purpose === "generation") return file;
      return brokenTruncated;
    });
    const pipeline = new Pipeline("", mockStore(), customRunner);
    pipeline.setToolLoopConfig({ maxRounds: 0, maxToolCallsPerRound: 0 });

    const written = await pipeline.ingestNormalized(source);
    expect(repairCalls).toBe(2);
    expect(written).toEqual([pagePath]);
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
    const customRunner = makeRunner((input) => {
      if (input.purpose === "generation") return generatedFiles;
      if (input.purpose === "repair") {
        repairPrompts.push(input.userPrompt);
        return `\`\`\`json\n${repairedThreeCreatesOneUpdate}\n\`\`\``;
      }
      return `\`\`\`json\n${fourCreatesPlan}\n\`\`\``;
    });

    const pipeline = new Pipeline("", db, customRunner);
    pipeline.setToolLoopConfig({ maxRounds: 0, maxToolCallsPerRound: 0 });
    const written = await pipeline.ingestNormalized(source);
    expect(written).toHaveLength(4);
    expect(repairPrompts).toHaveLength(1);
    expect(repairPrompts[0]).toContain("document_id=doc-existing-1");
  });

  it("repairs cross-path canonical conflicts into updates before creating folders or generating", async () => {
    const existingPath = "wiki/commerce/orders/order-item.md";
    const conflictingPath = "wiki/commerce/order-pipeline/order-item.md";
    const initialPlan = JSON.stringify({
      summary: "order protocol",
      proposed_folders: [
        {
          path: "commerce/order-pipeline",
          display_name: "订单链路",
          description: "订单处理链路",
        },
      ],
      pages: [
        {
          path: conflictingPath,
          action: "create",
          type: "entity",
          title: "OrderItem",
          reuse_reason: "订单核心实体",
        },
      ],
    });
    const repairedPlan = JSON.stringify({
      summary: "order protocol",
      pages: [
        {
          path: existingPath,
          action: "update",
          type: "entity",
          title: "OrderItem",
          document_id: "doc-order-1",
        },
      ],
    });
    const generatedFile =
      `---FILE: ${existingPath}\n---\ntitle: OrderItem\ntype: entity\n---\n# OrderItem\n\n更新正文。\n---END FILE---\n`;

    const existingDoc = {
      id: "doc-order-1",
      filename: "order-item.md",
      title: "OrderItem",
      path: existingPath,
      relative_path: existingPath,
      source_kind: "wiki",
      content: "# OrderItem\n",
    };
    const createFolder = vi.fn().mockResolvedValue(undefined);
    const db = {
      ...mockStore(),
      createFolder,
      getDocumentByRelativePath: async (p: string) => (p === existingPath ? existingDoc : null),
      listDocumentsFiltered: async () => [existingDoc],
    } as unknown as Store;

    const repairPrompts: string[] = [];
    const customRunner = makeRunner((input) => {
      if (input.purpose === "generation") return generatedFile;
      if (input.purpose === "repair") {
        repairPrompts.push(input.userPrompt);
        return `\`\`\`json\n${repairedPlan}\n\`\`\``;
      }
      return `\`\`\`json\n${initialPlan}\n\`\`\``;
    });

    const pipeline = new Pipeline("", db, customRunner);
    pipeline.setToolLoopConfig({ maxRounds: 0, maxToolCallsPerRound: 0 });
    const written = await pipeline.ingestNormalized(source);

    expect(written).toEqual([existingPath]);
    expect(repairPrompts).toHaveLength(1);
    expect(repairPrompts[0]).toContain(existingPath);
    expect(repairPrompts[0]).toContain("document_id=doc-order-1");
    expect(createFolder).not.toHaveBeenCalled();
  });

  it("retries tool-free JSON repair when planOnly encounters truncated plan JSON", async () => {
    const customRunner = makeRunner((input) => {
      if (input.purpose === "repair") {
        return '已修复。\n\n```json\n{"summary":"repaired plan","changes":[{"path":"wiki/system-network/proxy-dns/a.md","action":"update","rationale":"ok"}]}\n```';
      }
      if (input.purpose === "plan") {
        return '计划说明\n\n```json\n{"summary":"truncated","changes":[{"path":"wiki/system-network/proxy-dns/a.md"';
      }
      return plan;
    });

    const pipeline = new Pipeline("", mockStore(), customRunner);
    pipeline.setToolLoopConfig({ maxRounds: 0, maxToolCallsPerRound: 0 });
    const res = await pipeline.planOnly(source, "");
    expect(JSON.parse(res.planJson)).toEqual({
      summary: "repaired plan",
      changes: [{ path: "wiki/system-network/proxy-dns/a.md", action: "update", rationale: "ok" }],
    });
  });

  it("auto-creates proposed_folders during applyFromPlan even under enforce mode (P0 fix)", async () => {
    const folders: Array<{ path: string; display_name?: string; description?: string }> = [];
    const db = {
      ...mockStore(),
      getConfig: async (key: string) => (key === "structure_policy_mode" ? "enforce" : ""),
      listFolders: async () => folders.map((f) => ({ path: f.path, display_name: f.display_name ?? f.path, description: f.description ?? "", sort_order: 0 })),
      createFolder: async (f: { path: string; display_name?: string; description?: string }) => {
        folders.push(f);
      },
    } as unknown as Store;

    const approvedPlanJson = JSON.stringify({
      summary: "新增 grepom 目录与经验页",
      proposed_folders: [
        { path: "dev-tools/grepom", display_name: "grepom", description: "grepom docs" },
      ],
      changes: [
        { path: "wiki/dev-tools/grepom/grepom-semantics.md", action: "create", rationale: "new doc" },
      ],
    });
    const customRunner = makeRunner(() =>
      "---FILE: wiki/dev-tools/grepom/grepom-semantics.md\n---\ntitle: grepom 语义\ntype: experience\nkind: practice\nstatus: draft\n---\n# grepom\n正文\n---END FILE---\n",
    );
    const pipeline = new Pipeline("", db, customRunner);
    pipeline.setChangeSetMeta("review_apply", "job-apply-1", "rev-1", "grepom.md", "body");
    const res = await pipeline.applyFromPlan(source, approvedPlanJson);
    expect(res.written).toEqual(["wiki/dev-tools/grepom/grepom-semantics.md"]);
    expect(folders.some((f) => f.path === "dev-tools/grepom")).toBe(true);
  });

  it("supports ingest_review_mode=skip and ingest_review_mode=auto (approve & non-blocking fallback)", async () => {
    const folderPlan = JSON.stringify({
      summary: "新建目录与页面",
      proposed_folders: [
        { path: "dev-tools/grepom", display_name: "grepom", description: "grepom docs" },
      ],
      pages: [
        {
          path: "wiki/dev-tools/grepom/grepom-semantics.md",
          action: "create",
          type: "experience",
          title: "grepom 语义",
          reuse_reason: "独立经验",
          relations: [],
        },
      ],
    });
    const genFile =
      "---FILE: wiki/dev-tools/grepom/grepom-semantics.md\n---\ntitle: grepom 语义\ntype: experience\nkind: practice\nstatus: draft\n---\n# grepom\n正文\n---END FILE---\n";

    // 1. skip mode bypasses non-open folder review gate under enforce mode
    const skipFolders: string[] = [];
    const skipDb = {
      ...mockStore(),
      getConfig: async (key: string) =>
        key === "ingest_review_mode" ? "skip" : key === "structure_policy_mode" ? "enforce" : "",
      listFolders: async () => skipFolders.map((p) => ({ path: p, display_name: p, description: "", sort_order: 0 })),
      createFolder: async (f: { path: string }) => {
        skipFolders.push(f.path);
      },
    } as unknown as Store;
    const skipPipeline = new Pipeline(
      "",
      skipDb,
      makeRunner((input) => (input.purpose === "generation" ? genFile : `\`\`\`json\n${folderPlan}\n\`\`\``)),
    );
    skipPipeline.setToolLoopConfig({ maxRounds: 0, maxToolCallsPerRound: 0 });
    const skipWritten = await skipPipeline.ingestNormalized(source);
    expect(skipWritten).toEqual(["wiki/dev-tools/grepom/grepom-semantics.md"]);
    expect(skipFolders).toContain("dev-tools/grepom");

    // 2. auto mode approve writes and exposes autoReviewAudit
    const autoFolders: string[] = [];
    const autoDb = {
      ...mockStore(),
      getConfig: async (key: string) =>
        key === "ingest_review_mode" ? "auto" : key === "structure_policy_mode" ? "enforce" : "",
      listFolders: async () => autoFolders.map((p) => ({ path: p, display_name: p, description: "", sort_order: 0 })),
      createFolder: async (f: { path: string }) => {
        autoFolders.push(f.path);
      },
    } as unknown as Store;
    const autoPipeline = new Pipeline(
      "",
      autoDb,
      makeRunner((input) => {
        if (input.purpose === "review") return '```json\n{"decision":"approve","reason":"目录规范"}\n```';
        if (input.purpose === "generation") return genFile;
        return `\`\`\`json\n${folderPlan}\n\`\`\``;
      }),
    );
    autoPipeline.setToolLoopConfig({ maxRounds: 0, maxToolCallsPerRound: 0 });
    const autoWritten = await autoPipeline.ingestNormalized(source);
    expect(autoWritten).toEqual(["wiki/dev-tools/grepom/grepom-semantics.md"]);
    const audit = autoPipeline.consumeLastAutoReviewAudit();
    expect(audit?.decision).toBe("approve");
    expect(audit?.triggerCode).toBe("folder_review");

    // 3. auto mode fallback (legacy escalate or invalid review output) approves original plan without blocking
    const escFolders: string[] = [];
    const escDb = {
      ...mockStore(),
      getConfig: async (key: string) =>
        key === "ingest_review_mode" ? "auto" : key === "structure_policy_mode" ? "enforce" : "",
      listFolders: async () => escFolders.map((p) => ({ path: p, display_name: p, description: "", sort_order: 0 })),
      createFolder: async (f: { path: string }) => {
        escFolders.push(f.path);
      },
    } as unknown as Store;
    const escPipeline = new Pipeline(
      "",
      escDb,
      makeRunner((input) => {
        if (input.purpose === "review") return '```json\n{"decision":"escalate","reason":"旧模式返回值"}\n```';
        if (input.purpose === "generation") return genFile;
        return `\`\`\`json\n${folderPlan}\n\`\`\``;
      }),
    );
    escPipeline.setToolLoopConfig({ maxRounds: 0, maxToolCallsPerRound: 0 });
    const escWritten = await escPipeline.ingestNormalized(source);
    expect(escWritten).toEqual(["wiki/dev-tools/grepom/grepom-semantics.md"]);
    expect(escFolders).toContain("dev-tools/grepom");
    const escAudit = escPipeline.consumeLastAutoReviewAudit();
    expect(escAudit?.decision).toBe("approve");
    expect(escAudit?.reason).toContain("非标准裁决");
  });

  it("injects archive metadata hints and linked documents into analysis prompt on archive_update", async () => {
    const capturedPrompts: string[] = [];
    const db = {
      ...mockStore(),
      getDocument: async (id: string) =>
        id === "doc-99"
          ? { id: "doc-99", relative_path: "wiki/git-operations/branch-audit/audit.md", title: "分支盘点", content: "# 分支盘点" }
          : null,
      getDocumentByRelativePath: async (p: string) =>
        p === "wiki/git-operations/branch-audit/audit.md"
          ? { id: "doc-99", relative_path: "wiki/git-operations/branch-audit/audit.md", title: "分支盘点", content: "# 分支盘点" }
          : null,
      listFolders: async () => [
        { path: "git-operations", display_name: "Git", description: "", sort_order: 0 },
        { path: "git-operations/branch-audit", display_name: "Branch Audit", description: "", sort_order: 0 },
      ],
    } as unknown as Store;
    const pipeline = new Pipeline(
      "",
      db,
      makeRunner((input) => {
        if (input.purpose === "analysis") {
          capturedPrompts.push(input.userPrompt);
          return `\`\`\`json
{"summary":"更新已有页","pages":[{"path":"wiki/git-operations/branch-audit/audit.md","action":"update","document_id":"doc-99","type":"experience","title":"分支盘点","relations":[]}]}
\`\`\``;
        }
        if (input.purpose === "repair") return "";
        return "---FILE: wiki/git-operations/branch-audit/audit.md\n---\ntitle: 分支盘点\ntype: experience\nstatus: draft\n---\n# 分支盘点\n新事实\n---END FILE---\n";
      }),
    );
    pipeline.setToolLoopConfig({ maxRounds: 0, maxToolCallsPerRound: 0 });
    pipeline.setArchiveContext({
      eventType: "archive_update",
      archiveFileId: "af-99",
      relativePath: "ops/audit.md",
      tags: ["git", "audit"],
      metadata: { wiki_folder_hint: "git-operations/branch-audit", page_type_hint: "experience" },
      linkedDocuments: [
        {
          document_id: "doc-99",
          title: "分支盘点",
          relative_path: "wiki/git-operations/branch-audit/audit.md",
          page_type: "experience",
          relation: "ingest_source",
          created_at: "",
        },
      ],
    });
    const written = await pipeline.ingestNormalized(source);
    expect(written).toEqual(["wiki/git-operations/branch-audit/audit.md"]);
    expect(capturedPrompts[0]).toContain("wiki/git-operations/branch-audit/");
    expect(capturedPrompts[0]).toContain("doc-99");
    expect(capturedPrompts[0]).toContain("档案更新同步上下文");
  });

  it("injects caller hints into both analysis and generation prompts", async () => {
    const promptsByPurpose = new Map<string, string>();
    const pipeline = new Pipeline(
      "",
      mockStore(),
      makeRunner((input) => {
        promptsByPurpose.set(input.purpose, input.userPrompt);
        return input.purpose === "generation" ? file : plan;
      }),
    );
    pipeline.setToolLoopConfig({ maxRounds: 0, maxToolCallsPerRound: 0 });
    pipeline.setIngestHints({
      page_type: "experience",
      experience_kind: "pitfall",
      target_folder: "产品与项目/llmwiki",
      tags: ["api", "oauth"],
      symptoms: ["401 invalid_token"],
    });

    await expect(pipeline.ingestNormalized(source)).resolves.toEqual([pagePath]);
    for (const purpose of ["analysis", "generation"]) {
      const p = promptsByPurpose.get(purpose) ?? "";
      expect(p).toContain("Caller Hints");
      expect(p).toContain("wiki/产品与项目/llmwiki/");
      expect(p).toContain("`experience`");
      expect(p).toContain("`pitfall`");
      expect(p).toContain("api, oauth");
      expect(p).toContain("401 invalid_token");
    }
  });

  it("recovers when analysis_repair outputs existing folder paths as strings and instructs object schema in repair prompt", async () => {
    let repairSystemPrompt = "";
    const existingDoc = {
      id: "doc-sight-1",
      filename: "sight-studio.md",
      title: "Sight Studio",
      path: "wiki/products/third-party-platforms/sight-studio.md",
      relative_path: "wiki/products/third-party-platforms/sight-studio.md",
      source_kind: "wiki",
      content: "---\ntitle: Sight Studio\ntype: entity\n---\n# Sight Studio\n已有事实。\n",
    };
    const db = {
      ...mockStore(),
      listDocumentsFiltered: async () => [existingDoc],
      getDocumentByRelativePath: async (p: string) =>
        p === existingDoc.relative_path ? existingDoc : null,
      listFolders: async () => [
        { path: "products", display_name: "产品", description: "", sort_order: 0 },
        { path: "products/third-party-platforms", display_name: "第三方平台", description: "", sort_order: 0 },
      ],
    } as unknown as Store;

    const pipeline = new Pipeline(
      "",
      db,
      makeRunner((input) => {
        if (input.purpose === "analysis") {
          return JSON.stringify({
            summary: "新建冲突实体页",
            proposed_folders: [],
            pages: [
              {
                path: "wiki/products/personal-apps/sight-studio.md",
                action: "create",
                type: "entity",
                title: "Sight Studio",
                reuse_reason: "独立实体",
              },
            ],
          });
        }
        if (input.purpose === "repair") {
          repairSystemPrompt = input.systemPrompt;
          return JSON.stringify({
            summary: "改写为更新已有实体页",
            proposed_folders: ["products/third-party-platforms"],
            pages: [
              {
                path: "wiki/products/third-party-platforms/sight-studio.md",
                action: "update",
                document_id: "doc-sight-1",
                type: "entity",
                title: "Sight Studio",
                relations: [],
              },
            ],
          });
        }
        return "---FILE: wiki/products/third-party-platforms/sight-studio.md\n---\ntitle: Sight Studio\ntype: entity\n---\n# Sight Studio\n已有事实。\n补充新事实。\n---END FILE---\n";
      }),
    );
    pipeline.setToolLoopConfig({ maxRounds: 0, maxToolCallsPerRound: 0 });

    const written = await pipeline.ingestNormalized(source);
    expect(written).toEqual(["wiki/products/third-party-platforms/sight-studio.md"]);
    expect(repairSystemPrompt).toContain("display_name");
    expect(repairSystemPrompt).toContain("禁止输出字符串数组");
  });

  it("auto-repairs missing frontmatter opening --- fence in generation output without extra LLM retry", async () => {
    let generationCalls = 0;
    const db = {
      ...mockStore(),
      listFolders: async () => [
        { path: "backend-databases", display_name: "后端与数据库", description: "", sort_order: 0 },
        { path: "backend-databases/postgresql", display_name: "PostgreSQL", description: "", sort_order: 0 },
      ],
    } as unknown as Store;

    const targetPath = "wiki/backend-databases/postgresql/pg-param-type-mismatch.md";
    const pipeline = new Pipeline(
      "",
      db,
      makeRunner((input) => {
        if (input.purpose === "analysis") {
          return JSON.stringify({
            summary: "记录 PostgreSQL 同占位符类型推断冲突经验",
            proposed_folders: [],
            pages: [
              {
                path: targetPath,
                action: "create",
                type: "experience",
                title: "PostgreSQL 参数类型推导冲突",
                reuse_reason: "同类参数复用报错可复用",
                relations: [],
              },
            ],
          });
        }
        generationCalls += 1;
        // Real failure shape: model omits the opening `---` right after `---FILE:`
        return [
          `---FILE: ${targetPath}`,
          "title: PostgreSQL 参数类型推导冲突",
          "type: experience",
          "kind: pitfall",
          "status: validated",
          "date: 2026-12-11",
          "---",
          "# PostgreSQL 参数类型推导冲突",
          "",
          "## 经验结论",
          "拆分 SQL 或显式强转。",
          "---END FILE---",
        ].join("\n");
      }),
    );
    pipeline.setToolLoopConfig({ maxRounds: 0, maxToolCallsPerRound: 0 });

    const written = await pipeline.ingestNormalized(source);
    expect(written).toEqual([targetPath]);
    expect(generationCalls).toBe(1);
  });

  it("retries generation once with feedback when output drifts from page plan and fails with GenerationPlanMismatchError if still drifted", async () => {
    const db = {
      ...mockStore(),
      listFolders: async () => [
        { path: "backend-databases", display_name: "后端与数据库", description: "", sort_order: 0 },
        { path: "backend-databases/postgresql", display_name: "PostgreSQL", description: "", sort_order: 0 },
      ],
    } as unknown as Store;

    const targetPath = "wiki/backend-databases/postgresql/pg-param-type-mismatch.md";
    const planJson = JSON.stringify({
      summary: "记录 PostgreSQL 参数类型推断经验",
      proposed_folders: [],
      pages: [
        {
          path: targetPath,
          action: "create",
          type: "experience",
          title: "PostgreSQL 参数类型推导冲突",
          reuse_reason: "同类报错可复用",
          relations: [],
        },
      ],
    });

    // Case 1: self-heals on retry
    let genCalls = 0;
    let retryUserPrompt = "";
    const recoveringPipeline = new Pipeline(
      "",
      db,
      makeRunner((input) => {
        if (input.purpose === "analysis") return planJson;
        genCalls += 1;
        if (genCalls === 1) {
          return `---FILE: ${targetPath}\n---\ntitle: PostgreSQL 参数类型推导冲突\ntype: concept\n---\n# PostgreSQL 参数类型推导冲突\n---END FILE---\n`;
        }
        retryUserPrompt = input.userPrompt;
        return `---FILE: ${targetPath}\n---\ntitle: PostgreSQL 参数类型推导冲突\ntype: experience\n---\n# PostgreSQL 参数类型推导冲突\n---END FILE---\n`;
      }),
    );
    recoveringPipeline.setToolLoopConfig({ maxRounds: 0, maxToolCallsPerRound: 0 });
    await expect(recoveringPipeline.ingestNormalized(source)).resolves.toEqual([targetPath]);
    expect(genCalls).toBe(2);
    expect(retryUserPrompt).toContain("期望 experience，实际 concept");

    // Case 2: still drifted after 1 retry -> throws GenerationPlanMismatchError
    let failingGenCalls = 0;
    const failingPipeline = new Pipeline(
      "",
      db,
      makeRunner((input) => {
        if (input.purpose === "analysis") return planJson;
        failingGenCalls += 1;
        return `---FILE: ${targetPath}\n---\ntitle: PostgreSQL 参数类型推导冲突\ntype: concept\n---\n# PostgreSQL 参数类型推导冲突\n---END FILE---\n`;
      }),
    );
    failingPipeline.setToolLoopConfig({ maxRounds: 0, maxToolCallsPerRound: 0 });
    await expect(failingPipeline.ingestNormalized(source)).rejects.toThrow(GenerationPlanMismatchError);
    expect(failingGenCalls).toBe(2);
  });
});
