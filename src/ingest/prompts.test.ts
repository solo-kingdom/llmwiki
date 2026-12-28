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

  it("analysis (zh) includes single-experience default, atomic entity rule, and 2-4 level pyramid folders", () => {
    const zh = composeSystemPrompt("analysis", baseContext);
    expect(zh).toContain("每个经验 source 默认只新建 1 个主 experience");
    expect(zh).toContain("围栏内第一行直接以 `{` 开头");
    expect(zh).toContain("2–4 级目录");
    expect(zh).toContain("标题必须是单个具象专名");
  });

  it("plan prompts include optional 2-4 level pyramid proposed_folders guidance", () => {
    const zhPlan = composeSystemPrompt("plan", baseContext);
    expect(zhPlan).toContain("proposed_folders");
    expect(zhPlan).toContain("2–4 级金字塔路径");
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

  it("adapts L0 system contract dynamically to structure_policy_mode and ingest_review_mode", () => {
    const legacyPrompt = composeSystemPrompt("analysis", {
      ...baseContext,
      docLang: "zh",
      policies: { structurePolicyMode: "legacy", ingestReviewMode: "skip" },
    });
    expect(legacyPrompt).toContain("兼容模式（legacy）");
    expect(legacyPrompt).not.toContain("禁止写入 `wiki/` 顶层、孤立 1 级业务目录");
    expect(legacyPrompt).not.toContain("拆分审阅阈值");

    const enforcePrompt = composeSystemPrompt("analysis", {
      ...baseContext,
      docLang: "zh",
      policies: { structurePolicyMode: "enforce", ingestReviewMode: "auto" },
    });
    expect(enforcePrompt).toContain("双树对称金字塔");
    expect(enforcePrompt).toContain("拆分审阅阈值");
  });

  it("removes wiki/queries/ from plan_qa, drops legacy source template, aligns EN prompts, and ignores retired stepAppends", () => {
    for (const lang of ["zh", "en"]) {
      const qaPlan = composeSystemPrompt("plan_qa", { ...baseContext, docLang: lang });
      expect(qaPlan).not.toContain("wiki/queries/");
      expect(qaPlan).toContain("```json");

      const genPrompt = composeSystemPrompt("generation", { ...baseContext, docLang: lang });
      expect(genPrompt).not.toContain("- source (include origin");
      expect(genPrompt).not.toContain("- source（带 origin");
      expect(genPrompt).toContain("tags");
    }

    const enPlanOrg = composeSystemPrompt("plan_organize", { ...baseContext, docLang: "en" });
    expect(enPlanOrg).toContain("proposed_folders");

    const enOrg = composeSystemPrompt("session_organize", { ...baseContext, docLang: "en" });
    expect(enOrg).toContain("kind: pattern");
    expect(enOrg).not.toContain("review_overdue");

    const withRetiredStepAppend = composeSystemPrompt("analysis", {
      ...baseContext,
      stepAppends: { analysis: "SHOULD_NOT_BE_INJECTED_RETIRED" },
    });
    expect(withRetiredStepAppend).not.toContain("SHOULD_NOT_BE_INJECTED_RETIRED");
  });

  it("generation format contract explicitly shows opening --- frontmatter line after ---FILE:", () => {
    const zhGen = composeSystemPrompt("generation", { ...baseContext, docLang: "zh" });
    expect(zhGen).toContain("---FILE: 相对路径\n---\n");
    expect(zhGen).toContain("严禁因 `---FILE:` 省略开头 `---`");

    const enGen = composeSystemPrompt("generation", { ...baseContext, docLang: "en" });
    expect(enGen).toContain("---FILE: relative/path.md\n---\n");
    expect(enGen).toContain("never omit the opening `---`");
  });
});
