import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  archiveDocument,
  createFolder,
  createTextIngestJob,
  deleteFolder,
  dismissIngestJobsBatch,
  getArchiveFileText,
  getDashboard,
  getDocument,
  getSourceUrl,
  getWikiTree,
  listDocuments,
  listHistory,
  listIngestJobs,
  moveDocument,
  moveFolder,
  patchDocumentContent,
  patchIngestSessionMessage,
  reopenDocument,
  revealApiKey,
  searchArchiveFiles,
  searchDocuments,
  searchUnified,
  setActiveSpaceId,
  setUnauthorizedHandler,
  streamIngestSessionMessage,
  streamRetryIngestSessionMessage,
  updateApiKey,
  updateDocumentContent,
  updateDocumentMetadata,
} from "./api";

function mockFetch(body: unknown, ok = true, status = 200) {
  const fetchMock = vi.fn(async () => ({
    ok,
    status,
    statusText: ok ? "OK" : "Bad Request",
    json: async () => body,
  }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  setActiveSpaceId("");
  setUnauthorizedHandler(null);
  vi.unstubAllGlobals();
});

describe("api client", () => {
  it("builds document list filters as query params", async () => {
    const fetchMock = mockFetch([]);
    await listDocuments({ source_kind: "wiki", types: ["entity", "concept"], exclude_hidden: true });
    const [url] = fetchMock.mock.calls[0] as unknown as [string];
    expect(url).toBe("/api/v1/documents?source_kind=wiki&types=entity&types=concept&exclude_hidden=true");
  });

  it("encodes document ids", async () => {
    const fetchMock = mockFetch({ id: "a/b" });
    await getDocument("a/b");
    const [url] = fetchMock.mock.calls[0] as unknown as [string];
    expect(url).toBe("/api/v1/documents/a%2Fb");
  });

  it("sends search mode and types", async () => {
    const fetchMock = mockFetch({ query: "x", mode: "hybrid", results: [] });
    await searchDocuments("x", 5, ["entity"], "keyword");
    const [url] = fetchMock.mock.calls[0] as unknown as [string];
    expect(url).toBe("/api/v1/search?q=x&limit=5&types=entity&mode=keyword");
  });

  it("posts text ingestion as JSON", async () => {
    const fetchMock = mockFetch({ job: { id: "job-1" } });
    await createTextIngestJob({ content: "hello", title: "T" });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/v1/ingest/jobs/text");
    expect(init.method).toBe("POST");
    expect(init.body).toBe(JSON.stringify({ content: "hello", title: "T" }));
    expect(new Headers(init.headers).get("Content-Type")).toBe("application/json");
  });

  it("builds ingest job list filters as query params", async () => {
    const fetchMock = mockFetch({
      jobs: [],
      total: 0,
      counts: { queued: 0, running: 0, succeeded: 0, failed: 0, cancelled: 0 },
    });
    await listIngestJobs({ status: "failed", inputType: "text", q: "a b", limit: 50, offset: 50 });
    const [url] = fetchMock.mock.calls[0] as unknown as [string];
    expect(url).toBe("/api/v1/ingest/jobs?limit=50&offset=50&status=failed&input_type=text&q=a+b");
  });

  it("surfaces server error messages", async () => {
    mockFetch({ error: "document not found" }, false, 404);
    await expect(getDocument("missing")).rejects.toThrow("document not found");
  });

  it("calls tree, folder CRUD, and document move endpoints", async () => {
    const fetchMock = mockFetch({ folders: [], documents: [] });
    await getWikiTree({ exclude_hidden: true, types: ["concept"] });
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe("/api/v1/tree?types=concept");

    await createFolder({ path: "AI工程/Agent", display_name: "Agent" });
    expect((fetchMock.mock.calls[1] as unknown as [string])[0]).toBe("/api/v1/folders");

    await moveFolder({ from_path: "a", to_path: "b" });
    expect((fetchMock.mock.calls[2] as unknown as [string])[0]).toBe("/api/v1/folders/move");

    await deleteFolder({ path: "a", mode: "empty" });
    expect((fetchMock.mock.calls[3] as unknown as [string])[0]).toBe("/api/v1/folders?path=a&mode=empty");

    await moveDocument("doc-1", { target_folder: "b" });
    expect((fetchMock.mock.calls[4] as unknown as [string])[0]).toBe("/api/v1/documents/doc-1/move");
  });

  it("calls archive, reopen, and archived filter params", async () => {
    const fetchMock = mockFetch({ id: "doc-1" });
    await getWikiTree({ archived: "include", review_overdue: true });
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe(
      "/api/v1/tree?archived=include&review_overdue=true",
    );

    await searchDocuments("panic", 5, ["experience"], "hybrid", {
      archived: "only",
      kinds: ["pitfall"],
    });
    expect((fetchMock.mock.calls[1] as unknown as [string])[0]).toBe(
      "/api/v1/search?q=panic&limit=5&types=experience&mode=hybrid&archived=only&kinds=pitfall",
    );

    await archiveDocument("doc-1", { reason: "已由新方案替代" });
    expect((fetchMock.mock.calls[2] as unknown as [string])[0]).toBe("/api/v1/documents/doc-1/archive");

    await reopenDocument("doc-1", { reason: "重新启用" });
    expect((fetchMock.mock.calls[3] as unknown as [string])[0]).toBe("/api/v1/documents/doc-1/reopen");
  });

  it("calls archive search endpoint with query, kind, and limit", async () => {
    const fetchMock = mockFetch({ query: "rag", results: [] });
    await searchArchiveFiles({ q: "rag", kind: "markdown", limit: 15 });
    const [url] = fetchMock.mock.calls[0] as unknown as [string];
    expect(url).toBe("/api/v1/archives/search?q=rag&kind=markdown&limit=15");
  });

  it("builds timeline history filters and paging as query params", async () => {
    const fetchMock = mockFetch({
      changes: [],
      total: 0,
      limit: 20,
      offset: 20,
      has_more: false,
      counts: { ingest: 0, review_apply: 0, rollback: 0, manual: 0, delete: 0, import: 0 },
    });
    await listHistory({
      limit: 20,
      offset: 20,
      kind: "ingest",
      from: "2026-11-27T16:00:00.000Z",
      to: "2026-11-28T15:59:59.000Z",
      q: "wiki/ai",
    });
    const [url] = fetchMock.mock.calls[0] as unknown as [string];
    expect(url).toBe(
      "/api/v1/history?limit=20&offset=20&kind=ingest&from=2026-11-27T16%3A00%3A00.000Z&to=2026-11-28T15%3A59%3A59.000Z&q=wiki%2Fai",
    );
  });

  it("posts to reveal an API key by encoded id", async () => {
    const fetchMock = mockFetch({ id: "k/1", key: "llmwiki_sk_123" });
    await revealApiKey("k/1");
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/v1/api-keys/k%2F1/reveal");
    expect(init.method).toBe("POST");
  });

  it("patches an API key's space scopes by encoded id", async () => {
    const fetchMock = mockFetch({ id: "k/1", name: "updated", prefix: "llmwiki_sk_123" });
    await updateApiKey("k/1", {
      name: "updated",
      default_space_id: "work",
      scopes: { spaces: { work: "rw", common: "r" }, allow_promote: true },
      legacy_wildcard: false,
    });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/v1/api-keys/k%2F1");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(String(init.body))).toEqual({
      name: "updated",
      default_space_id: "work",
      scopes: { spaces: { work: "rw", common: "r" }, allow_promote: true },
      legacy_wildcard: false,
    });
  });

  it("sends active space header, credentials, and 401 handling on streamIngestSessionMessage", async () => {
    setActiveSpaceId("work");
    const unauthorized = vi.fn();
    setUnauthorizedHandler(unauthorized);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.close();
      },
    });
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      statusText: "OK",
      body: stream,
    }));
    vi.stubGlobal("fetch", fetchMock);

    await streamIngestSessionMessage("sess-1", "hello", () => undefined);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/v1/ingest/sessions/sess-1/messages?stream=1");
    expect(init.credentials).toBe("include");
    const headers = new Headers(init.headers);
    expect(headers.get("X-LLMWiki-Space")).toBe("work");
    expect(headers.get("Content-Type")).toBe("application/json");
    expect(headers.get("Accept")).toBe("text/event-stream");

    const fetch401 = vi.fn(async () => ({
      ok: false,
      status: 401,
      statusText: "Unauthorized",
      json: async () => ({ error: "unauthorized" }),
    }));
    vi.stubGlobal("fetch", fetch401);
    await expect(streamIngestSessionMessage("sess-1", "hello", () => undefined)).rejects.toThrow("unauthorized");
    expect(unauthorized).toHaveBeenCalledTimes(1);
  });

  it("sends active space header, credentials, and 401 handling on streamRetryIngestSessionMessage", async () => {
    setActiveSpaceId("work");
    const unauthorized = vi.fn();
    setUnauthorizedHandler(unauthorized);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.close();
      },
    });
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      statusText: "OK",
      body: stream,
    }));
    vi.stubGlobal("fetch", fetchMock);

    await streamRetryIngestSessionMessage("sess-1", "msg-1", () => undefined);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/v1/ingest/sessions/sess-1/messages/msg-1/retry?stream=1");
    expect(init.credentials).toBe("include");
    const headers = new Headers(init.headers);
    expect(headers.get("X-LLMWiki-Space")).toBe("work");
    expect(headers.get("Accept")).toBe("text/event-stream");

    const fetch401 = vi.fn(async () => ({
      ok: false,
      status: 401,
      statusText: "Unauthorized",
      json: async () => ({ error: "unauthorized" }),
    }));
    vi.stubGlobal("fetch", fetch401);
    await expect(streamRetryIngestSessionMessage("sess-1", "msg-1", () => undefined)).rejects.toThrow("unauthorized");
    expect(unauthorized).toHaveBeenCalledTimes(1);
  });

  it("preserves X-LLMWiki-Space when init.headers is provided", async () => {
    setActiveSpaceId("work");
    const fetchMock = mockFetch({ message: { id: "msg-1" } });
    await patchIngestSessionMessage("sess-1", "msg-1", { exclude_from_archive: true });
    const [, patchInit] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(new Headers(patchInit.headers).get("X-LLMWiki-Space")).toBe("work");
    expect(new Headers(patchInit.headers).get("Content-Type")).toBe("application/json");

    await getDashboard({ spaceId: "other" });
    const [, dashInit] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect(dashInit.credentials).toBe("include");
    expect(new Headers(dashInit.headers).get("X-LLMWiki-Space")).toBe("other");
  });

  it("includes active space query param in getSourceUrl when set", () => {
    expect(getSourceUrl("job/1")).toBe("/api/v1/ingest/jobs/job%2F1/source");
    setActiveSpaceId("work");
    expect(getSourceUrl("job/1")).toBe("/api/v1/ingest/jobs/job%2F1/source?space=work");
  });

  it("sends credentials and triggers 401 handler on getArchiveFileText", async () => {
    setActiveSpaceId("work");
    const unauthorized = vi.fn();
    setUnauthorizedHandler(unauthorized);
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      statusText: "OK",
      text: async () => "file content",
    }));
    vi.stubGlobal("fetch", fetchMock);

    const text = await getArchiveFileText("file/1");
    expect(text).toBe("file content");
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/v1/archives/files/file%2F1/raw?space=work");
    expect(init.credentials).toBe("include");

    const fetch401 = vi.fn(async () => ({
      ok: false,
      status: 401,
      statusText: "Unauthorized",
    }));
    vi.stubGlobal("fetch", fetch401);
    await expect(getArchiveFileText("file/1")).rejects.toThrow("Unauthorized");
    expect(unauthorized).toHaveBeenCalledTimes(1);
  });

  it("encodes searchUnified params across scope, mode, match, sort, spaces, and pagination", async () => {
    const fetchMock = mockFetch({ query: "rag", results: [], unified_results: [], has_more: false });
    await searchUnified({
      q: "rag",
      scope: "all",
      mode: "hybrid",
      match: "phrase",
      sort: "updated_desc",
      spaces: ["work", "shared"],
      include_mounts: false,
      types: ["concept"],
      archived: "include",
      limit: 20,
      offset: 20,
    });
    const [url] = fetchMock.mock.calls[0] as unknown as [string];
    expect(url).toBe(
      "/api/v1/search?q=rag&scope=all&mode=hybrid&match=phrase&sort=updated_desc&spaces=work%2Cshared&include_mounts=false&types=concept&archived=include&limit=20&offset=20",
    );
  });

  it("encodes view=unified for searchUnified and omits view when full or unset", async () => {
    const fetchMock = mockFetch({ query: "rag", view: "unified", unified_results: [], unified_has_more: false });
    await searchUnified({ q: "rag", scope: "all", view: "unified", limit: 20, offset: 0 });
    await searchUnified({ q: "rag", scope: "all", view: "full", limit: 20, offset: 20 });
    await searchUnified({ q: "rag", scope: "all", limit: 20 });
    const [unifiedUrl] = fetchMock.mock.calls[0] as unknown as [string];
    const [fullUrl] = fetchMock.mock.calls[1] as unknown as [string];
    const [unsetUrl] = fetchMock.mock.calls[2] as unknown as [string];
    expect(unifiedUrl).toBe("/api/v1/search?q=rag&scope=all&view=unified&limit=20");
    expect(fullUrl).toBe("/api/v1/search?q=rag&scope=all&limit=20&offset=20");
    expect(unsetUrl).toBe("/api/v1/search?q=rag&scope=all&limit=20");
  });

  it("sends PUT/PATCH document content with optimistic lock and surfaces 409 ApiError details", async () => {
    const fetchMock = mockFetch({ id: "doc-1", version: 3 });
    await updateDocumentContent("doc-1", "# Body", { expected_version: 2 });
    const [putUrl, putInit] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(putUrl).toBe("/api/v1/documents/doc-1/content");
    expect(putInit.method).toBe("PUT");
    expect(JSON.parse(String(putInit.body))).toEqual({ content: "# Body", expected_version: 2 });

    await patchDocumentContent("doc-1", {
      edits: [{ op: "append_section", heading: "Notes", text: "Hello", create_if_missing: true }],
    });
    const [patchUrl, patchInit] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect(patchUrl).toBe("/api/v1/documents/doc-1/content");
    expect(patchInit.method).toBe("PATCH");

    await updateDocumentMetadata("doc-1", {
      tags: ["search"],
      confidence: "high",
      page_status: "validated",
      last_verified: "2026-12-12",
      review_after: "2027-06-12",
      aliases: ["RAG"],
    });
    const [, metaInit] = fetchMock.mock.calls[2] as unknown as [string, RequestInit];
    expect(JSON.parse(String(metaInit.body))).toEqual({
      tags: ["search"],
      confidence: "high",
      page_status: "validated",
      last_verified: "2026-12-12",
      review_after: "2027-06-12",
      aliases: ["RAG"],
    });

    mockFetch(
      { error: "document version conflict", code: "VERSION_CONFLICT", current_version: 5 },
      false,
      409,
    );
    await expect(updateDocumentContent("doc-1", "# Stale", { expected_version: 2 })).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof ApiError &&
        err.status === 409 &&
        err.code === "VERSION_CONFLICT" &&
        err.details?.current_version === 5,
    );
  });

  it("posts batch failed-job dismissal to /api/v1/ingest/jobs/dismiss", async () => {
    setActiveSpaceId("work");
    const fetchMock = mockFetch({ updated: 3, job_ids: ["j1", "j2", "j3"] });
    const res = await dismissIngestJobsBatch({ all_failed: true, status: "dismissed" });
    expect(res).toEqual({ updated: 3, job_ids: ["j1", "j2", "j3"] });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/v1/ingest/jobs/dismiss");
    expect(init.method).toBe("POST");
    expect(new Headers(init.headers).get("X-LLMWiki-Space")).toBe("work");
    expect(JSON.parse(String(init.body))).toEqual({ all_failed: true, status: "dismissed" });
  });

  it("requests /api/v1/dashboard with scope=all when scope is all", async () => {
    setActiveSpaceId("work");
    const fetchMock = mockFetch({ window_days: 7, summary: {}, page_types: {}, daily_activity: [], recent_created: [], recent_updated: [], recent_changes: [], recent_jobs: [], recent_archives: [], overdue_pages: [], folder_names: {} });
    await getDashboard({ limit: 8, days: 7, scope: "all" });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/v1/dashboard?limit=8&days=7&scope=all");
    expect(init.credentials).toBe("include");
  });
});
