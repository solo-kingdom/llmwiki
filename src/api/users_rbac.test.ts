import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Store } from "../store/interfaces.js";
import { UserConflictError, UserValidationError, validateUsername } from "../store/postgres/users.js";
import {
  DEFAULT_SPACE_ID,
  type ApiKeyRecord,
  type Document,
  type Space,
  type SpaceMemberRecord,
  type SpaceRole,
  type UserIdentityRecord,
  type UserRecord,
  type UserWithSecret,
} from "../store/types.js";
import { createApp } from "../server/app.js";

interface StoredKey extends ApiKeyRecord {
  key_hash: string;
  key_ciphertext?: string;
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

function makeDoc(overrides: Partial<Document> & { id: string; space_id: string; title: string }): Document {
  return {
    user_id: "u1",
    filename: `${overrides.id}.md`,
    path: "/",
    relative_path: `${overrides.id}.md`,
    source_kind: "wiki",
    file_type: "md",
    file_size: 100,
    document_number: 1,
    status: "indexed",
    page_count: 1,
    content: `# ${overrides.title}\n\ncontent`,
    tags: [],
    date: "",
    metadata: "{}",
    error_message: "",
    version: 1,
    parser: "md",
    content_hash: "abc",
    stale_since: "",
    highlights: "",
    created_at: "2026-12-01T00:00:00.000Z",
    updated_at: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeRbacTestStore() {
  const spaces = new Map<string, Space>([
    [DEFAULT_SPACE_ID, makeSpace({ id: DEFAULT_SPACE_ID, name: "Default", kind: "private" })],
    ["team", makeSpace({ id: "team", name: "Team", kind: "shared" })],
  ]);
  const users = new Map<string, UserWithSecret>();
  const members = new Map<string, SpaceMemberRecord>();
  const identities = new Map<string, UserIdentityRecord>();
  const keys = new Map<string, StoredKey>();
  const docs = new Map<string, Document>([
    ["doc-team", makeDoc({ id: "doc-team", space_id: "team", title: "Team Doc" })],
  ]);
  const config = new Map<string, string>();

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
    recoverable: Boolean(k.key_ciphertext),
    created_at: k.created_at,
    last_used_at: k.last_used_at,
  });

  const makeScopedView = (spaceId: string): Store =>
    ({
      spaceId,
      forSpace: (next: string) => makeScopedView(next),
      getConfig: vi.fn(async (key: string) => config.get(key) ?? ""),
      setConfig: vi.fn(async (key: string, val: string) => {
        config.set(key, val);
      }),
      setConfigIfAbsent: vi.fn(async (key: string, val: string) => {
        if (!config.has(key)) config.set(key, val);
        return config.get(key) ?? "";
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
      listDocumentsFiltered: vi.fn(async () =>
        [...docs.values()].filter((d) => (d.space_id ?? DEFAULT_SPACE_ID) === spaceId),
      ),
      getDocument: vi.fn(async (id: string) => {
        const doc = docs.get(id);
        return doc && (doc.space_id ?? DEFAULT_SPACE_ID) === spaceId ? doc : null;
      }),
      listReferenceEntries: vi.fn(async () => []),
      createFolder: vi.fn(async (input: { path: string; display_name?: string }) => ({
        path: input.path,
        display_name: input.display_name ?? input.path,
        description: "",
        sort_order: 0,
        created_at: "",
        updated_at: "",
      })),
      applyChangeSet: vi.fn(async () => undefined),
      replaceReferenceEntriesInTx: vi.fn(async () => undefined),
      storeReferenceEntries: vi.fn(async () => undefined),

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
        email?: string;
        password_hash?: string;
        role?: "admin" | "member";
        status?: "active" | "disabled";
        default_space_id?: string;
        allow_promote?: boolean;
        bump_session_version?: boolean;
      }) => {
        const existing = users.get(id);
        if (!existing) return null;
        if (patch.display_name !== undefined) {
          if (!patch.display_name.trim()) throw new UserValidationError("empty display_name");
          existing.display_name = patch.display_name.trim();
        }
        if (patch.email !== undefined) existing.email = patch.email;
        if (patch.password_hash !== undefined) {
          existing.password_hash = patch.password_hash;
          existing.has_password = Boolean(patch.password_hash);
        }
        if (patch.role !== undefined) existing.role = patch.role;
        if (patch.status !== undefined) existing.status = patch.status;
        if (patch.default_space_id !== undefined) existing.default_space_id = patch.default_space_id;
        if (patch.allow_promote !== undefined) existing.allow_promote = patch.allow_promote;
        if (patch.bump_session_version) existing.session_version += 1;
        existing.updated_at = new Date().toISOString();
        return toPublicUser(existing);
      }),
      deleteUser: vi.fn(async (id: string) => {
        for (const [k, m] of members.entries()) {
          if (m.user_id === id) members.delete(k);
        }
        for (const [k, key] of keys.entries()) {
          if (key.user_id === id) keys.delete(k);
        }
        return users.delete(id);
      }),
      touchUserLogin: vi.fn(async () => undefined),
      listUserSpaceRoles: vi.fn(async (userId: string) => {
        const out: Record<string, SpaceRole> = {};
        for (const m of members.values()) {
          if (m.user_id === userId) out[m.space_id] = m.role;
        }
        return out;
      }),
      listSpaceMembers: vi.fn(async (sid: string) => {
        const out: SpaceMemberRecord[] = [];
        for (const m of members.values()) {
          if (m.space_id === sid) {
            const u = users.get(m.user_id);
            out.push({
              ...m,
              ...(u ? { username: u.username, display_name: u.display_name, email: u.email, user_role: u.role, user_status: u.status } : {}),
            });
          }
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
      deleteSpaceMember: vi.fn(async (sid: string, userId: string) => members.delete(`${sid}:${userId}`)),
      listUserIdentities: vi.fn(async (userId: string) =>
        [...identities.values()].filter((i) => i.user_id === userId),
      ),

      createApiKey: vi.fn(async (input: {
        id: string;
        name: string;
        key_hash: string;
        prefix: string;
        key_ciphertext?: string;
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
          key_ciphertext: input.key_ciphertext ?? "",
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
      listApiKeysByUser: vi.fn(async (userId: string) =>
        [...keys.values()].filter((k) => k.user_id === userId).map(toPublicKey),
      ),
      countApiKeys: vi.fn(async () => keys.size),
      countApiKeysByUser: vi.fn(async (userId: string) =>
        [...keys.values()].filter((k) => k.user_id === userId).length,
      ),
      findApiKeyByHash: vi.fn(async (hash: string) => {
        const found = [...keys.values()].find((k) => k.key_hash === hash);
        return found ? toPublicKey(found) : null;
      }),
      getApiKeyById: vi.fn(async (id: string) => {
        const found = keys.get(id);
        return found ? toPublicKey(found) : null;
      }),
      getApiKeySecretById: vi.fn(async (id: string) => {
        const found = keys.get(id);
        return found ? { record: toPublicKey(found), key_ciphertext: found.key_ciphertext ?? "" } : null;
      }),
      updateApiKey: vi.fn(async (id: string, patch: {
        name?: string;
        default_space_id?: string;
        scopes?: { spaces: Record<string, SpaceRole>; allow_promote?: boolean };
        legacy_wildcard?: boolean;
      }) => {
        const found = keys.get(id);
        if (!found) return null;
        if (patch.name !== undefined) found.name = patch.name;
        if (patch.default_space_id !== undefined) found.default_space_id = patch.default_space_id;
        if (patch.scopes !== undefined) found.scopes = patch.scopes;
        if (patch.legacy_wildcard !== undefined) found.legacy_wildcard = patch.legacy_wildcard;
        return toPublicKey(found);
      }),
      touchApiKey: vi.fn(async () => undefined),
      deleteApiKey: vi.fn(async (id: string) => keys.delete(id)),
      listOAuthProviders: vi.fn(async () => []),
    }) as unknown as Store;

  return { store: makeScopedView(DEFAULT_SPACE_ID), users, spaces, members, keys };
}

function cookiePair(setCookie: string | null): string {
  return setCookie ? (setCookie.split(";")[0] ?? "") : "";
}

describe("user management, space members, and user-scoped API keys (s2)", () => {
  it("enforces admin user CRUD, last-admin guardrails, and space member isolation", async () => {
    const { store } = makeRbacTestStore();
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

    const setupRes = await app.request("/api/v1/auth/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "root", password: "root-password-1" }),
    });
    expect(setupRes.status).toBe(201);
    const rootCookie = cookiePair(setupRes.headers.get("set-cookie"));
    const rootId = ((await setupRes.json()) as { user: { id: string } }).user.id;

    // Cannot disable or delete the last active admin or self
    const selfDisable = await app.request(`/api/v1/users/${rootId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: rootCookie },
      body: JSON.stringify({ status: "disabled" }),
    });
    expect(selfDisable.status).toBe(400);

    const lastAdminDemote = await app.request(`/api/v1/users/${rootId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: rootCookie },
      body: JSON.stringify({ role: "member" }),
    });
    expect(lastAdminDemote.status).toBe(400);

    const selfDelete = await app.request(`/api/v1/users/${rootId}`, {
      method: "DELETE",
      headers: { Cookie: rootCookie },
    });
    expect(selfDelete.status).toBe(400);

    // Create alice and bob
    const aliceRes = await app.request("/api/v1/users", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: rootCookie },
      body: JSON.stringify({ username: "alice", password: "alice-password-1" }),
    });
    expect(aliceRes.status).toBe(201);
    const aliceId = ((await aliceRes.json()) as { user: { id: string } }).user.id;

    const bobRes = await app.request("/api/v1/users", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: rootCookie },
      body: JSON.stringify({ username: "bob", password: "bob-password-1" }),
    });
    expect(bobRes.status).toBe(201);
    const bobId = ((await bobRes.json()) as { user: { id: string } }).user.id;

    const listUsersRes = await app.request("/api/v1/users", { headers: { Cookie: rootCookie } });
    expect(listUsersRes.status).toBe(200);
    const listed = (await listUsersRes.json()) as { users: Array<{ username: string }> };
    expect(listed.users.map((u) => u.username)).toEqual(["root", "alice", "bob"]);

    // Login as alice
    const aliceLogin = await app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "alice", password: "alice-password-1" }),
    });
    const aliceCookie = cookiePair(aliceLogin.headers.get("set-cookie"));

    // Member cannot access /api/v1/users
    expect((await app.request("/api/v1/users", { headers: { Cookie: aliceCookie } })).status).toBe(403);

    // Alice can read her own personal space, cannot read bob's or team before grant
    expect(
      (await app.request("/api/v1/documents?space=u-alice", { headers: { Cookie: aliceCookie } })).status,
    ).toBe(200);
    expect(
      (await app.request("/api/v1/documents?space=u-bob", { headers: { Cookie: aliceCookie } })).status,
    ).toBe(403);
    expect(
      (await app.request("/api/v1/documents?space=team", { headers: { Cookie: aliceCookie } })).status,
    ).toBe(403);

    // Grant alice rw on team, bob r on team
    const grantAlice = await app.request(`/api/v1/spaces/team/members/${aliceId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Cookie: rootCookie },
      body: JSON.stringify({ role: "rw" }),
    });
    expect(grantAlice.status).toBe(200);

    const grantBob = await app.request(`/api/v1/spaces/team/members/${bobId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Cookie: rootCookie },
      body: JSON.stringify({ role: "r" }),
    });
    expect(grantBob.status).toBe(200);

    expect(
      (await app.request("/api/v1/documents?space=team", { headers: { Cookie: aliceCookie } })).status,
    ).toBe(200);

    const bobLogin = await app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "bob", password: "bob-password-1" }),
    });
    const bobCookie = cookiePair(bobLogin.headers.get("set-cookie"));

    // Bob has only r on team -> write is 403
    const bobWriteTeam = await app.request("/api/v1/folders?space=team", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: bobCookie },
      body: JSON.stringify({ path: "/notes" }),
    });
    expect(bobWriteTeam.status).toBe(403);

    // Alice as admin of u-alice cannot be removed as owner by non-global space admin, and cannot manage team members
    expect(
      (await app.request("/api/v1/spaces/team/members", { headers: { Cookie: aliceCookie } })).status,
    ).toBe(403);
    expect(
      (
        await app.request(`/api/v1/spaces/u-alice/members/${aliceId}`, {
          method: "DELETE",
          headers: { Cookie: aliceCookie },
        })
      ).status,
    ).toBe(403);
  });

  it("supports member-owned API keys with real-time Key∩User intersection and immediate revocation on demote/disable", async () => {
    const { store } = makeRbacTestStore();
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

    const setupRes = await app.request("/api/v1/auth/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "root", password: "root-password-1" }),
    });
    const rootCookie = cookiePair(setupRes.headers.get("set-cookie"));

    const aliceRes = await app.request("/api/v1/users", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: rootCookie },
      body: JSON.stringify({
        username: "alice",
        password: "alice-password-1",
        allow_promote: true,
        space_roles: { team: "rw" },
      }),
    });
    const aliceId = ((await aliceRes.json()) as { user: { id: string } }).user.id;

    const bobRes = await app.request("/api/v1/users", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: rootCookie },
      body: JSON.stringify({ username: "bob", password: "bob-password-1" }),
    });
    expect(bobRes.status).toBe(201);

    const aliceLogin = await app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "alice", password: "alice-password-1" }),
    });
    const aliceCookie = cookiePair(aliceLogin.headers.get("set-cookie"));

    const bobLogin = await app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "bob", password: "bob-password-1" }),
    });
    const bobCookie = cookiePair(bobLogin.headers.get("set-cookie"));

    // Alice cannot create wildcard key or key for space she does not have
    expect(
      (
        await app.request("/api/v1/api-keys", {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: aliceCookie },
          body: JSON.stringify({ name: "bad-wild", legacy_wildcard: true }),
        })
      ).status,
    ).toBe(403);

    expect(
      (
        await app.request("/api/v1/api-keys", {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: aliceCookie },
          body: JSON.stringify({
            name: "bad-space",
            default_space_id: "u-bob",
            scopes: { spaces: { "u-bob": "r" } },
          }),
        })
      ).status,
    ).toBe(403);

    // Alice creates her own scoped API key for team:rw + allow_promote
    const createKeyRes = await app.request("/api/v1/api-keys", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: aliceCookie },
      body: JSON.stringify({
        name: "alice-agent",
        default_space_id: "team",
        scopes: { spaces: { team: "rw", "u-alice": "admin" }, allow_promote: true },
      }),
    });
    expect(createKeyRes.status).toBe(201);
    const createdKey = (await createKeyRes.json()) as { id: string; key: string; user_id: string };
    expect(createdKey.user_id).toBe(aliceId);

    // Alice can list and repeatedly reveal her own personal key
    const aliceKeys = (await (
      await app.request("/api/v1/api-keys?mine=1", { headers: { Cookie: aliceCookie } })
    ).json()) as { api_keys: Array<{ id: string; recoverable: boolean; can_reveal: boolean }> };
    expect(aliceKeys.api_keys).toHaveLength(1);
    expect(aliceKeys.api_keys[0]?.recoverable).toBe(true);
    expect(aliceKeys.api_keys[0]?.can_reveal).toBe(true);

    const aliceReveal = await app.request(`/api/v1/api-keys/${createdKey.id}/reveal`, {
      method: "POST",
      headers: { Cookie: aliceCookie },
    });
    expect(aliceReveal.status).toBe(200);
    expect(((await aliceReveal.json()) as { key: string }).key).toBe(createdKey.key);

    // Global admin sees Alice's key as non-revealable and cannot reveal another user's personal key
    const rootKeys = (await (
      await app.request("/api/v1/api-keys", { headers: { Cookie: rootCookie } })
    ).json()) as { api_keys: Array<{ id: string; can_reveal: boolean }> };
    expect(rootKeys.api_keys.find((k) => k.id === createdKey.id)?.can_reveal).toBe(false);
    expect(
      (
        await app.request(`/api/v1/api-keys/${createdKey.id}/reveal`, {
          method: "POST",
          headers: { Cookie: rootCookie },
        })
      ).status,
    ).toBe(403);

    // Root CAN reveal root's own key
    const rootKeyRes = await app.request("/api/v1/api-keys", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: rootCookie },
      body: JSON.stringify({ name: "root-agent" }),
    });
    expect(rootKeyRes.status).toBe(201);
    const rootKey = (await rootKeyRes.json()) as { id: string; key: string };
    const rootReveal = await app.request(`/api/v1/api-keys/${rootKey.id}/reveal`, {
      method: "POST",
      headers: { Cookie: rootCookie },
    });
    expect(rootReveal.status).toBe(200);
    expect(((await rootReveal.json()) as { key: string }).key).toBe(rootKey.key);

    // Bob cannot see, reveal, or delete alice's key
    const bobKeys = (await (await app.request("/api/v1/api-keys", { headers: { Cookie: bobCookie } })).json()) as {
      api_keys: Array<{ id: string }>;
    };
    expect(bobKeys.api_keys).toHaveLength(0);
    expect(
      (
        await app.request(`/api/v1/api-keys/${createdKey.id}/reveal`, {
          method: "POST",
          headers: { Cookie: bobCookie },
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await app.request(`/api/v1/api-keys/${createdKey.id}`, {
          method: "DELETE",
          headers: { Cookie: bobCookie },
        })
      ).status,
    ).toBe(404);

    // Alice's key can write to team initially
    expect(
      (
        await app.request("/api/v1/folders?space=team", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${createdKey.key}` },
          body: JSON.stringify({ path: "/ok" }),
        })
      ).status,
    ).toBe(201);

    // Admin demotes alice on team from rw -> r; existing API key immediately loses write on team
    await app.request(`/api/v1/spaces/team/members/${aliceId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Cookie: rootCookie },
      body: JSON.stringify({ role: "r" }),
    });

    expect(
      (
        await app.request("/api/v1/documents?space=team", {
          headers: { Authorization: `Bearer ${createdKey.key}` },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await app.request("/api/v1/folders?space=team", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${createdKey.key}` },
          body: JSON.stringify({ path: "/denied" }),
        })
      ).status,
    ).toBe(403);

    // Admin revokes allow_promote -> key immediately loses promote capability
    await app.request(`/api/v1/users/${aliceId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: rootCookie },
      body: JSON.stringify({ allow_promote: false }),
    });
    const keyMe = (await (
      await app.request("/api/v1/auth/me", {
        headers: { Authorization: `Bearer ${createdKey.key}` },
      })
    ).json()) as { allow_promote: boolean };
    expect(keyMe.allow_promote).toBe(false);

    // Admin removes alice from team -> key immediately loses read on team
    await app.request(`/api/v1/spaces/team/members/${aliceId}`, {
      method: "DELETE",
      headers: { Cookie: rootCookie },
    });
    expect(
      (
        await app.request("/api/v1/documents?space=team", {
          headers: { Authorization: `Bearer ${createdKey.key}` },
        })
      ).status,
    ).toBe(403);

    // Admin disables alice -> key and session immediately return 401
    await app.request(`/api/v1/users/${aliceId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: rootCookie },
      body: JSON.stringify({ status: "disabled" }),
    });
    expect(
      (
        await app.request("/api/v1/documents?space=u-alice", {
          headers: { Authorization: `Bearer ${createdKey.key}` },
        })
      ).status,
    ).toBe(401);
    expect(
      (await app.request("/api/v1/documents?space=u-alice", { headers: { Cookie: aliceCookie } })).status,
    ).toBe(401);
  });

  it("allows owners and admins to update API key space scopes while enforcing RBAC ceilings", async () => {
    const { store } = makeRbacTestStore();
    const app = createApp({
      db: store,
      token: "",
      publicWiki: false,
      noMcp: true,
      mcpAllowWrite: false,
      workspace: "",
      webRoot: "/tmp/nonexistent-web",
      skillsRoot: process.cwd(),
    });

    const setupRes = await app.request("/api/v1/auth/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "root", password: "root-password-1" }),
    });
    const rootCookie = cookiePair(setupRes.headers.get("set-cookie"));

    const aliceRes = await app.request("/api/v1/users", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: rootCookie },
      body: JSON.stringify({
        username: "alice",
        password: "alice-password-1",
        allow_promote: false,
        space_roles: { team: "rw" },
      }),
    });
    expect(aliceRes.status).toBe(201);
    await app.request("/api/v1/users", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: rootCookie },
      body: JSON.stringify({ username: "bob", password: "bob-password-1" }),
    });

    const aliceCookie = cookiePair(
      (
        await app.request("/api/v1/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username: "alice", password: "alice-password-1" }),
        })
      ).headers.get("set-cookie"),
    );
    const bobCookie = cookiePair(
      (
        await app.request("/api/v1/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username: "bob", password: "bob-password-1" }),
        })
      ).headers.get("set-cookie"),
    );

    const createRes = await app.request("/api/v1/api-keys", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: aliceCookie },
      body: JSON.stringify({
        name: "alice-key",
        default_space_id: "u-alice",
        scopes: { spaces: { "u-alice": "rw", team: "rw" } },
      }),
    });
    expect(createRes.status).toBe(201);
    const createdKey = (await createRes.json()) as { id: string; key: string };

    // Alice downgrades team permission on her own key to read-only ("r")
    const downgradeRes = await app.request(`/api/v1/api-keys/${createdKey.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: aliceCookie },
      body: JSON.stringify({
        default_space_id: "u-alice",
        scopes: { spaces: { "u-alice": "rw", team: "r" }, allow_promote: false },
      }),
    });
    expect(downgradeRes.status).toBe(200);
    expect(
      (
        await app.request("/api/v1/folders?space=team", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${createdKey.key}` },
          body: JSON.stringify({ path: "/blocked" }),
        })
      ).status,
    ).toBe(403);

    // Alice cannot escalate beyond her own permissions, access default space, enable wildcard, or allow_promote
    expect(
      (
        await app.request(`/api/v1/api-keys/${createdKey.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", Cookie: aliceCookie },
          body: JSON.stringify({ scopes: { spaces: { team: "admin" } } }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(`/api/v1/api-keys/${createdKey.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", Cookie: aliceCookie },
          body: JSON.stringify({ scopes: { spaces: { default: "r" } } }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(`/api/v1/api-keys/${createdKey.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", Cookie: aliceCookie },
          body: JSON.stringify({ scopes: { spaces: { "*": "r" } } }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(`/api/v1/api-keys/${createdKey.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", Cookie: aliceCookie },
          body: JSON.stringify({ legacy_wildcard: true }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(`/api/v1/api-keys/${createdKey.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", Cookie: aliceCookie },
          body: JSON.stringify({ scopes: { spaces: { "u-alice": "rw" }, allow_promote: true } }),
        })
      ).status,
    ).toBe(403);

    // Bob cannot update Alice's key
    expect(
      (
        await app.request(`/api/v1/api-keys/${createdKey.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", Cookie: bobCookie },
          body: JSON.stringify({ name: "hijack" }),
        })
      ).status,
    ).toBe(404);

    // Global admin can update Alice's key, and runtime still intersects with Alice's space roles
    const adminUpdate = await app.request(`/api/v1/api-keys/${createdKey.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: rootCookie },
      body: JSON.stringify({
        default_space_id: "team",
        scopes: { spaces: { "u-alice": "rw", team: "rw", default: "rw" } },
      }),
    });
    expect(adminUpdate.status).toBe(200);
    expect(
      (
        await app.request("/api/v1/folders?space=team", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${createdKey.key}` },
          body: JSON.stringify({ path: "/restored" }),
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await app.request("/api/v1/documents?space=default", {
          headers: { Authorization: `Bearer ${createdKey.key}` },
        })
      ).status,
    ).toBe(403);
  });
});
