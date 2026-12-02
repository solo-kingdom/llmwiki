import type { ProviderInstance } from "@/types"

export const MAX_INSTANCE_MODELS = 64
export const MAX_MODEL_ID_LENGTH = 256

export function mergeModelCandidates(
  catalogIds: readonly string[],
  liveIds: readonly string[],
): string[] {
  const result: string[] = []
  for (const raw of [...catalogIds, ...liveIds]) {
    const id = raw.trim()
    if (id !== "" && !result.includes(id)) result.push(id)
  }
  return result
}

export function normalizeSelectedModels(models: readonly string[]): string[] {
  const result: string[] = []
  for (const raw of models) {
    const id = raw.trim()
    if (id === "" || id.length > MAX_MODEL_ID_LENGTH || result.includes(id)) continue
    result.push(id)
    if (result.length >= MAX_INSTANCE_MODELS) break
  }
  return result
}

export function toggleSelectedModel(
  selected: readonly string[],
  modelId: string,
): string[] {
  const id = modelId.trim()
  if (id === "" || id.length > MAX_MODEL_ID_LENGTH) return [...selected]
  if (selected.includes(id)) {
    return selected.filter((item) => item !== id)
  }
  if (selected.length >= MAX_INSTANCE_MODELS) return [...selected]
  return [...selected, id]
}

export function promoteDefaultModel(
  selected: readonly string[],
  modelId: string,
): string[] {
  const id = modelId.trim()
  if (!selected.includes(id)) return [...selected]
  return [id, ...selected.filter((item) => item !== id)]
}

export function removeSelectedModel(
  selected: readonly string[],
  modelId: string,
): string[] {
  return selected.filter((item) => item !== modelId)
}

export function isOpenAICompatibleInstance(
  instance: Pick<ProviderInstance, "api_format">,
): boolean {
  const format = instance.api_format.trim().toLowerCase()
  return format === "" || format === "openai"
}

export function isLikelyEmbeddingModel(modelId: string): boolean {
  return /embed/i.test(modelId)
}

export function resolveLinkedModelSelection(
  instances: readonly Pick<ProviderInstance, "id" | "models">[],
  nextInstanceId: string,
  currentModel: string,
  preferModel?: (modelId: string) => boolean,
): string {
  const target = instances.find((item) => item.id === nextInstanceId)
  if (!target) return ""
  const available = target.models ?? []
  if (available.length === 0) return ""
  if (available.includes(currentModel)) return currentModel
  if (preferModel) {
    const preferred = available.find(preferModel)
    if (preferred !== undefined) return preferred
  }
  return available[0] ?? ""
}

export interface ResolvedOptionalModelBinding {
  rawInstanceId: string
  instance: ProviderInstance | undefined
  missingInstance: boolean
  incompatibleInstance: boolean
  availableModels: string[]
  selectedModel: string
  legacyModel: string
  effectiveModel: string
}

export function resolveOptionalModelBinding(
  instances: readonly ProviderInstance[],
  storedInstanceId: string | undefined,
  storedModel: string | undefined,
  options?: { isCompatible?: (instance: ProviderInstance) => boolean },
): ResolvedOptionalModelBinding {
  const rawInstanceId = (storedInstanceId ?? "").trim()
  const rawModel = (storedModel ?? "").trim()
  const instance = rawInstanceId !== "" ? instances.find((item) => item.id === rawInstanceId) : undefined
  const missingInstance = rawInstanceId !== "" && instance === undefined
  const incompatibleInstance =
    instance !== undefined &&
    options?.isCompatible !== undefined &&
    !options.isCompatible(instance)
  const availableModels = instance?.models ?? []
  const inAvailable =
    instance !== undefined &&
    !incompatibleInstance &&
    rawModel !== "" &&
    availableModels.includes(rawModel)
  const legacyModel =
    instance !== undefined && !incompatibleInstance && rawModel !== "" && !inAvailable
      ? rawModel
      : ""
  const selectedModel = inAvailable ? rawModel : legacyModel
  const effectiveModel =
    instance !== undefined && !incompatibleInstance
      ? selectedModel || (availableModels[0] ?? "")
      : ""

  return {
    rawInstanceId,
    instance,
    missingInstance,
    incompatibleInstance,
    availableModels,
    selectedModel,
    legacyModel,
    effectiveModel,
  }
}

export function formatInstanceModelSummary(
  instance: Pick<ProviderInstance, "name"> | undefined,
  model: string,
): string {
  if (!instance) return "未设置"
  return model ? `${instance.name} / ${model}` : instance.name
}
