import * as React from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ChevronsDownIcon, DownloadIcon, RefreshCwIcon, Trash2Icon } from "lucide-react"
import { LogView, type LogLine } from "@/components/blocks/log-view"
import { useConfirm } from "@/components/blocks/confirm"
import { notify } from "@/components/blocks/notify"
import { Body, Page, ScrollRegion, Toolbar } from "@/components/blocks/surfaces"
import { EmptyState, ErrorState, RowsSkeleton } from "@/components/blocks/state-boundary"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { useAuth } from "@/context/auth-context"
import { clearActivityLogs, listActivityLogs } from "@/lib/api"
import type { ActivityLog } from "@/types"

const LEVELS = ["all", "debug", "info", "warn", "error"]
const CATEGORIES = ["all", "system", "ingest", "review", "document", "provider", "mcp", "acp", "api"]

function toLine(log: ActivityLog): LogLine {
  const detail = log.details ? safeParse(log.details) : undefined
  return {
    id: String(log.id),
    time: log.created_at,
    level: log.level as LogLine["level"],
    text: `[${log.category}] ${log.message || log.action}`,
    detail: detail ?? { action: log.action, resource: `${log.resource_type}:${log.resource_id}`, source: log.source, status: log.status },
  }
}

function safeParse(raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch {
    return raw
  }
}

export function LogsPage() {
  const confirm = useConfirm()
  const queryClient = useQueryClient()
  const { activeSpaceId } = useAuth()
  const [level, setLevel] = React.useState("all")
  const [category, setCategory] = React.useState("all")
  const [limit, setLimit] = React.useState(200)

  const logs = useQuery({
    queryKey: ["activity-logs", activeSpaceId, category, level, limit],
    queryFn: () => listActivityLogs({
      limit,
      offset: 0,
      ...(category !== "all" ? { category } : {}),
      ...(level !== "all" ? { level } : {}),
    }),
    refetchInterval: 15_000,
  })

  const clear = useMutation({
    mutationFn: clearActivityLogs,
    onSuccess: async (result) => {
      notify.success(`已清空 ${result.deleted_count} 条日志`)
      await queryClient.invalidateQueries({ queryKey: ["activity-logs"] })
    },
    onError: (error) => notify.error(error, "清空失败"),
  })

  const lines = React.useMemo(() => (logs.data?.logs ?? []).map(toLine), [logs.data])

  const exportLogs = () => {
    const blob = new Blob([JSON.stringify(logs.data?.logs ?? [], null, 2)], { type: "application/json" })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement("a")
    anchor.href = url
    anchor.download = `llmwiki-activity-${new Date().toISOString().slice(0, 10)}.json`
    anchor.click()
    URL.revokeObjectURL(url)
  }

  return (
    <Page
      title="活动日志"
      layout="fill"
      toolbar={
        <Toolbar>
          <Select value={category} onValueChange={setCategory}>
            <SelectTrigger size="sm" aria-label="按分类筛选"><SelectValue /></SelectTrigger>
            <SelectContent>
              {CATEGORIES.map((item) => <SelectItem key={item} value={item}>{item === "all" ? "全部分类" : item}</SelectItem>)}
            </SelectContent>
          </Select>
          <Select value={level} onValueChange={setLevel}>
            <SelectTrigger size="sm" aria-label="按级别筛选"><SelectValue /></SelectTrigger>
            <SelectContent>
              {LEVELS.map((item) => <SelectItem key={item} value={item}>{item === "all" ? "全部级别" : item}</SelectItem>)}
            </SelectContent>
          </Select>
        </Toolbar>
      }
      actions={[
        { label: "加载更多", icon: <ChevronsDownIcon />, disabled: limit >= 500, onSelect: () => setLimit((value) => Math.min(value + 200, 500)) },
        { label: "刷新", icon: <RefreshCwIcon />, iconOnly: true, onSelect: () => void logs.refetch() },
        { label: "导出", icon: <DownloadIcon />, iconOnly: true, onSelect: exportLogs },
        {
          label: "清空日志",
          icon: <Trash2Icon />,
          destructive: true,
          onSelect: () => void (async () => {
            const ok = await confirm({
              title: "清空全部活动日志？",
              description: "该操作不可撤销。",
              confirmLabel: "清空",
              destructive: true,
            })
            if (ok) clear.mutate()
          })(),
        },
      ]}
      inlineMax={3}
    >
      {logs.isError ? (
        <ScrollRegion name="logs" label="活动日志">
          <Body>
            <ErrorState error={logs.error} onRetry={() => void logs.refetch()} />
          </Body>
        </ScrollRegion>
      ) : logs.isLoading ? (
        <ScrollRegion name="logs" label="活动日志">
          <Body>
            <RowsSkeleton rows={6} />
          </Body>
        </ScrollRegion>
      ) : lines.length === 0 ? (
        <ScrollRegion name="logs" label="活动日志">
          <Body>
            <EmptyState title="暂无活动日志" description="系统操作与摄入任务会记录在这里。" />
          </Body>
        </ScrollRegion>
      ) : (
        <div className="llmwiki-jobs-shell">
          <LogView
            lines={lines}
            height="fill"
            follow={false}
            filterPlaceholder="过滤日志"
            className="bg-card llmwiki-logs [&_input]:max-sm:max-w-40"
          />
        </div>
      )}
    </Page>
  )
}
