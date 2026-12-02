import { describe, expect, it } from "vitest"
import type { ProviderInstance } from "@/types"
import {
  formatInstanceModelSummary,
  isLikelyEmbeddingModel,
  isOpenAICompatibleInstance,
  MAX_INSTANCE_MODELS,
  mergeModelCandidates,
  normalizeSelectedModels,
  promoteDefaultModel,
  removeSelectedModel,
  resolveLinkedModelSelection,
  resolveOptionalModelBinding,
  toggleSelectedModel,
} from "./instance-models"

function makeInstance(overrides: Partial<ProviderInstance> & Pick<ProviderInstance, "id" | "name">): ProviderInstance {
  return {
    catalog_id: "openai",
    api_format: "openai",
    api_key_masked: "sk-***",
    base_url: "https://api.openai.com/v1",
    models: [],
    created_at: "",
    updated_at: "",
    ...overrides,
  }
}

describe("instance-models", () => {
  it("merges catalog and live models without duplicates", () => {
    expect(mergeModelCandidates(["gpt-4o", "o3"], ["o3", "gpt-4.1", " "])).toEqual([
      "gpt-4o",
      "o3",
      "gpt-4.1",
    ])
  })

  it("toggles, promotes, and removes selected models within limit", () => {
    let selected = normalizeSelectedModels(["m1", "m2", "m1"])
    expect(selected).toEqual(["m1", "m2"])
    selected = toggleSelectedModel(selected, "m3")
    expect(selected).toEqual(["m1", "m2", "m3"])
    selected = promoteDefaultModel(selected, "m3")
    expect(selected).toEqual(["m3", "m1", "m2"])
    selected = removeSelectedModel(selected, "m1")
    expect(selected).toEqual(["m3", "m2"])

    const full = Array.from({ length: MAX_INSTANCE_MODELS }, (_, i) => `model-${i}`)
    expect(toggleSelectedModel(full, "extra")).toHaveLength(MAX_INSTANCE_MODELS)
  })

  it("resolves linked model selection when switching provider instances", () => {
    const instances = [
      { id: "inst-a", models: ["gpt-4o", "gpt-4.1"] },
      { id: "inst-b", models: ["deepseek-chat", "gpt-4.1"] },
      { id: "inst-empty", models: [] },
    ]
    expect(resolveLinkedModelSelection(instances, "inst-b", "gpt-4o")).toBe("deepseek-chat")
    expect(resolveLinkedModelSelection(instances, "inst-b", "gpt-4.1")).toBe("gpt-4.1")
    expect(resolveLinkedModelSelection(instances, "inst-empty", "gpt-4o")).toBe("")
  })

  it("prefers embedding models when preferModel is supplied", () => {
    const instances = [
      { id: "inst-a", models: ["gpt-4o", "text-embedding-3-small"] },
      { id: "inst-b", models: ["deepseek-chat", "deepseek-reasoner"] },
    ]
    expect(resolveLinkedModelSelection(instances, "inst-a", "", isLikelyEmbeddingModel)).toBe(
      "text-embedding-3-small",
    )
    expect(resolveLinkedModelSelection(instances, "inst-a", "gpt-4o", isLikelyEmbeddingModel)).toBe(
      "gpt-4o",
    )
    expect(resolveLinkedModelSelection(instances, "inst-b", "", isLikelyEmbeddingModel)).toBe(
      "deepseek-chat",
    )
  })

  it("detects OpenAI-compatible instances and formats summaries", () => {
    expect(isOpenAICompatibleInstance({ api_format: "" })).toBe(true)
    expect(isOpenAICompatibleInstance({ api_format: "openai" })).toBe(true)
    expect(isOpenAICompatibleInstance({ api_format: "OpenAI" })).toBe(true)
    expect(isOpenAICompatibleInstance({ api_format: "anthropic" })).toBe(false)
    expect(isOpenAICompatibleInstance({ api_format: "ollama" })).toBe(false)

    expect(formatInstanceModelSummary(undefined, "gpt-4o")).toBe("未设置")
    expect(formatInstanceModelSummary({ name: "OpenAI" }, "")).toBe("OpenAI")
    expect(formatInstanceModelSummary({ name: "OpenAI" }, "gpt-4o")).toBe("OpenAI / gpt-4o")
  })

  it("resolves optional model bindings across normal, fallback, legacy, missing, and incompatible states", () => {
    const instances = [
      makeInstance({ id: "inst-openai", name: "OpenAI", api_format: "openai", models: ["gpt-4o", "text-embedding-3-small"] }),
      makeInstance({ id: "inst-claude", name: "Claude", api_format: "anthropic", models: ["claude-sonnet-4"] }),
    ]

    expect(resolveOptionalModelBinding(instances, "", "")).toEqual({
      rawInstanceId: "",
      instance: undefined,
      missingInstance: false,
      incompatibleInstance: false,
      availableModels: [],
      selectedModel: "",
      legacyModel: "",
      effectiveModel: "",
    })

    expect(resolveOptionalModelBinding(instances, "inst-openai", "gpt-4o")).toMatchObject({
      missingInstance: false,
      incompatibleInstance: false,
      selectedModel: "gpt-4o",
      legacyModel: "",
      effectiveModel: "gpt-4o",
    })

    expect(resolveOptionalModelBinding(instances, "inst-openai", "")).toMatchObject({
      selectedModel: "",
      legacyModel: "",
      effectiveModel: "gpt-4o",
    })

    expect(resolveOptionalModelBinding(instances, "inst-openai", "custom-legacy-model")).toMatchObject({
      selectedModel: "custom-legacy-model",
      legacyModel: "custom-legacy-model",
      effectiveModel: "custom-legacy-model",
    })

    expect(resolveOptionalModelBinding(instances, "inst-deleted", "gpt-4o")).toMatchObject({
      rawInstanceId: "inst-deleted",
      instance: undefined,
      missingInstance: true,
      incompatibleInstance: false,
      selectedModel: "",
      legacyModel: "",
      effectiveModel: "",
    })

    expect(
      resolveOptionalModelBinding(instances, "inst-claude", "claude-sonnet-4", {
        isCompatible: isOpenAICompatibleInstance,
      }),
    ).toMatchObject({
      missingInstance: false,
      incompatibleInstance: true,
      selectedModel: "",
      legacyModel: "",
      effectiveModel: "",
    })
  })
})
