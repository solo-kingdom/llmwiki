import type { Pool } from "pg";
import type { OAuthStore } from "../interfaces.js";
import type { OAuthProviderPreset, OAuthProviderRecord, OAuthStateRecord } from "../types.js";
import { NOW_TEXT, asNumber, asString, asUtcTimestamp, exec, queryOne, queryRows } from "./sql.js";

function parseJsonStringArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is string => typeof item === "string");
    }
  } catch {
    // ignore malformed json
  }
  return [];
}

function scanProvider(row: unknown[]): OAuthProviderRecord {
  const presetRaw = asString(row[2]);
  const preset: OAuthProviderPreset =
    presetRaw === "casdoor" || presetRaw === "github" || presetRaw === "custom" ? presetRaw : "oidc";
  return {
    id: asString(row[0]),
    name: asString(row[1]),
    preset,
    enabled: Boolean(row[3]),
    client_id: asString(row[4]),
    client_secret: asString(row[5]),
    issuer_url: asString(row[6]),
    authorize_url: asString(row[7]),
    token_url: asString(row[8]),
    userinfo_url: asString(row[9]),
    jwks_url: asString(row[10]),
    scopes: asString(row[11]),
    allowed_origins: parseJsonStringArray(asString(row[12])),
    trusted_client_ids: parseJsonStringArray(asString(row[19])),
    auto_create_user: Boolean(row[13]),
    admin_subjects: parseJsonStringArray(asString(row[14])),
    admin_usernames: parseJsonStringArray(asString(row[15])),
    sort_order: asNumber(row[16]),
    created_at: asUtcTimestamp(row[17]),
    updated_at: asUtcTimestamp(row[18]),
  };
}

function scanState(row: unknown[]): OAuthStateRecord {
  const modeRaw = asString(row[6]);
  return {
    state: asString(row[0]),
    provider_id: asString(row[1]),
    code_verifier: asString(row[2]),
    nonce_hash: asString(row[3]),
    redirect_uri: asString(row[4]),
    return_to: asString(row[5]) || "/",
    mode: modeRaw === "bind" ? "bind" : "login",
    bind_user_id: row[7] == null || asString(row[7]).trim() === "" ? null : asString(row[7]),
    expires_at: asUtcTimestamp(row[8]),
    created_at: asUtcTimestamp(row[9]),
  };
}

const PROVIDER_SELECT = `
  id, name, preset, enabled, client_id, client_secret,
  issuer_url, authorize_url, token_url, userinfo_url, jwks_url,
  scopes, allowed_origins_json, auto_create_user,
  admin_subjects_json, admin_usernames_json, sort_order,
  created_at, updated_at, trusted_client_ids_json`;

const STATE_SELECT = `
  state, provider_id, code_verifier, nonce_hash, redirect_uri,
  return_to, mode, bind_user_id, expires_at, created_at`;

export function oauthRepo(pool: Pool): Required<OAuthStore> {
  return {
    async listOAuthProviders(onlyEnabled = false): Promise<OAuthProviderRecord[]> {
      const where = onlyEnabled ? `WHERE enabled = TRUE` : "";
      const rows = await queryRows<unknown[]>(
        pool,
        `SELECT ${PROVIDER_SELECT} FROM oauth_providers ${where} ORDER BY sort_order ASC, created_at ASC, id ASC`,
      );
      return rows.map(scanProvider);
    },

    async getOAuthProvider(id: string): Promise<OAuthProviderRecord | null> {
      const row = await queryOne<unknown[]>(
        pool,
        `SELECT ${PROVIDER_SELECT} FROM oauth_providers WHERE id = $1`,
        [id],
      );
      return row ? scanProvider(row) : null;
    },

    async upsertOAuthProvider(input): Promise<OAuthProviderRecord> {
      const existing = await this.getOAuthProvider(input.id);
      const clientSecret = input.client_secret !== undefined ? input.client_secret : (existing?.client_secret ?? "");
      const row = await queryOne<unknown[]>(
        pool,
        `INSERT INTO oauth_providers (
          id, name, preset, enabled, client_id, client_secret,
          issuer_url, authorize_url, token_url, userinfo_url, jwks_url,
          scopes, allowed_origins_json, auto_create_user,
          admin_subjects_json, admin_usernames_json, sort_order,
          trusted_client_ids_json,
          created_at, updated_at
        ) VALUES (
          $1, $2, $3, $4, $5, $6,
          $7, $8, $9, $10, $11,
          $12, $13, $14,
          $15, $16, $17,
          $18,
          ${NOW_TEXT}, ${NOW_TEXT}
        )
        ON CONFLICT (id) DO UPDATE SET
          name = EXCLUDED.name,
          preset = EXCLUDED.preset,
          enabled = EXCLUDED.enabled,
          client_id = EXCLUDED.client_id,
          client_secret = EXCLUDED.client_secret,
          issuer_url = EXCLUDED.issuer_url,
          authorize_url = EXCLUDED.authorize_url,
          token_url = EXCLUDED.token_url,
          userinfo_url = EXCLUDED.userinfo_url,
          jwks_url = EXCLUDED.jwks_url,
          scopes = EXCLUDED.scopes,
          allowed_origins_json = EXCLUDED.allowed_origins_json,
          auto_create_user = EXCLUDED.auto_create_user,
          admin_subjects_json = EXCLUDED.admin_subjects_json,
          admin_usernames_json = EXCLUDED.admin_usernames_json,
          sort_order = EXCLUDED.sort_order,
          trusted_client_ids_json = EXCLUDED.trusted_client_ids_json,
          updated_at = ${NOW_TEXT}
        RETURNING ${PROVIDER_SELECT}`,
        [
          input.id,
          input.name,
          input.preset,
          Boolean(input.enabled),
          input.client_id,
          clientSecret,
          input.issuer_url ?? "",
          input.authorize_url,
          input.token_url,
          input.userinfo_url ?? "",
          input.jwks_url ?? "",
          input.scopes ?? "openid profile email",
          JSON.stringify(input.allowed_origins ?? []),
          input.auto_create_user ?? true,
          JSON.stringify(input.admin_subjects ?? []),
          JSON.stringify(input.admin_usernames ?? []),
          input.sort_order ?? 0,
          JSON.stringify(input.trusted_client_ids ?? []),
        ],
      );
      if (!row) throw new Error("failed to upsert oauth provider");
      return scanProvider(row);
    },

    async deleteOAuthProvider(id: string): Promise<boolean> {
      const count = await exec(pool, `DELETE FROM oauth_providers WHERE id = $1`, [id]);
      return count > 0;
    },

    async createOAuthState(input): Promise<OAuthStateRecord> {
      const row = await queryOne<unknown[]>(
        pool,
        `INSERT INTO oauth_states (
          state, provider_id, code_verifier, nonce_hash, redirect_uri,
          return_to, mode, bind_user_id, expires_at, created_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, ${NOW_TEXT})
        RETURNING ${STATE_SELECT}`,
        [
          input.state,
          input.provider_id,
          input.code_verifier,
          input.nonce_hash,
          input.redirect_uri,
          input.return_to,
          input.mode,
          input.bind_user_id ?? null,
          input.expires_at,
        ],
      );
      if (!row) throw new Error("failed to create oauth state");
      return scanState(row);
    },

    async consumeOAuthState(state: string): Promise<OAuthStateRecord | null> {
      const row = await queryOne<unknown[]>(
        pool,
        `DELETE FROM oauth_states WHERE state = $1 RETURNING ${STATE_SELECT}`,
        [state],
      );
      return row ? scanState(row) : null;
    },

    async purgeExpiredOAuthStates(nowIso = new Date().toISOString()): Promise<number> {
      return exec(pool, `DELETE FROM oauth_states WHERE expires_at <= $1`, [nowIso]);
    },
  };
}
