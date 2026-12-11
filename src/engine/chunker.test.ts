import { describe, expect, it } from "vitest";
import {
  chunkText,
  computeChunkContentHash,
  defaultChunkConfig,
  estimateTokens,
  formatContextualChunkText,
  resolveChunkConfig,
  splitSentences,
  stripYamlFrontmatter,
} from "./chunker.js";

describe("chunker", () => {
  it("uses the documented defaults", () => {
    expect(defaultChunkConfig()).toEqual({ chunkSize: 512, chunkOverlap: 128, minTokens: 32 });
  });

  it("estimates roughly one token per four ASCII chars and 1.5 tokens per CJK char", () => {
    expect(estimateTokens("abcd")).toBe(1);
    expect(estimateTokens("abcdefgh")).toBe(2);
    expect(estimateTokens("")).toBe(1);
    expect(estimateTokens("中文测试字符数量估算")).toBe(15);
    expect(estimateTokens("混合ab测试")).toBe(6); // 4*1.5 + 2*0.25 = 6.5 -> 6
  });

  it("returns no chunks for empty or frontmatter-only input", () => {
    expect(chunkText("", 1, defaultChunkConfig())).toEqual([]);
    expect(chunkText("---\ntitle: Only Meta\ntype: concept\n---\n\n   ", 1, defaultChunkConfig())).toEqual([]);
  });

  it("strips YAML frontmatter before chunking and records exact startChar in original text", () => {
    const doc = [
      "---",
      "title: 短中文页面",
      "type: concept",
      "tags: [db, pool]",
      "---",
      "",
      "# 概述",
      "",
      "连接池超时参数设置建议。",
    ].join("\n");

    const { body, bodyStartChar } = stripYamlFrontmatter(doc);
    expect(body.trimStart().startsWith("# 概述")).toBe(true);
    expect(bodyStartChar).toBeGreaterThan(0);

    const chunks = chunkText(doc, 1, defaultChunkConfig());
    expect(chunks).toHaveLength(1);
    expect(chunks[0]!.content).not.toContain("title: 短中文页面");
    expect(chunks[0]!.content).not.toContain("tags:");
    expect(chunks[0]!.content).toContain("连接池超时参数设置建议。");
    expect(chunks[0]!.startChar).toBe(doc.indexOf("# 概述"));
    expect(doc.slice(chunks[0]!.startChar, chunks[0]!.startChar + 4)).toBe("# 概述");
  });

  it("guarantees at least one chunk for short Chinese pages below minTokens", () => {
    const text = "这是一篇不到二十字的短中文文档。";
    expect(estimateTokens(text)).toBeLessThan(defaultChunkConfig().minTokens);
    const chunks = chunkText(text, 1, defaultChunkConfig());
    expect(chunks).toHaveLength(1);
    expect(chunks[0]!.content).toBe(text);
    expect(chunks[0]!.startChar).toBe(0);
  });

  it("merges ultra-short trailing paragraphs into the previous chunk instead of dropping them", () => {
    const p1 = "第一段详细说明系统架构的核心组件和通信边界。".repeat(4);
    const p2 = "第二段补充故障恢复策略以及重试退避时间配置。".repeat(4);
    const shortTail = "补充一句总结。"; // 7 CJK chars -> 10 tokens < minTokens(32)
    const doc = `${p1}\n\n${p2}\n\n${shortTail}`;

    const chunks = chunkText(doc, 1, { chunkSize: 160, chunkOverlap: 0, minTokens: 32 });
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    expect(chunks.at(-1)!.content).toContain(shortTail);
  });

  it("keeps a short document as one chunk with page metadata", () => {
    const text = "A short paragraph about attention and transformers.";
    const chunks = chunkText(text, 7, { chunkSize: 512, chunkOverlap: 0, minTokens: 1 });
    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.page).toBe(7);
    expect(chunks[0]?.index).toBe(0);
    expect(chunks[0]?.content).toContain("attention");
    expect(chunks[0]?.startChar).toBe(0);
  });

  it("records the heading breadcrumb and isolates section boundaries", () => {
    const text = "# Architecture\n\n## Ingest pipeline\n\nA pipeline paragraph that is reasonably long enough to keep as a chunk.";
    const chunks = chunkText(text, 1, { chunkSize: 512, chunkOverlap: 0, minTokens: 1 });
    expect(chunks.length).toBeGreaterThan(0);
    expect(chunks.at(-1)?.headerBreadcrumb).toBe("Architecture > Ingest pipeline");
  });

  it("protects fenced code blocks (backticks and tildes) from splitting and breadcrumb pollution", () => {
    const codeBlock = [
      "```bash",
      "# fake heading inside code block",
      "",
      "## another fake heading",
      "echo 'hello world'",
      "```",
    ].join("\n");
    const tildeBlock = [
      "~~~python",
      "# python comment not a heading",
      "",
      "def run():",
      "    return 42",
      "~~~",
    ].join("\n");
    const doc = `# Real Section\n\nIntro paragraph before code.\n\n${codeBlock}\n\nMiddle paragraph.\n\n${tildeBlock}\n\nAfter code.`;

    const chunks = chunkText(doc, 1, { chunkSize: 60, chunkOverlap: 0, minTokens: 1 });
    const bashChunk = chunks.find((c) => c.content.includes("echo 'hello world'"));
    const pyChunk = chunks.find((c) => c.content.includes("def run():"));

    expect(bashChunk).toBeDefined();
    expect(bashChunk!.content).toContain(codeBlock);
    expect(pyChunk).toBeDefined();
    expect(pyChunk!.content).toContain(tildeBlock);
    expect(chunks.every((c) => c.headerBreadcrumb === "Real Section")).toBe(true);
  });

  it("protects GFM tables from being split mid-table", () => {
    const table = [
      "| Parameter | Default | Description |",
      "| --- | --- | --- |",
      "| timeout_ms | 2500 | Query embedding hard timeout |",
      "| chunk_size | 512 | Target chunk size in tokens |",
      "| chunk_overlap | 128 | Overlap token budget |",
    ].join("\n");
    const doc = `# Config Reference\n\n${"Background text about configuration parameters. ".repeat(8)}\n\n${table}\n\n${"Closing notes after the table. ".repeat(8)}`;

    const chunks = chunkText(doc, 1, { chunkSize: 80, chunkOverlap: 0, minTokens: 1 });
    const tableChunk = chunks.find((c) => c.content.includes("| timeout_ms |"));
    expect(tableChunk).toBeDefined();
    expect(tableChunk!.content).toContain(table);
    expect(tableChunk!.headerBreadcrumb).toBe("Config Reference");
  });

  it("implements real paragraph-level chunkOverlap and advancing startChar", () => {
    const p1 = "Paragraph one explains database connection pooling limits in detail and why saturation occurs under bursts.";
    const p2 = "Paragraph two explains statement timeout guards and retry jitter strategies for resilient backend services.";
    const p3 = "Paragraph three explains index scan selection with materialized tsvector columns and cosine distance bounds.";
    const p4 = "Paragraph four explains observability metrics for query latency and automatic keyword fallback transparency.";
    const doc = [p1, p2, p3, p4].join("\n\n");

    const chunks = chunkText(doc, 1, { chunkSize: 60, chunkOverlap: 30, minTokens: 1 });
    expect(chunks.length).toBeGreaterThanOrEqual(3);
    // Adjacent chunks share trailing paragraph/sentence overlap
    expect(chunks[1]!.content).toContain(p2);
    expect(chunks[0]!.content).toContain(p2);
    // startChar tracks real document offsets and advances monotonically
    for (let i = 0; i < chunks.length; i += 1) {
      const firstLine = chunks[i]!.content.split("\n")[0]!;
      expect(doc.slice(chunks[i]!.startChar, chunks[i]!.startChar + firstLine.length)).toBe(firstLine);
      if (i > 0) {
        expect(chunks[i]!.startChar).toBeGreaterThan(chunks[i - 1]!.startChar);
      }
    }
  });

  it("splits oversized paragraphs at sentence boundaries", () => {
    const sentence = "This sentence is repeated to exceed the chunk size. ";
    const text = sentence.repeat(40);
    const chunks = chunkText(text, 1, { chunkSize: 64, chunkOverlap: 0, minTokens: 1 });
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.content.length > 0)).toBe(true);
  });

  it("splits CJK sentence endings", () => {
    expect(splitSentences("第一句。第二句！第三句？")).toEqual(["第一句。", "第二句！", "第三句？"]);
  });

  it("formats contextual chunk text and computes stable content hashes", () => {
    const ctx = formatContextualChunkText("连接池指南", "排查 > 参数调优", "max_connections 默认为 100");
    expect(ctx).toBe("[连接池指南] 排查 > 参数调优\nmax_connections 默认为 100");
    expect(formatContextualChunkText("连接池指南", "", "正文")).toBe("[连接池指南]\n正文");
    expect(formatContextualChunkText("", "", "正文")).toBe("正文");
    expect(computeChunkContentHash(ctx)).toMatch(/^[a-f0-9]{64}$/);
  });

  it("resolves chunk_size and chunk_overlap settings safely with bounds", () => {
    expect(resolveChunkConfig("", "")).toEqual(defaultChunkConfig());
    expect(resolveChunkConfig("256", "64")).toEqual({ chunkSize: 256, chunkOverlap: 64, minTokens: 32 });
    // Overlap capped at 50% of chunkSize
    expect(resolveChunkConfig("128", "500")).toEqual({ chunkSize: 128, chunkOverlap: 64, minTokens: 32 });
    // Invalid values fall back to defaults
    expect(resolveChunkConfig("abc", "-5")).toEqual(defaultChunkConfig());
  });
});
