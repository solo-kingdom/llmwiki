import type { Pool, PoolClient } from "pg";
import { describe, expect, it } from "vitest";
import { createStore } from "./db.js";
import { MIGRATIONS } from "./migrations.js";
import {
  SpaceConflictError,
  SpaceValidationError,
  spacesRepo,
  validateSpaceId,
} from "./spaces.js";

interface RecordedQuery {
  sql: string;
  args: unknown[];
}

function makeFakePool(
  responder?: (sql: string, args: unknown[]) => unknown[][],
): { pool: Pool; calls: RecordedQuery[] } {
  const calls: RecordedQuery[] = [];
  const run = async (sqlOrConfig: string | { text: string; values?: unknown[] }, rawArgs: unknown[] = []) => {
    const sql = typeof sqlOrConfig === "string" ? sqlOrConfig : sqlOrConfig.text;
    const args = typeof sqlOrConfig === "string" ? rawArgs : (sqlOrConfig.values ?? []);
    calls.push({ sql, args });
    const rawRows = responder ? responder(sql, args) : [];
    const rows = rawRows.map((row) => {
      if (Array.isArray(row) && typeof sqlOrConfig === "string") {
        const obj: Record<string, unknown> = {};
        row.forEach((v, idx) => {
          obj[`col_${idx}`] = v;
        });
        return obj;
      }
      return row;
    });
    return { rows, rowCount: rows.length };
  };
  const client = {
    query: run,
    release: () => undefined,
  } as unknown as PoolClient;
  const pool = {
    query: run,
    connect: async () => client,
    end: async () => undefined,
  } as unknown as Pool;
  return { pool, calls };
}

describe("Migration v14 multi-space schema", () => {
  it("defines spaces, space_mounts, composite unique constraints, and default backfill", () => {
    const v14 = MIGRATIONS.find((m) => m.version === 14);
    expect(v14).toBeDefined();
    const ddl = v14!.statements.join("\n");

    expect(ddl).toContain("CREATE TABLE IF NOT EXISTS spaces");
    expect(ddl).toContain("CREATE TABLE IF NOT EXISTS space_mounts");
    expect(ddl).toContain("CHECK (space_id <> target_space_id)");
    expect(ddl).toContain("INSERT INTO spaces");
    expect(ddl).toContain("'default'");
    expect(ddl).toContain("documents_space_relative_path_key UNIQUE (space_id, relative_path)");
    expect(ddl).toContain("archive_files_space_relative_path_key UNIQUE (space_id, relative_path)");
    expect(ddl).toContain("archive_files_space_folder_filename_key UNIQUE (space_id, folder_path, filename)");
    expect(ddl).toContain("source_blobs_space_sha256_key UNIQUE (space_id, sha256)");
    expect(ddl).toContain("PRIMARY KEY (space_id, path)");
    expect(ddl).toContain("PRIMARY KEY (space_id, cache_key)");
    expect(ddl).toContain("ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS scopes_json");
    expect(ddl).toContain("UPDATE api_keys SET legacy_wildcard = TRUE");
  });
});

describe("Migration v29 space_id ON DELETE CASCADE", () => {
  it("recreates space_id foreign keys with ON DELETE CASCADE on all 12 v14 tables", () => {
    const v29 = MIGRATIONS.find((m) => m.version === 29);
    expect(v29).toBeDefined();
    const ddl = v29!.statements.join("\n");

    const expectedTables = [
      "documents",
      "wiki_folders",
      "archive_folders",
      "archive_files",
      "source_blobs",
      "change_sets",
      "page_revisions",
      "ingest_jobs",
      "ingest_sessions",
      "ingest_reviews",
      "ingest_cache",
      "activity_logs",
    ];
    for (const table of expectedTables) {
      expect(ddl).toContain(`'${table}'`);
    }
    expect(ddl).toContain("pg_constraint");
    expect(ddl).toContain("contype = 'f'");
    expect(ddl).toContain("confrelid = 'spaces'::regclass");
    expect(ddl).toContain("FOREIGN KEY (space_id) REFERENCES spaces(id) ON DELETE CASCADE");
  });
});

describe("spacesRepo", () => {
  it("validates space IDs and blocks deleting default", async () => {
    expect(validateSpaceId("Work-1")).toBe("work-1");
    expect(() => validateSpaceId("all")).toThrow(SpaceValidationError);
    expect(() => validateSpaceId("*")).toThrow(SpaceValidationError);
    expect(() => validateSpaceId("bad_space")).toThrow(SpaceValidationError);

    const { pool } = makeFakePool();
    const repo = spacesRepo(pool);
    await expect(repo.deleteSpace("default")).rejects.toThrow(SpaceConflictError);
  });

  it("forbids self-mount and mounting private spaces, while allowing shared mounts", async () => {
    const { pool } = makeFakePool((sql) => {
      if (sql.includes("SELECT id FROM spaces WHERE id = $1")) {
        return [["work"]];
      }
      if (sql.includes("SELECT id, kind FROM spaces WHERE id = ANY")) {
        return [
          { id: "personal", kind: "private" },
          { id: "common", kind: "shared" },
        ];
      }
      if (sql.includes("SELECT space_id, target_space_id, mode, created_at")) {
        return [["work", "common", "readonly", "2026-12-01 00:00:00"]];
      }
      return [];
    });
    const repo = spacesRepo(pool);

    await expect(repo.setSpaceMounts("work", ["work"])).rejects.toThrow(SpaceValidationError);
    await expect(repo.setSpaceMounts("work", ["personal"])).rejects.toThrow(SpaceValidationError);

    const mounts = await repo.setSpaceMounts("work", ["common"]);
    expect(mounts).toHaveLength(1);
    expect(mounts[0]).toMatchObject({ space_id: "work", target_space_id: "common", mode: "readonly" });
  });
});

describe("createStore.forSpace & forSpaces isolation", () => {
  it("binds space_id on every scoped read/lookup and returns null on cross-space ID guess", async () => {
    const docId = "doc-in-personal";
    const { pool, calls } = makeFakePool((sql, args) => {
      if (sql.includes("FROM documents d WHERE d.id = $1 AND d.space_id = $2")) {
        // Only exists in personal, not in work
        return args[0] === docId && args[1] === "personal"
          ? [[docId, "u1", "secret.md", "Personal", "/", "wiki/secret.md", "wiki", "md", 10, 1, "ready", 0, "body", "[]", "", "", "", 1, "", "h", "", "[]", "", "", "", "page", "", "", "", "", "", "", "", "", "[]", "[]", "personal"]]
          : [];
      }
      return [];
    });

    const root = createStore(pool);
    const personal = root.forSpace!("personal");
    const work = root.forSpace!("work");

    expect(personal.spaceId).toBe("personal");
    expect(work.spaceId).toBe("work");

    expect(await personal.getDocument(docId)).not.toBeNull();
    expect(await work.getDocument(docId)).toBeNull();

    // Sub-store close() must not close the shared pool
    await work.close();

    await work.getArchiveFile("af-1");
    await work.findArchiveFileBySha256!("sha-1");
    await work.getSourceBlobBySHA("sha-1");
    await work.getIngestCacheEntry!("cache-1");
    await work.getChangeSet("cs-1");
    await work.getIngestJob("job-1");
    await work.getIngestSession("sess-1");
    await work.getIngestReview("rev-1");
    await work.buildKnowledgeGraph(20);

    const workCalls = calls.slice(2);
    expect(workCalls.every((c) => c.args.includes("work"))).toBe(true);
  });

  it("scopes MultiSpaceReadStore queries with ANY($spaceIds)", async () => {
    const { pool, calls } = makeFakePool();
    const root = createStore(pool);
    const multi = root.forSpaces!(["work", "common"]);
    expect(multi.spaceIds).toEqual(["work", "common"]);

    await multi.searchChunks("postgres", 10, "wiki");
    expect(calls.some((c) => c.sql.includes("d.space_id = ANY") && JSON.stringify(c.args).includes('["work","common"]'))).toBe(true);

    await multi.searchArchiveFiles("gateway");
    expect(calls.some((c) => c.sql.includes("space_id = ANY") && JSON.stringify(c.args).includes('["work","common"]'))).toBe(true);
  });
});
