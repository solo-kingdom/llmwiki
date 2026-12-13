import path from "node:path";
import { parseFrontmatter } from "./frontmatter.js";
import { LEGACY_TYPE_ROOTS } from "./placement_policy.js";
import {
  FOLDER_OVERVIEW_FILENAME,
  folderPathFromWikiRelPath,
  isFolderOverviewPath,
  isWikiSystemPath,
  normalizeFolderPath,
} from "./wiki_org.js";
import type { Store } from "../store/interfaces.js";
import type { DocLanguage, Document, WikiFolderWithCounts } from "../store/types.js";

const TYPE_GROUP_ORDER: Array<{ type: string; zh: string; en: string }> = [
  { type: "experience", zh: "经验与排查 (experience)", en: "Experiences & Troubleshooting (experience)" },
  { type: "concept", zh: "核心概念 (concept)", en: "Core Concepts (concept)" },
  { type: "entity", zh: "实体与对象 (entity)", en: "Entities & Objects (entity)" },
  { type: "synthesis", zh: "综合分析 (synthesis)", en: "Synthesis (synthesis)" },
  { type: "comparison", zh: "对比分析 (comparison)", en: "Comparisons (comparison)" },
  { type: "ledger", zh: "台账 (ledger)", en: "Ledgers (ledger)" },
  { type: "query", zh: "查询归档 (query)", en: "Queries (query)" },
];

export interface OverviewPageItem {
  id: string;
  relative_path: string;
  filename: string;
  title: string;
  description: string;
  page_type: string;
  confidence: string;
  status: string;
  updated_at: string;
}

export interface OverviewTypeGroup {
  type: string;
  label: string;
  pages: OverviewPageItem[];
}

export interface OverviewFolderSummary {
  path: string;
  display_name: string;
  description: string;
  sort_order: number;
  direct_count: number;
  total_count: number;
}

export interface OverviewDomainItem extends OverviewFolderSummary {
  children: OverviewFolderSummary[];
}

export interface RootOverviewData {
  kind: "root";
  doc_language: DocLanguage;
  total_pages: number;
  total_folders: number;
  page_types: Record<string, number>;
  domains: OverviewDomainItem[];
  recent_pages: OverviewPageItem[];
}

export interface FolderOverviewData {
  kind: "folder";
  doc_language: DocLanguage;
  folder: OverviewFolderSummary;
  ancestors: Array<{ path: string; display_name: string }>;
  child_folders: OverviewFolderSummary[];
  groups: OverviewTypeGroup[];
  direct_count: number;
  total_count: number;
}

const IGNORED_TOP_FOLDERS = new Set<string>([...LEGACY_TYPE_ROOTS, "sources", "templates"]);

export function isOverviewPseudoPath(relPath: string): boolean {
  const clean = relPath.trim().replace(/^\/+/, "");
  return clean === "wiki/overview.md" || isFolderOverviewPath(clean);
}

function docSummary(doc: Document): string {
  const fm = parseFrontmatter(doc.content ?? "");
  return (fm.description || "").trim().replace(/\s+/g, " ");
}

function toOverviewPageItem(doc: Document): OverviewPageItem {
  const fm = parseFrontmatter(doc.content ?? "");
  return {
    id: doc.id,
    relative_path: doc.relative_path,
    filename: doc.filename,
    title: doc.title || doc.filename,
    description: docSummary(doc),
    page_type: (doc.page_type || fm.type || "page").toLowerCase(),
    confidence: fm.confidence || "",
    status: fm.status || "",
    updated_at: doc.updated_at || doc.date || "",
  };
}

function toFolderSummary(folder: WikiFolderWithCounts): OverviewFolderSummary {
  return {
    path: folder.path,
    display_name: folder.display_name || path.posix.basename(folder.path),
    description: folder.description || "",
    sort_order: folder.sort_order ?? 0,
    direct_count: folder.direct_count ?? 0,
    total_count: folder.total_count ?? 0,
  };
}

function sortFolders(a: WikiFolderWithCounts, b: WikiFolderWithCounts): number {
  return (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.path.localeCompare(b.path);
}

function activeBusinessWikiDocs(docs: Document[]): Document[] {
  return docs.filter(
    (d) =>
      d.source_kind === "wiki" &&
      !d.archived_at &&
      !d.deleted_at &&
      !isWikiSystemPath(d.relative_path) &&
      !isOverviewPseudoPath(d.relative_path),
  );
}

export function buildRootOverviewData(
  folders: WikiFolderWithCounts[],
  docs: Document[],
  docLang: DocLanguage = "zh",
): RootOverviewData {
  const bizDocs = activeBusinessWikiDocs(docs);
  const topFolders = folders
    .filter((f) => !f.path.includes("/") && !IGNORED_TOP_FOLDERS.has(f.path.toLowerCase()))
    .sort(sortFolders);

  const domains: OverviewDomainItem[] = topFolders.map((domain) => {
    const children = folders
      .filter((f) => f.path.startsWith(`${domain.path}/`) && f.path.split("/").length === 2)
      .sort(sortFolders)
      .map(toFolderSummary);
    return {
      ...toFolderSummary(domain),
      children,
    };
  });

  const pageTypes: Record<string, number> = {};
  for (const doc of bizDocs) {
    const fm = parseFrontmatter(doc.content ?? "");
    const pt = (doc.page_type || fm.type || "page").toLowerCase();
    pageTypes[pt] = (pageTypes[pt] ?? 0) + 1;
  }

  const recentPages = [...bizDocs]
    .sort((a, b) => (b.updated_at || b.date || "").localeCompare(a.updated_at || a.date || ""))
    .slice(0, 10)
    .map(toOverviewPageItem);

  return {
    kind: "root",
    doc_language: docLang,
    total_pages: bizDocs.length,
    total_folders: folders.length,
    page_types: pageTypes,
    domains,
    recent_pages: recentPages,
  };
}

export function buildFolderOverviewData(
  folders: WikiFolderWithCounts[],
  docs: Document[],
  rawFolderPath: string,
  docLang: DocLanguage = "zh",
): FolderOverviewData | null {
  const folderPath = normalizeFolderPath(rawFolderPath);
  if (!folderPath) return null;

  const folderMap = new Map(folders.map((f) => [f.path, f]));
  const bizDocs = activeBusinessWikiDocs(docs);
  const directDocs = bizDocs.filter((d) => folderPathFromWikiRelPath(d.relative_path) === folderPath);
  const childFolders = folders
    .filter((f) => f.path.startsWith(`${folderPath}/`) && !f.path.slice(folderPath.length + 1).includes("/"))
    .sort(sortFolders);

  const folder = folderMap.get(folderPath);
  if (!folder && directDocs.length === 0 && childFolders.length === 0) {
    return null;
  }

  const effectiveFolder: OverviewFolderSummary = folder
    ? toFolderSummary(folder)
    : {
        path: folderPath,
        display_name: path.posix.basename(folderPath),
        description: "",
        sort_order: 0,
        direct_count: directDocs.length,
        total_count: directDocs.length,
      };

  const parts = folderPath.split("/");
  const ancestors: Array<{ path: string; display_name: string }> = [];
  for (let i = 1; i <= parts.length; i += 1) {
    const ancPath = parts.slice(0, i).join("/");
    const ancMeta = folderMap.get(ancPath);
    ancestors.push({
      path: ancPath,
      display_name: ancMeta?.display_name || parts[i - 1]!,
    });
  }

  const byType = new Map<string, OverviewPageItem[]>();
  for (const doc of directDocs) {
    const item = toOverviewPageItem(doc);
    const list = byType.get(item.page_type) ?? [];
    list.push(item);
    byType.set(item.page_type, list);
  }

  const locale = docLang === "en" ? "en" : "zh-Hans-CN";
  const orderedTypes = [
    ...TYPE_GROUP_ORDER.map((g) => ({ type: g.type, label: docLang === "en" ? g.en : g.zh })),
    ...[...byType.keys()]
      .filter((t) => !TYPE_GROUP_ORDER.some((g) => g.type === t))
      .sort()
      .map((t) => ({ type: t, label: t })),
  ];

  const groups: OverviewTypeGroup[] = [];
  for (const group of orderedTypes) {
    const pages = byType.get(group.type);
    if (!pages || pages.length === 0) continue;
    groups.push({
      type: group.type,
      label: group.label,
      pages: [...pages].sort((a, b) => a.title.localeCompare(b.title, locale)),
    });
  }

  return {
    kind: "folder",
    doc_language: docLang,
    folder: effectiveFolder,
    ancestors,
    child_folders: childFolders.map(toFolderSummary),
    groups,
    direct_count: effectiveFolder.direct_count,
    total_count: effectiveFolder.total_count,
  };
}

export async function queryRootOverview(
  db: Pick<Store, "listFolders" | "listDocumentsWithContent" | "listDocumentsFiltered">,
  docLang: DocLanguage = "zh",
): Promise<RootOverviewData> {
  const [folders, docs] = await Promise.all([
    typeof db.listFolders === "function" ? db.listFolders(true) : Promise.resolve([]),
    typeof db.listDocumentsWithContent === "function"
      ? db.listDocumentsWithContent()
      : db.listDocumentsFiltered({ source_kind: "wiki", exclude_hidden: true }),
  ]);
  return buildRootOverviewData(folders, docs, docLang);
}

export async function queryFolderOverview(
  db: Pick<Store, "listFolders" | "listDocumentsWithContent" | "listDocumentsFiltered">,
  folderPath: string,
  docLang: DocLanguage = "zh",
): Promise<FolderOverviewData | null> {
  const [folders, docs] = await Promise.all([
    typeof db.listFolders === "function" ? db.listFolders(true) : Promise.resolve([]),
    typeof db.listDocumentsWithContent === "function"
      ? db.listDocumentsWithContent()
      : db.listDocumentsFiltered({ source_kind: "wiki", exclude_hidden: true }),
  ]);
  return buildFolderOverviewData(folders, docs, folderPath, docLang);
}

export function formatRootOverviewMarkdown(data: RootOverviewData): string {
  const isEn = data.doc_language === "en";
  const lines: string[] = [
    isEn ? "# Global Overview" : "# 全局总览",
    "",
    isEn
      ? `Active pages: ${data.total_pages} | Topic folders: ${data.total_folders}`
      : `活跃业务页：${data.total_pages} 页 | 主题目录：${data.total_folders} 个`,
    "",
    isEn ? "## Topic Domains" : "## 主题域地图",
    "",
  ];
  for (const domain of data.domains) {
    const desc = domain.description ? ` — ${domain.description}` : "";
    const countLabel = isEn ? `${domain.total_count} pages` : `${domain.total_count} 页`;
    lines.push(`- **[[wiki/${domain.path}/${FOLDER_OVERVIEW_FILENAME}|${domain.display_name}]]** (${countLabel})${desc}`);
    for (const child of domain.children) {
      const cCountLabel = isEn ? `${child.total_count} pages` : `${child.total_count} 页`;
      lines.push(`  - [[wiki/${child.path}/${FOLDER_OVERVIEW_FILENAME}|${child.display_name}]] (${cCountLabel})`);
    }
  }
  if (data.domains.length === 0) {
    lines.push(
      isEn
        ? `(Currently ${data.total_pages} business pages, no topic folders yet)`
        : `（当前共 ${data.total_pages} 篇业务页，尚无主题域目录）`,
    );
  }
  return `${lines.join("\n")}\n`;
}

export function formatFolderOverviewMarkdown(data: FolderOverviewData): string {
  const isEn = data.doc_language === "en";
  const lines: string[] = [`# ${data.folder.display_name}`, ""];
  if (data.folder.description) {
    lines.push(`> ${data.folder.description}`, "");
  }
  if (data.child_folders.length > 0) {
    lines.push(isEn ? "### Subtopics" : "### 子主题组", "");
    for (const child of data.child_folders) {
      const desc = child.description ? ` — ${child.description}` : "";
      const countLabel = isEn ? `${child.total_count} pages` : `${child.total_count} 页`;
      lines.push(`- **[[wiki/${child.path}/${FOLDER_OVERVIEW_FILENAME}|${child.display_name}]]** (${countLabel})${desc}`);
    }
    lines.push("");
  }
  for (const group of data.groups) {
    lines.push(`### ${group.label}`, "");
    for (const page of group.pages) {
      lines.push(`- [[${page.relative_path}|${page.title}]]${page.description ? ` — ${page.description}` : ""}`);
    }
    lines.push("");
  }
  if (data.child_folders.length === 0 && data.groups.length === 0) {
    lines.push(isEn ? "(No pages in this folder yet)" : "（当前目录暂无页面）", "");
  }
  return `${lines.join("\n")}\n`;
}
