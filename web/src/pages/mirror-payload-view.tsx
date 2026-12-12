import * as React from "react"
import {
  ArrowRightIcon,
  CheckCircle2Icon,
  CheckIcon,
  CopyIcon,
  DatabaseIcon,
  GitBranchIcon,
  Link2Icon,
  SearchIcon,
  TableIcon,
} from "lucide-react"
import { CodeBlock } from "@/components/blocks/code-block"
import { notify } from "@/components/blocks/notify"
import { AppLink } from "@/components/blocks/router"
import { Inline, Stack } from "@/components/blocks/surfaces"
import { JsonConfigViewer } from "@/components/flow-atlas/json-config-viewer"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card"
import type { MirrorCategory, MirrorItemSummary, MirrorLinkView } from "@/types"

export interface MirrorPayloadViewProps {
  category: MirrorCategory
  payload: Record<string, unknown>
  allItems?: readonly MirrorItemSummary[] | undefined
  links?: { outgoing: MirrorLinkView[]; incoming: MirrorLinkView[] } | undefined
}

function asStr(v: unknown): string {
  return typeof v === "string" ? v : ""
}

function asStrArr(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []
}

function asRecArr(v: unknown): Array<Record<string, unknown>> {
  return Array.isArray(v)
    ? v.filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"))
    : []
}

function normalizeLookupKey(raw: string): string {
  return raw.trim().toLowerCase().replace(/^enums?\//, "")
}

function findMatchingEnum(
  enumRef: string,
  enumItems: readonly MirrorItemSummary[],
): MirrorItemSummary | null {
  const needle = normalizeLookupKey(enumRef)
  if (!needle) return null
  for (const item of enumItems) {
    if (
      item.id.toLowerCase() === needle ||
      item.slug.toLowerCase() === needle ||
      item.title.toLowerCase() === needle ||
      item.aliases.some((a) => a.trim().toLowerCase() === needle)
    ) {
      return item
    }
  }
  return null
}

function guessSchemaLanguage(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) return "json"
  if (/^\s*(?:syntax|message|service|enum)\s+/m.test(trimmed)) return "protobuf"
  if (/^\s*(?:type|interface|struct)\s+/m.test(trimmed)) return "typescript"
  if (/^\s*(?:CREATE\s+TABLE|SELECT)\b/im.test(trimmed)) return "sql"
  return "yaml"
}

function methodToneClass(methodOrTopic: string, protocol: string): string {
  const m = methodOrTopic.trim().toUpperCase()
  const p = protocol.trim().toLowerCase()
  if (m === "GET") return "mirror-method-badge--get"
  if (m === "POST") return "mirror-method-badge--post"
  if (m === "PUT" || m === "PATCH") return "mirror-method-badge--put"
  if (m === "DELETE") return "mirror-method-badge--delete"
  if (p === "grpc" || p === "rpc") return "mirror-method-badge--grpc"
  if (p === "mq") return "mirror-method-badge--mq"
  return "mirror-method-badge--default"
}

function DictTableToolbar({
  title,
  total,
  matched,
  query,
  onQueryChange,
  extra,
}: {
  title: string
  total: number
  matched: number
  query: string
  onQueryChange: (q: string) => void
  extra?: React.ReactNode
}) {
  const showSearch = total > 6
  return (
    <div className="mirror-dict-toolbar">
      <span className="text-xs font-semibold text-muted-foreground">
        {title}（{query.trim() ? `${matched} / ${total}` : total}）
      </span>
      <div className="mirror-dict-toolbar-right">
        {extra}
        {showSearch ? (
          <div className="mirror-dict-search">
            <SearchIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <input
              type="text"
              value={query}
              onChange={(e) => onQueryChange(e.target.value)}
              placeholder="表内快搜…"
              aria-label={`搜索${title}`}
              className="mirror-dict-search-input"
            />
          </div>
        ) : null}
      </div>
    </div>
  )
}

function truncateSvgText(text: string, maxChars: number): string {
  const clean = text.trim()
  if (clean.length <= maxChars) return clean
  return `${clean.slice(0, Math.max(1, maxChars - 1))}…`
}

function DataLineageFlowDiagram({ rows }: { rows: Array<Record<string, unknown>> }) {
  const rowH = 62
  const padY = 24
  const width = 820
  const height = Math.max(130, rows.length * rowH + padY * 2)
  const colLeftX = 16
  const colMidX = 290
  const colRightX = 564
  const boxW = 236
  const boxH = 44

  return (
    <div className="mirror-lineage-svg-wrap">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="mirror-lineage-svg"
        role="img"
        aria-label="字段血缘流向图"
      >
        <defs>
          <marker id="mirror-lin-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" className="mirror-lin-arrow-head" />
          </marker>
        </defs>
        <text x={colLeftX + boxW / 2} y={14} textAnchor="middle" className="mirror-lin-col-head">上游来源</text>
        <text x={colMidX + boxW / 2} y={14} textAnchor="middle" className="mirror-lin-col-head">字段与转换规则</text>
        <text x={colRightX + boxW / 2} y={14} textAnchor="middle" className="mirror-lin-col-head">下游落点 / 闭环</text>

        {rows.map((r, idx) => {
          const y = padY + idx * rowH
          const cy = y + boxH / 2
          const field = asStr(r.field) || "-"
          const upstream = asStr(r.upstream) || "(直接输入)"
          const transform = asStr(r.transform) || "透传"
          const downstream = asStr(r.downstream) || "-"
          const closedLoop = Boolean(r.closedLoop)
          const note = asStr(r.note)

          const p1x1 = colLeftX + boxW
          const p1x2 = colMidX - 4
          const p1mx = (p1x1 + p1x2) / 2
          const p2x1 = colMidX + boxW
          const p2x2 = colRightX - 4
          const p2mx = (p2x1 + p2x2) / 2

          return (
            <g key={idx}>
              <path
                d={`M ${p1x1} ${cy} C ${p1mx} ${cy}, ${p1mx} ${cy}, ${p1x2} ${cy}`}
                className="mirror-lin-edge"
                markerEnd="url(#mirror-lin-arrow)"
              />
              <path
                d={`M ${p2x1} ${cy} C ${p2mx} ${cy}, ${p2mx} ${cy}, ${p2x2} ${cy}`}
                className={`mirror-lin-edge ${closedLoop ? "mirror-lin-edge--closed" : ""}`}
                markerEnd="url(#mirror-lin-arrow)"
              />

              <g>
                <title>{upstream}</title>
                <rect x={colLeftX} y={y} width={boxW} height={boxH} rx={8} className="mirror-lin-box mirror-lin-box--up" />
                <text x={colLeftX + 10} y={y + 26} className="mirror-lin-text">
                  {truncateSvgText(upstream, 28)}
                </text>
              </g>

              <g>
                <title>{`${field} · ${transform}${note ? ` · ${note}` : ""}`}</title>
                <rect x={colMidX} y={y} width={boxW} height={boxH} rx={8} className="mirror-lin-box mirror-lin-box--mid" />
                <text x={colMidX + 10} y={y + 18} className="mirror-lin-field">
                  {truncateSvgText(field, 28)}
                </text>
                <text x={colMidX + 10} y={y + 34} className="mirror-lin-sub">
                  {truncateSvgText(transform, 30)}
                </text>
              </g>

              <g>
                <title>{`${downstream}${closedLoop ? "（已闭环）" : "（未闭环）"}${note ? ` · ${note}` : ""}`}</title>
                <rect
                  x={colRightX}
                  y={y}
                  width={boxW}
                  height={boxH}
                  rx={8}
                  className={`mirror-lin-box ${closedLoop ? "mirror-lin-box--closed" : "mirror-lin-box--down"}`}
                />
                <text x={colRightX + 10} y={y + 20} className="mirror-lin-text">
                  {truncateSvgText(downstream, 24)}
                </text>
                <text x={colRightX + 10} y={y + 35} className={closedLoop ? "mirror-lin-badge-ok" : "mirror-lin-sub"}>
                  {closedLoop ? "✓ 已闭环" : "○ 未闭环"}
                  {note ? ` · ${truncateSvgText(note, 18)}` : ""}
                </text>
              </g>
            </g>
          )
        })}
      </svg>
    </div>
  )
}

export function MirrorPayloadView({ category, payload, allItems = [], links }: MirrorPayloadViewProps) {
  const [tableQuery, setTableQuery] = React.useState("")
  const [lineageViewMode, setLineageViewMode] = React.useState<"table" | "flow">("table")
  const [copiedEndpoint, setCopiedEndpoint] = React.useState(false)

  const enumItems = React.useMemo(
    () => allItems.filter((item) => item.category === "enums"),
    [allItems],
  )

  const relatedEntityCards = React.useMemo(() => {
    if (category !== "entities" || !links) return []
    const seen = new Map<string, { id: string; title: string; slug: string; relation: string; direction: "outgoing" | "incoming" }>()
    for (const link of links.outgoing) {
      if (link.target_type === "mirror_item" && link.peer_category === "entities" && !seen.has(link.target_id)) {
        seen.set(link.target_id, {
          id: link.target_id,
          title: link.peer_title,
          slug: link.peer_slug ?? "",
          relation: link.relation,
          direction: "outgoing",
        })
      }
    }
    for (const link of links.incoming) {
      if (link.peer_category === "entities" && !seen.has(link.source_item_id)) {
        seen.set(link.source_item_id, {
          id: link.source_item_id,
          title: link.peer_title,
          slug: link.peer_slug ?? "",
          relation: link.relation,
          direction: "incoming",
        })
      }
    }
    return [...seen.values()]
  }, [category, links])

  const needle = tableQuery.trim().toLowerCase()

  if (category === "entities") {
    const kind = asStr(payload.kind)
    const primaryKey = asStr(payload.primaryKey)
    const lifecycle = asStr(payload.lifecycle)
    const schemaCode = asStr(payload.schemaCode)
    const storage = asRecArr(payload.storage)
    const fields = asRecArr(payload.fields)
    const filteredFields = needle
      ? fields.filter((f) =>
          [asStr(f.name), asStr(f.type), asStr(f.desc), asStr(f.alias), asStr(f.enumRef)]
            .join(" ")
            .toLowerCase()
            .includes(needle),
        )
      : fields

    return (
      <Stack gap="md">
        <div className="mirror-meta-bar">
          {kind ? <Badge variant="secondary">形态：{kind}</Badge> : null}
          {primaryKey ? <span>主键：<code>{primaryKey}</code></span> : null}
          {lifecycle ? <span>生命周期：{lifecycle}</span> : null}
        </div>

        {/* Multi-tier storage pipeline bar */}
        {storage.length > 0 ? (
          <Stack gap="xs">
            <span className="text-xs font-semibold text-muted-foreground">多级存储流向（{storage.length}）</span>
            <div className="mirror-storage-pipeline" aria-label="多级存储管道">
              {storage.map((s, i) => (
                <React.Fragment key={i}>
                  <div className="mirror-storage-stage">
                    <div className="mirror-storage-stage-head">
                      <DatabaseIcon className="size-3.5 shrink-0 llmwiki-tone-cyan" aria-hidden="true" />
                      <Badge variant="outline">{asStr(s.layer) || `Layer ${i + 1}`}</Badge>
                      {asStr(s.pk) ? <span className="font-mono text-[11px] text-muted-foreground">PK: {asStr(s.pk)}</span> : null}
                    </div>
                    <code className="mirror-storage-stage-loc">{asStr(s.location)}</code>
                    {asStr(s.sync) ? <span className="mirror-storage-stage-sync">{asStr(s.sync)}</span> : null}
                  </div>
                  {i < storage.length - 1 ? (
                    <div className="mirror-storage-arrow" aria-hidden="true">
                      <ArrowRightIcon className="size-4 text-muted-foreground" />
                    </div>
                  ) : null}
                </React.Fragment>
              ))}
            </div>
          </Stack>
        ) : null}

        {/* 1-hop related entity ER mini cards */}
        {relatedEntityCards.length > 0 ? (
          <Stack gap="xs">
            <span className="text-xs font-semibold text-muted-foreground">
              1 跳关联实体 ER 关系（{relatedEntityCards.length}）
            </span>
            <div className="mirror-er-grid">
              {relatedEntityCards.map((rel) => (
                <AppLink key={rel.id} to={`/mirror/item/${encodeURIComponent(rel.id)}`} className="mirror-er-card">
                  <div className="mirror-er-card-top">
                    <Link2Icon className="size-3.5 shrink-0 llmwiki-tone-indigo" aria-hidden="true" />
                    <span className="truncate text-xs font-semibold text-foreground">{rel.title}</span>
                  </div>
                  <div className="mirror-er-card-meta">
                    <Badge variant="secondary" className="h-4 px-1.5 text-[10px]">
                      {rel.direction === "outgoing" ? `→ ${rel.relation}` : `← ${rel.relation}`}
                    </Badge>
                    {rel.slug ? <span className="truncate font-mono text-[10.5px] text-muted-foreground">{rel.slug}</span> : null}
                  </div>
                </AppLink>
              ))}
            </div>
          </Stack>
        ) : null}

        {fields.length > 0 ? (
          <Stack gap="xs">
            <DictTableToolbar
              title="字段 Schema"
              total={fields.length}
              matched={filteredFields.length}
              query={tableQuery}
              onQueryChange={setTableQuery}
            />
            <div className="mirror-kv-list mirror-grid--entity-fields" role="table" aria-label="实体字段表">
              <div className="mirror-kv-head" role="row">
                <span role="columnheader">字段名</span>
                <span role="columnheader">类型</span>
                <span role="columnheader">说明</span>
                <span role="columnheader">别名 / 枚举</span>
              </div>
              {filteredFields.map((f, i) => {
                const alias = asStr(f.alias)
                const enumRef = asStr(f.enumRef)
                const matchedEnum = enumRef ? findMatchingEnum(enumRef, enumItems) : null
                return (
                  <div key={i} className="mirror-kv-row" role="row">
                    <span role="cell">
                      <code>{asStr(f.name)}</code>
                      {f.required ? <span className="text-destructive"> *</span> : null}
                    </span>
                    <span role="cell"><code className="text-muted-foreground">{asStr(f.type)}</code></span>
                    <span role="cell">{asStr(f.desc) || "-"}</span>
                    <span role="cell" className="mirror-cell-inline-tags">
                      {alias ? <code className="text-xs text-muted-foreground">{alias}</code> : null}
                      {enumRef ? (
                        matchedEnum ? (
                          <HoverCard openDelay={180} closeDelay={120}>
                            <HoverCardTrigger asChild>
                              <AppLink
                                to={`/mirror/item/${encodeURIComponent(matchedEnum.id)}`}
                                className="mirror-enum-ref-chip"
                              >
                                {matchedEnum.title || enumRef}
                              </AppLink>
                            </HoverCardTrigger>
                            <HoverCardContent align="end" className="w-64">
                              <Stack gap="xs">
                                <Inline gap="xs">
                                  <span className="text-xs font-semibold text-foreground">{matchedEnum.title}</span>
                                  <Badge variant="outline">{matchedEnum.status}</Badge>
                                </Inline>
                                <span className="font-mono text-[11px] text-muted-foreground">enums/{matchedEnum.slug}</span>
                                {matchedEnum.plain ? (
                                  <p className="text-xs text-muted-foreground">{matchedEnum.plain}</p>
                                ) : null}
                              </Stack>
                            </HoverCardContent>
                          </HoverCard>
                        ) : (
                          <Badge variant="outline" className="font-mono text-[11px]">{enumRef}</Badge>
                        )
                      ) : !alias ? "-" : null}
                    </span>
                  </div>
                )
              })}
            </div>
          </Stack>
        ) : null}

        {schemaCode.trim() ? (
          <JsonConfigViewer
            title="源码定义（Proto / Struct / DDL）"
            content={schemaCode}
            defaultOpen={fields.length === 0}
          />
        ) : null}
      </Stack>
    )
  }

  if (category === "enums") {
    const valueType = asStr(payload.valueType)
    const collisionNotes = asStr(payload.collisionNotes)
    const values = asRecArr(payload.values)
    const filteredValues = needle
      ? values.filter((v) =>
          [asStr(v.value), asStr(v.name), asStr(v.desc), asStr(v.status)]
            .join(" ")
            .toLowerCase()
            .includes(needle),
        )
      : values
    const activeCount = values.filter((v) => (asStr(v.status) || "active") === "active").length
    const unusedCount = values.filter((v) => asStr(v.status) === "unused").length
    const deprecatedCount = values.filter((v) => asStr(v.status) === "deprecated").length

    return (
      <Stack gap="sm">
        <div className="mirror-meta-bar">
          {valueType ? <Badge variant="secondary">值类型：{valueType}</Badge> : null}
          <span>共 {values.length} 个枚举值</span>
          <span className="mirror-enum-stat mirror-enum-stat--active">生效 {activeCount}</span>
          {unusedCount > 0 ? <span className="mirror-enum-stat mirror-enum-stat--unused">未使用 {unusedCount}</span> : null}
          {deprecatedCount > 0 ? <span className="mirror-enum-stat mirror-enum-stat--deprecated">已废弃 {deprecatedCount}</span> : null}
        </div>
        {collisionNotes ? <div className="fa-warn-box">跨枚举重号警示：{collisionNotes}</div> : null}
        {values.length > 0 ? (
          <Stack gap="xs">
            <DictTableToolbar
              title="枚举取值字典"
              total={values.length}
              matched={filteredValues.length}
              query={tableQuery}
              onQueryChange={setTableQuery}
            />
            <div className="mirror-kv-list mirror-grid--enum" role="table" aria-label="枚举值表">
              <div className="mirror-kv-head" role="row">
                <span role="columnheader">取值</span>
                <span role="columnheader">名称</span>
                <span role="columnheader">说明</span>
                <span role="columnheader">状态</span>
              </div>
              {filteredValues.map((v, i) => {
                const status = asStr(v.status) || "active"
                const rowStateClass =
                  status === "deprecated"
                    ? "mirror-enum-row--deprecated"
                    : status === "unused"
                      ? "mirror-enum-row--unused"
                      : ""
                return (
                  <div key={i} className={`mirror-kv-row ${rowStateClass}`} role="row">
                    <span role="cell"><code>{asStr(v.value)}</code></span>
                    <span role="cell"><code>{asStr(v.name)}</code></span>
                    <span role="cell">{asStr(v.desc) || "-"}</span>
                    <span role="cell">
                      <span className={`mirror-enum-status-badge mirror-enum-status-badge--${status}`}>
                        {status === "active" ? "active · 生效" : status === "unused" ? "unused · 闲置" : "deprecated · 废弃"}
                      </span>
                    </span>
                  </div>
                )
              })}
            </div>
          </Stack>
        ) : null}
      </Stack>
    )
  }

  if (category === "configs") {
    const format = asStr(payload.format) || "json"
    const location = asStr(payload.location)
    const ttl = asStr(payload.ttl)
    const effectiveTiming = asStr(payload.effectiveTiming)
    const content = asStr(payload.content)
    const note = asStr(payload.note)
    const emptyReason = asStr(payload.emptyReason)
    return (
      <Stack gap="sm">
        <div className="mirror-meta-bar">
          <Badge variant="secondary">格式：{format}</Badge>
          {location ? <span>物理位置：<code>{location}</code></span> : null}
          {ttl ? <span>TTL：{ttl}</span> : null}
          {effectiveTiming ? <span>生效时机：{effectiveTiming}</span> : null}
        </div>
        {note ? <div className="text-sm">{note}</div> : null}
        {emptyReason ? <div className="fa-warn-box">现网空值说明：{emptyReason}</div> : null}
        {content.trim() ? (
          <JsonConfigViewer
            title="真实全量配置正文"
            content={content}
            defaultOpen
          />
        ) : null}
      </Stack>
    )
  }

  if (category === "data") {
    const dataKind = asStr(payload.dataKind)
    const storage = asStr(payload.storage)
    const columns = asRecArr(payload.columns)
    const lineageRows = asRecArr(payload.lineageRows)
    const sampleContent = asStr(payload.sampleContent)
    const matrixHeaders = asStrArr(payload.matrixHeaders)
    const matrixRows = Array.isArray(payload.matrixRows) ? (payload.matrixRows as string[][]) : []
    const note = asStr(payload.note)

    const filteredColumns = needle
      ? columns.filter((c) => [asStr(c.name), asStr(c.type), asStr(c.desc)].join(" ").toLowerCase().includes(needle))
      : columns
    const filteredLineage = needle
      ? lineageRows.filter((r) =>
          [asStr(r.field), asStr(r.upstream), asStr(r.transform), asStr(r.downstream), asStr(r.note)]
            .join(" ")
            .toLowerCase()
            .includes(needle),
        )
      : lineageRows

    return (
      <Stack gap="md">
        <div className="mirror-meta-bar">
          {dataKind ? <Badge variant="secondary">数据形态：{dataKind}</Badge> : null}
          {storage ? <span>存储位置：<code>{storage}</code></span> : null}
        </div>
        {note ? <div className="text-sm">{note}</div> : null}

        {columns.length > 0 ? (
          <Stack gap="xs">
            <DictTableToolbar
              title="库表列定义"
              total={columns.length}
              matched={filteredColumns.length}
              query={tableQuery}
              onQueryChange={setTableQuery}
            />
            <div className="mirror-kv-list mirror-grid--data-cols" role="table" aria-label="列定义表">
              <div className="mirror-kv-head" role="row">
                <span role="columnheader">列名</span>
                <span role="columnheader">类型</span>
                <span role="columnheader">说明</span>
              </div>
              {filteredColumns.map((c, i) => (
                <div key={i} className="mirror-kv-row" role="row">
                  <span role="cell"><code>{asStr(c.name)}</code></span>
                  <span role="cell"><code className="text-muted-foreground">{asStr(c.type)}</code></span>
                  <span role="cell">{asStr(c.desc) || "-"}</span>
                </div>
              ))}
            </div>
          </Stack>
        ) : null}

        {lineageRows.length > 0 ? (
          <Stack gap="xs">
            <DictTableToolbar
              title="字段血缘账本"
              total={lineageRows.length}
              matched={filteredLineage.length}
              query={tableQuery}
              onQueryChange={setTableQuery}
              extra={
                <div className="mirror-view-toggle" role="group" aria-label="血缘展示方式">
                  <button
                    type="button"
                    className={`mirror-view-toggle-btn ${lineageViewMode === "table" ? "is-active" : ""}`}
                    aria-pressed={lineageViewMode === "table"}
                    onClick={() => setLineageViewMode("table")}
                  >
                    <TableIcon className="size-3" />
                    <span>表格</span>
                  </button>
                  <button
                    type="button"
                    className={`mirror-view-toggle-btn ${lineageViewMode === "flow" ? "is-active" : ""}`}
                    aria-pressed={lineageViewMode === "flow"}
                    onClick={() => setLineageViewMode("flow")}
                  >
                    <GitBranchIcon className="size-3" />
                    <span>血缘流向图</span>
                  </button>
                </div>
              }
            />

            {lineageViewMode === "flow" ? (
              <DataLineageFlowDiagram rows={filteredLineage} />
            ) : (
              <div className="mirror-kv-list mirror-grid--lineage" role="table" aria-label="字段血缘表">
                <div className="mirror-kv-head" role="row">
                  <span role="columnheader">字段</span>
                  <span role="columnheader">上游来源</span>
                  <span role="columnheader">转换规则</span>
                  <span role="columnheader">下游落点</span>
                  <span role="columnheader">闭环与备注</span>
                </div>
                {filteredLineage.map((r, i) => {
                  const hasClosedLoop = typeof r.closedLoop === "boolean"
                  const closed = Boolean(r.closedLoop)
                  const rowNote = asStr(r.note)
                  return (
                    <div key={i} className="mirror-kv-row" role="row">
                      <span role="cell"><code>{asStr(r.field)}</code></span>
                      <span role="cell">{asStr(r.upstream) || "-"}</span>
                      <span role="cell">{asStr(r.transform) || "-"}</span>
                      <span role="cell">{asStr(r.downstream) || "-"}</span>
                      <span role="cell" className="mirror-lineage-meta-cell">
                        {hasClosedLoop ? (
                          <span className={`mirror-closed-badge ${closed ? "is-closed" : "is-open"}`}>
                            {closed ? (
                              <>
                                <CheckCircle2Icon className="size-3" />
                                <span>已闭环</span>
                              </>
                            ) : (
                              <span>未闭环</span>
                            )}
                          </span>
                        ) : null}
                        {rowNote ? <span className="text-xs text-muted-foreground">{rowNote}</span> : !hasClosedLoop ? "-" : null}
                      </span>
                    </div>
                  )
                })}
              </div>
            )}
          </Stack>
        ) : null}

        {matrixHeaders.length > 0 && matrixRows.length > 0 ? (
          <Stack gap="xs">
            <span className="text-xs font-semibold text-muted-foreground">组合矩阵（{matrixRows.length} 行）</span>
            <div className="mirror-kv-list" role="table" aria-label="组合矩阵">
              <div className="mirror-kv-head" role="row">
                {matrixHeaders.map((h, i) => (
                  <span key={i} role="columnheader">{h}</span>
                ))}
              </div>
              {matrixRows.map((row, ri) => (
                <div key={ri} className="mirror-kv-row" role="row">
                  {row.map((cell, ci) => (
                    <span key={ci} role="cell">{cell}</span>
                  ))}
                </div>
              ))}
            </div>
          </Stack>
        ) : null}

        {sampleContent.trim() ? (
          <JsonConfigViewer title="数据样例 / 快照" content={sampleContent} defaultOpen={sampleContent.length < 1200} />
        ) : null}
      </Stack>
    )
  }

  if (category === "interfaces") {
    const protocol = asStr(payload.protocol) || "http"
    const methodOrTopic = asStr(payload.methodOrTopic)
    const endpoint = asStr(payload.endpoint)
    const caller = asStr(payload.caller)
    const callee = asStr(payload.callee)
    const requestSchema = asStr(payload.requestSchema)
    const responseSchema = asStr(payload.responseSchema)
    const errorCodes = asRecArr(payload.errorCodes)
    const filteredErrors = needle
      ? errorCodes.filter((e) => [asStr(e.code), asStr(e.desc)].join(" ").toLowerCase().includes(needle))
      : errorCodes

    const handleCopyEndpoint = async () => {
      if (!endpoint) return
      try {
        await navigator.clipboard.writeText(endpoint)
        setCopiedEndpoint(true)
        notify.success("已复制 Endpoint")
        window.setTimeout(() => setCopiedEndpoint(false), 1400)
      } catch {
        notify.error("复制失败")
      }
    }

    const hasBothSchemas = Boolean(requestSchema.trim() && responseSchema.trim())

    return (
      <Stack gap="md">
        <div className="mirror-iface-hero">
          <div className="mirror-iface-hero-main">
            <span className={`mirror-method-badge ${methodToneClass(methodOrTopic, protocol)}`}>
              {methodOrTopic || protocol.toUpperCase()}
            </span>
            <Badge variant="outline" className="uppercase">{protocol}</Badge>
            {endpoint ? <code className="mirror-iface-endpoint">{endpoint}</code> : null}
          </div>
          {endpoint ? (
            <Button type="button" size="xs" variant="outline" onClick={() => void handleCopyEndpoint()}>
              {copiedEndpoint ? <CheckIcon /> : <CopyIcon />}
              <span>{copiedEndpoint ? "已复制" : "复制 Endpoint"}</span>
            </Button>
          ) : null}
        </div>

        {caller || callee ? (
          <div className="mirror-iface-callchain">
            <span className="mirror-iface-party">调用方：{caller || "-"}</span>
            <ArrowRightIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
            <span className="mirror-iface-party">提供方：{callee || "-"}</span>
          </div>
        ) : null}

        {(requestSchema.trim() || responseSchema.trim()) ? (
          <div className={hasBothSchemas ? "mirror-schema-split" : undefined}>
            {requestSchema.trim() ? (
              <Stack gap="xs">
                <span className="text-xs font-semibold text-muted-foreground">请求 Schema（Request）</span>
                <CodeBlock code={requestSchema} language={guessSchemaLanguage(requestSchema)} maxHeight="26rem" />
              </Stack>
            ) : null}
            {responseSchema.trim() ? (
              <Stack gap="xs">
                <span className="text-xs font-semibold text-muted-foreground">响应 Schema（Response）</span>
                <CodeBlock code={responseSchema} language={guessSchemaLanguage(responseSchema)} maxHeight="26rem" />
              </Stack>
            ) : null}
          </div>
        ) : null}

        {errorCodes.length > 0 ? (
          <Stack gap="xs">
            <DictTableToolbar
              title="错误码字典"
              total={errorCodes.length}
              matched={filteredErrors.length}
              query={tableQuery}
              onQueryChange={setTableQuery}
            />
            <div className="mirror-kv-list mirror-grid--errors" role="table" aria-label="错误码表">
              <div className="mirror-kv-head" role="row">
                <span role="columnheader">错误码</span>
                <span role="columnheader">说明</span>
              </div>
              {filteredErrors.map((e, i) => (
                <div key={i} className="mirror-kv-row" role="row">
                  <span role="cell"><code>{asStr(e.code)}</code></span>
                  <span role="cell">{asStr(e.desc) || "-"}</span>
                </div>
              ))}
            </div>
          </Stack>
        ) : null}
      </Stack>
    )
  }

  return null
}
