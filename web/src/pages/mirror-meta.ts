import {
  BoxesIcon,
  CableIcon,
  DatabaseIcon,
  FingerprintIcon,
  GitBranchIcon,
  ListOrderedIcon,
  NetworkIcon,
  ScaleIcon,
  SlidersHorizontalIcon,
  type LucideIcon,
} from "lucide-react"
import type { MirrorCategory, MirrorItemStatus } from "@/types"

export interface MirrorCategoryUiMeta {
  key: MirrorCategory
  label: string
  enLabel: string
  description: string
  icon: LucideIcon
  toneClass: string
}

export const MIRROR_CATEGORY_LIST: readonly MirrorCategoryUiMeta[] = [
  {
    key: "architecture",
    label: "架构",
    enLabel: "Architecture",
    description: "系统分层、子域边界、服务/模块名册、代码仓映射与跨服务依赖",
    icon: NetworkIcon,
    toneClass: "llmwiki-tone-indigo",
  },
  {
    key: "entities",
    label: "实体",
    enLabel: "Entities",
    description: "核心业务对象、Proto/Struct 领域模型与字段 Schema",
    icon: BoxesIcon,
    toneClass: "llmwiki-tone-sky",
  },
  {
    key: "identifiers",
    label: "标识",
    enLabel: "Identifiers",
    description: "ID / Key 编码规范、多号换算规则与领域术语词典",
    icon: FingerprintIcon,
    toneClass: "llmwiki-tone-violet",
  },
  {
    key: "enums",
    label: "枚举",
    enLabel: "Enums",
    description: "状态码、类型码、常量字典与跨枚举重号警示",
    icon: ListOrderedIcon,
    toneClass: "llmwiki-tone-orange",
  },
  {
    key: "configs",
    label: "配置",
    enLabel: "Configs",
    description: "动态规则、配置表、词表、开关/阈值与真实全量配置正文",
    icon: SlidersHorizontalIcon,
    toneClass: "llmwiki-tone-amber",
  },
  {
    key: "data",
    label: "数据",
    enLabel: "Data",
    description: "物理存储库表、字段血缘账本、真实样本/抓包与组合矩阵",
    icon: DatabaseIcon,
    toneClass: "llmwiki-tone-cyan",
  },
  {
    key: "interfaces",
    label: "接口",
    enLabel: "Interfaces",
    description: "外部协议与内部 RPC / HTTP / MQ 接口契约",
    icon: CableIcon,
    toneClass: "llmwiki-tone-emerald",
  },
  {
    key: "rules",
    label: "规则",
    enLabel: "Rules",
    description: "跨流程复用的业务规则、算法公式、字段转换逻辑与伪代码",
    icon: ScaleIcon,
    toneClass: "llmwiki-tone-rose",
  },
  {
    key: "flows",
    label: "流程",
    enLabel: "Flows",
    description: "按层级树组织的业务流程与原生 Flow Atlas 交互图谱",
    icon: GitBranchIcon,
    toneClass: "llmwiki-tone-indigo",
  },
] as const

const MAP = new Map<MirrorCategory, MirrorCategoryUiMeta>(
  MIRROR_CATEGORY_LIST.map((c) => [c.key, c]),
)

export function getMirrorCategoryUi(cat: MirrorCategory): MirrorCategoryUiMeta {
  return MAP.get(cat) ?? MIRROR_CATEGORY_LIST[0]!
}

export function isMirrorCategoryKey(raw?: string): raw is MirrorCategory {
  if (!raw) return false
  return MAP.has(raw as MirrorCategory)
}

export function mirrorStatusLabel(status: MirrorItemStatus): string {
  if (status === "verified") return "已核实"
  if (status === "deprecated") return "已废弃"
  return "草稿"
}

export function defaultPayloadForCategory(category: MirrorCategory, title = ""): Record<string, unknown> {
  switch (category) {
    case "architecture":
      return { kind: "service", repo: "", language: "", owner: "", entrypoints: [], responsibilities: [], dependencies: [] }
    case "entities":
      return { kind: "domain", primaryKey: "", lifecycle: "", schemaCode: "", fields: [] }
    case "identifiers":
      return { kind: "id", format: "", example: "", scope: "", generationRule: "", mappingNotes: "", confusionWarnings: [] }
    case "enums":
      return { valueType: "int", values: [], collisionNotes: "" }
    case "configs":
      return { format: "json", location: "", ttl: "", effectiveTiming: "", content: "", note: "" }
    case "data":
      return { dataKind: "table_schema", storage: "", columns: [], note: "" }
    case "interfaces":
      return { protocol: "http", methodOrTopic: "", endpoint: "", caller: "", callee: "", requestSchema: "", responseSchema: "" }
    case "rules":
      return { ruleKind: "business", fromTo: "", why: "", formula: "", pseudocode: "", myths: [] }
    case "flows":
      return {
        spec: {
          meta: { title: title || "新业务流程", subtitle: "", width: 1680, height: 680 },
          lanes: [],
          services: [],
          nodes: [],
          edges: [],
          concepts: [],
        },
      }
  }
}

export function slugifyForMirror(raw: string): string {
  const ascii = raw
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
  if (ascii && /^[a-z0-9]/.test(ascii)) return ascii
  let hash = 2166136261
  for (let i = 0; i < raw.length; i += 1) {
    hash ^= raw.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return `item-${(hash >>> 0).toString(16).padStart(8, "0")}`
}
