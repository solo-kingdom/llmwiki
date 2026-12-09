export const MIRROR_CATEGORY_KEYS = [
  "architecture",
  "entities",
  "identifiers",
  "enums",
  "configs",
  "data",
  "interfaces",
  "rules",
  "flows",
] as const;

export type MirrorCategory = (typeof MIRROR_CATEGORY_KEYS)[number];

export interface MirrorCategoryMeta {
  key: MirrorCategory;
  label: string;
  enLabel: string;
  description: string;
  order: number;
}

export const MIRROR_CATEGORIES: readonly MirrorCategoryMeta[] = [
  {
    key: "architecture",
    label: "架构",
    enLabel: "Architecture",
    description: "系统分层、子域边界、服务/模块名册、代码仓映射与跨服务依赖",
    order: 1,
  },
  {
    key: "entities",
    label: "实体",
    enLabel: "Entities",
    description: "核心业务对象、Proto/Struct 领域模型与字段 Schema",
    order: 2,
  },
  {
    key: "identifiers",
    label: "标识",
    enLabel: "Identifiers",
    description: "ID / Key 编码规范、多号换算规则与领域术语词典",
    order: 3,
  },
  {
    key: "enums",
    label: "枚举",
    enLabel: "Enums",
    description: "状态码、类型码、常量字典与跨枚举重号警示",
    order: 4,
  },
  {
    key: "configs",
    label: "配置",
    enLabel: "Configs",
    description: "动态规则、配置表、词表、开关/阈值与真实全量配置正文",
    order: 5,
  },
  {
    key: "data",
    label: "数据",
    enLabel: "Data",
    description: "物理存储库表、字段血缘账本、真实样本/抓包与组合矩阵",
    order: 6,
  },
  {
    key: "interfaces",
    label: "接口",
    enLabel: "Interfaces",
    description: "外部协议与内部 RPC / HTTP / MQ 接口契约",
    order: 7,
  },
  {
    key: "rules",
    label: "规则",
    enLabel: "Rules",
    description: "跨流程复用的业务规则、算法公式、字段转换逻辑与伪代码",
    order: 8,
  },
  {
    key: "flows",
    label: "流程",
    enLabel: "Flows",
    description: "按层级树组织的业务流程与原生 Flow Atlas 交互图谱",
    order: 9,
  },
] as const;

const CATEGORY_SET = new Set<string>(MIRROR_CATEGORY_KEYS);
const CATEGORY_MAP = new Map<MirrorCategory, MirrorCategoryMeta>(
  MIRROR_CATEGORIES.map((c) => [c.key, c]),
);

export function isMirrorCategory(value: string): value is MirrorCategory {
  return CATEGORY_SET.has(value);
}

export function getMirrorCategoryMeta(category: MirrorCategory): MirrorCategoryMeta {
  return CATEGORY_MAP.get(category)!;
}

export function parseMirrorCategory(raw: string): MirrorCategory {
  const clean = raw.trim().toLowerCase();
  if (!isMirrorCategory(clean)) {
    throw new Error(
      `invalid mirror category "${raw}"; expected one of: ${MIRROR_CATEGORY_KEYS.join(", ")}`,
    );
  }
  return clean;
}

export const MIRROR_ITEM_STATUSES = ["draft", "verified", "deprecated"] as const;
export type MirrorItemStatus = (typeof MIRROR_ITEM_STATUSES)[number];

export function normalizeMirrorStatus(raw?: string): MirrorItemStatus {
  const clean = (raw ?? "draft").trim().toLowerCase();
  if (clean === "draft" || clean === "verified" || clean === "deprecated") {
    return clean;
  }
  throw new Error(`invalid mirror status "${raw}"; expected draft, verified, or deprecated`);
}

const SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,127}$/;

export function normalizeMirrorSlug(raw: string): string {
  const clean = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!clean || !SLUG_RE.test(clean)) {
    throw new Error(`invalid mirror slug "${raw}"`);
  }
  return clean;
}

export function slugifyMirrorName(raw: string, fallbackPrefix = "item"): string {
  const ascii = raw
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 96);
  if (ascii && SLUG_RE.test(ascii)) return ascii;
  // Deterministic hex hash fallback for non-ASCII names
  let hash = 2166136261;
  for (let i = 0; i < raw.length; i += 1) {
    hash ^= raw.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  const hex = (hash >>> 0).toString(16).padStart(8, "0");
  return `${fallbackPrefix}-${hex}`;
}

export function normalizeMirrorFolderPath(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\/+|\/+$/g, "")
    .replace(/\/+/g, "/");
  if (!cleaned) return "";
  const parts = cleaned.split("/");
  if (parts.length > 8) {
    throw new Error("mirror folder depth cannot exceed 8 levels");
  }
  for (const part of parts) {
    if (!part || part === "." || part === ".." || /[\x00-\x1f\x7f]/.test(part)) {
      throw new Error(`invalid mirror folder path segment: "${part}"`);
    }
  }
  return parts.join("/");
}

export function ancestorMirrorFolderPaths(folderPath: string): string[] {
  const norm = normalizeMirrorFolderPath(folderPath);
  if (!norm) return [];
  const parts = norm.split("/");
  const out: string[] = [];
  for (let i = 1; i <= parts.length; i += 1) {
    out.push(parts.slice(0, i).join("/"));
  }
  return out;
}

/** Build flat searchable text across item metadata, payload, and markdown body. */
export function buildMirrorSearchText(input: {
  slug: string;
  title: string;
  subtitle?: string;
  plain?: string;
  aliases?: string[];
  source_ref?: string;
  tags?: string[];
  payload?: Record<string, unknown>;
  markdown_body?: string;
}): string {
  const parts: string[] = [];
  const push = (val: unknown) => {
    if (typeof val === "string") {
      const trimmed = val.trim();
      if (trimmed) parts.push(trimmed);
    } else if (typeof val === "number" || typeof val === "boolean") {
      parts.push(String(val));
    }
  };
  push(input.slug);
  push(input.title);
  push(input.subtitle);
  push(input.plain);
  push(input.source_ref);
  for (const a of input.aliases ?? []) push(a);
  for (const t of input.tags ?? []) push(t);

  // Recursively collect key textual values from payload (bounded for performance)
  let budget = 24_000;
  const walk = (node: unknown, depth: number) => {
    if (budget <= 0 || depth > 6 || node == null) return;
    if (typeof node === "string") {
      const s = node.trim();
      if (!s) return;
      const slice = s.length > 4000 ? s.slice(0, 4000) : s;
      parts.push(slice);
      budget -= slice.length;
      return;
    }
    if (Array.isArray(node)) {
      for (const el of node) {
        if (budget <= 0) break;
        walk(el, depth + 1);
      }
      return;
    }
    if (typeof node === "object") {
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        if (budget <= 0) break;
        if (k === "points" || k === "labelPos" || k === "x" || k === "y" || k === "w" || k === "h") {
          continue;
        }
        walk(v, depth + 1);
      }
    }
  };
  if (input.payload) walk(input.payload, 0);
  if (input.markdown_body) {
    const body = input.markdown_body.trim();
    if (body) parts.push(body.slice(0, 32_000));
  }
  return parts.join("\n");
}
