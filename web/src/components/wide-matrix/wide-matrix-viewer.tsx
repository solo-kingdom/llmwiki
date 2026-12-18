import * as React from "react"
import type {
  FlowAtlasConfigEntry,
  FlowAtlasSpec,
  MirrorCategory,
  MirrorHydratedRefSummary,
  WideMatrixBridge,
  WideMatrixColumn,
  WideMatrixEnumGroup,
  WideMatrixPool,
  WideMatrixRow,
  WideMatrixStep,
  WideMatrixTone,
} from "@/types"
import {
  cleanPoolTokens,
  computeLinkageHighlight,
  excelColLetter,
  extractMatrixConfigExcerpt,
  formatConfigContent,
  parsePoolTokens,
} from "./config-excerpt"

export interface WideMatrixViewerProps {
  spec: FlowAtlasSpec
  resolvedItems?: Record<string, MirrorHydratedRefSummary> | undefined
  drillDownFlows?:
    | Record<string, { id: string; category?: MirrorCategory; slug: string; title: string; subtitle: string }>
    | undefined
  compact?: boolean | undefined
  onOpenMirrorItem?: ((itemId: string) => void) | undefined
  onDrillDownFlow?: ((flowId: string) => void) | undefined
}

type MatrixTabId = "flow" | "steps" | "linkage" | "configs" | "enums" | "governance"

type ActiveModal =
  | { kind: "bridge"; bridge: WideMatrixBridge; row?: WideMatrixRow }
  | { kind: "pool"; title: string; subtitle: string; headers: string[]; rows: string[][] }
  | { kind: "configs"; title: string; subtitle: string; configKeys: string[]; matchers?: Record<string, string[]>; initialExpandedKey?: string }

function dispositionLabel(disp?: "core" | "consolidate" | "retire"): { text: string; cls: string } {
  if (disp === "core") return { text: "内核保留", cls: "core" }
  if (disp === "consolidate") return { text: "合并收敛", cls: "consolidate" }
  if (disp === "retire") return { text: "可砍清债", cls: "retire" }
  return { text: "配置", cls: "neutral" }
}

function configSizeSummary(cfg: FlowAtlasConfigEntry): string {
  const raw = cfg.content ?? ""
  const lines = raw ? raw.split(/\r?\n/).length : 0
  const kb = (new Blob([raw]).size / 1024).toFixed(1)
  return `${lines} 行 · ${kb} KB`
}

function copyText(text: string): void {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    void navigator.clipboard.writeText(text).catch(() => undefined)
  }
}

function phaseBannerSegments(
  columns: WideMatrixColumn[],
  bridgeAfterSet: Set<number>,
): Array<{ label: string; tone: WideMatrixTone; colSpan: number; freeze: boolean }> {
  const segs: Array<{ label: string; tone: WideMatrixTone; colSpan: number; freeze: boolean }> = []
  for (let c = 0; c < columns.length; c += 1) {
    const col = columns[c]!
    const label = col.phase?.trim() || col.title
    const tone: WideMatrixTone = col.phaseTone ?? "slate"
    const isFreeze = c === 0 && col.freeze !== false
    const hasLeftBridge = c > 0 && bridgeAfterSet.has(c - 1)

    const prev = segs[segs.length - 1]
    if (prev && !prev.freeze && !isFreeze && prev.label === label && prev.tone === tone) {
      prev.colSpan += 1 + (hasLeftBridge ? 1 : 0)
    } else {
      // Attach incoming bridge to the destination phase block (except col 0 which is frozen standalone)
      if (hasLeftBridge && prev && !prev.freeze && c === 1 && segs.length === 1 && segs[0]!.freeze) {
        segs.push({ label, tone, colSpan: 2, freeze: false })
      } else if (hasLeftBridge) {
        segs.push({ label, tone, colSpan: 2, freeze: false })
      } else {
        segs.push({ label, tone, colSpan: 1, freeze: isFreeze })
      }
    }
  }
  return segs
}

function ConfigBlockCard({
  configKey,
  cfg,
  meta,
  matchers,
  autoExpandRaw,
  onOpenMirrorItem,
}: {
  configKey: string
  cfg: FlowAtlasConfigEntry
  meta?: { disposition?: "core" | "consolidate" | "retire"; target?: string; reason?: string; drift?: string } | undefined
  matchers?: string[] | undefined
  autoExpandRaw: boolean
  onOpenMirrorItem?: ((itemId: string) => void) | undefined
}) {
  const [copiedExcerpt, setCopiedExcerpt] = React.useState(false)
  const [copiedFull, setCopiedFull] = React.useState(false)
  const [rawOpen, setRawOpen] = React.useState(autoExpandRaw)

  const formattedFull = React.useMemo(() => formatConfigContent(cfg.content, cfg.format), [cfg.content, cfg.format])
  const excerpt = React.useMemo(
    () => extractMatrixConfigExcerpt(cfg.content, cfg.format, matchers),
    [cfg.content, cfg.format, matchers],
  )
  const disp = dispositionLabel(meta?.disposition)

  return (
    <div className="wm-cfg-block">
      <div className="wm-cfg-head">
        <div className="wm-cfg-head-l">
          {meta?.disposition ? <span className={`wm-badge ${disp.cls}`}>{disp.text}</span> : null}
          <span className="wm-cfg-key">{configKey}</span>
          <span style={{ fontSize: 11, opacity: 0.8 }}>{cfg.title}</span>
          {cfg.refItemId && onOpenMirrorItem ? (
            <button
              type="button"
              className="wm-th-link-btn"
              onClick={() => onOpenMirrorItem(cfg.refItemId!)}
              title="在蓝图配置字典中打开该配置"
            >
              打开字典 ↗
            </button>
          ) : null}
        </div>
        <span style={{ fontSize: 10.5, opacity: 0.72, fontFamily: "var(--font-mono, monospace)" }}>
          {configSizeSummary(cfg)}
        </span>
      </div>

      <div className="wm-cfg-body">
        {cfg.note || meta?.reason || meta?.drift ? (
          <div style={{ fontSize: 11.5, lineHeight: 1.5, color: "var(--muted-foreground)" }}>
            {cfg.note ? (
              <span>
                <strong style={{ color: "var(--foreground)" }}>作用：</strong>
                {cfg.note}
              </span>
            ) : null}
            {meta?.reason ? (
              <span>
                {cfg.note ? " ｜ " : ""}
                <strong style={{ color: "var(--foreground)" }}>重构：</strong>
                {meta.reason}
              </span>
            ) : null}
            {meta?.drift ? (
              <div style={{ color: "#dc2626", marginTop: 2, fontWeight: 600 }}>⚠ {meta.drift}</div>
            ) : null}
          </div>
        ) : null}

        {excerpt ? (
          <div className="wm-excerpt-box">
            <div className="wm-excerpt-bar">
              <span>🎯 本行命中配置片段 — {excerpt.summary}</span>
              <button
                type="button"
                className="wm-btn"
                style={{ height: 20, fontSize: 10, background: "#047857", color: "#ecfdf5", borderColor: "#10b981" }}
                onClick={() => {
                  copyText(excerpt.excerpt)
                  setCopiedExcerpt(true)
                  window.setTimeout(() => setCopiedExcerpt(false), 1200)
                }}
              >
                {copiedExcerpt ? "已复制 ✓" : "复制片段"}
              </button>
            </div>
            <pre className="wm-excerpt-pre">{excerpt.excerpt}</pre>
          </div>
        ) : null}

        <details
          className="wm-raw-fold"
          open={rawOpen}
          onToggle={(e) => setRawOpen((e.currentTarget as HTMLDetailsElement).open)}
        >
          <summary>
            <span>📄 查看完整配置原文（{configSizeSummary(cfg)}）</span>
            <span style={{ fontSize: 10.5, color: "var(--muted-foreground)" }}>
              {cfg.source || "点击展开 / 复制"}
            </span>
          </summary>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              padding: "5px 10px",
              borderBottom: "1px solid var(--wm-border)",
              fontSize: 10.5,
              color: "var(--muted-foreground)",
            }}
          >
            <span>{cfg.source || configKey}{cfg.verifiedAt ? ` · 核验 ${cfg.verifiedAt}` : ""}</span>
            <button
              type="button"
              className="wm-btn"
              style={{ height: 20, fontSize: 10 }}
              onClick={() => {
                copyText(formattedFull)
                setCopiedFull(true)
                window.setTimeout(() => setCopiedFull(false), 1200)
              }}
            >
              {copiedFull ? "已复制 ✓" : "复制全文"}
            </button>
          </div>
          <pre className="wm-raw-pre">{rawOpen ? formattedFull || "(空)" : ""}</pre>
        </details>
      </div>
    </div>
  )
}

export function WideMatrixViewer({
  spec,
  onOpenMirrorItem,
  onDrillDownFlow,
}: WideMatrixViewerProps) {
  const matrix = spec.matrix
  const configs = React.useMemo(() => spec.configs ?? {}, [spec.configs])
  const configKeysAll = React.useMemo(() => Object.keys(configs), [configs])
  const concepts = React.useMemo(() => spec.concepts ?? [], [spec.concepts])

  const availableTabs = React.useMemo(() => {
    const tabs: Array<{ id: MatrixTabId; label: string; count: number }> = []
    if (matrix && matrix.columns.length > 0) {
      tabs.push({ id: "flow", label: "逻辑宽表 · 从左到右", count: matrix.rows.length })
    }
    if (matrix?.steps && matrix.steps.length > 0) {
      tabs.push({ id: "steps", label: "环节总表", count: matrix.steps.length })
    }
    if (matrix?.linkage && matrix.linkage.columns.length > 0) {
      const totalItems = matrix.linkage.columns.reduce((acc, c) => acc + c.items.length, 0)
      tabs.push({ id: "linkage", label: "极简联动表", count: totalItems })
    }
    if (configKeysAll.length > 0) {
      tabs.push({ id: "configs", label: "附表 · 配置与原文", count: configKeysAll.length })
    }
    const enumTotal =
      (matrix?.enumGroups?.reduce((acc, g) => acc + g.rows.length, 0) ?? 0) + concepts.length
    if (enumTotal > 0) {
      tabs.push({ id: "enums", label: "附表 · 枚举与ID字典", count: enumTotal })
    }
    const gov = matrix?.governance
    if (
      gov &&
      ((gov.driftNotes?.length ?? 0) > 0 ||
        (gov.couplingClusters?.length ?? 0) > 0 ||
        (gov.playbooks?.length ?? 0) > 0 ||
        Boolean(gov.refactorSummary))
    ) {
      const govCount =
        (gov.driftNotes?.length ?? 0) +
        (gov.couplingClusters?.length ?? 0) +
        (gov.playbooks?.length ?? 0)
      tabs.push({ id: "governance", label: "治理 · 漂移/SOP/重构", count: govCount })
    }
    return tabs
  }, [matrix, configKeysAll.length, concepts.length])

  const defaultTabId: MatrixTabId = React.useMemo(() => {
    const preferred = matrix?.defaultTab
    if (preferred && availableTabs.some((t) => t.id === preferred)) return preferred
    return availableTabs[0]?.id ?? "flow"
  }, [matrix?.defaultTab, availableTabs])

  const [selectedTab, setSelectedTab] = React.useState<MatrixTabId | null>(null)
  const activeTab: MatrixTabId =
    selectedTab && availableTabs.some((t) => t.id === selectedTab) ? selectedTab : defaultTabId

  const [tabFilterState, setTabFilterState] = React.useState<{
    tab: MatrixTabId
    group: string
    query: string
  }>({ tab: defaultTabId, group: "all", query: "" })
  const groupFilter = tabFilterState.tab === activeTab ? tabFilterState.group : "all"
  const searchQuery = tabFilterState.tab === activeTab ? tabFilterState.query : ""
  const setGroupFilter = (group: string) =>
    setTabFilterState((prev) => ({
      tab: activeTab,
      group,
      query: prev.tab === activeTab ? prev.query : "",
    }))
  const setSearchQuery = (query: string) =>
    setTabFilterState((prev) => ({
      tab: activeTab,
      group: prev.tab === activeTab ? prev.group : "all",
      query,
    }))

  const [selectedCell, setSelectedCell] = React.useState<{ ref: string; val: string }>({
    ref: "A1",
    val: matrix?.columns[0] ? `${matrix.columns[0].num ?? ""} ${matrix.columns[0].title} (${matrix.columns[0].entity})`.trim() : spec.meta.title,
  })
  const [copiedTsv, setCopiedTsv] = React.useState(false)
  const [modal, setModal] = React.useState<ActiveModal | null>(null)
  const [modalFilter, setModalFilter] = React.useState("")
  const [modalDispFilter, setModalDispFilter] = React.useState<"all" | "core" | "consolidate" | "retire">("all")

  // Linkage tab focus state
  const [linkageFocusId, setLinkageFocusId] = React.useState<string | null>(null)
  const [linkageOnlyHits, setLinkageOnlyHits] = React.useState<boolean>(true)

  React.useEffect(() => {
    if (!modal) return
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") setModal(null)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [modal])

  const openModal = (next: ActiveModal) => {
    setModalFilter("")
    setModalDispFilter("all")
    setModal(next)
  }

  const bridgeByAfterCol = React.useMemo(() => {
    const map = new Map<number, WideMatrixBridge>()
    for (const br of matrix?.bridges ?? []) {
      if (!map.has(br.afterCol)) map.set(br.afterCol, br)
    }
    return map
  }, [matrix?.bridges])

  const enumGroups = matrix?.enumGroups
  const enumGroupById = React.useMemo(() => {
    const map = new Map<string, WideMatrixEnumGroup>()
    for (const eg of enumGroups ?? []) map.set(eg.id, eg)
    return map
  }, [enumGroups])

  const linkage = matrix?.linkage
  const linkageHighlight = React.useMemo(() => {
    if (!linkage || !linkageFocusId) return null
    return computeLinkageHighlight(linkage, linkageFocusId)
  }, [linkage, linkageFocusId])

  // Enums Tab rows
  const flatEnumRows = React.useMemo(() => {
    const rows: Array<{ group: string; cells: string[] }> = []
    for (const eg of enumGroups ?? []) {
      const grp = eg.step || eg.title
      for (const r of eg.rows) {
        rows.push({
          group: grp,
          cells: [eg.step || "-", eg.title, r[0] ?? "", r[1] ?? "", r[2] ?? "", r.slice(3).join(" · ") || "-"],
        })
      }
    }
    for (const c of concepts) {
      if (c.values && c.values.length > 0) {
        for (const v of c.values) {
          rows.push({
            group: c.name,
            cells: [c.cat, c.name, v[0] ?? "", v[1] ?? "", v[2] ?? "", c.plain ?? c.desc ?? "-"],
          })
        }
      } else {
        rows.push({
          group: `概念 · ${c.cat}`,
          cells: [c.cat, c.name, c.alias || "-", c.source || "-", c.plain || c.desc || "-", c.why || "-"],
        })
      }
    }
    return rows
  }, [enumGroups, concepts])

  if (!matrix || matrix.columns.length === 0) {
    return (
      <div className="wm-root" style={{ alignItems: "center", justifyContent: "center", padding: 32 }}>
        <div style={{ color: "var(--muted-foreground)" }}>宽表矩阵 Spec 缺少有效的 matrix.columns[] 定义</div>
      </div>
    )
  }

  const q = searchQuery.trim().toLowerCase()
  const columns = matrix.columns
  const mergeCols = new Set(matrix.mergeCols ?? [0])
  const mergeBridges = new Set(matrix.mergeBridges ?? [])
  const govConfigMeta = matrix.governance?.configMeta ?? {}

  // Flow Tab filtering & vertical rowspan merge calculation
  const flowGroups = ["all", ...new Set(matrix.rows.map((r) => r.group))]
  const filteredFlowRows = matrix.rows.filter((r) => {
    if (groupFilter !== "all" && r.group !== groupFilter) return false
    if (!q) return true
    return (
      r.group.toLowerCase().includes(q) ||
      r.cells.some((c) => cleanPoolTokens(c, r.pools).toLowerCase().includes(q))
    )
  })

  const flowSpanMap = new Map<number, number>()
  const flowSkipRows = new Set<number>()
  {
    let i = 0
    while (i < filteredFlowRows.length) {
      const mk = filteredFlowRows[i]!.mergeKey
      if (!mk) {
        i += 1
        continue
      }
      let j = i + 1
      while (j < filteredFlowRows.length && filteredFlowRows[j]!.mergeKey === mk) j += 1
      if (j - i > 1) {
        flowSpanMap.set(i, j - i)
        for (let k = i + 1; k < j; k += 1) flowSkipRows.add(k)
      }
      i = j
    }
  }

  // Steps Tab filtering
  const allSteps = matrix.steps ?? []
  const stepGroups = ["all", ...new Set(allSteps.map((s) => s.phase))]
  const filteredSteps = allSteps.filter((st) => {
    if (groupFilter !== "all" && st.phase !== groupFilter) return false
    if (!q) return true
    const hay = [st.phase, st.step, st.entities, st.vars ?? "", st.coupling ?? "", st.sop ?? "", st.refactor ?? "", ...st.configKeys]
      .join(" ")
      .toLowerCase()
    return hay.includes(q)
  })

  // Configs Tab filtering
  const configDispGroups = ["all", "core", "consolidate", "retire"] as const
  const filteredConfigKeys = configKeysAll.filter((ck) => {
    const meta = govConfigMeta[ck]
    if (groupFilter !== "all" && meta?.disposition !== groupFilter) return false
    if (!q) return true
    const cfg = configs[ck]!
    const hay = [ck, cfg.title, cfg.source, cfg.note ?? "", meta?.cluster ?? "", meta?.drift ?? "", meta?.reason ?? ""]
      .join(" ")
      .toLowerCase()
    return hay.includes(q)
  })

  const enumGroupsList = ["all", ...new Set(flatEnumRows.map((r) => r.group))]
  const filteredEnumRows = flatEnumRows.filter((r) => {
    if (groupFilter !== "all" && r.group !== groupFilter) return false
    if (!q) return true
    return r.group.toLowerCase().includes(q) || r.cells.some((c) => c.toLowerCase().includes(q))
  })

  const handleCopyTsv = () => {
    let lines: string[] = []
    if (activeTab === "flow") {
      lines = [
        columns.map((c) => `${c.num ?? ""} ${c.title} (${c.entity})`.trim()).join("\t"),
        ...filteredFlowRows.map((r) =>
          r.cells.map((c) => cleanPoolTokens(c, r.pools).replace(/\t|\r?\n/g, " / ")).join("\t"),
        ),
      ]
    } else if (activeTab === "steps") {
      lines = [
        ["环节", "核心实体", "关键变量/ID", "模板/枚举", "生效配置", "配置耦合点", "上新/下线要点", "重构判定"].join("\t"),
        ...filteredSteps.map((s) =>
          [
            `${s.phase} · ${s.step}`,
            s.entities,
            s.vars ?? "-",
            s.enumRefs.map((e) => e.label).join(" · ") || "-",
            s.configKeys.join(" · ") || "-",
            s.coupling ?? "-",
            s.sop ?? "-",
            s.refactor ?? "-",
          ]
            .map((v) => v.replace(/\t|\r?\n/g, " "))
            .join("\t"),
        ),
      ]
    } else if (activeTab === "configs") {
      lines = [
        ["配置Key", "名称", "存储位置", "耦合簇", "现网漂移", "重构处置"].join("\t"),
        ...filteredConfigKeys.map((ck) => {
          const cfg = configs[ck]!
          const m = govConfigMeta[ck]
          return [ck, cfg.title, cfg.source, m?.cluster ?? "-", m?.drift ?? "-", m?.reason ?? "-"]
            .map((v) => v.replace(/\t|\r?\n/g, " "))
            .join("\t")
        }),
      ]
    } else if (activeTab === "enums") {
      lines = [
        ["归属环节/类别", "枚举体系/概念", "值/别名", "名称/来源", "说明", "备注"].join("\t"),
        ...filteredEnumRows.map((r) => r.cells.map((v) => v.replace(/\t|\r?\n/g, " ")).join("\t")),
      ]
    }
    if (lines.length > 0) {
      copyText(lines.join("\n"))
      setCopiedTsv(true)
      window.setTimeout(() => setCopiedTsv(false), 1500)
    }
  }

  const renderCellWithPools = (text: string, row: WideMatrixRow) => {
    const lines = text.split("\n")
    return lines.map((line, li) => (
      <React.Fragment key={li}>
        {li > 0 ? <br /> : null}
        {parsePoolTokens(line).map((seg, si) => {
          if (seg.kind === "text") return <React.Fragment key={si}>{seg.text}</React.Fragment>
          const pool: WideMatrixPool | undefined = row.pools?.[seg.poolId]
          if (!pool) return <React.Fragment key={si}>{seg.poolId}</React.Fragment>
          return (
            <button
              key={si}
              type="button"
              className="wm-pool-chip"
              onClick={(ev) => {
                ev.stopPropagation()
                openModal({
                  kind: "pool",
                  title: pool.title,
                  subtitle: `所属行：${cleanPoolTokens(row.cells[0] ?? "", row.pools).replace(/\n/g, " · ")} ｜ 共 ${pool.rows.length} 条记录`,
                  headers: pool.headers,
                  rows: pool.rows,
                })
              }}
              title={`点击查看 ${pool.title}（共 ${pool.rows.length} 条明细）`}
            >
              {pool.label} ↗
            </button>
          )
        })}
      </React.Fragment>
    ))
  }

  // Build Excel grid letter list for Flow tab
  const flowBridgeAfterSet = new Set(bridgeByAfterCol.keys())
  const flowTotalGridCols = columns.length + flowBridgeAfterSet.size
  const flowLetters = Array.from({ length: flowTotalGridCols }, (_, i) => excelColLetter(i))
  const flowPhaseSegs = phaseBannerSegments(columns, flowBridgeAfterSet)

  const currentCountLabel =
    activeTab === "flow"
      ? `${filteredFlowRows.length} / ${matrix.rows.length} 行`
      : activeTab === "steps"
        ? `${filteredSteps.length} / ${allSteps.length} 环节`
        : activeTab === "configs"
          ? `${filteredConfigKeys.length} / ${configKeysAll.length} 配置`
          : activeTab === "enums"
            ? `${filteredEnumRows.length} / ${flatEnumRows.length} 条`
            : activeTab === "governance"
              ? `${(matrix.governance?.driftNotes?.length ?? 0) + (matrix.governance?.couplingClusters?.length ?? 0) + (matrix.governance?.playbooks?.length ?? 0)} 项治理`
              : `${matrix.linkage?.columns.length ?? 0} 列`

  return (
    <div className="wm-root" data-testid="wide-matrix-viewer">
      {/* Top Formula & Action Bar */}
      <div className="wm-fxbar">
        <span className="wm-cell-ref" data-testid="wm-cell-ref">
          {selectedCell.ref}
        </span>
        <span className="wm-fx-label">fx</span>
        <div className="wm-fx-val" title={selectedCell.val}>
          {selectedCell.val}
        </div>
        <div className="wm-tools">
          {activeTab !== "linkage" && activeTab !== "governance" ? (
            <input
              type="text"
              className="wm-search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="筛选当前工作表关键词…"
              aria-label="筛选当前工作表关键词"
            />
          ) : null}
          {activeTab === "linkage" && linkageFocusId ? (
            <>
              <button
                type="button"
                className={`wm-btn ${linkageOnlyHits ? "active" : ""}`}
                onClick={() => setLinkageOnlyHits((v) => !v)}
              >
                仅看命中
              </button>
              <button type="button" className="wm-btn" onClick={() => setLinkageFocusId(null)}>
                清除聚焦
              </button>
            </>
          ) : null}
          <span className="wm-count">{currentCountLabel}</span>
          {configKeysAll.length > 0 ? (
            <button
              type="button"
              className="wm-btn amber"
              data-testid="wm-all-configs-btn"
              onClick={() =>
                openModal({
                  kind: "configs",
                  title: `全量生产配置目录（${configKeysAll.length} 份）`,
                  subtitle: "支持关键词检索、按重构分级筛选与一键展开/复制完整原文",
                  configKeys: configKeysAll,
                })
              }
            >
              ⚙ 全量配置 {configKeysAll.length}
            </button>
          ) : null}
          {activeTab !== "linkage" && activeTab !== "governance" ? (
            <button type="button" className="wm-btn" onClick={handleCopyTsv}>
              {copiedTsv ? "已复制 TSV ✓" : "📋 复制 TSV"}
            </button>
          ) : null}
        </div>
      </div>

      {/* Group Filter Strip */}
      {activeTab === "flow" && flowGroups.length > 2 ? (
        <div className="wm-filter-strip">
          {flowGroups.map((g) => (
            <button
              key={g}
              type="button"
              className={`wm-pill ${groupFilter === g ? "active" : ""}`}
              data-wm-group={g}
              onClick={() => setGroupFilter(g)}
            >
              {g === "all" ? `全部 (${matrix.rows.length})` : `${g} (${matrix.rows.filter((r) => r.group === g).length})`}
            </button>
          ))}
        </div>
      ) : null}
      {activeTab === "steps" && stepGroups.length > 2 ? (
        <div className="wm-filter-strip">
          {stepGroups.map((g) => (
            <button
              key={g}
              type="button"
              className={`wm-pill ${groupFilter === g ? "active" : ""}`}
              onClick={() => setGroupFilter(g)}
            >
              {g === "all" ? `全部 (${allSteps.length})` : `${g} (${allSteps.filter((s) => s.phase === g).length})`}
            </button>
          ))}
        </div>
      ) : null}
      {activeTab === "configs" && Object.keys(govConfigMeta).length > 0 ? (
        <div className="wm-filter-strip">
          {configDispGroups.map((g) => {
            const label =
              g === "all"
                ? `全部 (${configKeysAll.length})`
                : `${dispositionLabel(g).text} (${configKeysAll.filter((k) => govConfigMeta[k]?.disposition === g).length})`
            return (
              <button
                key={g}
                type="button"
                className={`wm-pill ${groupFilter === g ? "active" : ""}`}
                onClick={() => setGroupFilter(g)}
              >
                {label}
              </button>
            )
          })}
        </div>
      ) : null}
      {activeTab === "enums" && enumGroupsList.length > 2 ? (
        <div className="wm-filter-strip">
          {enumGroupsList.slice(0, 14).map((g) => (
            <button
              key={g}
              type="button"
              className={`wm-pill ${groupFilter === g ? "active" : ""}`}
              onClick={() => setGroupFilter(g)}
            >
              {g === "all" ? `全部 (${flatEnumRows.length})` : `${g} (${flatEnumRows.filter((r) => r.group === g).length})`}
            </button>
          ))}
        </div>
      ) : null}

      {/* Main Scroll Viewport */}
      <div className="wm-scroll" data-testid="wm-scroll">
        {/* TAB 1: Left-to-Right Logical Wide Table */}
        {activeTab === "flow" ? (
          <table className="wm-tbl wm-flow-tbl" data-testid="wm-flow-table">
            <thead>
              <tr className="wm-phase-row">
                <th className="wm-corner" />
                {flowPhaseSegs.map((seg, i) => (
                  <th
                    key={i}
                    colSpan={seg.colSpan}
                    className={`tone-${seg.tone} ${seg.freeze ? "wm-freeze-col" : ""}`}
                  >
                    {seg.label}
                  </th>
                ))}
              </tr>
              <tr className="wm-letters">
                <th className="wm-corner" />
                {flowLetters.map((l, idx) => (
                  <th key={l} className={idx === 0 && columns[0]?.freeze !== false ? "wm-freeze-col" : ""}>
                    {l}
                  </th>
                ))}
              </tr>
              <tr className="wm-headers">
                <th className="wm-corner">1</th>
                {(() => {
                  const ths: React.ReactNode[] = []
                  let gi = 0
                  for (let c = 0; c < columns.length; c += 1) {
                    const col = columns[c]!
                    const isFreeze = c === 0 && col.freeze !== false
                    const ref = `${flowLetters[gi]}1`
                    const w = col.width ?? 168
                    const colCfgs = (col.configKeys ?? []).filter((ck) => Boolean(configs[ck]))
                    const cellText = `${col.num ?? ""} ${col.title} · ${col.entity}${col.sub ? ` (${col.sub})` : ""}`.trim()
                    ths.push(
                      <th
                        key={`col-${col.id}`}
                        className={`${isFreeze ? "wm-freeze-col" : ""} ${selectedCell.ref === ref ? "wm-selected" : ""}`}
                        style={{ width: w, minWidth: w }}
                        onClick={() => setSelectedCell({ ref, val: cellText })}
                      >
                        <div className="wm-ent-th-top">
                          <span>
                            {col.num ? `${col.num} ` : ""}
                            {col.title}
                          </span>
                          {colCfgs.length > 0 ? (
                            <button
                              type="button"
                              className="wm-th-cfg-btn"
                              data-testid={`wm-col-cfg-${col.id}`}
                              onClick={(ev) => {
                                ev.stopPropagation()
                                openModal({
                                  kind: "configs",
                                  title: `⚙ ${col.num ?? ""} ${col.title} · 关联配置（${colCfgs.length} 份）`.trim(),
                                  subtitle: `${col.entity} 阶段入口配置与原文`,
                                  configKeys: colCfgs,
                                })
                              }}
                              title={`查看本列 ${colCfgs.length} 份配置原文`}
                            >
                              ⚙ {colCfgs.length === 1 ? colCfgs[0] : `${colCfgs.length}配置`}
                            </button>
                          ) : null}
                        </div>
                        <div className="wm-ent-th-sub">
                          <span>{col.entity}</span>
                          {col.refItemId && onOpenMirrorItem ? (
                            <button
                              type="button"
                              className="wm-th-link-btn"
                              onClick={(ev) => {
                                ev.stopPropagation()
                                onOpenMirrorItem(col.refItemId!)
                              }}
                              title="跳转到蓝图实体字典"
                            >
                              ↗
                            </button>
                          ) : null}
                          {col.drillDownFlowId && onDrillDownFlow ? (
                            <button
                              type="button"
                              className="wm-th-link-btn"
                              onClick={(ev) => {
                                ev.stopPropagation()
                                onDrillDownFlow(col.drillDownFlowId!)
                              }}
                              title="下钻子流程"
                            >
                              ↳
                            </button>
                          ) : null}
                        </div>
                      </th>,
                    )
                    gi += 1

                    const br = bridgeByAfterCol.get(c)
                    if (br) {
                      ths.push(
                        <th
                          key={`br-${br.id}`}
                          className="wm-bridge-th"
                          title={`点击查看【${br.hopTag ?? ""} ${br.title}】通用转换规则与配置原文`}
                        >
                          <button
                            type="button"
                            className="wm-bridge-head-btn"
                            data-wm-bridge-head={br.id}
                            onClick={() => openModal({ kind: "bridge", bridge: br })}
                          >
                            <span className="br-ico">⇄</span>
                            <span className="br-code">{br.short}</span>
                          </button>
                        </th>,
                      )
                      gi += 1
                    }
                  }
                  return ths
                })()}
              </tr>
            </thead>
            <tbody>
              {filteredFlowRows.length === 0 ? (
                <tr>
                  <td className="wm-rownum">-</td>
                  <td colSpan={flowTotalGridCols} style={{ textAlign: "center", padding: 24, color: "var(--muted-foreground)" }}>
                    无匹配行
                  </td>
                </tr>
              ) : (
                filteredFlowRows.map((row, rIdx) => {
                  const excelRow = rIdx + 2
                  const tds: React.ReactNode[] = []
                  let gi = 0
                  for (let c = 0; c < columns.length; c += 1) {
                    const col = columns[c]!
                    const val = row.cells[c] ?? ""
                    const cleanVal = cleanPoolTokens(val, row.pools)
                    const ref = `${flowLetters[gi]}${excelRow}`
                    const isMergeable = mergeCols.has(c)
                    if (!(isMergeable && flowSkipRows.has(rIdx))) {
                      const rs = isMergeable ? flowSpanMap.get(rIdx) : undefined
                      const isFreeze = c === 0 && col.freeze !== false
                      const cls = [
                        isFreeze ? "wm-freeze-col wm-mat-cell" : "",
                        col.phaseTone === "teal" && !row.isDead ? "wm-pad-cell" : "",
                        row.isDead ? "wm-dead-cell" : "",
                        !row.isDead && cleanVal === "-" ? "wm-muted" : "",
                        !row.isDead && cleanVal.includes("⚠") ? "wm-warn" : "",
                        selectedCell.ref === ref ? "wm-selected" : "",
                      ]
                        .filter(Boolean)
                        .join(" ")
                      const w = col.width ?? 168
                      tds.push(
                        <td
                          key={`cell-${row.id}-${c}`}
                          rowSpan={rs}
                          className={cls}
                          style={{ width: w, minWidth: w }}
                          data-cell-ref={ref}
                          onClick={() => setSelectedCell({ ref, val: cleanVal })}
                        >
                          {renderCellWithPools(val, row)}
                        </td>,
                      )
                    }
                    gi += 1

                    const br = bridgeByAfterCol.get(c)
                    if (br) {
                      const isMergeableBr = mergeBridges.has(c)
                      if (!(isMergeableBr && flowSkipRows.has(rIdx))) {
                        const rs = isMergeableBr ? flowSpanMap.get(rIdx) : undefined
                        const hasNote = Boolean(row.bridgeNotes?.[br.id])
                        const isStopped = row.stopAfterBridge !== undefined && c > row.stopAfterBridge
                        let tdCls = "wm-bridge-td"
                        let inner: React.ReactNode
                        if (row.isDead) {
                          tdCls += " br-dead"
                          inner =
                            c === 0 ? (
                              <button
                                type="button"
                                className="wm-bridge-row-btn is-dead"
                                data-wm-bridge-row={`${br.id}:${row.id}`}
                                onClick={() => openModal({ kind: "bridge", bridge: br, row })}
                                title="点击查看此路径阻断原因"
                              >
                                ✕
                              </button>
                            ) : (
                              <span style={{ color: "var(--wm-dead-fg)", fontWeight: 700 }}>×</span>
                            )
                        } else if (isStopped) {
                          tdCls += " br-muted"
                          inner = <span style={{ color: "var(--muted-foreground)" }}>·</span>
                        } else {
                          inner = (
                            <button
                              type="button"
                              className={`wm-bridge-row-btn ${hasNote ? "has-note" : ""}`}
                              data-wm-bridge-row={`${br.id}:${row.id}`}
                              onClick={() => openModal({ kind: "bridge", bridge: br, row })}
                              title={`点击查看本行【${br.hopTag ?? ""} ${br.title}】转换规则与命中配置`}
                            >
                              ⇄
                              {hasNote ? <span className="wm-bridge-dot" /> : null}
                            </button>
                          )
                        }
                        tds.push(
                          <td key={`br-${row.id}-${br.id}`} rowSpan={rs} className={tdCls}>
                            {inner}
                          </td>,
                        )
                      }
                      gi += 1
                    }
                  }
                  return (
                    <tr key={row.id}>
                      <td className="wm-rownum">{excelRow}</td>
                      {tds}
                    </tr>
                  )
                })
              )}
            </tbody>
          </table>
        ) : null}

        {/* TAB 2: Step Dictionary Table */}
        {activeTab === "steps" ? (
          <table className="wm-tbl" data-testid="wm-steps-table">
            <thead>
              <tr className="wm-letters">
                <th className="wm-corner" />
                {["A", "B", "C", "D", "E", "F", "G", "H"].map((l) => (
                  <th key={l}>{l}</th>
                ))}
              </tr>
              <tr className="wm-headers">
                <th className="wm-corner">1</th>
                <th>环节</th>
                <th>核心实体 (输入→产出)</th>
                <th>关键变量 / ID</th>
                <th>模板 / 枚举 (可点击)</th>
                <th>生效配置 (可点击)</th>
                <th>配置耦合点</th>
                <th>上新 / 下线要点</th>
                <th>重构判定</th>
              </tr>
            </thead>
            <tbody>
              {filteredSteps.map((st: WideMatrixStep, idx) => {
                const rowNum = idx + 2
                const tone: WideMatrixTone = st.phaseTone ?? "indigo"
                return (
                  <tr key={st.id}>
                    <td className="wm-rownum">{rowNum}</td>
                    <td
                      className="wm-nowrap"
                      style={{ fontWeight: 700 }}
                      onClick={() => setSelectedCell({ ref: `A${rowNum}`, val: `${st.phase} · ${st.step}` })}
                    >
                      <span className={`wm-phase-pill tone-${tone}`}>{st.phase}</span>
                      {st.step}
                    </td>
                    <td onClick={() => setSelectedCell({ ref: `B${rowNum}`, val: st.entities })}>{st.entities}</td>
                    <td className="wm-mono" onClick={() => setSelectedCell({ ref: `C${rowNum}`, val: st.vars ?? "-" })}>
                      {st.vars || "-"}
                    </td>
                    <td>
                      {st.enumRefs.length === 0 ? (
                        <span className="wm-muted">-</span>
                      ) : (
                        <div className="wm-chip-wrap">
                          {st.enumRefs.map((er) => (
                            <button
                              key={er.id}
                              type="button"
                              className="wm-enum-chip"
                              onClick={() => {
                                const eg = enumGroupById.get(er.id)
                                if (!eg) return
                                openModal({
                                  kind: "pool",
                                  title: eg.title,
                                  subtitle: `所属环节：${st.step} ｜ 共 ${eg.rows.length} 条记录`,
                                  headers: eg.headers,
                                  rows: eg.rows,
                                })
                              }}
                            >
                              {er.label} ↗
                            </button>
                          ))}
                        </div>
                      )}
                    </td>
                    <td>
                      {st.configKeys.length === 0 ? (
                        <span className="wm-muted">无静态配置</span>
                      ) : (
                        <div className="wm-chip-wrap">
                          {st.configKeys.map((ck) => (
                            <button
                              key={ck}
                              type="button"
                              className="wm-cfg-chip"
                              onClick={() =>
                                openModal({
                                  kind: "configs",
                                  title: `⚙ ${ck}`,
                                  subtitle: configs[ck]?.title || ck,
                                  configKeys: [ck],
                                  initialExpandedKey: ck,
                                })
                              }
                            >
                              ⚙ {ck}
                            </button>
                          ))}
                          {st.configKeys.length >= 2 ? (
                            <button
                              type="button"
                              className="wm-cfg-chip all-btn"
                              onClick={() =>
                                openModal({
                                  kind: "configs",
                                  title: `⚙ ${st.step} · 生效配置（${st.configKeys.length} 份）`,
                                  subtitle: "点击展开或一键复制完整生产配置原文",
                                  configKeys: st.configKeys,
                                })
                              }
                            >
                              全部({st.configKeys.length})
                            </button>
                          ) : null}
                        </div>
                      )}
                    </td>
                    <td onClick={() => setSelectedCell({ ref: `F${rowNum}`, val: st.coupling ?? "-" })}>{st.coupling || "-"}</td>
                    <td onClick={() => setSelectedCell({ ref: `G${rowNum}`, val: st.sop ?? "-" })}>{st.sop || "-"}</td>
                    <td onClick={() => setSelectedCell({ ref: `H${rowNum}`, val: st.refactor ?? "-" })}>{st.refactor || "-"}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        ) : null}

        {/* TAB 3: Compact Cross-Column Linkage Table */}
        {activeTab === "linkage" && matrix.linkage ? (
          <table className="wm-link-tbl" data-testid="wm-linkage-table">
            <thead>
              <tr>
                {matrix.linkage.columns.map((lcol) => {
                  const w = lcol.width ?? 214
                  const colCfgs = (lcol.configKeys ?? []).filter((ck) => Boolean(configs[ck]))
                  return (
                    <th
                      key={lcol.id}
                      style={{
                        width: w,
                        minWidth: w,
                        borderTop: lcol.accent ? `3px solid ${lcol.accent}` : "3px solid var(--primary)",
                      }}
                    >
                      <div className="wm-ent-th-top">
                        <span>
                          {lcol.num ? `${lcol.num} ` : ""}
                          {lcol.entity}
                        </span>
                        {colCfgs.length > 0 ? (
                          <button
                            type="button"
                            className="wm-th-cfg-btn"
                            onClick={() =>
                              openModal({
                                kind: "configs",
                                title: `⚙ ${lcol.entity} · 本列配置（${colCfgs.length} 份）`,
                                subtitle: lcol.title,
                                configKeys: colCfgs,
                              })
                            }
                          >
                            ⚙ {colCfgs.length}
                          </button>
                        ) : null}
                      </div>
                      <div className="wm-ent-th-sub">
                        <span>{lcol.field || lcol.title}</span>
                        {lcol.refItemId && onOpenMirrorItem ? (
                          <button
                            type="button"
                            className="wm-th-link-btn"
                            onClick={() => onOpenMirrorItem(lcol.refItemId!)}
                          >
                            ↗
                          </button>
                        ) : null}
                      </div>
                    </th>
                  )
                })}
              </tr>
            </thead>
            <tbody>
              <tr>
                {matrix.linkage.columns.map((lcol) => {
                  const focusInThisCol = lcol.items.some((it) => it.id === linkageFocusId)
                  const visibleItems =
                    linkageHighlight && linkageOnlyHits && !focusInThisCol
                      ? lcol.items.filter((it) => linkageHighlight.roles.has(it.id))
                      : lcol.items
                  const list = visibleItems.length > 0 ? visibleItems : lcol.items
                  return (
                    <td key={lcol.id}>
                      <div className="wm-link-list">
                        {list.map((it) => {
                          const role = linkageHighlight?.roles.get(it.id)
                          const cls = linkageHighlight
                            ? role === "focus"
                              ? "is-focus"
                              : role === "primary"
                                ? "is-primary"
                                : role === "companion"
                                  ? "is-companion"
                                  : role === "global_req"
                                    ? "is-global"
                                    : "is-dim"
                            : ""
                          const itemCfgs = (it.configKeys ?? lcol.configKeys ?? []).filter((ck) => Boolean(configs[ck]))
                          return (
                            <div
                              key={it.id}
                              role="button"
                              tabIndex={0}
                              className={`wm-link-item ${cls}`}
                              data-wm-link-item={it.id}
                              onClick={() => setLinkageFocusId((prev) => (prev === it.id ? null : it.id))}
                              onKeyDown={(e) => {
                                if (e.key === "Enter" || e.key === " ") {
                                  e.preventDefault()
                                  setLinkageFocusId((prev) => (prev === it.id ? null : it.id))
                                }
                              }}
                              title={it.sub ? `${it.label} — ${it.sub}` : it.label}
                            >
                              <span style={{ overflowWrap: "anywhere" }}>{it.label}</span>
                              <span style={{ display: "inline-flex", alignItems: "center", gap: 3, flexShrink: 0 }}>
                                {role === "companion" ? <span className="wm-link-tag">协</span> : null}
                                {role === "global_req" ? <span className="wm-link-tag">必</span> : null}
                                {itemCfgs.length > 0 ? (
                                  <button
                                    type="button"
                                    className="wm-th-cfg-btn"
                                    style={{ padding: "0 4px" }}
                                    onClick={(ev) => {
                                      ev.stopPropagation()
                                      const matchers: Record<string, string[]> = {}
                                      if (it.matchTokens?.length) {
                                        for (const ck of itemCfgs) matchers[ck] = it.matchTokens
                                      }
                                      openModal({
                                        kind: "configs",
                                        title: `⚡ ${it.label} · 关联配置（${itemCfgs.length} 份）`,
                                        subtitle: `${lcol.entity} — 命中配置片段与原文`,
                                        configKeys: itemCfgs,
                                        matchers,
                                      })
                                    }}
                                    title="查看关联配置片段与原文"
                                  >
                                    {role ? "⚡" : "⚙"}
                                  </button>
                                ) : null}
                              </span>
                            </div>
                          )
                        })}
                      </div>
                    </td>
                  )
                })}
              </tr>
            </tbody>
            <tfoot>
              <tr>
                {matrix.linkage.columns.map((lcol) => {
                  const colCfgs = (lcol.configKeys ?? []).filter((ck) => Boolean(configs[ck]))
                  return (
                    <td key={lcol.id}>
                      <div className="wm-chip-wrap">
                        {colCfgs.map((ck) => (
                          <button
                            key={ck}
                            type="button"
                            className="wm-cfg-chip"
                            style={
                              linkageHighlight && !linkageHighlight.hitConfigKeys.has(ck)
                                ? { opacity: 0.3 }
                                : undefined
                            }
                            onClick={() =>
                              openModal({
                                kind: "configs",
                                title: `⚙ ${ck}`,
                                subtitle: configs[ck]?.title || ck,
                                configKeys: [ck],
                                initialExpandedKey: ck,
                              })
                            }
                          >
                            ⚙ {ck} 📄
                          </button>
                        ))}
                      </div>
                    </td>
                  )
                })}
              </tr>
            </tfoot>
          </table>
        ) : null}

        {/* TAB 4: All Configs Catalog Sheet */}
        {activeTab === "configs" ? (
          <table className="wm-tbl" data-testid="wm-configs-table">
            <thead>
              <tr className="wm-letters">
                <th className="wm-corner" />
                {["A", "B", "C", "D", "E", "F", "G"].map((l) => (
                  <th key={l}>{l}</th>
                ))}
              </tr>
              <tr className="wm-headers">
                <th className="wm-corner">1</th>
                <th>所属环节</th>
                <th>配置 Key</th>
                <th>作用与规模</th>
                <th>存储位置</th>
                <th>耦合簇 / 漂移诊断</th>
                <th>重构处置</th>
                <th>原文</th>
              </tr>
            </thead>
            <tbody>
              {filteredConfigKeys.map((ck, idx) => {
                const cfg = configs[ck]!
                const meta = govConfigMeta[ck]
                const disp = dispositionLabel(meta?.disposition)
                const rowNum = idx + 2
                return (
                  <tr key={ck}>
                    <td className="wm-rownum">{rowNum}</td>
                    <td className="wm-nowrap">{meta?.step || "-"}</td>
                    <td className="wm-mono" style={{ fontWeight: 700 }} onClick={() => setSelectedCell({ ref: `B${rowNum}`, val: ck })}>
                      {ck}
                      {cfg.refItemId && onOpenMirrorItem ? (
                        <button
                          type="button"
                          className="wm-th-link-btn"
                          style={{ marginLeft: 4 }}
                          onClick={(ev) => {
                            ev.stopPropagation()
                            onOpenMirrorItem(cfg.refItemId!)
                          }}
                          title="打开蓝图配置字典"
                        >
                          ↗
                        </button>
                      ) : null}
                    </td>
                    <td>
                      <div style={{ fontWeight: 600 }}>{cfg.title}</div>
                      <div style={{ fontSize: 10.5, color: "var(--muted-foreground)" }}>
                        {configSizeSummary(cfg)}{cfg.note ? ` · ${cfg.note}` : ""}
                      </div>
                    </td>
                    <td className="wm-mono">{cfg.source || "-"}</td>
                    <td className={meta?.drift ? "wm-err" : ""}>
                      {meta?.cluster ? <div>{meta.cluster}</div> : null}
                      <div>{meta?.drift || "正常（无跨表漂移）"}</div>
                    </td>
                    <td>
                      {meta?.disposition ? <span className={`wm-badge ${disp.cls}`} style={{ marginRight: 5 }}>{disp.text}</span> : null}
                      {meta?.target ? <strong>{meta.target}</strong> : null}
                      {meta?.reason ? <div style={{ fontSize: 10.5, color: "var(--muted-foreground)" }}>{meta.reason}</div> : null}
                    </td>
                    <td className="wm-nowrap">
                      <button
                        type="button"
                        className="wm-cfg-chip"
                        onClick={() =>
                          openModal({
                            kind: "configs",
                            title: `⚙ ${ck}`,
                            subtitle: cfg.title,
                            configKeys: [ck],
                            initialExpandedKey: ck,
                          })
                        }
                      >
                        📄 原文
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        ) : null}

        {/* TAB 5: Enums & IDs Dictionary Sheet */}
        {activeTab === "enums" ? (
          <table className="wm-tbl" data-testid="wm-enums-table">
            <thead>
              <tr className="wm-letters">
                <th className="wm-corner" />
                {["A", "B", "C", "D", "E", "F"].map((l) => (
                  <th key={l}>{l}</th>
                ))}
              </tr>
              <tr className="wm-headers">
                <th className="wm-corner">1</th>
                <th>所属环节 / 类别</th>
                <th>枚举体系 / 概念</th>
                <th>枚举值 / 别名</th>
                <th>名称 / 来源</th>
                <th>语义说明</th>
                <th>备注 / 映射</th>
              </tr>
            </thead>
            <tbody>
              {filteredEnumRows.map((r, idx) => {
                const rowNum = idx + 2
                return (
                  <tr key={idx}>
                    <td className="wm-rownum">{rowNum}</td>
                    {r.cells.map((val, ci) => (
                      <td
                        key={ci}
                        className={ci === 2 ? "wm-mono" : val.includes("⚠") || val.includes("🔴") ? "wm-err" : ""}
                        onClick={() => setSelectedCell({ ref: `${excelColLetter(ci)}${rowNum}`, val })}
                      >
                        {val}
                      </td>
                    ))}
                  </tr>
                )
              })}
            </tbody>
          </table>
        ) : null}

        {/* TAB 6: Governance (Drift / Coupling / Playbooks / Refactor) */}
        {activeTab === "governance" && matrix.governance ? (
          <div className="wm-gov-grid" data-testid="wm-governance-view">
            {matrix.governance.driftNotes && matrix.governance.driftNotes.length > 0 ? (
              <div className="wm-gov-card">
                <div className="wm-gov-title">
                  <span>⚠ 跨配置漂移与僵尸诊断</span>
                  <span className="wm-badge retire">{matrix.governance.driftNotes.length} 项</span>
                </div>
                {matrix.governance.driftNotes.map((d, i) => (
                  <div key={i} className="wm-gov-item">
                    <div className={d.severity === "error" ? "wm-gov-err" : "wm-gov-warn"} style={{ fontWeight: 700 }}>
                      {d.title}
                    </div>
                    <div style={{ marginTop: 3 }}>{d.detail}</div>
                  </div>
                ))}
              </div>
            ) : null}

            {matrix.governance.couplingClusters && matrix.governance.couplingClusters.length > 0 ? (
              <div className="wm-gov-card">
                <div className="wm-gov-title">
                  <span>🔗 隐式配置耦合簇</span>
                  <span className="wm-badge consolidate">{matrix.governance.couplingClusters.length} 簇</span>
                </div>
                {matrix.governance.couplingClusters.map((cl) => (
                  <div key={cl.id} className="wm-gov-item">
                    <div style={{ fontWeight: 700 }}>
                      {cl.severity ? `[${cl.severity}] ` : ""}
                      {cl.title}
                    </div>
                    <div style={{ marginTop: 3 }}>痛点：{cl.pain}</div>
                    <div className="wm-gov-ok" style={{ marginTop: 2, fontWeight: 600 }}>收敛目标：{cl.target}</div>
                    {cl.configKeys.length > 0 ? (
                      <div className="wm-chip-wrap" style={{ marginTop: 5 }}>
                        {cl.configKeys
                          .filter((ck) => Boolean(configs[ck]))
                          .map((ck) => (
                            <button
                              key={ck}
                              type="button"
                              className="wm-cfg-chip"
                              onClick={() =>
                                openModal({
                                  kind: "configs",
                                  title: `⚙ ${ck}`,
                                  subtitle: configs[ck]?.title || ck,
                                  configKeys: [ck],
                                  initialExpandedKey: ck,
                                })
                              }
                            >
                              ⚙ {ck}
                            </button>
                          ))}
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : null}

            {matrix.governance.playbooks && matrix.governance.playbooks.length > 0 ? (
              <div className="wm-gov-card">
                <div className="wm-gov-title">
                  <span>🧭 上新 / 下线标准 SOP</span>
                  <span className="wm-badge neutral">{matrix.governance.playbooks.length} 套</span>
                </div>
                {matrix.governance.playbooks.map((pb) => (
                  <div key={pb.id} className="wm-gov-item">
                    <div style={{ fontWeight: 700, marginBottom: 4 }}>{pb.title}</div>
                    {pb.steps.map((st, idx) => (
                      <div key={idx} style={{ marginTop: 3 }}>
                        <strong>{st.step}</strong>：{st.action}
                        {st.pitfall ? <span className="wm-gov-err">（避坑：{st.pitfall}）</span> : null}
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            ) : null}

            {matrix.governance.refactorSummary ? (
              <div className="wm-gov-card">
                <div className="wm-gov-title">
                  <span>✂ 重构精简蓝图</span>
                  <span className="wm-badge core">
                    {matrix.governance.refactorSummary.before} → {matrix.governance.refactorSummary.after}
                  </span>
                </div>
                {matrix.governance.refactorSummary.coreDomains.map((dom, i) => (
                  <div key={i} className="wm-gov-item">
                    <div className="wm-gov-ok" style={{ fontWeight: 700 }}>{dom.name}</div>
                    <div style={{ marginTop: 2 }}>{dom.desc}</div>
                  </div>
                ))}
                {matrix.governance.refactorSummary.quickWins.length > 0 ? (
                  <div className="wm-gov-item">
                    <div style={{ fontWeight: 700, marginBottom: 3 }}>立即可落 Quick Wins</div>
                    <ul style={{ margin: "0 0 0 16px", padding: 0 }}>
                      {matrix.governance.refactorSummary.quickWins.map((qw, i) => (
                        <li key={i}>{qw}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* Excel-style Bottom Sheet Bar */}
      <div className="wm-tabbar">
        <div className="wm-tabs-left">
          {availableTabs.map((t) => (
            <button
              key={t.id}
              type="button"
              className={`wm-tab-btn ${activeTab === t.id ? "active" : ""}`}
              data-wm-tab={t.id}
              onClick={() => {
                if (t.id === activeTab) return
                setSelectedTab(t.id)
                setTabFilterState({ tab: t.id, group: "all", query: "" })
              }}
            >
              <span>{t.label}</span>
              <span className="wm-tab-cnt">{t.count}</span>
            </button>
          ))}
        </div>
        <div className="wm-tabbar-hint">
          {activeTab === "flow"
            ? "逻辑宽表（左→右拉通，冻结首列） · 点列间 ⇄ 图标查看转换规则与命中配置原文 · 蓝点 ⇄ 含本行特例"
            : activeTab === "linkage"
              ? "点击任意枚举触发跨列精准高亮（实线=直接上下游，虚线=搭档协同/全局必配） · 点 ⚡ 看命中配置"
              : "点击单元格在顶部 fx 栏查看全文 · 支持复制 TSV 直贴 Excel"}
        </div>
      </div>

      {/* Unified Interactive Modal */}
      {modal ? (
        <div
          className="wm-modal-backdrop"
          data-testid="wm-modal"
          role="dialog"
          aria-modal="true"
          onClick={(ev) => {
            if (ev.target === ev.currentTarget) setModal(null)
          }}
        >
          <div className="wm-modal">
            <div className="wm-modal-head">
              <div>
                <div className="wm-modal-title">
                  {modal.kind === "bridge"
                    ? `⇄ 转换关系 · ${modal.bridge.hopTag ? `${modal.bridge.hopTag} ` : ""}${modal.bridge.title}`
                    : modal.title}
                </div>
                <div className="wm-modal-sub">
                  {modal.kind === "bridge"
                    ? modal.row
                      ? `当前行上下文：${cleanPoolTokens(modal.row.cells[0] ?? "", modal.row.pools).replace(/\n/g, " · ")}`
                      : "点击任一具体行的 ⇄ 图标可按该行上下文精准切片命中配置片段"
                    : modal.subtitle}
                </div>
              </div>
              <button
                type="button"
                className="wm-modal-close"
                aria-label="关闭弹窗"
                onClick={() => setModal(null)}
              >
                ✕
              </button>
            </div>

            <div className="wm-modal-body">
              {modal.kind === "bridge" ? (() => {
                const { bridge, row } = modal
                const fromColIdx = bridge.fromCol ?? bridge.afterCol
                const toColIdx = bridge.afterCol + 1
                const fromVal = row ? cleanPoolTokens(row.cells[fromColIdx] ?? "", row.pools) : bridge.fromLabel
                const toVal = row ? cleanPoolTokens(row.cells[toColIdx] ?? "", row.pools) : bridge.toLabel
                const customNote = row?.bridgeNotes?.[bridge.id]
                const cfgs = bridge.configKeys.filter((ck) => Boolean(configs[ck]))

                return (
                  <>
                    <div className="wm-bridge-strip">
                      <div className="wm-bridge-box">
                        <div className="wm-bridge-box-lbl">输入端 · {bridge.fromLabel}</div>
                        <div className="wm-bridge-box-val">{fromVal}</div>
                      </div>
                      <div className="wm-bridge-arrow">
                        <div>⇄</div>
                        <span>{bridge.short}</span>
                      </div>
                      <div className="wm-bridge-box">
                        <div className="wm-bridge-box-lbl">产出端 · {bridge.toLabel}</div>
                        <div className="wm-bridge-box-val">{toVal}</div>
                      </div>
                    </div>

                    {customNote ? (
                      <div className="wm-bridge-note">
                        <strong>📌 本行特殊转换说明：</strong>
                        {customNote}
                      </div>
                    ) : null}

                    {bridge.rules.length > 0 ? (
                      <div className="wm-bridge-rules">
                        <div style={{ fontSize: 11.5, fontWeight: 700 }}>⚙ 转换规则与防踩坑要点</div>
                        <ul>
                          {bridge.rules.map((r, i) => (
                            <li key={i}>{r}</li>
                          ))}
                        </ul>
                      </div>
                    ) : null}

                    {cfgs.length > 0 ? (
                      cfgs.map((ck) => (
                        <ConfigBlockCard
                          key={ck}
                          configKey={ck}
                          cfg={configs[ck]!}
                          meta={govConfigMeta[ck]}
                          matchers={row?.configMatchers?.[ck]}
                          autoExpandRaw={!row && cfgs.length <= 2}
                          onOpenMirrorItem={onOpenMirrorItem}
                        />
                      ))
                    ) : (
                      <div className="wm-bridge-rules" style={{ color: "var(--muted-foreground)" }}>
                        本转换跳由服务代码或协议逻辑驱动，无独立静态配置表。
                      </div>
                    )}
                  </>
                )
              })() : null}

              {modal.kind === "pool" ? (() => {
                const mq = modalFilter.trim().toLowerCase()
                const rows = mq
                  ? modal.rows.filter((r) => r.join(" ").toLowerCase().includes(mq))
                  : modal.rows
                return (
                  <>
                    {modal.rows.length > 8 ? (
                      <input
                        type="text"
                        className="wm-search"
                        style={{ width: 260 }}
                        value={modalFilter}
                        onChange={(e) => setModalFilter(e.target.value)}
                        placeholder={`按编号 / 名称筛选（共 ${modal.rows.length} 条）…`}
                      />
                    ) : null}
                    <div style={{ overflow: "auto", maxHeight: "62vh", border: "1px solid var(--wm-border)", borderRadius: 6 }}>
                      <table className="wm-tbl">
                        <thead>
                          <tr className="wm-headers">
                            <th className="wm-corner" style={{ top: 0 }}>#</th>
                            {modal.headers.map((h) => (
                              <th key={h} style={{ top: 0 }}>{h}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {rows.map((r, i) => (
                            <tr key={i}>
                              <td className="wm-rownum">{i + 1}</td>
                              {r.map((cell, ci) => (
                                <td
                                  key={ci}
                                  className={
                                    ci === 0
                                      ? "wm-mono"
                                      : cell.includes("🔴") || cell.includes("⚠")
                                        ? "wm-err"
                                        : cell.startsWith("🟢")
                                          ? "wm-ok"
                                          : ""
                                  }
                                >
                                  {cell}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </>
                )
              })() : null}

              {modal.kind === "configs" ? (() => {
                const mq = modalFilter.trim().toLowerCase()
                const showFilterBar = modal.configKeys.length > 3
                const list = modal.configKeys.filter((ck) => {
                  const cfg = configs[ck]
                  if (!cfg) return false
                  const m = govConfigMeta[ck]
                  if (modalDispFilter !== "all" && m?.disposition !== modalDispFilter) return false
                  if (!mq) return true
                  return [ck, cfg.title, cfg.source, cfg.note ?? "", m?.reason ?? ""].join(" ").toLowerCase().includes(mq)
                })
                return (
                  <>
                    {showFilterBar ? (
                      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        <input
                          type="text"
                          className="wm-search"
                          style={{ width: 240 }}
                          value={modalFilter}
                          onChange={(e) => setModalFilter(e.target.value)}
                          placeholder={`检索配置（共 ${modal.configKeys.length} 份）…`}
                        />
                        {Object.keys(govConfigMeta).length > 0
                          ? (["all", "core", "consolidate", "retire"] as const).map((d) => (
                              <button
                                key={d}
                                type="button"
                                className={`wm-pill ${modalDispFilter === d ? "active" : ""}`}
                                onClick={() => setModalDispFilter(d)}
                              >
                                {d === "all" ? "全部" : dispositionLabel(d).text}
                              </button>
                            ))
                          : null}
                      </div>
                    ) : null}
                    {list.map((ck) => (
                      <ConfigBlockCard
                        key={ck}
                        configKey={ck}
                        cfg={configs[ck]!}
                        meta={govConfigMeta[ck]}
                        matchers={modal.matchers?.[ck]}
                        autoExpandRaw={modal.initialExpandedKey === ck || list.length <= 2}
                        onOpenMirrorItem={onOpenMirrorItem}
                      />
                    ))}
                  </>
                )
              })() : null}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}
