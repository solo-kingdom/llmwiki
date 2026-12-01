import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { hashApiKey } from "../api/api_keys.js";
import { ApiStatsCollector } from "../stats/collector.js";
import type { Store } from "../store/interfaces.js";
import { UserConflictError, UserValidationError, validateUsername } from "../store/postgres/users.js";
import {
  CONFIG_AUTH_SELF_REGISTRATION_ENABLED,
  DEFAULT_SPACE_ID,
  type ApiAccessLogInput,
  type ApiKeyRecord,
  type Space,
  type SpaceMemberRecord,
  type SpaceRole,
  type UserRecord,
  type UserWithSecret,
} from "../store/types.js";
import { createApp } from "../server/app.js";

interface StoredKey extends ApiKeyRecord {
  key_hash: string;
}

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

function makeUserTestStore() {
  const spaces = new Map<string, Space>([
    [DEFAULT_SPACE_ID, makeSpace({ id: DEFAULT_SPACE_ID, name: "Default", kind: "private" })],
  ]);
  const users = new Map<string, UserWithSecret>();
  const members = new Map<string, SpaceMemberRecord>();
  const keys = new Map<string, StoredKey>();
  const config = new Map<string, string>();
  const accessLogs: ApiAccessLogInput[] = [];

  const toPublicUser = (u: UserWithSecret): UserRecord => {
    const { password_hash: _ignored, ...rest } = u;
    return rest;
  };

  const toPublicKey = (k: StoredKey): ApiKeyRecord => ({
    id: k.id,
    name: k.name,
    prefix: k.prefix,
    user_id: k.user_id ?? null,
    default_space_id: k.default_space_id,
    scopes: k.scopes,
    legacy_wildcard: k.legacy_wildcard,
    created_at: k.created_at,
    last_used_at: k.last_used_at,
  });

  const store = {
    spaceId: DEFAULT_SPACE_ID,
    forSpace: () => store,
    getConfig: vi.fn(async (key: string) => config.get(key) ?? ""),
    setConfig: vi.fn(async (key: string, val: string) => {
      config.set(key, val);
    }),
    getAllConfig: vi.fn(async () => Object.fromEntries(config.entries())),
    listActivityLogs: vi.fn(async () => []),
    countActivityLogs: vi.fn(async () => 0),
    createActivityLog: vi.fn().mockResolvedValue(undefined),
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
    insertApiAccessLogs: vi.fn(async (entries: ApiAccessLogInput[]) => {
      accessLogs.push(...entries);
    }),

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
    updateUser: vi.fn(async (id: string, patch: {
      display_name?: string;
      password_hash?: string;
      default_space_id?: string;
      status?: "active" | "disabled";
      bump_session_version?: boolean;
    }) => {
      const existing = users.get(id);
      if (!existing) return null;
      if (patch.display_name !== undefined) {
        if (!patch.display_name.trim()) throw new UserValidationError("empty display_name");
        existing.display_name = patch.display_name.trim();
      }
      if (patch.password_hash !== undefined) {
        existing.password_hash = patch.password_hash;
        existing.has_password = Boolean(patch.password_hash);
      }
      if (patch.default_space_id !== undefined) existing.default_space_id = patch.default_space_id;
      if (patch.status !== undefined) existing.status = patch.status;
      if (patch.bump_session_version) existing.session_version += 1;
      existing.updated_at = new Date().toISOString();
      return toPublicUser(existing);
    }),
    touchUserLogin: vi.fn(async (id: string) => {
      const existing = users.get(id);
      if (existing) existing.last_login_at = new Date().toISOString();
    }),
    listUserSpaceRoles: vi.fn(async (userId: string) => {
      const out: Record<string, SpaceRole> = {};
      for (const m of members.values()) {
        if (m.user_id === userId) out[m.space_id] = m.role;
      }
      return out;
    }),
    upsertSpaceMember: vi.fn(async (spaceId: string, userId: string, role: SpaceRole) => {
      const m: SpaceMemberRecord = {
        space_id: spaceId,
        user_id: userId,
        role,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      members.set(`${spaceId}:${userId}`, m);
      return m;
    }),

    createApiKey: vi.fn(async (input: {
      id: string;
      name: string;
      key_hash: string;
      prefix: string;
      user_id?: string | null;
      default_space_id?: string;
      scopes?: { spaces: Record<string, SpaceRole>; allow_promote?: boolean };
      legacy_wildcard?: boolean;
    }) => {
      const rec: StoredKey = {
        id: input.id,
        name: input.name,
        prefix: input.prefix,
        user_id: input.user_id ?? null,
        key_hash: input.key_hash,
        default_space_id: input.default_space_id ?? DEFAULT_SPACE_ID,
        scopes: input.scopes ?? { spaces: { default: "rw" } },
        legacy_wildcard: Boolean(input.legacy_wildcard),
        created_at: new Date().toISOString(),
        last_used_at: null,
      };
      keys.set(rec.id, rec);
      return toPublicKey(rec);
    }),
    listApiKeys: vi.fn(async () => [...keys.values()].map(toPublicKey)),
    countApiKeys: vi.fn(async () => keys.size),
    findApiKeyByHash: vi.fn(async (hash: string) => {
      const found = [...keys.values()].find((k) => k.key_hash === hash);
      return found ? toPublicKey(found) : null;
    }),
    getApiKeyById: vi.fn(async (id: string) => {
      const found = keys.get(id);
      return found ? toPublicKey(found) : null;
    }),
    touchApiKey: vi.fn(async () => undefined),
    deleteApiKey: vi.fn(async (id: string) => keys.delete(id)),
    listOAuthProviders: vi.fn(async () => []),
  } as unknown as Store;

  return { store, users, spaces, members, keys, config, accessLogs };
}

function extractCookiePair(setCookie: string | null): string {
  if (!setCookie) return "";
  return setCookie.split(";")[0] ?? "";
}

describe("multi-user local auth (s1)", () => {
  it("starts open when 0 users and no token, then enforces auth after /auth/setup", async () => {
    const { store, accessLogs } = makeUserTestStore();
    const statsCollector = new ApiStatsCollector(store, { enabled: true, syncWrite: true });
    const app = createApp({
      db: store,
      token: "",
      publicWiki: false,
      noMcp: true,
      mcpAllowWrite: false,
      workspace: "",
      webRoot: path.resolve("web/dist"),
      skillsRoot: path.resolve("skills"),
      harnessManager: null,
      statsCollector,
    });

    const meBefore = await app.request("/api/v1/auth/me");
    expect(meBefore.status).toBe(200);
    const meBeforeJson = (await meBefore.json()) as {
      auth_required: boolean;
      can_bootstrap_admin: boolean;
      authenticated: boolean;
    };
    expect(meBeforeJson.auth_required).toBe(false);
    expect(meBeforeJson.can_bootstrap_admin).toBe(true);
    expect(meBeforeJson.authenticated).toBe(true);

    const setupRes = await app.request("/api/v1/auth/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "Alice",
        password: "strong-password-1",
        display_name: "Alice Admin",
      }),
    });
    expect(setupRes.status).toBe(201);
    const cookie = extractCookiePair(setupRes.headers.get("set-cookie"));
    expect(cookie).toContain("llmwiki_session=");
    const setupJson = (await setupRes.json()) as {
      authenticated: boolean;
      is_global_admin: boolean;
      user: { id: string; username: string; role: string };
    };
    expect(setupJson.authenticated).toBe(true);
    expect(setupJson.is_global_admin).toBe(true);
    expect(setupJson.user.username).toBe("alice");
    expect(setupJson.user.role).toBe("admin");

    const anonAfter = await app.request("/api/v1/documents");
    expect(anonAfter.status).toBe(401);

    const authedAfter = await app.request("/api/v1/documents", {
      headers: { Cookie: cookie },
    });
    expect(authedAfter.status).toBe(200);
    expect(accessLogs.some((l) => l.user_id === setupJson.user.id)).toBe(true);
  });

  it("blocks anonymous /auth/setup when api_token is configured, allows with valid api_token", async () => {
    const { store } = makeUserTestStore();
    const app = createApp({
      db: store,
      token: "legacy-super-secret",
      publicWiki: false,
      noMcp: true,
      mcpAllowWrite: false,
      workspace: "",
      webRoot: path.resolve("web/dist"),
      skillsRoot: path.resolve("skills"),
      harnessManager: null,
      statsCollector: null,
    });

    const denied = await app.request("/api/v1/auth/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "eve", password: "password-123" }),
    });
    expect(denied.status).toBe(403);

    const allowed = await app.request("/api/v1/auth/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: "admin",
        password: "password-123",
        api_token: "legacy-super-secret",
      }),
    });
    expect(allowed.status).toBe(201);
  });

  it("supports login, logout, disabled rejection, and session_version invalidation on password change", async () => {
    const { store, users } = makeUserTestStore();
    const app = createApp({
      db: store,
      token: "",
      publicWiki: false,
      noMcp: true,
      mcpAllowWrite: false,
      workspace: "",
      webRoot: path.resolve("web/dist"),
      skillsRoot: path.resolve("skills"),
      harnessManager: null,
      statsCollector: null,
    });

    await app.request("/api/v1/auth/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "root", password: "old-password-1" }),
    });

    const badLogin = await app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "root", password: "wrong-password" }),
    });
    expect(badLogin.status).toBe(401);

    const loginRes1 = await app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "root", password: "old-password-1" }),
    });
    expect(loginRes1.status).toBe(200);
    const cookie1 = extractCookiePair(loginRes1.headers.get("set-cookie"));

    const changeRes = await app.request("/api/v1/auth/change-password", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie1 },
      body: JSON.stringify({ current_password: "old-password-1", new_password: "new-password-2" }),
    });
    expect(changeRes.status).toBe(200);
    const cookie2 = extractCookiePair(changeRes.headers.get("set-cookie"));
    expect(cookie2).not.toBe(cookie1);

    const oldCookieRes = await app.request("/api/v1/documents", {
      headers: { Cookie: cookie1 },
    });
    expect(oldCookieRes.status).toBe(401);

    const newCookieRes = await app.request("/api/v1/documents", {
      headers: { Cookie: cookie2 },
    });
    expect(newCookieRes.status).toBe(200);

    const userObj = [...users.values()][0]!;
    userObj.status = "disabled";
    const disabledRes = await app.request("/api/v1/documents", {
      headers: { Cookie: cookie2 },
    });
    expect(disabledRes.status).toBe(401);
  });

  it("gates self-registration and restricts member from global settings/stats while preserving legacy token & API keys", async () => {
    const { store, config } = makeUserTestStore();
    const app = createApp({
      db: store,
      token: "legacy-token-1234",
      publicWiki: false,
      noMcp: true,
      mcpAllowWrite: false,
      workspace: "",
      webRoot: path.resolve("web/dist"),
      skillsRoot: path.resolve("skills"),
      harnessManager: null,
      statsCollector: null,
    });

    const regClosed = await app.request("/api/v1/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "bob", password: "bob-password-1" }),
    });
    expect(regClosed.status).toBe(403);

    config.set(CONFIG_AUTH_SELF_REGISTRATION_ENABLED, "true");
    const regOpen = await app.request("/api/v1/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "bob", password: "bob-password-1" }),
    });
    expect(regOpen.status).toBe(201);
    const bobCookie = extractCookiePair(regOpen.headers.get("set-cookie"));
    const regJson = (await regOpen.json()) as {
      is_global_admin: boolean;
      default_space_id: string;
      visible_spaces: Array<{ id: string }>;
    };
    expect(regJson.is_global_admin).toBe(false);
    expect(regJson.default_space_id).toBe("u-bob");
    expect(regJson.visible_spaces.some((s) => s.id === "u-bob")).toBe(true);

    // Member can read their personal space, but cannot access global stats or modify global settings
    const bobDocs = await app.request("/api/v1/documents", { headers: { Cookie: bobCookie } });
    expect(bobDocs.status).toBe(200);

    const bobStats = await app.request("/api/v1/api-stats/overview", { headers: { Cookie: bobCookie } });
    expect(bobStats.status).toBe(403);

    const bobPutGlobal = await app.request("/api/v1/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json", Cookie: bobCookie },
      body: JSON.stringify({ api_token: "hacked-token-9999" }),
    });
    expect(bobPutGlobal.status).toBe(403);

    // Legacy token still works as global admin and can create scoped API key
    const legacyLogin = await app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential: "legacy-token-1234" }),
    });
    expect(legacyLogin.status).toBe(200);
    const adminCookie = extractCookiePair(legacyLogin.headers.get("set-cookie"));

    const createKeyRes = await app.request("/api/v1/api-keys", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: adminCookie },
      body: JSON.stringify({ name: "bot", default_space_id: "default" }),
    });
    expect(createKeyRes.status).toBe(201);
    const createdKey = (await createKeyRes.json()) as { key: string };
    expect(hashApiKey(createdKey.key)).toBeTruthy();

    const keyDocs = await app.request("/api/v1/documents", {
      headers: { Authorization: `Bearer ${createdKey.key}` },
    });
    expect(keyDocs.status).toBe(200);
  });
});
