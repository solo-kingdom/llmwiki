import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../server/app.js";
import type { Store } from "../store/interfaces.js";

function makeStore() {
  const config = new Map<string, string>();
  const store = {
    getConfig: vi.fn(async (key: string) => config.get(key) ?? ""),
    setConfig: vi.fn(async (key: string, value: string) => {
      config.set(key, value);
    }),
    getAllConfig: vi.fn(async () => Object.fromEntries(config.entries())),
    countActivityLogs: vi.fn().mockResolvedValue(0),
    createActivityLog: vi.fn().mockResolvedValue(undefined),
    listDocumentsFiltered: vi.fn().mockResolvedValue([]),
    listDocuments: vi.fn().mockResolvedValue([]),
    listFolders: vi.fn().mockResolvedValue([]),
    getWorkspace: vi.fn().mockResolvedValue(null),
    trimActivityLogs: vi.fn().mockResolvedValue(0),
    trimAllIngestJobEvents: vi.fn().mockResolvedValue(undefined),
  } as unknown as Store;
  return { store, config };
}

function makeApp(store: Store) {
  return createApp({
    db: store,
    token: "",
    workspace: "",
    webRoot: "/tmp/nonexistent-web",
    skillsRoot: path.resolve(process.cwd(), "skills"),
  });
}

type App = ReturnType<typeof createApp>;

async function putSettings(app: App, body: Record<string, unknown>) {
  return app.request("/api/v1/settings", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("settings: ingest parallelism", () => {
  it("defaults to parallel processing, report structure policy, auto review, and auto archive sync", async () => {
    const { store } = makeStore();
    const app = makeApp(store);

    const res = await app.request("/api/v1/settings");
    const body = (await res.json()) as Record<string, unknown>;

    expect(res.status).toBe(200);
    expect(body.job_parallel_enabled).toBe("true");
    expect(body.job_max_concurrent).toBe("3");
    expect(body.structure_policy_mode).toBe("report");
    expect(body.archive_default_sync_policy).toBe("auto");
  });

  it("stores the switch canonically and reads back the new values", async () => {
    const { store, config } = makeStore();
    const app = makeApp(store);

    const on = await putSettings(app, { job_parallel_enabled: true, job_max_concurrent: 12 });
    expect(on.status).toBe(200);
    const onBody = (await on.json()) as Record<string, unknown>;
    expect(onBody.job_parallel_enabled).toBe("true");
    expect(onBody.job_max_concurrent).toBe("12");
    expect(config.get("job_parallel_enabled")).toBe("true");
    expect(config.get("job_max_concurrent")).toBe("12");

    const off = await putSettings(app, { job_parallel_enabled: false });
    expect(off.status).toBe(200);
    expect(config.get("job_parallel_enabled")).toBe("false");
    expect(((await off.json()) as Record<string, unknown>).job_parallel_enabled).toBe("false");
  });

  it("rejects invalid values without changing the stored settings", async () => {
    const { store, config } = makeStore();
    const app = makeApp(store);

    for (const body of [
      { job_max_concurrent: 0 },
      { job_max_concurrent: 33 },
      { job_max_concurrent: 8.5 },
      { job_max_concurrent: "lots" },
      { job_parallel_enabled: "yes" },
    ]) {
      const res = await putSettings(app, body);
      expect(res.status).toBe(400);
    }
    expect(config.has("job_max_concurrent")).toBe(false);
    expect(config.has("job_parallel_enabled")).toBe(false);
  });

  it("validates and stores the structure placement policy", async () => {
    const { store, config } = makeStore();
    const app = makeApp(store);

    const res = await putSettings(app, { structure_policy_mode: "REPORT" });
    expect(res.status).toBe(200);
    expect(config.get("structure_policy_mode")).toBe("report");
    expect(((await res.json()) as Record<string, unknown>).structure_policy_mode).toBe("report");

    const invalid = await putSettings(app, { structure_policy_mode: "strict" });
    expect(invalid.status).toBe(400);
    expect(config.get("structure_policy_mode")).toBe("report");
  });

  it("keeps API keys able to toggle the switch (not a credential)", async () => {
    const { store } = makeStore();
    const app = makeApp(store);

    const res = await putSettings(app, { job_parallel_enabled: true });
    expect(res.status).toBe(200);
  });
});

describe("settings: hela notifications", () => {
  const savedEnv = {
    LLMWIKI_HELA_API_BASE: process.env.LLMWIKI_HELA_API_BASE,
    LLMWIKI_HELA_API_KEY: process.env.LLMWIKI_HELA_API_KEY,
    LLMWIKI_HELA_NOTIFY_ENABLED: process.env.LLMWIKI_HELA_NOTIFY_ENABLED,
  };

  afterEach(() => {
    vi.unstubAllGlobals();
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("saves and masks hela settings, rejects invalid URLs, and keeps blank secret", async () => {
    delete process.env.LLMWIKI_HELA_API_BASE;
    delete process.env.LLMWIKI_HELA_API_KEY;
    delete process.env.LLMWIKI_HELA_NOTIFY_ENABLED;

    const { store, config } = makeStore();
    const app = makeApp(store);

    const badUrl = await putSettings(app, { hela_notify_base_url: "ftp://hela.example.com" });
    expect(badUrl.status).toBe(400);

    const saved = await putSettings(app, {
      hela_notify_enabled: true,
      hela_notify_base_url: "http://hela.example.com/",
      hela_notify_api_key: "hela_sk_secret1234",
      hela_notify_events: "ingest_failed,server_error",
    });
    expect(saved.status).toBe(200);
    const savedBody = (await saved.json()) as Record<string, unknown>;
    expect(savedBody.hela_notify_enabled).toBe(true);
    expect(savedBody.hela_notify_base_url).toBe("http://hela.example.com");
    expect(savedBody.hela_notify_api_key_set).toBe(true);
    expect(savedBody.hela_notify_api_key_masked).not.toContain("secret1234");
    expect(savedBody.hela_notify_events).toBe("ingest_failed,server_error");

    // Blank secret keeps existing stored value
    const keepSecret = await putSettings(app, { hela_notify_api_key: "" });
    expect(keepSecret.status).toBe(200);
    expect(config.get("hela_notify_api_key")).toBe("hela_sk_secret1234");
  });

  it("forbids API key requests from modifying hela_notify_api_key and tests connectivity", async () => {
    delete process.env.LLMWIKI_HELA_API_BASE;
    delete process.env.LLMWIKI_HELA_API_KEY;
    delete process.env.LLMWIKI_HELA_NOTIFY_ENABLED;

    const { store } = makeStore();
    const storeWithApiKey = {
      ...store,
      findApiKeyByHash: vi.fn(async () => ({
        id: "ak-1",
        name: "agent",
        prefix: "llmwiki_sk_",
        created_at: "",
        last_used_at: null,
      })),
      touchApiKey: vi.fn(async () => undefined),
    } as unknown as Store;
    const app = createApp({
      db: storeWithApiKey,
      token: "",
      workspace: "",
      webRoot: "/tmp/nonexistent-web",
      skillsRoot: path.resolve(process.cwd(), "skills"),
    });

    const forbidden = await app.request("/api/v1/settings", {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer llmwiki_sk_0123456789abcdef0123456789",
      },
      body: JSON.stringify({ hela_notify_api_key: "new-secret" }),
    });
    expect(forbidden.status).toBe(403);

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: "hela-msg-99" }), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const testRes = await app.request("/api/v1/settings/notify/hela/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        hela_notify_base_url: "http://hela.example.com",
        hela_notify_api_key: "hela_sk_draft",
      }),
    });
    expect(testRes.status).toBe(200);
    const body = (await testRes.json()) as Record<string, unknown>;
    expect(body.ok).toBe(true);
    expect(body.message_id).toBe("hela-msg-99");
  });

  it("validates and persists ingest_review_mode and auto_review_* settings", async () => {
    const { store, config } = makeStore();
    const app = createApp({
      db: store,
      token: "",
      workspace: "",
      webRoot: "/tmp/nonexistent-web",
      skillsRoot: path.resolve(process.cwd(), "skills"),
    });

    const initial = await app.request("/api/v1/settings");
    expect(initial.status).toBe(200);
    const initialBody = (await initial.json()) as Record<string, unknown>;
    expect(initialBody.ingest_review_mode).toBe("auto");
    expect(initialBody.archive_default_sync_policy).toBe("auto");
    expect(initialBody.auto_cluster_mode).toBe("auto");
    expect(initialBody.auto_cluster_min_size).toBe("3");
    expect(initialBody.auto_cluster_overcrowded_threshold).toBe("12");
    expect(initialBody.auto_cluster_debounce_seconds).toBe("60");

    const updated = await app.request("/api/v1/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ingest_review_mode: "skip",
        auto_review_instance_id: "inst-1",
        auto_review_model: "model-fast",
        auto_cluster_mode: "off",
        auto_cluster_min_size: 4,
        auto_cluster_overcrowded_threshold: 15,
        auto_cluster_debounce_seconds: 90,
      }),
    });
    expect(updated.status).toBe(200);
    expect(config.get("ingest_review_mode")).toBe("skip");
    expect(config.get("auto_review_instance_id")).toBe("inst-1");
    expect(config.get("auto_review_model")).toBe("model-fast");
    expect(config.get("auto_cluster_mode")).toBe("off");
    expect(config.get("auto_cluster_min_size")).toBe("4");
    expect(config.get("auto_cluster_overcrowded_threshold")).toBe("15");
    expect(config.get("auto_cluster_debounce_seconds")).toBe("90");

    const invalidManual = await app.request("/api/v1/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ingest_review_mode: "manual" }),
    });
    expect(invalidManual.status).toBe(400);

    const invalid = await app.request("/api/v1/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ingest_review_mode: "invalid-mode" }),
    });
    expect(invalid.status).toBe(400);

    const invalidSuggestCluster = await app.request("/api/v1/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ auto_cluster_mode: "suggest" }),
    });
    expect(invalidSuggestCluster.status).toBe(400);

    const invalidClusterMode = await app.request("/api/v1/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ auto_cluster_mode: "bad" }),
    });
    expect(invalidClusterMode.status).toBe(400);

    // Legacy DB values ("manual" / "suggest") normalize smoothly to "auto" on GET
    config.set("ingest_review_mode", "manual");
    config.set("auto_cluster_mode", "suggest");
    const legacyRes = await app.request("/api/v1/settings");
    expect(legacyRes.status).toBe(200);
    const legacyBody = (await legacyRes.json()) as Record<string, unknown>;
    expect(legacyBody.ingest_review_mode).toBe("auto");
    expect(legacyBody.auto_cluster_mode).toBe("auto");

    const invalidClusterSize = await app.request("/api/v1/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ auto_cluster_min_size: 1 }),
    });
    expect(invalidClusterSize.status).toBe(400);
  });

  it("supports global doc_language with per-space space_doc_language override", async () => {
    const config = new Map<string, string>();
    const spaces = new Map<string, Record<string, unknown>>([
      ["default", { id: "default", name: "Personal", doc_language: "" }],
      ["work", { id: "work", name: "Work", doc_language: "" }],
    ]);
    const store = {
      spaceId: "default",
      getConfig: vi.fn(async (key: string) => config.get(key) ?? ""),
      setConfig: vi.fn(async (key: string, value: string) => {
        config.set(key, value);
      }),
      getAllConfig: vi.fn(async () => Object.fromEntries(config.entries())),
      getSpace: vi.fn(async (id: string) => (spaces.get(id) ?? null) as never),
      updateSpace: vi.fn(async (id: string, patch: Record<string, unknown>) => {
        const cur = spaces.get(id);
        if (!cur) return null;
        const next = { ...cur, ...patch };
        spaces.set(id, next);
        return next as never;
      }),
      listDocumentsFiltered: vi.fn().mockResolvedValue([]),
      listDocuments: vi.fn().mockResolvedValue([]),
      listFolders: vi.fn().mockResolvedValue([]),
      getWorkspace: vi.fn().mockResolvedValue(null),
      countActivityLogs: vi.fn().mockResolvedValue(0),
      createActivityLog: vi.fn().mockResolvedValue(undefined),
      forSpace: vi.fn((sid: string) => ({ ...store, spaceId: sid })),
    } as unknown as Store;

    const app = makeApp(store);

    const setGlobal = await app.request("/api/v1/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ doc_language: "en" }),
    });
    expect(setGlobal.status).toBe(200);
    const globalBody = (await setGlobal.json()) as Record<string, unknown>;
    expect(globalBody.doc_language).toBe("en");
    expect(globalBody.space_doc_language).toBe("");
    expect(globalBody.effective_doc_language).toBe("en");

    const overrideWork = await app.request("/api/v1/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json", "X-LLMWiki-Space": "work" },
      body: JSON.stringify({ space_doc_language: "zh" }),
    });
    expect(overrideWork.status).toBe(200);
    const workBody = (await overrideWork.json()) as Record<string, unknown>;
    expect(workBody.doc_language).toBe("en");
    expect(workBody.space_doc_language).toBe("zh");
    expect(workBody.effective_doc_language).toBe("zh");

    const bad = await app.request("/api/v1/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ space_doc_language: "jp" }),
    });
    expect(bad.status).toBe(400);
  });

  it("defaults embedding_auto_enabled to true, validates updates, and wakes embedding worker", async () => {
    const config = new Map<string, string>();
    const wakeEmbeddingWorker = vi.fn();
    const store = {
      spaceId: "default",
      getConfig: vi.fn(async (key: string) => config.get(key) ?? ""),
      setConfig: vi.fn(async (key: string, value: string) => {
        config.set(key, value);
      }),
      getAllConfig: vi.fn(async () => Object.fromEntries(config.entries())),
      createActivityLog: vi.fn().mockResolvedValue(undefined),
    } as unknown as Store;

    const app = createApp({
      db: store,
      token: "",
      workspace: "",
      webRoot: "/tmp/nonexistent-web",
      skillsRoot: path.resolve(process.cwd(), "skills"),
      wakeEmbeddingWorker,
    });

    const initial = await app.request("/api/v1/settings");
    expect(initial.status).toBe(200);
    const initialBody = (await initial.json()) as Record<string, unknown>;
    expect(initialBody.embedding_auto_enabled).toBe(true);

    const disableRes = await app.request("/api/v1/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ embedding_auto_enabled: false }),
    });
    expect(disableRes.status).toBe(200);
    expect(config.get("embedding_auto_enabled")).toBe("false");
    expect(((await disableRes.json()) as Record<string, unknown>).embedding_auto_enabled).toBe(false);
    expect(wakeEmbeddingWorker).toHaveBeenCalledWith({ resetBackoff: true });

    const invalidRes = await app.request("/api/v1/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ embedding_auto_enabled: "maybe" }),
    });
    expect(invalidRes.status).toBe(400);
  });

  it("defaults embedding_min_cosine to 0.48 and validates [0, 1] range", async () => {
    const config = new Map<string, string>();
    const store = {
      spaceId: "default",
      getConfig: vi.fn(async (key: string) => config.get(key) ?? ""),
      setConfig: vi.fn(async (key: string, value: string) => {
        config.set(key, value);
      }),
      getAllConfig: vi.fn(async () => Object.fromEntries(config.entries())),
      createActivityLog: vi.fn().mockResolvedValue(undefined),
    } as unknown as Store;

    const app = makeApp(store);
    const initial = await app.request("/api/v1/settings");
    expect(initial.status).toBe(200);
    expect(((await initial.json()) as Record<string, unknown>).embedding_min_cosine).toBe(0.48);

    const disable = await app.request("/api/v1/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ embedding_min_cosine: 0 }),
    });
    expect(disable.status).toBe(200);
    expect(config.get("embedding_min_cosine")).toBe("0");
    expect(((await disable.json()) as Record<string, unknown>).embedding_min_cosine).toBe(0);

    const bad = await app.request("/api/v1/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ embedding_min_cosine: 1.5 }),
    });
    expect(bad.status).toBe(400);
  });

  it("supports global structure_policy_mode and archive_default_sync_policy with per-space overrides", async () => {
    const config = new Map<string, string>();
    const spaces = new Map<string, Record<string, unknown>>([
      ["default", { id: "default", name: "Personal", structure_policy_mode: "", archive_default_sync_policy: "" }],
      ["work", { id: "work", name: "Work", structure_policy_mode: "", archive_default_sync_policy: "" }],
    ]);
    const store = {
      spaceId: "default",
      getConfig: vi.fn(async (key: string) => config.get(key) ?? ""),
      setConfig: vi.fn(async (key: string, value: string) => {
        config.set(key, value);
      }),
      getAllConfig: vi.fn(async () => Object.fromEntries(config.entries())),
      getSpace: vi.fn(async (id: string) => (spaces.get(id) ?? null) as never),
      updateSpace: vi.fn(async (id: string, patch: Record<string, unknown>) => {
        const cur = spaces.get(id);
        if (!cur) return null;
        const next = { ...cur, ...patch };
        spaces.set(id, next);
        return next as never;
      }),
      createActivityLog: vi.fn().mockResolvedValue(undefined),
      forSpace: vi.fn((sid: string) => ({ ...store, spaceId: sid })),
    } as unknown as Store;

    const app = makeApp(store);

    const setGlobal = await app.request("/api/v1/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        structure_policy_mode: "enforce",
        archive_default_sync_policy: "manual",
      }),
    });
    expect(setGlobal.status).toBe(200);
    const gBody = (await setGlobal.json()) as Record<string, unknown>;
    expect(gBody.structure_policy_mode).toBe("enforce");
    expect(gBody.space_structure_policy_mode).toBe("");
    expect(gBody.effective_structure_policy_mode).toBe("enforce");
    expect(gBody.archive_default_sync_policy).toBe("manual");
    expect(gBody.space_archive_default_sync_policy).toBe("");
    expect(gBody.effective_archive_default_sync_policy).toBe("manual");

    const overrideWork = await app.request("/api/v1/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json", "X-LLMWiki-Space": "work" },
      body: JSON.stringify({
        space_structure_policy_mode: "report",
        space_archive_default_sync_policy: "ignore",
      }),
    });
    expect(overrideWork.status).toBe(200);
    const wBody = (await overrideWork.json()) as Record<string, unknown>;
    expect(wBody.structure_policy_mode).toBe("enforce");
    expect(wBody.space_structure_policy_mode).toBe("report");
    expect(wBody.effective_structure_policy_mode).toBe("report");
    expect(wBody.archive_default_sync_policy).toBe("manual");
    expect(wBody.space_archive_default_sync_policy).toBe("ignore");
    expect(wBody.effective_archive_default_sync_policy).toBe("ignore");
  });
});
