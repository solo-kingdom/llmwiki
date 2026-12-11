import type { Context } from "hono";
import { record } from "../activity/index.js";
import { parseSpaceArchiveDefaultSyncPolicy } from "../archive/sync_policy.js";
import {
  CONFIG_WORKSPACE_PURPOSE,
  CONFIG_WORKSPACE_RULES,
  validateRulesSupplement,
} from "../ingest/prompts.js";
import {
  computeSpaceRuleFlags,
  loadSpaceRulesView,
  validateSpaceRuleText,
} from "../engine/space_rules.js";
import {
  normalizeOpenAutoFolderDomains,
  parseDocLanguage,
  parseIngestReviewMode,
  parseStructurePolicyMode,
} from "../engine/placement_policy.js";
import { getAuthContext, getEffectiveSpaceRole, hasSpaceRole } from "../server/auth.js";
import type { SpaceUpdatePatch } from "../store/interfaces.js";
import {
  SpaceConflictError,
  SpaceNotFoundError,
  SpaceValidationError,
} from "../store/postgres/spaces.js";
import {
  DEFAULT_SPACE_ID,
  type ArchiveDefaultSyncPolicy,
  type DocLanguage,
  type SpaceKind,
  type SpaceNotifyPolicy,
  type SpaceRole,
  type SpaceStorageConfig,
  type SpaceVisibility,
} from "../store/types.js";
import { getID, isSpaceLockedPrivate, readJsonBody, writeError, writeJson, type ApiContext } from "./context.js";

const VALID_KINDS = new Set<SpaceKind>(["private", "shared"]);
const VALID_VISIBILITIES = new Set<SpaceVisibility>(["private", "public_readonly"]);
const VALID_NOTIFY_POLICIES = new Set<SpaceNotifyPolicy>(["full", "redacted", "mute"]);
const VALID_SPACE_ROLES = new Set<SpaceRole>(["r", "rw", "admin"]);

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val && typeof val === "object" && !Array.isArray(val));
}

export function spacesApi(ctx: ApiContext) {
  return {
    async listSpaces(c: Context): Promise<Response> {
      if (typeof ctx.db.listSpaces !== "function") {
        return writeError(c, 501, "spaces management is not supported by this store");
      }
      const auth = getAuthContext(c);
      const includeArchived =
        (c.req.query("include_archived") === "true" || c.req.query("include_archived") === "1") &&
        auth.isGlobalAdmin;
      const writableOnly =
        c.req.query("writable") === "1" || c.req.query("writable") === "true";
      try {
        const all = await ctx.db.listSpaces(includeArchived);
        const spaces = [];
        for (const s of all) {
          if (!hasSpaceRole(auth, s.id, "r")) continue;
          const role = getEffectiveSpaceRole(auth, s.id);
          if (writableOnly && role !== "rw" && role !== "admin") continue;
          let mountedSpaceIds: string[] = [];
          if (typeof ctx.db.listSpaceMounts === "function") {
            const mounts = await ctx.db.listSpaceMounts(s.id);
            mountedSpaceIds = mounts
              .map((m) => m.target_space_id)
              .filter((targetId) => hasSpaceRole(auth, targetId, "r"));
          }
          let flags = computeSpaceRuleFlags(s);
          if (s.id === DEFAULT_SPACE_ID && !flags.has_rules) {
            const view = await loadSpaceRulesView(ctx.db, s.id).catch(() => null);
            if (view) {
              flags = { has_rules: view.has_rules, is_custom_rules: view.is_custom_rules };
            }
          }
          spaces.push({
            ...s,
            ...flags,
            public_locked: isSpaceLockedPrivate(ctx, s.id),
            role,
            mounted_space_ids: mountedSpaceIds,
          });
        }
        return writeJson(c, 200, { spaces });
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async getSpace(c: Context): Promise<Response> {
      if (typeof ctx.db.getSpace !== "function") {
        return writeError(c, 501, "spaces management is not supported by this store");
      }
      const id = getID(c);
      if (!id) return writeError(c, 400, "id is required");
      const auth = getAuthContext(c);
      if (!hasSpaceRole(auth, id, "r")) {
        return writeError(c, 403, "forbidden: insufficient space permission");
      }
      try {
        const space = await ctx.db.getSpace(id);
        if (!space) return writeError(c, 404, "space not found");
        const role = getEffectiveSpaceRole(auth, id);
        let mountedSpaceIds: string[] = [];
        if (typeof ctx.db.listSpaceMounts === "function") {
          const mounts = await ctx.db.listSpaceMounts(id);
          mountedSpaceIds = mounts
            .map((m) => m.target_space_id)
            .filter((targetId) => hasSpaceRole(auth, targetId, "r"));
        }
        let flags = computeSpaceRuleFlags(space);
        if (space.id === DEFAULT_SPACE_ID && !flags.has_rules) {
          const view = await loadSpaceRulesView(ctx.db, space.id).catch(() => null);
          if (view) {
            flags = { has_rules: view.has_rules, is_custom_rules: view.is_custom_rules };
          }
        }
        return writeJson(c, 200, {
          ...space,
          ...flags,
          public_locked: isSpaceLockedPrivate(ctx, space.id),
          role,
          mounted_space_ids: mountedSpaceIds,
        });
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async createSpace(c: Context): Promise<Response> {
      if (typeof ctx.db.createSpace !== "function") {
        return writeError(c, 501, "spaces management is not supported by this store");
      }
      const auth = getAuthContext(c);
      if (!auth.isGlobalAdmin) {
        return writeError(c, 403, "forbidden: global admin required");
      }
      const body = await readJsonBody<Record<string, unknown>>(c);
      if (!body) return writeError(c, 400, "invalid request body");

      const id = typeof body.id === "string" ? body.id.trim().toLowerCase() : "";
      const name = typeof body.name === "string" ? body.name.trim() : "";
      if (!id) return writeError(c, 400, "id is required");
      if (!name) return writeError(c, 400, "name is required");

      let kind: SpaceKind = "private";
      if (body.kind !== undefined) {
        if (typeof body.kind !== "string" || !VALID_KINDS.has(body.kind as SpaceKind)) {
          return writeError(c, 400, "invalid kind: must be private or shared");
        }
        kind = body.kind as SpaceKind;
      }

      let visibility: SpaceVisibility = "private";
      if (body.visibility !== undefined) {
        if (
          typeof body.visibility !== "string" ||
          !VALID_VISIBILITIES.has(body.visibility as SpaceVisibility)
        ) {
          return writeError(c, 400, "invalid visibility: must be private or public_readonly");
        }
        visibility = body.visibility as SpaceVisibility;
      }

      const lockedPrivate = isSpaceLockedPrivate(ctx, id);
      let notifyPolicy: SpaceNotifyPolicy = lockedPrivate ? "redacted" : "full";
      if (body.notify_policy !== undefined) {
        if (
          typeof body.notify_policy !== "string" ||
          !VALID_NOTIFY_POLICIES.has(body.notify_policy as SpaceNotifyPolicy)
        ) {
          return writeError(c, 400, "invalid notify_policy: must be full, redacted, or mute");
        }
        notifyPolicy = body.notify_policy as SpaceNotifyPolicy;
      }

      if (lockedPrivate && (body.allow_public === true || visibility === "public_readonly")) {
        return writeError(c, 400, "this space is locked private by server configuration");
      }
      const effectiveAllowPublic = lockedPrivate
        ? false
        : body.allow_public !== undefined
          ? Boolean(body.allow_public)
          : body.visibility !== undefined
            ? visibility === "public_readonly"
            : false;
      const effectiveVisibility: SpaceVisibility = lockedPrivate
        ? "private"
        : body.visibility !== undefined
          ? visibility
          : body.allow_public !== undefined
            ? effectiveAllowPublic
              ? "public_readonly"
              : "private"
            : "private";
      if (body.storage_config !== undefined && !isPlainObject(body.storage_config)) {
        return writeError(c, 400, "storage_config must be an object");
      }
      if (
        body.redaction_terms !== undefined &&
        (!Array.isArray(body.redaction_terms) ||
          body.redaction_terms.some((item) => typeof item !== "string"))
      ) {
        return writeError(c, 400, "redaction_terms must be a string array");
      }

      let structurePolicyMode = "";
      if (body.structure_policy_mode !== undefined) {
        if (typeof body.structure_policy_mode !== "string") {
          return writeError(c, 400, "structure_policy_mode must be a string");
        }
        const trimmed = body.structure_policy_mode.trim();
        if (!trimmed) {
          structurePolicyMode = "";
        } else {
          try {
            structurePolicyMode = parseStructurePolicyMode(trimmed);
          } catch (error) {
            return writeError(c, 400, errorMessage(error));
          }
        }
      }

      let openAutoFolderDomains: string[] | null | undefined;
      if (body.open_auto_folder_domains !== undefined) {
        if (body.open_auto_folder_domains === null || body.open_auto_folder_domains === "") {
          openAutoFolderDomains = null;
        } else if (
          Array.isArray(body.open_auto_folder_domains) &&
          body.open_auto_folder_domains.every((item) => typeof item === "string")
        ) {
          try {
            openAutoFolderDomains = normalizeOpenAutoFolderDomains(body.open_auto_folder_domains);
          } catch (error) {
            return writeError(c, 400, errorMessage(error));
          }
        } else {
          return writeError(c, 400, "open_auto_folder_domains must be a string array or null");
        }
      }

      let ingestReviewMode = "";
      if (body.ingest_review_mode !== undefined) {
        if (typeof body.ingest_review_mode !== "string") {
          return writeError(c, 400, "ingest_review_mode must be a string");
        }
        try {
          ingestReviewMode = parseIngestReviewMode(body.ingest_review_mode, { allowEmpty: true });
        } catch (error) {
          return writeError(c, 400, errorMessage(error));
        }
      }

      let archiveDefaultSyncPolicy: "" | ArchiveDefaultSyncPolicy = "";
      if (body.archive_default_sync_policy !== undefined) {
        if (typeof body.archive_default_sync_policy !== "string") {
          return writeError(c, 400, "archive_default_sync_policy must be a string");
        }
        try {
          archiveDefaultSyncPolicy = parseSpaceArchiveDefaultSyncPolicy(body.archive_default_sync_policy);
        } catch (error) {
          return writeError(c, 400, errorMessage(error));
        }
      }

      let docLanguage: "" | DocLanguage = "";
      if (body.doc_language !== undefined) {
        if (typeof body.doc_language !== "string") {
          return writeError(c, 400, "doc_language must be a string");
        }
        try {
          docLanguage = parseDocLanguage(body.doc_language, { allowEmpty: true });
        } catch (error) {
          return writeError(c, 400, errorMessage(error));
        }
      }

      const createPurpose = typeof body.purpose === "string" ? body.purpose : "";
      const createRules = typeof body.rules === "string" ? body.rules : "";
      const createRulesSupplement =
        typeof body.rules_supplement === "string" ? body.rules_supplement : "";
      try {
        validateSpaceRuleText("purpose", createPurpose);
        validateSpaceRuleText("rules", createRules);
        if (createRulesSupplement) validateRulesSupplement(createRulesSupplement);
      } catch (error) {
        return writeError(c, 400, errorMessage(error));
      }

      try {
        const created = await ctx.db.createSpace({
          id,
          name,
          description: typeof body.description === "string" ? body.description : "",
          kind,
          visibility: effectiveVisibility,
          allow_public: effectiveAllowPublic,
          purpose: createPurpose,
          rules: createRules,
          prompts_step_appends:
            typeof body.prompts_step_appends === "string" ? body.prompts_step_appends : "",
          rules_supplement: createRulesSupplement,
          structure_policy_mode: structurePolicyMode,
          ...(openAutoFolderDomains !== undefined
            ? { open_auto_folder_domains: openAutoFolderDomains }
            : {}),
          ingest_review_mode: ingestReviewMode,
          archive_default_sync_policy: archiveDefaultSyncPolicy,
          doc_language: docLanguage,
          mirror_enabled: Boolean(body.mirror_enabled),
          storage_config: (body.storage_config as SpaceStorageConfig | undefined) ?? {},
          redaction_terms: (body.redaction_terms as string[] | undefined) ?? [],
          notify_policy: notifyPolicy,
          sort_order: typeof body.sort_order === "number" ? body.sort_order : 0,
        });
        record(ctx.db, {
          level: "info",
          category: "system",
          action: "space_created",
          message: `已创建空间「${created.name}」（${created.id}）`,
          resourceType: "space",
          resourceId: created.id,
          source: "api",
        });
        return writeJson(c, 201, {
          ...created,
          public_locked: isSpaceLockedPrivate(ctx, created.id),
        });
      } catch (error) {
        if (error instanceof SpaceValidationError) return writeError(c, 400, error.message);
        if (error instanceof SpaceConflictError) return writeError(c, 409, error.message);
        return writeError(c, 500, errorMessage(error));
      }
    },

    async updateSpace(c: Context): Promise<Response> {
      if (typeof ctx.db.updateSpace !== "function") {
        return writeError(c, 501, "spaces management is not supported by this store");
      }
      const id = getID(c);
      if (!id) return writeError(c, 400, "id is required");
      const auth = getAuthContext(c);
      if (!auth.isGlobalAdmin && !hasSpaceRole(auth, id, "admin")) {
        return writeError(c, 403, "forbidden: space admin required");
      }
      const body = await readJsonBody<Record<string, unknown>>(c);
      if (!body) return writeError(c, 400, "invalid request body");

      if (
        !auth.isGlobalAdmin &&
        ("allow_public" in body ||
          "storage_config" in body ||
          "archived_at" in body ||
          body.visibility === "public_readonly")
      ) {
        return writeError(c, 403, "forbidden: global admin required for protected space fields");
      }
      const lockedPrivate = isSpaceLockedPrivate(ctx, id);
      if (lockedPrivate && (body.allow_public === true || body.visibility === "public_readonly")) {
        return writeError(c, 400, "this space is locked private by server configuration");
      }

      const patch: SpaceUpdatePatch = {};
      if (body.name !== undefined) {
        if (typeof body.name !== "string") return writeError(c, 400, "name must be a string");
        patch.name = body.name;
      }
      if (body.description !== undefined) {
        if (typeof body.description !== "string") {
          return writeError(c, 400, "description must be a string");
        }
        patch.description = body.description;
      }
      if (body.visibility !== undefined) {
        if (
          typeof body.visibility !== "string" ||
          !VALID_VISIBILITIES.has(body.visibility as SpaceVisibility)
        ) {
          return writeError(c, 400, "invalid visibility: must be private or public_readonly");
        }
        patch.visibility = body.visibility as SpaceVisibility;
        if (body.allow_public === undefined) {
          patch.allow_public = lockedPrivate ? false : patch.visibility === "public_readonly";
        }
      }
      if (body.allow_public !== undefined) {
        patch.allow_public = lockedPrivate ? false : Boolean(body.allow_public);
        if (body.visibility === undefined) {
          patch.visibility = patch.allow_public ? "public_readonly" : "private";
        }
      }
      if (body.purpose !== undefined) {
        const val = String(body.purpose);
        try {
          validateSpaceRuleText("purpose", val);
        } catch (error) {
          return writeError(c, 400, errorMessage(error));
        }
        patch.purpose = val;
      }
      if (body.rules !== undefined) {
        const val = String(body.rules);
        try {
          validateSpaceRuleText("rules", val);
        } catch (error) {
          return writeError(c, 400, errorMessage(error));
        }
        patch.rules = val;
      }
      if (body.prompts_step_appends !== undefined) {
        patch.prompts_step_appends = String(body.prompts_step_appends);
      }
      if (body.rules_supplement !== undefined) {
        const val = String(body.rules_supplement);
        try {
          validateRulesSupplement(val);
        } catch (error) {
          return writeError(c, 400, errorMessage(error));
        }
        patch.rules_supplement = val;
      }
      if (body.structure_policy_mode !== undefined) {
        if (typeof body.structure_policy_mode !== "string") {
          return writeError(c, 400, "structure_policy_mode must be a string");
        }
        const trimmed = body.structure_policy_mode.trim();
        if (!trimmed) {
          patch.structure_policy_mode = "";
        } else {
          try {
            patch.structure_policy_mode = parseStructurePolicyMode(trimmed);
          } catch (error) {
            return writeError(c, 400, errorMessage(error));
          }
        }
      }
      if (body.open_auto_folder_domains !== undefined) {
        if (body.open_auto_folder_domains === null || body.open_auto_folder_domains === "") {
          patch.open_auto_folder_domains = null;
        } else if (
          Array.isArray(body.open_auto_folder_domains) &&
          body.open_auto_folder_domains.every((item) => typeof item === "string")
        ) {
          try {
            patch.open_auto_folder_domains = normalizeOpenAutoFolderDomains(body.open_auto_folder_domains);
          } catch (error) {
            return writeError(c, 400, errorMessage(error));
          }
        } else {
          return writeError(c, 400, "open_auto_folder_domains must be a string array or null");
        }
      }
      if (body.ingest_review_mode !== undefined) {
        if (typeof body.ingest_review_mode !== "string") {
          return writeError(c, 400, "ingest_review_mode must be a string");
        }
        try {
          patch.ingest_review_mode = parseIngestReviewMode(body.ingest_review_mode, { allowEmpty: true });
        } catch (error) {
          return writeError(c, 400, errorMessage(error));
        }
      }
      if (body.archive_default_sync_policy !== undefined) {
        if (typeof body.archive_default_sync_policy !== "string") {
          return writeError(c, 400, "archive_default_sync_policy must be a string");
        }
        try {
          patch.archive_default_sync_policy = parseSpaceArchiveDefaultSyncPolicy(
            body.archive_default_sync_policy,
          );
        } catch (error) {
          return writeError(c, 400, errorMessage(error));
        }
      }
      if (body.doc_language !== undefined) {
        if (typeof body.doc_language !== "string") {
          return writeError(c, 400, "doc_language must be a string");
        }
        try {
          patch.doc_language = parseDocLanguage(body.doc_language, { allowEmpty: true });
        } catch (error) {
          return writeError(c, 400, errorMessage(error));
        }
      }
      if (body.mirror_enabled !== undefined) {
        patch.mirror_enabled = Boolean(body.mirror_enabled);
      }
      if (body.storage_config !== undefined) {
        if (!isPlainObject(body.storage_config)) {
          return writeError(c, 400, "storage_config must be an object");
        }
        patch.storage_config = body.storage_config as SpaceStorageConfig;
      }
      if (body.redaction_terms !== undefined) {
        if (
          !Array.isArray(body.redaction_terms) ||
          body.redaction_terms.some((item) => typeof item !== "string")
        ) {
          return writeError(c, 400, "redaction_terms must be a string array");
        }
        patch.redaction_terms = body.redaction_terms;
      }
      if (body.notify_policy !== undefined) {
        if (
          typeof body.notify_policy !== "string" ||
          !VALID_NOTIFY_POLICIES.has(body.notify_policy as SpaceNotifyPolicy)
        ) {
          return writeError(c, 400, "invalid notify_policy: must be full, redacted, or mute");
        }
        patch.notify_policy = body.notify_policy as SpaceNotifyPolicy;
      }
      if (body.sort_order !== undefined) {
        if (typeof body.sort_order !== "number" || !Number.isFinite(body.sort_order)) {
          return writeError(c, 400, "sort_order must be a number");
        }
        patch.sort_order = body.sort_order;
      }
      if (body.archived_at !== undefined) {
        patch.archived_at = String(body.archived_at);
      }

      try {
        const updated = await ctx.db.updateSpace(id, patch);
        if (!updated) return writeError(c, 404, "space not found");
        if (id === DEFAULT_SPACE_ID) {
          if (patch.purpose !== undefined) await ctx.db.setConfig(CONFIG_WORKSPACE_PURPOSE, patch.purpose);
          if (patch.rules !== undefined) await ctx.db.setConfig(CONFIG_WORKSPACE_RULES, patch.rules);
          if (patch.rules_supplement !== undefined) {
            await ctx.db.setConfig("rules_supplement", patch.rules_supplement);
          }
        }
        return writeJson(c, 200, {
          ...updated,
          ...computeSpaceRuleFlags(updated),
          public_locked: isSpaceLockedPrivate(ctx, updated.id),
        });
      } catch (error) {
        if (error instanceof SpaceValidationError) return writeError(c, 400, error.message);
        return writeError(c, 500, errorMessage(error));
      }
    },

    async getSpaceRules(c: Context): Promise<Response> {
      const id = getID(c);
      if (!id) return writeError(c, 400, "id is required");
      const auth = getAuthContext(c);
      if (!hasSpaceRole(auth, id, "r")) {
        return writeError(c, 403, "forbidden: insufficient space permission");
      }
      try {
        if (typeof ctx.db.getSpace === "function") {
          const space = await ctx.db.getSpace(id);
          if (!space) return writeError(c, 404, "space not found");
        }
        const view = await loadSpaceRulesView(ctx.db, id);
        return writeJson(c, 200, view);
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async updateSpaceRules(c: Context): Promise<Response> {
      const id = getID(c);
      if (!id) return writeError(c, 400, "id is required");
      const auth = getAuthContext(c);
      if (!auth.isGlobalAdmin && !hasSpaceRole(auth, id, "admin")) {
        return writeError(c, 403, "forbidden: space admin required");
      }
      const body = await readJsonBody<Record<string, unknown>>(c);
      if (!body) return writeError(c, 400, "invalid request body");
      if (
        body.purpose === undefined &&
        body.rules === undefined &&
        body.rules_supplement === undefined
      ) {
        return writeError(c, 400, "purpose, rules, or rules_supplement is required");
      }

      const patch: SpaceUpdatePatch = {};
      if (body.purpose !== undefined) {
        if (typeof body.purpose !== "string") return writeError(c, 400, "purpose must be a string");
        try {
          validateSpaceRuleText("purpose", body.purpose);
        } catch (error) {
          return writeError(c, 400, errorMessage(error));
        }
        patch.purpose = body.purpose;
      }
      if (body.rules !== undefined) {
        if (typeof body.rules !== "string") return writeError(c, 400, "rules must be a string");
        try {
          validateSpaceRuleText("rules", body.rules);
        } catch (error) {
          return writeError(c, 400, errorMessage(error));
        }
        patch.rules = body.rules;
      }
      if (body.rules_supplement !== undefined) {
        if (typeof body.rules_supplement !== "string") {
          return writeError(c, 400, "rules_supplement must be a string");
        }
        try {
          validateRulesSupplement(body.rules_supplement);
        } catch (error) {
          return writeError(c, 400, errorMessage(error));
        }
        patch.rules_supplement = body.rules_supplement;
      }

      try {
        if (typeof ctx.db.updateSpace === "function") {
          const updated = await ctx.db.updateSpace(id, patch);
          if (!updated) return writeError(c, 404, "space not found");
        } else if (id !== DEFAULT_SPACE_ID) {
          return writeError(c, 501, "spaces management is not supported by this store");
        }
        if (id === DEFAULT_SPACE_ID || typeof ctx.db.updateSpace !== "function") {
          if (patch.purpose !== undefined) await ctx.db.setConfig(CONFIG_WORKSPACE_PURPOSE, patch.purpose);
          if (patch.rules !== undefined) await ctx.db.setConfig(CONFIG_WORKSPACE_RULES, patch.rules);
          if (patch.rules_supplement !== undefined) {
            await ctx.db.setConfig("rules_supplement", patch.rules_supplement);
          }
        }
        record(ctx.db, {
          level: "info",
          category: "system",
          action: "space_rules_updated",
          message: `已更新空间「${id}」的规则配置`,
          resourceType: "space",
          resourceId: id,
          source: "api",
        });
        const view = await loadSpaceRulesView(ctx.db, id);
        return writeJson(c, 200, view);
      } catch (error) {
        if (error instanceof SpaceValidationError) return writeError(c, 400, error.message);
        return writeError(c, 500, errorMessage(error));
      }
    },

    async deleteSpace(c: Context): Promise<Response> {
      if (typeof ctx.db.deleteSpace !== "function") {
        return writeError(c, 501, "spaces management is not supported by this store");
      }
      const auth = getAuthContext(c);
      if (!auth.isGlobalAdmin) {
        return writeError(c, 403, "forbidden: global admin required");
      }
      const id = getID(c);
      if (!id) return writeError(c, 400, "id is required");
      try {
        const deleted = await ctx.db.deleteSpace(id);
        if (!deleted) return writeError(c, 404, "space not found");
        return writeJson(c, 200, { deleted: true });
      } catch (error) {
        if (error instanceof SpaceConflictError) return writeError(c, 409, error.message);
        return writeError(c, 500, errorMessage(error));
      }
    },

    async listSpaceMounts(c: Context): Promise<Response> {
      if (typeof ctx.db.listSpaceMounts !== "function" || typeof ctx.db.getSpace !== "function") {
        return writeError(c, 501, "space mounts are not supported by this store");
      }
      const id = getID(c);
      if (!id) return writeError(c, 400, "id is required");
      const auth = getAuthContext(c);
      if (!hasSpaceRole(auth, id, "r")) {
        return writeError(c, 403, "forbidden: insufficient space permission");
      }
      try {
        const space = await ctx.db.getSpace(id);
        if (!space) return writeError(c, 404, "space not found");
        const mounts = await ctx.db.listSpaceMounts(id);
        const visibleMounts = mounts.filter((m) => hasSpaceRole(auth, m.target_space_id, "r"));
        return writeJson(c, 200, { space_id: id, mounts: visibleMounts });
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async setSpaceMounts(c: Context): Promise<Response> {
      if (typeof ctx.db.setSpaceMounts !== "function") {
        return writeError(c, 501, "space mounts are not supported by this store");
      }
      const id = getID(c);
      if (!id) return writeError(c, 400, "id is required");
      const auth = getAuthContext(c);
      if (!auth.isGlobalAdmin && !hasSpaceRole(auth, id, "admin")) {
        return writeError(c, 403, "forbidden: space admin required");
      }
      const body = await readJsonBody<{ target_space_ids?: unknown }>(c);
      if (!body || !Array.isArray(body.target_space_ids)) {
        return writeError(c, 400, "target_space_ids must be an array");
      }
      if (body.target_space_ids.some((item) => typeof item !== "string")) {
        return writeError(c, 400, "target_space_ids must be a string array");
      }
      const targetIds = body.target_space_ids as string[];
      if (!auth.isGlobalAdmin) {
        for (const target of targetIds) {
          const clean = target.trim();
          if (clean && !hasSpaceRole(auth, clean, "r")) {
            return writeError(c, 403, "forbidden: insufficient permission for target space");
          }
        }
      }
      try {
        const mounts = await ctx.db.setSpaceMounts(id, targetIds);
        return writeJson(c, 200, { space_id: id, mounts });
      } catch (error) {
        if (error instanceof SpaceValidationError) return writeError(c, 400, error.message);
        if (error instanceof SpaceNotFoundError) return writeError(c, 404, error.message);
        return writeError(c, 500, errorMessage(error));
      }
    },

    async listSpaceMembers(c: Context): Promise<Response> {
      if (typeof ctx.db.getSpace !== "function" || typeof ctx.db.listSpaceMembers !== "function") {
        return writeError(c, 501, "space members management is not supported by this store");
      }
      const id = getID(c);
      if (!id) return writeError(c, 400, "id is required");
      const auth = getAuthContext(c);
      if (!auth.isGlobalAdmin && !hasSpaceRole(auth, id, "admin")) {
        return writeError(c, 403, "forbidden: space admin required");
      }
      try {
        const space = await ctx.db.getSpace(id);
        if (!space) return writeError(c, 404, "space not found");
        const members = await ctx.db.listSpaceMembers(id);
        return writeJson(c, 200, {
          space_id: id,
          owner_user_id: space.owner_user_id ?? null,
          members,
        });
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async upsertSpaceMember(c: Context): Promise<Response> {
      if (
        typeof ctx.db.getSpace !== "function" ||
        typeof ctx.db.getUserById !== "function" ||
        typeof ctx.db.upsertSpaceMember !== "function"
      ) {
        return writeError(c, 501, "space members management is not supported by this store");
      }
      const id = getID(c);
      const userId = getID(c, "userId");
      if (!id || !userId) return writeError(c, 400, "space id and userId are required");
      const auth = getAuthContext(c);
      if (!auth.isGlobalAdmin && !hasSpaceRole(auth, id, "admin")) {
        return writeError(c, 403, "forbidden: space admin required");
      }
      const body = await readJsonBody<{ role?: unknown }>(c);
      if (!body || typeof body.role !== "string" || !VALID_SPACE_ROLES.has(body.role as SpaceRole)) {
        return writeError(c, 400, "invalid role: must be r, rw, or admin");
      }
      try {
        const space = await ctx.db.getSpace(id);
        if (!space) return writeError(c, 404, "space not found");
        const user = await ctx.db.getUserById(userId);
        if (!user) return writeError(c, 404, "user not found");
        const member = await ctx.db.upsertSpaceMember(id, userId, body.role as SpaceRole);
        record(ctx.db, {
          level: "info",
          category: "system",
          action: "space_member_updated",
          message: `已更新空间「${space.id}」成员「${user.username}」权限为 ${body.role}`,
          resourceType: "space",
          resourceId: id,
          source: "api",
        });
        return writeJson(c, 200, { member });
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async deleteSpaceMember(c: Context): Promise<Response> {
      if (typeof ctx.db.getSpace !== "function" || typeof ctx.db.deleteSpaceMember !== "function") {
        return writeError(c, 501, "space members management is not supported by this store");
      }
      const id = getID(c);
      const userId = getID(c, "userId");
      if (!id || !userId) return writeError(c, 400, "space id and userId are required");
      const auth = getAuthContext(c);
      if (!auth.isGlobalAdmin && !hasSpaceRole(auth, id, "admin")) {
        return writeError(c, 403, "forbidden: space admin required");
      }
      try {
        const space = await ctx.db.getSpace(id);
        if (!space) return writeError(c, 404, "space not found");
        if (!auth.isGlobalAdmin && space.owner_user_id === userId) {
          return writeError(c, 403, "cannot remove space owner");
        }
        const deleted = await ctx.db.deleteSpaceMember(id, userId);
        if (!deleted) return writeError(c, 404, "space member not found");
        return writeJson(c, 200, { deleted: true });
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
