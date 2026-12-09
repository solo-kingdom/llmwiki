import type {
  FlowAtlasConcept,
  FlowAtlasEdge,
  FlowAtlasLane,
  FlowAtlasNode,
  FlowAtlasService,
  FlowAtlasSpec,
  FlowAtlasSpineItem,
} from "@/types"

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export function roundedPolylinePath(pts: Array<[number, number]>, radius = 14): string {
  if (pts.length < 2) return ""
  if (pts.length === 2) {
    return `M ${pts[0]![0].toFixed(1)} ${pts[0]![1].toFixed(1)} L ${pts[1]![0].toFixed(1)} ${pts[1]![1].toFixed(1)}`
  }
  const segs: string[] = [`M ${pts[0]![0].toFixed(1)} ${pts[0]![1].toFixed(1)}`]
  for (let i = 1; i < pts.length - 1; i += 1) {
    const p0 = pts[i - 1]!
    const p1 = pts[i]!
    const p2 = pts[i + 1]!
    const v1x = p0[0] - p1[0]
    const v1y = p0[1] - p1[1]
    const v2x = p2[0] - p1[0]
    const v2y = p2[1] - p1[1]
    const d1 = Math.hypot(v1x, v1y)
    const d2 = Math.hypot(v2x, v2y)
    if (d1 === 0 || d2 === 0) {
      segs.push(`L ${p1[0].toFixed(1)} ${p1[1].toFixed(1)}`)
      continue
    }
    const r = Math.min(radius, d1 / 2.2, d2 / 2.2)
    const ax = p1[0] + (v1x / d1) * r
    const ay = p1[1] + (v1y / d1) * r
    const bx = p1[0] + (v2x / d2) * r
    const by = p1[1] + (v2y / d2) * r
    segs.push(`L ${ax.toFixed(1)} ${ay.toFixed(1)} Q ${p1[0].toFixed(1)} ${p1[1].toFixed(1)} ${bx.toFixed(1)} ${by.toFixed(1)}`)
  }
  const last = pts[pts.length - 1]!
  segs.push(`L ${last[0].toFixed(1)} ${last[1].toFixed(1)}`)
  return segs.join(" ")
}

export function autoEdgePoints(src: Rect, dst: Rect): Array<[number, number]> {
  const scx = src.x + src.w / 2
  const scy = src.y + src.h / 2
  const dcx = dst.x + dst.w / 2
  const dcy = dst.y + dst.h / 2

  // Left -> Right
  if (dst.x >= src.x + src.w - 4) {
    const p0: [number, number] = [src.x + src.w, scy]
    const p3: [number, number] = [dst.x, dcy]
    if (Math.abs(scy - dcy) < 4) return [p0, p3]
    const mx = (p0[0] + p3[0]) / 2
    return [p0, [mx, scy], [mx, dcy], p3]
  }
  // Right -> Left
  if (src.x >= dst.x + dst.w - 4) {
    const p0: [number, number] = [src.x, scy]
    const p3: [number, number] = [dst.x + dst.w, dcy]
    if (Math.abs(scy - dcy) < 4) return [p0, p3]
    const mx = (p0[0] + p3[0]) / 2
    return [p0, [mx, scy], [mx, dcy], p3]
  }
  // Top -> Bottom
  if (dst.y >= src.y + src.h - 4) {
    const p0: [number, number] = [scx, src.y + src.h]
    const p3: [number, number] = [dcx, dst.y]
    if (Math.abs(scx - dcx) < 4) return [p0, p3]
    const my = (p0[1] + p3[1]) / 2
    return [p0, [scx, my], [dcx, my], p3]
  }
  // Bottom -> Top
  const p0: [number, number] = [scx, src.y]
  const p3: [number, number] = [dcx, dst.y + dst.h]
  if (Math.abs(scx - dcx) < 4) return [p0, p3]
  const my = (p0[1] + p3[1]) / 2
  return [p0, [scx, my], [dcx, my], p3]
}

export function resolveEdgePoints(
  edge: FlowAtlasEdge,
  nodeMap: Map<string, FlowAtlasNode>,
): Array<[number, number]> {
  if (edge.points && edge.points.length >= 2) return edge.points
  const src = nodeMap.get(edge.from)
  const dst = nodeMap.get(edge.to)
  if (!src || !dst) return []
  return autoEdgePoints(src, dst)
}

export function bestLabelPos(pts: Array<[number, number]>): [number, number] {
  if (pts.length === 0) return [0, 0]
  if (pts.length === 1) return pts[0]!
  let bestLen = -1
  let bestMid: [number, number] = [(pts[0]![0] + pts[1]![0]) / 2, (pts[0]![1] + pts[1]![1]) / 2]
  for (let i = 0; i < pts.length - 1; i += 1) {
    const a = pts[i]!
    const b = pts[i + 1]!
    const len = Math.hypot(b[0] - a[0], b[1] - a[1])
    if (len > bestLen) {
      bestLen = len
      bestMid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
    }
  }
  return bestMid
}

export function computeServiceRect(
  svc: FlowAtlasService,
  nodeMap: Map<string, FlowAtlasNode>,
): Rect | null {
  if (
    svc.x !== undefined &&
    svc.y !== undefined &&
    svc.w !== undefined &&
    svc.h !== undefined
  ) {
    return { x: svc.x, y: svc.y, w: svc.w, h: svc.h }
  }
  const members = svc.nodes
    .map((id) => nodeMap.get(id))
    .filter((n): n is FlowAtlasNode => Boolean(n))
  if (members.length === 0) return null
  const padX = 18
  const padTop = 34
  const padBottom = 18
  const minX = Math.min(...members.map((m) => m.x)) - padX
  const minY = Math.min(...members.map((m) => m.y)) - padTop
  const maxX = Math.max(...members.map((m) => m.x + m.w)) + padX
  const maxY = Math.max(...members.map((m) => m.y + m.h)) + padBottom
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY }
}

export interface ComputedSpineItem extends FlowAtlasSpineItem {
  rect: Rect
  displayTitle: string
}

export function computeSpineRects(
  spine: FlowAtlasSpineItem[] | undefined,
  lanes: FlowAtlasLane[],
): ComputedSpineItem[] {
  if (!spine || spine.length === 0) return []
  const laneMap = new Map(lanes.map((l) => [l.id, l]))
  return spine.map((item, idx) => {
    const lane = item.lane ? laneMap.get(item.lane) : undefined
    const x = item.x ?? lane?.x ?? 40 + idx * 320
    const y = item.y ?? 14
    const w = item.w ?? lane?.w ?? 290
    const h = item.h ?? 46
    return {
      ...item,
      rect: { x, y, w, h },
      displayTitle: item.title || item.label || `阶段 ${idx + 1}`,
    }
  })
}

export function deriveNodeQuickMap(
  spec: FlowAtlasSpec,
): Map<string, { configs: string[]; enums: string[] }> {
  const configsMap = spec.configs ?? {}
  const concepts = spec.concepts ?? []
  const enumIdSet = new Set(concepts.filter((c) => c.cat === "enum").map((c) => c.id))
  const out = new Map<string, { configs: string[]; enums: string[] }>()

  for (const n of spec.nodes ?? []) {
    let cfgs: string[] = []
    if (n.quickConfigs !== undefined) {
      cfgs = n.quickConfigs.filter((k) => Boolean(configsMap[k]))
    } else {
      if (n.configRef && configsMap[n.configRef]) cfgs.push(n.configRef)
      for (const k of n.configRefs ?? []) {
        if (configsMap[k] && !cfgs.includes(k)) cfgs.push(k)
      }
      for (const c of concepts) {
        if (c.cat === "config" && c.nodes.includes(n.id)) {
          const refs = [...(c.configRef ? [c.configRef] : []), ...(c.configRefs ?? [])]
          for (const k of refs) {
            if (configsMap[k] && !cfgs.includes(k)) cfgs.push(k)
          }
        }
      }
    }

    let enms: string[] = []
    if (n.quickEnums !== undefined) {
      enms = n.quickEnums.filter((e) => enumIdSet.has(e))
    } else {
      enms = concepts
        .filter((c) => c.cat === "enum" && c.nodes.includes(n.id))
        .map((c) => c.id)
    }

    cfgs = [...new Set(cfgs)]
    enms = [...new Set(enms)]
    if (cfgs.length > 0 || enms.length > 0) {
      out.set(n.id, { configs: cfgs, enums: enms })
    }
  }
  return out
}

export interface SymbolSegment {
  text: string
  conceptId?: string
}

export interface SymbolMatcher {
  regex: RegExp | null
  tokenToConceptId: Map<string, string>
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

export function buildSymbolMatcher(concepts: FlowAtlasConcept[]): SymbolMatcher {
  const tokenToConceptId = new Map<string, string>()
  const tokens: string[] = []
  const register = (tok: string, id: string) => {
    const clean = tok.trim()
    if (clean.length < 3) return
    const key = clean.toLowerCase()
    if (tokenToConceptId.has(key)) return
    tokenToConceptId.set(key, id)
    tokens.push(clean)
  }

  for (const c of concepts) {
    register(c.name, c.id)
    if (c.cat !== "transform" && c.alias) {
      for (const part of c.alias.split(/[,，、;]+/)) {
        const trimmed = part.trim()
        if (/^[A-Za-z_][A-Za-z0-9_.-]{2,}$/.test(trimmed)) {
          register(trimmed, c.id)
        }
      }
    }
  }

  if (tokens.length === 0) return { regex: null, tokenToConceptId }
  tokens.sort((a, b) => b.length - a.length)
  const pattern = tokens.map(escapeRegExp).join("|")
  return {
    regex: new RegExp(`(${pattern})`, "gi"),
    tokenToConceptId,
  }
}

export function tokenizeWithSymbols(text: string, matcher: SymbolMatcher): SymbolSegment[] {
  if (!text || !matcher.regex) return text ? [{ text }] : []
  const segments: SymbolSegment[] = []
  let lastIdx = 0
  matcher.regex.lastIndex = 0
  let match: RegExpExecArray | null = matcher.regex.exec(text)
  while (match !== null) {
    const start = match.index
    const end = start + match[0].length
    if (start > lastIdx) {
      segments.push({ text: text.slice(lastIdx, start) })
    }
    const conceptId = matcher.tokenToConceptId.get(match[0].toLowerCase())
    segments.push(conceptId ? { text: match[0], conceptId } : { text: match[0] })
    lastIdx = end
    match = matcher.regex.exec(text)
  }
  if (lastIdx < text.length) {
    segments.push({ text: text.slice(lastIdx) })
  }
  return segments
}

export function prettyJson(raw: string): string {
  const s = raw.trim()
  if (s.startsWith("{") || s.startsWith("[")) {
    try {
      return JSON.stringify(JSON.parse(s), null, 2)
    } catch {
      return raw
    }
  }
  return raw
}

export const DEFAULT_FLOW_CATEGORIES: Record<string, { label: string }> = {
  entity: { label: "实体" },
  config: { label: "配置" },
  id: { label: "ID" },
  enum: { label: "枚举" },
  transform: { label: "转换" },
}
