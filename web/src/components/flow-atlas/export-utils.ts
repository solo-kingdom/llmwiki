import type { Rect } from "./geometry"

const FA_CSS_VARS = [
  "--fa-canvas-bg",
  "--fa-ink",
  "--fa-ink2",
  "--fa-muted",
  "--fa-lane-bg",
  "--fa-lane-border",
  "--fa-lane-badge-bg",
  "--fa-lane-badge-fg",
  "--fa-svc-fill",
  "--fa-svc-stroke",
  "--fa-svc-badge-bg",
  "--fa-svc-badge-fg",
  "--fa-node-entity-fill",
  "--fa-node-entity-stroke",
  "--fa-node-entity-fg",
  "--fa-node-entity-sub-bg",
  "--fa-node-entity-sub-bd",
  "--fa-node-entity-sub-fg",
  "--fa-node-config-fill",
  "--fa-node-config-stroke",
  "--fa-node-config-fg",
  "--fa-node-config-sub-bg",
  "--fa-node-config-sub-bd",
  "--fa-node-config-sub-fg",
  "--fa-node-process-fill",
  "--fa-node-process-stroke",
  "--fa-node-process-fg",
  "--fa-node-process-sub-bg",
  "--fa-node-process-sub-bd",
  "--fa-node-process-sub-fg",
  "--fa-node-hub-fill",
  "--fa-node-hub-stroke",
  "--fa-node-hub-fg",
  "--fa-node-hub-sub-bg",
  "--fa-node-hub-sub-bd",
  "--fa-node-hub-sub-fg",
  "--fa-node-milestone-fill",
  "--fa-node-milestone-stroke",
  "--fa-node-milestone-fg",
  "--fa-node-milestone-sub-bg",
  "--fa-node-milestone-sub-bd",
  "--fa-node-milestone-sub-fg",
  "--fa-edge-stroke",
  "--fa-edge-label-bg",
  "--fa-edge-label-fg",
  "--fa-tldr-bg",
  "--fa-drill-bg",
  "--fa-drill-fg",
] as const

function buildStandaloneSvgCss(host: Element): string {
  const styles = window.getComputedStyle(host)
  const varDecls = FA_CSS_VARS.map((name) => {
    const val = styles.getPropertyValue(name).trim()
    return val ? `${name}: ${val};` : ""
  })
    .filter(Boolean)
    .join(" ")

  return `
    svg { ${varDecls} font-family: "Inter Variable", "PingFang SC", -apple-system, BlinkMacSystemFont, sans-serif; }
    .fa-lane-rect { fill: var(--fa-spec-bg, var(--fa-lane-bg)); stroke: var(--fa-spec-bd, var(--fa-lane-border)); stroke-width: 1.4; }
    .fa-lane-badge { fill: var(--fa-spec-badge-bg, var(--fa-lane-badge-bg)); }
    .fa-lane-label { fill: var(--fa-spec-badge-fg, var(--fa-lane-badge-fg)); font-size: 12px; font-weight: 700; }
    .fa-lane-info-circle { fill: rgba(255, 255, 255, 0.85); stroke: var(--fa-spec-badge-fg, var(--fa-lane-badge-fg)); stroke-width: 1.1; }
    .fa-lane-info-text { fill: var(--fa-spec-badge-fg, var(--fa-lane-badge-fg)); font-size: 9.5px; font-weight: 800; }
    .fa-spine-pill { fill: var(--fa-spec-bg, var(--fa-lane-bg)); stroke: var(--fa-spec-bd, var(--fa-lane-border)); stroke-width: 1.4; }
    .fa-spine-detail-btn-rect { fill: rgba(255, 255, 255, 0.86); stroke: var(--fa-spec-bd, var(--fa-lane-border)); stroke-width: 1.1; }
    .fa-spine-detail-btn-text { fill: var(--fa-spec-fg, var(--fa-lane-badge-fg)); font-size: 10.5px; font-weight: 700; }
    .fa-spine-title { fill: var(--fa-spec-fg, var(--fa-lane-badge-fg)); font-size: 12px; font-weight: 800; }
    .fa-spine-sub { fill: var(--fa-muted); font-size: 10.5px; font-weight: 500; }
    .fa-spine-arrow { stroke: #94a3b8; stroke-width: 1.7; }
    .fa-svc-rect { fill: var(--fa-spec-fill, var(--fa-svc-fill)); stroke: var(--fa-spec-stroke, var(--fa-svc-stroke)); stroke-width: 1.5; stroke-dasharray: 7 5; }
    .fa-svc-badge { fill: var(--fa-spec-badge-bg, var(--fa-svc-badge-bg)); stroke: var(--fa-spec-stroke, var(--fa-svc-stroke)); stroke-width: 1; }
    .fa-svc-label { fill: var(--fa-spec-badge-fg, var(--fa-svc-badge-fg)); font-weight: 700; }
    .fa-edge-path { fill: none; stroke: var(--fa-spec-color, var(--fa-edge-stroke)); stroke-width: 1.65; stroke-linecap: round; stroke-linejoin: round; }
    .fa-edge-hit { fill: none; stroke: none; }
    .fa-edge-fallback .fa-edge-path { stroke: #d97706; stroke-dasharray: 6 4; }
    .fa-edge-error .fa-edge-path { stroke: #e11d48; stroke-dasharray: 4 3; }
    .fa-edge-async .fa-edge-path { stroke: #0891b2; stroke-dasharray: 6 4; }
    .fa-arrow-default { fill: var(--fa-edge-stroke); }
    .fa-arrow-teal { fill: #0891b2; }
    .fa-arrow-orange { fill: #ea580c; }
    .fa-arrow-blue { fill: #2563eb; }
    .fa-arrow-indigo { fill: #4f46e5; }
    .fa-edge-label-box { fill: var(--fa-edge-label-bg); stroke: var(--fa-spec-color, var(--fa-edge-stroke)); stroke-width: 1; }
    .fa-edge-label-text { fill: var(--fa-spec-color, var(--fa-edge-label-fg)); font-size: 10.5px; font-weight: 600; }
    .fa-node-rect-entity { fill: var(--fa-node-entity-fill); stroke: var(--fa-node-entity-stroke); stroke-width: 1.6; }
    .fa-node-rect-config { fill: var(--fa-node-config-fill); stroke: var(--fa-node-config-stroke); stroke-width: 1.6; }
    .fa-node-rect-process { fill: var(--fa-node-process-fill); stroke: var(--fa-node-process-stroke); stroke-width: 1.6; }
    .fa-node-rect-hub { fill: var(--fa-node-hub-fill); stroke: var(--fa-node-hub-stroke); stroke-width: 2; }
    .fa-node-milestone { fill: var(--fa-node-milestone-fill); stroke: var(--fa-node-milestone-stroke); stroke-width: 2.2; }
    .fa-node-title-entity { fill: var(--fa-node-entity-fg); font-weight: 700; }
    .fa-node-title-config { fill: var(--fa-node-config-fg); font-weight: 700; }
    .fa-node-title-process { fill: var(--fa-node-process-fg); font-weight: 700; }
    .fa-node-title-hub { fill: var(--fa-node-hub-fg); font-weight: 700; }
    .fa-node-title-milestone { fill: var(--fa-node-milestone-fg); font-weight: 700; }
    .fa-node-name { fill: var(--fa-muted); font-weight: 500; }
    .fa-node-sub-pill-entity { fill: var(--fa-node-entity-sub-bg); stroke: var(--fa-node-entity-sub-bd); stroke-width: 1; }
    .fa-node-sub-pill-config { fill: var(--fa-node-config-sub-bg); stroke: var(--fa-node-config-sub-bd); stroke-width: 1; }
    .fa-node-sub-pill-process { fill: var(--fa-node-process-sub-bg); stroke: var(--fa-node-process-sub-bd); stroke-width: 1; }
    .fa-node-sub-pill-hub { fill: var(--fa-node-hub-sub-bg); stroke: var(--fa-node-hub-sub-bd); stroke-width: 1; }
    .fa-node-sub-pill-milestone { fill: var(--fa-node-milestone-sub-bg); stroke: var(--fa-node-milestone-sub-bd); stroke-width: 1; }
    .fa-node-sub-text-entity { fill: var(--fa-node-entity-sub-fg); font-weight: 600; }
    .fa-node-sub-text-config { fill: var(--fa-node-config-sub-fg); font-weight: 600; }
    .fa-node-sub-text-process { fill: var(--fa-node-process-sub-fg); font-weight: 600; }
    .fa-node-sub-text-hub { fill: var(--fa-node-hub-sub-fg); font-weight: 600; }
    .fa-node-sub-text-milestone { fill: var(--fa-node-milestone-sub-fg); font-weight: 600; }
    .fa-status-dot-verified { fill: #10b981; stroke: var(--fa-canvas-bg); stroke-width: 1.5; }
    .fa-status-dot-draft { fill: #f59e0b; stroke: var(--fa-canvas-bg); stroke-width: 1.5; }
    .fa-status-dot-deprecated { fill: #f43f5e; stroke: var(--fa-canvas-bg); stroke-width: 1.5; }
    .fa-metric-pill { fill: var(--card); stroke: var(--border); stroke-width: 1; }
    .fa-metric-text { fill: var(--fa-ink2); font-size: 9px; font-weight: 600; }
    .fa-collapse-btn-rect { fill: var(--fa-edge-label-bg); stroke: var(--fa-lane-border); stroke-width: 1; }
    .fa-collapse-btn-text { fill: var(--fa-muted); font-size: 11px; font-weight: 700; }
    .fa-collapsed-pill { fill: var(--fa-edge-label-bg); stroke: var(--fa-lane-border); stroke-width: 1; stroke-dasharray: 3 2; }
    .fa-collapsed-pill-text { fill: var(--fa-muted); font-size: 10.5px; font-weight: 600; }
    .fa-dimmed { opacity: 0.22; }
    .fa-detail-btn-pill { fill: var(--fa-edge-label-bg); stroke: #3b82f6; stroke-width: 1.2; }
    .fa-detail-btn-text { fill: #1d4ed8; font-size: 9.5px; font-weight: 700; }
    .fa-quick-badge { fill: var(--fa-tldr-bg); stroke: #6366f1; stroke-width: 1.2; }
    .fa-quick-badge-text { fill: #4338ca; font-size: 9.5px; font-weight: 700; }
    .fa-drill-badge { fill: var(--fa-drill-bg); stroke: #ffffff; stroke-width: 1; }
    .fa-drill-badge-text { fill: var(--fa-drill-fg); font-size: 9.5px; font-weight: 700; }
  `
}

export function buildStandaloneFlowAtlasSvg(
  svgEl: SVGSVGElement,
  hostEl: HTMLElement,
  bounds: Rect,
): { markup: string; width: number; height: number; bgColor: string } {
  const pad = 28
  const vx = Math.floor(bounds.x - pad)
  const vy = Math.floor(bounds.y - pad)
  const vw = Math.max(320, Math.ceil(bounds.w + pad * 2))
  const vh = Math.max(240, Math.ceil(bounds.h + pad * 2))

  const clone = svgEl.cloneNode(true) as SVGSVGElement
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg")
  clone.setAttribute("viewBox", `${vx} ${vy} ${vw} ${vh}`)
  clone.setAttribute("width", String(vw))
  clone.setAttribute("height", String(vh))

  const worldGroup = clone.querySelector("[data-fa-world='1']")
  if (worldGroup) {
    worldGroup.removeAttribute("transform")
  }

  const bgColor = window.getComputedStyle(hostEl).getPropertyValue("--fa-canvas-bg").trim() || "#ffffff"
  const styleNode = document.createElementNS("http://www.w3.org/2000/svg", "style")
  styleNode.textContent = buildStandaloneSvgCss(hostEl)
  clone.insertBefore(styleNode, clone.firstChild)

  const bgRect = document.createElementNS("http://www.w3.org/2000/svg", "rect")
  bgRect.setAttribute("x", String(vx))
  bgRect.setAttribute("y", String(vy))
  bgRect.setAttribute("width", String(vw))
  bgRect.setAttribute("height", String(vh))
  bgRect.setAttribute("fill", bgColor)
  if (worldGroup && worldGroup.parentNode) {
    worldGroup.parentNode.insertBefore(bgRect, worldGroup)
  } else {
    clone.appendChild(bgRect)
  }

  const serializer = new XMLSerializer()
  const markup = `<?xml version="1.0" encoding="UTF-8"?>\n${serializer.serializeToString(clone)}`
  return { markup, width: vw, height: vh, bgColor }
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1200)
}

export function sanitizeExportFilename(title: string | undefined, ext: "svg" | "png"): string {
  const base = (title || "flow-atlas")
    .trim()
    .replace(/[^\w\u4e00-\u9fa5-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
  return `${base || "flow-atlas"}.${ext}`
}

export function exportFlowAtlasSvg(
  svgEl: SVGSVGElement,
  hostEl: HTMLElement,
  bounds: Rect,
  title?: string,
): void {
  const { markup } = buildStandaloneFlowAtlasSvg(svgEl, hostEl, bounds)
  const blob = new Blob([markup], { type: "image/svg+xml;charset=utf-8" })
  triggerDownload(blob, sanitizeExportFilename(title, "svg"))
}

export async function exportFlowAtlasPng(
  svgEl: SVGSVGElement,
  hostEl: HTMLElement,
  bounds: Rect,
  title?: string,
): Promise<void> {
  const { markup, width, height, bgColor } = buildStandaloneFlowAtlasSvg(svgEl, hostEl, bounds)
  const scale = 2
  const svgBlob = new Blob([markup], { type: "image/svg+xml;charset=utf-8" })
  const svgUrl = URL.createObjectURL(svgBlob)
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image()
      image.onload = () => resolve(image)
      image.onerror = () => reject(new Error("无法光栅化 SVG 图像"))
      image.src = svgUrl
    })
    const canvas = document.createElement("canvas")
    canvas.width = Math.min(8192, Math.round(width * scale))
    canvas.height = Math.min(8192, Math.round(height * scale))
    const ctx = canvas.getContext("2d")
    if (!ctx) throw new Error("Canvas 2D 上下文不可用")
    const actualScale = Math.min(canvas.width / width, canvas.height / height)
    ctx.fillStyle = bgColor
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.scale(actualScale, actualScale)
    ctx.drawImage(img, 0, 0, width, height)

    const pngBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((b) => {
        if (b) resolve(b)
        else reject(new Error("PNG 导出失败"))
      }, "image/png")
    })
    triggerDownload(pngBlob, sanitizeExportFilename(title, "png"))
  } finally {
    URL.revokeObjectURL(svgUrl)
  }
}

const NODE_ICON_MAP: Record<string, string> = {
  db: "🗄",
  database: "🗄",
  storage: "🗄",
  cache: "⚡",
  redis: "⚡",
  queue: "⇄",
  mq: "⇄",
  kafka: "⇄",
  api: "◈",
  http: "◈",
  grpc: "◈",
  gateway: "⛩",
  shield: "🛡",
  auth: "🛡",
  cpu: "⚙",
  worker: "⚙",
  engine: "⚙",
  globe: "🌐",
  web: "🌐",
  doc: "📄",
  config: "⚙",
  clock: "⏱",
  cron: "⏱",
  search: "⌕",
  ai: "✦",
  llm: "✦",
}

export function resolveNodeIconGlyph(rawIcon?: string): string {
  const clean = (rawIcon ?? "").trim()
  if (!clean) return ""
  const mapped = NODE_ICON_MAP[clean.toLowerCase()]
  if (mapped) return mapped
  // Allow user-provided emoji or 1-2 char glyph directly
  return clean.length <= 3 ? clean : ""
}
