import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import type { Store } from "../store/interfaces.js";
import { CONFIG_API_KEY_ENCRYPTION_SECRET } from "../store/types.js";

const ENV_KEY_NAME = "LLMWIKI_API_KEY_ENCRYPTION_SECRET";
const IV_BYTES = 12;
const TAG_BYTES = 16;

const inFlightKeyLoads = new WeakMap<Store, Promise<Buffer>>();
const fallbackKeysByStore = new WeakMap<Store, Buffer>();

function deriveEnvKey(secret: string): Buffer {
  return createHash("sha256").update(`llmwiki-apikey-enc-env-v1:${secret}`, "utf8").digest();
}

function deriveConfigKey(secret: string): Buffer {
  return createHash("sha256").update(`llmwiki-apikey-enc-cfg-v1:${secret}`, "utf8").digest();
}

function getOrCreateFallbackKey(db: Store): Buffer {
  let buf = fallbackKeysByStore.get(db);
  if (!buf) {
    buf = randomBytes(32);
    fallbackKeysByStore.set(db, buf);
  }
  return buf;
}

/**
 * Resolves the 32-byte AES-256-GCM key used to encrypt/decrypt recoverable API keys.
 * Prefers `LLMWIKI_API_KEY_ENCRYPTION_SECRET`; otherwise persists a generated secret in `app_config`.
 */
export async function resolveApiKeyEncryptionKey(db: Store): Promise<Buffer> {
  const envSecret = process.env[ENV_KEY_NAME]?.trim() ?? "";
  if (envSecret) {
    return deriveEnvKey(envSecret);
  }

  const inFlight = inFlightKeyLoads.get(db);
  if (inFlight) return inFlight;

  const loadPromise = (async () => {
    try {
      const existing = (await db.getConfig(CONFIG_API_KEY_ENCRYPTION_SECRET)).trim();
      if (existing) {
        return deriveConfigKey(existing);
      }

      const candidate = randomBytes(32).toString("hex");
      if (typeof db.setConfigIfAbsent === "function") {
        const stored = (await db.setConfigIfAbsent(CONFIG_API_KEY_ENCRYPTION_SECRET, candidate)).trim() || candidate;
        return deriveConfigKey(stored);
      }

      await db.setConfig(CONFIG_API_KEY_ENCRYPTION_SECRET, candidate);
      return deriveConfigKey(candidate);
    } catch {
      return getOrCreateFallbackKey(db);
    } finally {
      inFlightKeyLoads.delete(db);
    }
  })();

  inFlightKeyLoads.set(db, loadPromise);
  return loadPromise;
}

/** Encrypts a plaintext API key using AES-256-GCM with optional AAD (e.g. key ID). */
export function encryptApiKeySecret(plaintext: string, key: Buffer, aad = ""): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  if (aad) {
    cipher.setAAD(Buffer.from(aad, "utf8"));
  }
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("base64url")}:${tag.toString("base64url")}:${encrypted.toString("base64url")}`;
}

/** Decrypts a `v1:<iv>:<tag>:<data>` AES-256-GCM payload. Throws on malformed input or auth failure. */
export function decryptApiKeySecret(ciphertext: string, key: Buffer, aad = ""): string {
  const parts = ciphertext.split(":");
  if (parts.length !== 4 || parts[0] !== "v1") {
    throw new Error("invalid api key ciphertext format");
  }
  const iv = Buffer.from(parts[1] ?? "", "base64url");
  const tag = Buffer.from(parts[2] ?? "", "base64url");
  const data = Buffer.from(parts[3] ?? "", "base64url");
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES || data.length === 0) {
    throw new Error("invalid api key ciphertext payload");
  }
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  if (aad) {
    decipher.setAAD(Buffer.from(aad, "utf8"));
  }
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
}
