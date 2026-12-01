import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Store } from "../store/interfaces.js";
import { CONFIG_API_KEY_ENCRYPTION_SECRET } from "../store/types.js";
import { decryptApiKeySecret, encryptApiKeySecret, resolveApiKeyEncryptionKey } from "./api_key_crypto.js";

describe("api_key_crypto", () => {
  afterEach(() => {
    delete process.env.LLMWIKI_API_KEY_ENCRYPTION_SECRET;
  });

  it("round-trips plaintext with AAD and uses unique IV per encryption", () => {
    const key = randomBytes(32);
    const plaintext = "llmwiki_sk_abcdefghijklmnopqrstuvwxyz123456";
    const c1 = encryptApiKeySecret(plaintext, key, "key-1");
    const c2 = encryptApiKeySecret(plaintext, key, "key-1");

    expect(c1).not.toBe(c2);
    expect(c1.startsWith("v1:")).toBe(true);
    expect(decryptApiKeySecret(c1, key, "key-1")).toBe(plaintext);
    expect(decryptApiKeySecret(c2, key, "key-1")).toBe(plaintext);
  });

  it("rejects tampered ciphertext, wrong key, or wrong AAD", () => {
    const key = randomBytes(32);
    const wrongKey = randomBytes(32);
    const plaintext = "llmwiki_sk_secret_token_value";
    const encrypted = encryptApiKeySecret(plaintext, key, "key-1");

    expect(() => decryptApiKeySecret(encrypted, wrongKey, "key-1")).toThrow();
    expect(() => decryptApiKeySecret(encrypted, key, "key-2")).toThrow();
    expect(() => decryptApiKeySecret("v1:bad:bad:bad", key, "key-1")).toThrow();

    const parts = encrypted.split(":");
    const tamperedData = Buffer.from(parts[3]!, "base64url");
    tamperedData[0] = (tamperedData[0] ?? 0) ^ 0xff;
    parts[3] = tamperedData.toString("base64url");
    expect(() => decryptApiKeySecret(parts.join(":"), key, "key-1")).toThrow();
  });

  it("persists and reuses encryption secret in app_config and prefers env override", async () => {
    const cfg = new Map<string, string>();
    const db = {
      getConfig: vi.fn(async (k: string) => cfg.get(k) ?? ""),
      setConfig: vi.fn(async (k: string, v: string) => {
        cfg.set(k, v);
      }),
      setConfigIfAbsent: vi.fn(async (k: string, v: string) => {
        if (!cfg.has(k)) cfg.set(k, v);
        return cfg.get(k) ?? "";
      }),
    } as unknown as Store;

    const k1 = await resolveApiKeyEncryptionKey(db);
    const k2 = await resolveApiKeyEncryptionKey(db);
    expect(k1.equals(k2)).toBe(true);
    expect(cfg.get(CONFIG_API_KEY_ENCRYPTION_SECRET)).toBeTruthy();
    expect(db.setConfigIfAbsent).toHaveBeenCalledTimes(1);

    // Env override takes precedence over DB config
    process.env.LLMWIKI_API_KEY_ENCRYPTION_SECRET = "custom-env-secret";
    const envKey = await resolveApiKeyEncryptionKey(db);
    expect(envKey.equals(k1)).toBe(false);
    expect(envKey.equals(await resolveApiKeyEncryptionKey(db))).toBe(true);
  });
});
