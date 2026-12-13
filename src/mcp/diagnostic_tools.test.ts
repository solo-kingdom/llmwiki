import { describe, expect, it, vi } from "vitest";
import {
  LINT_CODE_MIRROR_DEAD_LINK,
  LINT_CODE_MIRROR_FOLDER_METADATA_MISSING,
  LINT_CODE_MIRROR_ITEM_UNCATEGORIZED,
  LINT_CODE_MIRROR_ORPHAN_FOLDER,
  LINT_CODE_REDACTION_TERM_HIT,
} from "../engine/lint_types.js";
import {
  executeLocalAudit,
  executeLocalGaps,
  executeLocalSimilar,
  executeLocalStructure,
  formatFolderTreeForPrompt,
  matchesFocus,
} from "./diagnostic_tools.js";
import type { Store } from "../store/interfaces.js";

describe("diagnostic_tools structure", () => {
  it("renders nested folders, empty folders, and document page_type", async () => {
    const db = {
      listDocuments: vi.fn().mockResolvedValue([
        {
          id: "d1",
          filename: "harness.md",
          title: "Harness Engineering",
          path: "/wiki/AI工程/Agent/",
          relative_path: "wiki/AI工程/Agent/harness.md",
          source_kind: "wiki",
          page_type: "concept",
          tags: ["agent"],
        },
      ]),
      listFolders: vi.fn().mockResolvedValue([
        {
          path: "AI工程",
          display_name: "AI 工程",
          description: "工程方法",
          sort_order: 1,
          created_at: "",
          updated_at: "",
          direct_count: 0,
          total_count: 1,
        },
        {
          path: "AI工程/Agent",
          display_name: "Agent",
          description: "",
          sort_order: 0,
          created_at: "",
          updated_at: "",
          direct_count: 1,
          total_count: 1,
        },
        {
          path: "待整理",
          display_name: "",
          description: "",
          sort_order: 2,
          created_at: "",
          updated_at: "",
          direct_count: 0,
          total_count: 0,
        },
      ]),
    } as unknown as Store;

    const out = await executeLocalStructure("/tmp/ws", db);
    expect(out).toContain("AI工程/ (AI 工程)");
    expect(out).toContain("Agent/ (Agent)");
    expect(out).toContain("Harness Engineering [concept] [agent]");
    expect(out).toContain("(空目录)");

    const promptTree = formatFolderTreeForPrompt(await db.listFolders(true), await db.listDocuments());
    expect(promptTree).toContain("wiki/AI工程/");
    expect(promptTree).toContain("wiki/AI工程/Agent/");
  });

  it("marks legacy roots as update-only in report and enforce modes", () => {
    const folders = [{
      path: "concepts",
      display_name: "概念",
      description: "旧目录",
      sort_order: 0,
      created_at: "",
      updated_at: "",
      direct_count: 1,
      total_count: 1,
    }];
    const docs = [{
      source_kind: "wiki",
      relative_path: "wiki/concepts/legacy.md",
    }] as never[];
    const output = formatFolderTreeForPrompt(folders, docs, 80, "enforce");
    expect(output).toContain("legacy：仅用于存量更新");
  });

  it("uses vector similarity for executeLocalSimilar when embeddings are available", async () => {
    const db = {
      listDocuments: vi.fn().mockResolvedValue([
        { id: "d1", filename: "a.md", title: "Alpha", relative_path: "wiki/a.md", source_kind: "wiki", content: "a" },
        { id: "d2", filename: "b.md", title: "Beta", relative_path: "wiki/b.md", source_kind: "wiki", content: "b" },
      ]),
      getConfig: vi.fn(async (key: string) => {
        if (key === "embedding_instance_id") return "inst-1";
        if (key === "embedding_model") return "qwen3-embedding:8b";
        return "";
      }),
      findSimilarDocumentsByVector: vi.fn(async () => ({
        embeddedDocs: 2,
        pairs: [
          {
            doc_a_id: "d1",
            path_a: "wiki/a.md",
            title_a: "Alpha",
            doc_b_id: "d2",
            path_b: "wiki/b.md",
            title_b: "Beta",
            score: 0.89,
          },
        ],
      })),
      searchChunks: vi.fn(),
    } as unknown as Store;

    const out = await executeLocalSimilar(db, {});
    expect(out).toContain("向量相似度: 0.89");
    expect(db.searchChunks).not.toHaveBeenCalled();
  });

  it("uses listDocumentsWithContent in executeLocalAudit so long pages are not misreported as shortPages", async () => {
    const longContent = `---\ntitle: Long Page\n---\n\n${"这是一段非常充实的技术文档正文内容。".repeat(30)}`;
    const shortContent = `---\ntitle: Short Page\ntags: [a, b, c]\n---\n\n太短了。`;
    const db = {
      listDocuments: vi.fn().mockResolvedValue([
        { id: "d1", filename: "long.md", title: "Long", relative_path: "wiki/a/long.md", source_kind: "wiki", content: "", tags: [] },
      ]),
      listDocumentsWithContent: vi.fn().mockResolvedValue([
        { id: "d1", filename: "long.md", title: "Long", relative_path: "wiki/a/long.md", source_kind: "wiki", content: longContent, tags: ["eng"] },
        { id: "d2", filename: "short.md", title: "Short", relative_path: "wiki/a/short.md", source_kind: "wiki", content: shortContent, tags: [] },
      ]),
      listUnlinkedArchiveFiles: vi.fn().mockResolvedValue([
        { id: "af1", filename: "spec.md", title: "Spec", folder_path: "docs", relative_path: "docs/spec.md", kind: "markdown", sync_policy: "manual" },
        { id: "af2", filename: "ignored.md", title: "Ignored", folder_path: "ignored-dir", relative_path: "ignored-dir/ignored.md", kind: "markdown", sync_policy: "inherit" },
      ]),
      listArchiveFolders: vi.fn().mockResolvedValue([
        { path: "ignored-dir", display_name: "Ignored", description: "", sort_order: 0, sync_policy: "ignore", direct_count: 1, total_count: 1 },
      ]),
      getConfig: vi.fn().mockResolvedValue("manual"),
    } as unknown as Store;

    const auditOut = await executeLocalAudit("/tmp/ws", db, { focus: "all" });
    expect(db.listDocumentsWithContent).toHaveBeenCalled();
    expect(db.listDocuments).not.toHaveBeenCalled();
    expect(auditOut).toContain("**内容过短** (< 200 字): 1 页");
    expect(auditOut).toContain("未沉淀的档案源文件 (1)");
    expect(auditOut).toContain("docs/spec.md");
    expect(auditOut).not.toContain("ignored-dir/ignored.md");

    const gapsOut = await executeLocalGaps("/tmp/ws", db, { mode: "uncited" });
    expect(gapsOut).toContain("未沉淀的档案源文件 (1)");
    expect(gapsOut).toContain("docs/spec.md");
    expect(gapsOut).not.toContain("ignored-dir/ignored.md");
  });

  it("matches redaction and mirror lint codes in matchesFocus", () => {
    expect(matchesFocus(LINT_CODE_REDACTION_TERM_HIT, "content")).toBe(true);
    expect(matchesFocus(LINT_CODE_MIRROR_ITEM_UNCATEGORIZED, "structure")).toBe(true);
    expect(matchesFocus(LINT_CODE_MIRROR_FOLDER_METADATA_MISSING, "structure")).toBe(true);
    expect(matchesFocus(LINT_CODE_MIRROR_FOLDER_METADATA_MISSING, "metadata")).toBe(true);
    expect(matchesFocus(LINT_CODE_MIRROR_ORPHAN_FOLDER, "structure")).toBe(true);
    expect(matchesFocus(LINT_CODE_MIRROR_DEAD_LINK, "links")).toBe(true);
  });
});
