import { stat } from "node:fs/promises";
import path from "node:path";
import {
  buildFolderPolicyMap,
  resolveEffectiveArchiveSyncPolicy,
  resolveSpaceArchiveDefaultSyncPolicy,
} from "../archive/sync_policy.js";
import { stripYamlFrontmatter } from "../engine/chunker.js";
import {
  LINT_CODE_AMBIGUOUS_LINK,
  LINT_CODE_ARCHIVE_METADATA_INVALID,
  LINT_CODE_ARCHIVED_REFERENCE,
  LINT_CODE_CONFIDENCE_INVALID,
  LINT_CODE_CONFIDENCE_MISSING,
  LINT_CODE_DATE_INVALID,
  LINT_CODE_DEAD_LINK,
  LINT_CODE_DESCRIPTION_MISSING,
  LINT_CODE_DUPLICATE_PAGE,
  LINT_CODE_ENTITY_CONCEPT_COUPLING,
  LINT_CODE_EXPERIENCE_STATUS_INVALID,
  LINT_CODE_EXPERIENCE_SHAPE_MISMATCH,
  LINT_CODE_FILENAME_NONCANONICAL,
  LINT_CODE_FOLDER_FANOUT,
  LINT_CODE_FOLDER_METADATA_MISSING,
  LINT_CODE_FRONTMATTER_INVALID,
  LINT_CODE_GHOST_INDEX_ENTRY,
  LINT_CODE_GLOBAL_DUPLICATE_PAGE,
  LINT_CODE_KIND_INVALID,
  LINT_CODE_LEGACY_TYPE_ROOT,
  LINT_CODE_MIRROR_DANGLING_LINK,
  LINT_CODE_MIRROR_DEAD_LINK,
  LINT_CODE_MIRROR_FLOW_DANGLING_REF,
  LINT_CODE_MIRROR_FOLDER_METADATA_MISSING,
  LINT_CODE_MIRROR_ITEM_UNCATEGORIZED,
  LINT_CODE_MIRROR_ORPHAN_FOLDER,
  LINT_CODE_MIRROR_VERIFICATION_OVERDUE,
  LINT_CODE_MISPLACED_WIKI_PAGE,
  LINT_CODE_MISSING_FRONTMATTER,
  LINT_CODE_ORPHAN_PAGE,
  LINT_CODE_PATTERN_INSTANCES_INSUFFICIENT,
  LINT_CODE_REDACTION_TERM_HIT,
  LINT_CODE_REVIEW_OVERDUE,
  LINT_CODE_SOURCE_INVALID,
  LINT_CODE_SOURCE_METADATA_MISSING,
  LINT_CODE_SOURCES_MISSING,
  LINT_CODE_SYMPTOMS_MISSING,
  LINT_CODE_TOPIC_DEPTH_EXCEEDED,
  LINT_CODE_TYPE_DIR_MISMATCH,
  LINT_CODE_VERIFICATION_MISSING,
  LINT_SEVERITY_ERROR,
  LINT_SEVERITY_WARNING,
  type LintReport,
} from "../engine/lint_types.js";
import { lintDocuments } from "../engine/lint.js";
import { LEGACY_TYPE_ROOTS, type StructurePolicyMode } from "../engine/placement_policy.js";
import { classifyWikiPath, folderPathFromWikiRelPath, isWikiSystemPath, wikiSubdirFromPath } from "../engine/wiki_org.js";
import { findSimilarWikiPairs } from "../engine/similar_pages.js";
import type { Store } from "../store/interfaces.js";
import type { ArchiveFile, Document, WikiFolderWithCounts } from "../store/types.js";
import { createEngineStoreAdapter } from "./store_adapter.js";
import type { Tool } from "./types.js";

export const auditTool: Tool = {
  name: "audit",
  description:
    "Run a comprehensive health check on the wiki. Returns issues (dead links, orphan pages, missing metadata) and statistics (page count, tag distribution, content length).",
  inputSchema: {
    type: "object",
    properties: {
      focus: {
        type: "string",
        enum: ["all", "structure", "content", "metadata", "links"],
        default: "all",
        description: "Focus area for the audit",
      },
    },
    required: [],
  },
};

export const structureTool: Tool = {
  name: "structure",
  description:
    "Show the wiki directory tree with page counts, tag distribution, and empty directory markers.",
  inputSchema: { type: "object", properties: {}, required: [] },
};

export const gapsTool: Tool = {
  name: "gaps",
  description:
    "Find knowledge coverage gaps. Modes: dangling (pages referenced but missing), uncited (source files not referenced by any wiki page).",
  inputSchema: {
    type: "object",
    properties: {
      mode: { type: "string", enum: ["dangling", "uncited", "all"], default: "all" },
    },
    required: [],
  },
};

export const similarTool: Tool = {
  name: "similar",
  description:
    "Find wiki pages with similar content that may be candidates for merging. Uses full-text search overlap to identify candidate pairs.",
  inputSchema: {
    type: "object",
    properties: {
      path: { type: "string", description: "Find pages similar to this specific page (omit for global scan)" },
      scan: { type: "boolean", default: false },
      limit: { type: "integer", default: 50 },
    },
    required: [],
  },
};

async function loadDocsWithContent(db: Store): Promise<Document[]> {
  return typeof db.listDocumentsWithContent === "function"
    ? db.listDocumentsWithContent()
    : db.listDocuments();
}

export async function executeLocalAudit(
  workspace: string,
  db: Store,
  args: Record<string, unknown>,
): Promise<string> {
  void workspace;
  const focus = typeof args["focus"] === "string" && args["focus"] ? args["focus"] : "all";
  let output = "# Wiki 诊断报告\n\n";

  const docs = await loadDocsWithContent(db);
  const wikiDocs = filterBySourceKind(docs, "wiki");
  const sourceDocs = filterBySourceKind(docs, "source");

  output += "## 概览\n\n";
  output += `- Wiki 页面: ${wikiDocs.length}\n`;
  output += `- 源文件: ${sourceDocs.length}\n`;

  const tagCount = new Map<string, number>();
  for (const doc of wikiDocs) {
    for (const tag of doc.tags) tagCount.set(tag, (tagCount.get(tag) ?? 0) + 1);
  }
  if (tagCount.size > 0) {
    output += "\n### 标签分布\n\n";
    for (const tag of sortedKeys(tagCount)) {
      output += `- ${tag} (${tagCount.get(tag)})\n`;
    }
  }

  if (focus === "all" || focus === "content") {
    const shortPages = wikiDocs.filter(
      (doc) => [...stripYamlFrontmatter(doc.content ?? "").body.trim()].length < 200,
    ).length;
    if (shortPages > 0) {
      output += `\n### 内容问题\n\n- **内容过短** (< 200 字): ${shortPages} 页\n`;
    }
  }

  if (
    focus === "all" ||
    focus === "structure" ||
    focus === "links" ||
    focus === "metadata" ||
    focus === "content"
  ) {
    if (db) {
      try {
        const report = await lintDocuments(db);
        output += `\n- 活跃: ${report.stats.active} / 已归档: ${report.stats.archived} / 待复审: ${report.stats.review_overdue}\n`;
        if (report.issues.length > 0) {
          output += formatAuditLintSection(report, focus);
        }
      } catch {
        // Diagnostics are best-effort.
      }
    }
  }

  if (focus === "all" || focus === "structure") {
    const [uncited, unlinkedArchives] = await Promise.all([
      findUncitedSources(db, sourceDocs),
      findUnlinkedArchiveSources(db),
    ]);
    if (uncited.length > 0) {
      output += `\n## 未被引用的源文件 (${uncited.length})\n\n`;
      for (const doc of uncited) {
        output += `- ${doc.title || doc.filename} — \`${doc.relative_path}\`\n`;
      }
    }
    if (unlinkedArchives.length > 0) {
      output += `\n## 未沉淀的档案源文件 (${unlinkedArchives.length})\n\n`;
      for (const file of unlinkedArchives) {
        output += `- ${file.title || file.filename} — \`${file.relative_path}\` (${file.kind}, sync_policy=${file.sync_policy ?? "inherit"})\n`;
      }
    }
  }

  return output;
}

function formatAuditLintSection(report: LintReport, focus: string): string {
  const filtered =
    focus === "all" ? report.issues : report.issues.filter((issue) => matchesFocus(issue.code, focus));
  if (filtered.length === 0) return "";
  let errors = 0;
  let warnings = 0;
  for (const issue of filtered) {
    if (issue.severity === LINT_SEVERITY_ERROR) errors += 1;
    else if (issue.severity === LINT_SEVERITY_WARNING) warnings += 1;
  }
  let output = `\n## Lint 检查 (${errors} 错误, ${warnings} 警告)\n\n`;
  for (const issue of filtered) {
    output += `- **${issue.severity}** \`${issue.path}\` — ${issue.message}\n`;
  }
  return output;
}

export function matchesFocus(code: string, focus: string): boolean {
  switch (focus) {
    case "structure":
      return [
        LINT_CODE_ORPHAN_PAGE,
        LINT_CODE_TYPE_DIR_MISMATCH,
        LINT_CODE_MISPLACED_WIKI_PAGE,
        LINT_CODE_ENTITY_CONCEPT_COUPLING,
        LINT_CODE_DUPLICATE_PAGE,
        LINT_CODE_GLOBAL_DUPLICATE_PAGE,
        LINT_CODE_GHOST_INDEX_ENTRY,
        LINT_CODE_LEGACY_TYPE_ROOT,
        LINT_CODE_FOLDER_METADATA_MISSING,
        LINT_CODE_FOLDER_FANOUT,
        LINT_CODE_TOPIC_DEPTH_EXCEEDED,
        LINT_CODE_FILENAME_NONCANONICAL,
        LINT_CODE_EXPERIENCE_SHAPE_MISMATCH,
        LINT_CODE_PATTERN_INSTANCES_INSUFFICIENT,
        LINT_CODE_MIRROR_ITEM_UNCATEGORIZED,
        LINT_CODE_MIRROR_FOLDER_METADATA_MISSING,
        LINT_CODE_MIRROR_ORPHAN_FOLDER,
      ].includes(code);
    case "links":
      return [
        LINT_CODE_DEAD_LINK,
        LINT_CODE_AMBIGUOUS_LINK,
        LINT_CODE_ARCHIVED_REFERENCE,
        LINT_CODE_SOURCE_INVALID,
        LINT_CODE_MIRROR_DEAD_LINK,
        LINT_CODE_MIRROR_DANGLING_LINK,
        LINT_CODE_MIRROR_FLOW_DANGLING_REF,
      ].includes(code);
    case "metadata":
      return [
        LINT_CODE_FRONTMATTER_INVALID,
        LINT_CODE_MISSING_FRONTMATTER,
        LINT_CODE_CONFIDENCE_INVALID,
        LINT_CODE_CONFIDENCE_MISSING,
        LINT_CODE_VERIFICATION_MISSING,
        LINT_CODE_DATE_INVALID,
        LINT_CODE_ARCHIVE_METADATA_INVALID,
        LINT_CODE_KIND_INVALID,
        LINT_CODE_EXPERIENCE_STATUS_INVALID,
        LINT_CODE_SOURCES_MISSING,
        LINT_CODE_SOURCE_METADATA_MISSING,
        LINT_CODE_DESCRIPTION_MISSING,
        LINT_CODE_SYMPTOMS_MISSING,
        LINT_CODE_REVIEW_OVERDUE,
        LINT_CODE_MIRROR_FOLDER_METADATA_MISSING,
        LINT_CODE_MIRROR_VERIFICATION_OVERDUE,
      ].includes(code);
    case "content":
      return [
        LINT_CODE_REDACTION_TERM_HIT,
        LINT_CODE_EXPERIENCE_SHAPE_MISMATCH,
        LINT_CODE_PATTERN_INSTANCES_INSUFFICIENT,
      ].includes(code);
    default:
      return true;
  }
}

export function formatFolderTreeForPrompt(
  folders: WikiFolderWithCounts[],
  docs: Document[],
  maxFolders = 80,
  policyMode: StructurePolicyMode = "legacy",
  docLang = "zh",
): string {
  const isEn = docLang === "en";
  const folderMeta = new Map(folders.map((f) => [f.path, f]));
  const childrenMap = new Map<string, string[]>();
  const allPaths = new Set<string>(folders.map((f) => f.path));

  for (const doc of docs) {
    if (doc.source_kind !== "wiki" || isWikiSystemPath(doc.relative_path)) continue;
    const folder = folderPathFromWikiRelPath(doc.relative_path);
    if (!folder || folder === "sources") continue;
    const parts = folder.split("/");
    for (let i = 1; i <= parts.length; i += 1) {
      allPaths.add(parts.slice(0, i).join("/"));
    }
  }

  for (const p of allPaths) {
    const parent = p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "";
    const list = childrenMap.get(parent) ?? [];
    list.push(p);
    childrenMap.set(parent, list);
  }
  for (const list of childrenMap.values()) {
    list.sort((a, b) => {
      const sa = folderMeta.get(a)?.sort_order ?? 0;
      const sb = folderMeta.get(b)?.sort_order ?? 0;
      if (policyMode !== "legacy") {
        const legacyA = LEGACY_TYPE_ROOTS.has(a.split("/")[0]?.toLowerCase() ?? "") ? 1 : 0;
        const legacyB = LEGACY_TYPE_ROOTS.has(b.split("/")[0]?.toLowerCase() ?? "") ? 1 : 0;
        if (legacyA !== legacyB) return legacyA - legacyB;
      }
      return sa !== sb ? sa - sb : a.localeCompare(b);
    });
  }

  const lines: string[] = [];
  let count = 0;
  function walk(parent: string, indent: string): void {
    const children = childrenMap.get(parent) ?? [];
    for (const child of children) {
      if (count >= maxFolders) return;
      count += 1;
      const meta = folderMeta.get(child);
      const seg = child.includes("/") ? child.slice(child.lastIndexOf("/") + 1) : child;
      const label = meta?.display_name ? `${seg}/ (${meta.display_name})` : `${seg}/`;
      const legacy = policyMode !== "legacy" && LEGACY_TYPE_ROOTS.has(wikiSubdirFromPath(`wiki/${child}/x.md`));
      const legacyLabel = legacy
        ? isEn
          ? " [legacy: existing updates only, do not select for new pages]"
          : " [legacy：仅用于存量更新，新页面勿选]"
        : "";
      const counts = meta ? (isEn ? ` [${meta.total_count} pages]` : ` [${meta.total_count} 页]`) : "";
      const desc = meta?.description ? ` — ${meta.description}` : "";
      lines.push(`${indent}- wiki/${child}/ (${label})${legacyLabel}${counts}${desc}`);
      walk(child, `${indent}  `);
    }
  }
  walk("", "");
  if (lines.length === 0) {
    return isEn
      ? "(no topic folders yet; create a two-level lowercase kebab-case domain/group folder under wiki/)"
      : "（尚无主题目录，可按内容主题在 wiki/<domain>/<group>/ 下创建）";
  }
  if (count >= maxFolders) lines.push(isEn ? "  …(more folders omitted)" : "  …（更多目录已省略）");
  return lines.join("\n");
}

export async function executeLocalStructure(
  _workspace: string,
  db: Store,
): Promise<string> {
  if (!db) return "Error: database not connected";
  const [docs, folders] = await Promise.all([
    db.listDocuments(),
    typeof db.listFolders === "function" ? db.listFolders(false).catch(() => []) : Promise.resolve([]),
  ]);
  const wikiDocs = filterBySourceKind(docs, "wiki").filter(
    (doc) => doc.relative_path !== "wiki/overview.md" && !doc.relative_path.endsWith("/_overview.md"),
  );
  const contentCount = wikiDocs.filter((doc) => !isWikiSystemPath(doc.relative_path)).length;

  const dirPages = new Map<string, Document[]>();
  const allDirs = new Set<string>(folders.map((f) => f.path));
  for (const doc of wikiDocs) {
    let dir = path.posix.dirname(doc.relative_path);
    dir = dir.replace(/^wiki\//, "");
    if (dir === "wiki" || dir === ".") dir = "";
    const pages = dirPages.get(dir) ?? [];
    pages.push(doc);
    dirPages.set(dir, pages);
    if (dir && dir !== "templates") {
      const parts = dir.split("/");
      for (let i = 1; i <= parts.length; i += 1) {
        allDirs.add(parts.slice(0, i).join("/"));
      }
    }
  }

  const folderMeta = new Map(folders.map((f) => [f.path, f]));
  const childrenMap = new Map<string, string[]>();
  for (const dir of allDirs) {
    const parent = dir.includes("/") ? dir.slice(0, dir.lastIndexOf("/")) : "";
    const list = childrenMap.get(parent) ?? [];
    list.push(dir);
    childrenMap.set(parent, list);
  }
  for (const list of childrenMap.values()) {
    list.sort((a, b) => {
      const sa = folderMeta.get(a)?.sort_order ?? 0;
      const sb = folderMeta.get(b)?.sort_order ?? 0;
      return sa !== sb ? sa - sb : a.localeCompare(b);
    });
  }

  let output = "# Wiki 目录结构\n\n";
  output += "数据来源：PostgreSQL（SSOT）\n\n";
  output += `总计 ${wikiDocs.length} 个 wiki 文档（${contentCount} 个业务内容页，${allDirs.size} 个目录）\n\n`;

  const reserved: Document[] = [];
  const misplaced: Document[] = [];
  for (const doc of dirPages.get("") ?? []) {
    const kind = classifyWikiPath(doc.relative_path);
    if (kind === "misplaced") misplaced.push(doc);
    else reserved.push(doc);
  }

  if (reserved.length > 0) {
    output += "## 顶层系统页面\n\n";
    for (const doc of reserved) output += `- ${doc.title || doc.filename} (\`${doc.relative_path}\`)\n`;
    output += "\n";
  }
  if (misplaced.length > 0) {
    output += `## 待整理页面 (${misplaced.length})\n\n`;
    for (const doc of misplaced) {
      output += `- ${doc.title || doc.filename} — \`${doc.relative_path}\`（应移入主题子目录）\n`;
    }
    output += "\n";
  }

  function renderFolder(dir: string, prefix: string, isLast: boolean): void {
    const meta = folderMeta.get(dir);
    const seg = dir.includes("/") ? dir.slice(dir.lastIndexOf("/") + 1) : dir;
    const label = meta?.display_name ? `${seg}/ (${meta.display_name})` : `${seg}/`;
    const desc = meta?.description ? ` — ${meta.description}` : "";
    const pages = dirPages.get(dir) ?? [];
    const subdirs = childrenMap.get(dir) ?? [];
    const branch = isLast ? "└── " : "├── ";
    const childPrefix = prefix + (isLast ? "    " : "│   ");

    output += `${prefix}${branch}${label} (${pages.length} 页)${desc}\n`;
    if (pages.length === 0 && subdirs.length === 0) {
      output += `${childPrefix}(空目录)\n`;
      return;
    }

    const totalItems = subdirs.length + pages.length;
    subdirs.forEach((sub, idx) => {
      renderFolder(sub, childPrefix, idx === totalItems - 1);
    });
    pages.forEach((doc, idx) => {
      const itemIdx = subdirs.length + idx;
      const itemBranch = itemIdx === totalItems - 1 ? "└── " : "├── ";
      const pageType = doc.page_type ? ` [${doc.page_type}]` : "";
      const tags = doc.tags.length > 0 ? ` [${doc.tags.join(", ")}]` : "";
      output += `${childPrefix}${itemBranch}${doc.title || doc.filename}${pageType}${tags} (\`${doc.relative_path}\`)\n`;
    });
  }

  const topDirs = childrenMap.get("") ?? [];
  topDirs.forEach((dir, idx) => {
    renderFolder(dir, "", idx === topDirs.length - 1);
  });

  const tagCount = new Map<string, number>();
  for (const doc of wikiDocs) {
    for (const tag of doc.tags) tagCount.set(tag, (tagCount.get(tag) ?? 0) + 1);
  }
  if (tagCount.size > 0) {
    output += "\n## 标签分布\n\n";
    for (const tag of sortedKeys(tagCount)) output += `- ${tag} (${tagCount.get(tag)})\n`;
  }

  const noTags = wikiDocs.filter((doc) => doc.tags.length === 0).length;
  if (noTags > 0) output += `\n${noTags} 个页面没有标签\n`;
  return output;
}

export async function executeLocalGaps(
  _workspace: string,
  db: Store,
  args: Record<string, unknown>,
): Promise<string> {
  const mode = typeof args["mode"] === "string" && args["mode"] ? args["mode"] : "all";
  let output = "";
  if (mode === "all" || mode === "dangling") {
    const dangling = await findDanglingLinks(db);
    output += `## 缺失页面 (被引用但不存在) (${dangling.length})\n\n`;
    if (dangling.length > 0) {
      for (const item of dangling) {
        output += `- [[${item.target}]] — 被 ${item.refCount} 个页面引用\n`;
      }
    } else {
      output += "无缺失页面\n";
    }
  }
  if (mode === "all" || mode === "uncited") {
    const docs = await db.listDocuments();
    const sourceDocs = filterBySourceKind(docs, "source");
    const [uncited, unlinkedArchives] = await Promise.all([
      findUncitedSources(db, sourceDocs),
      findUnlinkedArchiveSources(db),
    ]);
    output += `\n## 未被引用的源文件 (${uncited.length})\n\n`;
    if (uncited.length > 0) {
      for (const doc of uncited) output += `- ${doc.title || doc.filename} — \`${doc.relative_path}\`\n`;
    } else {
      output += "所有源文件都被 wiki 页面引用\n";
    }
    output += `\n## 未沉淀的档案源文件 (${unlinkedArchives.length})\n\n`;
    if (unlinkedArchives.length > 0) {
      for (const file of unlinkedArchives) {
        output += `- ${file.title || file.filename} — \`${file.relative_path}\` (${file.kind}, sync_policy=${file.sync_policy ?? "inherit"})\n`;
      }
    } else {
      output += "所有档案源文件都已沉淀或标记为忽略\n";
    }
  }
  return output;
}

interface DanglingLink {
  target: string;
  refCount: number;
}

async function findDanglingLinks(db: Store): Promise<DanglingLink[]> {
  if (!db) return [];
  let report: LintReport;
  try {
    report = await lintDocuments(db);
  } catch {
    return [];
  }
  const counts = new Map<string, number>();
  for (const issue of report.issues) {
    if (issue.code !== LINT_CODE_DEAD_LINK) continue;
    const target = extractQuotedTarget(issue.message);
    if (target) counts.set(target, (counts.get(target) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([target, refCount]) => ({ target, refCount }))
    .sort((a, b) => b.refCount - a.refCount);
}

function extractQuotedTarget(message: string): string {
  const start = message.indexOf('"');
  if (start < 0) return "";
  const end = message.indexOf('"', start + 1);
  if (end < 0) return "";
  return message.slice(start + 1, end);
}

async function findUncitedSources(db: Store, sourceDocs: Document[]): Promise<Document[]> {
  const uncited: Document[] = [];
  for (const doc of sourceDocs) {
    try {
      const backlinks = await db.getBacklinks(doc.id);
      if (backlinks.length === 0) uncited.push(doc);
    } catch {
      // Skip documents whose backlinks cannot be read.
    }
  }
  return uncited;
}

export async function findUnlinkedArchiveSources(db: Store): Promise<ArchiveFile[]> {
  if (!db) return [];
  let candidates: ArchiveFile[] = [];
  try {
    if (typeof db.listUnlinkedArchiveFiles === "function") {
      candidates = await db.listUnlinkedArchiveFiles();
    } else if (typeof db.listArchiveFiles === "function") {
      const all = await db.listArchiveFiles();
      const eligible = all.filter((file) => !file.deleted_at && file.sync_policy !== "ignore");
      if (typeof db.listArchiveFileDocuments === "function") {
        for (const file of eligible) {
          const linked = await db.listArchiveFileDocuments(file.id).catch(() => []);
          if (linked.length === 0) candidates.push(file);
        }
      } else {
        candidates = eligible;
      }
    }
  } catch {
    return [];
  }
  if (candidates.length === 0) return [];

  // Respect inherited folder-level / space-level `ignore` sync policy
  const folders =
    typeof db.listArchiveFolders === "function" ? await db.listArchiveFolders().catch(() => []) : [];
  const folderPolicies = buildFolderPolicyMap(folders);
  const spaceDefaultPolicy =
    typeof db.getConfig === "function"
      ? await resolveSpaceArchiveDefaultSyncPolicy(db).catch(() => "manual" as const)
      : ("manual" as const);

  return candidates.filter((file) => {
    if (file.sync_policy === "ignore") return false;
    const effective = resolveEffectiveArchiveSyncPolicy({
      filePolicy: file.sync_policy,
      folderPath: file.folder_path,
      folderPolicies,
      spaceDefaultPolicy,
    });
    return effective !== "ignore";
  });
}

export async function executeLocalSimilar(
  db: Store,
  args: Record<string, unknown>,
): Promise<string> {
  const specificPath = typeof args["path"] === "string" ? args["path"] : "";
  const limit = typeof args["limit"] === "number" ? args["limit"] : 50;

  const docs = await loadDocsWithContent(db);
  let wikiDocs = filterBySourceKind(docs, "wiki");
  if (wikiDocs.length > limit) wikiDocs = wikiDocs.slice(0, limit);

  let candidates = wikiDocs;
  if (specificPath) {
    candidates = wikiDocs.filter(
      (doc) => doc.relative_path === specificPath || doc.filename === specificPath,
    );
    if (candidates.length === 0) return `Page not found: ${specificPath}`;
  }

  const pairs = await findSimilarWikiPairs(db, {
    wikiDocs,
    candidates: specificPath ? candidates : undefined,
    limit,
  });

  if (pairs.length === 0) return "未发现明显的内容相似页面。\n";
  let output = `# 发现 ${pairs.length} 对可能相似的页面\n\n`;
  pairs.forEach((pair, index) => {
    const metricLabel = pair.method === "vector" ? "向量相似度" : "FTS 重叠度";
    output += `${index + 1}. **${pair.titleA}** (\`${pair.pathA}\`) ⟷ **${pair.titleB}** (\`${pair.pathB}\`)\n`;
    output += `   ${metricLabel}: ${pair.score.toFixed(2)} — 建议检查是否需要合并或补充交叉链接\n\n`;
  });
  return output;
}

export function filterBySourceKind(docs: Document[], kind: string): Document[] {
  return docs.filter((doc) => doc.source_kind === kind);
}

function sortedKeys(map: Map<string, number>): string[] {
  return [...map.keys()].sort();
}

async function templatesDirExists(workspace: string): Promise<boolean> {
  try {
    const info = await stat(path.join(workspace, "wiki", "templates"));
    return info.isDirectory();
  } catch {
    return false;
  }
}
