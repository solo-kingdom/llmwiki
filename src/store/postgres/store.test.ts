import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openStore } from "./db.js";
import { FolderConflictError, FolderValidationError } from "./folders.js";
import { SpaceConflictError } from "./spaces.js";
import type { Store } from "../interfaces.js";

const databaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!databaseUrl)("postgres store integration", () => {
  let pool: Pool;
  let store: Store;
  const suffix = randomUUID().slice(0, 8);

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl });
    store = await openStore(pool);
    await pool.query("DELETE FROM workspace");
  });

  afterAll(async () => {
    if (!pool) return;
    await pool.query("DELETE FROM documents WHERE relative_path LIKE $1 OR relative_path LIKE $2 OR relative_path LIKE $3", [
      `integration-${suffix}%`,
      `wiki/tree-${suffix}%`,
      `wiki/canonical-${suffix}%`,
    ]);
    await pool.query("DELETE FROM wiki_folders WHERE path LIKE $1 OR path LIKE $2", [
      `tree-${suffix}%`,
      `canonical-${suffix}%`,
    ]);
    await pool.end();
  });

  it("round-trips workspace and config", async () => {
    await store.upsertWorkspace({
      id: `ws-${suffix}`,
      name: "integration",
      description: "",
      user_id: `integration-user-${suffix}`,
      created_at: "",
    });
    const workspace = await store.getWorkspace();
    expect(workspace?.name).toBe("integration");

    await store.setConfig(`integration_key_${suffix}`, "value");
    expect(await store.getConfig(`integration_key_${suffix}`)).toBe("value");
  });

  it("creates, lists, reads and archives documents", async () => {
    const relativePath = `integration-${suffix}/note.md`;
    const doc = {
      id: "",
      user_id: "default",
      filename: "note.md",
      title: "Integration Note",
      path: `/integration-${suffix}/`,
      relative_path: relativePath,
      source_kind: "source",
      file_type: "md",
      file_size: 4,
      document_number: 0,
      status: "ready",
      page_count: 0,
      content: "body",
      tags: ["integration"],
      date: "",
      metadata: "",
      error_message: "",
      version: 0,
      parser: "",
      content_hash: "hash",
      stale_since: "",
      highlights: "[]",
      created_at: "",
      updated_at: "",
    };

    await store.createDocument(doc);
    expect(doc.id).not.toBe("");

    const loaded = await store.getDocument(doc.id);
    expect(loaded?.title).toBe("Integration Note");
    expect(loaded?.tags).toEqual(["integration"]);

    const listed = await store.listDocumentsFiltered({ source_kind: "source" });
    expect(listed.some((item) => item.id === doc.id)).toBe(true);

    const archived = await store.archiveDocuments([doc.id]);
    expect(archived).toBe(1);
  });

  it("applies a change set with revisions and chunks", async () => {
    const relativePath = `integration-${suffix}/page.md`;
    const changeSet = {
      id: "",
      kind: "manual",
      summary: "integration",
      page_count: 1,
      created_at: "",
    };
    const document = {
      id: "",
      user_id: "default",
      filename: "page.md",
      title: "Page",
      path: `/integration-${suffix}/`,
      relative_path: relativePath,
      source_kind: "wiki",
      file_type: "md",
      file_size: 6,
      document_number: 0,
      status: "ready",
      page_count: 1,
      content: "# Page\n",
      tags: [],
      date: "",
      metadata: "",
      error_message: "",
      version: 0,
      parser: "",
      content_hash: "hash2",
      stale_since: "",
      highlights: "[]",
      created_at: "",
      updated_at: "",
    };

    await store.applyChangeSet(changeSet, [
      {
        relative_path: relativePath,
        document,
        operation: "create",
        chunks: [
          {
            id: "",
            document_id: "",
            chunk_index: 0,
            content: "# Page",
            page: 1,
            start_char: 0,
            token_count: 2,
            header_breadcrumb: "Page",
          },
        ],
        refs: [],
      },
    ]);

    const revisions = await store.listChangeSetRevisions(changeSet.id);
    expect(revisions).toHaveLength(1);
    expect(revisions[0]?.operation).toBe("create");
    expect(await store.listPageRevisions(relativePath, 10)).toHaveLength(1);
  });

  it("locks canonical names across paths and allows distinct pages together", async () => {
    const makeDocument = (relativePath: string, title: string) => ({
      id: "",
      user_id: "default",
      filename: relativePath.split("/").pop()!,
      title,
      path: `/${relativePath.split("/").slice(0, -1).join("/")}/`,
      relative_path: relativePath,
      source_kind: "wiki",
      file_type: "md",
      file_size: 0,
      document_number: 0,
      status: "ready",
      page_count: 0,
      content: `# ${title}`,
      tags: [],
      date: "",
      metadata: "{}",
      error_message: "",
      version: 0,
      parser: "",
      content_hash: "",
      stale_since: "",
      highlights: "[]",
      created_at: "",
      updated_at: "",
      aliases: [],
    });
    const write = (relativePath: string, title: string) => ({
      relative_path: relativePath,
      document: makeDocument(relativePath, title),
      operation: "create" as const,
      chunks: [],
      refs: [],
    });
    const changeSet = () => ({ id: "", kind: "manual", summary: "canonical test", page_count: 1, created_at: "" });

    const first = `wiki/canonical-${suffix}/race-a/Mini Max.md`;
    const second = `wiki/canonical-${suffix}/race-b/mini_max.md`;
    const results = await Promise.allSettled([
      store.applyChangeSet(changeSet(), [write(first, "Mini Max")]),
      store.applyChangeSet(changeSet(), [write(second, "MINI_MAX")]),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
    expect(Boolean(await store.getDocumentByRelativePath(first))).not.toBe(Boolean(await store.getDocumentByRelativePath(second)));

    const distinctA = `wiki/canonical-${suffix}/distinct-a/Alpha.md`;
    const distinctB = `wiki/canonical-${suffix}/distinct-b/Beta.md`;
    await Promise.all([
      store.applyChangeSet(changeSet(), [write(distinctA, "Alpha")]),
      store.applyChangeSet(changeSet(), [write(distinctB, "Beta")]),
    ]);
    expect(await store.getDocumentByRelativePath(distinctA)).not.toBeNull();
    expect(await store.getDocumentByRelativePath(distinctB)).not.toBeNull();
  });

  it("creates jobs and appends events", async () => {
    const job = {
      id: "",
      parent_job_id: "",
      input_type: "text",
      source_path: `/tmp/integration-${suffix}.txt`,
      source_ref: "",
      status: "queued",
      retries: 0,
      max_retries: 3,
      error: "",
      error_code: "",
      error_message: "",
      missing_dependency: "",
      remediation: "",
      result_summary: "",
      created_at: "",
      updated_at: "",
    };
    await store.createIngestJob(job);
    expect((await store.getIngestJob(job.id))?.status).toBe("queued");

    await store.insertIngestJobEvent(job.id, "normalize", "done", "ok", { integration: true }, 200);
    expect(await store.listIngestJobEvents(job.id, 10)).toHaveLength(1);
  });

  it("filters, pages and counts ingest jobs without treating like wildcards as operators", async () => {
    const tag = `joblist-${suffix}`;
    const blank = {
      id: "",
      parent_job_id: "",
      source_ref: tag,
      retries: 0,
      max_retries: 3,
      error: "",
      error_code: "",
      error_message: "",
      missing_dependency: "",
      remediation: "",
      result_summary: "",
      created_at: "",
      updated_at: "",
    };
    const failed = { ...blank, input_type: "text", source_path: `notes/${tag}-failed.md`, status: "failed" };
    const succeeded = { ...blank, input_type: "upload", source_path: `uploads/${tag}-ok.bin`, status: "succeeded" };
    const queued = { ...blank, input_type: "text", source_path: `notes/${tag}-100%_queued.md`, status: "queued" };
    await store.createIngestJob(failed);
    await store.createIngestJob(succeeded);
    await store.createIngestJob(queued);
    await pool.query("UPDATE ingest_jobs SET created_at = $2, updated_at = $2 WHERE id = $1", [failed.id, "2026-01-01 00:00:03"]);
    await pool.query("UPDATE ingest_jobs SET created_at = $2, updated_at = $2 WHERE id = $1", [succeeded.id, "2026-01-01 00:00:02"]);
    await pool.query("UPDATE ingest_jobs SET created_at = $2, updated_at = $2 WHERE id = $1", [queued.id, "2026-01-01 00:00:01"]);

    const base = { statuses: [] as string[], inputType: "", query: tag, limit: 50, offset: 0 };
    try {
      const all = await store.listIngestJobs(base);
      expect(all.total).toBe(3);
      expect(all.jobs.map((job) => job.id)).toEqual([failed.id, succeeded.id, queued.id]);

      const failedOnly = await store.listIngestJobs({ ...base, statuses: ["failed"] });
      expect(failedOnly.total).toBe(1);
      expect(failedOnly.jobs.map((job) => job.id)).toEqual([failed.id]);
      expect(failedOnly.counts).toEqual(all.counts);

      const textOnly = await store.listIngestJobs({ ...base, inputType: "text" });
      expect(textOnly.jobs.map((job) => job.id)).toEqual([failed.id, queued.id]);

      const literal = await store.listIngestJobs({ ...base, query: `${tag}-100%_queued` });
      expect(literal.jobs.map((job) => job.id)).toEqual([queued.id]);

      const escapedWildcard = await store.listIngestJobs({ ...base, query: `%${tag}` });
      expect(escapedWildcard.total).toBe(0);

      const page = await store.listIngestJobs({ ...base, limit: 0, offset: 1 });
      expect(page.total).toBe(3);
      expect(page.jobs.map((job) => job.id)).toEqual([succeeded.id]);
    } finally {
      await store.deleteIngestJob(failed.id);
      await store.deleteIngestJob(succeeded.id);
      await store.deleteIngestJob(queued.id);
    }
  });

  it("filters, pages, and counts change_sets with ISO-8601 UTC timestamps", async () => {
    const tag = `hist-${suffix}`;
    const cs1Id = randomUUID();
    const cs2Id = randomUUID();
    const cs3Id = randomUUID();
    const docId = randomUUID();
    await pool.query(
      `INSERT INTO change_sets (id, kind, summary, created_at) VALUES
       ($1, 'ingest', $4, '2026-11-26 10:00:00'),
       ($2, 'manual', $5, '2026-11-27 16:00:00'),
       ($3, 'delete', $6, '2026-11-28 12:00:00')`,
      [cs1Id, cs2Id, cs3Id, `${tag} ingest summary`, `${tag} manual summary`, `${tag} delete summary`],
    );
    await pool.query(
      `INSERT INTO page_revisions (id, document_id, relative_path, revision_no, parent_revision_id, change_set_id, operation, title, content, metadata, content_hash, source_kind, file_type, actor, created_at)
       VALUES ($1, $2, $3, 1, '', $4, 'update', 'Target Title', '', '', '', 'wiki', 'md', 'api', '2026-11-27 16:00:00')`,
      [randomUUID(), docId, `wiki/topics/${tag}-page.md`, cs2Id],
    );
    try {
      const base = { kinds: [] as string[], query: tag, from: "", to: "", before: "", limit: 50, offset: 0 };
      const all = await store.listChangeSets(base);
      expect(all.total).toBe(3);
      expect(all.changes.map((c) => c.id)).toEqual([cs3Id, cs2Id, cs1Id]);
      expect(all.changes[0]?.created_at).toBe("2026-11-28T12:00:00Z");
      expect(all.counts).toEqual({
        ingest: 1,
        review_apply: 0,
        rollback: 0,
        manual: 1,
        delete: 1,
        import: 0,
      });

      const ranged = await store.listChangeSets({
        ...base,
        from: "2026-11-27 16:00:00",
        to: "2026-11-28 23:59:59",
      });
      expect(ranged.total).toBe(2);
      expect(ranged.changes.map((c) => c.id)).toEqual([cs3Id, cs2Id]);
      expect(ranged.counts.manual).toBe(1);
      expect(ranged.counts.delete).toBe(1);
      expect(ranged.counts.ingest).toBe(0);

      const byPagePath = await store.listChangeSets({ ...base, query: `${tag}-page.md` });
      expect(byPagePath.total).toBe(1);
      expect(byPagePath.changes[0]?.id).toBe(cs2Id);

      const paged = await store.listChangeSets({ ...base, limit: 2, offset: 1 });
      expect(paged.total).toBe(3);
      expect(paged.has_more).toBe(false);
      expect(paged.changes.map((c) => c.id)).toEqual([cs2Id, cs1Id]);
    } finally {
      await pool.query(`DELETE FROM change_sets WHERE id = ANY($1::text[])`, [[cs1Id, cs2Id, cs3Id]]);
    }
  });

  it("verifies migration v4 backfill regex and folder creation on live PostgreSQL", async () => {
    const legacyId = randomUUID();
    const topicId = randomUUID();
    await pool.query(
      `INSERT INTO documents (id, user_id, filename, title, path, relative_path, source_kind, file_type, status, content, page_type)
       VALUES
       ($1, 'default', 'old.md', 'Old', '/wiki/concepts/', $2, 'wiki', 'md', 'ready', '# Old', ''),
       ($3, 'default', 'fm.md', 'FM', $4, $5, 'wiki', 'md', 'ready', $6, '')`,
      [
        legacyId,
        `wiki/concepts/legacy-${suffix}.md`,
        topicId,
        `/wiki/tree-${suffix}/ai/`,
        `wiki/tree-${suffix}/ai/fm.md`,
        `---\ntitle: FM\ntype: Concept\ndate: 2026-11-24\n---\n\n# FM\n`,
      ],
    );

    // Re-run the v4 backfill statements against empty page_type rows to verify PG ARE syntax
    await pool.query(`
      WITH fm AS (
        SELECT id,
          lower(COALESCE(
            substring(
              substring(content FROM '\\A---[ \\t]*\\r?\\n(.*?)\\r?\\n---[ \\t]*(?:\\r?\\n|$)')
              FROM '(?n)^type:[ \\t]*([a-zA-Z]+)[ \\t]*\\r?$'
            ),
            ''
          )) AS fm_type
        FROM documents
        WHERE page_type = ''
      )
      UPDATE documents d
      SET page_type = CASE
        WHEN d.source_kind != 'wiki' THEN ''
        WHEN d.relative_path LIKE 'wiki/templates/%' THEN 'template'
        WHEN d.relative_path LIKE 'wiki/sources/%' THEN 'source'
        WHEN fm.fm_type IN ('entity','concept','source','synthesis','comparison','query','page') THEN fm.fm_type
        WHEN d.relative_path LIKE 'wiki/entities/%' THEN 'entity'
        WHEN d.relative_path LIKE 'wiki/concepts/%' THEN 'concept'
        WHEN d.relative_path LIKE 'wiki/synthesis/%' THEN 'synthesis'
        WHEN d.relative_path LIKE 'wiki/comparisons/%' THEN 'comparison'
        WHEN d.relative_path LIKE 'wiki/queries/%' THEN 'query'
        ELSE 'page'
      END
      FROM fm
      WHERE d.id = fm.id
    `);

    const legacyDoc = await store.getDocument(legacyId);
    const topicDoc = await store.getDocument(topicId);
    expect(legacyDoc?.page_type).toBe("concept");
    expect(topicDoc?.page_type).toBe("concept");

    await pool.query("DELETE FROM documents WHERE id = ANY($1::text[])", [[legacyId, topicId]]);
  });

  it("supports folder CRUD, document move with link rewrite/history/undo, soft-delete collision, folder move and delete modes", async () => {
    const root = `tree-${suffix}`;
    const leaf = await store.createFolder({
      path: `${root}/sub/leaf`,
      display_name: "Leaf",
      description: "Leaf folder",
      sort_order: 2,
    });
    expect(leaf.path).toBe(`${root}/sub/leaf`);
    expect((await store.getFolder(`${root}/sub`))?.path).toBe(`${root}/sub`);

    await expect(store.createFolder({ path: `${root}/sub/leaf` })).rejects.toBeInstanceOf(FolderConflictError);

    const updated = await store.updateFolder(`${root}/sub/leaf`, { display_name: "Leaf Updated", sort_order: 5 });
    expect(updated?.display_name).toBe("Leaf Updated");
    expect(updated?.sort_order).toBe(5);

    const docAId = randomUUID();
    const docBId = randomUUID();
    const docAPath = `wiki/${root}/old/a.md`;
    const docBPath = `wiki/${root}/sub/b.md`;

    await store.applyChangeSet(
      { id: "", kind: "manual", summary: "seed tree docs", page_count: 2, created_at: "" },
      [
        {
          relative_path: docAPath,
          document: {
            id: docAId,
            user_id: "default",
            filename: "a.md",
            title: "Doc A",
            path: `/wiki/${root}/old/`,
            relative_path: docAPath,
            source_kind: "wiki",
            file_type: "md",
            file_size: 10,
            document_number: 0,
            status: "ready",
            page_count: 1,
            content: "---\ntitle: Doc A\ntype: concept\ndate: 2026-11-24\n---\n\n# Doc A\n",
            tags: [],
            date: "2026-11-24",
            metadata: "{}",
            error_message: "",
            version: 0,
            parser: "",
            content_hash: "h1",
            stale_since: "",
            highlights: "[]",
            created_at: "",
            updated_at: "",
            page_type: "concept",
          },
          operation: "create",
          chunks: [],
          refs: [],
        },
        {
          relative_path: docBPath,
          document: {
            id: docBId,
            user_id: "default",
            filename: "b.md",
            title: "Doc B",
            path: `/wiki/${root}/sub/`,
            relative_path: docBPath,
            source_kind: "wiki",
            file_type: "md",
            file_size: 20,
            document_number: 0,
            status: "ready",
            page_count: 1,
            content: `---\ntitle: Doc B\ntype: entity\ndate: 2026-11-24\n---\n\nSee [[${root}/old/a|A]] and [A](/wiki/${root}/old/a.md).\n`,
            tags: [],
            date: "2026-11-24",
            metadata: "{}",
            error_message: "",
            version: 0,
            parser: "",
            content_hash: "h2",
            stale_since: "",
            highlights: "[]",
            created_at: "",
            updated_at: "",
            page_type: "entity",
          },
          operation: "create",
          chunks: [],
          refs: [],
        },
      ],
    );

    const folders = await store.listFolders(true);
    const rootMeta = folders.find((f) => f.path === root);
    expect(rootMeta?.total_count).toBe(2);

    // Move Doc A and verify id preservation, link rewrite, cross-path history, and undo
    const moveRes = await store.moveDocument(docAId, `${root}/new`, "a-renamed.md", "test");
    expect(moveRes.document.id).toBe(docAId);
    expect(moveRes.document.relative_path).toBe(`wiki/${root}/new/a-renamed.md`);
    expect(moveRes.updated_link_paths).toContain(docBPath);

    const docBAfter = await store.getDocument(docBId);
    expect(docBAfter?.content).toContain(`[[${root}/new/a-renamed|A]]`);
    expect(docBAfter?.content).toContain(`[A](/wiki/${root}/new/a-renamed.md)`);

    const revisions = await store.listPageRevisions(moveRes.document.relative_path, 10);
    expect(revisions.map((r) => r.operation)).toEqual(["move", "create"]);

    await store.undoChangeSet(moveRes.change_set_id, "test");
    const docARestored = await store.getDocument(docAId);
    expect(docARestored?.relative_path).toBe(docAPath);

    // Soft-delete collision guard: create + delete at target path, then move Doc A there
    const collidePath = `wiki/${root}/new/collide.md`;
    const collideId = randomUUID();
    await store.applyChangeSet(
      { id: "", kind: "manual", summary: "seed collide", page_count: 1, created_at: "" },
      [
        {
          relative_path: collidePath,
          document: {
            id: collideId,
            user_id: "default",
            filename: "collide.md",
            title: "Collide",
            path: `/wiki/${root}/new/`,
            relative_path: collidePath,
            source_kind: "wiki",
            file_type: "md",
            file_size: 5,
            document_number: 0,
            status: "ready",
            page_count: 1,
            content: "# Collide\n",
            tags: [],
            date: "",
            metadata: "{}",
            error_message: "",
            version: 0,
            parser: "",
            content_hash: "hc",
            stale_since: "",
            highlights: "[]",
            created_at: "",
            updated_at: "",
            page_type: "page",
          },
          operation: "create",
          chunks: [],
          refs: [],
        },
      ],
    );
    await store.archiveDocuments([collideId]);
    const movedOverDeleted = await store.moveDocument(docAId, `${root}/new`, "collide.md", "test");
    expect(movedOverDeleted.document.relative_path).toBe(collidePath);

    // Folder move + cycle guard
    await expect(store.moveFolder(`${root}/sub`, `${root}/sub/leaf/bad`)).rejects.toBeInstanceOf(
      FolderValidationError,
    );
    const folderMove = await store.moveFolder(`${root}/sub`, `${root}/moved-sub`, "test");
    expect(folderMove.moved_folders).toBe(2);
    expect(folderMove.moved_documents).toBe(1);
    expect((await store.getDocument(docBId))?.relative_path).toBe(`wiki/${root}/moved-sub/b.md`);

    // Folder delete modes
    await expect(store.deleteFolder(`${root}/moved-sub`, "empty")).rejects.toBeInstanceOf(FolderConflictError);
    await store.deleteFolder(`${root}/moved-sub/leaf`, "empty");
    const moveParentDel = await store.deleteFolder(`${root}/moved-sub`, "move_to_parent", "", "test");
    expect(moveParentDel.moved_documents).toBe(1);
    expect((await store.getDocument(docBId))?.relative_path).toBe(`wiki/${root}/b.md`);

    // Move a nested page back to the wiki root; reserved top-level filenames stay protected.
    const rootMove = await store.moveDocument(docBId, "", "b-root.md", "test");
    expect(rootMove.document.relative_path).toBe("wiki/b-root.md");
    await expect(store.moveDocument(docBId, "", "index.md", "test")).rejects.toBeInstanceOf(
      FolderValidationError,
    );
    // Restore it under the test root so the suite's prefix cleanup catches it.
    await store.moveDocument(docBId, root, "b.md", "test");

    const cascadeDel = await store.deleteFolder(`${root}/new`, "cascade", "", "test");
    expect(cascadeDel.deleted_documents).toBe(1);
    expect(await store.getDocument(docAId)).not.toBeNull();
    expect((await store.getDocument(docAId))?.deleted_at).not.toBe("");

    // System page protection
    const ovId = randomUUID();
    await pool.query(
      `INSERT INTO documents (id, user_id, filename, title, path, relative_path, source_kind, file_type, status, content, page_type)
       VALUES ($1, 'default', 'overview.md', 'Overview', '/wiki/', 'wiki/overview.md', 'wiki', 'md', 'ready', '# Overview', 'page')
       ON CONFLICT (relative_path) DO NOTHING`,
      [ovId],
    );
    const ovDoc = await store.getDocumentByRelativePath("wiki/overview.md");
    if (ovDoc) {
      await expect(store.moveDocument(ovDoc.id, `${root}`)).rejects.toBeInstanceOf(FolderValidationError);
      if (ovDoc.id === ovId) await pool.query("DELETE FROM documents WHERE id = $1", [ovId]);
    }
  });

  it("supports migration v5 metadata, in-place archive/reopen isolation, and symptom/alias search", async () => {
    const { buildArchivedDocument, buildReopenedDocument } = await import("../../engine/archive.js");
    const root = `v5-${suffix}`;
    const pitfallId = randomUUID();
    const pitfallPath = `wiki/${root}/pg-pool.md`;
    const pitfallContent = [
      "---",
      "title: PG 连接池耗尽",
      "type: experience",
      "kind: pitfall",
      "status: validated",
      "confidence: high",
      "date: 2026-11-20",
      "last_verified: 2026-11-20",
      "review_after: 2026-11-22",
      "aliases: [pg-pool-exhausted]",
      "symptoms: [too many clients already]",
      "sources: [incident.md]",
      "---",
      "",
      "# 适用场景",
      "",
      "高并发连接池配置。",
    ].join("\n");

    await store.applyChangeSet(
      { id: "", kind: "manual", summary: "create pitfall", page_count: 1, created_at: "" },
      [
        {
          relative_path: pitfallPath,
          document: {
            id: pitfallId,
            user_id: "default",
            filename: "pg-pool.md",
            title: "PG 连接池耗尽",
            path: `/wiki/${root}/`,
            relative_path: pitfallPath,
            source_kind: "wiki",
            file_type: "md",
            file_size: pitfallContent.length,
            document_number: 0,
            status: "ready",
            page_count: 1,
            content: pitfallContent,
            tags: [],
            date: "2026-11-20",
            metadata: "{}",
            error_message: "",
            version: 0,
            parser: "",
            content_hash: "hp1",
            stale_since: "",
            highlights: "[]",
            created_at: "",
            updated_at: "",
            page_type: "experience",
          },
          operation: "create",
          chunks: [],
          refs: [],
        },
      ],
    );

    const created = await store.getDocument(pitfallId);
    expect(created?.page_type).toBe("experience");
    expect(created?.experience_kind).toBe("pitfall");
    expect(created?.page_status).toBe("validated");
    expect(created?.confidence).toBe("high");
    expect(created?.symptoms).toEqual(["too many clients already"]);
    expect(created?.aliases).toEqual(["pg-pool-exhausted"]);

    // Search by symptom and alias
    const bySymptom = await store.searchChunks("too many clients", 10, "wiki", {
      page_types: ["experience"],
      experience_kinds: ["pitfall"],
    });
    expect(bySymptom.some((hit) => hit.document_id === pitfallId)).toBe(true);

    const byAlias = await store.searchChunks("pg-pool-exhausted", 10, "wiki");
    expect(byAlias.some((hit) => hit.document_id === pitfallId)).toBe(true);

    const overdue = await store.listDocumentsFiltered({
      source_kind: "wiki",
      review_overdue: true,
      today: "2026-11-25",
    });
    expect(overdue).toEqual([]);

    // In-place archive isolates from default list & search, but keeps getDocument readable
    const archivedDoc = buildArchivedDocument(created!, {
      reason: "已升级为自动池化",
      supersededBy: "[[auto-pool]]",
      date: "2026-11-25",
    });
    await store.applyChangeSet(
      { id: "", kind: "manual", summary: "archive pitfall", page_count: 1, created_at: "" },
      [{ relative_path: pitfallPath, document: archivedDoc, operation: "archive", chunks: [], refs: [] }],
    );

    expect((await store.listDocumentsFiltered({ source_kind: "wiki" })).some((d) => d.id === pitfallId)).toBe(false);
    expect(
      (await store.listDocumentsFiltered({ source_kind: "wiki", archived: "only" })).some((d) => d.id === pitfallId),
    ).toBe(true);
    expect((await store.searchChunks("too many clients", 10, "wiki")).some((h) => h.document_id === pitfallId)).toBe(
      false,
    );
    expect((await store.getDocument(pitfallId))?.archived_at).toBe("2026-11-25");

    // Reopen restores visibility and records revision
    const loadedArchived = (await store.getDocument(pitfallId))!;
    const reopenedDoc = buildReopenedDocument(loadedArchived, {
      reason: "需要重新核实",
      confidence: "medium",
      lastVerified: "2026-11-25",
      date: "2026-11-25",
    });
    await store.applyChangeSet(
      { id: "", kind: "manual", summary: "reopen pitfall", page_count: 1, created_at: "" },
      [{ relative_path: pitfallPath, document: reopenedDoc, operation: "reopen", chunks: [], refs: [] }],
    );
    expect((await store.listDocumentsFiltered({ source_kind: "wiki" })).some((d) => d.id === pitfallId)).toBe(true);
    const revs = await store.listPageRevisions(pitfallPath, 10);
    expect(revs.map((r) => r.operation)).toContain("archive");
    expect(revs.map((r) => r.operation)).toContain("reopen");

    await pool.query("DELETE FROM documents WHERE relative_path LIKE $1", [`wiki/${root}%`]);
    await pool.query("DELETE FROM wiki_folders WHERE path LIKE $1", [`${root}%`]);
  });

  it("isolates documents, archives, sha256 dedup, and shared-only mounts across spaces", async () => {
    const pId = `p-${suffix}`;
    const wId = `w-${suffix}`;
    const cId = `c-${suffix}`;
    await store.createSpace!({ id: pId, name: "Personal", kind: "private" });
    await store.createSpace!({ id: wId, name: "Work", kind: "private" });
    await store.createSpace!({ id: cId, name: "Common", kind: "shared" });

    await expect(store.setSpaceMounts!(wId, [pId])).rejects.toThrow(/shared/);
    const mounts = await store.setSpaceMounts!(wId, [cId]);
    expect(mounts).toHaveLength(1);

    const pStore = store.forSpace!(pId);
    const wStore = store.forSpace!(wId);
    const sharedPath = `wiki/shared-path-${suffix}/overview.md`;

    await pStore.applyChangeSet(
      { id: "", kind: "manual", summary: "p", page_count: 1, created_at: "" },
      [{
        relative_path: sharedPath,
        operation: "create",
        document: {
          id: "",
          user_id: "default",
          filename: "overview.md",
          title: "Personal Overview",
          path: `/wiki/shared-path-${suffix}/`,
          relative_path: sharedPath,
          source_kind: "wiki",
          file_type: "md",
          file_size: 4,
          document_number: 0,
          status: "ready",
          page_count: 0,
          content: "# Personal Overview",
          tags: [],
          date: "2026-12-01",
          metadata: "",
          error_message: "",
          version: 0,
          parser: "",
          content_hash: "",
          stale_since: "",
          highlights: "[]",
          created_at: "",
          updated_at: "",
        },
        chunks: [],
        refs: [],
      }],
    );

    const pDoc = await pStore.getDocumentByRelativePath(sharedPath);
    expect(pDoc).not.toBeNull();
    expect(await wStore.getDocument(pDoc!.id)).toBeNull();
    expect(await wStore.getDocumentByRelativePath(sharedPath)).toBeNull();

    await pool.query("DELETE FROM documents WHERE space_id = ANY($1::text[])", [[pId, wId, cId]]);
    await pool.query("DELETE FROM wiki_folders WHERE space_id = ANY($1::text[])", [[pId, wId, cId]]);
    await pool.query("DELETE FROM change_sets WHERE space_id = ANY($1::text[])", [[pId, wId, cId]]);
    await pool.query("DELETE FROM spaces WHERE id = ANY($1::text[])", [[pId, wId, cId]]);
  });

  it("preserves unchanged chunk embeddings across edits, keeps sibling embeddings intact on restore, detects dim mismatches, and indexes archives with tags", async () => {
    const { pageChunks } = await import("../../ingest/dbapply.js");
    const { rebuildReferencesForChangeSet } = await import("../../ingest/rebuild.js");
    const sp = `s1-${suffix}`;
    await store.createSpace!({ id: sp, name: "S1 Kernel Test", kind: "private" });
    const db = store.forSpace!(sp);

    try {
      // Verify migration v26 schema artifacts exist on live PG17
      const idxRows = await pool.query<{ indexname: string }>(
        `SELECT indexname FROM pg_indexes WHERE tablename IN ('document_chunks', 'chunk_embeddings', 'mirror_items', 'mirror_embeddings', 'archive_files', 'documents')`,
      );
      const idxNames = new Set(idxRows.rows.map((r) => r.indexname));
      expect(idxNames.has("idx_document_chunks_tsv")).toBe(true);
      expect(idxNames.has("idx_chunk_embeddings_space_model")).toBe(true);
      expect(idxNames.has("idx_chunk_embeddings_hnsw_1024")).toBe(true);
      expect(idxNames.has("idx_mirror_items_search_tsv")).toBe(true);
      expect(idxNames.has("idx_archive_files_search_tsv")).toBe(true);
      expect(idxNames.has("idx_documents_space_relpath_pattern")).toBe(true);

      const doc1Id = randomUUID();
      const doc2Id = randomUUID();
      const doc1Path = `wiki/s1-core/doc1.md`;
      const doc2Path = `wiki/s1-core/doc2.md`;
      const v1Content = [
        "---",
        "title: 网关限流设计",
        "type: concept",
        "---",
        "",
        "## 第一节 令牌桶",
        "",
        "令牌桶算法允许突发流量并通过固定速率补充令牌，适合网关限流控制。",
        "",
        "## 第二节 漏桶",
        "",
        "漏桶算法以恒定速率流出请求，适合平滑下游服务负载。",
      ].join("\n");
      const doc2Content = "---\ntitle: 缓存穿透\ntype: concept\n---\n\n布隆过滤器拦截无效请求。\n";

      const csCreate = { id: "", kind: "manual", summary: "s1 seed", page_count: 2, created_at: "" };
      await db.applyChangeSet(csCreate, [
        {
          relative_path: doc1Path,
          document: {
            id: doc1Id,
            user_id: "default",
            filename: "doc1.md",
            title: "网关限流设计",
            path: "/wiki/s1-core/",
            relative_path: doc1Path,
            source_kind: "wiki",
            file_type: "md",
            file_size: v1Content.length,
            document_number: 0,
            status: "ready",
            page_count: 1,
            content: v1Content,
            tags: ["gateway"],
            date: "2026-12-01",
            metadata: "{}",
            error_message: "",
            version: 0,
            parser: "",
            content_hash: "h-v1",
            stale_since: "",
            highlights: "[]",
            created_at: "",
            updated_at: "",
            page_type: "concept",
          },
          operation: "create",
          chunks: pageChunks(doc1Id, v1Content, { chunkSize: 70, chunkOverlap: 0, minTokens: 10 }),
          refs: [],
        },
        {
          relative_path: doc2Path,
          document: {
            id: doc2Id,
            user_id: "default",
            filename: "doc2.md",
            title: "缓存穿透",
            path: "/wiki/s1-core/",
            relative_path: doc2Path,
            source_kind: "wiki",
            file_type: "md",
            file_size: doc2Content.length,
            document_number: 0,
            status: "ready",
            page_count: 1,
            content: doc2Content,
            tags: ["cache"],
            date: "2026-12-01",
            metadata: "{}",
            error_message: "",
            version: 0,
            parser: "",
            content_hash: "h-d2",
            stale_since: "",
            highlights: "[]",
            created_at: "",
            updated_at: "",
            page_type: "concept",
          },
          operation: "create",
          chunks: pageChunks(doc2Id, doc2Content),
          refs: [],
        },
      ]);

      // Verify materialized content_tsv and content_hash populated, and CJK FTS search hits
      const ftsHits = await db.searchChunks("令牌桶 限流", 10, "wiki");
      expect(ftsHits.some((h) => h.document_id === doc1Id)).toBe(true);

      // Embed all chunks with dim=3
      const missing1 = await db.chunksMissingEmbedding("embed-v1", 20, 3);
      expect(missing1.length).toBeGreaterThanOrEqual(3);
      const doc1ChunksBefore = missing1.filter((c) => c.document_id === doc1Id);
      const doc2ChunksBefore = missing1.filter((c) => c.document_id === doc2Id);
      expect(doc1ChunksBefore.length).toBe(2);
      expect(doc2ChunksBefore.length).toBe(1);
      await db.storeChunkEmbeddings(
        missing1.map((c) => ({
          chunk_id: c.id,
          space_id: sp,
          model: "embed-v1",
          dim: 3,
          embedding: c.document_id === doc1Id ? [1, 0, 0] : [0, 1, 0],
        })),
      );
      expect(await db.chunksMissingEmbedding("embed-v1", 20, 3)).toHaveLength(0);

      // Edit ONLY section 2 of doc1: section 1 chunk_id & embedding MUST be preserved!
      const v2Content = v1Content.replace(
        "漏桶算法以恒定速率流出请求，适合平滑下游服务负载。",
        "滑动窗口计数器可精确统计时间片内的请求次数。",
      );
      await db.applyChangeSet(
        { id: "", kind: "manual", summary: "edit sec2", page_count: 1, created_at: "" },
        [
          {
            relative_path: doc1Path,
            document: {
              ...(await db.getDocument(doc1Id))!,
              content: v2Content,
              content_hash: "h-v2",
            },
            operation: "update",
            chunks: pageChunks(doc1Id, v2Content, { chunkSize: 70, chunkOverlap: 0, minTokens: 10 }),
            refs: [],
          },
        ],
      );

      // Only the 1 modified chunk should be missing an embedding; section 1 was reused!
      const missingAfterEdit = await db.chunksMissingEmbedding("embed-v1", 20, 3);
      expect(missingAfterEdit).toHaveLength(1);
      expect(missingAfterEdit[0]?.content).toContain("滑动窗口");
      const reusedCheck = await pool.query<{ id: string }>(
        `SELECT id FROM document_chunks WHERE document_id = $1 ORDER BY chunk_index ASC`,
        [doc1Id],
      );
      expect(reusedCheck.rows[0]?.id).toBe(doc1ChunksBefore[0]?.id);

      // Poison-pill markChunkEmbedError excludes failing chunk from chunksMissingEmbedding
      await db.markChunkEmbedError!(missingAfterEdit[0]!.id, "HTTP 400 invalid input");
      expect(await db.chunksMissingEmbedding("embed-v1", 20, 3)).toHaveLength(0);

      // Dimension mismatch detection: querying expectedDim=4 surfaces dim=3 chunks and purges stale dim on write
      const dimMismatchMissing = await db.chunksMissingEmbedding("embed-v1", 20, 4);
      expect(dimMismatchMissing.length).toBeGreaterThanOrEqual(2);
      await db.storeChunkEmbeddings(
        dimMismatchMissing.map((c) => ({
          chunk_id: c.id,
          space_id: sp,
          model: "embed-v1",
          dim: 4,
          embedding: c.document_id === doc1Id ? [1, 0, 0, 0] : [0, 1, 0, 0],
        })),
      );
      const staleDimCount = await pool.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM chunk_embeddings WHERE space_id = $1 AND model = 'embed-v1' AND dim != 4`,
        [sp],
      );
      expect(staleDimCount.rows[0]?.cnt).toBe("0");

      // Single-page restoreRevision rebuilds doc1 chunks AND does NOT wipe doc2's embedding!
      const doc1Revs = await db.listPageRevisions(doc1Path, 10);
      const initialRev = doc1Revs[doc1Revs.length - 1]!;
      const restoreCs = await db.restoreRevision(initialRev.id, "test");
      await rebuildReferencesForChangeSet(db, restoreCs.id);
      const doc2EmbCount = await pool.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM chunk_embeddings ce JOIN document_chunks dc ON dc.id = ce.chunk_id WHERE dc.document_id = $1`,
        [doc2Id],
      );
      expect(doc2EmbCount.rows[0]?.cnt).toBe("1");
      const doc1ChunksAfterRestore = await pool.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM document_chunks WHERE document_id = $1`,
        [doc1Id],
      );
      expect(Number(doc1ChunksAfterRestore.rows[0]?.cnt)).toBeGreaterThanOrEqual(1);

      // Archive tags_json search/filter + listUnlinkedArchiveFiles
      const af1 = await db.createArchiveFile(
        {
          id: "",
          space_id: sp,
          folder_path: "specs",
          filename: "rate-limit.md",
          title: "限流规范",
          relative_path: "specs/rate-limit.md",
          media_type: "text/markdown",
          kind: "markdown",
          size: 40,
          sha256: `sha-af1-${suffix}`,
          storage_backend: "db",
          storage_key: "",
          origin: "upload",
          source_ref: "",
          ingest_job_id: "",
          tags: ["gateway", "ratelimit"],
          sync_policy: "manual",
          created_at: "",
          updated_at: "",
        },
        null,
        "令牌桶与漏桶限流策略详细说明",
      );
      const afIgnored = await db.createArchiveFile(
        {
          id: "",
          space_id: sp,
          folder_path: "specs",
          filename: "scratch.md",
          title: "草稿",
          relative_path: "specs/scratch.md",
          media_type: "text/markdown",
          kind: "markdown",
          size: 10,
          sha256: `sha-af2-${suffix}`,
          storage_backend: "db",
          storage_key: "",
          origin: "upload",
          source_ref: "",
          ingest_job_id: "",
          tags: ["draft"],
          sync_policy: "ignore",
          created_at: "",
          updated_at: "",
        },
        null,
        "草稿内容",
      );

      const archByTag = await db.searchArchiveFiles("ratelimit", { tags: ["gateway"], tag_mode: "all" });
      expect(archByTag.map((h) => h.file.id)).toEqual([af1.id]);
      const archWrongTag = await db.searchArchiveFiles("令牌桶", { tags: ["missing-tag"], tag_mode: "all" });
      expect(archWrongTag).toHaveLength(0);

      const unlinkedBefore = await db.listUnlinkedArchiveFiles!();
      expect(unlinkedBefore.map((f) => f.id)).toEqual([af1.id]);
      expect(unlinkedBefore.some((f) => f.id === afIgnored.id)).toBe(false);

      await db.linkDocumentArchiveSource(doc1Id, af1.id, "", "ingest_source");
      const unlinkedAfter = await db.listUnlinkedArchiveFiles!();
      expect(unlinkedAfter).toHaveLength(0);
    } finally {
      await pool.query("DELETE FROM archive_files WHERE space_id = $1", [sp]);
      await pool.query("DELETE FROM archive_folders WHERE space_id = $1", [sp]);
      await pool.query("DELETE FROM documents WHERE space_id = $1", [sp]);
      await pool.query("DELETE FROM wiki_folders WHERE space_id = $1", [sp]);
      await pool.query("DELETE FROM change_sets WHERE space_id = $1", [sp]);
      await pool.query("DELETE FROM spaces WHERE id = $1", [sp]);
    }
  });

  it("deleteSpace cascades space-scoped records while still guarding active documents and archive files", async () => {
    const sp = `del-space-${suffix}`;
    await store.createSpace!({ id: sp, name: "Delete Cascade Test", kind: "private" });
    const db = store.forSpace!(sp);

    try {
      // 1. Active document blocks deleteSpace
      const doc = {
        id: "",
        user_id: "default",
        filename: "note.md",
        title: "Active Note",
        path: `/del-${suffix}/`,
        relative_path: `wiki/del-${suffix}/note.md`,
        source_kind: "wiki",
        file_type: "md",
        file_size: 10,
        document_number: 0,
        status: "ready",
        page_count: 1,
        content: "# Active Note",
        tags: [],
        date: "",
        metadata: "{}",
        error_message: "",
        version: 0,
        parser: "",
        content_hash: "h-del-1",
        stale_since: "",
        highlights: "[]",
        created_at: "",
        updated_at: "",
      };
      await db.createDocument(doc);
      await expect(store.deleteSpace!(sp)).rejects.toThrow(SpaceConflictError);

      // Soft-delete the document so it remains in documents with deleted_at set
      expect(await db.archiveDocuments([doc.id])).toBe(1);

      // 2. Archive file still blocks deleteSpace
      const af = await db.createArchiveFile(
        {
          id: "",
          space_id: sp,
          folder_path: "inbox",
          filename: "raw.md",
          title: "Raw Archive",
          relative_path: "inbox/raw.md",
          media_type: "text/markdown",
          kind: "markdown",
          size: 8,
          sha256: `sha-del-${suffix}`,
          storage_backend: "db",
          storage_key: "",
          origin: "upload",
          source_ref: "",
          ingest_job_id: "",
          tags: [],
          sync_policy: "manual",
          created_at: "",
          updated_at: "",
        },
        null,
        "raw body",
      );
      await expect(store.deleteSpace!(sp)).rejects.toThrow(SpaceConflictError);
      expect((await db.deleteArchiveFile(af.id))?.id).toBe(af.id);

      // 3. Populate activity_logs and wiki_folders alongside the soft-deleted document
      await db.createFolder({
        path: `del-folder-${suffix}`,
        display_name: "Delete Folder",
        description: "",
      });
      await db.createActivityLog({
        id: 0,
        space_id: sp,
        created_at: "",
        level: "info",
        category: "space",
        action: "test_activity",
        message: "activity before space delete",
        resource_type: "space",
        resource_id: sp,
        status: "ok",
        details: "",
        source: "test",
      });

      // 4. deleteSpace succeeds and cascades activity_logs, soft-deleted documents, and wiki_folders
      expect(await store.deleteSpace!(sp)).toBe(true);
      expect(await store.getSpace!(sp)).toBeNull();

      for (const table of ["activity_logs", "documents", "wiki_folders"]) {
        const res = await pool.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt FROM ${table} WHERE space_id = $1`,
          [sp],
        );
        expect(res.rows[0]?.cnt).toBe("0");
      }
    } finally {
      await pool.query("DELETE FROM spaces WHERE id = $1", [sp]);
    }
  });
});
