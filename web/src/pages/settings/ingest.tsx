import { AppLink } from "@/components/blocks/router"
import { RowsSkeleton } from "@/components/blocks/state-boundary"
import { Panel, Rows, Section } from "@/components/blocks/surfaces"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { useApp } from "@/context/app-context"
import {
  formatInstanceModelSummary,
  isOpenAICompatibleInstance,
  resolveOptionalModelBinding,
} from "@/lib/instance-models"
import { NumberSetting, SettingRow, useSettingsSave } from "./shared"

export function IngestSection() {
  const { settings, instances } = useApp()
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

  return (
    <>
      <Section size="lg" gap="lg" title="摄入与检索" description="内容切分、目录与审阅策略及后台并发控制。">
      <Panel padding="none">
        <Rows label="摄入设置">
          <NumberSetting label="最大 token" value={settings.max_tokens} defaultValue={4096} onSave={(value) => save.mutate({ max_tokens: value })} />
          <NumberSetting label="温度" step="0.1" value={settings.temperature} defaultValue={0.7} onSave={(value) => save.mutate({ temperature: value })} />
          <NumberSetting label="Chunk 大小" value={settings.chunk_size} defaultValue={512} onSave={(value) => save.mutate({ chunk_size: value })} />
          <NumberSetting label="Chunk 重叠" value={settings.chunk_overlap} defaultValue={128} onSave={(value) => save.mutate({ chunk_overlap: value })} />
          <SettingRow
            label="主题目录写入策略（当前空间）"
            description="作用于当前空间：legacy 兼容旧结构；report 记录旧类型根告警；enforce 禁止新自动页面写入旧类型根或未登记目录"
            control={
              <Select
                value={settings.structure_policy_mode ?? "legacy"}
                onValueChange={(value: "legacy" | "report" | "enforce") => save.mutate({ structure_policy_mode: value })}
              >
                <SelectTrigger aria-label="主题目录写入策略" className="w-52 max-sm:w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="legacy">兼容（legacy）</SelectItem>
                  <SelectItem value="report">仅告警（report）</SelectItem>
                  <SelectItem value="enforce">强制主题目录（enforce）</SelectItem>
                </SelectContent>
              </Select>
            }
          />
          <SettingRow
            label="开放自动建目录域（当前空间）"
            description="允许自动摄入直接新建二级主题组的顶层域（逗号分隔，支持 * 通配；留空按空间模式默认规则）"
            control={
              <Input
                aria-label="开放自动建目录域"
                className="w-52 max-sm:w-full"
                placeholder="例如：products, dev-tools 或 *"
                defaultValue={(settings.open_auto_folder_domains_own ?? []).join(", ")}
                onBlur={(event) => {
                  const raw = event.target.value.trim()
                  const next = raw
                    ? raw.split(/[,\s]+/).map((item) => item.trim()).filter(Boolean)
                    : null
                  save.mutate({ open_auto_folder_domains: next })
                }}
              />
            }
          />
          <SettingRow
            label="空间审阅模式覆盖（当前空间）"
            description="覆写当前空间的自动摄入审阅门禁模式；选择继承时使用下方全局默认"
            control={
              <Select
                value={settings.space_ingest_review_mode || "__inherit__"}
                onValueChange={(value) =>
                  save.mutate({ space_ingest_review_mode: value === "__inherit__" ? "" : (value as "skip" | "manual" | "auto") })
                }
              >
                <SelectTrigger aria-label="空间审阅模式覆盖" className="w-52 max-sm:w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="__inherit__">继承全局默认</SelectItem>
                  <SelectItem value="skip">可跳过（skip）</SelectItem>
                  <SelectItem value="manual">人工评审（manual）</SelectItem>
                  <SelectItem value="auto">自动评审（auto）</SelectItem>
                </SelectContent>
              </Select>
            }
          />
          <SettingRow
            label="档案默认同步策略（当前空间）"
            description="决定档案新建/修改后是否自动防抖提交 Wiki 同步任务（auto / manual / ignore）"
            control={
              <Select
                value={settings.archive_default_sync_policy ?? "manual"}
                onValueChange={(value: "auto" | "manual" | "ignore") => save.mutate({ archive_default_sync_policy: value })}
              >
                <SelectTrigger aria-label="档案默认同步策略" className="w-52 max-sm:w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="manual">手动触发（manual）</SelectItem>
                  <SelectItem value="auto">自动同步（auto）</SelectItem>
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
            label="内容生成语言覆盖（当前空间）"
            description="覆写当前空间生成 Wiki 页面、摘要与评审说明的主语言；选择继承时使用下方全局默认"
            control={
              <Select
                value={settings.space_doc_language || "__inherit__"}
                onValueChange={(value) =>
                  save.mutate({ space_doc_language: value === "__inherit__" ? "" : (value as "zh" | "en") })
                }
              >
                <SelectTrigger aria-label="空间内容生成语言覆盖" className="w-52 max-sm:w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="__inherit__">继承全局默认</SelectItem>
                  <SelectItem value="zh">简体中文</SelectItem>
                  <SelectItem value="en">English</SelectItem>
                </SelectContent>
              </Select>
            }
          />
          <SettingRow
            label="内容生成语言（全局默认）"
            description="未单独覆写时，所有空间生成 Wiki 内容使用的默认主语言"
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
            label="自动摄入审阅模式（全局默认）"
            description="命中页数/concept 阈值或新建非开放域目录时的默认处理方式；auto 异常时安全降级人工，评审模型在「模型与 Harness」中配置"
            control={
              <Select
                value={settings.ingest_review_mode ?? "manual"}
                onValueChange={(value: "skip" | "manual" | "auto") => save.mutate({ ingest_review_mode: value })}
              >
                <SelectTrigger aria-label="自动摄入审阅模式" className="w-52 max-sm:w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="skip">可跳过（skip）</SelectItem>
                  <SelectItem value="manual">人工评审（manual）</SelectItem>
                  <SelectItem value="auto">自动评审（auto）</SelectItem>
                </SelectContent>
              </Select>
            }
          />
          <SettingRow
            label="并行处理摄入任务"
            description="多个任务同时调用模型；写同一页面时会自动排队"
            control={
              <Switch
                aria-label="并行处理摄入任务"
                checked={settings.job_parallel_enabled === true || settings.job_parallel_enabled === "true"}
                onCheckedChange={(value) => save.mutate({ job_parallel_enabled: value })}
              />
            }
          />
          <NumberSetting
            label="最大并发数"
            description="并行处理时同时在跑的任务数（1–32），改动即时生效"
            value={Number(settings.job_max_concurrent) || undefined}
            defaultValue={3}
            onSave={(value) => save.mutate({ job_max_concurrent: value })}
          />
        </Rows>
      </Panel>
    </Section>

    <Section
      size="lg"
      gap="lg"
      title="任务与向量模型"
      description="后台摄入、自动评审与 Embedding 模型已统一收口到「模型与 Harness」设置。"
    >
      <Panel padding="none">
        <Rows label="任务与向量模型">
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
    </>
  )
}
