import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Store } from "../store/interfaces.js";
import {
  CONFIG_HELA_NOTIFY_API_KEY,
  CONFIG_HELA_NOTIFY_BASE_URL,
  CONFIG_HELA_NOTIFY_ENABLED,
  CONFIG_HELA_NOTIFY_EVENTS,
  type Space,
} from "../store/types.js";
import {
  normalizeHelaBaseUrl,
  notifyHelaEvent,
  parseHelaNotifyEvents,
  resetHelaNotifyDedupeForTests,
  resolveHelaConfig,
  sendHelaTestNotification,
} from "./hela.js";

function makeSpace(overrides: Partial<Space> & Pick<Space, "id">): Space {
  return {
    name: overrides.id,
    description: "",
    kind: "private",
    visibility: "private",
    allow_public: false,
    purpose: "",
    rules: "",
    prompts_step_appends: "",
    rules_supplement: "",
    structure_policy_mode: "open",
    storage_config: {},
    redaction_terms: [],
    notify_policy: "full",
    sort_order: 0,
    archived_at: "",
    created_at: "",
    updated_at: "",
    ...overrides,
  };
}

function makeStore(
  initial: Record<string, string> = {},
  options: { spaceId?: string; spaces?: Space[] } = {},
): Store {
  const map = new Map(Object.entries(initial));
  const spaces = new Map((options.spaces ?? []).map((s) => [s.id, s]));
  return {
    spaceId: options.spaceId,
    getConfig: vi.fn(async (key: string) => map.get(key) ?? ""),
    getSpace: vi.fn(async (id: string) => spaces.get(id) ?? null),
  } as unknown as Store;
}

function parseLastBody(fetchMock: ReturnType<typeof vi.fn>, callIndex = -1): Record<string, unknown> {
  const idx = callIndex < 0 ? fetchMock.mock.calls.length + callIndex : callIndex;
  const [, init] = fetchMock.mock.calls[idx]!;
  return JSON.parse(String((init as RequestInit).body)) as Record<string, unknown>;
}

describe("hela notify", () => {
  beforeEach(() => {
    resetHelaNotifyDedupeForTests();
  });

  it("validates URL and event lists", () => {
    expect(normalizeHelaBaseUrl("http://hela.example.com/")).toBe("http://hela.example.com");
    expect(() => normalizeHelaBaseUrl("ftp://hela.example.com")).toThrow("http:// or https://");
    expect(parseHelaNotifyEvents("")).toEqual(["ingest_failed", "server_error"]);
    expect(parseHelaNotifyEvents("none")).toEqual([]);
    expect(parseHelaNotifyEvents("ingest_failed, review_required, server_error, ingest_failed")).toEqual([
      "ingest_failed",
      "server_error",
    ]);
    expect(parseHelaNotifyEvents("review_required")).toEqual([]);
    expect(() => parseHelaNotifyEvents("unknown_event")).toThrow("unsupported");
  });

  it("prefers DB settings over env and auto-enables when env provides both base and key", async () => {
    const envOnly = await resolveHelaConfig(
      makeStore(),
      {},
      {
        LLMWIKI_HELA_API_BASE: "http://env.hela.example.com/",
        LLMWIKI_HELA_API_KEY: "env-secret-key",
      },
    );
    expect(envOnly.enabled).toBe(true);
    expect(envOnly.source).toBe("env");
    expect(envOnly.baseUrl).toBe("http://env.hela.example.com");
    expect(envOnly.apiKey).toBe("env-secret-key");

    const dbOverride = await resolveHelaConfig(
      makeStore({
        [CONFIG_HELA_NOTIFY_ENABLED]: "false",
        [CONFIG_HELA_NOTIFY_BASE_URL]: "http://db.hela.example.com",
        [CONFIG_HELA_NOTIFY_API_KEY]: "db-secret-key",
      }),
      {},
      {
        LLMWIKI_HELA_API_BASE: "http://env.hela.example.com",
        LLMWIKI_HELA_API_KEY: "env-secret-key",
      },
    );
    expect(dbOverride.enabled).toBe(false);
    expect(dbOverride.source).toBe("settings");
    expect(dbOverride.baseUrl).toBe("http://db.hela.example.com");
    expect(dbOverride.apiKey).toBe("db-secret-key");
  });

  it("posts v1 markdown payload with source, error level, groupKey, tags, meta, and 60s dedupe", async () => {
    const fetchMock = vi.fn().mockImplementation(async () =>
      new Response(JSON.stringify({ id: "msg-1", createdAt: "2026-11-28T10:00:00Z" }), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      }),
    );
    const db = makeStore({
      [CONFIG_HELA_NOTIFY_ENABLED]: "true",
      [CONFIG_HELA_NOTIFY_BASE_URL]: "http://hela.example.com/",
      [CONFIG_HELA_NOTIFY_API_KEY]: "hela_sk_123",
    });

    let nowMs = Date.parse("2026-12-24T09:45:00.000Z");
    const ok1 = await notifyHelaEvent(
      db,
      {
        type: "ingest_failed",
        title: "[llmwiki] 摄入任务失败",
        content: "job-1 failed",
        dedupeKey: "ingest:job-1",
      },
      { fetchImpl: fetchMock as unknown as typeof fetch, now: () => nowMs, env: {} },
    );
    expect(ok1).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("http://hela.example.com/api/v1/messages");
    expect((init as RequestInit).method).toBe("POST");
    expect((init as RequestInit).headers).toEqual({
      Authorization: "Bearer hela_sk_123",
      "Content-Type": "application/json",
    });
    expect(parseLastBody(fetchMock)).toEqual({
      title: "摄入任务失败",
      source: "llmwiki",
      level: "error",
      groupKey: "llmwiki:global:ingest_failed",
      tags: ["llmwiki", "知识库"],
      format: "markdown",
      content: "job-1 failed",
      meta: {
        version: 1,
        sender: { app: "llmwiki", module: "ingest", trigger: "event" },
        subject: { kind: "general", name: "llmwiki" },
        summary: "job-1 failed",
        eventType: "ingest_failed",
        occurredAt: "2026-12-24T09:45:00.000Z",
        fields: [{ label: "事件", value: "ingest_failed", tone: "error", mono: true }],
      },
    });

    // Suppressed within 60s
    nowMs += 30_000;
    const ok2 = await notifyHelaEvent(
      db,
      { type: "ingest_failed", title: "摄入任务失败", content: "job-1 failed", dedupeKey: "ingest:job-1" },
      { fetchImpl: fetchMock as unknown as typeof fetch, now: () => nowMs, env: {} },
    );
    expect(ok2).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Allowed after 60s
    nowMs += 35_000;
    const ok3 = await notifyHelaEvent(
      db,
      { type: "ingest_failed", title: "摄入任务失败", content: "job-1 failed", dedupeKey: "ingest:job-1" },
      { fetchImpl: fetchMock as unknown as typeof fetch, now: () => nowMs, env: {} },
    );
    expect(ok3).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("maps default levels, supports optional level override, and tags work space first", async () => {
    const fetchMock = vi.fn().mockImplementation(async () =>
      new Response(JSON.stringify({ id: "msg-lvl" }), { status: 201 }),
    );
    const db = makeStore(
      {
        [CONFIG_HELA_NOTIFY_ENABLED]: "true",
        [CONFIG_HELA_NOTIFY_BASE_URL]: "http://hela.example.com",
        [CONFIG_HELA_NOTIFY_API_KEY]: "hela_sk_123",
      },
      {
        spaces: [
          makeSpace({ id: "work", name: "工作知识库" }),
          makeSpace({ id: "research", name: "研究笔记" }),
        ],
      },
    );

    const nowMs = Date.parse("2026-12-24T10:00:00.000Z");

    // work space: "work" first tag without duplication, strips legacy prefixes, error default level
    await notifyHelaEvent(
      db,
      {
        type: "server_error",
        spaceId: "work",
        title: "[space:work] [llmwiki] 索引重建失败",
        content: "- 错误：timeout",
      },
      { fetchImpl: fetchMock as unknown as typeof fetch, now: () => nowMs, env: {} },
    );
    const workBody = parseLastBody(fetchMock);
    expect(workBody.title).toBe("work 空间：索引重建失败");
    expect(workBody.source).toBe("llmwiki");
    expect(workBody.level).toBe("error");
    expect(workBody.groupKey).toBe("llmwiki:work:server_error");
    expect(workBody.tags).toEqual(["work", "llmwiki", "知识库"]);
    expect(workBody.meta).toEqual({
      version: 1,
      sender: { app: "llmwiki", module: "server", trigger: "system" },
      subject: { kind: "space", name: "工作知识库", id: "work" },
      summary: "错误：timeout",
      eventType: "server_error",
      occurredAt: "2026-12-24T10:00:00.000Z",
      fields: [
        { label: "空间", value: "work", mono: true },
        { label: "事件", value: "server_error", tone: "error", mono: true },
      ],
    });

    // non-work space with warning override, custom fields, and valid http url -> subject.url + action
    await notifyHelaEvent(
      db,
      {
        type: "ingest_failed",
        level: "warning",
        spaceId: "research",
        title: "research 空间：摄入重试告警",
        summary: "文档解析降级",
        content: "fallback parser used",
        url: "https://wiki.example.com/spaces/research/jobs/job-9",
        fields: [
          { label: "任务 ID", value: "job-9", mono: true },
          { label: "状态", value: "retrying\n\x1b[31mwarn", tone: "warning" },
        ],
        tags: ["ingest", "research", "#llmwiki", "tag,with,comma"],
      },
      { fetchImpl: fetchMock as unknown as typeof fetch, now: () => nowMs, env: {} },
    );
    const researchBody = parseLastBody(fetchMock);
    expect(researchBody.title).toBe("research 空间：摄入重试告警");
    expect(researchBody.level).toBe("warning");
    expect(researchBody.groupKey).toBe("llmwiki:research:ingest_failed");
    expect(researchBody.tags).toEqual(["llmwiki", "知识库", "research", "ingest", "tag with comma"]);
    expect(researchBody.meta).toEqual({
      version: 1,
      sender: { app: "llmwiki", module: "ingest", trigger: "event" },
      subject: {
        kind: "space",
        name: "研究笔记",
        id: "research",
        url: "https://wiki.example.com/spaces/research/jobs/job-9",
      },
      summary: "文档解析降级",
      eventType: "ingest_failed",
      occurredAt: "2026-12-24T10:00:00.000Z",
      fields: [
        { label: "空间", value: "research", mono: true },
        { label: "任务 ID", value: "job-9", mono: true },
        { label: "状态", value: "retrying [31mwarn", tone: "warning" },
      ],
      actions: [
        {
          label: "查看详情",
          url: "https://wiki.example.com/spaces/research/jobs/job-9",
          style: "primary",
        },
      ],
    });
  });

  it("enforces mute, redacted policy across title/content/meta, and redaction_terms across all fields", async () => {
    const fetchMock = vi.fn().mockImplementation(async () =>
      new Response(JSON.stringify({ id: "msg-policy" }), { status: 201 }),
    );
    const db = makeStore(
      {
        [CONFIG_HELA_NOTIFY_ENABLED]: "true",
        [CONFIG_HELA_NOTIFY_BASE_URL]: "http://hela.example.com",
        [CONFIG_HELA_NOTIFY_API_KEY]: "hela_sk_123",
      },
      {
        spaces: [
          makeSpace({ id: "silent-space", name: "Silent", notify_policy: "mute" }),
          makeSpace({
            id: "work",
            name: "Confidential Org Name",
            notify_policy: "redacted",
            redaction_terms: ["TopSecretTerm"],
          }),
          makeSpace({
            id: "full-space",
            name: "AlphaSecret Workspace",
            notify_policy: "full",
            redaction_terms: ["AlphaSecret", "BetaToken"],
          }),
        ],
      },
    );

    const nowMs = Date.parse("2026-12-24T11:00:00.000Z");

    // 1. mute policy suppresses notification completely
    const muted = await notifyHelaEvent(
      db,
      {
        type: "ingest_failed",
        spaceId: "silent-space",
        title: "should not send",
        content: "secret",
      },
      { fetchImpl: fetchMock as unknown as typeof fetch, now: () => nowMs, env: {} },
    );
    expect(muted).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();

    // 2. redacted policy strips ALL raw title/content/summary/fields/url/actions/tags and space.name
    const redactedOk = await notifyHelaEvent(
      db,
      {
        type: "ingest_failed",
        spaceId: "work",
        title: "[llmwiki] 摄入失败：confidential-roadmap.pdf",
        summary: "confidential-roadmap.pdf 解析失败",
        content: "详情包含 ConfidentialPayload 与 TopSecretTerm",
        url: "https://wiki.example.com/spaces/work/confidential-roadmap",
        fields: [
          { label: "来源", value: "confidential-roadmap.pdf" },
          { label: "错误", value: "ConfidentialPayload" },
        ],
        actions: [{ label: "打开 confidential-roadmap", url: "https://wiki.example.com/confidential" }],
        tags: ["confidential-tag"],
      },
      { fetchImpl: fetchMock as unknown as typeof fetch, now: () => nowMs, env: {} },
    );
    expect(redactedOk).toBe(true);
    const redactedBody = parseLastBody(fetchMock);
    const redactedSerialized = JSON.stringify(redactedBody);
    expect(redactedSerialized).not.toContain("confidential-roadmap");
    expect(redactedSerialized).not.toContain("ConfidentialPayload");
    expect(redactedSerialized).not.toContain("Confidential Org Name");
    expect(redactedSerialized).not.toContain("confidential-tag");
    expect(redactedSerialized).not.toContain("TopSecretTerm");
    expect(redactedBody.title).toBe("work 空间：摄入任务失败");
    expect(redactedBody.level).toBe("error");
    expect(redactedBody.source).toBe("llmwiki");
    expect(redactedBody.groupKey).toBe("llmwiki:work:ingest_failed");
    expect(redactedBody.tags).toEqual(["work", "llmwiki", "知识库"]);
    expect(redactedBody.meta).toEqual({
      version: 1,
      sender: { app: "llmwiki", module: "ingest", trigger: "event" },
      subject: { kind: "space", name: "work", id: "work" },
      summary: "空间 work 触发摄入任务失败（详情已按空间通知策略脱敏）",
      eventType: "ingest_failed",
      occurredAt: "2026-12-24T11:00:00.000Z",
      fields: [
        { label: "空间", value: "work", mono: true },
        { label: "事件", value: "ingest_failed", tone: "error", mono: true },
        { label: "通知策略", value: "redacted", tone: "muted", mono: true },
      ],
    });

    // 3. full policy with redaction_terms redacts title, content, meta.summary, meta.subject.name, meta.fields, actions, and drops leaking URLs/tags
    const fullOk = await notifyHelaEvent(
      db,
      {
        type: "server_error",
        spaceId: "full-space",
        title: "[llmwiki] AlphaSecret 同步失败",
        summary: "调用 AlphaSecret 使用 BetaToken 失败",
        content: "详细日志：AlphaSecret / BetaToken",
        url: "https://wiki.example.com/spaces/full-space/AlphaSecret",
        fields: [
          { label: "AlphaSecret 项目", value: "令牌 BetaToken 过期", tone: "error" },
          { label: "状态", value: "failed", mono: true },
        ],
        actions: [
          { label: "查看 AlphaSecret", url: "https://wiki.example.com/safe-page", style: "default" },
          { label: "危险链接", url: "https://wiki.example.com/BetaToken", style: "danger" },
          { label: "非法协议", url: "javascript:alert(1)", style: "default" },
        ],
        tags: ["AlphaSecret", "safe-tag"],
      },
      { fetchImpl: fetchMock as unknown as typeof fetch, now: () => nowMs, env: {} },
    );
    expect(fullOk).toBe(true);
    const fullBody = parseLastBody(fetchMock);
    const fullSerialized = JSON.stringify(fullBody);
    expect(fullSerialized).not.toContain("AlphaSecret");
    expect(fullSerialized).not.toContain("BetaToken");
    expect(fullSerialized).not.toContain("javascript:");
    expect(fullBody.title).toBe("full-space 空间：<REDACTED> 同步失败");
    expect(fullBody.content).toBe("详细日志：<REDACTED> / <REDACTED>");
    expect(fullBody.tags).toEqual(["llmwiki", "知识库", "full-space", "safe-tag"]);
    expect(fullBody.meta).toEqual({
      version: 1,
      sender: { app: "llmwiki", module: "server", trigger: "system" },
      subject: { kind: "space", name: "<REDACTED> Workspace", id: "full-space" },
      summary: "调用 <REDACTED> 使用 <REDACTED> 失败",
      eventType: "server_error",
      occurredAt: "2026-12-24T11:00:00.000Z",
      fields: [
        { label: "空间", value: "full-space", mono: true },
        { label: "<REDACTED> 项目", value: "令牌 <REDACTED> 过期", tone: "error" },
        { label: "状态", value: "failed", mono: true },
      ],
      actions: [
        { label: "查看 <REDACTED>", url: "https://wiki.example.com/safe-page", style: "default" },
      ],
    });
  });

  it("caps tags/fields/actions and filters invalid URLs to satisfy Hela limits", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ id: "msg-caps" }), { status: 201 }),
    );
    const db = makeStore({
      [CONFIG_HELA_NOTIFY_ENABLED]: "true",
      [CONFIG_HELA_NOTIFY_BASE_URL]: "http://hela.example.com",
      [CONFIG_HELA_NOTIFY_API_KEY]: "hela_sk_123",
    });

    await notifyHelaEvent(
      db,
      {
        type: "ingest_failed",
        title: "超长标题测试",
        content: "content",
        url: "ftp://invalid.example.com/file",
        tags: Array.from({ length: 15 }, (_, i) => `tag-${i}-${"x".repeat(40)}`),
        fields: Array.from({ length: 12 }, (_, i) => ({
          label: `字段${i}`,
          value: `值${i}`,
        })),
        actions: [
          { label: "A1", url: "https://wiki.example.com/1" },
          { label: "A2", url: "https://wiki.example.com/2" },
          { label: "A3", url: "https://wiki.example.com/3" },
          { label: "A4", url: "https://wiki.example.com/4" },
        ],
      },
      { fetchImpl: fetchMock as unknown as typeof fetch, env: {} },
    );

    const body = parseLastBody(fetchMock);
    const tags = body.tags as string[];
    const meta = body.meta as {
      subject: Record<string, unknown>;
      fields: Array<{ label: string; value: string }>;
      actions: Array<{ label: string; url: string }>;
    };
    expect(tags.length).toBeLessThanOrEqual(10);
    expect(tags.every((t) => [...t].length <= 32)).toBe(true);
    expect(meta.subject.url).toBeUndefined();
    expect(meta.fields).toHaveLength(8);
    expect(meta.actions).toHaveLength(3);
  });

  it("retries once on 5xx/429, does not retry on 401, and never throws on network error", async () => {
    const retryFetch = vi
      .fn()
      .mockResolvedValueOnce(new Response("bad gateway", { status: 502 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "msg-2" }), { status: 201 }));
    const db = makeStore({
      [CONFIG_HELA_NOTIFY_ENABLED]: "true",
      [CONFIG_HELA_NOTIFY_BASE_URL]: "http://hela.example.com",
      [CONFIG_HELA_NOTIFY_API_KEY]: "hela_sk_123",
      [CONFIG_HELA_NOTIFY_EVENTS]: "ingest_failed,server_error",
    });

    const retried = await notifyHelaEvent(
      db,
      { type: "server_error", title: "服务异常", content: "boom" },
      { fetchImpl: retryFetch as unknown as typeof fetch, retryDelayMs: 0, env: {} },
    );
    expect(retried).toBe(true);
    expect(retryFetch).toHaveBeenCalledTimes(2);

    const authFailFetch = vi.fn().mockResolvedValue(new Response("unauthorized", { status: 401 }));
    const authFail = await notifyHelaEvent(
      db,
      { type: "ingest_failed", title: "失败", content: "err" },
      { fetchImpl: authFailFetch as unknown as typeof fetch, retryDelayMs: 0, env: {} },
    );
    expect(authFail).toBe(false);
    expect(authFailFetch).toHaveBeenCalledTimes(1);

    const networkFailFetch = vi.fn().mockRejectedValue(new Error("ECONNREFUSED"));
    const netFail = await notifyHelaEvent(
      db,
      { type: "ingest_failed", title: "失败", content: "err" },
      { fetchImpl: networkFailFetch as unknown as typeof fetch, retryDelayMs: 0, env: {} },
    );
    expect(netFail).toBe(false);
    expect(networkFailFetch).toHaveBeenCalledTimes(2);
  });

  it("skips unsubscribed event types and sends v1 info test notification", async () => {
    const fetchMock = vi.fn().mockImplementation(async () =>
      new Response(JSON.stringify({ id: "msg-test" }), { status: 201 }),
    );
    const db = makeStore({
      [CONFIG_HELA_NOTIFY_ENABLED]: "true",
      [CONFIG_HELA_NOTIFY_BASE_URL]: "http://hela.example.com",
      [CONFIG_HELA_NOTIFY_API_KEY]: "hela_sk_123",
      [CONFIG_HELA_NOTIFY_EVENTS]: "ingest_failed",
    });

    const skipped = await notifyHelaEvent(
      db,
      { type: "server_error", title: "服务告警", content: "err" },
      { fetchImpl: fetchMock as unknown as typeof fetch, env: {} },
    );
    expect(skipped).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();

    const nowMs = Date.parse("2026-12-24T12:00:00.000Z");
    const testRes = await sendHelaTestNotification(
      makeStore(),
      { baseUrl: "http://draft.hela.example.com", apiKey: "draft-key" },
      {
        fetchImpl: fetchMock as unknown as typeof fetch,
        retryDelayMs: 0,
        now: () => nowMs,
        env: { LLMWIKI_PUBLIC_URL: "https://wiki.example.com" },
      },
    );
    expect(testRes.ok).toBe(true);
    expect(testRes.message_id).toBe("msg-test");
    expect(testRes.target).toBe("http://draft.hela.example.com");

    const testBody = parseLastBody(fetchMock);
    expect(testBody.title).toBe("通知连通性测试");
    expect(testBody.source).toBe("llmwiki");
    expect(testBody.level).toBe("info");
    expect(testBody.groupKey).toBe("llmwiki:global:notify_test");
    expect(testBody.tags).toEqual(["llmwiki", "知识库"]);
    expect(testBody.format).toBe("markdown");
    expect(testBody.meta).toEqual({
      version: 1,
      sender: { app: "llmwiki", module: "test", trigger: "manual" },
      subject: { kind: "general", name: "llmwiki", url: "https://wiki.example.com" },
      summary: "通知连通性测试（来源：none）",
      eventType: "notify_test",
      occurredAt: "2026-12-24T12:00:00.000Z",
      fields: [
        { label: "配置来源", value: "none", mono: true },
        { label: "启用状态", value: "disabled", tone: "muted", mono: true },
        { label: "订阅事件", value: "ingest_failed,server_error", mono: true },
      ],
      actions: [{ label: "打开 llmwiki", url: "https://wiki.example.com", style: "primary" }],
    });

    const missingCfg = await sendHelaTestNotification(makeStore(), {}, { env: {} });
    expect(missingCfg.ok).toBe(false);
  });
});
