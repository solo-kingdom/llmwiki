import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withReadTimeout } from "../../db/pool.js";
import { withAdvisoryPageLocks } from "../../ingest/lock.js";
import type { Store } from "../interfaces.js";
import { openStore } from "./db.js";

const databaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!databaseUrl)("postgres P0-P2 health architecture integration", () => {
  let pool: Pool;
  let store: Store;
  const suffix = randomUUID().slice(0, 8);
  const spaceId = `pg-p2-${suffix}`;

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl });
    store = await openStore(pool);
    await store.createSpace!({ id: spaceId, name: `P2 Test ${suffix}`, kind: "private" });
  });

  afterAll(async () => {
    if (!pool) return;
    await store.deleteSpace?.(spaceId).catch(() => undefined);
    await pool.end();
  });

  it("persists stale_since as NULL (not ''), bumps data_revision, and round-trips lint_snapshots", async () => {
    const scoped = store.forSpace!(spaceId);
    const revBefore = await scoped.getSpaceDataRevision!();

    const docId = randomUUID();
    await scoped.applyChangeSet(
      { id: randomUUID(), kind: "manual", summary: "pg-p2 create", page_count: 1, created_at: "" },
      [
        {
          relative_path: `wiki/ops/pg-${suffix}.md`,
          document: {
            id: docId,
            space_id: spaceId,
            user_id: "default",
            filename: `pg-${suffix}.md`,
            title: `PG Page ${suffix}`,
            path: "/wiki/ops/",
            relative_path: `wiki/ops/pg-${suffix}.md`,
            source_kind: "wiki",
            file_type: "md",
            file_size: 40,
            document_number: 0,
            status: "ready",
            page_count: 1,
            content: `---\ntitle: PG Page ${suffix}\ndate: 2026-12-01\ntype: concept\n---\n\n# PG Page ${suffix}\n`,
            tags: [],
            date: "2026-12-01",
            metadata: "{}",
            error_message: "",
            version: 0,
            parser: "md",
            content_hash: "h1",
            stale_since: "",
            highlights: "[]",
            created_at: "",
            updated_at: "",
          },
          operation: "create",
          chunks: [],
          refs: [],
          ref_entries: [
            { kind: "related", rawText: "[[future-doc]]", targetDocumentId: "", annotation: "", position: 0 },
          ],
          ref_entries_mode: "replace",
        },
      ],
    );

    const rawRow = await pool.query<{ stale_since: string | null }>(
      `SELECT stale_since FROM documents WHERE id = $1`,
      [docId],
    );
    expect(rawRow.rows[0]?.stale_since).toBeNull();
    expect(await scoped.findStalePages()).toHaveLength(0);

    const revAfter = await scoped.getSpaceDataRevision!();
    expect(revAfter).toBeGreaterThan(revBefore);

    const refMap = await scoped.listReferenceEntriesBySpace!();
    expect(refMap.get(docId)).toHaveLength(1);

    const snap = await scoped.saveLintSnapshot!({
      data_revision: revAfter,
      stats: { page_count: 1 },
      issues: [{ severity: "warning", code: "orphan_page", path: `wiki/ops/pg-${suffix}.md`, message: "orphan" }],
    });
    expect(snap.data_revision).toBe(revAfter);
    const loaded = await scoped.getLatestLintSnapshot!();
    expect(loaded?.id).toBe(snap.id);
  });

  it("supports advisory page locks and bounded read-only timeouts against real Postgres", async () => {
    const lockRes = await withAdvisoryPageLocks(pool, spaceId, ["wiki/ops/b.md", "wiki/ops/a.md"], async (client) => {
      const r = await client.query<{ ok: number }>("SELECT 1 AS ok");
      return r.rows[0]?.ok === 1 ? "locked" : "failed";
    });
    expect(lockRes).toBe("locked");

    const readRes = await withReadTimeout(pool, 5000, async (client) => {
      const r = await client.query<{ ok: number }>("SELECT 1 AS ok");
      return r.rows[0]?.ok;
    });
    expect(readRes).toBe(1);
  });
});
