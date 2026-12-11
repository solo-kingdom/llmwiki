import { randomBytes } from "node:crypto";
import type { Context } from "hono";
import { record } from "../activity/index.js";
import {
  applyOAuthPresetDefaults,
  buildClearOAuthStateSetCookie,
  buildOAuthStateSetCookie,
  completeOAuthIdentity,
  exchangeAuthorizationCode,
  extractRequestOrigin,
  generatePkcePair,
  hashNonce,
  OAUTH_STATE_COOKIE_NAME,
  OAUTH_STATE_TTL_SECONDS,
  OAuthError,
  resolveAllOAuthProviders,
  resolveOAuthProfile,
  resolveOAuthProviderById,
  resolveTrustedCasdoorProfile,
  resolveValidatedOrigin,
  sanitizeReturnTo,
  signOAuthStateCookie,
  verifyOAuthStateCookie,
} from "../auth/oauth.js";
import { logger } from "../logger.js";
import {
  buildSessionSetCookie,
  deriveCookieSecret,
  getAuthContext,
  isApiKeyRequest,
  parseCookieValue,
  SESSION_MAX_AGE_SECONDS,
  signSessionCookie,
} from "../server/auth.js";
import type { OAuthProviderPreset, OAuthProviderRecord } from "../store/types.js";
import { getID, maskKey, readJsonBody, writeError, writeJson, type ApiContext } from "./context.js";

const PROVIDER_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const VALID_PRESETS = new Set<OAuthProviderPreset>(["casdoor", "github", "oidc", "custom"]);

export interface OAuthApiDeps {
  resolveToken: () => Promise<string>;
  resolveCookieSecret?: () => Promise<Buffer>;
  cookieSecretFallback: string;
}

function redactProvider(p: OAuthProviderRecord, source: "db" | "env") {
  return {
    id: p.id,
    name: p.name,
    preset: p.preset,
    enabled: p.enabled,
    client_id: p.client_id,
    client_secret_set: p.client_secret !== "",
    client_secret_masked: maskKey(p.client_secret),
    issuer_url: p.issuer_url,
    authorize_url: p.authorize_url,
    token_url: p.token_url,
    userinfo_url: p.userinfo_url,
    jwks_url: p.jwks_url,
    scopes: p.scopes,
    allowed_origins: p.allowed_origins,
    trusted_client_ids: p.trusted_client_ids ?? [],
    auto_create_user: p.auto_create_user,
    admin_subjects: p.admin_subjects,
    admin_usernames: p.admin_usernames,
    sort_order: p.sort_order,
    source,
    created_at: p.created_at,
    updated_at: p.updated_at,
  };
}

function appendAuthErrorParam(targetUrl: string, errorCode: string): string {
  const sep = targetUrl.includes("?") ? "&" : "?";
  return `${targetUrl}${sep}auth_error=${encodeURIComponent(errorCode)}`;
}

async function resolveSecret(deps: OAuthApiDeps): Promise<Buffer> {
  if (deps.resolveCookieSecret) {
    return deps.resolveCookieSecret();
  }
  return deriveCookieSecret(await deps.resolveToken(), deps.cookieSecretFallback);
}

export function oauthApi(ctx: ApiContext, deps: OAuthApiDeps) {
  return {
    async oauthStart(c: Context): Promise<Response> {
      if (typeof ctx.db.createOAuthState !== "function") {
        return writeError(c, 501, "oauth state store is not supported");
      }
      const providerId = getID(c, "providerId").trim().toLowerCase();
      if (!providerId) return writeError(c, 400, "providerId is required");

      try {
        const provider = await resolveOAuthProviderById(ctx.db, providerId);
        if (!provider || !provider.enabled) {
          throw new OAuthError("oauth_provider_not_found", 404, "oauth provider not found or disabled");
        }

        const modeRaw = c.req.query("mode")?.trim();
        const mode: "login" | "bind" = modeRaw === "bind" ? "bind" : "login";
        const auth = getAuthContext(c);
        if (mode === "bind" && (!auth.authenticated || !auth.userId || isApiKeyRequest(c))) {
          return writeError(c, 401, "user session required to bind oauth identity");
        }

        const requestOrigin = extractRequestOrigin(c);
        const validatedOrigin = resolveValidatedOrigin(
          c.req.query("origin"),
          requestOrigin,
          provider.allowed_origins,
        );
        const returnTo = sanitizeReturnTo(c.req.query("return_to"));
        const redirectUri = `${validatedOrigin}/api/v1/auth/oauth/${encodeURIComponent(provider.id)}/callback`;

        const { codeVerifier, codeChallenge } = generatePkcePair();
        const state = randomBytes(24).toString("base64url");
        const nonce = randomBytes(24).toString("base64url");
        const nowSec = Math.floor(Date.now() / 1000);
        const expiresAt = new Date((nowSec + OAUTH_STATE_TTL_SECONDS) * 1000).toISOString();

        if (typeof ctx.db.purgeExpiredOAuthStates === "function") {
          void ctx.db.purgeExpiredOAuthStates().catch(() => undefined);
        }

        await ctx.db.createOAuthState({
          state,
          provider_id: provider.id,
          code_verifier: codeVerifier,
          nonce_hash: hashNonce(nonce),
          redirect_uri: redirectUri,
          return_to: returnTo,
          mode,
          bind_user_id: mode === "bind" ? (auth.userId ?? null) : null,
          expires_at: expiresAt,
        });

        const secret = await resolveSecret(deps);
        const stateCookieVal = signOAuthStateCookie(
          { s: state, n: nonce, exp: nowSec + OAUTH_STATE_TTL_SECONDS },
          secret,
        );
        c.header("Set-Cookie", buildOAuthStateSetCookie(stateCookieVal, c));

        const authorizeUrl = new URL(provider.authorize_url);
        authorizeUrl.searchParams.set("client_id", provider.client_id);
        authorizeUrl.searchParams.set("response_type", "code");
        authorizeUrl.searchParams.set("redirect_uri", redirectUri);
        if (provider.scopes) {
          authorizeUrl.searchParams.set("scope", provider.scopes);
        }
        authorizeUrl.searchParams.set("state", state);
        authorizeUrl.searchParams.set("code_challenge", codeChallenge);
        authorizeUrl.searchParams.set("code_challenge_method", "S256");

        return c.redirect(authorizeUrl.toString(), 302);
      } catch (error) {
        if (error instanceof OAuthError) {
          return writeError(c, error.status, error.message);
        }
        return writeError(c, 500, errorMessage(error));
      }
    },

    async oauthCallback(c: Context): Promise<Response> {
      c.header("Set-Cookie", buildClearOAuthStateSetCookie(c));
      const providerId = getID(c, "providerId").trim().toLowerCase();
      let errorReturnTo = "/";

      try {
        const providerError = c.req.query("error")?.trim();
        if (providerError) {
          throw new OAuthError("oauth_provider_denied", 401, providerError);
        }

        const code = c.req.query("code")?.trim() ?? "";
        const state = c.req.query("state")?.trim() ?? "";
        if (!code || !state) {
          throw new OAuthError("oauth_state_invalid", 400, "missing code or state");
        }

        const secret = await resolveSecret(deps);
        const rawCookie = parseCookieValue(c.req.header("cookie"), OAUTH_STATE_COOKIE_NAME);
        const cookiePayload = rawCookie ? verifyOAuthStateCookie(rawCookie, secret) : null;
        if (!cookiePayload || cookiePayload.s !== state) {
          throw new OAuthError("oauth_state_mismatch", 400, "oauth state cookie mismatch");
        }

        if (typeof ctx.db.consumeOAuthState !== "function") {
          throw new OAuthError("oauth_internal_error", 501, "oauth state store not supported");
        }
        const storedState = await ctx.db.consumeOAuthState(state);
        if (!storedState) {
          throw new OAuthError("oauth_state_invalid", 400, "oauth state not found or already consumed");
        }
        if (storedState.provider_id !== providerId) {
          throw new OAuthError("oauth_state_invalid", 400, "oauth provider mismatch");
        }
        if (Date.parse(storedState.expires_at) <= Date.now()) {
          throw new OAuthError("oauth_state_invalid", 400, "oauth state expired");
        }
        if (storedState.nonce_hash !== hashNonce(cookiePayload.n)) {
          throw new OAuthError("oauth_state_mismatch", 400, "oauth nonce mismatch");
        }

        errorReturnTo = sanitizeReturnTo(storedState.return_to);

        const provider = await resolveOAuthProviderById(ctx.db, providerId);
        if (!provider || !provider.enabled) {
          throw new OAuthError("oauth_provider_not_found", 404, "oauth provider not found or disabled");
        }

        const tokens = await exchangeAuthorizationCode(
          provider,
          code,
          storedState.redirect_uri,
          storedState.code_verifier,
        );
        const profile = await resolveOAuthProfile(provider, tokens);
        const user = await completeOAuthIdentity(ctx.db, provider, profile, {
          mode: storedState.mode,
          bindUserId: storedState.bind_user_id,
        });

        if (storedState.mode === "login") {
          const nowSec = Math.floor(Date.now() / 1000);
          const sessionVal = signSessionCookie(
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
          c.header("Set-Cookie", buildSessionSetCookie(sessionVal, c), { append: true });
          record(ctx.db, {
            level: "info",
            category: "system",
            action: "oauth_login",
            message: `用户「${user.username}」通过 OAuth2（${provider.id}）登录`,
            resourceType: "user",
            resourceId: user.id,
            source: "api",
          });
        } else {
          record(ctx.db, {
            level: "info",
            category: "system",
            action: "oauth_bound",
            message: `用户「${user.username}」绑定了 OAuth2 身份（${provider.id}）`,
            resourceType: "user",
            resourceId: user.id,
            source: "api",
          });
        }

        return c.redirect(sanitizeReturnTo(storedState.return_to), 302);
      } catch (error) {
        const code = error instanceof OAuthError ? error.code : "oauth_internal_error";
        logger.warn({ err: error, providerId, code }, "oauth callback failed");
        return c.redirect(appendAuthErrorParam(errorReturnTo, code), 302);
      }
    },

    async ssoExchange(c: Context): Promise<Response> {
      if (isApiKeyRequest(c) || (c.req.header("authorization") ?? "").trim() !== "") {
        return writeError(c, 403, "api key or authorization header is not allowed for sso exchange");
      }

      try {
        const providers = await resolveAllOAuthProviders(ctx.db, true);
        const provider = providers.find((p) => p.preset === "casdoor");
        if (!provider) {
          return writeError(c, 503, "no enabled casdoor oauth provider");
        }
        const trustedClientIds = (provider.trusted_client_ids ?? []).map((v) => v.trim()).filter(Boolean);
        if (trustedClientIds.length === 0) {
          return writeError(
            c,
            503,
            "casdoor sso exchange is disabled (configure trusted_client_ids on the Casdoor OAuth provider)",
          );
        }

        const body = await readJsonBody<{ token?: unknown; origin?: unknown }>(c);
        const token = typeof body?.token === "string" ? body.token.trim() : "";
        if (!token) {
          return writeError(c, 400, "token is required");
        }
        const requestedOrigin = typeof body?.origin === "string" ? body.origin.trim() : undefined;
        resolveValidatedOrigin(requestedOrigin, extractRequestOrigin(c), provider.allowed_origins);

        const profile = await resolveTrustedCasdoorProfile(provider, token, trustedClientIds);
        const user = await completeOAuthIdentity(ctx.db, provider, profile, { mode: "login" });

        const secret = await resolveSecret(deps);
        const nowSec = Math.floor(Date.now() / 1000);
        const sessionVal = signSessionCookie(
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
        c.header("Set-Cookie", buildSessionSetCookie(sessionVal, c), { append: true });

        record(ctx.db, {
          level: "info",
          category: "system",
          action: "sso_exchange_login",
          message: `用户「${user.username}」通过联合 SSO（${provider.id}）登录`,
          resourceType: "user",
          resourceId: user.id,
          source: "api",
        });

        return writeJson(c, 200, {
          ok: true,
          user: {
            id: user.id,
            username: user.username,
            display_name: user.display_name,
            email: user.email,
            role: user.role,
          },
        });
      } catch (error) {
        if (error instanceof OAuthError) {
          return writeError(c, error.status, error.message);
        }
        return writeError(c, 500, errorMessage(error));
      }
    },

    async listOAuthProviders(c: Context): Promise<Response> {
      const auth = getAuthContext(c);
      if (!auth.isGlobalAdmin) {
        return writeError(c, 403, "forbidden: global admin required");
      }
      try {
        const providers = await resolveAllOAuthProviders(ctx.db, false);
        return writeJson(c, 200, {
          providers: providers.map((p) => redactProvider(p, p.source)),
        });
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async upsertOAuthProvider(c: Context): Promise<Response> {
      const auth = getAuthContext(c);
      if (!auth.isGlobalAdmin) {
        return writeError(c, 403, "forbidden: global admin required");
      }
      if (typeof ctx.db.upsertOAuthProvider !== "function") {
        return writeError(c, 501, "oauth provider store not supported");
      }
      const paramId = getID(c, "id").trim().toLowerCase();
      const body = await readJsonBody<Record<string, unknown>>(c);
      if (!body) return writeError(c, 400, "invalid request body");

      const id = paramId || (typeof body.id === "string" ? body.id.trim().toLowerCase() : "");
      if (!id || !PROVIDER_ID_RE.test(id)) {
        return writeError(c, 400, "id must be 1-32 chars of lowercase letters, digits, or '-'");
      }

      const name = typeof body.name === "string" ? body.name.trim() : "";
      if (!name) return writeError(c, 400, "name is required");

      const presetRaw = typeof body.preset === "string" ? body.preset.trim().toLowerCase() : "oidc";
      if (!VALID_PRESETS.has(presetRaw as OAuthProviderPreset)) {
        return writeError(c, 400, "invalid preset: must be casdoor, github, oidc, or custom");
      }
      const preset = presetRaw as OAuthProviderPreset;

      const clientId = typeof body.client_id === "string" ? body.client_id.trim() : "";
      if (!clientId) return writeError(c, 400, "client_id is required");

      try {
        const defaults = await applyOAuthPresetDefaults({
          preset,
          issuer_url: typeof body.issuer_url === "string" ? body.issuer_url : "",
          authorize_url: typeof body.authorize_url === "string" ? body.authorize_url : "",
          token_url: typeof body.token_url === "string" ? body.token_url : "",
          userinfo_url: typeof body.userinfo_url === "string" ? body.userinfo_url : "",
          jwks_url: typeof body.jwks_url === "string" ? body.jwks_url : "",
          scopes: typeof body.scopes === "string" ? body.scopes : "",
        });
        if (!defaults.authorize_url || !defaults.token_url) {
          return writeError(c, 400, "authorize_url and token_url are required (or valid issuer_url for preset)");
        }

        const clientSecretInput =
          typeof body.client_secret === "string" && body.client_secret.trim() !== ""
            ? body.client_secret.trim()
            : undefined;

        const saved = await ctx.db.upsertOAuthProvider({
          id,
          name,
          preset,
          enabled: body.enabled !== false,
          client_id: clientId,
          ...(clientSecretInput !== undefined ? { client_secret: clientSecretInput } : {}),
          ...defaults,
          allowed_origins: Array.isArray(body.allowed_origins)
            ? body.allowed_origins.map((v) => String(v).trim()).filter(Boolean)
            : [],
          trusted_client_ids: Array.isArray(body.trusted_client_ids)
            ? body.trusted_client_ids.map((v) => String(v).trim()).filter(Boolean)
            : [],
          auto_create_user: body.auto_create_user !== false,
          admin_subjects: Array.isArray(body.admin_subjects)
            ? body.admin_subjects.map((v) => String(v).trim()).filter(Boolean)
            : [],
          admin_usernames: Array.isArray(body.admin_usernames)
            ? body.admin_usernames.map((v) => String(v).trim().toLowerCase()).filter(Boolean)
            : [],
          sort_order: typeof body.sort_order === "number" && Number.isFinite(body.sort_order) ? body.sort_order : 0,
        });
        return writeJson(c, paramId ? 200 : 201, { provider: redactProvider(saved, "db") });
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async deleteOAuthProvider(c: Context): Promise<Response> {
      const auth = getAuthContext(c);
      if (!auth.isGlobalAdmin) {
        return writeError(c, 403, "forbidden: global admin required");
      }
      if (typeof ctx.db.deleteOAuthProvider !== "function") {
        return writeError(c, 501, "oauth provider store not supported");
      }
      const id = getID(c, "id").trim().toLowerCase();
      if (!id) return writeError(c, 400, "id is required");
      try {
        const deleted = await ctx.db.deleteOAuthProvider(id);
        if (!deleted) return writeError(c, 404, "oauth provider not found");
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
