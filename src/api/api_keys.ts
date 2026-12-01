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
        if (!isPlainObject(body.scopes) || !isPlainObject(body.scopes.spaces)) {
          return writeError(c, 400, "scopes.spaces must be an object");
        }
        const entries = Object.entries(body.scopes.spaces);
        if (entries.length === 0 && !legacyWildcard) {
          return writeError(c, 400, "scopes.spaces must include at least one space");
        }
        const spaces: Record<string, SpaceRole> = {};
        for (const [rawSpaceId, rawRole] of entries) {
          const spaceId = rawSpaceId.trim();
          if (!spaceId) {
            return writeError(c, 400, "scopes.spaces contains an empty space id");
          }
          if (!auth.isGlobalAdmin && spaceId === "*") {
            return writeError(c, 403, "forbidden: only global admin can grant wildcard space access");
          }
          if (typeof rawRole !== "string" || !VALID_SPACE_ROLES.has(rawRole as SpaceRole)) {
            return writeError(c, 400, `invalid role for space "${spaceId}": must be r, rw, or admin`);
          }
          if (spaceId !== "*" && typeof ctx.db.getSpace === "function") {
            const exists = await ctx.db.getSpace(spaceId);
            if (!exists) {
              return writeError(c, 400, `space does not exist: ${spaceId}`);
            }
          }
          if (!auth.isGlobalAdmin && !hasSpaceRole(auth, spaceId, rawRole as SpaceRole)) {
            return writeError(
              c,
              403,
              `forbidden: cannot grant "${rawRole}" on space "${spaceId}" beyond your own permission`,
            );
          }
          spaces[spaceId] = rawRole as SpaceRole;
        }
        const allowPromote =
          body.scopes.allow_promote !== undefined ? Boolean(body.scopes.allow_promote) : legacyWildcard;
        if (!auth.isGlobalAdmin && allowPromote && !auth.allowPromote) {
          return writeError(c, 403, "forbidden: cannot grant allow_promote beyond your own permission");
        }
        parsedScopes = { spaces, allow_promote: allowPromote };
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
