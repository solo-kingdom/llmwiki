import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { hashApiKey } from "../api/api_keys.js";
import type { SpaceUpdatePatch, Store } from "../store/interfaces.js";
import {
  SpaceConflictError,
  SpaceNotFoundError,
  SpaceValidationError,
} from "../store/postgres/spaces.js";
import {
  DEFAULT_SPACE_ID,
  type ApiKeyRecord,
  type ApiKeyScopes,
  type Document,
  type SearchChunk,
  type Space,
  type SpaceMount,
} from "../store/types.js";
import { createApp } from "./app.js";

interface StoredKey extends ApiKeyRecord {
  key_hash: string;
}

function makeSpace(overrides: Partial<Space> & { id: string; name: string }): Space {
  return {
    description: "",
    kind: "private",
    visibility: "private",
    allow_public: false,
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

function makeInMemoryMultiSpaceStore() {
  const spaces = new Map<string, Space>([
    [DEFAULT_SPACE_ID, makeSpace({ id: DEFAULT_SPACE_ID, name: "Default", kind: "private" })],
  ]);
  const mounts = new Map<string, SpaceMount[]>();
  const keys = new Map<string, StoredKey>();
  const docs = new Map<string, Document>();
  const config = new Map<string, string>();

  const toPublicKey = (item: StoredKey): ApiKeyRecord => ({
    id: item.id,
    name: item.name,
    prefix: item.prefix,
    default_space_id: item.default_space_id,
    scopes: item.scopes,
    legacy_wildcard: item.legacy_wildcard,
    created_at: item.created_at,
    last_used_at: item.last_used_at,
  });

  const makeScopedView = (spaceId: string): Store =>
    ({
      spaceId,
      getDocument: vi.fn(async (id: string) => {
        const doc = docs.get(id);
        return doc && (doc.space_id ?? DEFAULT_SPACE_ID) === spaceId ? doc : null;
      }),
      listDocumentsFiltered: vi.fn(async () =>
        [...docs.values()].filter((d) => (d.space_id ?? DEFAULT_SPACE_ID) === spaceId),
      ),
      listFolders: vi.fn(async () => []),
      getFolder: vi.fn(async () => null),
      createFolder: vi.fn(async (input: { path: string; display_name?: string }) => ({
        path: input.path,
        display_name: input.display_name ?? input.path,
        description: "",
        sort_order: 0,
        created_at: "",
        updated_at: "",
      })),
      createActivityLog: vi.fn().mockResolvedValue(undefined),
      listReferenceEntries: vi.fn(async () => []),
      searchChunks: vi.fn(async (): Promise<SearchChunk[]> =>
        [...docs.values()]
          .filter((d) => (d.space_id ?? DEFAULT_SPACE_ID) === spaceId)
          .map((d) => ({
            document_id: d.id,
            space_id: spaceId,
            content: d.content,
            page: 1,
            header_breadcrumb: d.title,
            chunk_index: 0,
            filename: d.filename,
            title: d.title,
            path: d.path,
            file_type: d.file_type,
            score: 1,
          })),
      ),
    }) as unknown as Store;

  const store = {
    getConfig: vi.fn(async (k: string) => config.get(k) ?? ""),
    setConfig: vi.fn(async (k: string, v: string) => {
      config.set(k, v);
    }),
    getAllConfig: vi.fn(async () => Object.fromEntries(config.entries())),
    countActivityLogs: vi.fn().mockResolvedValue(0),
    createActivityLog: vi.fn().mockResolvedValue(undefined),
    listDocumentsFiltered: vi.fn(async () =>
      [...docs.values()].filter((d) => (d.space_id ?? DEFAULT_SPACE_ID) === DEFAULT_SPACE_ID),
    ),
    listDocuments: vi.fn(async () => [...docs.values()]),
    listFolders: vi.fn(async () => []),
    getWorkspace: vi.fn().mockResolvedValue(null),
    listProviderInstances: vi.fn().mockResolvedValue([]),
    createProviderInstance: vi.fn().mockResolvedValue(undefined),
    createFolder: vi.fn(async (input: { path: string; display_name?: string }) => ({
      path: input.path,
      display_name: input.display_name ?? input.path,
      description: "",
      sort_order: 0,
      created_at: "",
      updated_at: "",
    })),

    forSpace: vi.fn((spaceId: string) => makeScopedView(spaceId)),

    listSpaces: vi.fn(async (includeArchived = false) =>
      [...spaces.values()].filter((s) => includeArchived || !s.archived_at),
    ),
    getSpace: vi.fn(async (id: string) => spaces.get(id) ?? null),
    createSpace: vi.fn(async (input: Parameters<NonNullable<Store["createSpace"]>>[0]) => {
      const id = input.id.trim().toLowerCase();
      if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(id) || id === "all") {
        throw new SpaceValidationError(`invalid space id: "${input.id}"`);
      }
      if (spaces.has(id)) throw new SpaceConflictError(`space already exists: ${id}`);
      const space = makeSpace({
        id,
        name: input.name,
        description: input.description ?? "",
        kind: input.kind ?? "private",
        visibility: input.visibility ?? "private",
        allow_public: Boolean(input.allow_public),
        purpose: input.purpose ?? "",
        rules: input.rules ?? "",
        notify_policy: input.notify_policy ?? "full",
        sort_order: input.sort_order ?? 0,
      });
      spaces.set(id, space);
      return space;
    }),
    updateSpace: vi.fn(async (id: string, patch: SpaceUpdatePatch) => {
      const existing = spaces.get(id);
      if (!existing) return null;
      const updated: Space = { ...existing, ...patch, updated_at: "2026-12-01T01:00:00.000Z" };
      spaces.set(id, updated);
      return updated;
    }),
    deleteSpace: vi.fn(async (id: string) => {
      if (id === DEFAULT_SPACE_ID) throw new SpaceConflictError("cannot delete default space");
      return spaces.delete(id);
    }),
    listSpaceMounts: vi.fn(async (spaceId: string) => mounts.get(spaceId) ?? []),
    setSpaceMounts: vi.fn(async (spaceId: string, targetIds: string[]) => {
      if (!spaces.has(spaceId)) throw new SpaceNotFoundError(`space not found: ${spaceId}`);
      const next: SpaceMount[] = [];
      for (const target of targetIds) {
        if (target === spaceId) throw new SpaceValidationError("space cannot mount itself");
        const targetSpace = spaces.get(target);
        if (!targetSpace) throw new SpaceNotFoundError(`target space not found: ${target}`);
        if (targetSpace.kind !== "shared") {
          throw new SpaceValidationError(`only shared spaces can be mounted: ${target}`);
        }
        next.push({
          space_id: spaceId,
          target_space_id: target,
          mode: "readonly",
          created_at: "2026-12-01T00:00:00.000Z",
        });
      }
      mounts.set(spaceId, next);
      return next;
    }),

    createApiKey: vi.fn(
      async (input: {
        id: string;
        name: string;
        key_hash: string;
        prefix: string;
        default_space_id?: string;
        scopes?: ApiKeyScopes;
        legacy_wildcard?: boolean;
      }) => {
        const record: StoredKey = {
          id: input.id,
          name: input.name,
          prefix: input.prefix,
          key_hash: input.key_hash,
          default_space_id: input.default_space_id ?? DEFAULT_SPACE_ID,
          scopes: input.scopes ?? { spaces: { [DEFAULT_SPACE_ID]: "rw" } },
          legacy_wildcard: Boolean(input.legacy_wildcard),
          created_at: "2026-12-01T00:00:00.000Z",
          last_used_at: null,
        };
        keys.set(record.id, record);
        return toPublicKey(record);
      },
    ),
    listApiKeys: vi.fn(async () => [...keys.values()].map(toPublicKey)),
    countApiKeys: vi.fn(async () => keys.size),
    findApiKeyByHash: vi.fn(async (keyHash: string) => {
      for (const item of keys.values()) {
        if (item.key_hash === keyHash) return toPublicKey(item);
      }
      return null;
    }),
    getApiKeyById: vi.fn(async (id: string) => {
      const item = keys.get(id);
      return item ? toPublicKey(item) : null;
    }),
    touchApiKey: vi.fn(async () => undefined),
    deleteApiKey: vi.fn(async (id: string) => keys.delete(id)),
  } as unknown as Store;

  return { store, spaces, mounts, keys, docs };
}

function makeApp(
  store: Store,
  token = "admin-secret-token-123",
) {
  return createApp({
    db: store,
    token,
    workspace: "",
    webRoot: "/tmp/nonexistent-web",
    skillsRoot: path.resolve(process.cwd(), "skills"),
  });
}

function extractCookiePair(setCookie: string | null): string {
  expect(setCookie).toBeTruthy();
  return (setCookie ?? "").split(";")[0] ?? "";
}

describe("S2 Auth Matrix, Scoped API Keys, Web Cookie & Space-level Public Wiki", () => {
  it("enforces Scoped API Key space isolation, role checks, and hides unauthorized spaces", async () => {
    const { store } = makeInMemoryMultiSpaceStore();
    const app = makeApp(store);
    const adminHeader = { Authorization: "Bearer admin-secret-token-123" };

    // Admin creates personal (private), work (private), common (shared)
    for (const payload of [
      { id: "personal", name: "Personal", kind: "private" },
      { id: "work", name: "Work", kind: "private" },
      { id: "common", name: "Common", kind: "shared" },
    ]) {
      const res = await app.request("/api/v1/spaces", {
        method: "POST",
        headers: { ...adminHeader, "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      expect(res.status).toBe(201);
    }

    // Validation errors for scoped API keys
    expect(
      (
        await app.request("/api/v1/api-keys", {
          method: "POST",
          headers: { ...adminHeader, "Content-Type": "application/json" },
          body: JSON.stringify({
            name: "bad-role",
            scopes: { spaces: { work: "superadmin" } },
          }),
        })
      ).status,
    ).toBe(400);

    expect(
      (
        await app.request("/api/v1/api-keys", {
          method: "POST",
          headers: { ...adminHeader, "Content-Type": "application/json" },
          body: JSON.stringify({
            name: "unknown-space",
            scopes: { spaces: { nonexistent: "rw" } },
          }),
        })
      ).status,
    ).toBe(400);

    expect(
      (
        await app.request("/api/v1/api-keys", {
          method: "POST",
          headers: { ...adminHeader, "Content-Type": "application/json" },
          body: JSON.stringify({
            name: "mismatch-default",
            default_space_id: "personal",
            scopes: { spaces: { work: "rw" } },
          }),
        })
      ).status,
    ).toBe(400);

    // Create work scoped key (work: rw, common: rw)
    const workKeyRes = await app.request("/api/v1/api-keys", {
      method: "POST",
      headers: { ...adminHeader, "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "work-agent",
        default_space_id: "work",
        scopes: { spaces: { work: "rw", common: "rw" }, allow_promote: true },
      }),
    });
    expect(workKeyRes.status).toBe(201);
    const workKey = (await workKeyRes.json()) as { id: string; key: string };

    // Create readonly common key (common: r)
    const roKeyRes = await app.request("/api/v1/api-keys", {
      method: "POST",
      headers: { ...adminHeader, "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "common-ro",
        default_space_id: "common",
        scopes: { spaces: { common: "r" } },
      }),
    });
    expect(roKeyRes.status).toBe(201);
    const roKey = (await roKeyRes.json()) as { id: string; key: string };

    const workHeader = { Authorization: `Bearer ${workKey.key}` };
    const roHeader = { Authorization: `Bearer ${roKey.key}` };

    // Work key can read/write work & common, but gets 403 on personal (via query or header)
    expect((await app.request("/api/v1/documents", { headers: workHeader })).status).toBe(200);
    expect((await app.request("/api/v1/documents?space=common", { headers: workHeader })).status).toBe(200);
    expect(
      (
        await app.request("/api/v1/folders?space=work", {
          method: "POST",
          headers: { ...workHeader, "Content-Type": "application/json" },
          body: JSON.stringify({ path: "/arch" }),
        })
      ).status,
    ).toBe(201);

    expect((await app.request("/api/v1/documents?space=personal", { headers: workHeader })).status).toBe(403);
    expect(
      (
        await app.request("/api/v1/documents", {
          headers: { ...workHeader, "X-LLMWiki-Space": "personal" },
        })
      ).status,
    ).toBe(403);

    // Readonly key can GET common (200), but POST/DELETE common returns 403
    expect((await app.request("/api/v1/documents?space=common", { headers: roHeader })).status).toBe(200);
    expect(
      (
        await app.request("/api/v1/folders?space=common", {
          method: "POST",
          headers: { ...roHeader, "Content-Type": "application/json" },
          body: JSON.stringify({ path: "/blocked" }),
        })
      ).status,
    ).toBe(403);

    // GET /api/v1/spaces hides personal & default from work key; GET /spaces/personal returns 403
    const spacesRes = await app.request("/api/v1/spaces", { headers: workHeader });
    expect(spacesRes.status).toBe(200);
    const spacesJson = (await spacesRes.json()) as { spaces: Array<{ id: string }> };
    expect(spacesJson.spaces.map((s) => s.id).sort()).toEqual(["common", "work"]);
    expect((await app.request("/api/v1/spaces/personal", { headers: workHeader })).status).toBe(403);
    expect((await app.request("/api/v1/spaces/does-not-exist", { headers: workHeader })).status).toBe(403);

    // Scoped key cannot manage spaces, api-keys, api-stats, global infra settings, or provider instances
    expect(
      (
        await app.request("/api/v1/spaces", {
          method: "POST",
          headers: { ...workHeader, "Content-Type": "application/json" },
          body: JSON.stringify({ id: "hacked", name: "Hacked" }),
        })
      ).status,
    ).toBe(403);
    expect((await app.request("/api/v1/api-keys", { headers: workHeader })).status).toBe(403);
    expect((await app.request("/api/v1/api-stats/overview", { headers: workHeader })).status).toBe(403);
    expect(
      (
        await app.request("/api/v1/settings", {
          method: "PUT",
          headers: { ...workHeader, "Content-Type": "application/json" },
          body: JSON.stringify({ archive_storage_backend: "local" }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request("/api/v1/provider-instances", {
          method: "POST",
          headers: { ...workHeader, "Content-Type": "application/json" },
          body: JSON.stringify({ name: "x" }),
        })
      ).status,
    ).toBe(403);
  });

  it("supports Web HttpOnly Cookie login, scopes cookie to key, and revokes immediately on key delete", async () => {
    const { store } = makeInMemoryMultiSpaceStore();
    const app = makeApp(store);
    const adminHeader = { Authorization: "Bearer admin-secret-token-123" };

    await app.request("/api/v1/spaces", {
      method: "POST",
      headers: { ...adminHeader, "Content-Type": "application/json" },
      body: JSON.stringify({ id: "personal", name: "Personal", kind: "private" }),
    });
    await app.request("/api/v1/spaces", {
      method: "POST",
      headers: { ...adminHeader, "Content-Type": "application/json" },
      body: JSON.stringify({ id: "work", name: "Work", kind: "private" }),
    });
    await app.request("/api/v1/spaces", {
      method: "POST",
      headers: { ...adminHeader, "Content-Type": "application/json" },
      body: JSON.stringify({ id: "common", name: "Common", kind: "shared" }),
    });

    // Unauthenticated /auth/me does not leak spaces
    const unauthMe = await app.request("/api/v1/auth/me");
    expect(unauthMe.status).toBe(200);
    const unauthJson = (await unauthMe.json()) as Record<string, unknown>;
    expect(unauthJson).toMatchObject({ auth_required: true, authenticated: false });
    expect(unauthJson.visible_spaces).toBeUndefined();

    // Invalid login rejected
    expect(
      (
        await app.request("/api/v1/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ credential: "wrong-token" }),
        })
      ).status,
    ).toBe(401);

    // Admin login sets HttpOnly SameSite=Lax cookie
    const adminLoginRes = await app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential: "admin-secret-token-123" }),
    });
    expect(adminLoginRes.status).toBe(200);
    const adminSetCookie = adminLoginRes.headers.get("set-cookie");
    expect(adminSetCookie).toContain("HttpOnly");
    expect(adminSetCookie).toContain("SameSite=Lax");
    expect(adminSetCookie).toContain("Path=/");
    const adminCookie = extractCookiePair(adminSetCookie);

    const adminMe = await app.request("/api/v1/auth/me", { headers: { Cookie: adminCookie } });
    const adminMeJson = (await adminMe.json()) as {
      authenticated: boolean;
      is_global_admin: boolean;
      visible_spaces: Array<{ id: string }>;
    };
    expect(adminMeJson.authenticated).toBe(true);
    expect(adminMeJson.is_global_admin).toBe(true);
    expect(adminMeJson.visible_spaces.map((s) => s.id)).toContain("personal");

    // Work key login
    const workKeyRes = await app.request("/api/v1/api-keys", {
      method: "POST",
      headers: { ...adminHeader, "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "work-browser",
        default_space_id: "work",
        scopes: { spaces: { work: "rw", common: "rw" } },
      }),
    });
    const workKey = (await workKeyRes.json()) as { id: string; key: string };

    const keyLoginRes = await app.request("/api/v1/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential: workKey.key }),
    });
    expect(keyLoginRes.status).toBe(200);
    const keyCookie = extractCookiePair(keyLoginRes.headers.get("set-cookie"));

    const keyMe = await app.request("/api/v1/auth/me", { headers: { Cookie: keyCookie } });
    const keyMeJson = (await keyMe.json()) as {
      authenticated: boolean;
      is_global_admin: boolean;
      default_space_id: string;
      visible_spaces: Array<{ id: string }>;
    };
    expect(keyMeJson.authenticated).toBe(true);
    expect(keyMeJson.is_global_admin).toBe(false);
    expect(keyMeJson.default_space_id).toBe("work");
    expect(keyMeJson.visible_spaces.map((s) => s.id).sort()).toEqual(["common", "work"]);

    // Cookie enforces space isolation & credential protection
    expect((await app.request("/api/v1/documents?space=work", { headers: { Cookie: keyCookie } })).status).toBe(200);
    expect((await app.request("/api/v1/documents?space=personal", { headers: { Cookie: keyCookie } })).status).toBe(
      403,
    );
    expect((await app.request("/api/v1/api-keys", { headers: { Cookie: keyCookie } })).status).toBe(403);

    // Tampered cookie -> 401
    expect(
      (await app.request("/api/v1/documents?space=work", { headers: { Cookie: `${keyCookie}tampered` } })).status,
    ).toBe(401);

    // Deleting the API Key immediately revokes the Cookie!
    expect(
      (await app.request(`/api/v1/api-keys/${workKey.id}`, { method: "DELETE", headers: adminHeader })).status,
    ).toBe(200);
    expect((await app.request("/api/v1/documents?space=work", { headers: { Cookie: keyCookie } })).status).toBe(401);
    const revokedMe = (await (await app.request("/api/v1/auth/me", { headers: { Cookie: keyCookie } })).json()) as {
      authenticated: boolean;
    };
    expect(revokedMe.authenticated).toBe(false);

    // Logout clears cookie
    const logoutRes = await app.request("/api/v1/auth/logout", { method: "POST" });
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.headers.get("set-cookie")).toContain("Max-Age=0");
  });

  it("enforces settings-driven global public wiki toggle, single-source space visibility, and cross-space isolation", async () => {
    const { store, docs } = makeInMemoryMultiSpaceStore();
    const app = makeApp(store, "admin-secret-token-123");
    const adminHeader = { Authorization: "Bearer admin-secret-token-123" };

    // Default global setting is disabled
    const initialSettings = (await (await app.request("/api/v1/settings", { headers: adminHeader })).json()) as {
      public_wiki_enabled?: boolean;
    };
    expect(initialSettings.public_wiki_enabled).toBe(false);

    // Create private "work" and public_readonly "common" spaces (no hardcoded or env lock, no public_locked field)
    const createdWork = await app.request("/api/v1/spaces", {
      method: "POST",
      headers: { ...adminHeader, "Content-Type": "application/json" },
      body: JSON.stringify({ id: "work", name: "Work", kind: "private" }),
    });
    expect(createdWork.status).toBe(201);
    const createdWorkBody = (await createdWork.json()) as Record<string, unknown>;
    expect("public_locked" in createdWorkBody).toBe(false);

    const createdCommon = await app.request("/api/v1/spaces", {
      method: "POST",
      headers: { ...adminHeader, "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "common",
        name: "Common",
        kind: "shared",
        visibility: "public_readonly",
      }),
    });
    expect(createdCommon.status).toBe(201);

    docs.set("doc-work", makeDoc({ id: "doc-work", space_id: "work", title: "Internal Note" }));
    docs.set("doc-common", makeDoc({ id: "doc-common", space_id: "common", title: "Docker Guide" }));

    // When global public_wiki_enabled is false, even public_readonly space is 403
    expect((await app.request("/api/public/wiki/tree?space=work")).status).toBe(403);
    expect((await app.request("/api/public/wiki/tree?space=common")).status).toBe(403);
    const statusBefore = (await (await app.request("/api/public/wiki/status")).json()) as {
      enabled: boolean;
      spaces: Array<{ id: string }>;
    };
    expect(statusBefore.enabled).toBe(false);
    expect(statusBefore.spaces).toEqual([]);

    // Non-global-admin (space admin API key) cannot toggle global public_wiki_enabled or space visibility
    const spaceAdminKeyRes = await app.request("/api/v1/api-keys", {
      method: "POST",
      headers: { ...adminHeader, "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "work-admin-key",
        default_space_id: "work",
        scopes: { spaces: { work: "admin", common: "admin" } },
      }),
    });
    const spaceAdminKey = ((await spaceAdminKeyRes.json()) as { key: string }).key;
    expect(
      (
        await app.request("/api/v1/settings", {
          method: "PUT",
          headers: { Authorization: `Bearer ${spaceAdminKey}`, "Content-Type": "application/json" },
          body: JSON.stringify({ public_wiki_enabled: true }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request("/api/v1/spaces/work", {
          method: "PATCH",
          headers: { Authorization: `Bearer ${spaceAdminKey}`, "Content-Type": "application/json" },
          body: JSON.stringify({ visibility: "public_readonly" }),
        })
      ).status,
    ).toBe(403);

    // Global admin enables public_wiki_enabled in settings -> now ONLY common is public
    const enableRes = await app.request("/api/v1/settings", {
      method: "PUT",
      headers: { ...adminHeader, "Content-Type": "application/json" },
      body: JSON.stringify({ public_wiki_enabled: true }),
    });
    expect(enableRes.status).toBe(200);
    expect(((await enableRes.json()) as { public_wiki_enabled?: boolean }).public_wiki_enabled).toBe(true);

    const statusAfter = (await (await app.request("/api/public/wiki/status")).json()) as {
      enabled: boolean;
      spaces: Array<{ id: string }>;
    };
    expect(statusAfter.enabled).toBe(true);
    expect(statusAfter.spaces.map((s) => s.id)).toEqual(["common"]);

    const commonDocsRes = await app.request("/api/public/wiki/documents?space=common");
    expect(commonDocsRes.status).toBe(200);
    const commonDocs = (await commonDocsRes.json()) as Array<{ id: string }>;
    expect(commonDocs.map((d) => d.id)).toEqual(["doc-common"]);

    // Cross-space UUID guessing on public endpoint returns 404, private work remains 403
    expect((await app.request("/api/public/wiki/documents/doc-work?space=common")).status).toBe(404);
    expect((await app.request("/api/public/wiki/documents/doc-common?space=common")).status).toBe(200);
    expect((await app.request("/api/public/wiki/tree?space=work")).status).toBe(403);

    // Space visibility update records an audit log and toggles access immediately
    const hideCommon = await app.request("/api/v1/spaces/common", {
      method: "PATCH",
      headers: { ...adminHeader, "Content-Type": "application/json" },
      body: JSON.stringify({ visibility: "private" }),
    });
    expect(hideCommon.status).toBe(200);
    expect((await app.request("/api/public/wiki/tree?space=common")).status).toBe(403);

    // Legacy allow_public=true payload still maps to visibility=public_readonly
    const reenableCommon = await app.request("/api/v1/spaces/common", {
      method: "PATCH",
      headers: { ...adminHeader, "Content-Type": "application/json" },
      body: JSON.stringify({ allow_public: true }),
    });
    expect(reenableCommon.status).toBe(200);
    expect(((await reenableCommon.json()) as { visibility: string }).visibility).toBe("public_readonly");
    expect((await app.request("/api/public/wiki/tree?space=common")).status).toBe(200);

    // Disabling global public_wiki_enabled immediately blocks public access again
    await app.request("/api/v1/settings", {
      method: "PUT",
      headers: { ...adminHeader, "Content-Type": "application/json" },
      body: JSON.stringify({ public_wiki_enabled: false }),
    });
    expect((await app.request("/api/public/wiki/tree?space=common")).status).toBe(403);

    // Verify audit logs recorded both global toggle and space visibility change
    const logMock = store.createActivityLog as ReturnType<typeof vi.fn>;
    const actions = logMock.mock.calls.map((call) => (call[0] as { action?: string }).action);
    expect(actions).toContain("public_wiki_toggled");
    expect(actions).toContain("space_visibility_updated");
  });

  it("enforces shared-only mount rules via /api/v1/spaces/:id/mounts", async () => {
    const { store } = makeInMemoryMultiSpaceStore();
    const app = makeApp(store);
    const adminHeader = { Authorization: "Bearer admin-secret-token-123" };

    await app.request("/api/v1/spaces", {
      method: "POST",
      headers: { ...adminHeader, "Content-Type": "application/json" },
      body: JSON.stringify({ id: "personal", name: "Personal", kind: "private" }),
    });
    await app.request("/api/v1/spaces", {
      method: "POST",
      headers: { ...adminHeader, "Content-Type": "application/json" },
      body: JSON.stringify({ id: "work", name: "Work", kind: "private" }),
    });
    await app.request("/api/v1/spaces", {
      method: "POST",
      headers: { ...adminHeader, "Content-Type": "application/json" },
      body: JSON.stringify({ id: "common", name: "Common", kind: "shared" }),
    });

    const mountShared = await app.request("/api/v1/spaces/work/mounts", {
      method: "PUT",
      headers: { ...adminHeader, "Content-Type": "application/json" },
      body: JSON.stringify({ target_space_ids: ["common"] }),
    });
    expect(mountShared.status).toBe(200);

    const mountPrivate = await app.request("/api/v1/spaces/work/mounts", {
      method: "PUT",
      headers: { ...adminHeader, "Content-Type": "application/json" },
      body: JSON.stringify({ target_space_ids: ["personal"] }),
    });
    expect(mountPrivate.status).toBe(400);
  });
});
