import { describe, expect, it } from "vitest";
import { parseFrontmatter } from "../engine/frontmatter.js";
import type { IngestRunner } from "../harness/ingest_runner.js";
import { diffMergeBody } from "./diff_merge.js";
import { mergeBodyLLM, mergeFrontmatter } from "./merge.js";
import type { JobRecorder } from "./types.js";

describe("mergeFrontmatter", () => {
  it("unions aliases/symptoms and preserves archive locks while updating verification fields", () => {
    const oldYaml = [
      "title: PG Pool",
      "type: experience",
      "kind: pitfall",
      "status: draft",
      "confidence: low",
      "created: 2026-11-01",
      "aliases: [pg-pool]",
      "symptoms: [timeout]",
      "archived_at: 2026-11-10",
      "archive_reason: old-reason",
    ].join("\n");
    const newYaml = [
      "title: Different Title",
      "type: concept",
      "status: validated",
      "confidence: high",
      "last_verified: 2026-11-25",
      "review_after: 2027-02-25",
      "aliases: [pg-pool, pool-exhausted]",
      "symptoms: [too many clients]",
      "archived_at: ''",
    ].join("\n");

    const merged = mergeFrontmatter(oldYaml, newYaml);
    const fm = parseFrontmatter(`---\n${merged}---\n\nBody`);
    expect(fm.title).toBe("PG Pool");
    expect(fm.type).toBe("experience");
    expect(fm.created).toBe("2026-11-01");
    expect(fm.archived_at).toBe("2026-11-10");
    expect(fm.archive_reason).toBe("old-reason");
    expect(fm.confidence).toBe("high");
    expect(fm.status).toBe("validated");
    expect(fm.last_verified).toBe("2026-11-25");
    expect(fm.review_after).toBe("2027-02-25");
    expect(fm.aliases).toEqual(["pg-pool", "pool-exhausted"]);
    expect(fm.symptoms).toEqual(["timeout", "too many clients"]);
  });

  it("rolls stale review_after forward when ingest merge updates last_verified without review_after", () => {
    const oldYaml = [
      "title: VisualDensity Pitfall",
      "type: experience",
      "status: validated",
      "last_verified: 2025-11-18",
      "review_after: 2026-05-18",
    ].join("\n");
    const newYaml = [
      "title: VisualDensity Pitfall",
      "type: experience",
      "last_verified: 2026-12-17",
    ].join("\n");

    const merged = mergeFrontmatter(oldYaml, newYaml);
    const fm = parseFrontmatter(`---\n${merged}---\n\nBody`);
    expect(fm.last_verified).toBe("2026-12-17");
    expect(fm.review_after).toBe("2027-06-16");
  });
});

function makeMergeRunner(handler: (input: { step: string; userPrompt: string; attempt: number }) => string): IngestRunner {
  let attempt = 0;
  return {
    runTextTurn: async (input) => {
      attempt += 1;
      return { text: handler({ step: input.step, userPrompt: input.userPrompt, attempt }) };
    },
  } as unknown as IngestRunner;
}

describe("mergeBodyLLM and diffMergeBody shrink protection", () => {
  it("retries mergeBodyLLM once with explicit length guidance when first attempt shrinks below 70%", async () => {
    const oldBody = "旧内容事实记录。".repeat(40); // 320 chars
    const newBody = "旧内容事实记录。新增 alias 遮蔽案例。";
    const prompts: string[] = [];
    const runner = makeMergeRunner(({ userPrompt, attempt }) => {
      prompts.push(userPrompt);
      if (attempt === 1) return "过度精简的摘要"; // < 70%
      return `${oldBody}\n\n新增 alias 遮蔽案例。`;
    });

    const merged = await mergeBodyLLM(runner, "zh", null, oldBody, newBody);
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain("70%");
    expect(merged).toContain("新增 alias 遮蔽案例");
  });

  it("still throws merge body too aggressive when retry also shrinks below 70%", async () => {
    const oldBody = "旧内容事实记录。".repeat(40);
    const runner = makeMergeRunner(() => "依然过短");
    await expect(mergeBodyLLM(runner, "zh", null, oldBody, "新内容")).rejects.toThrow(
      /merge body too aggressive/,
    );
  });

  it("retries and falls back to old section in diffMergeBody when a large section shrinks below 70%", async () => {
    const longSection = "已有详细排查步骤与命令证据。".repeat(25); // 350 chars
    const stableSection = "稳定保留的诊断结论与参考路径。".repeat(20); // 300 chars
    const oldBody = `# 标题\n\n## 核心要点\n${longSection}\n\n## 排查清单\n${stableSection}`;
    const newBody = `# 标题\n\n## 核心要点\n${longSection}\n补充新的一条。\n\n## 排查清单\n${stableSection}`;

    const warns: string[] = [];
    const recorder = {
      record: (_stage: string, level: string, message: string) => {
        if (level === "warn") warns.push(message);
      },
    } as unknown as JobRecorder;

    let calls = 0;
    const runner = makeMergeRunner(() => {
      calls += 1;
      return "过度浓缩的短句";
    });

    const merged = await diffMergeBody(
      { runner, docLang: "zh", recorder },
      oldBody,
      newBody,
    );
    expect(calls).toBe(2); // initial + 1 retry
    expect(warns.some((w) => w.includes("核心要点"))).toBe(true);
    expect(merged).toContain(longSection);
    expect(merged).toContain(stableSection);
  });
});
