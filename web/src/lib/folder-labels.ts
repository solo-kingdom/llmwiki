export type UiLang = "zh" | "en"

export function resolveUiLang(uiLanguage?: string | null): UiLang {
  return uiLanguage === "en" ? "en" : "zh"
}

export const FOLDER_LABELS: Record<string, { zh: string; en: string }> = {
  // Wiki 预设目录
  concepts: { zh: "概念", en: "Concepts" },
  entities: { zh: "实体", en: "Entities" },
  experiences: { zh: "经验", en: "Experiences" },
  ledgers: { zh: "台账", en: "Ledgers" },
  sources: { zh: "来源", en: "Sources" },
  synthesis: { zh: "综合", en: "Synthesis" },
  comparisons: { zh: "对比", en: "Comparisons" },
  queries: { zh: "问题", en: "Queries" },
  sessions: { zh: "会话", en: "Sessions" },
  "web-ingest": { zh: "网页抓取", en: "Web ingest" },
  archive: { zh: "归档", en: "Archive" },

  // 档案系统与历史迁入常见目录
  ingest: { zh: "入库", en: "Ingest" },
  texts: { zh: "文本", en: "Texts" },
  uploads: { zh: "上传", en: "Uploads" },
  attachments: { zh: "附件", en: "Attachments" },
  files: { zh: "文件", en: "Files" },
  imports: { zh: "导入", en: "Imports" },
  inbox: { zh: "收件箱", en: "Inbox" },
  experience: { zh: "经验", en: "Experience" },
  knowledge: { zh: "知识", en: "Knowledge" },
  notes: { zh: "笔记", en: "Notes" },
  docs: { zh: "文档", en: "Docs" },
  "agent-data": { zh: "Agent 数据", en: "Agent Data" },
  "dingding-doc": { zh: "钉钉文档", en: "DingTalk Docs" },

  // 主题域与子目录（对齐 src/engine/scaffold.ts）
  "system-network": { zh: "系统与网络", en: "System & Network" },
  "proxy-dns": { zh: "代理与 DNS", en: "Proxy & DNS" },
  "network-config": { zh: "网络配置", en: "Network Config" },
  "storage-sync": { zh: "存储与同步", en: "Storage & Sync" },
  "auth-credentials": { zh: "权限与凭据", en: "Auth & Credentials" },
  "engineering-delivery": { zh: "工程与交付", en: "Engineering & Delivery" },
  "build-deps": { zh: "构建与依赖", en: "Build & Dependencies" },
  "release-deploy": { zh: "发布与部署", en: "Release & Deploy" },
  "git-workspace": { zh: "Git 与工作区", en: "Git & Workspace" },
  "config-changes": { zh: "配置与变更", en: "Config & Changes" },
  "ai-agent": { zh: "AI 与 Agent", en: "AI & Agent" },
  "models-providers": { zh: "模型与 Provider", en: "Models & Providers" },
  "context-compaction": { zh: "上下文与压缩", en: "Context & Compaction" },
  "agent-runtime": { zh: "Agent 运行时", en: "Agent Runtime" },
  "skills-tools": { zh: "Skills 与工具", en: "Skills & Tools" },
  products: { zh: "产品与项目", en: "Products & Projects" },
  "data-ads": { zh: "数据与广告", en: "Data & Ads" },
  "ad-exchange": { zh: "广告交易", en: "Ad Exchange" },
  "data-pipelines": { zh: "数据管道", en: "Data Pipelines" },
  "api-mapping": { zh: "接口与映射", en: "API & Mapping" },
  "knowledge-collab": { zh: "知识与协作", en: "Knowledge & Collaboration" },
  "knowledge-mgmt": { zh: "知识管理", en: "Knowledge Management" },
  "collab-interviews": { zh: "协作与面试", en: "Collaboration & Interviews" },
  "writing-presentation": { zh: "写作与呈现", en: "Writing & Presentation" },
  "business-org": { zh: "商业与组织", en: "Business & Organization" },
  "companies-people": { zh: "公司与人物", en: "Companies & People" },
  "org-methods": { zh: "组织方法", en: "Org Methods" },
  "business-rules": { zh: "商业规则", en: "Business Rules" },
}

export function folderLabel(
  segment: string,
  lang: UiLang,
  folder?: { display_name?: string | null },
): string {
  const custom = folder?.display_name?.trim() ?? ""
  if (custom && custom.toLowerCase() !== segment.toLowerCase()) {
    return custom
  }
  const entry = FOLDER_LABELS[segment.toLowerCase()]
  if (entry !== undefined) {
    return lang === "en" ? entry.en : entry.zh
  }
  return custom || segment
}

export function formatFolderPathLabel(
  folderPath: string,
  lang: UiLang,
  folderMap?: ReadonlyMap<string, { display_name?: string | null }>,
): string {
  const parts = folderPath.split("/").filter(Boolean)
  if (parts.length === 0) return ""
  let prefix = ""
  return parts
    .map((part) => {
      prefix = prefix === "" ? part : `${prefix}/${part}`
      return folderLabel(part, lang, folderMap?.get(prefix))
    })
    .join(" / ")
}
