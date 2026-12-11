import { describe, expect, it } from "vitest";
import {
  buildCoverageTermTsqueries,
  buildGroupTsqueries,
  buildSearchTsvectorText,
  buildTsqueryFromGroups,
  toTsqueryAtom,
} from "./fts_text.js";

describe("fts_text", () => {
  it("extracts ASCII identifiers, camelCase parts, and CJK full runs + 2-grams", () => {
    const tsv = buildSearchTsvectorText("DNS 多源解析 smart_bid_dict_v7 OrderDraft http-401");
    const tokens = tsv.split(" ");
    expect(tokens).toContain("dns");
    expect(tokens).toContain("多源解析");
    expect(tokens).toContain("多源");
    expect(tokens).toContain("源解");
    expect(tokens).toContain("解析");
    expect(tokens).toContain("orderdraft");
    expect(tokens).toContain("order");
    expect(tokens).toContain("draft");
    // Multi-part identifiers keep parts adjacent without hyphen-negative-int pitfalls
    expect(tsv).toContain("smart bid dict v7");
    expect(tsv).toContain("http 401");
  });

  it("caps emitted tokens for huge documents without dropping trailing unique terms", () => {
    const repeated = "系统架构连接池配置参数 ".repeat(500);
    const tail = "unique_tail_marker_999 尾段专属词";
    const tsv = buildSearchTsvectorText(`${repeated} ${tail}`, 200);
    const tokens = tsv.split(" ");
    expect(tokens.length).toBeLessThanOrEqual(200);
    expect(tsv).toContain("unique tail marker 999");
    expect(tokens).toContain("尾段专属词");
  });

  it("converts terms safely into PostgreSQL tsquery atoms and group queries", () => {
    expect(toTsqueryAtom("smart_bid_dict_v7")).toBe("(smart <-> bid <-> dict <-> v7)");
    expect(toTsqueryAtom("pg-pool-exhausted")).toBe("(pg <-> pool <-> exhausted)");
    expect(toTsqueryAtom("dns", { prefixAscii: true })).toBe("dns:*");
    expect(toTsqueryAtom("多源解析", { prefixAscii: true })).toBe("多源解析");
    expect(toTsqueryAtom("()&|!:'")).toBe("");

    const groups = [
      ["dns"],
      ["多源解析", "多源", "源解", "解析"],
      ["smart_bid_dict_v7"],
    ];
    expect(buildGroupTsqueries(groups)).toEqual([
      "dns",
      "(多源解析 | 多源 | 源解 | 解析)",
      "(smart <-> bid <-> dict <-> v7)",
    ]);
    expect(buildTsqueryFromGroups(groups, true)).toBe(
      "dns & (多源解析 | 多源 | 源解 | 解析) & (smart <-> bid <-> dict <-> v7)",
    );
    expect(buildTsqueryFromGroups(groups, false)).toBe(
      "dns | (多源解析 | 多源 | 源解 | 解析) | (smart <-> bid <-> dict <-> v7)",
    );
    expect(buildCoverageTermTsqueries(["dns", "多源", "多源", "解析"], 3)).toEqual(["dns", "多源", "解析"]);
  });
});
