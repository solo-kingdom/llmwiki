import type { Context } from "hono";
import {
  authContextFromApiKey,
  buildClearSessionSetCookie,
  buildSessionSetCookie,
  deriveCookieSecret,
  getAuthContext,
  getEffectiveSpaceRole,
  hasSpaceRole,
  makeAdminAuthContext,
  SESSION_MAX_AGE_SECONDS,
  signSessionCookie,
  timingSafeEqual,
  type AuthContext,
} from "../server/auth.js";
import { API_KEY_PREFIX, DEFAULT_SPACE_ID, type SpaceRole } from "../store/types.js";
import { hashApiKey, isApiKey } from "./api_keys.js";
import { readJsonBody, writeError, writeJson, type ApiContext } from "./context.js";

export interface AuthApiDeps {
  resolveToken: () => Promise<string>;
  cookieSecretFallback: string;
}

interface VisibleSpaceSummary {
  id: string;
  name: string;
  description: string;
  kind: "private" | "shared";
  visibility: "private" | "public_readonly";
  allow_public: boolean;
  sort_order: number;
  role: SpaceRole;
  mounted_space_ids: string[];
}

async function buildAuthMePayload(ctx: ApiContext, auth: AuthContext, authRequired: boolean) {
  if (!auth.authenticated) {
    return {
      auth_required: authRequired,
      authenticated: false,
    };
  }

  const rawSpaces =
    typeof ctx.db.listSpaces === "function"
      ? await ctx.db.listSpaces(false)
      : [
          {
            id: DEFAULT_SPACE_ID,
            name: "Default",
            description: "",
            kind: "private" as const,
            visibility: "private" as const,
            allow_public: false,
            sort_order: 0,
          },
        ];

  const visibleSpaces: VisibleSpaceSummary[] = [];
  const roleBySpace: Record<string, SpaceRole> = {};

  for (const space of rawSpaces) {
    if (!hasSpaceRole(auth, space.id, "r")) continue;
    const role = getEffectiveSpaceRole(auth, space.id);
    if (!role) continue;
    let mountedSpaceIds: string[] = [];
    if (typeof ctx.db.listSpaceMounts === "function") {
      const mounts = await ctx.db.listSpaceMounts(space.id);
      mountedSpaceIds = mounts
        .map((m) => m.target_space_id)
        .filter((targetId) => hasSpaceRole(auth, targetId, "r"));
    }
    roleBySpace[space.id] = role;
    visibleSpaces.push({
      id: space.id,
      name: space.name,
      description: space.description,
      kind: space.kind,
      visibility: space.visibility,
      allow_public: space.allow_public,
      sort_order: space.sort_order,
      role,
      mounted_space_ids: mountedSpaceIds,
    });
  }

  const defaultSpaceId = visibleSpaces.some((s) => s.id === auth.defaultSpaceId)
    ? auth.defaultSpaceId
    : (visibleSpaces[0]?.id ?? auth.defaultSpaceId);

  return {
    auth_required: authRequired,
    authenticated: true,
    auth_kind: auth.kind,
    is_global_admin: auth.isGlobalAdmin,
    can_manage_credentials: auth.canManageCredentials,
    can_access_global_settings: auth.canAccessGlobalSettings,
    allow_promote: auth.allowPromote,
    default_space_id: defaultSpaceId,
    key_id: auth.keyId ?? null,
    key_name: auth.keyName ?? null,
    key_prefix: auth.keyPrefix ?? null,
    visible_spaces: visibleSpaces,
    role_by_space: roleBySpace,
  };
}

export function authApi(ctx: ApiContext, deps: AuthApiDeps) {
  return {
    async authMe(c: Context): Promise<Response> {
      try {
        const auth = getAuthContext(c);
        const authRequired = (await deps.resolveToken()) !== "";
        return writeJson(c, 200, await buildAuthMePayload(ctx, auth, authRequired));
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async authLogin(c: Context): Promise<Response> {
      const body = await readJsonBody<{ credential?: unknown }>(c);
      const credential = typeof body?.credential === "string" ? body.credential.trim() : "";
      if (!credential) {
        return writeError(c, 400, "credential is required");
      }

      try {
        const token = await deps.resolveToken();
        const secret = deriveCookieSecret(token, deps.cookieSecretFallback);
        const nowSec = Math.floor(Date.now() / 1000);

        if (isApiKey(credential)) {
          if (credential.length < API_KEY_PREFIX.length + 20) {
            return writeError(c, 401, "invalid credential");
          }
          const record = await ctx.db.findApiKeyByHash(hashApiKey(credential));
          if (!record) {
            return writeError(c, 401, "invalid credential");
          }
          const cookieVal = signSessionCookie(
            {
              v: 1,
              k: "api_key",
              kid: record.id,
              iat: nowSec,
              exp: nowSec + SESSION_MAX_AGE_SECONDS,
            },
            secret,
          );
          if (typeof ctx.db.touchApiKey === "function") {
            void ctx.db.touchApiKey(record.id).catch(() => {
              // best-effort display metadata
            });
          }
          c.header("Set-Cookie", buildSessionSetCookie(cookieVal, c));
          const auth = authContextFromApiKey(record, "web_cookie");
          return writeJson(c, 200, await buildAuthMePayload(ctx, auth, token !== ""));
        }

        if (!token || !timingSafeEqual(credential, token)) {
          return writeError(c, 401, "invalid credential");
        }
        const cookieVal = signSessionCookie(
          {
            v: 1,
            k: "admin",
            iat: nowSec,
            exp: nowSec + SESSION_MAX_AGE_SECONDS,
          },
          secret,
        );
        c.header("Set-Cookie", buildSessionSetCookie(cookieVal, c));
        const auth = makeAdminAuthContext("web_cookie");
        return writeJson(c, 200, await buildAuthMePayload(ctx, auth, true));
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async authLogout(c: Context): Promise<Response> {
      c.header("Set-Cookie", buildClearSessionSetCookie(c));
      return writeJson(c, 200, { ok: true });
    },
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
