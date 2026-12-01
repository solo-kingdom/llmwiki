import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Context } from "hono";
import { record } from "../activity/index.js";
import {
  decryptApiKeySecret,
  encryptApiKeySecret,
  resolveApiKeyEncryptionKey,
} from "../auth/api_key_crypto.js";
import { getAuthContext, hasSpaceRole, type AuthContext } from "../server/auth.js";
import {
  API_KEY_PREFIX,
  DEFAULT_SPACE_ID,
  MAX_API_KEYS,
  type ApiKeyRecord,
  type ApiKeyScopes,
  type SpaceRole,
} from "../store/types.js";
import { getID, readJsonBody, writeError, writeJson, type ApiContext } from "./context.js";

const MAX_NAME_LENGTH = 64;

export const VALID_SPACE_ROLES = new Set<SpaceRole>(["r", "rw", "admin"]);

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val && typeof val === "object" && !Array.isArray(val));
}

export function hashApiKey(raw: string): string {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

export function generateApiKey(): string {
  return `${API_KEY_PREFIX}${randomBytes(32).toString("base64url")}`;
}

export function isApiKey(raw: string): boolean {
  return raw.startsWith(API_KEY_PREFIX);
}

export function apiKeyDisplayPrefix(raw: string): string {
  return raw.slice(0, API_KEY_PREFIX.length + 4);
}

function canRevealApiKey(auth: AuthContext, record: ApiKeyRecord): boolean {
  if (!auth.authenticated || !auth.canManageCredentials) return false;
  if (record.user_id) {
    return Boolean(auth.userId && auth.userId === record.user_id);
  }
  return auth.isGlobalAdmin;
}

async function listKeysForUser(ctx: ApiContext, userId: string): Promise<ApiKeyRecord[]> {
  if (typeof ctx.db.listApiKeysByUser === "function") {
    return ctx.db.listApiKeysByUser(userId);
  }
  const all = await ctx.db.listApiKeys();
  return all.filter((k) => k.user_id === userId);
}

async function findApiKeyById(ctx: ApiContext, id: string): Promise<ApiKeyRecord | null> {
  if (typeof ctx.db.getApiKeyById === "function") {
    return ctx.db.getApiKeyById(id);
  }
  const all = await ctx.db.listApiKeys();
  return all.find((k) => k.id === id) ?? null;
}

type ParseScopesResult =
  | { ok: true; scopes: ApiKeyScopes }
  | { ok: false; status: 400 | 403; error: string };

async function parseAndValidateScopes(
  ctx: ApiContext,
  auth: AuthContext,
  rawScopes: unknown,
  opts: { legacyWildcard: boolean; defaultAllowPromote: boolean },
): Promise<ParseScopesResult> {
  if (!isPlainObject(rawScopes) || !isPlainObject(rawScopes.spaces)) {
    return { ok: false, status: 400, error: "scopes.spaces must be an object" };
  }
  const entries = Object.entries(rawScopes.spaces);
  if (entries.length === 0 && !opts.legacyWildcard) {
    return { ok: false, status: 400, error: "scopes.spaces must include at least one space" };
  }
  const spaces: Record<string, SpaceRole> = {};
  for (const [rawSpaceId, rawRole] of entries) {
    const spaceId = rawSpaceId.trim();
    if (!spaceId) {
      return { ok: false, status: 400, error: "scopes.spaces contains an empty space id" };
    }
    if (!auth.isGlobalAdmin && spaceId === "*") {
      return { ok: false, status: 403, error: "forbidden: only global admin can grant wildcard space access" };
    }
    if (typeof rawRole !== "string" || !VALID_SPACE_ROLES.has(rawRole as SpaceRole)) {
      return { ok: false, status: 400, error: `invalid role for space "${spaceId}": must be r, rw, or admin` };
    }
    if (spaceId !== "*" && typeof ctx.db.getSpace === "function") {
      const exists = await ctx.db.getSpace(spaceId);
      if (!exists) {
        return { ok: false, status: 400, error: `space does not exist: ${spaceId}` };
      }
    }
    if (!auth.isGlobalAdmin && !hasSpaceRole(auth, spaceId, rawRole as SpaceRole)) {
      return {
        ok: false,
        status: 403,
        error: `forbidden: cannot grant "${rawRole}" on space "${spaceId}" beyond your own permission`,
      };
    }
    spaces[spaceId] = rawRole as SpaceRole;
  }
  if (entries.length === 0 && opts.legacyWildcard) {
    spaces["*"] = "admin";
  }
  const allowPromote =
    rawScopes.allow_promote !== undefined ? Boolean(rawScopes.allow_promote) : opts.defaultAllowPromote;
  if (!auth.isGlobalAdmin && allowPromote && !auth.allowPromote) {
    return { ok: false, status: 403, error: "forbidden: cannot grant allow_promote beyond your own permission" };
  }
  return { ok: true, scopes: { spaces, allow_promote: allowPromote } };
}

export function apiKeysApi(ctx: ApiContext) {
  return {
    async listApiKeys(c: Context): Promise<Response> {
      try {
        const auth = getAuthContext(c);
        const mineOnly = c.req.query("mine") === "1" || c.req.query("mine") === "true";

        if (!auth.isGlobalAdmin || (mineOnly && auth.userId)) {
          if (!auth.userId) {
            return writeJson(c, 200, { api_keys: [] });
          }
          const mine = await listKeysForUser(ctx, auth.userId);
          return writeJson(c, 200, {
            api_keys: mine.map((k) => ({
              ...k,
              owner_username: auth.username ?? null,
              recoverable: Boolean(k.recoverable),
              can_reveal: Boolean(k.recoverable) && canRevealApiKey(auth, k),
            })),
          });
        }

        const apiKeys = await ctx.db.listApiKeys();
        let usernameById = new Map<string, string>();
        if (typeof ctx.db.listUsers === "function") {
          const users = await ctx.db.listUsers();
          usernameById = new Map(users.map((u) => [u.id, u.username]));
        }
        return writeJson(c, 200, {
          api_keys: apiKeys.map((k) => ({
            ...k,
            owner_username: k.user_id ? (usernameById.get(k.user_id) ?? null) : null,
            recoverable: Boolean(k.recoverable),
            can_reveal: Boolean(k.recoverable) && canRevealApiKey(auth, k),
          })),
        });
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async createApiKey(c: Context): Promise<Response> {
      const auth = getAuthContext(c);
      const body = await readJsonBody<{
        name?: unknown;
        default_space_id?: unknown;
        scopes?: unknown;
        legacy_wildcard?: unknown;
      }>(c);
      if (!body) return writeError(c, 400, "invalid request body");
      const name = typeof body.name === "string" ? body.name.trim() : "";
      if (!name) return writeError(c, 400, "name is required");
      if (name.length > MAX_NAME_LENGTH) {
        return writeError(c, 400, `name must be at most ${MAX_NAME_LENGTH} characters`);
      }

      const legacyWildcard = Boolean(body.legacy_wildcard);
      if (!auth.isGlobalAdmin && legacyWildcard) {
        return writeError(c, 403, "forbidden: only global admin can create wildcard API keys");
      }

      let parsedScopes: ApiKeyScopes | undefined;

      if (body.scopes !== undefined) {
        const parsed = await parseAndValidateScopes(ctx, auth, body.scopes, {
          legacyWildcard,
          defaultAllowPromote: legacyWildcard,
        });
        if (!parsed.ok) {
          return writeError(c, parsed.status, parsed.error);
        }
        parsedScopes = parsed.scopes;
      }

      let defaultSpaceId = auth.isGlobalAdmin ? DEFAULT_SPACE_ID : (auth.defaultSpaceId || DEFAULT_SPACE_ID);
      if (typeof body.default_space_id === "string" && body.default_space_id.trim()) {
        defaultSpaceId = body.default_space_id.trim();
      } else if (parsedScopes) {
        const firstExplicit = Object.keys(parsedScopes.spaces).find((id) => id !== "*");
        if (firstExplicit) defaultSpaceId = firstExplicit;
      }

      if (typeof ctx.db.getSpace === "function") {
        const defaultSpace = await ctx.db.getSpace(defaultSpaceId);
        if (!defaultSpace) {
          return writeError(c, 400, `default_space_id does not exist: ${defaultSpaceId}`);
        }
      }

      if (parsedScopes && !("*" in parsedScopes.spaces) && !(defaultSpaceId in parsedScopes.spaces)) {
        return writeError(c, 400, "default_space_id must be included in scopes.spaces");
      }

      let resolvedScopes: ApiKeyScopes;
      if (parsedScopes) {
        resolvedScopes = parsedScopes;
      } else if (legacyWildcard) {
        resolvedScopes = { spaces: { "*": "admin" }, allow_promote: true };
      } else {
        const fallbackRole: SpaceRole = auth.isGlobalAdmin
          ? "rw"
          : hasSpaceRole(auth, defaultSpaceId, "rw")
            ? "rw"
            : hasSpaceRole(auth, defaultSpaceId, "r")
              ? "r"
              : "rw";
        if (!auth.isGlobalAdmin && !hasSpaceRole(auth, defaultSpaceId, fallbackRole)) {
          return writeError(
            c,
            403,
            `forbidden: insufficient permission on default_space_id "${defaultSpaceId}"`,
          );
        }
        resolvedScopes = { spaces: { [defaultSpaceId]: fallbackRole }, allow_promote: false };
      }

      try {
        const ownerUserId = auth.userId ?? null;
        const count = ownerUserId
          ? typeof ctx.db.countApiKeysByUser === "function"
            ? await ctx.db.countApiKeysByUser(ownerUserId)
            : (await listKeysForUser(ctx, ownerUserId)).length
          : await ctx.db.countApiKeys();
        if (count >= MAX_API_KEYS) {
          return writeError(c, 400, `API Key 最多 ${MAX_API_KEYS} 个`);
        }
        const id = randomUUID();
        const raw = generateApiKey();
        const prefix = apiKeyDisplayPrefix(raw);
        const encKey = await resolveApiKeyEncryptionKey(ctx.db);
        const keyCiphertext = encryptApiKeySecret(raw, encKey, id);
        const created = await ctx.db.createApiKey({
          id,
          name,
          key_hash: hashApiKey(raw),
          prefix,
          key_ciphertext: keyCiphertext,
          user_id: ownerUserId,
          default_space_id: defaultSpaceId,
          scopes: resolvedScopes,
          legacy_wildcard: legacyWildcard,
        });
        record(ctx.db, {
          level: "info",
          category: "system",
          action: "api_key_created",
          message: `已创建 API Key「${name}」（${prefix}…）`,
          resourceType: "api_key",
          resourceId: created.id,
          source: "api",
        });
        return writeJson(c, 201, {
          ...created,
          recoverable: created.recoverable ?? true,
          can_reveal: canRevealApiKey(auth, created),
          key: raw,
        });
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async updateApiKey(c: Context): Promise<Response> {
      const auth = getAuthContext(c);
      const id = getID(c);
      if (!id) return writeError(c, 400, "id is required");
      if (typeof ctx.db.updateApiKey !== "function") {
        return writeError(c, 501, "api key update is not supported by this store");
      }
      const body = await readJsonBody<{
        name?: unknown;
        default_space_id?: unknown;
        scopes?: unknown;
        legacy_wildcard?: unknown;
      }>(c);
      if (!body || !isPlainObject(body)) {
        return writeError(c, 400, "invalid request body");
      }
      if (
        body.name === undefined &&
        body.default_space_id === undefined &&
        body.scopes === undefined &&
        body.legacy_wildcard === undefined
      ) {
        return writeError(c, 400, "no fields to update");
      }

      try {
        const existing = await findApiKeyById(ctx, id);
        if (!existing) {
          return writeError(c, 404, "api key not found");
        }
        if (!auth.isGlobalAdmin && (!auth.userId || existing.user_id !== auth.userId)) {
          return writeError(c, 404, "api key not found");
        }

        let nextName: string | undefined;
        if (body.name !== undefined) {
          if (typeof body.name !== "string") {
            return writeError(c, 400, "name must be a string");
          }
          const trimmed = body.name.trim();
          if (!trimmed) return writeError(c, 400, "name is required");
          if (trimmed.length > MAX_NAME_LENGTH) {
            return writeError(c, 400, `name must be at most ${MAX_NAME_LENGTH} characters`);
          }
          nextName = trimmed;
        }

        if (body.legacy_wildcard !== undefined && typeof body.legacy_wildcard !== "boolean") {
          return writeError(c, 400, "legacy_wildcard must be a boolean");
        }
        if (!auth.isGlobalAdmin && body.legacy_wildcard === true) {
          return writeError(c, 403, "forbidden: only global admin can enable wildcard API keys");
        }

        const existingDefaultSpace = existing.default_space_id?.trim() || DEFAULT_SPACE_ID;
        const existingScopes: ApiKeyScopes = existing.scopes ?? {
          spaces: existing.legacy_wildcard ? { "*": "admin" } : { [existingDefaultSpace]: "rw" },
          allow_promote: Boolean(existing.legacy_wildcard),
        };

        let nextScopes: ApiKeyScopes;
        let nextLegacyWildcard: boolean;

        if (body.scopes !== undefined) {
          const requestedWildcard = body.legacy_wildcard === true;
          const defaultAllowPromote = requestedWildcard
            ? true
            : Boolean(existingScopes.allow_promote && (auth.isGlobalAdmin || auth.allowPromote));
          const parsed = await parseAndValidateScopes(ctx, auth, body.scopes, {
            legacyWildcard: requestedWildcard,
            defaultAllowPromote,
          });
          if (!parsed.ok) {
            return writeError(c, parsed.status, parsed.error);
          }
          nextScopes = parsed.scopes;
          nextLegacyWildcard =
            body.legacy_wildcard !== undefined
              ? body.legacy_wildcard
              : Boolean(existing.legacy_wildcard) && "*" in nextScopes.spaces;
        } else if (body.legacy_wildcard === true) {
          nextScopes = { spaces: { "*": "admin" }, allow_promote: true };
          nextLegacyWildcard = true;
        } else if (body.legacy_wildcard === false && "*" in existingScopes.spaces) {
          return writeError(c, 400, "scopes.spaces is required when disabling legacy_wildcard");
        } else {
          nextScopes = existingScopes;
          nextLegacyWildcard = Boolean(existing.legacy_wildcard);
        }

        let nextDefaultSpaceId: string;
        if (body.default_space_id !== undefined) {
          if (typeof body.default_space_id !== "string" || !body.default_space_id.trim()) {
            return writeError(c, 400, "default_space_id must be a non-empty string");
          }
          nextDefaultSpaceId = body.default_space_id.trim();
          if (typeof ctx.db.getSpace === "function") {
            const defaultSpace = await ctx.db.getSpace(nextDefaultSpaceId);
            if (!defaultSpace) {
              return writeError(c, 400, `default_space_id does not exist: ${nextDefaultSpaceId}`);
            }
          }
          if (!("*" in nextScopes.spaces) && !(nextDefaultSpaceId in nextScopes.spaces)) {
            return writeError(c, 400, "default_space_id must be included in scopes.spaces");
          }
          if (!auth.isGlobalAdmin && !hasSpaceRole(auth, nextDefaultSpaceId, "r")) {
            return writeError(
              c,
              403,
              `forbidden: insufficient permission on default_space_id "${nextDefaultSpaceId}"`,
            );
          }
        } else if ("*" in nextScopes.spaces || existingDefaultSpace in nextScopes.spaces) {
          nextDefaultSpaceId = existingDefaultSpace;
        } else {
          const firstExplicit = Object.keys(nextScopes.spaces).find((spaceId) => spaceId !== "*");
          nextDefaultSpaceId = firstExplicit ?? DEFAULT_SPACE_ID;
        }

        const updated = await ctx.db.updateApiKey(id, {
          ...(nextName !== undefined ? { name: nextName } : {}),
          default_space_id: nextDefaultSpaceId,
          scopes: nextScopes,
          legacy_wildcard: nextLegacyWildcard,
        });
        if (!updated) {
          return writeError(c, 404, "api key not found");
        }

        record(ctx.db, {
          level: "info",
          category: "system",
          action: "api_key_updated",
          message: `已更新 API Key「${updated.name}」（${updated.prefix}…）的空间权限`,
          resourceType: "api_key",
          resourceId: updated.id,
          source: "api",
        });

        let ownerUsername: string | null = null;
        if (updated.user_id) {
          if (auth.userId && updated.user_id === auth.userId) {
            ownerUsername = auth.username ?? null;
          } else if (typeof ctx.db.getUserById === "function") {
            const owner = await ctx.db.getUserById(updated.user_id);
            ownerUsername = owner?.username ?? null;
          }
        }

        return writeJson(c, 200, {
          ...updated,
          owner_username: ownerUsername,
          recoverable: Boolean(updated.recoverable),
          can_reveal: Boolean(updated.recoverable) && canRevealApiKey(auth, updated),
        });
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async revealApiKey(c: Context): Promise<Response> {
      const auth = getAuthContext(c);
      const id = getID(c);
      if (!id) return writeError(c, 400, "id is required");
      if (typeof ctx.db.getApiKeySecretById !== "function") {
        return writeError(c, 501, "api key secret reveal is not supported by this store");
      }
      try {
        const found = await ctx.db.getApiKeySecretById(id);
        if (!found) return writeError(c, 404, "api key not found");

        if (!auth.isGlobalAdmin) {
          if (!auth.userId || found.record.user_id !== auth.userId) {
            return writeError(c, 404, "api key not found");
          }
        } else if (found.record.user_id && found.record.user_id !== auth.userId) {
          return writeError(c, 403, "forbidden: only the key owner can reveal a personal api key");
        }

        if (!found.key_ciphertext) {
          return writeError(c, 409, "该 API Key 创建于支持再次复制之前，未保存可恢复密文，请重新创建");
        }

        let raw: string;
        try {
          const encKey = await resolveApiKeyEncryptionKey(ctx.db);
          raw = decryptApiKeySecret(found.key_ciphertext, encKey, found.record.id);
        } catch {
          return writeError(c, 409, "无法解密该 API Key（加密密钥可能已变更），请重新创建");
        }

        record(ctx.db, {
          level: "info",
          category: "system",
          action: "api_key_revealed",
          message: `已查看/复制 API Key「${found.record.name}」（${found.record.prefix}…）`,
          resourceType: "api_key",
          resourceId: found.record.id,
          source: "api",
        });
        c.header("Cache-Control", "no-store");
        return writeJson(c, 200, {
          ...found.record,
          recoverable: true,
          can_reveal: true,
          key: raw,
        });
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async deleteApiKey(c: Context): Promise<Response> {
      const auth = getAuthContext(c);
      const id = getID(c);
      if (!id) return writeError(c, 400, "id is required");
      try {
        if (!auth.isGlobalAdmin) {
          if (!auth.userId) {
            return writeError(c, 404, "api key not found");
          }
          const existing =
            typeof ctx.db.getApiKeyById === "function"
              ? await ctx.db.getApiKeyById(id)
              : (await listKeysForUser(ctx, auth.userId)).find((k) => k.id === id) ?? null;
          if (!existing || existing.user_id !== auth.userId) {
            return writeError(c, 404, "api key not found");
          }
        }
        const deleted = await ctx.db.deleteApiKey(id);
        if (!deleted) return writeError(c, 404, "api key not found");
        record(ctx.db, {
          level: "info",
          category: "system",
          action: "api_key_deleted",
          message: `已删除 API Key（${id}）`,
          resourceType: "api_key",
          resourceId: id,
          source: "api",
        });
        return writeJson(c, 200, { deleted: true });
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
