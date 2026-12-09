import * as React from "react"
import { ChevronDownIcon, ChevronRightIcon, CopyIcon } from "lucide-react"
import { notify } from "@/components/blocks/notify"
import { Inline, Stack } from "@/components/blocks/surfaces"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { prettyJson } from "@/components/flow-atlas/geometry"
import type { MirrorCategory } from "@/types"

interface MirrorPayloadViewProps {
  category: MirrorCategory
  payload: Record<string, unknown>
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

function CopyableCodeBlock({
  title,
  code,
  defaultOpen = true,
}: {
  title: string
  code: string
  defaultOpen?: boolean
}) {
  const [open, setOpen] = React.useState(defaultOpen)
  const formatted = React.useMemo(() => prettyJson(code), [code])
  if (!code.trim()) return null

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(formatted)
      notify.success("已复制到剪贴板")
    } catch {
      notify.error("复制失败")
    }
  }

  return (
    <div className="fa-fold-card">
      <div className="fa-fold-head">
        <Button type="button" variant="ghost" size="sm" onClick={() => setOpen((v) => !v)}>
          {open ? <ChevronDownIcon /> : <ChevronRightIcon />}
          <span>{title}</span>
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={() => void handleCopy()}>
          <CopyIcon />
          <span>复制</span>
        </Button>
      </div>
      {open ? (
        <div className="fa-fold-body">
          <pre className="fa-code-block">{formatted}</pre>
        </div>
      ) : null}
    </div>
  )
}

export function MirrorPayloadView({ category, payload }: MirrorPayloadViewProps) {
  if (category === "architecture") {
    const kind = asStr(payload.kind)
    const repo = asStr(payload.repo)
    const language = asStr(payload.language)
    const owner = asStr(payload.owner)
    const deployInfo = asStr(payload.deployInfo)
    const entrypoints = asStrArr(payload.entrypoints)
    const responsibilities = asStrArr(payload.responsibilities)
    const dependencies = asRecArr(payload.dependencies)

    return (
      <Stack gap="sm">
        <div className="mirror-meta-bar">
          {kind ? <Badge variant="secondary">类型：{kind}</Badge> : null}
          {language ? <Badge variant="outline">语言：{language}</Badge> : null}
          {owner ? <span>负责方：{owner}</span> : null}
          {repo ? <span>仓库：<code>{repo}</code></span> : null}
        </div>
        {responsibilities.length > 0 ? (
          <Stack gap="xs">
            <span className="text-xs font-semibold text-muted-foreground">核心职责</span>
            {responsibilities.map((r, i) => (
              <div key={i} className="text-sm">• {r}</div>
            ))}
          </Stack>
        ) : null}
        {entrypoints.length > 0 ? (
          <CopyableCodeBlock title={`关键入口路径（${entrypoints.length}）`} code={entrypoints.join("\n")} />
        ) : null}
        {dependencies.length > 0 ? (
          <Stack gap="xs">
            <span className="text-xs font-semibold text-muted-foreground">依赖关系</span>
            <div className="mirror-kv-list" role="table" aria-label="依赖关系表">
              <div className="mirror-kv-head" role="row">
                <span role="columnheader">目标服务/组件</span>
                <span role="columnheader">协议</span>
                <span role="columnheader">说明</span>
              </div>
              {dependencies.map((d, i) => (
                <div key={i} className="mirror-kv-row" role="row">
                  <span role="cell"><code>{asStr(d.name)}</code></span>
                  <span role="cell">{asStr(d.protocol) || "-"}</span>
                  <span role="cell">{asStr(d.desc) || "-"}</span>
                </div>
              ))}
            </div>
          </Stack>
        ) : null}
        {deployInfo ? <div className="text-xs text-muted-foreground">部署信息：{deployInfo}</div> : null}
      </Stack>
    )
  }

  if (category === "entities") {
    const kind = asStr(payload.kind)
    const primaryKey = asStr(payload.primaryKey)
    const lifecycle = asStr(payload.lifecycle)
    const schemaCode = asStr(payload.schemaCode)
    const fields = asRecArr(payload.fields)
    return (
      <Stack gap="sm">
        <div className="mirror-meta-bar">
          {kind ? <Badge variant="secondary">形态：{kind}</Badge> : null}
          {primaryKey ? <span>主键：<code>{primaryKey}</code></span> : null}
          {lifecycle ? <span>生命周期：{lifecycle}</span> : null}
        </div>
        {fields.length > 0 ? (
          <Stack gap="xs">
            <span className="text-xs font-semibold text-muted-foreground">字段 Schema（{fields.length}）</span>
            <div className="mirror-kv-list" role="table" aria-label="实体字段表">
              <div className="mirror-kv-head" role="row">
                <span role="columnheader">字段名</span>
                <span role="columnheader">类型</span>
                <span role="columnheader">说明</span>
                <span role="columnheader">别名/枚举</span>
              </div>
              {fields.map((f, i) => (
                <div key={i} className="mirror-kv-row" role="row">
                  <span role="cell">
                    <code>{asStr(f.name)}</code>
                    {f.required ? " *" : ""}
                  </span>
                  <span role="cell"><code>{asStr(f.type)}</code></span>
                  <span role="cell">{asStr(f.desc) || "-"}</span>
                  <span role="cell">{[asStr(f.alias), asStr(f.enumRef)].filter(Boolean).join(" / ") || "-"}</span>
                </div>
              ))}
            </div>
          </Stack>
        ) : null}
        <CopyableCodeBlock title="结构定义（Proto / Struct / DDL）" code={schemaCode} />
      </Stack>
    )
  }

  if (category === "identifiers") {
    const kind = asStr(payload.kind)
    const format = asStr(payload.format)
    const example = asStr(payload.example)
    const scope = asStr(payload.scope)
    const generationRule = asStr(payload.generationRule)
    const mappingNotes = asStr(payload.mappingNotes)
    const warnings = asStrArr(payload.confusionWarnings)
    return (
      <Stack gap="sm">
        <div className="mirror-meta-bar">
          {kind ? <Badge variant="secondary">{kind}</Badge> : null}
          {scope ? <span>作用域：{scope}</span> : null}
          {format ? <span>格式：<code>{format}</code></span> : null}
          {example ? <span>示例：<code>{example}</code></span> : null}
        </div>
        {generationRule ? <div className="text-sm">生成规则：{generationRule}</div> : null}
        {mappingNotes ? <div className="text-sm">映射与换算：{mappingNotes}</div> : null}
        {warnings.length > 0 ? (
          <div className="fa-warn-box">
            <div className="text-xs font-semibold">易混淆警示</div>
            {warnings.map((w, i) => (
              <div key={i}>• {w}</div>
            ))}
          </div>
        ) : null}
      </Stack>
    )
  }

  if (category === "enums") {
    const valueType = asStr(payload.valueType)
    const collisionNotes = asStr(payload.collisionNotes)
    const values = asRecArr(payload.values)
    return (
      <Stack gap="sm">
        <div className="mirror-meta-bar">
          {valueType ? <Badge variant="secondary">值类型：{valueType}</Badge> : null}
          <span>共 {values.length} 个枚举值</span>
        </div>
        {collisionNotes ? <div className="fa-warn-box">跨枚举重号警示：{collisionNotes}</div> : null}
        {values.length > 0 ? (
          <div className="mirror-kv-list" role="table" aria-label="枚举值表">
            <div className="mirror-kv-head" role="row">
              <span role="columnheader">取值</span>
              <span role="columnheader">名称</span>
              <span role="columnheader">说明</span>
              <span role="columnheader">状态</span>
            </div>
            {values.map((v, i) => (
              <div key={i} className="mirror-kv-row" role="row">
                <span role="cell"><code>{asStr(v.value)}</code></span>
                <span role="cell"><code>{asStr(v.name)}</code></span>
                <span role="cell">{asStr(v.desc) || "-"}</span>
                <span role="cell">
                  <Badge variant={asStr(v.status) === "deprecated" ? "outline" : "secondary"}>
                    {asStr(v.status) || "active"}
                  </Badge>
                </span>
              </div>
            ))}
          </div>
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
        <CopyableCodeBlock title="真实全量配置正文" code={content} defaultOpen={content.length < 1200} />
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
    return (
      <Stack gap="sm">
        <div className="mirror-meta-bar">
          {dataKind ? <Badge variant="secondary">数据形态：{dataKind}</Badge> : null}
          {storage ? <span>存储位置：<code>{storage}</code></span> : null}
        </div>
        {note ? <div className="text-sm">{note}</div> : null}
        {columns.length > 0 ? (
          <Stack gap="xs">
            <span className="text-xs font-semibold text-muted-foreground">库表列定义（{columns.length}）</span>
            <div className="mirror-kv-list" role="table" aria-label="列定义表">
              <div className="mirror-kv-head" role="row">
                <span role="columnheader">列名</span>
                <span role="columnheader">类型</span>
                <span role="columnheader">说明</span>
              </div>
              {columns.map((c, i) => (
                <div key={i} className="mirror-kv-row" role="row">
                  <span role="cell"><code>{asStr(c.name)}</code></span>
                  <span role="cell"><code>{asStr(c.type)}</code></span>
                  <span role="cell">{asStr(c.desc) || "-"}</span>
                </div>
              ))}
            </div>
          </Stack>
        ) : null}
        {lineageRows.length > 0 ? (
          <Stack gap="xs">
            <span className="text-xs font-semibold text-muted-foreground">字段血缘账本（{lineageRows.length}）</span>
            <div className="mirror-kv-list" role="table" aria-label="字段血缘表">
              <div className="mirror-kv-head" role="row">
                <span role="columnheader">字段</span>
                <span role="columnheader">上游来源</span>
                <span role="columnheader">转换规则</span>
                <span role="columnheader">下游落点</span>
              </div>
              {lineageRows.map((r, i) => (
                <div key={i} className="mirror-kv-row" role="row">
                  <span role="cell"><code>{asStr(r.field)}</code></span>
                  <span role="cell">{asStr(r.upstream)}</span>
                  <span role="cell">{asStr(r.transform)}</span>
                  <span role="cell">{asStr(r.downstream)}</span>
                </div>
              ))}
            </div>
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
        <CopyableCodeBlock title="数据样例 / 快照" code={sampleContent} />
      </Stack>
    )
  }

  if (category === "interfaces") {
    const protocol = asStr(payload.protocol)
    const methodOrTopic = asStr(payload.methodOrTopic)
    const endpoint = asStr(payload.endpoint)
    const caller = asStr(payload.caller)
    const callee = asStr(payload.callee)
    const requestSchema = asStr(payload.requestSchema)
    const responseSchema = asStr(payload.responseSchema)
    const errorCodes = asRecArr(payload.errorCodes)
    return (
      <Stack gap="sm">
        <div className="mirror-meta-bar">
          {protocol ? <Badge variant="secondary">协议：{protocol}</Badge> : null}
          {methodOrTopic ? <Badge variant="outline">{methodOrTopic}</Badge> : null}
          {endpoint ? <span>Endpoint：<code>{endpoint}</code></span> : null}
        </div>
        {caller || callee ? (
          <Inline gap="sm">
            <span className="text-xs text-muted-foreground">调用方：{caller || "-"}</span>
            <span className="text-xs text-muted-foreground">→</span>
            <span className="text-xs text-muted-foreground">提供方：{callee || "-"}</span>
          </Inline>
        ) : null}
        <CopyableCodeBlock title="请求 Schema" code={requestSchema} />
        <CopyableCodeBlock title="响应 Schema" code={responseSchema} />
        {errorCodes.length > 0 ? (
          <div className="mirror-kv-list" role="table" aria-label="错误码表">
            <div className="mirror-kv-head" role="row">
              <span role="columnheader">错误码</span>
              <span role="columnheader">说明</span>
            </div>
            {errorCodes.map((e, i) => (
              <div key={i} className="mirror-kv-row" role="row">
                <span role="cell"><code>{asStr(e.code)}</code></span>
                <span role="cell">{asStr(e.desc)}</span>
              </div>
            ))}
          </div>
        ) : null}
      </Stack>
    )
  }

  if (category === "rules") {
    const ruleKind = asStr(payload.ruleKind)
    const fromTo = asStr(payload.fromTo)
    const why = asStr(payload.why)
    const formula = asStr(payload.formula)
    const pseudocode = asStr(payload.pseudocode)
    const myths = asRecArr(payload.myths)
    return (
      <Stack gap="sm">
        <div className="mirror-meta-bar">
          {ruleKind ? <Badge variant="secondary">规则类型：{ruleKind}</Badge> : null}
          {fromTo ? <span>路径：{fromTo}</span> : null}
        </div>
        {why ? <div className="text-sm">设计原因：{why}</div> : null}
        <CopyableCodeBlock title="公式 / 表达式" code={formula} />
        <CopyableCodeBlock title="标准伪代码" code={pseudocode} />
        {myths.length > 0 ? (
          <Stack gap="xs">
            {myths.map((m, i) => (
              <div key={i} className="fa-warn-box">
                <div className="text-xs font-semibold">误区：{asStr(m.no)}</div>
                <div className="text-xs font-semibold">真相：{asStr(m.yes)}</div>
                {asStr(m.detail) ? <div className="text-xs">{asStr(m.detail)}</div> : null}
              </div>
            ))}
          </Stack>
        ) : null}
      </Stack>
    )
  }

  return null
}
