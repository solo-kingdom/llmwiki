import type { Pool } from "pg";
import type { ApiKeyStore, ApiKeyUpdatePatch } from "../interfaces.js";
import { DEFAULT_SPACE_ID, type ApiKeyRecord, type ApiKeyScopes } from "../types.js";
import { NOW_TEXT, asNumber, asString, asUtcTimestamp, exec, queryOne, queryRows } from "./sql.js";

function parseScopes(raw: string): ApiKeyScopes {
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && parsed.spaces && typeof parsed.spaces === "object") {
      return {
        spaces: parsed.spaces as Record<string, "r" | "rw" | "admin">,
        ...(parsed.allow_promote !== undefined ? { allow_promote: Boolean(parsed.allow_promote) } : {}),
      };
    }
  } catch {
    // ignore malformed json
  }
  return { spaces: {} };
}

function mapRow(row: unknown[]): ApiKeyRecord {
  const defaultSpaceId = asString(row[5]) || DEFAULT_SPACE_ID;
  const scopesRaw = asString(row[6]);
  const legacyWildcard = Boolean(row[7]);
  const userId = row[8] == null || asString(row[8]).trim() === "" ? null : asString(row[8]);
  return {
    id: asString(row[0]),
    name: asString(row[1]),
    prefix: asString(row[2]),
    user_id: userId,
    created_at: asUtcTimestamp(row[3]),
    last_used_at: row[4] == null || asString(row[4]).trim() === "" ? null : asUtcTimestamp(row[4]),
    default_space_id: defaultSpaceId,
    scopes: scopesRaw ? parseScopes(scopesRaw) : { spaces: legacyWildcard ? { "*": "admin" } : { [defaultSpaceId]: "rw" } },
    legacy_wildcard: legacyWildcard,
    recoverable: Boolean(row[9]),
  };
}

const API_KEY_SELECT = `id, name, prefix, created_at, last_used_at, default_space_id, scopes_json, legacy_wildcard, user_id, (key_ciphertext <> '') AS recoverable`;

export function apiKeysRepo(pool: Pool): ApiKeyStore {
  async function findById(id: string): Promise<ApiKeyRecord | null> {
    const row = await queryOne<unknown[]>(
      pool,
      `SELECT ${API_KEY_SELECT}
       FROM api_keys
       WHERE id = $1`,
      [id],
    );
    return row ? mapRow(row) : null;
  }

  return {
    async createApiKey(input): Promise<ApiKeyRecord> {
      const defaultSpaceId = input.default_space_id?.trim() || DEFAULT_SPACE_ID;
      const legacyWildcard = Boolean(input.legacy_wildcard);
      const scopes: ApiKeyScopes = input.scopes ?? {
        spaces: legacyWildcard ? { "*": "admin" } : { [defaultSpaceId]: "rw" },
      };
      const row = await queryOne<unknown[]>(
        pool,
        `INSERT INTO api_keys (id, name, key_hash, prefix, user_id, default_space_id, scopes_json, legacy_wildcard, key_ciphertext, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, ${NOW_TEXT})
         RETURNING ${API_KEY_SELECT}`,
        [
          input.id,
          input.name,
          input.key_hash,
          input.prefix,
          input.user_id ?? null,
          defaultSpaceId,
          JSON.stringify(scopes),
          legacyWildcard,
          input.key_ciphertext ?? "",
        ],
      );
      if (!row) throw new Error("failed to create api key");
      return mapRow(row);
    },

    async listApiKeys(): Promise<ApiKeyRecord[]> {
      const rows = await queryRows<unknown[]>(
        pool,
        `SELECT ${API_KEY_SELECT}
         FROM api_keys
         ORDER BY created_at DESC, id DESC`,
      );
      return rows.map(mapRow);
    },

    async listApiKeysByUser(userId: string): Promise<ApiKeyRecord[]> {
      const rows = await queryRows<unknown[]>(
        pool,
        `SELECT ${API_KEY_SELECT}
         FROM api_keys
         WHERE user_id = $1
         ORDER BY created_at DESC, id DESC`,
        [userId],
      );
      return rows.map(mapRow);
    },

    async countApiKeys(): Promise<number> {
      const row = await queryOne<unknown[]>(pool, `SELECT COUNT(*)::int FROM api_keys`);
      return row ? asNumber(row[0]) : 0;
    },

    async countApiKeysByUser(userId: string): Promise<number> {
      const row = await queryOne<unknown[]>(
        pool,
        `SELECT COUNT(*)::int FROM api_keys WHERE user_id = $1`,
        [userId],
      );
      return row ? asNumber(row[0]) : 0;
    },

    async findApiKeyByHash(keyHash: string): Promise<ApiKeyRecord | null> {
      const row = await queryOne<unknown[]>(
        pool,
        `SELECT ${API_KEY_SELECT}
         FROM api_keys
         WHERE key_hash = $1`,
        [keyHash],
      );
      return row ? mapRow(row) : null;
    },

    async getApiKeyById(id: string): Promise<ApiKeyRecord | null> {
      return findById(id);
    },

    async getApiKeySecretById(id: string): Promise<{ record: ApiKeyRecord; key_ciphertext: string } | null> {
      const row = await queryOne<unknown[]>(
        pool,
        `SELECT ${API_KEY_SELECT}, key_ciphertext
         FROM api_keys
         WHERE id = $1`,
        [id],
      );
      if (!row) return null;
      return {
        record: mapRow(row),
        key_ciphertext: asString(row[10]),
      };
    },

    async updateApiKey(id: string, patch: ApiKeyUpdatePatch): Promise<ApiKeyRecord | null> {
      const sets: string[] = [];
      const params: unknown[] = [];
      if (patch.name !== undefined) {
        params.push(patch.name);
        sets.push(`name = $${params.length}`);
      }
      if (patch.default_space_id !== undefined) {
        params.push(patch.default_space_id);
        sets.push(`default_space_id = $${params.length}`);
      }
      if (patch.scopes !== undefined) {
        params.push(JSON.stringify(patch.scopes));
        sets.push(`scopes_json = $${params.length}`);
      }
      if (patch.legacy_wildcard !== undefined) {
        params.push(patch.legacy_wildcard);
        sets.push(`legacy_wildcard = $${params.length}`);
      }
      if (sets.length === 0) {
        return findById(id);
      }
      params.push(id);
      const row = await queryOne<unknown[]>(
        pool,
        `UPDATE api_keys SET ${sets.join(", ")} WHERE id = $${params.length} RETURNING ${API_KEY_SELECT}`,
        params,
      );
      return row ? mapRow(row) : null;
    },

    async touchApiKey(id: string): Promise<void> {
      await exec(pool, `UPDATE api_keys SET last_used_at = ${NOW_TEXT} WHERE id = $1`, [id]);
    },

    async deleteApiKey(id: string): Promise<boolean> {
      const count = await exec(pool, `DELETE FROM api_keys WHERE id = $1`, [id]);
      return count > 0;
    },
  };
}
