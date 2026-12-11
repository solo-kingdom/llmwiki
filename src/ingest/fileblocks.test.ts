import { describe, expect, it } from "vitest";
import { parseFrontmatter } from "../engine/frontmatter.js";
import {
  normalizeWikiFileBlocks,
  normalizeWikiFilePath,
  parseFileBlocksWithContent,
  repairFileBlockFrontmatter,
} from "./fileblocks.js";

describe("fileblocks", () => {
  it("normalizes nested topic paths and legacy shorthand prefixes", () => {
    expect(normalizeWikiFilePath("wiki/AI工程/Agent/harness.md")).toBe("wiki/AI工程/Agent/harness.md");
    expect(normalizeWikiFilePath("AI工程/Agent/harness.md")).toBe("wiki/AI工程/Agent/harness.md");
    expect(normalizeWikiFilePath("concepts/attention.md")).toBe("wiki/concepts/attention.md");
    expect(normalizeWikiFilePath("entity/openai.md")).toBe("wiki/entities/openai.md");
    expect(normalizeWikiFilePath("experience/pg-pool.md")).toBe("wiki/experiences/pg-pool.md");
    expect(normalizeWikiFilePath("ledgers/accounts.md")).toBe("wiki/ledgers/accounts.md");
    expect(() => normalizeWikiFilePath("top-level.md")).toThrow();
  });

  it("repairs FILE blocks missing the opening frontmatter --- fence right after ---FILE:", () => {
    const rawOutput = [
      "---FILE: wiki/backend-databases/postgresql/pg-param-type-mismatch.md",
      "title: PostgreSQL 同占位符 $1 触发 inconsistent types deduced",
      "type: experience",
      "kind: pitfall",
      "status: validated",
      "date: 2026-12-11",
      "tags: [postgresql, sql-pitfall]",
      "---",
      "",
      "# PostgreSQL 同占位符 $1 触发 inconsistent types deduced",
      "",
      "## 经验结论",
      "拆分 SQL 或统一显式强转。",
      "---END FILE---",
    ].join("\n");

    const parsed = parseFileBlocksWithContent(rawOutput);
    const normalized = normalizeWikiFileBlocks(parsed);
    const content = normalized.blocks.get("wiki/backend-databases/postgresql/pg-param-type-mismatch.md")!;

    expect(content.startsWith("---\ntitle:")).toBe(true);
    expect(normalized.adjustments).toContain(
      "wiki/backend-databases/postgresql/pg-param-type-mismatch.md: repaired missing frontmatter opening fence",
    );
    const fm = parseFrontmatter(content);
    expect(fm.type).toBe("experience");
    expect(fm.title).toBe("PostgreSQL 同占位符 $1 触发 inconsistent types deduced");
    expect(fm.kind).toBe("pitfall");
  });

  it("trims leading blank lines or BOM before valid frontmatter", () => {
    const fixed = repairFileBlockFrontmatter("\uFEFF\n\n---\ntitle: Demo\ntype: concept\n---\n# Demo\n");
    expect(fixed.reason).toBe("trimmed leading blank lines before frontmatter");
    expect(fixed.content.startsWith("---\ntitle: Demo")).toBe(true);
  });

  it("does not alter valid frontmatter, DELETE markers, or ordinary markdown with horizontal rules", () => {
    const valid = "---\ntitle: Demo\ntype: concept\n---\n# Demo\n";
    expect(repairFileBlockFrontmatter(valid)).toEqual({ content: valid });
    expect(repairFileBlockFrontmatter("---DELETE---\n")).toEqual({ content: "---DELETE---\n" });

    const headingBeforeRule = "# Title\n\nIntro paragraph\n---\nMore body\n";
    expect(repairFileBlockFrontmatter(headingBeforeRule)).toEqual({ content: headingBeforeRule });

    const plainTextBeforeRule = "note: just a colon sentence\n---\nBody\n";
    expect(repairFileBlockFrontmatter(plainTextBeforeRule)).toEqual({ content: plainTextBeforeRule });
  });
});
