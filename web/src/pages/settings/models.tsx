import * as React from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { CopyIcon, PencilIcon, PlusIcon, RefreshCwIcon, Trash2Icon } from "lucide-react"
import { useConfirm } from "@/components/blocks/confirm"
import { notify } from "@/components/blocks/notify"
import { EmptyState, RowsSkeleton } from "@/components/blocks/state-boundary"
import { StatusBadge } from "@/components/blocks/status-badge"
import { Inline, Panel, Row, Rows, Section, Stack } from "@/components/blocks/surfaces"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { useApp } from "@/context/app-context"
import {
  checkProviderInstance,
  deleteProviderInstance,
  getProviderCatalogStatus,
  syncProviderCatalog,
} from "@/lib/api"
import {
  formatInstanceModelSummary,
  isLikelyEmbeddingModel,
  isOpenAICompatibleInstance,
  resolveLinkedModelSelection,
  resolveOptionalModelBinding,
  type ResolvedOptionalModelBinding,
} from "@/lib/instance-models"
import type { ProviderCheckResult, ProviderInstance } from "@/types"
import { HarnessRuntimeSection } from "./harness"
import { ProviderDialog } from "./provider-dialog"
import { SettingRow, useCatalogModelNames, useSettingsSave } from "./shared"

const EMPTY_OPTION_VALUE = "__empty__"
const MISSING_INSTANCE_VALUE = "__missing__"

function OptionalModelBindingSection({
  title,
  description,
  rowsLabel,
  instanceLabel,
  instanceAriaLabel,
  instanceDescription,
  modelLabel,
  modelAriaLabel,
  modelDescription,
  emptyOptionLabel,
  emptyModelPlaceholder,
  instances,
  binding,
  isCompatible,
  incompatibleTag,
  incompatibleWarning,
  onClear,
  onSelectInstance,
  onSelectModel,
  extraRows,
}: {
  title: string
  description: string
  rowsLabel: string
  instanceLabel: string
  instanceAriaLabel: string
  instanceDescription: string
  modelLabel: string
  modelAriaLabel: string
  modelDescription: string
  emptyOptionLabel: string
  emptyModelPlaceholder: string
  instances: readonly ProviderInstance[]
  binding: ResolvedOptionalModelBinding
  isCompatible?: (instance: ProviderInstance) => boolean
  incompatibleTag?: string
  incompatibleWarning?: string
  onClear: () => void
  onSelectInstance: (instanceId: string) => void
  onSelectModel: (instanceId: string, modelId: string) => void
  extraRows?: React.ReactNode
}) {
  const catalogNames = useCatalogModelNames(binding.instance?.catalog_id)
  const selectedInstanceValue = binding.missingInstance
    ? MISSING_INSTANCE_VALUE
    : binding.instance
      ? binding.instance.id
      : EMPTY_OPTION_VALUE

  const resolvedInstanceDescription = binding.missingInstance
    ? `当前配置的实例「${binding.rawInstanceId}」已不存在，请重新选择或重置为「${emptyOptionLabel}」`
    : binding.incompatibleInstance && incompatibleWarning
      ? incompatibleWarning
      : instanceDescription

  const resolvedModelDescription =
    binding.incompatibleInstance && incompatibleWarning
      ? incompatibleWarning
      : binding.instance && binding.availableModels.length === 0 && binding.legacyModel === ""
        ? "当前实例尚未选择模型，请先在上方编辑该实例"
        : binding.legacyModel !== ""
          ? `当前已存模型「${binding.legacyModel}」不在该实例的模型列表中，可从下拉切换或去上方实例补充`
          : modelDescription

  const modelPlaceholder = !binding.instance
    ? emptyModelPlaceholder
    : binding.incompatibleInstance
      ? "当前实例不支持"
      : binding.availableModels.length === 0 && binding.legacyModel === ""
        ? "实例未选模型"
        : "选择模型"

  return (
    <Section size="lg" gap="lg" title={title} description={description}>
      <Panel padding="none">
        <Rows label={rowsLabel}>
          <SettingRow
            label={instanceLabel}
            description={resolvedInstanceDescription}
            control={
              <Select
                value={selectedInstanceValue}
                disabled={instances.length === 0 && !binding.missingInstance}
                onValueChange={(nextValue) => {
                  if (nextValue === EMPTY_OPTION_VALUE) {
                    onClear()
                    return
                  }
                  if (nextValue === MISSING_INSTANCE_VALUE) return
                  onSelectInstance(nextValue)
                }}
              >
                <SelectTrigger aria-label={instanceAriaLabel} className="w-56 max-sm:w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={EMPTY_OPTION_VALUE}>{emptyOptionLabel}</SelectItem>
                  {binding.missingInstance ? (
                    <SelectItem value={MISSING_INSTANCE_VALUE} disabled>
                      {`已失效实例（${binding.rawInstanceId}）`}
                    </SelectItem>
                  ) : null}
                  {instances.map((instance) => {
                    const compatible = isCompatible ? isCompatible(instance) : true
                    return (
                      <SelectItem key={instance.id} value={instance.id} disabled={!compatible}>
                        {!compatible && incompatibleTag
                          ? `${instance.name}（${incompatibleTag}）`
                          : instance.name}
                      </SelectItem>
                    )
                  })}
                </SelectContent>
              </Select>
            }
          />
          <SettingRow
            label={modelLabel}
            description={resolvedModelDescription}
            control={
              <Select
                value={binding.selectedModel}
                disabled={
                  !binding.instance ||
                  binding.incompatibleInstance ||
                  (binding.availableModels.length === 0 && binding.legacyModel === "")
                }
                onValueChange={(value) => {
                  if (!binding.instance) return
                  onSelectModel(binding.instance.id, value)
                }}
              >
                <SelectTrigger aria-label={modelAriaLabel} className="w-56 max-sm:w-full">
                  <SelectValue placeholder={modelPlaceholder} />
                </SelectTrigger>
                <SelectContent>
                  {binding.legacyModel !== "" ? (
                    <SelectItem value={binding.legacyModel}>
                      {`${binding.legacyModel}（当前已存，未在实例列表中）`}
                    </SelectItem>
                  ) : null}
                  {binding.availableModels.map((modelId) => {
                    const label = catalogNames.get(modelId)
                    return (
                      <SelectItem key={modelId} value={modelId}>
                        {label && label !== modelId ? `${label} (${modelId})` : modelId}
                      </SelectItem>
                    )
                  })}
                </SelectContent>
              </Select>
            }
          />
          {extraRows}
        </Rows>
      </Panel>
    </Section>
  )
}

function ProviderInstances({ onSaved }: { onSaved: () => Promise<void> }) {
  const confirm = useConfirm()
  const queryClient = useQueryClient()
  const { instances, providers } = useApp()
  const [checks, setChecks] = React.useState<Record<string, ProviderCheckResult>>({})
  const [dialogState, setDialogState] = React.useState<{
    open: boolean
    mode: "create" | "edit" | "copy"
    seed?: ProviderInstance | undefined
  }>({ open: false, mode: "create" })

  const catalogStatus = useQuery({
    queryKey: ["provider-catalog-status"],
    queryFn: getProviderCatalogStatus,
  })

  const syncCatalog = useMutation({
    mutationFn: syncProviderCatalog,
    onSuccess: async (status) => {
      notify.success(`已同步 ${status.provider_count} 个供应商 / ${status.model_count} 个模型`)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["provider-catalog-status"] }),
        queryClient.invalidateQueries({ queryKey: ["providers"] }),
        queryClient.invalidateQueries({ queryKey: ["provider-models"] }),
      ])
    },
    onError: (error) => notify.error(error, "同步 models.dev 失败"),
  })

  const check = useMutation({
    mutationFn: checkProviderInstance,
    onSuccess: (result, id) => setChecks((current) => ({ ...current, [id]: result })),
    onError: (error) => notify.error(error, "检查失败"),
  })

  const remove = useMutation({
    mutationFn: deleteProviderInstance,
    onSuccess: async () => {
      notify.success("已删除实例")
      await onSaved()
    },
    onError: (error) => notify.error(error, "删除失败"),
  })

  return (
    <Stack gap="md">
      <Panel padding="none">
        {instances.length === 0 ? (
          <EmptyState
            title="还没有 Provider 实例"
            description="添加一个实例并选择模型后，即可在默认模型与对话中使用。"
            action={
              <Button
                size="sm"
                variant="outline"
                onClick={() => setDialogState({ open: true, mode: "create" })}
              >
                <PlusIcon />
                添加实例
              </Button>
            }
          />
        ) : null}
        <Rows label="Provider 实例">
          {instances.map((instance) => {
            const models = instance.models ?? []
            const primaryModel = models[0] ?? ""
            const extraCount = Math.max(0, models.length - 1)
            return (
              <Row key={instance.id}>
                <div className="min-w-0 flex-1">
                  <Inline gap="sm">
                    <span className="truncate text-sm font-medium">{instance.name}</span>
                    {models.length === 0 ? (
                      <Badge variant="outline">未选模型</Badge>
                    ) : null}
                  </Inline>
                  <div
                    className="truncate text-xs text-muted-foreground"
                    title={models.length > 0 ? models.join(", ") : undefined}
                  >
                    {instance.catalog_id}
                    {instance.api_format ? ` (${instance.api_format})` : ""}
                    {primaryModel ? ` · ${primaryModel}` : ""}
                    {extraCount > 0 ? ` 另 ${extraCount} 个` : ""}
                    {` · ${instance.base_url || "默认地址"} · ${instance.api_key_masked || "未设置 key"}`}
                  </div>
                </div>
                {checks[instance.id] ? (
                  <StatusBadge status={checks[instance.id]?.status === "ok" ? "ok" : "error"} />
                ) : null}
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => check.mutate(instance.id)}
                  disabled={check.isPending}
                >
                  检查
                </Button>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  title={`编辑 ${instance.name}`}
                  aria-label={`编辑 ${instance.name}`}
                  onClick={() => setDialogState({ open: true, mode: "edit", seed: instance })}
                >
                  <PencilIcon />
                </Button>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  title={`复制 ${instance.name}`}
                  aria-label={`复制 ${instance.name}`}
                  onClick={() => setDialogState({ open: true, mode: "copy", seed: instance })}
                >
                  <CopyIcon />
                </Button>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={`删除 ${instance.name}`}
                  onClick={async () => {
                    const ok = await confirm({
                      title: `删除 Provider 实例「${instance.name}」？`,
                      description: "使用该实例的会话需要重新选择模型。",
                      confirmLabel: "删除",
                      destructive: true,
                    })
                    if (ok) remove.mutate(instance.id)
                  }}
                >
                  <Trash2Icon />
                </Button>
              </Row>
            )
          })}
        </Rows>
      </Panel>

      <Stack direction="row" gap="sm" justify="between" align="center">
        {instances.length > 0 ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => setDialogState({ open: true, mode: "create" })}
          >
            <PlusIcon />
            添加实例
          </Button>
        ) : (
          <span />
        )}
        <Inline gap="sm">
          <span className="text-xs text-muted-foreground">
            {catalogStatus.data
              ? `models.dev 目录：${catalogStatus.data.provider_count} 供应商 / ${catalogStatus.data.model_count} 模型` +
                (catalogStatus.data.synced_at
                  ? ""
                  : "（内置快照）")
              : "正在检查目录状态…"}
          </span>
          <Button
            size="sm"
            variant="ghost"
            disabled={syncCatalog.isPending}
            onClick={() => syncCatalog.mutate()}
          >
            <RefreshCwIcon className={syncCatalog.isPending ? "animate-spin" : ""} />
            {syncCatalog.isPending ? "同步中…" : "同步 models.dev"}
          </Button>
        </Inline>
      </Stack>

      <ProviderDialog
        open={dialogState.open}
        onOpenChange={(open) => setDialogState((cur) => ({ ...cur, open }))}
        mode={dialogState.mode}
        seed={dialogState.seed}
        providers={providers}
        catalogStatus={catalogStatus.data}
        onSyncCatalog={() => syncCatalog.mutate()}
        syncingCatalog={syncCatalog.isPending}
        onSaved={onSaved}
      />
    </Stack>
  )
}

export function ModelsSection() {
  const { settings, instances, refresh } = useApp()
  const save = useSettingsSave()

  if (settings === undefined) return <RowsSkeleton rows={6} />

  const defaultBinding = resolveOptionalModelBinding(
    instances,
    settings.last_instance_id,
    settings.last_model,
  )
  const defaultSummary = formatInstanceModelSummary(
    defaultBinding.instance,
    defaultBinding.selectedModel,
  )

  const jobBinding = resolveOptionalModelBinding(
    instances,
    settings.job_instance_id,
    settings.job_model,
  )
  const effectiveJobSummary = jobBinding.instance
    ? formatInstanceModelSummary(jobBinding.instance, jobBinding.effectiveModel)
    : defaultSummary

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

  return (
    <>
      <Section
        size="lg"
        gap="lg"
        title="Provider 实例"
        description="从 models.dev 或自定义端点配置，并选择要使用的模型；下方对话 Harness、后台摄入、自动评审与 Embedding 共用此实例池。"
      >
        <ProviderInstances onSaved={refresh} />
      </Section>

      <HarnessRuntimeSection />

      <OptionalModelBindingSection
        title="后台摄入任务模型"
        description="异步摄入与知识整理任务使用的模型，不受对话侧 ACP 选择影响。"
        rowsLabel="后台摄入任务模型"
        instanceLabel="摄入任务 Provider 实例"
        instanceAriaLabel="摄入任务 Provider 实例"
        instanceDescription="后台整理任务使用的实例；默认沿用当前对话默认模型"
        modelLabel="摄入任务模型"
        modelAriaLabel="摄入任务模型"
        modelDescription="后台整理任务使用的模型"
        emptyOptionLabel="沿用默认"
        emptyModelPlaceholder={`沿用默认（${defaultSummary}）`}
        instances={instances}
        binding={jobBinding}
        onClear={() => save.mutate({ job_instance_id: "", job_model: "" })}
        onSelectInstance={(nextId) =>
          save.mutate({
            job_instance_id: nextId,
            job_model: resolveLinkedModelSelection(instances, nextId, settings.job_model),
          })
        }
        onSelectModel={(instId, modelId) =>
          save.mutate({ job_instance_id: instId, job_model: modelId })
        }
      />

      <OptionalModelBindingSection
        title="自动评审模型"
        description="自动摄入审阅模式设为 auto 时使用的评审模型；默认复用当前后台摄入任务模型。"
        rowsLabel="自动评审模型"
        instanceLabel="自动评审 Provider 实例"
        instanceAriaLabel="自动评审 Provider 实例"
        instanceDescription="不单独指定时复用当前后台摄入任务所用的 Provider 实例"
        modelLabel="自动评审模型"
        modelAriaLabel="自动评审模型"
        modelDescription="自动评审任务使用的模型；切换实例时自动联动可用模型"
        emptyOptionLabel="复用摄入任务实例"
        emptyModelPlaceholder={`复用摄入任务模型（${effectiveJobSummary}）`}
        instances={instances}
        binding={autoReviewBinding}
        onClear={() => save.mutate({ auto_review_instance_id: "", auto_review_model: "" })}
        onSelectInstance={(nextId) =>
          save.mutate({
            auto_review_instance_id: nextId,
            auto_review_model: resolveLinkedModelSelection(
              instances,
              nextId,
              settings.auto_review_model ?? "",
            ),
          })
        }
        onSelectModel={(instId, modelId) =>
          save.mutate({ auto_review_instance_id: instId, auto_review_model: modelId })
        }
      />

      <OptionalModelBindingSection
        title="Embedding 模型"
        description="用于 chunk 向量化与语义/混合检索；仅支持 OpenAI 兼容协议的 Provider 实例。"
        rowsLabel="Embedding 模型"
        instanceLabel="Embedding Provider 实例"
        instanceAriaLabel="Embedding Provider 实例"
        instanceDescription="选择用于向量化的 OpenAI 兼容 Provider 实例；设为未启用则关闭向量化"
        modelLabel="Embedding 模型"
        modelAriaLabel="Embedding 模型"
        modelDescription="用于生成 chunk 向量的模型；切换实例时优先匹配含 embed 的模型"
        emptyOptionLabel="未启用"
        emptyModelPlaceholder="未启用"
        instances={instances}
        binding={embeddingBinding}
        isCompatible={isOpenAICompatibleInstance}
        incompatibleTag="仅支持 OpenAI 兼容"
        incompatibleWarning="当前实例不是 OpenAI 兼容协议，Embedding 仅支持 OpenAI 兼容端点，请更换实例或设为未启用"
        onClear={() => save.mutate({ embedding_instance_id: "", embedding_model: "" })}
        onSelectInstance={(nextId) =>
          save.mutate({
            embedding_instance_id: nextId,
            embedding_model: resolveLinkedModelSelection(
              instances,
              nextId,
              settings.embedding_model ?? "",
              isLikelyEmbeddingModel,
            ),
          })
        }
        onSelectModel={(instId, modelId) =>
          save.mutate({ embedding_instance_id: instId, embedding_model: modelId })
        }
        extraRows={
          <SettingRow
            label="自动生成向量"
            description="默认开启；文档新增、更新或摄入完成后由服务端后台异步生成 chunk 向量，覆盖全部空间"
            control={
              <Switch
                aria-label="自动生成向量"
                checked={
                  settings.embedding_auto_enabled !== false &&
                  settings.embedding_auto_enabled !== "false"
                }
                onCheckedChange={(value) => save.mutate({ embedding_auto_enabled: value })}
              />
            }
          />
        }
      />
    </>
  )
}
