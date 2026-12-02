import { describe, expect, it } from "vitest";
import { composeSystemPrompt, computeRulesHash } from "./prompts.js";

describe("ingest prompts A1 folder & path consistency", () => {
  const baseContext = {
    docLang: "zh",
    rulesSupplement: "",
  };

  it("plan/plan_organize/plan_qa (zh & en) do not emit legacy Chinese/uppercase wiki paths", () => {
    for (const lang of ["zh", "en"]) {
      for (const step of ["plan", "plan_organize", "plan_qa"] as const) {
        const prompt = composeSystemPrompt(step, { ...baseContext, docLang: lang });
        expect(prompt).not.toContain("wiki/产品与项目/");
        expect(prompt).not.toContain("Example.md");
      }
    }
  });

  it("analysis (zh & en) forbids wiki/sources/ summary pages and requires noun-phrase folders", () => {
    const zh = composeSystemPrompt("analysis", { ...baseContext, docLang: "zh" });
    expect(zh).toContain("名词或名词短语");
    expect(zh).toContain("不要规划或生成 wiki/sources/");

    const en = composeSystemPrompt("analysis", { ...baseContext, docLang: "en" });
    expect(en).toContain("noun phrases");
    expect(en).toContain("do not plan or generate wiki/sources/");
  });

  it("analysis (zh) includes single-experience default and clean fenced json start", () => {
    const zh = composeSystemPrompt("analysis", baseContext);
    expect(zh).toContain("每个经验 source 默认只新建 1 个主 experience");
    expect(zh).toContain("围栏内第一行直接以 `{` 开头");
    expect(zh).toContain("严格两级 `domain/group`");
  });

  it("plan prompts include optional 2-level proposed_folders guidance", () => {
    const zhPlan = composeSystemPrompt("plan", baseContext);
    expect(zhPlan).toContain("proposed_folders");
    expect(zhPlan).toContain("两级 domain/group");
  });

  it("localizes format contract and invalidates rulesHash when docLang changes", () => {
    const enGen = composeSystemPrompt("generation", { ...baseContext, docLang: "en" });
    expect(enGen).toContain("[Format Contract");
    expect(enGen).toContain("lowercase English kebab-case slug");
    expect(enGen).not.toContain("【格式契约");

    const enAnalysis = composeSystemPrompt("analysis", { ...baseContext, docLang: "en" });
    expect(enAnalysis).toContain("[Format Contract");
    expect(enAnalysis).not.toContain('"title":"中文标题"');

    const hZh = computeRulesHash({ purpose: "p", rules: "r" }, "", "zh");
    const hEn = computeRulesHash({ purpose: "p", rules: "r" }, "", "en");
    expect(hZh).not.toBe(hEn);
  });
});
