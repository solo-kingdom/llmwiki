import { describe, expect, it } from "vitest";
import { defaultHarnixSettings } from "harnix";
import type { Store } from "../store/interfaces.js";
import type { ModelInfo, ProviderInfo, ProviderInstance } from "../store/types.js";
import { loadSnapshot } from "./provider_snapshot.js";
import {
  LEGACY_PI_DEFAULT_MAX_TOKENS,
  resolveContextWindow,
  resolveEffectiveSettingsMaxTokens,
  resolveModelMetadata,
  resolveTurnMaxTokens,
} from "./model_limits.js";

function makeModel(overrides: Partial<ModelInfo> = {}): ModelInfo {
  return {
    provider_id: "minimax",
    model_id: "MiniMax-M2.5",
    name: "MiniMax M2.5",
    family: "minimax",
    context_limit: 200_000,
    output_limit: 65_536,
    cost_input: 0,
    cost_output: 0,
    reasoning: true,
    tool_call: true,
    attachment: false,
    modalities: "text",
    ...overrides,
  };
}

function makeMockStore(opts: {
  instances?: Record<string, ProviderInstance>;
  modelsByProvider?: Record<string, ModelInfo[]>;
  providers?: ProviderInfo[];
}): Store {
  return {
    getProviderInstance: async (id: string) => opts.instances?.[id] ?? null,
    listModelsByProvider: async (providerId: string) => opts.modelsByProvider?.[providerId] ?? [],
    listProviders: async () => opts.providers ?? [],
  } as unknown as Store;
}

describe("model_limits", () => {
  it("resolves metadata from db_catalog (exact, case-insensitive, -cn strip, and cross-catalog)", async () => {
    const minimaxModel = makeModel({
      provider_id: "minimax",
      model_id: "MiniMax-M2.5",
      context_limit: 204_800,
      output_limit: 65_536,
      reasoning: true,
    });
    const otherModel = makeModel({
      provider_id: "anthropic",
      model_id: "claude-sonnet-4-5",
      context_limit: 200_000,
      output_limit: 64_000,
      reasoning: true,
    });
    const store = makeMockStore({
      instances: {
        inst_minimax: {
          id: "inst_minimax",
          name: "MiniMax",
          catalog_id: "minimax",
          api_format: "anthropic",
          api_key: "sk-test",
          base_url: "https://api.minimaxi.com/anthropic",
          models: ["MiniMax-M2.5"],
          created_at: "",
          updated_at: "",
        },
        inst_minimax_cn: {
          id: "inst_minimax_cn",
          name: "MiniMax CN",
          catalog_id: "minimax-cn",
          api_format: "anthropic",
          api_key: "sk-test",
          base_url: "https://api.minimaxi.com/anthropic",
          models: ["MiniMax-M2.5"],
          created_at: "",
          updated_at: "",
        },
        inst_custom: {
          id: "inst_custom",
          name: "Custom",
          catalog_id: "custom-proxy",
          api_format: "anthropic",
          api_key: "sk-test",
          base_url: "https://proxy.example.com",
          models: ["claude-sonnet-4-5"],
          created_at: "",
          updated_at: "",
        },
      },
      modelsByProvider: {
        minimax: [minimaxModel],
        anthropic: [otherModel],
      },
      providers: [
        {
          id: "minimax",
          name: "MiniMax",
          api_base: "",
          api_format: "anthropic",
          env_key: "",
          doc_url: "",
          npm: "",
        },
        {
          id: "anthropic",
          name: "Anthropic",
          api_base: "",
          api_format: "anthropic",
          env_key: "",
          doc_url: "",
          npm: "",
        },
      ],
    });

    // Exact match
    expect(await resolveModelMetadata(store, "inst_minimax", "MiniMax-M2.5")).toEqual({
      contextLimit: 204_800,
      outputLimit: 65_536,
      reasoning: true,
      source: "db_catalog",
    });

    // Case-insensitive match
    expect(await resolveModelMetadata(store, "inst_minimax", "minimax-m2.5")).toEqual({
      contextLimit: 204_800,
      outputLimit: 65_536,
      reasoning: true,
      source: "db_catalog",
    });

    // -cn suffix strip fallback on catalog_id (minimax-cn -> minimax)
    expect(await resolveModelMetadata(store, "inst_minimax_cn", "MiniMax-M2.5")).toEqual({
      contextLimit: 204_800,
      outputLimit: 65_536,
      reasoning: true,
      source: "db_catalog",
    });

    // Cross-catalog fallback when instance catalog_id has no direct match
    expect(await resolveModelMetadata(store, "inst_custom", "claude-sonnet-4-5")).toEqual({
      contextLimit: 200_000,
      outputLimit: 64_000,
      reasoning: true,
      source: "db_catalog",
    });
  });

  it("falls back to models.dev snapshot and then unknown fallback", async () => {
    const snap = loadSnapshot();
    const sample = snap.models.find((m) => m.output_limit > 0 && m.context_limit > 0);
    expect(sample).toBeDefined();

    if (sample) {
      const fromSnap = await resolveModelMetadata(null, "", sample.model_id);
      expect(fromSnap.source).toBe("snapshot");
      expect(fromSnap.outputLimit).toBe(sample.output_limit);
      expect(fromSnap.contextLimit).toBe(sample.context_limit);
    }

    const unknown = await resolveModelMetadata(null, "", "nonexistent-model-xyz-999");
    expect(unknown).toEqual({
      contextLimit: 0,
      outputLimit: 0,
      reasoning: false,
      source: "fallback",
    });
  });

  it("treats legacy pi.maxTokens === 4096 as unset while preserving custom values", () => {
    const defaults = defaultHarnixSettings();
    expect(LEGACY_PI_DEFAULT_MAX_TOKENS).toBe(4_096);
    expect(resolveEffectiveSettingsMaxTokens("pi", defaults)).toBeUndefined();

    const customPi = {
      ...defaults,
      pi: { ...defaults.pi, maxTokens: 12_345 },
    };
    expect(resolveEffectiveSettingsMaxTokens("pi", customPi)).toBe(12_345);

    const customNative = {
      ...defaults,
      native: { ...defaults.native, maxTokens: 8_192 },
    };
    expect(resolveEffectiveSettingsMaxTokens("native", customNative)).toBe(8_192);
  });

  it("computes per-turn maxTokens with scene ceilings, outputLimit clamping, and explicit overrides", () => {
    const largeReasoningMeta = {
      contextLimit: 200_000,
      outputLimit: 131_072,
      reasoning: true,
      source: "db_catalog" as const,
    };
    const smallNonReasoningMeta = {
      contextLimit: 128_000,
      outputLimit: 8_192,
      reasoning: false,
      source: "db_catalog" as const,
    };

    expect(
      resolveTurnMaxTokens({ purpose: "generation", modelMeta: largeReasoningMeta }),
    ).toBe(65_536);
    expect(
      resolveTurnMaxTokens({ purpose: "analysis", modelMeta: largeReasoningMeta }),
    ).toBe(32_768);
    expect(
      resolveTurnMaxTokens({ purpose: "plan", modelMeta: largeReasoningMeta }),
    ).toBe(32_768);
    expect(
      resolveTurnMaxTokens({ purpose: "session", modelMeta: largeReasoningMeta }),
    ).toBe(32_768);
    expect(
      resolveTurnMaxTokens({
        purpose: "session",
        modelMeta: { ...largeReasoningMeta, reasoning: false },
      }),
    ).toBe(16_384);

    // Clamped by smaller outputLimit
    expect(
      resolveTurnMaxTokens({ purpose: "generation", modelMeta: smallNonReasoningMeta }),
    ).toBe(8_192);

    // Fallback when no catalog metadata exists
    expect(resolveTurnMaxTokens({ purpose: "generation", modelMeta: null })).toBe(32_768);
    expect(resolveTurnMaxTokens({ purpose: "plan", modelMeta: null })).toBe(16_384);
    expect(resolveTurnMaxTokens({ purpose: "session", modelMeta: null })).toBe(16_384);

    // Explicit override clamped to outputLimit when known
    expect(
      resolveTurnMaxTokens({
        purpose: "session",
        modelMeta: smallNonReasoningMeta,
        explicitOverride: 12_345,
      }),
    ).toBe(8_192);
    expect(
      resolveTurnMaxTokens({
        purpose: "session",
        modelMeta: largeReasoningMeta,
        explicitOverride: 12_345,
      }),
    ).toBe(12_345);
    expect(
      resolveTurnMaxTokens({
        purpose: "session",
        modelMeta: null,
        explicitOverride: 12_345,
      }),
    ).toBe(12_345);
  });

  it("resolves context window from modelMeta or fallback", () => {
    expect(
      resolveContextWindow(
        { contextLimit: 200_000, outputLimit: 65_536, reasoning: true, source: "db_catalog" },
        128_000,
      ),
    ).toBe(200_000);
    expect(
      resolveContextWindow(
        { contextLimit: 0, outputLimit: 0, reasoning: false, source: "fallback" },
        128_000,
      ),
    ).toBe(128_000);
    expect(resolveContextWindow(null, 64_000)).toBe(64_000);
  });
});
