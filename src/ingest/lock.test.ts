import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { IngestRunner, IngestStepInput, IngestStepResult } from "../harness/ingest_runner.js";
import type { Store } from "../store/interfaces.js";
import type { ChangeSet, Document, PageWrite } from "../store/types.js";
import { IngestCache } from "./cache.js";
import { PageLockManager, withPageLocks } from "./lock.js";
import { Pipeline } from "./pipeline.js";

const PAGE = "wiki/engineering/concurrency/shared-page.md";
const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempWorkspace(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "llmwiki-lock-"));
  tempDirs.push(dir);
  return dir;
}

/** In-memory store with the same read-then-commit shape as the PostgreSQL one. */
function fakeStore(docs: Map<string, Document>, changeSets: ChangeSet[], readDelayMs = 0): Store {
  return {
    getConfig: async () => "",
    getDocumentByRelativePath: async (relativePath: string) => {
      if (readDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, readDelayMs));
      return docs.get(relativePath) ?? null;
    },
    applyChangeSet: async (changeSet: ChangeSet, writes: PageWrite[]) => {
      changeSets.push({ ...changeSet, id: randomUUID() });
      for (const write of writes) {
        if (!write.document) continue;
        write.document.id ||= randomUUID();
        docs.set(write.document.relative_path, { ...write.document });
      }
    },
    listDocumentsFiltered: async () => [...docs.values()],
    listReferenceEntries: async () => [],
    replaceReferenceEntriesInTx: async () => undefined,
    replaceReferencesInTx: async () => undefined,
    listFolders: async () => [],
  } as unknown as Store;
}

/**
 * A model that answers the three prompts the ingest pipeline issues: analysis, generation
 * (one wiki page carrying the job's tag) and the whole-body merge (old body + new body).
 */
function fakeRunner(
  tag: string,
  hooks: { beforeGenerationEnds?: () => Promise<void> } = {},
): IngestRunner {
  const analysis = JSON.stringify({
    pages: [{
      path: PAGE,
      action: "create",
      type: "concept",
      title: "共享页",
      reuse_reason: "并发测试共享同一概念页",
    }],
  });
  const page = `---FILE: ${PAGE}
---
title: 共享页
type: concept
---
## 来自 ${tag}
${tag} 写入的内容
---END FILE---
`;
  const runTextTurn = async (
    input: Omit<IngestStepInput, "tools" | "toolLoopConfig">,
  ): Promise<IngestStepResult> => {
    const user = input.userPrompt;
    let answer = analysis;
    if (user.includes("请按 FILE 块格式生成 wiki 页面")) {
      await hooks.beforeGenerationEnds?.();
      answer = page;
    } else if (user.includes("合并以下 wiki 页面正文")) {
      const match = /## 旧正文\n\n([\s\S]*?)\n\n## 新正文\n\n([\s\S]*)$/.exec(user);
      const oldBody = match?.[1]?.trim() ?? "";
      const newBody = match?.[2]?.trim() ?? "";
      answer = [oldBody, newBody].filter(Boolean).join("\n\n");
    }
    return {
      text: answer,
      stopReason: "end_turn",
      truncated: false,
      maxTokensUsed: 16_384,
    };
  };
  return {
    model: "fake",
    runTextTurn,
    runStep: (input: IngestStepInput) => runTextTurn(input),
  };
}

async function runJob(
  workspace: string,
  store: Store,
  lockManager: PageLockManager,
  tag: string,
  beforeGenerationEnds: () => Promise<void>,
): Promise<void> {
  const pipeline = new Pipeline(workspace, store, fakeRunner(tag, { beforeGenerationEnds }), lockManager);
  pipeline.setToolLoopConfig({ maxRounds: 0, maxToolCallsPerRound: 0 });
  pipeline.setChangeSetMeta("ingest", `job-${tag}`, "", `${tag}.md`, "");
  await pipeline.ingestNormalized({
    kind: "text",
    canonicalPath: `${tag}.md`,
    sourceRef: "",
    content: new TextEncoder().encode(`源内容 ${tag}`),
  });
}

/** Releases both jobs from generation at once, so they race for the page on equal footing. */
function startGate(): () => Promise<void> {
  let arrivals = 0;
  let open: (() => void) | null = null;
  return async () => {
    arrivals += 1;
    if (arrivals >= 2) open?.();
    else await new Promise<void>((resolve) => {
      open = resolve;
    });
  };
}

describe("ingest page locks", () => {
  it("keeps both contributions when two jobs write the same page under a shared lock", async () => {
    const workspace = await tempWorkspace();
    const docs = new Map<string, Document>();
    const changeSets: ChangeSet[] = [];
    const store = fakeStore(docs, changeSets, 5);
    const gate = startGate();
    const shared = new PageLockManager();

    await Promise.all([
      runJob(workspace, store, shared, "A", gate),
      runJob(workspace, store, shared, "B", gate),
    ]);

    const content = docs.get(PAGE)?.content ?? "";
    expect(content).toContain("来自 A");
    expect(content).toContain("来自 B");
    expect(changeSets).toHaveLength(2);
  });

  it("reproduces the lost update when jobs do not share the lock manager", async () => {
    const workspace = await tempWorkspace();
    const docs = new Map<string, Document>();
    const changeSets: ChangeSet[] = [];
    const store = fakeStore(docs, changeSets, 5);
    const gate = startGate();

    await Promise.all([
      runJob(workspace, store, new PageLockManager(), "A", gate),
      runJob(workspace, store, new PageLockManager(), "B", gate),
    ]);

    const content = docs.get(PAGE)?.content ?? "";
    expect(content.includes("来自 A") && content.includes("来自 B")).toBe(false);
    expect(changeSets).toHaveLength(2);
  });

  it("runs non-conflicting LLM merges outside page locks so lock hold time stays minimal", async () => {
    const workspace = await tempWorkspace();
    const docs = new Map<string, Document>([
      [
        PAGE,
        {
          id: "doc-existing",
          user_id: "",
          filename: "shared-page.md",
          title: "共享页",
          path: "/wiki/engineering/concurrency/",
          relative_path: PAGE,
          source_kind: "wiki",
          file_type: "md",
          file_size: 64,
          document_number: 1,
          status: "ready",
          page_count: 0,
          content: "---\ntitle: 共享页\ntype: concept\n---\n## 既有内容\n初始事实\n",
          tags: [],
          date: "2026-12-01",
          metadata: "",
          error_message: "",
          version: 1,
          parser: "",
          content_hash: "seed-hash",
          stale_since: "",
          highlights: "[]",
          created_at: "",
          updated_at: "",
        },
      ],
    ]);
    const changeSets: ChangeSet[] = [];
    const store = fakeStore(docs, changeSets, 0);
    const lockMgr = new PageLockManager();
    const baseRunner = fakeRunner("SlowMerge");
    const slowMergeRunner: IngestRunner = {
      model: "fake",
      runTextTurn: async (input) => {
        if (input.userPrompt.includes("合并以下 wiki 页面正文")) {
          await new Promise((resolve) => setTimeout(resolve, 80));
        }
        const res = await baseRunner.runTextTurn(input);
        if (res.text.includes('"action":"create"')) {
          return { ...res, text: res.text.replace('"action":"create"', '"action":"update"') };
        }
        return res;
      },
      runStep: (input) => slowMergeRunner.runTextTurn(input),
    };

    const pipeline = new Pipeline(workspace, store, slowMergeRunner, lockMgr);
    pipeline.setToolLoopConfig({ maxRounds: 0, maxToolCallsPerRound: 0 });
    pipeline.setChangeSetMeta("ingest", "job-slow-merge", "", "slow.md", "");
    await pipeline.ingestNormalized({
      kind: "text",
      canonicalPath: "slow.md",
      sourceRef: "",
      content: new TextEncoder().encode("源内容 SlowMerge"),
    });

    const content = docs.get(PAGE)?.content ?? "";
    expect(content).toContain("既有内容");
    expect(content).toContain("来自 SlowMerge");
    const maxHoldMs = Math.max(...lockMgr.statsSnapshot().map((s) => s.holdMs));
    expect(maxHoldMs).toBeLessThan(60);
  });
});

describe("PageLockManager.lockAll", () => {
  it("lets jobs holding overlapping pages in opposite order finish without deadlock", async () => {
    const manager = new PageLockManager();
    const active = new Map<string, number>();
    const overlaps: string[] = [];
    const enter = (pages: string[]) => {
      for (const page of pages) {
        const count = active.get(page) ?? 0;
        if (count > 0) overlaps.push(page);
        active.set(page, count + 1);
      }
    };
    const leave = (pages: string[]) => {
      for (const page of pages) active.set(page, (active.get(page) ?? 1) - 1);
    };
    const pause = () => new Promise((resolve) => setTimeout(resolve, 5));
    const first = ["a.md", "b.md", "c.md"];
    const second = ["c.md", "b.md", "x.md"];

    await Promise.all([
      withPageLocks(manager, first, async () => {
        enter(first);
        await pause();
        leave(first);
      }),
      withPageLocks(manager, second, async () => {
        enter(second);
        await pause();
        leave(second);
      }),
      withPageLocks(manager, ["b.md", "a.md"], async () => {
        enter(["b.md", "a.md"]);
        leave(["b.md", "a.md"]);
      }),
    ]);

    expect(overlaps).toEqual([]);
    expect(manager.activeLocks()).toEqual([]);
  });

  it("releases on failure and tolerates duplicate paths", async () => {
    const manager = new PageLockManager();
    await expect(
      withPageLocks(manager, ["a.md", "A.md", "/a.md/"], async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(manager.activeLocks()).toEqual([]);
  });

  it("isolates locks across spaces while serializing within the same space", async () => {
    const manager = new PageLockManager();
    const personal = manager.forSpace("personal");
    const work = manager.forSpace("work");

    const releasePersonal = await personal.lock("wiki/overview.md");
    // Different space can acquire the same relative path immediately without waiting
    const releaseWork = await Promise.race([
      work.lock("wiki/overview.md"),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("cross-space lock blocked")), 50)),
    ]);

    let sameSpaceSecondAcquired = false;
    const secondWorkPromise = work.lock("wiki/overview.md").then((release) => {
      sameSpaceSecondAcquired = true;
      release();
    });
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(sameSpaceSecondAcquired).toBe(false);

    releaseWork();
    await secondWorkPromise;
    expect(sameSpaceSecondAcquired).toBe(true);

    releasePersonal();
    expect(manager.activeLocks()).toEqual([]);
  });
});

describe("IngestCache under concurrency", () => {
  it("keeps every entry when many jobs save at once", async () => {
    const cache = new IngestCache("");

    await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        cache.save(`key-${index}`, { source_name: `s${index}`, sha256: "x", written_files: [`wiki/p/${index}.md`] }),
      ),
    );

    const hits = await Promise.all(
      Array.from({ length: 20 }, (_, index) => cache.lookup(`key-${index}`, "x", [])),
    );
    expect(hits.filter(Boolean)).toHaveLength(20);
  });

  it("treats a failing DB cache lookup as a cache miss instead of failing the job", async () => {
    const db = {
      getIngestCacheEntry: async () => {
        throw new Error("db unavailable");
      },
    } as never;
    const cache = new IngestCache("", db);
    expect(await cache.lookup("missing", "x", [])).toBeNull();
  });
});
