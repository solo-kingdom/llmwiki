import type { HarnixSettings, HarnessKind } from "harnix";
import type { Store } from "../store/interfaces.js";
import type { ModelInfo } from "../store/types.js";
import { loadSnapshot } from "./provider_snapshot.js";

export const LEGACY_PI_DEFAULT_MAX_TOKENS = 4_096;

export type TurnPurpose =
  | "analysis"
  | "plan"
  | "repair"
  | "review"
  | "generation"
  | "merge"
  | "promote"
  | "attachment"
  | "session";

export interface ResolvedModelMetadata {
  readonly contextLimit: number;
  readonly outputLimit: number;
  readonly reasoning: boolean;
  readonly source: "db_catalog" | "snapshot" | "fallback";
}

const DEFAULT_FALLBACK_METADATA: ResolvedModelMetadata = {
  contextLimit: 0,
  outputLimit: 0,
  reasoning: false,
  source: "fallback",
};

const PURPOSE_LIMITS: Record<
  Exclude<TurnPurpose, "session">,
  { readonly ceiling: number; readonly fallback: number }
> = {
  analysis: { ceiling: 32_768, fallback: 16_384 },
  plan: { ceiling: 32_768, fallback: 16_384 },
  repair: { ceiling: 32_768, fallback: 16_384 },
  review: { ceiling: 32_768, fallback: 16_384 },
  generation: { ceiling: 65_536, fallback: 32_768 },
  merge: { ceiling: 32_768, fallback: 16_384 },
  promote: { ceiling: 32_768, fallback: 16_384 },
  attachment: { ceiling: 32_768, fallback: 16_384 },
};

function matchModelInList(models: readonly ModelInfo[], modelId: string): ModelInfo | null {
  const exact = models.find((m) => m.model_id === modelId);
  if (exact) return exact;
  const lower = modelId.toLowerCase();
  return models.find((m) => m.model_id.toLowerCase() === lower) ?? null;
}

function toResolved(model: ModelInfo, source: "db_catalog" | "snapshot"): ResolvedModelMetadata {
  return {
    contextLimit: model.context_limit > 0 ? model.context_limit : 0,
    outputLimit: model.output_limit > 0 ? model.output_limit : 0,
    reasoning: Boolean(model.reasoning),
    source,
  };
}

/**
 * Resolves model limits from the DB `provider_models_cache` (synced from models.dev)
 * and falls back to the built-in snapshot when the DB cache has no matching entry.
 */
export async function resolveModelMetadata(
  db: Store | null,
  instanceId: string,
  modelId: string,
): Promise<ResolvedModelMetadata> {
  const trimmedModel = modelId.trim();
  if (!trimmedModel) return DEFAULT_FALLBACK_METADATA;

  if (db) {
    let catalogId = "";
    if (instanceId.trim() && typeof db.getProviderInstance === "function") {
      const inst = await db.getProviderInstance(instanceId.trim()).catch(() => null);
      catalogId = inst?.catalog_id?.trim() ?? "";
    }

    if (typeof db.listModelsByProvider === "function") {
      if (catalogId) {
        const catalogModels = await db.listModelsByProvider(catalogId).catch(() => []);
        const matched = matchModelInList(catalogModels, trimmedModel);
        if (matched) return toResolved(matched, "db_catalog");

        // Handle regional catalog IDs such as `minimax-cn` -> `minimax`.
        if (catalogId.endsWith("-cn")) {
          const baseCatalog = catalogId.slice(0, -3);
          const baseModels = await db.listModelsByProvider(baseCatalog).catch(() => []);
          const baseMatched = matchModelInList(baseModels, trimmedModel);
          if (baseMatched) return toResolved(baseMatched, "db_catalog");
        }
      }

      if (typeof db.listProviders === "function") {
        const providers = await db.listProviders().catch(() => []);
        for (const provider of providers) {
          if (provider.id === catalogId) continue;
          const models = await db.listModelsByProvider(provider.id).catch(() => []);
          const matched = models.find((m) => m.model_id === trimmedModel);
          if (matched) return toResolved(matched, "db_catalog");
        }
      }
    }
  }

  const snapshot = loadSnapshot();
  const snapMatched = matchModelInList(snapshot.models, trimmedModel);
  if (snapMatched) return toResolved(snapMatched, "snapshot");

  return DEFAULT_FALLBACK_METADATA;
}

/**
 * Treats the legacy `pi.maxTokens === 4096` factory default as unset so existing
 * workspaces automatically benefit from models.dev dynamic output limits.
 */
export function resolveEffectiveSettingsMaxTokens(
  kind: HarnessKind,
  settings: HarnixSettings,
): number | undefined {
  if (kind === "pi") {
    return settings.pi.maxTokens === LEGACY_PI_DEFAULT_MAX_TOKENS
      ? undefined
      : settings.pi.maxTokens;
  }
  if (kind === "native") {
    return settings.native.maxTokens;
  }
  return undefined;
}

export function resolveTurnMaxTokens(input: {
  purpose: TurnPurpose;
  modelMeta?: ResolvedModelMetadata | null;
  explicitOverride?: number;
}): number {
  const meta = input.modelMeta ?? DEFAULT_FALLBACK_METADATA;
  const override =
    typeof input.explicitOverride === "number" &&
    Number.isFinite(input.explicitOverride) &&
    input.explicitOverride > 0
      ? Math.floor(input.explicitOverride)
      : undefined;

  if (override !== undefined) {
    return meta.outputLimit > 0 ? Math.min(override, meta.outputLimit) : override;
  }

  const { ceiling, fallback } =
    input.purpose === "session"
      ? { ceiling: meta.reasoning ? 32_768 : 16_384, fallback: 16_384 }
      : PURPOSE_LIMITS[input.purpose];

  if (meta.outputLimit > 0) {
    return Math.min(meta.outputLimit, ceiling);
  }
  return fallback;
}

export function resolveContextWindow(
  modelMeta: ResolvedModelMetadata | null | undefined,
  fallbackWindow: number,
): number {
  if (modelMeta && modelMeta.contextLimit > 0) {
    return modelMeta.contextLimit;
  }
  return fallbackWindow;
}
