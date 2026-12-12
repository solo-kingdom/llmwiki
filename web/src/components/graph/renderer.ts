import type { GraphEdge, GraphNode } from "@/types"
import type { CameraState } from "./camera"
import { worldToScreen } from "./camera"
import {
  folderColorIndex,
  nodeDomainOf,
  topLevelFolderOf,
  type GraphColorMode,
} from "./graph-model"
import type { LayoutNode } from "./layout"

export interface GraphPalette {
  star: string
  edge: string
  label: string
  labelBackground: string
  selection: string
  orphanRing: string
  searchRing: string
  page: string
  entity: string
  concept: string
  experience: string
  ledger: string
  synthesis: string
  comparison: string
  query: string
  domainWiki: string
  domainMirror: string
  domainArchive: string
  folders: string[]
}

interface Star {
  x: number
  y: number
  radius: number
  alpha: number
  phase: number
}

interface LabelCandidate {
  node: GraphNode
  point: LayoutNode
  screen: { x: number; y: number }
  priority: number
}

export interface RenderGraphOptions {
  nodes: GraphNode[]
  edges: GraphEdge[]
  layout: ReadonlyMap<string, LayoutNode>
  camera: CameraState
  selectedId: string | null
  hoveredId: string | null
  neighborhood: ReadonlySet<string>
  palette: GraphPalette
  time: number
  reducedMotion: boolean
  stars: Star[]
  colorMode: GraphColorMode
  matchedIds?: ReadonlySet<string> | null | undefined
  highlightOrphans?: boolean | undefined
  showArrows?: boolean | undefined
}

export function readGraphPalette(element: HTMLElement): GraphPalette {
  const styles = getComputedStyle(element)
  const read = (name: string, fallback = "") => styles.getPropertyValue(name).trim() || fallback
  const concept = read("--graph-concept")
  const entity = read("--graph-entity")
  const page = read("--graph-page")
  return {
    star: read("--graph-star"),
    edge: read("--graph-edge"),
    label: read("--graph-label"),
    labelBackground: read("--graph-label-background"),
    selection: read("--graph-selection"),
    orphanRing: read("--graph-orphan", page),
    searchRing: read("--graph-search", read("--graph-selection")),
    page,
    entity,
    concept,
    experience: read("--graph-experience", concept),
    ledger: read("--graph-ledger", entity),
    synthesis: read("--graph-synthesis", concept),
    comparison: read("--graph-comparison", page),
    query: read("--graph-query", entity),
    domainWiki: read("--graph-domain-wiki", concept),
    domainMirror: read("--graph-domain-mirror", read("--graph-synthesis", concept)),
    domainArchive: read("--graph-domain-archive", entity),
    folders: [
      read("--graph-folder-0", concept),
      read("--graph-folder-1", entity),
      read("--graph-folder-2", page),
      read("--graph-folder-3", read("--graph-experience", concept)),
      read("--graph-folder-4", read("--graph-synthesis", concept)),
      read("--graph-folder-5", read("--graph-ledger", entity)),
      read("--graph-folder-6", read("--graph-comparison", page)),
      read("--graph-folder-7", read("--graph-query", entity)),
    ],
  }
}

export function createStars(seed = 2026): Star[] {
  let state = seed >>> 0
  const next = () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 4294967296
  }
  return Array.from({ length: 260 }, () => ({
    x: next(),
    y: next(),
    radius: 0.35 + next() * 1.15,
    alpha: 0.12 + next() * 0.36,
    phase: next() * Math.PI * 2,
  }))
}

export function resolveNodeColor(
  palette: GraphPalette,
  node: GraphNode,
  colorMode: GraphColorMode,
): string {
  const domain = nodeDomainOf(node)
  if (colorMode === "domain") {
    if (domain === "mirror") return palette.domainMirror
    if (domain === "archive") return palette.domainArchive
    return palette.domainWiki
  }
  if (colorMode === "folder") {
    const top = topLevelFolderOf(node)
    return palette.folders[folderColorIndex(top, palette.folders.length)] ?? palette.concept
  }
  if (domain === "mirror") return palette.domainMirror
  if (domain === "archive") return palette.domainArchive
  switch (node.type) {
    case "page":
      return palette.page
    case "entity":
      return palette.entity
    case "experience":
      return palette.experience
    case "ledger":
      return palette.ledger
    case "synthesis":
      return palette.synthesis
    case "comparison":
      return palette.comparison
    case "query":
      return palette.query
    case "concept":
    default:
      return palette.concept
  }
}

function truncateLabel(ctx: CanvasRenderingContext2D, value: string, maxWidth: number): string {
  if (ctx.measureText(value).width <= maxWidth) return value
  let text = value
  while (text.length > 1 && ctx.measureText(`${text}…`).width > maxWidth) text = text.slice(0, -1)
  return `${text}…`
}

function drawBackground(
  ctx: CanvasRenderingContext2D,
  options: RenderGraphOptions,
  width: number,
  height: number,
) {
  const { palette, camera, stars, time, reducedMotion } = options
  const count = Math.min(stars.length, Math.max(70, Math.round((width * height) / 6500)))
  ctx.fillStyle = palette.star
  for (let index = 0; index < count; index++) {
    const star = stars[index]!
    const offsetX = camera.centerX * camera.scale * 0.012
    const offsetY = camera.centerY * camera.scale * 0.012
    const x = (((star.x * width + offsetX) % width) + width) % width
    const y = (((star.y * height + offsetY) % height) + height) % height
    const pulse = reducedMotion ? 0.8 : 0.7 + Math.sin(time * 0.00045 + star.phase) * 0.2
    ctx.globalAlpha = star.alpha * pulse
    ctx.beginPath()
    ctx.arc(x, y, star.radius, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.globalAlpha = 1
}

function drawArrowHead(
  ctx: CanvasRenderingContext2D,
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  targetOffset: number,
  size: number,
) {
  const dx = toX - fromX
  const dy = toY - fromY
  const dist = Math.hypot(dx, dy)
  if (dist < targetOffset + size + 4) return
  const ux = dx / dist
  const uy = dy / dist
  const tipX = toX - ux * targetOffset
  const tipY = toY - uy * targetOffset
  const baseX = tipX - ux * size
  const baseY = tipY - uy * size
  const perpX = -uy * (size * 0.48)
  const perpY = ux * (size * 0.48)
  ctx.beginPath()
  ctx.moveTo(tipX, tipY)
  ctx.lineTo(baseX + perpX, baseY + perpY)
  ctx.lineTo(baseX - perpX, baseY - perpY)
  ctx.closePath()
  ctx.fill()
}

function drawEdges(
  ctx: CanvasRenderingContext2D,
  options: RenderGraphOptions,
  width: number,
  height: number,
) {
  const {
    edges,
    layout,
    camera,
    selectedId,
    hoveredId,
    neighborhood,
    palette,
    time,
    reducedMotion,
    showArrows = true,
  } = options
  const emphasisId = hoveredId ?? selectedId
  ctx.strokeStyle = palette.edge
  ctx.fillStyle = palette.edge
  ctx.lineCap = "round"
  for (const edge of edges) {
    const source = layout.get(edge.source)
    const target = layout.get(edge.target)
    if (!source || !target) continue
    const from = worldToScreen(camera, source, width, height)
    const to = worldToScreen(camera, target, width, height)
    if ((from.x < -80 && to.x < -80) || (from.x > width + 80 && to.x > width + 80)
      || (from.y < -80 && to.y < -80) || (from.y > height + 80 && to.y > height + 80)) continue
    const active = emphasisId !== null && (edge.source === emphasisId || edge.target === emphasisId)
    const inNeighborhood = neighborhood.has(edge.source) && neighborhood.has(edge.target)
    const alpha = active
      ? 0.85
      : emphasisId !== null
        ? inNeighborhood
          ? 0.34
          : 0.03
        : 0.24
    ctx.globalAlpha = alpha
    ctx.lineWidth = active ? 1.45 : inNeighborhood && emphasisId !== null ? 1.0 : 0.75
    ctx.beginPath()
    ctx.moveTo(from.x, from.y)
    ctx.lineTo(to.x, to.y)
    ctx.stroke()

    // Draw directional arrowhead on active / neighborhood edges (or zoomed-in view)
    if (showArrows && (active || (emphasisId !== null && inNeighborhood) || camera.scale >= 1.15)) {
      const targetRadius = Math.max(2.5, target.radius * camera.scale * 0.78) + 2.5
      ctx.fillStyle = active ? palette.selection : palette.edge
      ctx.globalAlpha = active ? 0.92 : Math.min(0.65, alpha + 0.22)
      drawArrowHead(ctx, from.x, from.y, to.x, to.y, targetRadius, active ? 7.5 : 5.5)
    }

    if (active && !reducedMotion) {
      const seed = [...`${edge.source}${edge.target}`].reduce((sum, char) => sum + char.charCodeAt(0), 0)
      const progress = (time * 0.00016 + (seed % 100) / 100) % 1
      const fade = Math.sin(progress * Math.PI)
      ctx.globalAlpha = fade * 0.85
      ctx.fillStyle = palette.selection
      ctx.beginPath()
      ctx.arc(from.x + (to.x - from.x) * progress, from.y + (to.y - from.y) * progress, 1.8, 0, Math.PI * 2)
      ctx.fill()
    }
  }
  ctx.globalAlpha = 1
}

function traceNodeShape(
  ctx: CanvasRenderingContext2D,
  domain: "wiki" | "mirror" | "archive",
  x: number,
  y: number,
  radius: number,
) {
  ctx.beginPath()
  if (domain === "mirror") {
    // Diamond shape for Blueprint (Mirror) nodes
    const r = radius * 1.28
    ctx.moveTo(x, y - r)
    ctx.lineTo(x + r, y)
    ctx.lineTo(x, y + r)
    ctx.lineTo(x - r, y)
    ctx.closePath()
  } else if (domain === "archive") {
    // Rounded square shape for Archive nodes
    const s = radius * 1.05
    ctx.roundRect(x - s, y - s, s * 2, s * 2, Math.max(1.5, s * 0.32))
  } else {
    // Circle for Wiki nodes
    ctx.arc(x, y, radius, 0, Math.PI * 2)
  }
}

function drawNodes(
  ctx: CanvasRenderingContext2D,
  options: RenderGraphOptions,
  width: number,
  height: number,
): LabelCandidate[] {
  const {
    nodes,
    layout,
    camera,
    selectedId,
    hoveredId,
    neighborhood,
    palette,
    colorMode,
    matchedIds,
    highlightOrphans,
  } = options
  const emphasisId = hoveredId ?? selectedId
  const hasSearchFilter = Boolean(matchedIds && matchedIds.size > 0)
  const candidates: LabelCandidate[] = []

  for (const node of nodes) {
    const point = layout.get(node.id)
    if (!point) continue
    const screen = worldToScreen(camera, point, width, height)
    if (screen.x < -60 || screen.x > width + 60 || screen.y < -60 || screen.y > height + 60) continue
    const selected = node.id === selectedId
    const hovered = node.id === hoveredId
    const related = neighborhood.has(node.id)
    const isMatch = hasSearchFilter && matchedIds!.has(node.id)
    const isOrphan = node.link_count === 0
    const orphanEmphasis = Boolean(highlightOrphans)

    let dimmed = false
    if (emphasisId !== null && !related) dimmed = true
    if (hasSearchFilter && !isMatch && !selected && !hovered) dimmed = true
    if (orphanEmphasis && !isOrphan && !selected && !hovered) dimmed = true

    const radius = Math.max(
      2.4,
      point.radius * camera.scale * (selected || hovered ? 1.2 : isMatch || (orphanEmphasis && isOrphan) ? 1.02 : 0.72),
    )
    const color = resolveNodeColor(palette, node, colorMode)
    const domain = nodeDomainOf(node)

    if (!dimmed) {
      const glow = ctx.createRadialGradient(screen.x, screen.y, 0, screen.x, screen.y, radius * 3.4)
      glow.addColorStop(0, color)
      glow.addColorStop(1, "transparent")
      ctx.globalAlpha = selected || hovered ? 0.34 : isMatch ? 0.24 : 0.1
      ctx.fillStyle = glow
      ctx.beginPath()
      ctx.arc(screen.x, screen.y, radius * 3.4, 0, Math.PI * 2)
      ctx.fill()
    }

    ctx.globalAlpha = dimmed ? 0.12 : selected || hovered || isMatch ? 1 : 0.82
    ctx.fillStyle = color
    traceNodeShape(ctx, domain, screen.x, screen.y, radius)
    ctx.fill()

    if (orphanEmphasis && isOrphan) {
      ctx.save()
      ctx.globalAlpha = 0.92
      ctx.strokeStyle = palette.orphanRing
      ctx.lineWidth = 1.4
      ctx.setLineDash([3, 2])
      traceNodeShape(ctx, domain, screen.x, screen.y, radius + 4.5)
      ctx.stroke()
      ctx.restore()
    }

    if (isMatch && !selected && !hovered) {
      ctx.globalAlpha = 0.9
      ctx.strokeStyle = palette.searchRing
      ctx.lineWidth = 1.35
      traceNodeShape(ctx, domain, screen.x, screen.y, radius + 4)
      ctx.stroke()
    }

    if (selected || hovered) {
      ctx.globalAlpha = 0.95
      ctx.strokeStyle = palette.selection
      ctx.lineWidth = 1.5
      traceNodeShape(ctx, domain, screen.x, screen.y, radius + 5)
      ctx.stroke()
    }

    candidates.push({
      node,
      point,
      screen,
      priority: selected
        ? 20000
        : hovered
          ? 18000
          : isMatch
            ? 12000 + node.link_count
            : related && emphasisId !== null
              ? 6000 + node.link_count
              : orphanEmphasis && isOrphan
                ? 4000
                : node.link_count,
    })
  }
  ctx.globalAlpha = 1
  return candidates
}

function drawLabels(
  ctx: CanvasRenderingContext2D,
  options: RenderGraphOptions,
  candidates: LabelCandidate[],
  width: number,
  height: number,
) {
  const { camera, palette, selectedId, hoveredId } = options
  const fontSize = 12
  ctx.font = `${fontSize}px "Inter Variable", "PingFang SC", sans-serif`
  ctx.textBaseline = "middle"
  ctx.textAlign = "left"
  const boxes: { x: number; y: number; width: number; height: number }[] = []
  const limit = Math.min(48, Math.max(10, Math.round((width * height) / 42000)) + (camera.scale > 1.3 ? 16 : 0))
  const sorted = [...candidates].sort((a, b) => b.priority - a.priority)
  let placedCount = 0

  for (const candidate of sorted) {
    const required = candidate.node.id === selectedId || candidate.node.id === hoveredId
    if (!required && placedCount >= limit) continue
    const title = candidate.node.title || candidate.node.id
    const text = truncateLabel(ctx, title, 156)
    const textWidth = ctx.measureText(text).width
    const boxWidth = textWidth + 12
    const boxHeight = 22
    const radius = Math.max(3, candidate.point.radius * camera.scale * 0.72)
    const positions = [
      { x: candidate.screen.x + radius + 8, y: candidate.screen.y - boxHeight / 2 },
      { x: candidate.screen.x - textWidth / 2 - 6, y: candidate.screen.y + radius + 7 },
      { x: candidate.screen.x - boxWidth - radius - 8, y: candidate.screen.y - boxHeight / 2 },
      { x: candidate.screen.x - textWidth / 2 - 6, y: candidate.screen.y - radius - boxHeight - 7 },
    ]
    let position = positions.find((box) => {
      if (box.x < 4 || box.x + boxWidth > width - 4 || box.y < 4 || box.y + boxHeight > height - 4) return false
      return !boxes.some((other) => box.x < other.x + other.width + 3 && box.x + boxWidth + 3 > other.x
        && box.y < other.y + other.height + 3 && box.y + boxHeight + 3 > other.y)
    })

    // Selected / hovered node labels must never be dropped in dense clusters:
    // clamp the preferred anchor position inside the viewport and draw it cleanly.
    if (!position) {
      if (!required) continue
      const preferred = positions[0]!
      position = {
        x: Math.max(4, Math.min(width - boxWidth - 4, preferred.x)),
        y: Math.max(4, Math.min(height - boxHeight - 4, preferred.y)),
      }
    }

    boxes.push({ x: position.x, y: position.y, width: boxWidth, height: boxHeight })
    ctx.globalAlpha = required ? 0.96 : 0.88
    ctx.fillStyle = palette.labelBackground
    ctx.beginPath()
    ctx.roundRect(position.x, position.y, boxWidth, boxHeight, 5)
    ctx.fill()
    if (required) {
      ctx.strokeStyle = palette.selection
      ctx.lineWidth = 1
      ctx.stroke()
    }
    ctx.globalAlpha = 0.98
    ctx.fillStyle = palette.label
    ctx.fillText(text, position.x + 6, position.y + boxHeight / 2 + 0.5)
    placedCount++
  }
  ctx.globalAlpha = 1
}

export function renderGraph(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  options: RenderGraphOptions,
) {
  ctx.clearRect(0, 0, width, height)
  drawBackground(ctx, options, width, height)
  drawEdges(ctx, options, width, height)
  const candidates = drawNodes(ctx, options, width, height)
  drawLabels(ctx, options, candidates, width, height)
}
