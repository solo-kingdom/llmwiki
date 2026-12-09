import type { Store } from "../store/interfaces.js";
import type { Client } from "./client.js";
import { clientFromInstance } from "./instance_client.js";
import type { EmbeddingSettings } from "./types.js";

export const CONFIG_EMBEDDING_INSTANCE_ID = "embedding_instance_id";
export const CONFIG_EMBEDDING_MODEL = "embedding_model";
export const CONFIG_EMBEDDING_DIM = "embedding_dim";
export const CONFIG_EMBEDDING_AUTO_ENABLED = "embedding_auto_enabled";
export const DEFAULT_EMBEDDING_AUTO_ENABLED = true;

export function parseEmbeddingAutoEnabled(raw: string, strict = false): boolean {
  const clean = raw.trim().toLowerCase();
  if (!clean) return DEFAULT_EMBEDDING_AUTO_ENABLED;
  if (clean === "true" || clean === "1" || clean === "on") return true;
  if (clean === "false" || clean === "0" || clean === "off") return false;
  if (strict) {
    throw new Error(`${CONFIG_EMBEDDING_AUTO_ENABLED} must be true or false`);
  }
  return DEFAULT_EMBEDDING_AUTO_ENABLED;
}

export async function isAutoEmbeddingEnabled(db: Store | null): Promise<boolean> {
  if (!db) return DEFAULT_EMBEDDING_AUTO_ENABLED;
  const raw = await db.getConfig(CONFIG_EMBEDDING_AUTO_ENABLED);
  return parseEmbeddingAutoEnabled(raw, false);
}

export function isEmbeddingNotConfiguredError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes("embedding is not configured");
}

export async function loadEmbeddingSettings(db: Store | null): Promise<EmbeddingSettings> {
  if (!db) throw new Error("no database");
  const instanceId = (await db.getConfig(CONFIG_EMBEDDING_INSTANCE_ID)).trim();
  const model = (await db.getConfig(CONFIG_EMBEDDING_MODEL)).trim();
  const dimRaw = await db.getConfig(CONFIG_EMBEDDING_DIM);
  const settings: EmbeddingSettings = { instanceId, model, dim: 0 };
  if (!settings.instanceId || !settings.model) {
    throw new Error(
      `embedding is not configured: set ${CONFIG_EMBEDDING_INSTANCE_ID} and ${CONFIG_EMBEDDING_MODEL} in Settings`,
    );
  }
  if (dimRaw) {
    const dim = Number.parseInt(dimRaw, 10);
    if (Number.isFinite(dim) && dim > 0) settings.dim = dim;
  }
  return settings;
}

export async function embeddingClient(
  db: Store,
): Promise<{ client: Client; settings: EmbeddingSettings }> {
  const settings = await loadEmbeddingSettings(db);
  const client = await clientFromInstance(db, settings.instanceId, settings.model);
  if (client.provider !== "openai") {
    throw new Error(`embeddings require an OpenAI-compatible provider, got "${client.provider}"`);
  }
  return { client, settings };
}
