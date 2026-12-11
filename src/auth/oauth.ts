import { createHash, createHmac, createPublicKey, randomBytes, verify as cryptoVerify } from "node:crypto";
import type { Context } from "hono";
import { timingSafeEqual } from "../server/auth.js";
import type { Store } from "../store/interfaces.js";
import type {
  OAuthProviderPreset,
  OAuthProviderRecord,
  UserRecord,
  UserRole,
} from "../store/types.js";
import { ensurePersonalSpaceForUser } from "./provision.js";

export const OAUTH_STATE_COOKIE_NAME = "llmwiki_oauth_state";
export const OAUTH_STATE_TTL_SECONDS = 600;
const CLOCK_SKEW_SECONDS = 60;
const DISCOVERY_CACHE_TTL_MS = 10 * 60 * 1000;
const JWKS_CACHE_TTL_MS = 5 * 60 * 1000;

export class OAuthError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, status = 400, message?: string) {
    super(message || code);
    this.name = "OAuthError";
    this.code = code;
    this.status = status;
  }
}

export interface ResolvedOAuthProvider extends OAuthProviderRecord {
  source: "db" | "env";
}

export interface OAuthStateCookiePayload {
  s: string;
  n: string;
  exp: number;
}

export interface OAuthUserProfile {
  subject: string;
  username: string;
  displayName: string;
  email: string;
  avatarUrl: string;
}

interface JwkEntry {
  kid?: string;
  kty?: string;
  use?: string;
  alg?: string;
  [key: string]: unknown;
}

interface OidcDiscoveryDoc {
  authorization_endpoint?: string;
  token_endpoint?: string;
  userinfo_endpoint?: string;
  jwks_uri?: string;
}

const discoveryCache = new Map<string, { fetchedAt: number; doc: OidcDiscoveryDoc }>();
const jwksCache = new Map<string, { fetchedAt: number; keys: JwkEntry[] }>();

export function clearOAuthCachesForTest(): void {
  discoveryCache.clear();
  jwksCache.clear();
}

function stripTrailingSlash(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

function parseCsvOrJsonList(raw: string | undefined): string[] {
  if (!raw || !raw.trim()) return [];
  const trimmed = raw.trim();
  if (trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.map((v) => String(v).trim()).filter(Boolean);
      }
    } catch {
      // fallback to csv
    }
  }
  return trimmed
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
}

async function fetchOidcDiscovery(issuerUrl: string): Promise<OidcDiscoveryDoc> {
  const cleanIssuer = stripTrailingSlash(issuerUrl);
  if (!cleanIssuer) return {};
  const cached = discoveryCache.get(cleanIssuer);
  if (cached && Date.now() - cached.fetchedAt < DISCOVERY_CACHE_TTL_MS) {
    return cached.doc;
  }
  try {
    const res = await fetch(`${cleanIssuer}/.well-known/openid-configuration`, {
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return {};
    const doc = (await res.json()) as OidcDiscoveryDoc;
    discoveryCache.set(cleanIssuer, { fetchedAt: Date.now(), doc });
    return doc;
  } catch {
    return {};
  }
}

export async function applyOAuthPresetDefaults(input: {
  preset: OAuthProviderPreset;
  issuer_url?: string;
  authorize_url?: string;
  token_url?: string;
  userinfo_url?: string;
  jwks_url?: string;
  scopes?: string;
}): Promise<{
  issuer_url: string;
  authorize_url: string;
  token_url: string;
  userinfo_url: string;
  jwks_url: string;
  scopes: string;
}> {
  const issuer = stripTrailingSlash(input.issuer_url ?? "");
  let authorizeUrl = (input.authorize_url ?? "").trim();
  let tokenUrl = (input.token_url ?? "").trim();
  let userinfoUrl = (input.userinfo_url ?? "").trim();
  let jwksUrl = (input.jwks_url ?? "").trim();
  let scopes = (input.scopes ?? "").trim();

  if (input.preset === "casdoor") {
    if (issuer) {
      if (!authorizeUrl) authorizeUrl = `${issuer}/login/oauth/authorize`;
      if (!tokenUrl) tokenUrl = `${issuer}/api/login/oauth/access_token`;
      if (!userinfoUrl) userinfoUrl = `${issuer}/api/userinfo`;
      if (!jwksUrl) jwksUrl = `${issuer}/.well-known/jwks`;
    }
    if (!scopes) scopes = "openid profile email";
  } else if (input.preset === "github") {
    if (!authorizeUrl) authorizeUrl = "https://github.com/login/oauth/authorize";
    if (!tokenUrl) tokenUrl = "https://github.com/login/oauth/access_token";
    if (!userinfoUrl) userinfoUrl = "https://api.github.com/user";
    if (!scopes) scopes = "read:user user:email";
  } else if (input.preset === "oidc") {
    if (issuer && (!authorizeUrl || !tokenUrl || !jwksUrl || !userinfoUrl)) {
      const doc = await fetchOidcDiscovery(issuer);
      if (!authorizeUrl && doc.authorization_endpoint) authorizeUrl = doc.authorization_endpoint;
      if (!tokenUrl && doc.token_endpoint) tokenUrl = doc.token_endpoint;
      if (!userinfoUrl && doc.userinfo_endpoint) userinfoUrl = doc.userinfo_endpoint;
      if (!jwksUrl && doc.jwks_uri) jwksUrl = doc.jwks_uri;
    }
    if (!scopes) scopes = "openid profile email";
  } else if (!scopes) {
    scopes = "openid profile email";
  }

  return {
    issuer_url: issuer,
    authorize_url: authorizeUrl,
    token_url: tokenUrl,
    userinfo_url: userinfoUrl,
    jwks_url: jwksUrl,
    scopes,
  };
}

export async function loadEnvOAuthProviders(
  env: NodeJS.ProcessEnv = process.env,
): Promise<ResolvedOAuthProvider[]> {
  const results: ResolvedOAuthProvider[] = [];
  const nowIso = new Date(0).toISOString();

  const jsonRaw = env.LLMWIKI_OAUTH_PROVIDERS_JSON?.trim() ?? "";
  if (jsonRaw) {
    try {
      const parsed = JSON.parse(jsonRaw);
      if (Array.isArray(parsed)) {
        for (let idx = 0; idx < parsed.length; idx += 1) {
          const item = parsed[idx] as Record<string, unknown>;
          if (!item || typeof item !== "object") continue;
          const id = String(item.id ?? "").trim().toLowerCase();
          const clientId = String(item.client_id ?? "").trim();
          if (!id || !clientId) continue;
          const presetRaw = String(item.preset ?? "oidc").trim().toLowerCase();
          const preset: OAuthProviderPreset =
            presetRaw === "casdoor" || presetRaw === "github" || presetRaw === "custom" ? presetRaw : "oidc";
          const defaults = await applyOAuthPresetDefaults({
            preset,
            issuer_url: typeof item.issuer_url === "string" ? item.issuer_url : "",
            authorize_url: typeof item.authorize_url === "string" ? item.authorize_url : "",
            token_url: typeof item.token_url === "string" ? item.token_url : "",
            userinfo_url: typeof item.userinfo_url === "string" ? item.userinfo_url : "",
            jwks_url: typeof item.jwks_url === "string" ? item.jwks_url : "",
            scopes: typeof item.scopes === "string" ? item.scopes : "",
          });
          if (!defaults.authorize_url || !defaults.token_url) continue;
          results.push({
            id,
            name: String(item.name ?? id).trim() || id,
            preset,
            enabled: item.enabled !== false,
            client_id: clientId,
            client_secret: String(item.client_secret ?? ""),
            ...defaults,
            allowed_origins: Array.isArray(item.allowed_origins)
              ? item.allowed_origins.map((v) => String(v).trim()).filter(Boolean)
              : [],
            trusted_client_ids: Array.isArray(item.trusted_client_ids)
              ? item.trusted_client_ids.map((v) => String(v).trim()).filter(Boolean)
              : [],
            auto_create_user: item.auto_create_user !== false,
            admin_subjects: Array.isArray(item.admin_subjects)
              ? item.admin_subjects.map((v) => String(v).trim()).filter(Boolean)
              : [],
            admin_usernames: Array.isArray(item.admin_usernames)
              ? item.admin_usernames.map((v) => String(v).trim().toLowerCase()).filter(Boolean)
              : [],
            sort_order: typeof item.sort_order === "number" ? item.sort_order : idx,
            created_at: nowIso,
            updated_at: nowIso,
            source: "env",
          });
        }
      }
    } catch {
      // ignore invalid LLMWIKI_OAUTH_PROVIDERS_JSON
    }
  }

  const singleClientId = env.LLMWIKI_OAUTH_CLIENT_ID?.trim() ?? "";
  const singleEnabledRaw = env.LLMWIKI_OAUTH_ENABLED?.trim().toLowerCase();
  const singleEnabled = singleEnabledRaw === undefined ? true : singleEnabledRaw !== "false" && singleEnabledRaw !== "0";
  if (singleClientId) {
    const presetRaw = (env.LLMWIKI_OAUTH_PRESET ?? "oidc").trim().toLowerCase();
    const preset: OAuthProviderPreset =
      presetRaw === "casdoor" || presetRaw === "github" || presetRaw === "custom" ? presetRaw : "oidc";
    const id = (env.LLMWIKI_OAUTH_ID ?? preset).trim().toLowerCase() || "oauth";
    const defaults = await applyOAuthPresetDefaults({
      preset,
      issuer_url: env.LLMWIKI_OAUTH_ISSUER_URL,
      authorize_url: env.LLMWIKI_OAUTH_AUTHORIZE_URL,
      token_url: env.LLMWIKI_OAUTH_TOKEN_URL,
      userinfo_url: env.LLMWIKI_OAUTH_USERINFO_URL,
      jwks_url: env.LLMWIKI_OAUTH_JWKS_URL,
      scopes: env.LLMWIKI_OAUTH_SCOPES,
    });
    if (defaults.authorize_url && defaults.token_url && !results.some((r) => r.id === id)) {
      results.push({
        id,
        name: env.LLMWIKI_OAUTH_NAME?.trim() || (preset === "casdoor" ? "Casdoor SSO" : preset === "github" ? "GitHub" : "OAuth2 SSO"),
        preset,
        enabled: singleEnabled,
        client_id: singleClientId,
        client_secret: env.LLMWIKI_OAUTH_CLIENT_SECRET ?? "",
        ...defaults,
        allowed_origins: parseCsvOrJsonList(env.LLMWIKI_OAUTH_ALLOWED_ORIGINS),
        trusted_client_ids: [],
        auto_create_user: env.LLMWIKI_OAUTH_AUTO_CREATE_USER?.trim().toLowerCase() !== "false",
        admin_subjects: parseCsvOrJsonList(env.LLMWIKI_OAUTH_ADMIN_SUBJECTS),
        admin_usernames: parseCsvOrJsonList(env.LLMWIKI_OAUTH_ADMIN_USERNAMES).map((u) => u.toLowerCase()),
        sort_order: 0,
        created_at: nowIso,
        updated_at: nowIso,
        source: "env",
      });
    }
  }

  return results;
}

export async function resolveAllOAuthProviders(
  db: Store,
  onlyEnabled = false,
): Promise<ResolvedOAuthProvider[]> {
  const byId = new Map<string, ResolvedOAuthProvider>();
  const envProviders = await loadEnvOAuthProviders();
  for (const p of envProviders) {
    byId.set(p.id, p);
  }
  if (typeof db.listOAuthProviders === "function") {
    const dbProviders = await db.listOAuthProviders(false);
    for (const p of dbProviders) {
      byId.set(p.id, { ...p, source: "db" });
    }
  }
  const merged = [...byId.values()].filter((p) => !onlyEnabled || p.enabled);
  merged.sort((a, b) => a.sort_order - b.sort_order || a.id.localeCompare(b.id));
  return merged;
}

export async function resolveOAuthProviderById(
  db: Store,
  providerId: string,
): Promise<ResolvedOAuthProvider | null> {
  const clean = providerId.trim().toLowerCase();
  if (!clean) return null;
  const all = await resolveAllOAuthProviders(db, false);
  return all.find((p) => p.id === clean) ?? null;
}

export function generatePkcePair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = randomBytes(32).toString("base64url");
  const codeChallenge = createHash("sha256").update(codeVerifier, "ascii").digest("base64url");
  return { codeVerifier, codeChallenge };
}

export function hashNonce(nonce: string): string {
  return createHash("sha256").update(nonce, "utf8").digest("hex");
}

export function signOAuthStateCookie(payload: OAuthStateCookiePayload, secret: Buffer): string {
  const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${sig}`;
}

export function verifyOAuthStateCookie(
  raw: string,
  secret: Buffer,
  nowSec = Math.floor(Date.now() / 1000),
): OAuthStateCookiePayload | null {
  const parts = raw.split(".");
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  if (!body || !sig) return null;
  const expectedSig = createHmac("sha256", secret).update(body).digest("base64url");
  if (!timingSafeEqual(sig, expectedSig)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as Partial<OAuthStateCookiePayload>;
    if (!parsed || typeof parsed.s !== "string" || typeof parsed.n !== "string") return null;
    if (typeof parsed.exp !== "number" || !Number.isFinite(parsed.exp) || parsed.exp <= nowSec) return null;
    return parsed as OAuthStateCookiePayload;
  } catch {
    return null;
  }
}

export function buildOAuthStateSetCookie(value: string, c: Context): string {
  const isHttps = c.req.header("x-forwarded-proto") === "https" || c.req.url.startsWith("https://");
  return `${OAUTH_STATE_COOKIE_NAME}=${value}; HttpOnly; SameSite=Lax; Path=/api/v1/auth/oauth; Max-Age=${OAUTH_STATE_TTL_SECONDS}${isHttps ? "; Secure" : ""}`;
}

export function buildClearOAuthStateSetCookie(c: Context): string {
  const isHttps = c.req.header("x-forwarded-proto") === "https" || c.req.url.startsWith("https://");
  return `${OAUTH_STATE_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/api/v1/auth/oauth; Max-Age=0${isHttps ? "; Secure" : ""}`;
}

export function extractRequestOrigin(c: Context): string {
  const xfProto = c.req.header("x-forwarded-proto")?.split(",")[0]?.trim();
  const xfHost = c.req.header("x-forwarded-host")?.split(",")[0]?.trim();
  if (xfProto && xfHost) {
    return `${xfProto}://${xfHost}`;
  }
  const url = new URL(c.req.url);
  const hostHeader = c.req.header("host")?.trim();
  if (hostHeader) {
    return `${url.protocol}//${hostHeader}`;
  }
  return url.origin;
}

function normalizeOrigin(raw: string): string | null {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function resolveValidatedOrigin(
  requestedOrigin: string | undefined,
  requestOrigin: string,
  allowedOrigins: string[],
): string {
  const reqNorm = normalizeOrigin(requestOrigin);
  if (!reqNorm) {
    throw new OAuthError("oauth_invalid_origin", 400, "invalid request origin");
  }
  const targetRaw = requestedOrigin?.trim() || reqNorm;
  const targetNorm = normalizeOrigin(targetRaw);
  if (!targetNorm) {
    throw new OAuthError("oauth_invalid_origin", 400, "invalid origin parameter");
  }

  const normalizedAllowlist = allowedOrigins
    .map((item) => normalizeOrigin(item))
    .filter((item): item is string => item !== null);
  if (normalizedAllowlist.length > 0) {
    if (!normalizedAllowlist.includes(targetNorm)) {
      throw new OAuthError("oauth_invalid_origin", 400, "origin is not in allowed_origins");
    }
    return targetNorm;
  }

  if (targetNorm !== reqNorm) {
    throw new OAuthError("oauth_invalid_origin", 400, "origin mismatch");
  }
  return targetNorm;
}

export function sanitizeReturnTo(raw: string | undefined): string {
  const val = raw?.trim() ?? "";
  if (!val || !val.startsWith("/") || val.startsWith("//") || val.includes("\\") || /[\r\n]/.test(val)) {
    return "/";
  }
  return val;
}

export async function exchangeAuthorizationCode(
  provider: OAuthProviderRecord,
  code: string,
  redirectUri: string,
  codeVerifier: string,
): Promise<{ accessToken: string; idToken?: string }> {
  const params = new URLSearchParams();
  params.set("grant_type", "authorization_code");
  params.set("code", code);
  params.set("redirect_uri", redirectUri);
  params.set("client_id", provider.client_id);
  params.set("code_verifier", codeVerifier);
  if (provider.client_secret) {
    params.set("client_secret", provider.client_secret);
  }

  const res = await fetch(provider.token_url, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: params.toString(),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new OAuthError("oauth_token_exchange_failed", 502, `token endpoint returned ${res.status}`);
  }

  let data: Record<string, unknown>;
  try {
    data = JSON.parse(text) as Record<string, unknown>;
  } catch {
    const parsed = new URLSearchParams(text);
    data = Object.fromEntries(parsed.entries());
  }

  if (typeof data.error === "string" && data.error) {
    throw new OAuthError("oauth_token_exchange_failed", 401, String(data.error_description ?? data.error));
  }

  const accessToken = typeof data.access_token === "string" ? data.access_token : "";
  const idToken = typeof data.id_token === "string" ? data.id_token : undefined;
  if (!accessToken && !idToken) {
    throw new OAuthError("oauth_token_exchange_failed", 502, "missing access_token in token response");
  }
  return { accessToken, ...(idToken ? { idToken } : {}) };
}

async function fetchJwksKeys(jwksUrl: string, forceRefresh = false): Promise<JwkEntry[]> {
  const cached = jwksCache.get(jwksUrl);
  if (!forceRefresh && cached && Date.now() - cached.fetchedAt < JWKS_CACHE_TTL_MS) {
    return cached.keys;
  }
  const res = await fetch(jwksUrl, { headers: { Accept: "application/json" } });
  if (!res.ok) {
    throw new OAuthError("oauth_jwt_invalid", 502, `jwks endpoint returned ${res.status}`);
  }
  const body = (await res.json()) as { keys?: unknown };
  if (!body || !Array.isArray(body.keys)) {
    throw new OAuthError("oauth_jwt_invalid", 502, "invalid jwks payload");
  }
  const keys = body.keys.filter((k): k is JwkEntry => Boolean(k && typeof k === "object"));
  jwksCache.set(jwksUrl, { fetchedAt: Date.now(), keys });
  return keys;
}

const SUPPORTED_JWT_ALGS: Record<string, { nodeAlg: string; ecdsa?: boolean }> = {
  RS256: { nodeAlg: "RSA-SHA256" },
  RS384: { nodeAlg: "RSA-SHA384" },
  RS512: { nodeAlg: "RSA-SHA512" },
  ES256: { nodeAlg: "SHA256", ecdsa: true },
  ES384: { nodeAlg: "SHA384", ecdsa: true },
};

export async function verifyJwtWithJwks(
  jwt: string,
  jwksUrl: string,
  options: {
    issuerUrl?: string;
    clientId?: string;
    allowedAudiences?: string[];
    requireIssuer?: boolean;
    requireAudience?: boolean;
    nowSec?: number;
  },
): Promise<Record<string, unknown>> {
  const parts = jwt.split(".");
  if (parts.length !== 3) {
    throw new OAuthError("oauth_jwt_invalid", 401, "malformed jwt");
  }
  const [headerB64, payloadB64, sigB64] = parts;
  if (!headerB64 || !payloadB64 || !sigB64) {
    throw new OAuthError("oauth_jwt_invalid", 401, "malformed jwt");
  }

  let header: { alg?: string; kid?: string };
  let payload: Record<string, unknown>;
  try {
    header = JSON.parse(Buffer.from(headerB64, "base64url").toString("utf8")) as { alg?: string; kid?: string };
    payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8")) as Record<string, unknown>;
  } catch {
    throw new OAuthError("oauth_jwt_invalid", 401, "invalid jwt encoding");
  }

  const algSpec = header.alg ? SUPPORTED_JWT_ALGS[header.alg] : undefined;
  if (!algSpec) {
    throw new OAuthError("oauth_jwt_invalid", 401, `unsupported jwt alg: ${header.alg ?? "none"}`);
  }

  let keys = await fetchJwksKeys(jwksUrl, false);
  let matched = header.kid
    ? keys.find((k) => k.kid === header.kid)
    : keys.length === 1
      ? keys[0]
      : undefined;
  if (!matched && header.kid) {
    keys = await fetchJwksKeys(jwksUrl, true);
    matched = keys.find((k) => k.kid === header.kid);
  }
  if (!matched) {
    throw new OAuthError("oauth_jwt_invalid", 401, "no matching jwk found for token kid");
  }

  let verified = false;
  try {
    const publicKey = createPublicKey({ key: matched as never, format: "jwk" });
    const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, "ascii");
    const signature = Buffer.from(sigB64, "base64url");
    verified = algSpec.ecdsa
      ? cryptoVerify(algSpec.nodeAlg, signingInput, { key: publicKey, dsaEncoding: "ieee-p1363" }, signature)
      : cryptoVerify(algSpec.nodeAlg, signingInput, publicKey, signature);
  } catch {
    verified = false;
  }
  if (!verified) {
    throw new OAuthError("oauth_jwt_invalid", 401, "jwt signature verification failed");
  }

  const nowSec = options.nowSec ?? Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp)) {
    throw new OAuthError("oauth_jwt_invalid", 401, "jwt missing exp");
  }
  if (payload.exp + CLOCK_SKEW_SECONDS <= nowSec) {
    throw new OAuthError("oauth_jwt_invalid", 401, "jwt expired");
  }
  if (typeof payload.nbf === "number" && payload.nbf - CLOCK_SKEW_SECONDS > nowSec) {
    throw new OAuthError("oauth_jwt_invalid", 401, "jwt not yet valid");
  }

  if (options.issuerUrl) {
    const expectedIss = stripTrailingSlash(options.issuerUrl);
    const actualIss = typeof payload.iss === "string" ? stripTrailingSlash(payload.iss) : "";
    if ((options.requireIssuer && !actualIss) || (actualIss && actualIss !== expectedIss)) {
      throw new OAuthError("oauth_jwt_invalid", 401, "jwt issuer mismatch");
    }
  }

  const allowedAudiences =
    options.allowedAudiences && options.allowedAudiences.length > 0
      ? options.allowedAudiences
      : options.clientId
        ? [options.clientId]
        : [];
  if (allowedAudiences.length > 0) {
    if (payload.aud === undefined || payload.aud === null || payload.aud === "") {
      if (options.requireAudience) {
        throw new OAuthError("oauth_jwt_invalid", 401, "jwt missing audience");
      }
    } else {
      const audList = Array.isArray(payload.aud)
        ? payload.aud.map((item) => String(item).trim()).filter(Boolean)
        : [String(payload.aud).trim()].filter(Boolean);
      if (!audList.some((aud) => allowedAudiences.includes(aud))) {
        throw new OAuthError("oauth_jwt_invalid", 401, "jwt audience mismatch");
      }
    }
  }

  return payload;
}

export async function resolveTrustedCasdoorProfile(
  provider: OAuthProviderRecord,
  accessToken: string,
  trustedClientIds: string[],
  nowSec?: number,
): Promise<OAuthUserProfile> {
  if (!provider.jwks_url || !provider.issuer_url) {
    throw new OAuthError("oauth_sso_disabled", 503, "casdoor provider missing jwks_url or issuer_url");
  }
  const claims = await verifyJwtWithJwks(accessToken, provider.jwks_url, {
    issuerUrl: provider.issuer_url,
    allowedAudiences: trustedClientIds,
    requireIssuer: true,
    requireAudience: true,
    ...(nowSec !== undefined ? { nowSec } : {}),
  });

  const tokenType = claims.tokenType;
  if (tokenType !== undefined && tokenType !== null && tokenType !== "" && tokenType !== "access-token") {
    throw new OAuthError("oauth_jwt_invalid", 401, "jwt tokenType must be access-token");
  }

  if (claims.isForbidden === true || claims.isDeleted === true) {
    throw new OAuthError("oauth_user_disabled", 403, "casdoor user is forbidden or deleted");
  }

  const subject = pickString(claims, ["sub", "id"]);
  if (!subject) {
    throw new OAuthError("oauth_jwt_invalid", 401, "missing subject in casdoor token");
  }
  const username =
    pickString(claims, ["preferred_username", "login", "username", "name"]) || `user-${subject.slice(0, 8)}`;
  const displayName = pickString(claims, ["displayName", "name", "preferred_username", "login"]) || username;
  const email = pickString(claims, ["email"]);
  const avatarUrl = pickString(claims, ["avatar_url", "avatar", "picture"]);

  return {
    subject,
    username,
    displayName,
    email,
    avatarUrl,
  };
}

function pickString(obj: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === "string" && val.trim()) return val.trim();
    if (typeof val === "number" && Number.isFinite(val)) return String(val);
  }
  return "";
}

export async function resolveOAuthProfile(
  provider: OAuthProviderRecord,
  tokens: { accessToken: string; idToken?: string },
): Promise<OAuthUserProfile> {
  let claims: Record<string, unknown> = {};

  if (tokens.idToken && provider.jwks_url) {
    claims = await verifyJwtWithJwks(tokens.idToken, provider.jwks_url, {
      issuerUrl: provider.issuer_url,
      clientId: provider.client_id,
    });
  } else if (provider.preset === "casdoor" && provider.jwks_url && tokens.accessToken.split(".").length === 3) {
    claims = await verifyJwtWithJwks(tokens.accessToken, provider.jwks_url, {
      issuerUrl: provider.issuer_url,
      clientId: provider.client_id,
    });
  }

  if (provider.userinfo_url && (!pickString(claims, ["sub", "id"]) || !pickString(claims, ["preferred_username", "login", "name", "email"]))) {
    const res = await fetch(provider.userinfo_url, {
      headers: {
        Authorization: `Bearer ${tokens.accessToken}`,
        Accept: "application/json",
        "User-Agent": "llmwiki",
      },
    });
    if (!res.ok) {
      if (!pickString(claims, ["sub", "id"])) {
        throw new OAuthError("oauth_userinfo_failed", 502, `userinfo endpoint returned ${res.status}`);
      }
    } else {
      const userinfo = (await res.json()) as Record<string, unknown>;
      claims = { ...userinfo, ...claims };
    }
  }

  const subject = pickString(claims, ["sub", "id"]);
  if (!subject) {
    throw new OAuthError("oauth_userinfo_failed", 401, "missing subject in oauth profile");
  }
  const username = pickString(claims, ["preferred_username", "login", "username", "name"]) || `user-${subject.slice(0, 8)}`;
  const displayName = pickString(claims, ["displayName", "name", "preferred_username", "login"]) || username;
  const email = pickString(claims, ["email"]);
  const avatarUrl = pickString(claims, ["avatar_url", "avatar", "picture"]);

  return {
    subject,
    username,
    displayName,
    email,
    avatarUrl,
  };
}

function sanitizeOAuthUsername(raw: string): string {
  let clean = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .slice(0, 24);
  if (clean.length < 2) {
    clean = `u-${randomBytes(3).toString("hex")}`;
  }
  return clean;
}

export async function completeOAuthIdentity(
  db: Store,
  provider: OAuthProviderRecord,
  profile: OAuthUserProfile,
  options: { mode: "login" | "bind"; bindUserId?: string | null },
): Promise<UserRecord> {
  if (
    typeof db.findUserIdentity !== "function" ||
    typeof db.createUserIdentity !== "function" ||
    typeof db.getUserById !== "function"
  ) {
    throw new OAuthError("oauth_internal_error", 501, "user identity store not supported");
  }

  const existingIdentity = await db.findUserIdentity(provider.id, profile.subject);

  if (options.mode === "bind") {
    if (!options.bindUserId) {
      throw new OAuthError("oauth_state_invalid", 401, "bind mode requires user session");
    }
    if (existingIdentity) {
      if (existingIdentity.user_id !== options.bindUserId) {
        throw new OAuthError("oauth_identity_conflict", 409, "identity is already bound to another user");
      }
      const selfUser = await db.getUserById(options.bindUserId);
      if (!selfUser) throw new OAuthError("oauth_user_not_found", 404, "user not found");
      return selfUser;
    }
    await db.createUserIdentity({
      user_id: options.bindUserId,
      provider_id: provider.id,
      subject: profile.subject,
      username: profile.username,
      email: profile.email,
      avatar_url: profile.avatarUrl,
    });
    const selfUser = await db.getUserById(options.bindUserId);
    if (!selfUser) throw new OAuthError("oauth_user_not_found", 404, "user not found");
    return selfUser;
  }

  if (existingIdentity) {
    const user = await db.getUserById(existingIdentity.user_id);
    if (!user) {
      throw new OAuthError("oauth_user_not_found", 404, "bound user no longer exists");
    }
    if (user.status !== "active") {
      throw new OAuthError("oauth_user_disabled", 403, "user account is disabled");
    }
    if (typeof db.touchUserLogin === "function") {
      void db.touchUserLogin(user.id).catch(() => undefined);
    }
    return user;
  }

  if (!provider.auto_create_user) {
    throw new OAuthError("oauth_user_not_found", 403, "auto user creation is disabled for this provider");
  }

  if (typeof db.countUsers !== "function" || typeof db.createUser !== "function" || typeof db.getUserByUsername !== "function") {
    throw new OAuthError("oauth_internal_error", 501, "user store not supported");
  }

  const userCount = await db.countUsers();
  const isFirstUser = userCount === 0;
  const isAdminSubject = provider.admin_subjects.includes(profile.subject);
  const isAdminUsername = provider.admin_usernames
    .map((u) => u.toLowerCase())
    .includes(profile.username.toLowerCase());
  const role: UserRole = isFirstUser || isAdminSubject || isAdminUsername ? "admin" : "member";

  const baseUsername = sanitizeOAuthUsername(profile.username);
  let candidate = baseUsername;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const collision = await db.getUserByUsername(candidate);
    if (!collision) break;
    candidate = `${baseUsername.slice(0, 20)}-${randomBytes(2).toString("hex")}`;
  }

  const created = await db.createUser({
    username: candidate,
    display_name: profile.displayName || candidate,
    email: profile.email,
    password_hash: "",
    role,
    status: "active",
    allow_promote: role === "admin",
  });
  const finalized = await ensurePersonalSpaceForUser(db, created);

  await db.createUserIdentity({
    user_id: finalized.id,
    provider_id: provider.id,
    subject: profile.subject,
    username: profile.username,
    email: profile.email,
    avatar_url: profile.avatarUrl,
  });

  if (typeof db.touchUserLogin === "function") {
    void db.touchUserLogin(finalized.id).catch(() => undefined);
  }
  return finalized;
}
