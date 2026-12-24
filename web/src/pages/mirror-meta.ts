import {
  BoxesIcon,
  CableIcon,
  DatabaseIcon,
  GitBranchIcon,
  LayoutGridIcon,
  ListOrderedIcon,
  NetworkIcon,
  SlidersHorizontalIcon,
  type LucideIcon,
} from "lucide-react"
import type { MirrorCategory, MirrorCategoryGroup, MirrorItemStatus } from "@/types"

export interface MirrorCategoryUiMeta {
  key: MirrorCategory
  group: MirrorCategoryGroup
  label: string
  enLabel: string
  description: string
  icon: LucideIcon
  toneClass: string
}

export const MIRROR_CATEGORY_LIST: readonly MirrorCategoryUiMeta[] = [
  {
    key: "canvas",
    group: "canvas",
    label: "画布",
    enLabel: "Canvas",
    description: "独立模块实体与可引用/可嵌套自由画布，梳理单或多项目完整业务逻辑，支持探索遨游与递归下钻",
    icon: LayoutGridIcon,
    toneClass: "llmwiki-tone-teal",
  },
  {
    key: "architecture",
    group: "atlas",
    label: "架构",
    enLabel: "Architecture",
    description: "整体与局部系统架构 Flow Atlas 交互图谱，支持分层下钻与资产/流程联动",
    icon: NetworkIcon,
    toneClass: "llmwiki-tone-indigo",
  },
  {
    key: "flows",
    group: "atlas",
    label: "流程",
    enLabel: "Flows",
    description: "按层级树组织的业务与数据流 Flow Atlas 交互图谱，支持下钻与实时资产水合",
    icon: GitBranchIcon,
    toneClass: "llmwiki-tone-violet",
  },
  {
    key: "entities",
    group: "registry",
    label: "实体",
    enLabel: "Entities",
    description: "核心业务对象、Proto/Struct 领域模型、多级存储位置与字段 Schema",
    icon: BoxesIcon,
    toneClass: "llmwiki-tone-sky",
  },
  {
    key: "enums",
    group: "registry",
    label: "枚举",
    enLabel: "Enums",
    description: "状态码、类型码、常量字典与跨枚举重号警示",
    icon: ListOrderedIcon,
    toneClass: "llmwiki-tone-orange",
  },
  {
    key: "configs",
    group: "registry",
    label: "配置",
    enLabel: "Configs",
    description: "动态规则、配置表、词表、开关/阈值与真实全量配置正文",
    icon: SlidersHorizontalIcon,
    toneClass: "llmwiki-tone-amber",
  },
  {
    key: "data",
    group: "registry",
    label: "数据",
    enLabel: "Data",
    description: "物理存储库表、字段血缘账本、真实样本/抓包与组合矩阵",
    icon: DatabaseIcon,
    toneClass: "llmwiki-tone-cyan",
  },
  {
    key: "interfaces",
    group: "registry",
    label: "接口",
    enLabel: "Interfaces",
    description: "外部协议与内部 RPC / HTTP / MQ 接口契约",
    icon: CableIcon,
    toneClass: "llmwiki-tone-emerald",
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

export function isMirrorCanvasCategory(cat?: string | null): cat is "canvas" {
  return cat === "canvas"
}

export function isMirrorAtlasCategory(cat?: string | null): cat is "architecture" | "flows" {
  return cat === "architecture" || cat === "flows"
}

export function hasMirrorInteractiveCanvas(
  cat?: string | null,
): cat is "canvas" | "architecture" | "flows" {
  return cat === "canvas" || cat === "architecture" || cat === "flows"
}

export function mirrorStatusLabel(status: MirrorItemStatus): string {
  if (status === "verified") return "已核实"
  if (status === "deprecated") return "已废弃"
  return "草稿"
}

export function defaultPayloadForCategory(category: MirrorCategory, title = ""): Record<string, unknown> {
  switch (category) {
    case "canvas":
      return {
        moduleKind: "capability",
        tone: "teal",
        logic: {
          summary: "",
          triggers: [],
          inputs: "",
          outputs: "",
          rules: [],
          steps: [],
        },
        canvas: {
          gridSize: 12,
          defaultExpandDepth: 1,
          groups: [],
          nodes: [],
          edges: [],
        },
      }
    case "architecture":
      return {
        spec: {
          meta: { title: title || "新系统架构图谱", subtitle: "", width: 1680, height: 680 },
          lanes: [],
          services: [],
          nodes: [],
          edges: [],
          concepts: [],
        },
      }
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
    case "entities":
      return { kind: "domain", primaryKey: "", lifecycle: "", schemaCode: "", storage: [], fields: [] }
    case "enums":
      return { valueType: "int", values: [], collisionNotes: "" }
    case "configs":
      return { format: "json", location: "", ttl: "", effectiveTiming: "", content: "", note: "" }
    case "data":
      return { dataKind: "table_schema", storage: "", columns: [], note: "" }
    case "interfaces":
      return { protocol: "http", methodOrTopic: "", endpoint: "", caller: "", callee: "", requestSchema: "", responseSchema: "" }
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
