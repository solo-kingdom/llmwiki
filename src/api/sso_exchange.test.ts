import { createSign, generateKeyPairSync } from "node:crypto";
import { createServer, type Server } from "node:http";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { clearOAuthCachesForTest } from "../auth/oauth.js";
import { createApp } from "../server/app.js";
import type { Store } from "../store/interfaces.js";
import { UserConflictError, validateUsername } from "../store/postgres/users.js";
import {
  DEFAULT_SPACE_ID,
  type OAuthProviderRecord,
  type Space,
  type SpaceMemberRecord,
  type SpaceRole,
  type UserIdentityRecord,
  type UserRecord,
  type UserWithSecret,
} from "../store/types.js";

function makeSpace(id: string, name: string, ownerUserId: string | null = null): Space {
  return {
    description: "",
    kind: "private",
    visibility: "private",
    allow_public: false,
    owner_user_id: ownerUserId,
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
    created_at: "2026-12-02T00:00:00.000Z",
    updated_at: "2026-12-02T00:00:00.000Z",
    id,
    name,
  };
}

function makeTestStore() {
  const spaces = new Map<string, Space>([[DEFAULT_SPACE_ID, makeSpace(DEFAULT_SPACE_ID, "Default")]]);
  const users = new Map<string, UserWithSecret>();
  const members = new Map<string, SpaceMemberRecord>();
  const identities = new Map<string, UserIdentityRecord>();
  const providers = new Map<string, OAuthProviderRecord>();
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
    createSpace: vi.fn(async (input: { id: string; name: string; owner_user_id?: string | null }) => {
      const s = makeSpace(input.id, input.name, input.owner_user_id ?? null);
      spaces.set(s.id, s);
      return s;
    }),
    listSpaceMounts: vi.fn(async () => []),
    listProviderInstances: vi.fn(async () => []),
    listDocumentsFiltered: vi.fn(async () => []),
    countUsers: vi.fn(async () => users.size),
    listUsers: vi.fn(async () => [...users.values()].map(toPublicUser)),
    getUserById: vi.fn(async (id: string) => users.get(id) ?? null),
    getUserByUsername: vi.fn(async (username: string) => {
      const clean = username.trim().toLowerCase();
      return [...users.values()].find((u) => u.username === clean) ?? null;
    }),
    createUser: vi.fn(
      async (input: {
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
        const id = `user-${users.size + 1}`;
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
      },
    ),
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
    findUserIdentity: vi.fn(
      async (providerId: string, subject: string) =>
        [...identities.values()].find((i) => i.provider_id === providerId && i.subject === subject) ?? null,
    ),
    createUserIdentity: vi.fn(
      async (input: {
        user_id: string;
        provider_id: string;
        subject: string;
        username?: string;
        email?: string;
        avatar_url?: string;
      }) => {
        const rec: UserIdentityRecord = {
          id: `id-${identities.size + 1}`,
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
      },
    ),
    listOAuthProviders: vi.fn(async (onlyEnabled = false) =>
      [...providers.values()].filter((p) => !onlyEnabled || p.enabled),
    ),
    getOAuthProvider: vi.fn(async (id: string) => providers.get(id) ?? null),
    upsertOAuthProvider: vi.fn(async (input: OAuthProviderRecord) => {
      providers.set(input.id, input);
      return input;
    }),
    findApiKeyByHash: vi.fn(async () => null),
  } as unknown as Store;

  return { store, providers };
}

function getSetCookies(headers: Headers): string[] {
  const list = typeof headers.getSetCookie === "function" ? headers.getSetCookie() : [];
  if (list.length > 0) return list;
  const single = headers.get("set-cookie");
  return single ? [single] : [];
}

describe("POST /api/v1/auth/sso/exchange", () => {
  const keyPair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const publicJwk = keyPair.publicKey.export({ format: "jwk" }) as Record<string, unknown>;
  publicJwk.kid = "casdoor-key-1";
  publicJwk.use = "sig";
  publicJwk.alg = "RS256";

  let server: Server;
  let idpOrigin = "";

  function signJwt(claims: Record<string, unknown>, privateKey = keyPair.privateKey, kid = "casdoor-key-1"): string {
    const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT", kid })).toString("base64url");
    const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
    const signer = createSign("RSA-SHA256");
    signer.update(`${header}.${payload}`);
    const sig = signer.sign(privateKey).toString("base64url");
    return `${header}.${payload}.${sig}`;
  }

  beforeAll(async () => {
    server = createServer((req, res) => {
      const reqUrl = new URL(req.url ?? "/", idpOrigin);
      if (req.method === "GET" && reqUrl.pathname === "/.well-known/jwks") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ keys: [publicJwk] }));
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

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  afterEach(() => {
    delete process.env.LLMWIKI_CASDOOR_TRUSTED_CLIENT_IDS;
    clearOAuthCachesForTest();
  });

  function createTestApp(withCasdoorProvider = true) {
    const { store, providers } = makeTestStore();
    if (withCasdoorProvider) {
      providers.set("casdoor", {
        id: "casdoor",
        name: "Casdoor",
        preset: "casdoor",
        enabled: true,
        client_id: "llmwiki-client",
        client_secret: "secret",
        issuer_url: idpOrigin,
        authorize_url: `${idpOrigin}/login/oauth/authorize`,
        token_url: `${idpOrigin}/api/login/oauth/access_token`,
        userinfo_url: `${idpOrigin}/api/userinfo`,
        jwks_url: `${idpOrigin}/.well-known/jwks`,
        scopes: "openid profile email",
        allowed_origins: ["https://wiki.example.com"],
        auto_create_user: true,
        admin_subjects: [],
        admin_usernames: ["alice"],
        sort_order: 0,
        created_at: "2026-12-02T00:00:00.000Z",
        updated_at: "2026-12-02T00:00:00.000Z",
      });
    }
    return createApp({
      db: store,
      token: "",
      publicWiki: false,
      noMcp: true,
      mcpAllowWrite: false,
      workspace: path.resolve("."),
      webRoot: path.resolve("nonexistent-web"),
      skillsRoot: path.resolve("skills"),
      harnessManager: null,
      statsCollector: null,
    });
  }

  function validClaims(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    const now = Math.floor(Date.now() / 1000);
    return {
      iss: idpOrigin,
      aud: ["trusted-client"],
      sub: "casdoor-sub-1",
      name: "alice",
      displayName: "Alice",
      email: "alice@example.com",
      tokenType: "access-token",
      exp: now + 3600,
      ...overrides,
    };
  }

  it("exchanges trusted Casdoor token for HttpOnly llmwiki_session cookie and allows /api/v1/auth/me", async () => {
    process.env.LLMWIKI_CASDOOR_TRUSTED_CLIENT_IDS = '["trusted-client"]';
    const app = createTestApp(true);
    const jwt = signJwt(validClaims());

    const res = await app.request("https://wiki.example.com/api/v1/auth/sso/exchange", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://wiki.example.com" },
      body: JSON.stringify({ token: jwt, origin: "https://wiki.example.com" }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; user: { username: string; role: string } };
    expect(body.ok).toBe(true);
    expect(body.user.username).toBe("alice");
    expect(body.user.role).toBe("admin");

    const cookies = getSetCookies(res.headers);
    const sessionCookie = cookies.find((c) => c.startsWith("llmwiki_session="));
    expect(sessionCookie).toBeTruthy();
    expect(sessionCookie).toContain("HttpOnly");
    expect(sessionCookie).toContain("SameSite=Lax");

    const cookiePair = sessionCookie!.split(";")[0]!;
    const meRes = await app.request("https://wiki.example.com/api/v1/auth/me", {
      headers: { Cookie: cookiePair },
    });
    expect(meRes.status).toBe(200);
    const meBody = (await meRes.json()) as { authenticated: boolean; user: { username: string } };
    expect(meBody.authenticated).toBe(true);
    expect(meBody.user.username).toBe("alice");
  });

  it("returns 503 when LLMWIKI_CASDOOR_TRUSTED_CLIENT_IDS is empty or no enabled casdoor provider", async () => {
    const app = createTestApp(true);
    const res1 = await app.request("https://wiki.example.com/api/v1/auth/sso/exchange", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: signJwt(validClaims()) }),
    });
    expect(res1.status).toBe(503);

    process.env.LLMWIKI_CASDOOR_TRUSTED_CLIENT_IDS = "trusted-client";
    const appNoProv = createTestApp(false);
    const res2 = await appNoProv.request("https://wiki.example.com/api/v1/auth/sso/exchange", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: signJwt(validClaims()) }),
    });
    expect(res2.status).toBe(503);
  });

  it("returns 400 for disallowed origin or missing token", async () => {
    process.env.LLMWIKI_CASDOOR_TRUSTED_CLIENT_IDS = "trusted-client";
    const app = createTestApp(true);

    const noToken = await app.request("https://wiki.example.com/api/v1/auth/sso/exchange", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ origin: "https://wiki.example.com" }),
    });
    expect(noToken.status).toBe(400);

    const badOrigin = await app.request("https://wiki.example.com/api/v1/auth/sso/exchange", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: signJwt(validClaims()), origin: "https://evil.example.com" }),
    });
    expect(badOrigin.status).toBe(400);
  });

  it("returns 401 for expired, bad signature, untrusted aud, missing iss, or non-access token", async () => {
    process.env.LLMWIKI_CASDOOR_TRUSTED_CLIENT_IDS = "trusted-client";
    const app = createTestApp(true);
    const otherKey = generateKeyPairSync("rsa", { modulusLength: 2048 });

    const cases = [
      signJwt(validClaims({ exp: Math.floor(Date.now() / 1000) - 120 })),
      signJwt(validClaims(), otherKey.privateKey),
      signJwt(validClaims({ aud: ["other-client"] })),
      signJwt(validClaims({ iss: undefined })),
      signJwt(validClaims({ tokenType: "refresh-token" })),
    ];

    for (const token of cases) {
      const res = await app.request("https://wiki.example.com/api/v1/auth/sso/exchange", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, origin: "https://wiki.example.com" }),
      });
      expect(res.status).toBe(401);
    }
  });

  it("returns 403 for Authorization header or forbidden Casdoor user", async () => {
    process.env.LLMWIKI_CASDOOR_TRUSTED_CLIENT_IDS = "trusted-client";
    const app = createTestApp(true);

    const withAuth = await app.request("https://wiki.example.com/api/v1/auth/sso/exchange", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer lw_fake_api_key",
      },
      body: JSON.stringify({ token: signJwt(validClaims()), origin: "https://wiki.example.com" }),
    });
    expect(withAuth.status).toBe(403);

    const forbiddenUser = await app.request("https://wiki.example.com/api/v1/auth/sso/exchange", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: signJwt(validClaims({ isForbidden: true })), origin: "https://wiki.example.com" }),
    });
    expect(forbiddenUser.status).toBe(403);
  });
});
