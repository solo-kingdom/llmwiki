import type { Context } from "hono";
import { record } from "../activity/index.js";
import { resolveAllOAuthProviders } from "../auth/oauth.js";
import { hashPassword, validatePassword, verifyPassword } from "../auth/password.js";
import { ensurePersonalSpaceForUser } from "../auth/provision.js";
import {
  authContextFromApiKey,
  authContextFromUser,
  authContextFromUserApiKey,
  buildClearSessionSetCookie,
  buildSessionSetCookie,
  deriveCookieSecret,
  getAuthContext,
  getEffectiveSpaceRole,
  hasSpaceRole,
  isApiKeyRequest,
  makeAdminAuthContext,
  SESSION_MAX_AGE_SECONDS,
  signSessionCookie,
  timingSafeEqual,
  type AuthContext,
} from "../server/auth.js";
import { UserConflictError, UserValidationError } from "../store/postgres/users.js";
import {
  API_KEY_PREFIX,
  CONFIG_AUTH_SELF_REGISTRATION_ENABLED,
  DEFAULT_SPACE_ID,
  type OAuthProviderPublicSummary,
  type SpaceRole,
} from "../store/types.js";
import { hashApiKey, isApiKey } from "./api_keys.js";
import { getID, isSpaceLockedPrivate, readJsonBody, writeError, writeJson, type ApiContext } from "./context.js";

export interface AuthApiDeps {
  resolveToken: () => Promise<string>;
  resolveCookieSecret?: () => Promise<Buffer>;
  hasUsers?: () => Promise<boolean>;
  hasEnabledOAuthProviders?: () => Promise<boolean>;
  cookieSecretFallback: string;
}

interface VisibleSpaceSummary {
  id: string;
  name: string;
  description: string;
  kind: "private" | "shared";
  visibility: "private" | "public_readonly";
  allow_public: boolean;
  public_locked: boolean;
  mirror_enabled: boolean;
  sort_order: number;
  role: SpaceRole;
  mounted_space_ids: string[];
}

async function resolveSecret(deps: AuthApiDeps, token: string): Promise<Buffer> {
  if (deps.resolveCookieSecret) {
    return deps.resolveCookieSecret();
  }
  return deriveCookieSecret(token, deps.cookieSecretFallback);
}

async function isSelfRegistrationEnabled(ctx: ApiContext): Promise<boolean> {
  try {
    const raw = (await ctx.db.getConfig(CONFIG_AUTH_SELF_REGISTRATION_ENABLED)).trim().toLowerCase();
    return raw === "true" || raw === "1";
  } catch {
    return false;
  }
}

async function listPublicOAuthProviders(ctx: ApiContext): Promise<OAuthProviderPublicSummary[]> {
  try {
    const rows = await resolveAllOAuthProviders(ctx.db, true);
    return rows.map((p) => ({ id: p.id, name: p.name, preset: p.preset }));
  } catch {
    return [];
  }
}

async function getUserCount(ctx: ApiContext, deps: AuthApiDeps): Promise<number> {
  if (typeof ctx.db.countUsers === "function") {
    return ctx.db.countUsers();
  }
  if (deps.hasUsers) {
    return (await deps.hasUsers()) ? 1 : 0;
  }
  return 0;
}

async function buildAuthMeta(ctx: ApiContext, deps: AuthApiDeps, auth: AuthContext, token: string) {
  const userCount = await getUserCount(ctx, deps);
  const oauthProviders = await listPublicOAuthProviders(ctx);
  const hasOAuth = oauthProviders.length > 0 || (deps.hasEnabledOAuthProviders ? await deps.hasEnabledOAuthProviders() : false);
  const authRequired = token !== "" || userCount > 0 || hasOAuth;
  const selfRegistrationEnabled = await isSelfRegistrationEnabled(ctx);
  return {
    authRequired,
    userCount,
    oauthProviders,
    selfRegistrationEnabled,
    multiUserEnabled: userCount > 0,
    canBootstrapAdmin: userCount === 0,
    setupRequired: userCount === 0 && authRequired && token === "",
    setupRequiresApiToken: userCount === 0 && token !== "" && !auth.isGlobalAdmin,
    legacyTokenEnabled: token !== "",
  };
}

async function buildAuthMePayload(
  ctx: ApiContext,
  deps: AuthApiDeps,
  auth: AuthContext,
  token: string,
) {
  const meta = await buildAuthMeta(ctx, deps, auth, token);
  const baseMeta = {
    auth_required: meta.authRequired,
    multi_user_enabled: meta.multiUserEnabled,
    setup_required: meta.setupRequired,
    can_bootstrap_admin: meta.canBootstrapAdmin,
    setup_requires_api_token: meta.setupRequiresApiToken,
    self_registration_enabled: meta.selfRegistrationEnabled,
    legacy_token_enabled: meta.legacyTokenEnabled,
    oauth_providers: meta.oauthProviders,
  };

  if (!auth.authenticated) {
    return {
      ...baseMeta,
      authenticated: false,
      user: null,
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
            mirror_enabled: false,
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
      public_locked: isSpaceLockedPrivate(ctx, space.id),
      mirror_enabled: Boolean(space.mirror_enabled),
      sort_order: space.sort_order,
      role,
      mounted_space_ids: mountedSpaceIds,
    });
  }

  const defaultSpaceId = visibleSpaces.some((s) => s.id === auth.defaultSpaceId)
    ? auth.defaultSpaceId
    : (visibleSpaces[0]?.id ?? auth.defaultSpaceId);

  let userSummary: {
    id: string;
    username: string;
    display_name: string;
    email: string;
    role: "admin" | "member";
    allow_promote: boolean;
    has_password: boolean;
  } | null = null;
  if (auth.userId && typeof ctx.db.getUserById === "function") {
    const userRow = await ctx.db.getUserById(auth.userId);
    if (userRow) {
      userSummary = {
        id: userRow.id,
        username: userRow.username,
        display_name: userRow.display_name,
        email: userRow.email,
        role: userRow.role,
        allow_promote: userRow.allow_promote,
        has_password: userRow.has_password,
      };
    }
  }

  return {
    ...baseMeta,
    authenticated: true,
    auth_kind: auth.kind,
    auth_type: auth.authType ?? (auth.kind === "api_key" ? "api_key" : "session"),
    is_global_admin: auth.isGlobalAdmin,
    can_manage_credentials: auth.canManageCredentials,
    can_access_global_settings: auth.canAccessGlobalSettings,
    allow_promote: auth.allowPromote,
    default_space_id: defaultSpaceId,
    user: userSummary,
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
        const token = await deps.resolveToken();
        return writeJson(c, 200, await buildAuthMePayload(ctx, deps, auth, token));
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async authSetup(c: Context): Promise<Response> {
      if (typeof ctx.db.countUsers !== "function" || typeof ctx.db.createUser !== "function") {
        return writeError(c, 501, "user management is not supported by this store");
      }
      const body = await readJsonBody<{
        username?: unknown;
        password?: unknown;
        display_name?: unknown;
        email?: unknown;
        api_token?: unknown;
      }>(c);
      if (!body) return writeError(c, 400, "invalid request body");

      try {
        const count = await ctx.db.countUsers();
        if (count > 0) {
          return writeError(c, 409, "initial admin already exists");
        }

        const token = await deps.resolveToken();
        const currentAuth = getAuthContext(c);
        if (token && !currentAuth.isGlobalAdmin) {
          const providedToken = typeof body.api_token === "string" ? body.api_token.trim() : "";
          if (!providedToken || !timingSafeEqual(providedToken, token)) {
            return writeError(c, 403, "valid api_token is required to initialize first admin");
          }
        }

        const username = typeof body.username === "string" ? body.username : "";
        const password = typeof body.password === "string" ? body.password : "";
        const passErr = validatePassword(password);
        if (passErr) return writeError(c, 400, passErr);

        const passwordHash = await hashPassword(password);
        const created = await ctx.db.createUser({
          username,
          display_name: typeof body.display_name === "string" ? body.display_name : "",
          email: typeof body.email === "string" ? body.email : "",
          password_hash: passwordHash,
          role: "admin",
          status: "active",
          allow_promote: true,
        });
        const user = await ensurePersonalSpaceForUser(ctx.db, created);

        const secret = await resolveSecret(deps, token);
        const nowSec = Math.floor(Date.now() / 1000);
        const cookieVal = signSessionCookie(
          {
            v: 2,
            k: "user",
            uid: user.id,
            sv: user.session_version,
            iat: nowSec,
            exp: nowSec + SESSION_MAX_AGE_SECONDS,
          },
          secret,
        );
        c.header("Set-Cookie", buildSessionSetCookie(cookieVal, c));

        record(ctx.db, {
          level: "info",
          category: "system",
          action: "admin_bootstrapped",
          message: `已初始化首个管理员账号「${user.username}」`,
          resourceType: "user",
          resourceId: user.id,
          source: "api",
        });

        const auth = authContextFromUser(user, { "*": "admin" });
        return writeJson(c, 201, await buildAuthMePayload(ctx, deps, auth, token));
      } catch (error) {
        if (error instanceof UserValidationError) return writeError(c, 400, error.message);
        if (error instanceof UserConflictError) return writeError(c, 409, error.message);
        return writeError(c, 500, errorMessage(error));
      }
    },

    async authRegister(c: Context): Promise<Response> {
      if (typeof ctx.db.createUser !== "function") {
        return writeError(c, 501, "user management is not supported by this store");
      }
      try {
        if (!(await isSelfRegistrationEnabled(ctx))) {
          return writeError(c, 403, "self registration is disabled");
        }
        const body = await readJsonBody<{
          username?: unknown;
          password?: unknown;
          display_name?: unknown;
          email?: unknown;
        }>(c);
        if (!body) return writeError(c, 400, "invalid request body");

        const username = typeof body.username === "string" ? body.username : "";
        const password = typeof body.password === "string" ? body.password : "";
        const passErr = validatePassword(password);
        if (passErr) return writeError(c, 400, passErr);

        const passwordHash = await hashPassword(password);
        const created = await ctx.db.createUser({
          username,
          display_name: typeof body.display_name === "string" ? body.display_name : "",
          email: typeof body.email === "string" ? body.email : "",
          password_hash: passwordHash,
          role: "member",
          status: "active",
          allow_promote: false,
        });
        const user = await ensurePersonalSpaceForUser(ctx.db, created);
        const roles =
          typeof ctx.db.listUserSpaceRoles === "function"
            ? await ctx.db.listUserSpaceRoles(user.id)
            : {};

        const token = await deps.resolveToken();
        const secret = await resolveSecret(deps, token);
        const nowSec = Math.floor(Date.now() / 1000);
        const cookieVal = signSessionCookie(
          {
            v: 2,
            k: "user",
            uid: user.id,
            sv: user.session_version,
            iat: nowSec,
            exp: nowSec + SESSION_MAX_AGE_SECONDS,
          },
          secret,
        );
        c.header("Set-Cookie", buildSessionSetCookie(cookieVal, c));

        record(ctx.db, {
          level: "info",
          category: "system",
          action: "user_registered",
          message: `用户「${user.username}」完成自助注册`,
          resourceType: "user",
          resourceId: user.id,
          source: "api",
        });

        const auth = authContextFromUser(user, roles);
        return writeJson(c, 201, await buildAuthMePayload(ctx, deps, auth, token));
      } catch (error) {
        if (error instanceof UserValidationError) return writeError(c, 400, error.message);
        if (error instanceof UserConflictError) return writeError(c, 409, error.message);
        return writeError(c, 500, errorMessage(error));
      }
    },

    async authLogin(c: Context): Promise<Response> {
      const body = await readJsonBody<{
        credential?: unknown;
        username?: unknown;
        password?: unknown;
      }>(c);
      if (!body) return writeError(c, 400, "invalid request body");

      const username = typeof body.username === "string" ? body.username.trim().toLowerCase() : "";
      const password = typeof body.password === "string" ? body.password : "";
      const credential = typeof body.credential === "string" ? body.credential.trim() : "";

      try {
        const token = await deps.resolveToken();
        const secret = await resolveSecret(deps, token);
        const nowSec = Math.floor(Date.now() / 1000);

        if (username || password) {
          if (!username || !password) {
            return writeError(c, 400, "username and password are required");
          }
          if (typeof ctx.db.getUserByUsername !== "function") {
            return writeError(c, 501, "user management is not supported by this store");
          }
          const user = await ctx.db.getUserByUsername(username);
          if (!user || user.status !== "active" || !user.password_hash) {
            return writeError(c, 401, "invalid username or password");
          }
          const ok = await verifyPassword(password, user.password_hash);
          if (!ok) {
            return writeError(c, 401, "invalid username or password");
          }
          if (typeof ctx.db.touchUserLogin === "function") {
            void ctx.db.touchUserLogin(user.id).catch(() => undefined);
          }
          const roles =
            user.role === "admin"
              ? { "*": "admin" as const }
              : typeof ctx.db.listUserSpaceRoles === "function"
                ? await ctx.db.listUserSpaceRoles(user.id)
                : {};
          const cookieVal = signSessionCookie(
            {
              v: 2,
              k: "user",
              uid: user.id,
              sv: user.session_version,
              iat: nowSec,
              exp: nowSec + SESSION_MAX_AGE_SECONDS,
            },
            secret,
          );
          c.header("Set-Cookie", buildSessionSetCookie(cookieVal, c));
          const auth = authContextFromUser(user, roles);
          return writeJson(c, 200, await buildAuthMePayload(ctx, deps, auth, token));
        }

        if (!credential) {
          return writeError(c, 400, "credential or username/password is required");
        }

        if (isApiKey(credential)) {
          if (credential.length < API_KEY_PREFIX.length + 20) {
            return writeError(c, 401, "invalid credential");
          }
          const recordRow = await ctx.db.findApiKeyByHash(hashApiKey(credential));
          if (!recordRow) {
            return writeError(c, 401, "invalid credential");
          }
          let auth: AuthContext;
          if (recordRow.user_id) {
            if (typeof ctx.db.getUserById !== "function") {
              return writeError(c, 401, "invalid credential");
            }
            const owner = await ctx.db.getUserById(recordRow.user_id);
            if (!owner) {
              return writeError(c, 401, "invalid credential");
            }
            const ownerRoles =
              owner.role === "admin"
                ? { "*": "admin" as const }
                : typeof ctx.db.listUserSpaceRoles === "function"
                  ? await ctx.db.listUserSpaceRoles(owner.id)
                  : {};
            const resolvedAuth = authContextFromUserApiKey(recordRow, owner, ownerRoles, "web_cookie");
            if (!resolvedAuth) {
              return writeError(c, 401, "invalid credential");
            }
            auth = resolvedAuth;
          } else {
            auth = authContextFromApiKey(recordRow, "web_cookie");
          }
          const cookieVal = signSessionCookie(
            {
              v: 1,
              k: "api_key",
              kid: recordRow.id,
              iat: nowSec,
              exp: nowSec + SESSION_MAX_AGE_SECONDS,
            },
            secret,
          );
          if (typeof ctx.db.touchApiKey === "function") {
            void ctx.db.touchApiKey(recordRow.id).catch(() => undefined);
          }
          c.header("Set-Cookie", buildSessionSetCookie(cookieVal, c));
          return writeJson(c, 200, await buildAuthMePayload(ctx, deps, auth, token));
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
        return writeJson(c, 200, await buildAuthMePayload(ctx, deps, auth, token));
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async authLogout(c: Context): Promise<Response> {
      c.header("Set-Cookie", buildClearSessionSetCookie(c));
      return writeJson(c, 200, { ok: true });
    },

    async authChangePassword(c: Context): Promise<Response> {
      const auth = getAuthContext(c);
      if (!auth.authenticated || !auth.userId || isApiKeyRequest(c)) {
        return writeError(c, 403, "user session required");
      }
      if (typeof ctx.db.getUserById !== "function" || typeof ctx.db.updateUser !== "function") {
        return writeError(c, 501, "user management is not supported by this store");
      }

      const body = await readJsonBody<{
        current_password?: unknown;
        new_password?: unknown;
        display_name?: unknown;
      }>(c);
      if (!body) return writeError(c, 400, "invalid request body");

      try {
        const user = await ctx.db.getUserById(auth.userId);
        if (!user) return writeError(c, 404, "user not found");

        const newPassword = typeof body.new_password === "string" ? body.new_password : "";
        const displayName = typeof body.display_name === "string" ? body.display_name.trim() : undefined;

        if (!newPassword && displayName === undefined) {
          return writeError(c, 400, "new_password or display_name is required");
        }

        let nextPasswordHash: string | undefined;
        let bumpSessionVersion = false;
        if (newPassword) {
          const passErr = validatePassword(newPassword);
          if (passErr) return writeError(c, 400, passErr);
          if (user.password_hash) {
            const currentPassword = typeof body.current_password === "string" ? body.current_password : "";
            if (!currentPassword || !(await verifyPassword(currentPassword, user.password_hash))) {
              return writeError(c, 401, "current password is incorrect");
            }
          }
          nextPasswordHash = await hashPassword(newPassword);
          bumpSessionVersion = true;
        }

        const updated = await ctx.db.updateUser(user.id, {
          ...(displayName !== undefined ? { display_name: displayName } : {}),
          ...(nextPasswordHash !== undefined ? { password_hash: nextPasswordHash } : {}),
          ...(bumpSessionVersion ? { bump_session_version: true } : {}),
        });
        if (!updated) return writeError(c, 404, "user not found");

        if (bumpSessionVersion) {
          const token = await deps.resolveToken();
          const secret = await resolveSecret(deps, token);
          const nowSec = Math.floor(Date.now() / 1000);
          const cookieVal = signSessionCookie(
            {
              v: 2,
              k: "user",
              uid: updated.id,
              sv: updated.session_version,
              iat: nowSec,
              exp: nowSec + SESSION_MAX_AGE_SECONDS,
            },
            secret,
          );
          c.header("Set-Cookie", buildSessionSetCookie(cookieVal, c));
        }

        return writeJson(c, 200, { ok: true, user: updated });
      } catch (error) {
        if (error instanceof UserValidationError) return writeError(c, 400, error.message);
        return writeError(c, 500, errorMessage(error));
      }
    },

    async listMyIdentities(c: Context): Promise<Response> {
      const auth = getAuthContext(c);
      if (!auth.authenticated || !auth.userId || isApiKeyRequest(c)) {
        return writeError(c, 403, "user session required");
      }
      if (typeof ctx.db.listUserIdentities !== "function") {
        return writeError(c, 501, "user identities are not supported by this store");
      }
      try {
        const identities = await ctx.db.listUserIdentities(auth.userId);
        return writeJson(c, 200, { identities });
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async deleteMyIdentity(c: Context): Promise<Response> {
      const auth = getAuthContext(c);
      if (!auth.authenticated || !auth.userId || isApiKeyRequest(c)) {
        return writeError(c, 403, "user session required");
      }
      if (
        typeof ctx.db.getUserById !== "function" ||
        typeof ctx.db.listUserIdentities !== "function" ||
        typeof ctx.db.deleteUserIdentity !== "function"
      ) {
        return writeError(c, 501, "user identities are not supported by this store");
      }
      const id = getID(c);
      if (!id) return writeError(c, 400, "id is required");

      try {
        const user = await ctx.db.getUserById(auth.userId);
        if (!user) return writeError(c, 404, "user not found");
        const identities = await ctx.db.listUserIdentities(auth.userId);
        const target = identities.find((item) => item.id === id);
        if (!target) return writeError(c, 404, "identity not found");

        if (!user.password_hash && identities.length <= 1) {
          return writeError(c, 400, "cannot unlink the last login method without a password");
        }
        const deleted = await ctx.db.deleteUserIdentity(id, auth.userId);
        if (!deleted) return writeError(c, 404, "identity not found");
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
