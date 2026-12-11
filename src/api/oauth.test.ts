import { createHash, createSign, generateKeyPairSync, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { clearOAuthCachesForTest } from "../auth/oauth.js";
import type { Store } from "../store/interfaces.js";
import { UserConflictError, UserValidationError, validateUsername } from "../store/postgres/users.js";
import {
  DEFAULT_SPACE_ID,
  type OAuthProviderRecord,
  type OAuthStateRecord,
  type Space,
  type SpaceMemberRecord,
  type SpaceRole,
  type UserIdentityRecord,
  type UserRecord,
  type UserWithSecret,
} from "../store/types.js";
import { createApp } from "../server/app.js";

function makeSpace(overrides: Partial<Space> & { id: string; name: string }): Space {
  return {
    description: "",
    kind: "private",
    visibility: "private",
    allow_public: false,
    owner_user_id: null,
    purpose: "",
    rules: "",
    prompts_step_appends: "",
    rules_supplement: "",
    structure_policy_mode: "",
    storage_config: {},
    redaction_terms: [],
    notify_policy: "full",
    sort_order: 0,
    archived_at: "",
    created_at: "2026-12-01T00:00:00.000Z",
    updated_at: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeOAuthTestStore() {
  const spaces = new Map<string, Space>([
    [DEFAULT_SPACE_ID, makeSpace({ id: DEFAULT_SPACE_ID, name: "Default", kind: "private" })],
  ]);
  const users = new Map<string, UserWithSecret>();
  const members = new Map<string, SpaceMemberRecord>();
  const identities = new Map<string, UserIdentityRecord>();
  const providers = new Map<string, OAuthProviderRecord>();
  const oauthStates = new Map<string, OAuthStateRecord>();
  const config = new Map<string, string>();

  const toPublicUser = (u: UserWithSecret): UserRecord => {
    const { password_hash: _ignored, ...rest } = u;
    return rest;
  };

  const store = {
    spaceId: DEFAULT_SPACE_ID,
    forSpace: () => store,
    getConfig: vi.fn(async (key: string) => config.get(key) ?? ""),
    setConfig: vi.fn(async (key: string, val: string) => {
      config.set(key, val);
    }),
    getAllConfig: vi.fn(async () => Object.fromEntries(config.entries())),
    createActivityLog: vi.fn().mockResolvedValue(undefined),
    listActivityLogs: vi.fn(async () => []),
    countActivityLogs: vi.fn(async () => 0),
    listSpaces: vi.fn(async () => [...spaces.values()]),
    getSpace: vi.fn(async (id: string) => spaces.get(id) ?? null),
    createSpace: vi.fn(async (input: { id: string; name: string; description?: string; owner_user_id?: string | null }) => {
      const s = makeSpace({
        id: input.id,
        name: input.name,
        description: input.description ?? "",
        owner_user_id: input.owner_user_id ?? null,
      });
      spaces.set(s.id, s);
      return s;
    }),
    listSpaceMounts: vi.fn(async () => []),
    listProviderInstances: vi.fn(async () => []),
    listDocumentsFiltered: vi.fn(async () => []),

    countUsers: vi.fn(async () => users.size),
    countActiveAdmins: vi.fn(
      async () => [...users.values()].filter((u) => u.role === "admin" && u.status === "active").length,
    ),
    listUsers: vi.fn(async () => [...users.values()].map(toPublicUser)),
    getUserById: vi.fn(async (id: string) => users.get(id) ?? null),
    getUserByUsername: vi.fn(async (username: string) => {
      const clean = username.trim().toLowerCase();
      return [...users.values()].find((u) => u.username === clean) ?? null;
    }),
    createUser: vi.fn(async (input: {
      id?: string;
      username: string;
      display_name?: string;
      email?: string;
      password_hash?: string;
      role?: "admin" | "member";
      status?: "active" | "disabled";
      default_space_id?: string;
      allow_promote?: boolean;
    }) => {
      const username = validateUsername(input.username);
      if ([...users.values()].some((u) => u.username === username)) {
        throw new UserConflictError(`username already exists: ${username}`);
      }
      const id = input.id ?? `user-${users.size + 1}`;
      const record: UserWithSecret = {
        id,
        username,
        display_name: input.display_name?.trim() || username,
        email: input.email?.trim() || "",
        password_hash: input.password_hash ?? "",
        role: input.role ?? "member",
        status: input.status ?? "active",
        default_space_id: input.default_space_id ?? DEFAULT_SPACE_ID,
        allow_promote: Boolean(input.allow_promote),
        session_version: 1,
        has_password: Boolean(input.password_hash),
        last_login_at: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      users.set(id, record);
      return toPublicUser(record);
    }),
    updateUser: vi.fn(async (id: string, patch: { default_space_id?: string }) => {
      const existing = users.get(id);
      if (!existing) return null;
      if (patch.default_space_id !== undefined) existing.default_space_id = patch.default_space_id;
      return toPublicUser(existing);
    }),
    touchUserLogin: vi.fn(async () => undefined),
    listUserSpaceRoles: vi.fn(async (userId: string) => {
      const out: Record<string, SpaceRole> = {};
      for (const m of members.values()) {
        if (m.user_id === userId) out[m.space_id] = m.role;
      }
      return out;
    }),
    upsertSpaceMember: vi.fn(async (sid: string, userId: string, role: SpaceRole) => {
      const m: SpaceMemberRecord = {
        space_id: sid,
        user_id: userId,
        role,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      members.set(`${sid}:${userId}`, m);
      return m;
    }),

    listUserIdentities: vi.fn(async (userId: string) =>
      [...identities.values()].filter((i) => i.user_id === userId),
    ),
    findUserIdentity: vi.fn(async (providerId: string, subject: string) =>
      [...identities.values()].find((i) => i.provider_id === providerId && i.subject === subject) ?? null,
    ),
    createUserIdentity: vi.fn(async (input: {
      id?: string;
      user_id: string;
      provider_id: string;
      subject: string;
      username?: string;
      email?: string;
      avatar_url?: string;
    }) => {
      const rec: UserIdentityRecord = {
        id: input.id ?? randomUUID(),
        user_id: input.user_id,
        provider_id: input.provider_id,
        subject: input.subject,
        username: input.username ?? "",
        email: input.email ?? "",
        avatar_url: input.avatar_url ?? "",
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      identities.set(rec.id, rec);
      return rec;
    }),
    deleteUserIdentity: vi.fn(async (id: string, userId?: string) => {
      const found = identities.get(id);
      if (!found || (userId && found.user_id !== userId)) return false;
      return identities.delete(id);
    }),

    listOAuthProviders: vi.fn(async (onlyEnabled = false) =>
      [...providers.values()].filter((p) => !onlyEnabled || p.enabled),
    ),
    getOAuthProvider: vi.fn(async (id: string) => providers.get(id) ?? null),
    upsertOAuthProvider: vi.fn(async (input: {
      id: string;
      name: string;
      preset: OAuthProviderRecord["preset"];
      enabled: boolean;
      client_id: string;
      client_secret?: string;
      issuer_url?: string;
      authorize_url: string;
      token_url: string;
      userinfo_url?: string;
      jwks_url?: string;
      scopes?: string;
      allowed_origins?: string[];
      trusted_client_ids?: string[];
      auto_create_user?: boolean;
      admin_subjects?: string[];
      admin_usernames?: string[];
      sort_order?: number;
    }) => {
      const existing = providers.get(input.id);
      const rec: OAuthProviderRecord = {
        id: input.id,
        name: input.name,
        preset: input.preset,
        enabled: input.enabled,
        client_id: input.client_id,
        client_secret: input.client_secret !== undefined ? input.client_secret : (existing?.client_secret ?? ""),
        issuer_url: input.issuer_url ?? "",
        authorize_url: input.authorize_url,
        token_url: input.token_url,
        userinfo_url: input.userinfo_url ?? "",
        jwks_url: input.jwks_url ?? "",
        scopes: input.scopes ?? "openid profile email",
        allowed_origins: input.allowed_origins ?? [],
        trusted_client_ids: input.trusted_client_ids ?? [],
        auto_create_user: input.auto_create_user ?? true,
        admin_subjects: input.admin_subjects ?? [],
        admin_usernames: input.admin_usernames ?? [],
        sort_order: input.sort_order ?? 0,
        created_at: existing?.created_at ?? new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      providers.set(rec.id, rec);
      return rec;
    }),
    deleteOAuthProvider: vi.fn(async (id: string) => providers.delete(id)),
    createOAuthState: vi.fn(async (input: Omit<OAuthStateRecord, "created_at">) => {
      const rec: OAuthStateRecord = { ...input, created_at: new Date().toISOString() };
      oauthStates.set(rec.state, rec);
      return rec;
    }),
    consumeOAuthState: vi.fn(async (state: string) => {
      const rec = oauthStates.get(state) ?? null;
      if (rec) oauthStates.delete(state);
      return rec;
    }),
    purgeExpiredOAuthStates: vi.fn(async () => 0),
  } as unknown as Store;

  return { store, users, providers, identities };
}

function cookieMap(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  const setCookies = typeof headers.getSetCookie === "function" ? headers.getSetCookie() : [];
  const rawList = setCookies.length > 0 ? setCookies : headers.get("set-cookie") ? [headers.get("set-cookie")!] : [];
  for (const raw of rawList) {
    const first = raw.split(";")[0] ?? "";
    const eq = first.indexOf("=");
    if (eq > 0) {
      out[first.slice(0, eq).trim()] = first.slice(eq + 1).trim();
    }
  }
  return out;
}

describe("OAuth2 / OIDC engine and provider management (s3)", () => {
  const keyPair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const publicJwk = keyPair.publicKey.export({ format: "jwk" }) as Record<string, unknown>;
  publicJwk.kid = "mock-key-1";
  publicJwk.use = "sig";
  publicJwk.alg = "RS256";

  let server: Server;
  let idpOrigin = "";
  const codeStore = new Map<
    string,
    { codeChallenge: string; subject: string; username: string; email: string; name: string }
  >();

  function signIdToken(claims: Record<string, unknown>): string {
    const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT", kid: "mock-key-1" })).toString("base64url");
    const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
    const signer = createSign("RSA-SHA256");
    signer.update(`${header}.${payload}`);
    const sig = signer.sign(keyPair.privateKey).toString("base64url");
    return `${header}.${payload}.${sig}`;
  }

  beforeAll(async () => {
    server = createServer(async (req, res) => {
      const reqUrl = new URL(req.url ?? "/", idpOrigin);
      if (req.method === "GET" && reqUrl.pathname === "/.well-known/openid-configuration") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            issuer: idpOrigin,
            authorization_endpoint: `${idpOrigin}/oauth/authorize`,
            token_endpoint: `${idpOrigin}/oauth/token`,
            userinfo_endpoint: `${idpOrigin}/oauth/userinfo`,
            jwks_uri: `${idpOrigin}/.well-known/jwks`,
          }),
        );
        return;
      }
      if (req.method === "GET" && reqUrl.pathname === "/.well-known/jwks") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ keys: [publicJwk] }));
        return;
      }
      if (req.method === "POST" && reqUrl.pathname === "/oauth/token") {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(chunk as Buffer);
        const params = new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
        const code = params.get("code") ?? "";
        const verifier = params.get("code_verifier") ?? "";
        const entry = codeStore.get(code);
        if (!entry) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "invalid_grant" }));
          return;
        }
        const computedChallenge = createHash("sha256").update(verifier, "ascii").digest("base64url");
        if (computedChallenge !== entry.codeChallenge) {
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "invalid_pkce" }));
          return;
        }
        codeStore.delete(code);
        const nowSec = Math.floor(Date.now() / 1000);
        const idToken = signIdToken({
          iss: idpOrigin,
          aud: "llmwiki-client",
          sub: entry.subject,
          preferred_username: entry.username,
          name: entry.name,
          email: entry.email,
          iat: nowSec,
          exp: nowSec + 300,
        });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            access_token: `tok:${entry.subject}:${entry.username}:${entry.email}`,
            id_token: idToken,
            token_type: "Bearer",
          }),
        );
        return;
      }
      if (req.method === "GET" && reqUrl.pathname === "/oauth/userinfo") {
        const auth = req.headers.authorization ?? "";
        const raw = auth.replace(/^Bearer\s+/i, "");
        const [, sub, login, email] = raw.split(":");
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ id: sub, login, name: login, email }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        if (addr && typeof addr === "object") {
          idpOrigin = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });
  });

  afterEach(() => {
    clearOAuthCachesForTest();
    codeStore.clear();
    delete process.env.LLMWIKI_OAUTH_ID;
    delete process.env.LLMWIKI_OAUTH_NAME;
    delete process.env.LLMWIKI_OAUTH_PRESET;
    delete process.env.LLMWIKI_OAUTH_CLIENT_ID;
    delete process.env.LLMWIKI_OAUTH_CLIENT_SECRET;
    delete process.env.LLMWIKI_OAUTH_ISSUER_URL;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it("completes OIDC login with discovery, PKCE, JWKS verification, CSRF protection, and anti-replay", async () => {
    const { store } = makeOAuthTestStore();
    await store.upsertOAuthProvider!({
      id: "casdoor",
      name: "Mock OIDC",
      preset: "oidc",
      enabled: true,
      client_id: "llmwiki-client",
      client_secret: "super-secret",
      issuer_url: idpOrigin,
      authorize_url: `${idpOrigin}/oauth/authorize`,
      token_url: `${idpOrigin}/oauth/token`,
      userinfo_url: `${idpOrigin}/oauth/userinfo`,
      jwks_url: `${idpOrigin}/.well-known/jwks`,
      allowed_origins: ["http://localhost"],
      auto_create_user: true,
    });

    const app = createApp({
      db: store,
      token: "",
      workspace: "",
      webRoot: path.resolve("web/dist"),
      skillsRoot: path.resolve("skills"),
      harnessManager: null,
      statsCollector: null,
    });

    // Reject disallowed origin
    const badOrigin = await app.request(
      "http://localhost/api/v1/auth/oauth/casdoor/start?origin=https://evil.example",
    );
    expect(badOrigin.status).toBe(400);

    // Start OAuth flow for first user -> becomes admin
    const start1 = await app.request(
      "http://localhost/api/v1/auth/oauth/casdoor/start?origin=http://localhost&return_to=//evil.com",
    );
    expect(start1.status).toBe(302);
    const loc1 = new URL(start1.headers.get("location")!);
    const state1 = loc1.searchParams.get("state")!;
    const challenge1 = loc1.searchParams.get("code_challenge")!;
    const stateCookie1 = cookieMap(start1.headers).llmwiki_oauth_state!;
    expect(stateCookie1).toBeTruthy();

    codeStore.set("code-1", {
      codeChallenge: challenge1,
      subject: "sub-1",
      username: "alice",
      email: "alice@example.com",
      name: "Alice",
    });

    // Login CSRF: missing state cookie is rejected
    const csrfRes = await app.request(
      `http://localhost/api/v1/auth/oauth/casdoor/callback?code=code-1&state=${encodeURIComponent(state1)}`,
    );
    expect(csrfRes.status).toBe(302);
    expect(csrfRes.headers.get("location")).toContain("auth_error=oauth_state_mismatch");
    expect(cookieMap(csrfRes.headers).llmwiki_session).toBeUndefined();

    // Valid callback completes login and sanitizes return_to=//evil.com -> /
    const cb1 = await app.request(
      `http://localhost/api/v1/auth/oauth/casdoor/callback?code=code-1&state=${encodeURIComponent(state1)}`,
      { headers: { Cookie: `llmwiki_oauth_state=${stateCookie1}` } },
    );
    expect(cb1.status).toBe(302);
    expect(cb1.headers.get("location")).toBe("/");
    const session1 = cookieMap(cb1.headers).llmwiki_session!;
    expect(session1).toBeTruthy();

    const me1 = (await (
      await app.request("http://localhost/api/v1/auth/me", {
        headers: { Cookie: `llmwiki_session=${session1}` },
      })
    ).json()) as { is_global_admin: boolean; user: { username: string; role: string } };
    expect(me1.is_global_admin).toBe(true);
    expect(me1.user.username).toBe("alice");

    // Replay same state fails
    const replay = await app.request(
      `http://localhost/api/v1/auth/oauth/casdoor/callback?code=code-1&state=${encodeURIComponent(state1)}`,
      { headers: { Cookie: `llmwiki_oauth_state=${stateCookie1}` } },
    );
    expect(replay.headers.get("location")).toContain("auth_error=oauth_state_invalid");
  });

  it("prevents account takeover on same username, enforces bind conflict & admin whitelist, and supports env bootstrap", async () => {
    process.env.LLMWIKI_OAUTH_ID = "github-mock";
    process.env.LLMWIKI_OAUTH_NAME = "GitHub Mock";
    process.env.LLMWIKI_OAUTH_PRESET = "custom";
    process.env.LLMWIKI_OAUTH_CLIENT_ID = "gh-client";
    process.env.LLMWIKI_OAUTH_CLIENT_SECRET = "gh-secret";
    process.env.LLMWIKI_OAUTH_AUTHORIZE_URL = `${idpOrigin}/oauth/authorize`;
    process.env.LLMWIKI_OAUTH_TOKEN_URL = `${idpOrigin}/oauth/token`;
    process.env.LLMWIKI_OAUTH_USERINFO_URL = `${idpOrigin}/oauth/userinfo`;
    process.env.LLMWIKI_OAUTH_ADMIN_SUBJECTS = "sub-whitelisted-admin";

    const { store } = makeOAuthTestStore();
    const app = createApp({
      db: store,
      token: "",
      workspace: "",
      webRoot: path.resolve("web/dist"),
      skillsRoot: path.resolve("skills"),
      harnessManager: null,
      statsCollector: null,
    });

    // Local admin "alice" already exists
    const setupRes = await app.request("http://localhost/api/v1/auth/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "alice", password: "alice-password-1" }),
    });
    const aliceCookie = `llmwiki_session=${cookieMap(setupRes.headers).llmwiki_session}`;

    // /auth/me surfaces env-configured OAuth provider
    const meJson = (await (
      await app.request("http://localhost/api/v1/auth/me", { headers: { Cookie: aliceCookie } })
    ).json()) as { oauth_providers: Array<{ id: string }> };
    expect(meJson.oauth_providers.some((p) => p.id === "github-mock")).toBe(true);

    // External user claiming username "alice" with new subject MUST NOT take over local alice
    const s1 = await app.request("http://localhost/api/v1/auth/oauth/github-mock/start");
    const u1 = new URL(s1.headers.get("location")!);
    const c1 = cookieMap(s1.headers).llmwiki_oauth_state!;
    codeStore.set("ext-alice", {
      codeChallenge: u1.searchParams.get("code_challenge")!,
      subject: "sub-other-alice",
      username: "alice",
      email: "ext@example.com",
      name: "External Alice",
    });
    const cb1 = await app.request(
      `http://localhost/api/v1/auth/oauth/github-mock/callback?code=ext-alice&state=${encodeURIComponent(u1.searchParams.get("state")!)}`,
      { headers: { Cookie: `llmwiki_oauth_state=${c1}` } },
    );
    const extSession = `llmwiki_session=${cookieMap(cb1.headers).llmwiki_session}`;
    const extMe = (await (
      await app.request("http://localhost/api/v1/auth/me", { headers: { Cookie: extSession } })
    ).json()) as { is_global_admin: boolean; user: { username: string; has_password: boolean } };
    expect(extMe.is_global_admin).toBe(false);
    expect(extMe.user.username).not.toBe("alice");
    expect(extMe.user.username.startsWith("alice-")).toBe(true);
    expect(extMe.user.has_password).toBe(false);

    // Local alice tries to bind sub-other-alice -> 409 conflict (redirect with oauth_identity_conflict)
    const bindStart = await app.request(
      "http://localhost/api/v1/auth/oauth/github-mock/start?mode=bind&return_to=/settings/account",
      { headers: { Cookie: aliceCookie } },
    );
    const bu = new URL(bindStart.headers.get("location")!);
    const bc = cookieMap(bindStart.headers).llmwiki_oauth_state!;
    codeStore.set("bind-conflict", {
      codeChallenge: bu.searchParams.get("code_challenge")!,
      subject: "sub-other-alice",
      username: "alice",
      email: "",
      name: "Alice",
    });
    const bindCb = await app.request(
      `http://localhost/api/v1/auth/oauth/github-mock/callback?code=bind-conflict&state=${encodeURIComponent(bu.searchParams.get("state")!)}`,
      { headers: { Cookie: `llmwiki_oauth_state=${bc}` } },
    );
    expect(bindCb.headers.get("location")).toContain("auth_error=oauth_identity_conflict");

    // Passwordless OAuth user cannot unlink last identity (400)
    const idents = (await (
      await app.request("http://localhost/api/v1/auth/identities", { headers: { Cookie: extSession } })
    ).json()) as { identities: Array<{ id: string }> };
    expect(idents.identities).toHaveLength(1);
    const unlinkLast = await app.request(
      `http://localhost/api/v1/auth/identities/${idents.identities[0]!.id}`,
      { method: "DELETE", headers: { Cookie: extSession } },
    );
    expect(unlinkLast.status).toBe(400);

    // Whitelisted admin subject receives admin role
    const s2 = await app.request("http://localhost/api/v1/auth/oauth/github-mock/start");
    const u2 = new URL(s2.headers.get("location")!);
    const c2 = cookieMap(s2.headers).llmwiki_oauth_state!;
    codeStore.set("admin-sub", {
      codeChallenge: u2.searchParams.get("code_challenge")!,
      subject: "sub-whitelisted-admin",
      username: "boss",
      email: "boss@example.com",
      name: "Boss",
    });
    const cb2 = await app.request(
      `http://localhost/api/v1/auth/oauth/github-mock/callback?code=admin-sub&state=${encodeURIComponent(u2.searchParams.get("state")!)}`,
      { headers: { Cookie: `llmwiki_oauth_state=${c2}` } },
    );
    const bossSession = `llmwiki_session=${cookieMap(cb2.headers).llmwiki_session}`;
    const bossMe = (await (
      await app.request("http://localhost/api/v1/auth/me", { headers: { Cookie: bossSession } })
    ).json()) as { is_global_admin: boolean };
    expect(bossMe.is_global_admin).toBe(true);

    // Provider CRUD & secret masking
    const createProv = await app.request("http://localhost/api/v1/oauth/providers", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: aliceCookie },
      body: JSON.stringify({
        id: "casdoor-lan",
        name: "Casdoor LAN",
        preset: "casdoor",
        issuer_url: "https://auth.example.com",
        client_id: "cid-1",
        client_secret: "very-secret-token",
        trusted_client_ids: ["portal-client"],
      }),
    });
    expect(createProv.status).toBe(201);
    const createdProv = (await createProv.json()) as {
      provider: {
        authorize_url: string;
        client_secret_set: boolean;
        client_secret?: string;
        trusted_client_ids?: string[];
      };
    };
    expect(createdProv.provider.authorize_url).toBe("https://auth.example.com/login/oauth/authorize");
    expect(createdProv.provider.client_secret_set).toBe(true);
    expect(createdProv.provider.client_secret).toBeUndefined();
    expect(createdProv.provider.trusted_client_ids).toEqual(["portal-client"]);

    // Non-admin cannot manage providers
    expect(
      (await app.request("http://localhost/api/v1/oauth/providers", { headers: { Cookie: extSession } })).status,
    ).toBe(403);
  });
});
