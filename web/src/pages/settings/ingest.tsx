import { AppLink } from "@/components/blocks/router"
import { RowsSkeleton } from "@/components/blocks/state-boundary"
import { Panel, Rows, Section, Stack } from "@/components/blocks/surfaces"
import { Button } from "@/components/ui/button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { useApp } from "@/context/app-context"
import { useAuth } from "@/context/auth-context"
import {
  formatInstanceModelSummary,
  isOpenAICompatibleInstance,
  resolveOptionalModelBinding,
} from "@/lib/instance-models"
import { NumberSetting, SettingRow, useSettingsSave } from "./shared"

export function IngestSection() {
  const { settings, instances } = useApp()
  const { activeSpace, activeSpaceId } = useAuth()
  const save = useSettingsSave()
  if (settings === undefined) return <RowsSkeleton rows={6} />

  const autoReviewBinding = resolveOptionalModelBinding(
    instances,
    settings.auto_review_instance_id,
    settings.auto_review_model,
  )
  const embeddingBinding = resolveOptionalModelBinding(
    instances,
    settings.embedding_instance_id,
    settings.embedding_model,
    { isCompatible: isOpenAICompatibleInstance },
  )
  const autoReviewSummary = autoReviewBinding.instance
    ? formatInstanceModelSummary(autoReviewBinding.instance, autoReviewBinding.effectiveModel)
    : "复用摄入任务"
  const embeddingSummary =
    embeddingBinding.instance && !embeddingBinding.incompatibleInstance
      ? formatInstanceModelSummary(embeddingBinding.instance, embeddingBinding.effectiveModel)
      : "未启用"

  const parallelEnabled =
    settings.job_parallel_enabled === undefined
      ? true
      : settings.job_parallel_enabled === true || settings.job_parallel_enabled === "true"

  return (
    <Stack gap="lg">
      <Section
        size="lg"
        gap="lg"
        title="摄入与检索（全局默认）"
        description="所有空间共享的默认切分、目录、审阅、档案同步与并发策略；单个空间的个性化覆写请在「空间设置」中配置。"
      >
        <Panel padding="none">
          <Rows label="全局默认策略">
            <SettingRow
              label="内容生成语言"
              description="未在空间中单独覆写时，所有空间生成 Wiki 页面、摘要与评审说明使用的默认主语言"
              control={
                <Select
                  value={settings.doc_language}
                  onValueChange={(value) => save.mutate({ doc_language: value })}
                >
                  <SelectTrigger aria-label="全局内容生成语言" className="w-52 max-sm:w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="zh">简体中文</SelectItem>
                    <SelectItem value="en">English</SelectItem>
                  </SelectContent>
                </Select>
              }
            />
            <SettingRow
              label="主题目录写入策略"
              description="默认 report（校验英文 slug 与旧类型根告警，不拦截规范主题目录）；enforce 禁止自动新建未放行目录；legacy 兼容旧结构"
              control={
                <Select
                  value={settings.structure_policy_mode ?? "report"}
                  onValueChange={(value: "legacy" | "report" | "enforce") => save.mutate({ structure_policy_mode: value })}
                >
                  <SelectTrigger aria-label="全局主题目录写入策略" className="w-52 max-sm:w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="report">规范校验 + 告警（report，推荐）</SelectItem>
                    <SelectItem value="enforce">强制已登记目录（enforce）</SelectItem>
                    <SelectItem value="legacy">兼容旧结构（legacy）</SelectItem>
                  </SelectContent>
                </Select>
              }
            />
            <SettingRow
              label="自动摄入审阅模式"
              description="默认 auto（命中阈值时自动评审，异常安全降级人工）；评审模型可在「模型与 Harness」中单独指定"
              control={
                <Select
                  value={settings.ingest_review_mode ?? "auto"}
                  onValueChange={(value: "skip" | "manual" | "auto") => save.mutate({ ingest_review_mode: value })}
                >
                  <SelectTrigger aria-label="全局自动摄入审阅模式" className="w-52 max-sm:w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto">自动评审（auto，推荐）</SelectItem>
                    <SelectItem value="manual">人工评审（manual）</SelectItem>
                    <SelectItem value="skip">直接落库（skip）</SelectItem>
                  </SelectContent>
                </Select>
              }
            />
            <SettingRow
              label="档案默认同步策略"
              description="默认 auto（上传或修改文本类档案后防抖自动同步 Wiki）；纯归档目录可在档案树中单独标 ignore"
              control={
                <Select
                  value={settings.archive_default_sync_policy ?? "auto"}
                  onValueChange={(value: "auto" | "manual" | "ignore") => save.mutate({ archive_default_sync_policy: value })}
                >
                  <SelectTrigger aria-label="全局档案默认同步策略" className="w-52 max-sm:w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto">自动同步（auto，推荐）</SelectItem>
                    <SelectItem value="manual">手动触发（manual）</SelectItem>
                    <SelectItem value="ignore">忽略（ignore）</SelectItem>
                  </SelectContent>
                </Select>
              }
            />
            <NumberSetting
              label="档案变更防抖窗口（秒）"
              description="同一档案连续编辑合并等待秒数（0–300，默认 20）"
              value={Number(settings.archive_sync_debounce_seconds ?? 20)}
              defaultValue={20}
              onSave={(value) => save.mutate({ archive_sync_debounce_seconds: value })}
            />
            <SettingRow
              label="同主题自动聚类"
              description="Wiki 摄入后若检测到同主题文档聚集或目录过载，自动建立子目录或生成审阅建议"
              control={
                <Select
                  value={settings.auto_cluster_mode ?? "auto"}
                  onValueChange={(value: "auto" | "suggest" | "off") => save.mutate({ auto_cluster_mode: value })}
                >
                  <SelectTrigger aria-label="同主题自动聚类" className="w-52 max-sm:w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto">自动聚类（可于时间线回滚）</SelectItem>
                    <SelectItem value="suggest">生成待审建议（suggest）</SelectItem>
                    <SelectItem value="off">关闭（off）</SelectItem>
                  </SelectContent>
                </Select>
              }
            />
            <NumberSetting
              label="最小成簇页数"
              description="至少几篇同主题页面聚集才触发自动聚类（2–20，默认 3）"
              value={Number(settings.auto_cluster_min_size ?? 3)}
              defaultValue={3}
              onSave={(value) => save.mutate({ auto_cluster_min_size: value })}
            />
            <NumberSetting
              label="目录过载聚类阈值"
              description="单个目录直属页面达到该数量时触发过载聚类检查（5–100，默认 12）"
              value={Number(settings.auto_cluster_overcrowded_threshold ?? 12)}
              defaultValue={12}
              onSave={(value) => save.mutate({ auto_cluster_overcrowded_threshold: value })}
            />
            <SettingRow
              label="并行处理摄入任务"
              description="默认开启；多个任务同时调用模型，写同一页面时自动互斥排队"
              control={
                <Switch
                  aria-label="并行处理摄入任务"
                  checked={parallelEnabled}
                  onCheckedChange={(value) => save.mutate({ job_parallel_enabled: value })}
                />
              }
            />
            <NumberSetting
              label="最大并发数"
              description="并行处理时同时在跑的任务数（1–32，默认 3），改动即时生效"
              value={Number(settings.job_max_concurrent) || undefined}
              defaultValue={3}
              onSave={(value) => save.mutate({ job_max_concurrent: value })}
            />
            <NumberSetting label="最大 token" value={settings.max_tokens} defaultValue={4096} onSave={(value) => save.mutate({ max_tokens: value })} />
            <NumberSetting label="温度" step="0.1" value={settings.temperature} defaultValue={0.7} onSave={(value) => save.mutate({ temperature: value })} />
            <NumberSetting label="Chunk 大小" value={settings.chunk_size} defaultValue={512} onSave={(value) => save.mutate({ chunk_size: value })} />
            <NumberSetting label="Chunk 重叠" value={settings.chunk_overlap} defaultValue={128} onSave={(value) => save.mutate({ chunk_overlap: value })} />
          </Rows>
        </Panel>
      </Section>

      <Section
        size="lg"
        gap="lg"
        title="空间覆写与模型"
        description="按空间调整策略覆盖或配置后台摄入、自动评审与 Embedding 模型。"
      >
        <Panel padding="none">
          <Rows label="关联入口">
            <SettingRow
              label={`单空间策略覆写（当前：${activeSpace?.name ?? activeSpaceId}）`}
              description="为当前空间单独覆写语言、目录策略、审阅模式、档案同步或脱敏词表"
              control={
                <Button size="sm" variant="outline" asChild>
                  <AppLink to="/space/settings?tab=policies">前往空间设置</AppLink>
                </Button>
              }
            />
            <SettingRow
              label="模型配置入口"
              description={`自动评审：${autoReviewSummary} · Embedding：${embeddingSummary}`}
              control={
                <Button size="sm" variant="outline" asChild>
                  <AppLink to="/settings/models">前往模型与 Harness 设置</AppLink>
                </Button>
              }
            />
          </Rows>
        </Panel>
      </Section>
    </Stack>
  )
}
