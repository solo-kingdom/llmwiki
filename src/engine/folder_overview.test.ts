import { describe, expect, it } from "vitest";
import type { Document, WikiFolderWithCounts } from "../store/types.js";
import {
  buildFolderOverviewData,
  buildRootOverviewData,
  formatFolderOverviewMarkdown,
  formatRootOverviewMarkdown,
  isOverviewPseudoPath,
} from "./folder_overview.js";

function makeDoc(
  relPath: string,
  pageType: string,
  title: string,
  opts?: { archived_at?: string; updated_at?: string; status?: string },
): Document {
  return {
    id: `id-${relPath}`,
    user_id: "default",
    filename: relPath.split("/").pop()!,
    title,
    path: `/${relPath.split("/").slice(0, -1).join("/")}/`,
    relative_path: relPath,
    source_kind: "wiki",
    file_type: "md",
    file_size: 100,
    document_number: 1,
    status: opts?.status ?? "ready",
    page_count: 0,
    content: `---\ntitle: ${title}\ntype: ${pageType}\n---\n# ${title}\n\nSummary for ${title}.\n`,
    tags: [],
    date: "2026-12-01",
    metadata: "{}",
    error_message: "",
    version: 1,
    parser: "",
    content_hash: "h",
    stale_since: "",
    highlights: "[]",
    created_at: "2026-12-01T00:00:00Z",
    updated_at: opts?.updated_at ?? "2026-12-01T00:00:00Z",
    page_type: pageType,
    archived_at: opts?.archived_at ?? "",
  };
}

function makeFolder(
  path: string,
  displayName: string,
  description = "",
  sortOrder = 1,
  totalCount = 0,
  directCount = 0,
): WikiFolderWithCounts {
  return {
    path,
    display_name: displayName,
    description,
    sort_order: sortOrder,
    direct_count: directCount,
    total_count: totalCount,
    created_at: "",
    updated_at: "",
  };
}

describe("folder_overview (DB-computed)", () => {
  it("detects overview pseudo-paths", () => {
    expect(isOverviewPseudoPath("wiki/overview.md")).toBe(true);
    expect(isOverviewPseudoPath("wiki/system-network/_overview.md")).toBe(true);
    expect(isOverviewPseudoPath("wiki/system-network/dns.md")).toBe(false);
  });

  it("builds root overview data filtering pseudo-pages and archived docs", () => {
    const folders = [
      makeFolder("system-network", "系统与网络", "网络与基础设施", 1, 1, 0),
      makeFolder("system-network/proxy-dns", "代理与 DNS", "代理与解析", 1, 1, 1),
    ];
    const docs = [
      makeDoc("wiki/overview.md", "page", "旧全局概览"),
      makeDoc("wiki/system-network/_overview.md", "page", "旧目录概览"),
      makeDoc("wiki/system-network/proxy-dns/dns.md", "concept", "DNS 解析", { updated_at: "2026-12-02T10:00:00Z" }),
      makeDoc("wiki/system-network/archived-doc.md", "concept", "已归档文档", { archived_at: "2026-12-01" }),
    ];

    const rootZh = buildRootOverviewData(folders, docs, "zh");
    expect(rootZh.total_pages).toBe(1);
    expect(rootZh.total_folders).toBe(2);
    expect(rootZh.page_types).toEqual({ concept: 1 });
    expect(rootZh.domains).toHaveLength(1);
    expect(rootZh.domains[0]!.total_count).toBe(1);
    expect(rootZh.domains[0]!.children).toHaveLength(1);
    expect(rootZh.recent_pages.map((p) => p.title)).toEqual(["DNS 解析"]);

    const mdZh = formatRootOverviewMarkdown(rootZh);
    expect(mdZh).not.toContain("AUTO_OVERVIEW_START");
    expect(mdZh).not.toContain("AUTO_OVERVIEW_END");
    expect(mdZh).toContain("# 全局总览");
    expect(mdZh).toContain("系统与网络");

    const rootEn = buildRootOverviewData(folders, docs, "en");
    const mdEn = formatRootOverviewMarkdown(rootEn);
    expect(mdEn).toContain("# Global Overview");
    expect(mdEn).not.toContain("AUTO_OVERVIEW");
  });

  it("builds folder overview data with ancestors, child folders, and typed groups", () => {
    const folders = [
      makeFolder("system-network", "系统与网络", "网络与基础设施", 1, 3, 0),
      makeFolder("system-network/proxy-dns", "代理与 DNS", "代理与解析", 1, 3, 2),
      makeFolder("system-network/proxy-dns/sub", "子主题", "子目录", 1, 1, 1),
    ];
    const docs = [
      makeDoc("wiki/system-network/proxy-dns/_overview.md", "page", "旧概览"),
      makeDoc("wiki/system-network/proxy-dns/dns.md", "concept", "DNS 解析"),
      makeDoc("wiki/system-network/proxy-dns/clash.md", "entity", "Clash"),
      makeDoc("wiki/system-network/proxy-dns/sub/tun.md", "experience", "TUN 模式"),
    ];

    const data = buildFolderOverviewData(folders, docs, "system-network/proxy-dns", "zh");
    expect(data).not.toBeNull();
    expect(data!.ancestors).toEqual([
      { path: "system-network", display_name: "系统与网络" },
      { path: "system-network/proxy-dns", display_name: "代理与 DNS" },
    ]);
    expect(data!.child_folders.map((c) => c.path)).toEqual(["system-network/proxy-dns/sub"]);
    expect(data!.direct_count).toBe(2);
    expect(data!.total_count).toBe(3);
    expect(data!.groups.map((g) => g.type)).toEqual(["concept", "entity"]);

    const md = formatFolderOverviewMarkdown(data!);
    expect(md).not.toContain("AUTO_OVERVIEW_START");
    expect(md).not.toContain("AUTO_OVERVIEW_END");
    expect(md).toContain("# 代理与 DNS");
    expect(md).toContain("[[wiki/system-network/proxy-dns/dns.md|DNS 解析]]");
  });
});
