import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Context } from "hono";
import { record } from "../activity/index.js";
import {
  API_KEY_PREFIX,
  DEFAULT_SPACE_ID,
  MAX_API_KEYS,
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

export function apiKeysApi(ctx: ApiContext) {
  return {
    async listApiKeys(c: Context): Promise<Response> {
      try {
        const api_keys = await ctx.db.listApiKeys();
        return writeJson(c, 200, { api_keys });
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async createApiKey(c: Context): Promise<Response> {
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
          if (typeof rawRole !== "string" || !VALID_SPACE_ROLES.has(rawRole as SpaceRole)) {
            return writeError(c, 400, `invalid role for space "${spaceId}": must be r, rw, or admin`);
          }
          if (spaceId !== "*" && typeof ctx.db.getSpace === "function") {
            const exists = await ctx.db.getSpace(spaceId);
            if (!exists) {
              return writeError(c, 400, `space does not exist: ${spaceId}`);
            }
          }
          spaces[spaceId] = rawRole as SpaceRole;
        }
        const allowPromote =
          body.scopes.allow_promote !== undefined ? Boolean(body.scopes.allow_promote) : legacyWildcard;
        parsedScopes = { spaces, allow_promote: allowPromote };
      }

      let defaultSpaceId = DEFAULT_SPACE_ID;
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

      const resolvedScopes: ApiKeyScopes =
        parsedScopes ??
        (legacyWildcard
          ? { spaces: { "*": "admin" }, allow_promote: true }
          : { spaces: { [defaultSpaceId]: "rw" }, allow_promote: false });

      try {
        const count = await ctx.db.countApiKeys();
        if (count >= MAX_API_KEYS) {
          return writeError(c, 400, `API Key 最多 ${MAX_API_KEYS} 个`);
        }
        const raw = generateApiKey();
        const prefix = apiKeyDisplayPrefix(raw);
        const created = await ctx.db.createApiKey({
          id: randomUUID(),
          name,
          key_hash: hashApiKey(raw),
          prefix,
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
        return writeJson(c, 201, { ...created, key: raw });
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async deleteApiKey(c: Context): Promise<Response> {
      const id = getID(c);
      if (!id) return writeError(c, 400, "id is required");
      try {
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
