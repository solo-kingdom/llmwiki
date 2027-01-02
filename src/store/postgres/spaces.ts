import type { Pool } from "pg";
import type { SpaceManagementStore, SpaceUpdatePatch } from "../interfaces.js";
import {
  DEFAULT_SPACE_ID,
  type ArchiveDefaultSyncPolicy,
  type IngestReviewMode,
  type Space,
  type SpaceKind,
  type SpaceMount,
  type SpaceNotifyPolicy,
  type SpaceStorageConfig,
  type SpaceVisibility,
} from "../types.js";
import { NOW_TEXT, asNumber, asString, asUtcTimestamp, exec, queryOne, queryRows, withTransaction } from "./sql.js";
import { bumpSpaceDataRevisionTx } from "./lint_snapshots.js";

const SPACE_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const RESERVED_SPACE_IDS = new Set(["all", "*"]);

export class SpaceValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SpaceValidationError";
  }
}

export class SpaceNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SpaceNotFoundError";
  }
}

export class SpaceConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SpaceConflictError";
  }
}

export function validateSpaceId(raw: string): string {
  const clean = raw.trim().toLowerCase();
  if (!clean || RESERVED_SPACE_IDS.has(clean) || !SPACE_ID_RE.test(clean)) {
    throw new SpaceValidationError(`invalid space id: "${raw}"`);
  }
  return clean;
}

function parseJsonObject<T extends object>(raw: string, fallback: T): T {
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as T;
    }
  } catch {
    // ignore malformed json
  }
  return fallback;
}

function parseJsonStringArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is string => typeof item === "string");
    }
  } catch {
    // ignore malformed json
  }
  return [];
}

function parseNullableStringArray(raw: string): string[] | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is string => typeof item === "string");
    }
  } catch {
    // ignore malformed json
  }
  return null;
}

const SPACE_SELECT = `
  id, name, description, kind, visibility, allow_public, owner_user_id,
  purpose, rules, prompts_step_appends, rules_supplement, structure_policy_mode,
  storage_config_json, redaction_terms_json, notify_policy, sort_order,
  archived_at, created_at, updated_at,
  open_auto_folder_domains_json, ingest_review_mode, archive_default_sync_policy,
  doc_language, mirror_enabled`;

function parseArchiveDefaultPolicyValue(raw: string): "" | ArchiveDefaultSyncPolicy {
  const clean = raw.trim().toLowerCase();
  if (clean === "auto" || clean === "manual" || clean === "ignore") return clean;
  return "";
}

function scanSpace(row: unknown[]): Space {
  const kindRaw = asString(row[3]);
  const visibilityRaw = asString(row[4]);
  const ownerUserId = row[6] == null || asString(row[6]).trim() === "" ? null : asString(row[6]);
  const notifyRaw = asString(row[14]);
  const reviewModeRaw = asString(row[20]).trim().toLowerCase();
  const ingestReviewMode: "" | IngestReviewMode =
    reviewModeRaw === "skip"
      ? "skip"
      : reviewModeRaw === "auto" || reviewModeRaw === "manual"
        ? "auto"
        : "";
  const archiveDefaultSyncPolicy = parseArchiveDefaultPolicyValue(asString(row[21]));
  const docLangRaw = asString(row[22]).trim().toLowerCase();
  const docLanguage = docLangRaw === "zh" || docLangRaw === "en" ? docLangRaw : "";
  return {
    id: asString(row[0]),
    name: asString(row[1]),
    description: asString(row[2]),
    kind: kindRaw === "shared" ? "shared" : "private",
    visibility: visibilityRaw === "public_readonly" ? "public_readonly" : "private",
    allow_public: Boolean(row[5]),
    owner_user_id: ownerUserId,
    purpose: asString(row[7]),
    rules: asString(row[8]),
    prompts_step_appends: asString(row[9]),
    rules_supplement: asString(row[10]),
    structure_policy_mode: asString(row[11]),
    open_auto_folder_domains: parseNullableStringArray(asString(row[19])),
    ingest_review_mode: ingestReviewMode,
    archive_default_sync_policy: archiveDefaultSyncPolicy,
    doc_language: docLanguage,
    mirror_enabled: Boolean(row[23]),
    storage_config: parseJsonObject<SpaceStorageConfig>(asString(row[12]), {}),
    redaction_terms: parseJsonStringArray(asString(row[13])),
    notify_policy: notifyRaw === "redacted" || notifyRaw === "mute" ? notifyRaw : "full",
    sort_order: asNumber(row[15]),
    archived_at: asUtcTimestamp(row[16]),
    created_at: asUtcTimestamp(row[17]),
    updated_at: asUtcTimestamp(row[18]),
  };
}

function scanMount(row: unknown[]): SpaceMount {
  return {
    space_id: asString(row[0]),
    target_space_id: asString(row[1]),
    mode: "readonly",
    created_at: asUtcTimestamp(row[3]),
  };
}

export function spacesRepo(pool: Pool): Required<SpaceManagementStore> {
  return {
    async listSpaces(includeArchived = false): Promise<Space[]> {
      const where = includeArchived ? "" : `WHERE COALESCE(archived_at, '') = ''`;
      const rows = await queryRows<unknown[]>(
        pool,
        `SELECT ${SPACE_SELECT} FROM spaces ${where} ORDER BY sort_order ASC, created_at ASC, id ASC`,
      );
      return rows.map(scanSpace);
    },

    async getSpace(id: string): Promise<Space | null> {
      const row = await queryOne<unknown[]>(
        pool,
        `SELECT ${SPACE_SELECT} FROM spaces WHERE id = $1`,
        [id],
      );
      return row ? scanSpace(row) : null;
    },

    async createSpace(input): Promise<Space> {
      const id = validateSpaceId(input.id);
      const name = input.name.trim();
      if (!name) throw new SpaceValidationError("space name is required");
      const kind: SpaceKind = input.kind === "shared" ? "shared" : "private";
      const visibility: SpaceVisibility = input.visibility === "public_readonly" ? "public_readonly" : "private";
      const notifyPolicy: SpaceNotifyPolicy =
        input.notify_policy === "redacted" || input.notify_policy === "mute" ? input.notify_policy : "full";
      const existing = await this.getSpace(id);
      if (existing) throw new SpaceConflictError(`space already exists: ${id}`);

      const openDomainsJson =
        input.open_auto_folder_domains === undefined || input.open_auto_folder_domains === null
          ? ""
          : JSON.stringify(input.open_auto_folder_domains);

      const row = await queryOne<unknown[]>(
        pool,
        `INSERT INTO spaces (
          id, name, description, kind, visibility, allow_public, owner_user_id,
          purpose, rules, prompts_step_appends, rules_supplement, structure_policy_mode,
          open_auto_folder_domains_json, ingest_review_mode, archive_default_sync_policy, doc_language,
          mirror_enabled,
          storage_config_json, redaction_terms_json, notify_policy, sort_order,
          created_at, updated_at
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7,
          $8, $9, $10, $11, $12,
          $13, $14, $15, $16,
          $17,
          $18, $19, $20, $21,
          ${NOW_TEXT}, ${NOW_TEXT}
        )
        RETURNING ${SPACE_SELECT}`,
        [
          id,
          name,
          input.description ?? "",
          kind,
          visibility,
          Boolean(input.allow_public),
          input.owner_user_id ?? null,
          input.purpose ?? "",
          input.rules ?? "",
          input.prompts_step_appends ?? "",
          input.rules_supplement ?? "",
          input.structure_policy_mode ?? "",
          openDomainsJson,
          input.ingest_review_mode ?? "",
          input.archive_default_sync_policy ?? "",
          input.doc_language ?? "",
          Boolean(input.mirror_enabled),
          JSON.stringify(input.storage_config ?? {}),
          JSON.stringify(input.redaction_terms ?? []),
          notifyPolicy,
          input.sort_order ?? 0,
        ],
      );
      if (!row) throw new Error("failed to create space");
      return scanSpace(row);
    },

    async updateSpace(id: string, patch: SpaceUpdatePatch): Promise<Space | null> {
      const existing = await this.getSpace(id);
      if (!existing) return null;
      const sets: string[] = [];
      const args: unknown[] = [];
      const push = (col: string, val: unknown) => {
        args.push(val);
        sets.push(`${col} = $${args.length}`);
      };

      if (patch.name !== undefined) {
        const clean = patch.name.trim();
        if (!clean) throw new SpaceValidationError("space name cannot be empty");
        push("name", clean);
      }
      if (patch.description !== undefined) push("description", patch.description);
      if (patch.visibility !== undefined) push("visibility", patch.visibility);
      if (patch.allow_public !== undefined) push("allow_public", Boolean(patch.allow_public));
      if (patch.purpose !== undefined) push("purpose", patch.purpose);
      if (patch.rules !== undefined) push("rules", patch.rules);
      if (patch.prompts_step_appends !== undefined) push("prompts_step_appends", patch.prompts_step_appends);
      if (patch.rules_supplement !== undefined) push("rules_supplement", patch.rules_supplement);
      if (patch.structure_policy_mode !== undefined) push("structure_policy_mode", patch.structure_policy_mode);
      if (patch.open_auto_folder_domains !== undefined) {
        push(
          "open_auto_folder_domains_json",
          patch.open_auto_folder_domains === null ? "" : JSON.stringify(patch.open_auto_folder_domains),
        );
      }
      if (patch.ingest_review_mode !== undefined) push("ingest_review_mode", patch.ingest_review_mode);
      if (patch.archive_default_sync_policy !== undefined) {
        push("archive_default_sync_policy", patch.archive_default_sync_policy);
      }
      if (patch.doc_language !== undefined) push("doc_language", patch.doc_language);
      if (patch.mirror_enabled !== undefined) push("mirror_enabled", Boolean(patch.mirror_enabled));
      if (patch.storage_config !== undefined) push("storage_config_json", JSON.stringify(patch.storage_config));
      if (patch.redaction_terms !== undefined) push("redaction_terms_json", JSON.stringify(patch.redaction_terms));
      if (patch.notify_policy !== undefined) push("notify_policy", patch.notify_policy);
      if (patch.sort_order !== undefined) push("sort_order", patch.sort_order);
      if (patch.archived_at !== undefined) push("archived_at", patch.archived_at);

      if (sets.length === 0) return existing;
      sets.push(`data_revision = COALESCE(data_revision, 0) + 1`);
      sets.push(`updated_at = ${NOW_TEXT}`);
      args.push(id);
      const row = await queryOne<unknown[]>(
        pool,
        `UPDATE spaces SET ${sets.join(", ")} WHERE id = $${args.length} RETURNING ${SPACE_SELECT}`,
        args,
      );
      return row ? scanSpace(row) : null;
    },

    async deleteSpace(id: string): Promise<boolean> {
      if (id === DEFAULT_SPACE_ID) {
        throw new SpaceConflictError("cannot delete default space");
      }
      const existing = await this.getSpace(id);
      if (!existing) return false;
      const docCount = await queryOne<[number]>(
        pool,
        `SELECT COUNT(*)::int FROM documents WHERE space_id = $1 AND COALESCE(deleted_at, '') = ''`,
        [id],
      );
      if ((docCount?.[0] ?? 0) > 0) {
        throw new SpaceConflictError(`space "${id}" still contains documents`);
      }
      const archiveCount = await queryOne<[number]>(
        pool,
        `SELECT COUNT(*)::int FROM archive_files WHERE space_id = $1`,
        [id],
      );
      if ((archiveCount?.[0] ?? 0) > 0) {
        throw new SpaceConflictError(`space "${id}" still contains archive files`);
      }
      const deleted = await exec(pool, `DELETE FROM spaces WHERE id = $1`, [id]);
      return deleted > 0;
    },

    async listSpaceMounts(spaceId: string): Promise<SpaceMount[]> {
      const rows = await queryRows<unknown[]>(
        pool,
        `SELECT space_id, target_space_id, mode, created_at
         FROM space_mounts
         WHERE space_id = $1
         ORDER BY created_at ASC, target_space_id ASC`,
        [spaceId],
      );
      return rows.map(scanMount);
    },

    async setSpaceMounts(spaceId: string, targetSpaceIds: string[]): Promise<SpaceMount[]> {
      const cleanTargets = [...new Set(targetSpaceIds.map((item) => item.trim()).filter(Boolean))];
      for (const target of cleanTargets) {
        if (target === spaceId) {
          throw new SpaceValidationError("space cannot mount itself");
        }
      }
      return withTransaction(pool, async (client) => {
        const ownerRes = await client.query<{ id: string }>(
          `SELECT id FROM spaces WHERE id = $1`,
          [spaceId],
        );
        if (ownerRes.rows.length === 0) {
          throw new SpaceNotFoundError(`space not found: ${spaceId}`);
        }
        if (cleanTargets.length > 0) {
          const targetRes = await client.query<{ id: string; kind: string }>(
            `SELECT id, kind FROM spaces WHERE id = ANY($1::text[])`,
            [cleanTargets],
          );
          const byId = new Map(targetRes.rows.map((r) => [r.id, r.kind]));
          for (const target of cleanTargets) {
            const kind = byId.get(target);
            if (!kind) {
              throw new SpaceNotFoundError(`target space not found: ${target}`);
            }
            if (kind !== "shared") {
              throw new SpaceValidationError(`only shared spaces can be mounted: ${target}`);
            }
          }
        }
        await client.query(`DELETE FROM space_mounts WHERE space_id = $1`, [spaceId]);
        for (const target of cleanTargets) {
          await client.query(
            `INSERT INTO space_mounts (space_id, target_space_id, mode, created_at)
             VALUES ($1, $2, 'readonly', ${NOW_TEXT})`,
            [spaceId, target],
          );
        }
        await bumpSpaceDataRevisionTx(client, spaceId);
        const rows = await client.query<unknown[]>(
          `SELECT space_id, target_space_id, mode, created_at
           FROM space_mounts
           WHERE space_id = $1
           ORDER BY created_at ASC, target_space_id ASC`,
          [spaceId],
        );
        return rows.rows.map((row) =>
          scanMount(Array.isArray(row) ? row : Object.values(row as Record<string, unknown>)),
        );
      });
    },

    async listMountedSpaces(spaceId: string): Promise<Space[]> {
      const rows = await queryRows<unknown[]>(
        pool,
        `SELECT ${SPACE_SELECT.split(",").map((col) => `s.${col.trim()}`).join(", ")}
         FROM space_mounts m
         JOIN spaces s ON s.id = m.target_space_id
         WHERE m.space_id = $1
           AND s.kind = 'shared'
           AND COALESCE(s.archived_at, '') = ''
         ORDER BY s.sort_order ASC, s.created_at ASC, s.id ASC`,
        [spaceId],
      );
      return rows.map(scanSpace);
    },
  };
}
