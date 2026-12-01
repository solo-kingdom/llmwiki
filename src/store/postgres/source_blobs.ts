import { createHash, randomUUID } from "node:crypto";
import type { Pool } from "pg";
import type { SourceStore } from "../interfaces.js";
import { DEFAULT_SPACE_ID, type SourceBlob } from "../types.js";
import { asNumber, asString, asUtcTimestamp, exec, queryOne, queryRows } from "./sql.js";

function scanBlob(row: unknown[]): SourceBlob {
  return {
    id: asString(row[0]),
    space_id: asString(row[1]),
    document_id: asString(row[2]),
    filename: asString(row[3]),
    media_type: asString(row[4]),
    size: asNumber(row[5]),
    sha256: asString(row[6]),
    created_at: asUtcTimestamp(row[7]),
  };
}

export function sourceBlobsRepo(pool: Pool, spaceId = DEFAULT_SPACE_ID): SourceStore {
  return {
    async createSourceBlob(blob: SourceBlob, data: Uint8Array): Promise<void> {
      if (!blob) throw new Error("nil source blob");
      if (!blob.id) blob.id = randomUUID();
      const targetSpace = blob.space_id || spaceId;
      blob.space_id = targetSpace;
      const bytes = data ?? new Uint8Array();
      if (!blob.sha256) {
        blob.sha256 = createHash("sha256").update(bytes).digest("hex");
      }
      blob.size = bytes.length;

      const created = await queryOne<[string]>(
        pool,
        `INSERT INTO source_blobs (id, space_id, document_id, filename, media_type, size, sha256, bytes)
         VALUES ($1, $2, NULLIF($3, ''), $4, $5, $6, $7, $8)
         ON CONFLICT (space_id, sha256) DO NOTHING
         RETURNING created_at`,
        [
          blob.id,
          targetSpace,
          blob.document_id,
          blob.filename,
          blob.media_type,
          blob.size,
          blob.sha256,
          Buffer.from(bytes),
        ],
      );
      if (created) {
        blob.created_at = asUtcTimestamp(created[0]);
        return;
      }

      const existing = await queryOne(
        pool,
        `SELECT id, space_id, COALESCE(document_id,''), filename, media_type, size, sha256, created_at
         FROM source_blobs WHERE space_id = $1 AND sha256 = $2`,
        [targetSpace, blob.sha256],
      );
      if (!existing) throw new Error("fetch existing source blob: not found");
      Object.assign(blob, scanBlob(existing));
    },

    async getSourceBlob(id: string) {
      const row = await queryOne(
        pool,
        `SELECT id, space_id, COALESCE(document_id,''), filename, media_type, size, sha256, created_at, bytes
         FROM source_blobs WHERE id = $1 AND space_id = $2`,
        [id, spaceId],
      );
      if (!row) return null;
      return { blob: scanBlob(row), data: new Uint8Array(row[8] as Buffer) };
    },

    async getSourceBlobBySHA(sha: string) {
      const row = await queryOne(
        pool,
        `SELECT id, space_id, COALESCE(document_id,''), filename, media_type, size, sha256, created_at, bytes
         FROM source_blobs WHERE space_id = $1 AND sha256 = $2`,
        [spaceId, sha],
      );
      if (!row) return null;
      return { blob: scanBlob(row), data: new Uint8Array(row[8] as Buffer) };
    },

    async listSourceBlobs(): Promise<SourceBlob[]> {
      const rows = await queryRows(
        pool,
        `SELECT id, space_id, COALESCE(document_id,''), filename, media_type, size, sha256, created_at
         FROM source_blobs WHERE space_id = $1 ORDER BY created_at ASC, id ASC`,
        [spaceId],
      );
      return rows.map(scanBlob);
    },

    async deleteSourceBlob(id: string): Promise<void> {
      const affected = await exec(
        pool,
        "DELETE FROM source_blobs WHERE id = $1 AND space_id = $2",
        [id, spaceId],
      );
      if (affected === 0) throw new Error(`source blob not found: ${id}`);
    },
  };
}
