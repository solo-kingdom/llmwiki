import { describe, expect, it, vi } from "vitest";
import type { IngestRunner } from "../harness/ingest_runner.js";
import type { AnalysisPagePlan } from "./page_plan.js";
import { runAutoReview } from "./auto_reviewer.js";

const samplePlan: AnalysisPagePlan = {
  summary: "新增 grepom 多仓语义经验页",
  proposed_folders: [
    {
      path: "dev-tools/grepom",
      display_name: "grepom 多仓管理",
      description: "收 grepom 用法；不收单仓 git",
    },
  ],
  pages: [
    {
      path: "wiki/dev-tools/grepom/grepom-command-semantics.md",
      action: "create",
      type: "experience",
      title: "grepom 多仓命令语义",
      reuse_reason: "独立可复用命令行经验",
      relations: [],
    },
  ],
};

function makeRunner(reply: string | Error): IngestRunner {
  return {
    model: "test-model",
    runStep: vi.fn(),
    runTextTurn: vi.fn(async () => {
      if (reply instanceof Error) throw reply;
      return {
        text: reply,
        stopReason: "stop",
        truncated: false,
        maxTokensUsed: 1024,
      };
    }),
  };
}

describe("runAutoReview", () => {
  it("returns approve when reviewer approves valid plan", async () => {
    const res = await runAutoReview({
      runner: makeRunner('```json\n{"decision":"approve","reason":"目录与页面划分清晰合理"}\n```'),
      sourceName: "grepom.md",
      sourceContent: "grepom sync vs pull",
      folderTreeContext: "",
      plan: samplePlan,
      triggerCode: "folder_review",
      triggerReason: "提议新建目录 dev-tools/grepom",
    });
    expect(res.decision).toBe("approve");
    expect(res.reason).toContain("清晰合理");
  });

  it("returns revise with parsed revisedPlan when reviewer supplies valid revised_plan", async () => {
    const revisedJson = JSON.stringify({
      decision: "revise",
      reason: "复用已有目录 engineering-delivery/git-workspace",
      revised_plan: {
        summary: "复用现有目录",
        pages: [
          {
            path: "wiki/engineering-delivery/git-workspace/grepom-command-semantics.md",
            action: "create",
            type: "experience",
            title: "grepom 多仓命令语义",
            reuse_reason: "归入既有 git-workspace 目录",
            relations: [],
          },
        ],
      },
    });
    const res = await runAutoReview({
      runner: makeRunner(`\`\`\`json\n${revisedJson}\n\`\`\``),
      sourceName: "grepom.md",
      sourceContent: "grepom sync vs pull",
      folderTreeContext: "engineering-delivery/git-workspace",
      plan: samplePlan,
      triggerCode: "folder_review",
      triggerReason: "提议新建目录 dev-tools/grepom",
    });
    expect(res.decision).toBe("revise");
    expect(res.revisedPlan?.pages[0]?.path).toBe(
      "wiki/engineering-delivery/git-workspace/grepom-command-semantics.md",
    );
  });

  it("safely falls back to approve when LLM throws, returns invalid JSON, missing revised_plan, or legacy escalate", async () => {
    const errRes = await runAutoReview({
      runner: makeRunner(new Error("timeout")),
      sourceName: "grepom.md",
      sourceContent: "content",
      folderTreeContext: "",
      plan: samplePlan,
      triggerCode: "folder_review",
      triggerReason: "reason",
    });
    expect(errRes.decision).toBe("approve");
    expect(errRes.fallback).toBe(true);
    expect(errRes.reason).toContain("timeout");

    const badJsonRes = await runAutoReview({
      runner: makeRunner("not json at all"),
      sourceName: "grepom.md",
      sourceContent: "content",
      folderTreeContext: "",
      plan: samplePlan,
      triggerCode: "folder_review",
      triggerReason: "reason",
    });
    expect(badJsonRes.decision).toBe("approve");
    expect(badJsonRes.fallback).toBe(true);

    const missingRevisedRes = await runAutoReview({
      runner: makeRunner('{"decision":"revise","reason":"missing plan"}'),
      sourceName: "grepom.md",
      sourceContent: "content",
      folderTreeContext: "",
      plan: samplePlan,
      triggerCode: "folder_review",
      triggerReason: "reason",
    });
    expect(missingRevisedRes.decision).toBe("approve");
    expect(missingRevisedRes.fallback).toBe(true);

    const legacyEscalateRes = await runAutoReview({
      runner: makeRunner('{"decision":"escalate","reason":"uncertain"}'),
      sourceName: "grepom.md",
      sourceContent: "content",
      folderTreeContext: "",
      plan: samplePlan,
      triggerCode: "folder_review",
      triggerReason: "reason",
    });
    expect(legacyEscalateRes.decision).toBe("approve");
    expect(legacyEscalateRes.fallback).toBe(true);
  });

  it("uses English system and user prompts when docLang is en", async () => {
    let capturedSystem = "";
    let capturedUser = "";
    const runner = {
      runTextTurn: async (req: { systemPrompt: string; userPrompt: string }) => {
        capturedSystem = req.systemPrompt;
        capturedUser = req.userPrompt;
        return { text: '{"decision":"approve","reason":"ok"}' };
      },
    } as never;

    const res = await runAutoReview({
      runner,
      sourceName: "guide.md",
      sourceContent: "hello",
      folderTreeContext: "",
      plan: samplePlan,
      triggerCode: "folder_review",
      triggerReason: "new folder",
      docLang: "en",
    });
    expect(res.decision).toBe("approve");
    expect(capturedSystem).toContain("English conclusion");
    expect(capturedSystem).not.toContain("中文结论");
    expect(capturedUser).toContain("Source file: **guide.md**");
  });
});
