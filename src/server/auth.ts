import { createHash, createHmac } from "node:crypto";
import type { Context, MiddlewareHandler } from "hono";
import { apiKeyDisplayPrefix, hashApiKey, isApiKey } from "../api/api_keys.js";
import {
  API_KEY_PREFIX,
  DEFAULT_SPACE_ID,
  type ApiAuthType,
  type ApiKeyRecord,
  type SpaceRole,
  type UserRecord,
  type UserRole,
} from "../store/types.js";

export const SESSION_COOKIE_NAME = "llmwiki_session";
export const SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

export type AuthKind = "none" | "legacy_token" | "api_key" | "web_cookie";

export interface AuthContext {
  kind: AuthKind;
  authType?: ApiAuthType;
  authenticated: boolean;
  isGlobalAdmin: boolean;
  defaultSpaceId: string;
  spaceRoles: Record<string, SpaceRole>;
  allowPromote: boolean;
  canManageCredentials: boolean;
  canAccessGlobalSettings: boolean;
  legacyWildcard?: boolean;
  userId?: string;
  username?: string;
  displayName?: string;
  userRole?: UserRole;
  keyId?: string;
  keyName?: string;
  keyPrefix?: string;
  resolvedSpaceId?: string;
}

export interface AuthOptions {
  findApiKeyByHash?: (keyHash: string) => Promise<ApiKeyRecord | null>;
  getApiKeyById?: (id: string) => Promise<ApiKeyRecord | null>;
  touchApiKey?: (id: string) => Promise<void>;
  resolveCookieSecret?: () => Promise<Buffer>;
  hasUsers?: () => Promise<boolean>;
  hasEnabledOAuthProviders?: () => Promise<boolean>;
  getUserById?: (id: string) => Promise<UserRecord | null>;
  listUserSpaceRoles?: (userId: string) => Promise<Record<string, SpaceRole>>;
  cookieSecretFallback?: string;
  /** Short TTL (ms) for caching resolved API-key AuthContext in memory. 0 disables caching. */
  cacheTtlMs?: number;
  /** Minimum interval (ms) between best-effort touchApiKey writes for the same key. */
  touchThrottleMs?: number;
}

export type SessionCookiePayload =
  | {
      v: 1;
      k: "admin" | "api_key";
      kid?: string;
      iat: number;
      exp: number;
    }
  | {
      v: 2;
      k: "user";
      uid: string;
      sv: number;
      iat: number;
      exp: number;
    };

const ROLE_LEVEL: Record<SpaceRole, number> = {
  r: 1,
  rw: 2,
  admin: 3,
};

const requestAuthMap = new WeakMap<Request, AuthContext>();

export function makeAdminAuthContext(kind: "none" | "legacy_token" | "web_cookie"): AuthContext {
  return {
    kind,
    authType: "session",
    authenticated: true,
    isGlobalAdmin: true,
    defaultSpaceId: DEFAULT_SPACE_ID,
    spaceRoles: { "*": "admin" },
    allowPromote: true,
    canManageCredentials: true,
    canAccessGlobalSettings: true,
  };
}

export function makeUnauthenticatedContext(
  authType: ApiAuthType = "anonymous",
  keyPrefix?: string,
): AuthContext {
  return {
    kind: "none",
    authType,
    authenticated: false,
    isGlobalAdmin: false,
    defaultSpaceId: DEFAULT_SPACE_ID,
    spaceRoles: {},
    allowPromote: false,
    canManageCredentials: false,
    canAccessGlobalSettings: false,
    ...(keyPrefix ? { keyPrefix } : {}),
  };
}

export function authContextFromApiKey(
  record: ApiKeyRecord,
  kind: "api_key" | "web_cookie",
): AuthContext {
  const defaultSpaceId = record.default_space_id?.trim() || DEFAULT_SPACE_ID;
  const legacyWildcard = Boolean(record.legacy_wildcard);
  let spaceRoles: Record<string, SpaceRole>;
  if (record.scopes?.spaces !== undefined) {
    spaceRoles = { ...record.scopes.spaces };
  } else if (legacyWildcard) {
    spaceRoles = { "*": "admin" };
  } else {
    spaceRoles = { [defaultSpaceId]: "rw" };
  }
  const allowPromote = Boolean(record.scopes?.allow_promote ?? legacyWildcard);
  return {
    kind,
    authType: "api_key",
    authenticated: true,
    isGlobalAdmin: false,
    defaultSpaceId,
    spaceRoles,
    allowPromote,
    canManageCredentials: false,
    canAccessGlobalSettings: false,
    legacyWildcard,
    keyId: record.id,
    keyName: record.name,
    keyPrefix: record.prefix,
  };
}

export function minSpaceRole(a: SpaceRole, b: SpaceRole): SpaceRole {
  return ROLE_LEVEL[a] <= ROLE_LEVEL[b] ? a : b;
}

export function authContextFromUserApiKey(
  record: ApiKeyRecord,
  owner: UserRecord,
  ownerSpaceRoles: Record<string, SpaceRole>,
  kind: "api_key" | "web_cookie",
): AuthContext | null {
  if (owner.status !== "active") return null;
  const base = authContextFromApiKey(record, kind);
  if (owner.role === "admin") {
    return {
      ...base,
      userId: owner.id,
      username: owner.username,
      displayName: owner.display_name,
      userRole: owner.role,
    };
  }

  const effectiveSpaces: Record<string, SpaceRole> = {};
  const wildcardKeyRole = base.spaceRoles["*"];
  for (const [spaceId, ownerRole] of Object.entries(ownerSpaceRoles)) {
    const keyRole = base.spaceRoles[spaceId] ?? wildcardKeyRole;
    if (keyRole) {
      effectiveSpaces[spaceId] = minSpaceRole(keyRole, ownerRole);
    }
  }

  const defaultSpaceId =
    base.defaultSpaceId in effectiveSpaces
      ? base.defaultSpaceId
      : (Object.keys(effectiveSpaces)[0] ?? owner.default_space_id ?? DEFAULT_SPACE_ID);

  return {
    ...base,
    defaultSpaceId,
    spaceRoles: effectiveSpaces,
    allowPromote: Boolean(base.allowPromote && owner.allow_promote),
    legacyWildcard: false,
    userId: owner.id,
    username: owner.username,
    displayName: owner.display_name,
    userRole: owner.role,
  };
}

export function authContextFromUser(
  user: UserRecord,
  spaceRoles: Record<string, SpaceRole>,
): AuthContext {
  const isAdmin = user.role === "admin";
  return {
    kind: "web_cookie",
    authType: "session",
    authenticated: true,
    isGlobalAdmin: isAdmin,
    defaultSpaceId: user.default_space_id || DEFAULT_SPACE_ID,
    spaceRoles: isAdmin ? { "*": "admin" } : spaceRoles,
    allowPromote: isAdmin || Boolean(user.allow_promote),
    canManageCredentials: true,
    canAccessGlobalSettings: isAdmin,
    userId: user.id,
    username: user.username,
    displayName: user.display_name,
    userRole: user.role,
  };
}

export function getEffectiveSpaceRole(auth: AuthContext, spaceId: string): SpaceRole | null {
  if (!auth.authenticated) return null;
  if (auth.isGlobalAdmin) return "admin";
  return auth.spaceRoles[spaceId] ?? auth.spaceRoles["*"] ?? null;
}

export function hasSpaceRole(auth: AuthContext, spaceId: string, required: SpaceRole): boolean {
  const role = getEffectiveSpaceRole(auth, spaceId);
  return role !== null && ROLE_LEVEL[role] >= ROLE_LEVEL[required];
}

export function resolveTargetSpace(c: Context, auth: AuthContext): string {
  return (
    c.req.query("space")?.trim() ||
    c.req.header("x-llmwiki-space")?.trim() ||
    auth.defaultSpaceId ||
    DEFAULT_SPACE_ID
  );
}

export function getAuthContext(c: Context): AuthContext {
  return requestAuthMap.get(c.req.raw) ?? makeUnauthenticatedContext("anonymous");
}

export function isApiKeyRequest(c: Context): boolean {
  const auth = getAuthContext(c);
  return auth.authenticated && auth.authType === "api_key";
}

export function deriveCookieSecret(token: string, fallbackSecret: string): Buffer {
  if (token) {
    return createHash("sha256").update(`llmwiki-session-v1:${token}`, "utf8").digest();
  }
  return createHash("sha256").update(`llmwiki-session-dev-v1:${fallbackSecret}`, "utf8").digest();
}

export function signSessionCookie(payload: SessionCookiePayload, secret: Buffer): string {
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = createHmac("sha256", secret).update(payloadB64).digest("base64url");
  return `${payloadB64}.${sig}`;
}

export function verifySessionCookie(
  raw: string,
  secret: Buffer,
  nowSec = Math.floor(Date.now() / 1000),
): SessionCookiePayload | null {
  const parts = raw.split(".");
  if (parts.length !== 2) return null;
  const [payloadB64, sig] = parts;
  if (!payloadB64 || !sig) return null;
  const expectedSig = createHmac("sha256", secret).update(payloadB64).digest("base64url");
  if (!timingSafeEqual(sig, expectedSig)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8")) as Record<string, unknown>;
    if (!parsed) return null;
    if (typeof parsed.exp !== "number" || !Number.isFinite(parsed.exp) || parsed.exp <= nowSec) return null;
    if (typeof parsed.iat !== "number" || !Number.isFinite(parsed.iat)) return null;
    if (parsed.v === 1) {
      if (parsed.k !== "admin" && parsed.k !== "api_key") return null;
      if (parsed.k === "api_key" && (typeof parsed.kid !== "string" || !parsed.kid.trim())) return null;
      return parsed as unknown as SessionCookiePayload;
    }
    if (parsed.v === 2) {
      if (parsed.k !== "user") return null;
      if (typeof parsed.uid !== "string" || !parsed.uid.trim()) return null;
      if (typeof parsed.sv !== "number" || !Number.isFinite(parsed.sv) || parsed.sv < 1) return null;
      return parsed as unknown as SessionCookiePayload;
    }
    return null;
  } catch {
    return null;
  }
}

export function parseCookieValue(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    if (k === name) {
      return part.slice(idx + 1).trim();
    }
  }
  return null;
}

export function buildSessionSetCookie(
  value: string,
  c: Context,
  maxAge = SESSION_MAX_AGE_SECONDS,
): string {
  const isHttps = c.req.header("x-forwarded-proto") === "https" || c.req.url.startsWith("https://");
  return `${SESSION_COOKIE_NAME}=${value}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${isHttps ? "; Secure" : ""}`;
}

export function buildClearSessionSetCookie(c: Context): string {
  const isHttps = c.req.header("x-forwarded-proto") === "https" || c.req.url.startsWith("https://");
  return `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${isHttps ? "; Secure" : ""}`;
}

export function timingSafeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i += 1) {
    diff |= (left[i] ?? 0) ^ (right[i] ?? 0);
  }
  return diff === 0;
}

function isAlwaysPublicPath(reqPath: string): boolean {
  if (!reqPath.startsWith("/api/") && reqPath !== "/mcp") {
    return true;
  }
  if (
    reqPath === "/api/v1/health" ||
    reqPath === "/api/v1/skills" ||
    reqPath === "/api/public/wiki/status" ||
    reqPath.startsWith("/api/public/wiki/") ||
    reqPath === "/api/v1/auth/login" ||
    reqPath === "/api/v1/auth/register" ||
    reqPath === "/api/v1/auth/logout"
  ) {
    return true;
  }
  return false;
}

function isCredentialManagementPath(reqPath: string): boolean {
  return reqPath === "/api/v1/api-keys" || reqPath.startsWith("/api/v1/api-keys/");
}

function isApiStatsPath(reqPath: string): boolean {
  return reqPath === "/api/v1/api-stats" || reqPath.startsWith("/api/v1/api-stats/");
}

function isGlobalAdminMutationPath(method: string, reqPath: string): boolean {
  if (method === "POST" || method === "PUT" || method === "DELETE") {
    if (reqPath === "/api/v1/provider-instances" || reqPath.startsWith("/api/v1/provider-instances/")) {
      return true;
    }
    if (
      reqPath === "/api/v1/providers/sync" ||
      reqPath === "/api/v1/acp-agents/check" ||
      reqPath === "/api/v1/harness/check"
    ) {
      return true;
    }
  }
  return false;
}

const SPACE_CHECK_EXEMPT_PREFIXES = [
  "/api/v1/spaces",
  "/api/v1/settings",
  "/api/v1/capabilities",
  "/api/v1/providers",
  "/api/v1/provider-instances",
  "/api/v1/acp-agents",
  "/api/v1/harness",
  "/api/v1/api-keys",
  "/api/v1/api-stats",
  "/api/v1/auth",
  "/api/v1/users",
  "/api/v1/oauth",
  "/api/v1/health",
  "/api/v1/skills",
];

function isSpaceScopedBusinessRoute(reqPath: string): boolean {
  if (!reqPath.startsWith("/api/v1/")) return false;
  for (const prefix of SPACE_CHECK_EXEMPT_PREFIXES) {
    if (reqPath === prefix || reqPath.startsWith(`${prefix}/`)) {
      return false;
    }
  }
  return true;
}

function requiredRoleForRequest(method: string, reqPath: string): SpaceRole {
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return "r";
  if (
    method === "POST" &&
    (reqPath === "/api/v1/documents/batch-get" ||
      reqPath === "/api/v1/archives/files/batch-get" ||
      reqPath === "/api/v1/mirror/items/batch-get" ||
      reqPath === "/api/v1/mirror/flows/layout" ||
      reqPath === "/api/v1/mirror/flows/validate" ||
      reqPath === "/api/v1/mirror/canvas/layout" ||
      reqPath === "/api/v1/ingest/jobs/batch-get" ||
      /^\/api\/v1\/documents\/[^/]+\/promote$/.test(reqPath))
  ) {
    return "r";
  }
  return "rw";
}

interface ApiKeyAuthCacheEntry {
  auth: AuthContext;
  keyId: string;
  expiresAt: number;
}

interface AuthRuntimeCache {
  ttlMs: number;
  touchThrottleMs: number;
  byKeyHash: Map<string, ApiKeyAuthCacheEntry>;
  lastTouchedByKeyId: Map<string, number>;
}

const MAX_AUTH_CACHE_ENTRIES = 256;

function isAuthStateMutationPath(method: string, reqPath: string): boolean {
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return false;
  return (
    reqPath === "/api/v1/api-keys" ||
    reqPath.startsWith("/api/v1/api-keys/") ||
    reqPath === "/api/v1/users" ||
    reqPath.startsWith("/api/v1/users/") ||
    reqPath === "/api/v1/spaces" ||
    reqPath.startsWith("/api/v1/spaces/") ||
    reqPath.startsWith("/api/v1/auth/")
  );
}

function touchBestEffort(options: AuthOptions, id: string, cache?: AuthRuntimeCache): void {
  if (!options.touchApiKey) return;
  if (cache && cache.touchThrottleMs > 0) {
    const now = Date.now();
    const last = cache.lastTouchedByKeyId.get(id) ?? 0;
    if (now - last < cache.touchThrottleMs) return;
    if (cache.lastTouchedByKeyId.size >= MAX_AUTH_CACHE_ENTRIES) {
      cache.lastTouchedByKeyId.clear();
    }
    cache.lastTouchedByKeyId.set(id, now);
  }
  void options.touchApiKey(id).catch(() => {
    // last_used_at is best-effort display metadata
  });
}

async function resolveRequestAuth(
  c: Context,
  resolveToken: () => Promise<string> | string,
  options: AuthOptions,
  cache?: AuthRuntimeCache,
): Promise<{ auth: AuthContext; rejected401: boolean }> {
  const header = c.req.header("authorization") ?? "";
  if (header) {
    const prefix = "Bearer ";
    if (!header.startsWith(prefix)) {
      return { auth: makeUnauthenticatedContext("invalid_key"), rejected401: true };
    }
    const provided = header.slice(prefix.length).trim();
    if (!provided) {
      return { auth: makeUnauthenticatedContext("invalid_key"), rejected401: true };
    }
    if (isApiKey(provided)) {
      const keyPrefix = apiKeyDisplayPrefix(provided);
      if (provided.length < API_KEY_PREFIX.length + 20 || !options.findApiKeyByHash) {
        return { auth: makeUnauthenticatedContext("invalid_key", keyPrefix), rejected401: true };
      }
      const keyHash = hashApiKey(provided);
      if (cache && cache.ttlMs > 0) {
        const hit = cache.byKeyHash.get(keyHash);
        if (hit && hit.expiresAt > Date.now()) {
          touchBestEffort(options, hit.keyId, cache);
          return {
            auth: { ...hit.auth, spaceRoles: { ...hit.auth.spaceRoles } },
            rejected401: false,
          };
        }
        if (hit) cache.byKeyHash.delete(keyHash);
      }
      const record = await options.findApiKeyByHash(keyHash);
      if (!record) {
        return { auth: makeUnauthenticatedContext("invalid_key", keyPrefix), rejected401: true };
      }
      let resolvedAuth: AuthContext;
      if (record.user_id) {
        if (!options.getUserById) {
          return { auth: makeUnauthenticatedContext("invalid_key", keyPrefix), rejected401: true };
        }
        const owner = await options.getUserById(record.user_id);
        if (!owner) {
          return { auth: makeUnauthenticatedContext("invalid_key", keyPrefix), rejected401: true };
        }
        const ownerRoles =
          owner.role === "admin"
            ? { "*": "admin" as const }
            : options.listUserSpaceRoles
              ? await options.listUserSpaceRoles(owner.id)
              : {};
        const effectiveAuth = authContextFromUserApiKey(record, owner, ownerRoles, "api_key");
        if (!effectiveAuth) {
          return { auth: makeUnauthenticatedContext("invalid_key", keyPrefix), rejected401: true };
        }
        resolvedAuth = effectiveAuth;
      } else {
        resolvedAuth = authContextFromApiKey(record, "api_key");
      }
      if (cache && cache.ttlMs > 0) {
        if (cache.byKeyHash.size >= MAX_AUTH_CACHE_ENTRIES) {
          const oldest = cache.byKeyHash.keys().next().value;
          if (oldest) cache.byKeyHash.delete(oldest);
        }
        cache.byKeyHash.set(keyHash, {
          auth: { ...resolvedAuth, spaceRoles: { ...resolvedAuth.spaceRoles } },
          keyId: record.id,
          expiresAt: Date.now() + cache.ttlMs,
        });
      }
      touchBestEffort(options, record.id, cache);
      return { auth: resolvedAuth, rejected401: false };
    }

    const token = await resolveToken();
    if (!token || !timingSafeEqual(provided, token)) {
      return { auth: makeUnauthenticatedContext("invalid_key"), rejected401: true };
    }
    return { auth: makeAdminAuthContext("legacy_token"), rejected401: false };
  }

  const cookieRaw = parseCookieValue(c.req.header("cookie"), SESSION_COOKIE_NAME);
  if (cookieRaw) {
    const token = await resolveToken();
    const secret = options.resolveCookieSecret
      ? await options.resolveCookieSecret()
      : deriveCookieSecret(token, options.cookieSecretFallback ?? "");
    const payload = verifySessionCookie(cookieRaw, secret);
    if (!payload) {
      return { auth: makeUnauthenticatedContext("invalid_key"), rejected401: true };
    }
    if (payload.v === 2) {
      if (!options.getUserById) {
        return { auth: makeUnauthenticatedContext("invalid_key"), rejected401: true };
      }
      const user = await options.getUserById(payload.uid);
      if (!user || user.status !== "active" || user.session_version !== payload.sv) {
        return { auth: makeUnauthenticatedContext("invalid_key"), rejected401: true };
      }
      const roles =
        user.role === "admin"
          ? { "*": "admin" as const }
          : options.listUserSpaceRoles
            ? await options.listUserSpaceRoles(user.id)
            : {};
      return { auth: authContextFromUser(user, roles), rejected401: false };
    }
    if (payload.k === "admin") {
      if (!token) {
        return { auth: makeUnauthenticatedContext("invalid_key"), rejected401: true };
      }
      return { auth: makeAdminAuthContext("web_cookie"), rejected401: false };
    }
    if (!payload.kid || !options.getApiKeyById) {
      return { auth: makeUnauthenticatedContext("invalid_key"), rejected401: true };
    }
    const record = await options.getApiKeyById(payload.kid);
    if (!record) {
      return { auth: makeUnauthenticatedContext("invalid_key"), rejected401: true };
    }
    if (record.user_id) {
      if (!options.getUserById) {
        return { auth: makeUnauthenticatedContext("invalid_key"), rejected401: true };
      }
      const owner = await options.getUserById(record.user_id);
      if (!owner) {
        return { auth: makeUnauthenticatedContext("invalid_key"), rejected401: true };
      }
      const ownerRoles =
        owner.role === "admin"
          ? { "*": "admin" as const }
          : options.listUserSpaceRoles
            ? await options.listUserSpaceRoles(owner.id)
            : {};
      const effectiveAuth = authContextFromUserApiKey(record, owner, ownerRoles, "web_cookie");
      if (!effectiveAuth) {
        return { auth: makeUnauthenticatedContext("invalid_key"), rejected401: true };
      }
      touchBestEffort(options, record.id);
      return { auth: effectiveAuth, rejected401: false };
    }
    touchBestEffort(options, record.id);
    return { auth: authContextFromApiKey(record, "web_cookie"), rejected401: false };
  }

  const token = await resolveToken();
  const hasUsers = options.hasUsers ? await options.hasUsers() : false;
  const hasOAuth = options.hasEnabledOAuthProviders ? await options.hasEnabledOAuthProviders() : false;
  if (!token && !hasUsers && !hasOAuth) {
    return { auth: makeAdminAuthContext("none"), rejected401: false };
  }
  return { auth: makeUnauthenticatedContext("anonymous"), rejected401: true };
}

export function bearerAuth(
  resolveToken: () => Promise<string> | string,
  options: AuthOptions,
): MiddlewareHandler {
  const cache: AuthRuntimeCache | undefined =
    (options.cacheTtlMs ?? 0) > 0 || (options.touchThrottleMs ?? 0) > 0
      ? {
          ttlMs: Math.max(0, options.cacheTtlMs ?? 0),
          touchThrottleMs: Math.max(0, options.touchThrottleMs ?? 0),
          byKeyHash: new Map(),
          lastTouchedByKeyId: new Map(),
        }
      : undefined;

  return async (c, next) => {
    const reqPath = c.req.path;
    if (isAlwaysPublicPath(reqPath)) {
      requestAuthMap.set(c.req.raw, makeUnauthenticatedContext("anonymous"));
      await next();
      return;
    }

    const { auth, rejected401 } = await resolveRequestAuth(c, resolveToken, options, cache);
    requestAuthMap.set(c.req.raw, auth);

    if (
      reqPath === "/api/v1/auth/me" ||
      reqPath === "/api/v1/auth/setup" ||
      reqPath === "/api/v1/auth/sso/exchange" ||
      reqPath.startsWith("/api/v1/auth/oauth/")
    ) {
      await next();
      return;
    }

    if (rejected401 || !auth.authenticated) {
      return c.json({ error: "unauthorized" }, 401);
    }

    if (isCredentialManagementPath(reqPath) && !auth.canManageCredentials) {
      return c.json({ error: "api key cannot manage credentials" }, 403);
    }
    if (isApiStatsPath(reqPath) && !auth.isGlobalAdmin) {
      return c.json({ error: "api key cannot access api stats" }, 403);
    }

    const method = c.req.method.toUpperCase();
    if (isGlobalAdminMutationPath(method, reqPath) && !auth.canAccessGlobalSettings) {
      return c.json({ error: "forbidden: global admin required" }, 403);
    }

    const isCrossSpaceReadOnly =
      (method === "GET" || method === "HEAD") &&
      ((reqPath === "/api/v1/dashboard" && c.req.query("scope")?.trim().toLowerCase() === "all") ||
        reqPath === "/api/v1/lint/summary");

    if (isSpaceScopedBusinessRoute(reqPath) && !isCrossSpaceReadOnly) {
      const targetSpace = resolveTargetSpace(c, auth);
      auth.resolvedSpaceId = targetSpace;
      const required = requiredRoleForRequest(method, reqPath);
      if (!hasSpaceRole(auth, targetSpace, required)) {
        return c.json({ error: "forbidden: insufficient space permission" }, 403);
      }
    }

    await next();
    if (cache && isAuthStateMutationPath(method, reqPath)) {
      cache.byKeyHash.clear();
    }
  };
}
