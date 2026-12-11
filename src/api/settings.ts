import type { Context } from "hono";
import {
  listHarnessDescriptors as getBuiltInHarnessDescriptors,
  lookPath,
  normalizeHarnixSettings,
  probeHarness,
  redactAcpAgents,
  type HarnixSettings,
  type HarnessKind,
} from "harnix";
import { recordSync } from "../activity/index.js";
import { getAuthContext, isApiKeyRequest } from "../server/auth.js";
import {
  acpSettingsToLegacyAcpJson,
  CONFIG_HARNIX_SETTINGS,
  legacyAcpJsonToAcpSettings,
  loadHarnixSettings,
  resolveProviderCredentials,
  saveHarnixSettings,
} from "../harness/settings.js";
import { CONFIG_GLOBAL_RULES, validateRulesSupplement } from "../ingest/prompts.js";
import { validateSpaceRuleText } from "../engine/space_rules.js";
import {
  CONFIG_STRUCTURE_POLICY_MODE,
  normalizeOpenAutoFolderDomains,
  parseDocLanguage,
  parseIngestReviewMode,
  parseStructurePolicyMode,
  resolveSpaceDocLanguage,
  resolveSpaceIngestPolicy,
} from "../engine/placement_policy.js";
import * as mcpConfig from "../mcp/config.js";
import {
  CONFIG_SESSION_TOOL_LOOP_MAX_CALLS_PER_ROUND,
  CONFIG_SESSION_TOOL_LOOP_MAX_ROUNDS_INGEST,
  CONFIG_SESSION_TOOL_LOOP_MAX_ROUNDS_ORGANIZE,
  CONFIG_SESSION_TOOL_LOOP_MAX_ROUNDS_QA,
  parseToolLoopMaxCallsPerRound,
  parseToolLoopMaxRounds,
  sessionToolLoopMaxCallsForResponse,
  sessionToolLoopMaxRoundsForResponse,
} from "../mcp/tool_loop_settings.js";
import {
  CONFIG_EMBEDDING_AUTO_ENABLED,
  CONFIG_EMBEDDING_DIM,
  CONFIG_EMBEDDING_INSTANCE_ID,
  CONFIG_EMBEDDING_MIN_COSINE,
  CONFIG_EMBEDDING_MODEL,
  parseEmbeddingAutoEnabled,
  parseEmbeddingMinCosine,
} from "../llm/embeddings.js";
import {
  ArchiveStorageService,
  defaultArchiveLocalDir,
  parseArchiveInlineMaxBytes,
} from "../archive/storage.js";
import {
  parseArchiveDefaultSyncPolicy,
  parseSpaceArchiveDefaultSyncPolicy,
  resolveSpaceArchiveSyncPolicy,
} from "../archive/sync_policy.js";
import { parseArchiveSyncDebounceSeconds } from "../archive/sync_scheduler.js";
import {
  formatHelaNotifyEvents,
  normalizeHelaBaseUrl,
  parseHelaNotifyEvents,
  resolveHelaConfig,
  sendHelaTestNotification,
} from "../notify/hela.js";
import {
  CONFIG_API_TOKEN,
  CONFIG_PUBLIC_WIKI_ENABLED,
  CONFIG_MCP_ENABLED,
  CONFIG_MCP_ALLOW_WRITE,
  type ArchiveDefaultSyncPolicy,
  type DocLanguage,
  CONFIG_AUTO_REVIEW_INSTANCE_ID,
  CONFIG_AUTO_REVIEW_MODEL,
  CONFIG_AUTH_AUTO_CREATE_PERSONAL_SPACE,
  CONFIG_AUTH_SELF_REGISTRATION_ENABLED,
  CONFIG_HELA_NOTIFY_API_KEY,
  CONFIG_HELA_NOTIFY_BASE_URL,
  CONFIG_HELA_NOTIFY_ENABLED,
  CONFIG_HELA_NOTIFY_EVENTS,
  CONFIG_INGEST_REVIEW_MODE,
  CONFIG_ARCHIVE_DEFAULT_SYNC_POLICY,
  CONFIG_ARCHIVE_INLINE_MAX_BYTES,
  CONFIG_ARCHIVE_SYNC_DEBOUNCE_SECONDS,
  DEFAULT_ARCHIVE_SYNC_DEBOUNCE_SECONDS,
  DEFAULT_INGEST_REVIEW_MODE,
  CONFIG_AUTO_CLUSTER_MODE,
  DEFAULT_AUTO_CLUSTER_MODE,
  CONFIG_AUTO_CLUSTER_MIN_SIZE,
  DEFAULT_AUTO_CLUSTER_MIN_SIZE_CONFIG,
  CONFIG_AUTO_CLUSTER_OVERCROWDED_THRESHOLD,
  DEFAULT_AUTO_CLUSTER_OVERCROWDED_THRESHOLD_CONFIG,
  CONFIG_AUTO_CLUSTER_DEBOUNCE_SECONDS,
  DEFAULT_AUTO_CLUSTER_DEBOUNCE_SECONDS,
  CONFIG_ARCHIVE_LOCAL_DIR,
  CONFIG_ARCHIVE_S3_ACCESS_KEY_ID,
  CONFIG_ARCHIVE_S3_BUCKET,
  CONFIG_ARCHIVE_S3_ENDPOINT,
  CONFIG_ARCHIVE_S3_FORCE_PATH_STYLE,
  CONFIG_ARCHIVE_S3_PREFIX,
  CONFIG_ARCHIVE_S3_REGION,
  CONFIG_ARCHIVE_S3_SECRET_ACCESS_KEY,
  CONFIG_ARCHIVE_STORAGE_BACKEND,
  DEFAULT_ARCHIVE_INLINE_MAX_BYTES,
  DEFAULT_JOB_EVENTS_MAX_COUNT,
  DEFAULT_MAX_CONCURRENT_JOBS,
  DEFAULT_SESSION_MSG_EVENTS_MAX_COUNT,
  DEFAULT_SPACE_ID,
  MAX_CONCURRENT_JOBS,
  MIN_CONCURRENT_JOBS,
  parseJobEventsMaxCount,
  parseSessionMsgEventsMaxCount,
} from "../store/types.js";
import {
  maskKey,
  parseQueryInt,
  readJsonBody,
  withRequestSpace,
  writeError,
  writeJson,
  type ApiContext,
} from "./context.js";

const DEFAULT_ACTIVITY_MAX_COUNT = 10000;
const MIN_ACTIVITY_MAX_COUNT = 100;
const MAX_ACTIVITY_MAX_COUNT = 100000;

function parseActivityMaxCount(raw: string): number {
  const value = raw.trim();
  if (!value) return DEFAULT_ACTIVITY_MAX_COUNT;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) throw new Error(`invalid activity_logs_max_count: "${raw}"`);
  if (parsed < MIN_ACTIVITY_MAX_COUNT || parsed > MAX_ACTIVITY_MAX_COUNT) {
    throw new Error(
      `activity_logs_max_count must be between ${MIN_ACTIVITY_MAX_COUNT} and ${MAX_ACTIVITY_MAX_COUNT}`,
    );
  }
  return parsed;
}

async function getActivityMaxCount(ctx: ApiContext): Promise<number> {
  const raw = await ctx.db.getConfig("activity_logs_max_count");
  try {
    return parseActivityMaxCount(raw);
  } catch {
    return DEFAULT_ACTIVITY_MAX_COUNT;
  }
}

export async function trimActivityLogs(ctx: ApiContext): Promise<number> {
  const maxCount = await getActivityMaxCount(ctx);
  const total = await ctx.db.countActivityLogs("", "");
  if (total <= maxCount) return 0;
  const deleted = await ctx.db.trimActivityLogs(maxCount);
  if (deleted > 0) {
    const remaining = await ctx.db.countActivityLogs("", "");
    recordSync(ctx.db, {
      level: "info",
      category: "system",
      action: "logs_trimmed",
      message: `已裁剪 ${deleted} 条系统日志`,
      source: "system",
      details: { deleted_count: deleted, max_count: maxCount, remaining },
    });
  }
  return deleted;
}

function jobEventsMaxCountForResponse(stored: string): string {
  return stored.trim() ? stored : String(DEFAULT_JOB_EVENTS_MAX_COUNT);
}

function sessionMsgEventsMaxCountForResponse(stored: string): string {
  return stored.trim() ? stored : String(DEFAULT_SESSION_MSG_EVENTS_MAX_COUNT);
}

function activityLogsMaxCountForResponse(stored: string): string {
  return stored.trim() ? stored : String(DEFAULT_ACTIVITY_MAX_COUNT);
}

function mcpServersJsonForResponse(stored: string): string {
  if (!stored.trim()) return mcpConfig.canonicalJson(mcpConfig.defaultConfig());
  try {
    return mcpConfig.canonicalJson(mcpConfig.parseConfig(stored));
  } catch {
    return stored;
  }
}

function apiTokenSource(ctx: ApiContext, stored: string): string {
  if (ctx.flagToken) return "flag";
  if (stored) return "settings";
  return "none";
}

function parseSettingsValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number") return Number.isInteger(value) ? String(value) : String(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  return String(value);
}

function validateApiToken(token: string): void {
  if (!token) return;
  if (token.length < 12) throw new Error("api_token must be at least 12 characters");
  if (/[ \t\r\n"']/.test(token)) throw new Error("api_token must not contain whitespace or quotes");
}

function jobParallelEnabledForResponse(stored: string): string {
  const value = stored.trim().toLowerCase();
  if (!value) return "true";
  return value === "false" || value === "0" ? "false" : "true";
}

function jobMaxConcurrentForResponse(stored: string): string {
  return stored.trim() || String(DEFAULT_MAX_CONCURRENT_JOBS);
}

function languageForResponse(stored: string): string {
  return stored === "zh" || stored === "en" ? stored : "zh";
}

function validateAndCanonicalizeMcpJson(value: string): string {
  return mcpConfig.canonicalJson(mcpConfig.parseConfig(value));
}

const ALLOWED_KEYS = new Set([
  "last_instance_id",
  "last_model",
  "temperature",
  "max_tokens",
  "chunk_size",
  "chunk_overlap",
  "job_instance_id",
  "job_model",
  "job_parallel_enabled",
  "job_max_concurrent",
  "activity_logs_max_count",
  "ingest_job_events_max_count",
  "session_message_events_max_count",
  "mcp_servers_json",
  "ui_language",
  "doc_language",
  CONFIG_GLOBAL_RULES,
  "rules_supplement",
  CONFIG_STRUCTURE_POLICY_MODE,
  CONFIG_INGEST_REVIEW_MODE,
  CONFIG_ARCHIVE_DEFAULT_SYNC_POLICY,
  CONFIG_ARCHIVE_SYNC_DEBOUNCE_SECONDS,
  CONFIG_AUTO_CLUSTER_MODE,
  CONFIG_AUTO_CLUSTER_MIN_SIZE,
  CONFIG_AUTO_CLUSTER_OVERCROWDED_THRESHOLD,
  CONFIG_AUTO_CLUSTER_DEBOUNCE_SECONDS,
  CONFIG_AUTO_REVIEW_INSTANCE_ID,
  CONFIG_AUTO_REVIEW_MODEL,
  CONFIG_SESSION_TOOL_LOOP_MAX_ROUNDS_INGEST,
  CONFIG_SESSION_TOOL_LOOP_MAX_ROUNDS_QA,
  CONFIG_SESSION_TOOL_LOOP_MAX_ROUNDS_ORGANIZE,
  CONFIG_SESSION_TOOL_LOOP_MAX_CALLS_PER_ROUND,
  CONFIG_HARNIX_SETTINGS,
  CONFIG_EMBEDDING_INSTANCE_ID,
  CONFIG_EMBEDDING_MODEL,
  CONFIG_EMBEDDING_DIM,
  CONFIG_EMBEDDING_AUTO_ENABLED,
  CONFIG_EMBEDDING_MIN_COSINE,
  CONFIG_API_TOKEN,
  CONFIG_PUBLIC_WIKI_ENABLED,
  CONFIG_MCP_ENABLED,
  CONFIG_MCP_ALLOW_WRITE,
  CONFIG_AUTH_SELF_REGISTRATION_ENABLED,
  CONFIG_AUTH_AUTO_CREATE_PERSONAL_SPACE,
  CONFIG_HELA_NOTIFY_ENABLED,
  CONFIG_HELA_NOTIFY_BASE_URL,
  CONFIG_HELA_NOTIFY_API_KEY,
  CONFIG_HELA_NOTIFY_EVENTS,
  CONFIG_ARCHIVE_INLINE_MAX_BYTES,
  CONFIG_ARCHIVE_STORAGE_BACKEND,
  CONFIG_ARCHIVE_LOCAL_DIR,
  CONFIG_ARCHIVE_S3_ENDPOINT,
  CONFIG_ARCHIVE_S3_REGION,
  CONFIG_ARCHIVE_S3_BUCKET,
  CONFIG_ARCHIVE_S3_PREFIX,
  CONFIG_ARCHIVE_S3_ACCESS_KEY_ID,
  CONFIG_ARCHIVE_S3_SECRET_ACCESS_KEY,
  CONFIG_ARCHIVE_S3_FORCE_PATH_STYLE,
]);

export function settingsApi(ctx: ApiContext) {
  async function getSettings(c: Context): Promise<Response> {
    let all: Record<string, string>;
    let harnixSettings: HarnixSettings;
    try {
      all = await ctx.db.getAllConfig();
      harnixSettings = await loadHarnixSettings(ctx.db);
    } catch (error) {
      return writeError(c, 500, errorMessage(error));
    }
    const helaConfig = await resolveHelaConfig(ctx.db);
    const spaceCtx = withRequestSpace(ctx, c);
    const [spacePolicy, archiveSyncInfo, docLangInfo] = await Promise.all([
      resolveSpaceIngestPolicy(spaceCtx.db),
      resolveSpaceArchiveSyncPolicy(spaceCtx.db),
      resolveSpaceDocLanguage(spaceCtx.db),
    ]);
    const value = (key: string) => all[key] ?? "";
    return writeJson(c, 200, {
      last_instance_id: value("last_instance_id"),
      last_model: value("last_model"),
      job_instance_id: value("job_instance_id"),
      job_model: value("job_model"),
      job_parallel_enabled: jobParallelEnabledForResponse(value("job_parallel_enabled")),
      job_max_concurrent: jobMaxConcurrentForResponse(value("job_max_concurrent")),
      temperature: value("temperature"),
      max_tokens: value("max_tokens"),
      chunk_size: value("chunk_size"),
      chunk_overlap: value("chunk_overlap"),
      activity_logs_max_count: activityLogsMaxCountForResponse(value("activity_logs_max_count")),
      ingest_job_events_max_count: jobEventsMaxCountForResponse(value("ingest_job_events_max_count")),
      session_message_events_max_count: sessionMsgEventsMaxCountForResponse(
        value("session_message_events_max_count"),
      ),
      mcp_servers_json: mcpServersJsonForResponse(value("mcp_servers_json")),
      ui_language: languageForResponse(value("ui_language")),
      doc_language: docLangInfo.global,
      space_doc_language: docLangInfo.own,
      effective_doc_language: docLangInfo.effective,
      global_rules: value(CONFIG_GLOBAL_RULES),
      rules_supplement: value("rules_supplement"),
      structure_policy_mode: spacePolicy.globalStructurePolicyMode,
      space_structure_policy_mode: spacePolicy.structurePolicyModeOwn,
      effective_structure_policy_mode: spacePolicy.structurePolicyMode,
      open_auto_folder_domains:
        spacePolicy.openAutoFolderDomains === "*" ? ["*"] : spacePolicy.openAutoFolderDomains,
      open_auto_folder_domains_own: spacePolicy.openAutoFolderDomainsOwn,
      space_ingest_review_mode: spacePolicy.ingestReviewModeOwn,
      effective_ingest_review_mode: spacePolicy.ingestReviewMode,
      archive_default_sync_policy: archiveSyncInfo.global,
      space_archive_default_sync_policy: archiveSyncInfo.own,
      effective_archive_default_sync_policy: archiveSyncInfo.effective,
      archive_sync_debounce_seconds:
        value(CONFIG_ARCHIVE_SYNC_DEBOUNCE_SECONDS).trim() || String(DEFAULT_ARCHIVE_SYNC_DEBOUNCE_SECONDS),
      auto_cluster_mode: value(CONFIG_AUTO_CLUSTER_MODE).trim() || DEFAULT_AUTO_CLUSTER_MODE,
      auto_cluster_min_size:
        value(CONFIG_AUTO_CLUSTER_MIN_SIZE).trim() || String(DEFAULT_AUTO_CLUSTER_MIN_SIZE_CONFIG),
      auto_cluster_overcrowded_threshold:
        value(CONFIG_AUTO_CLUSTER_OVERCROWDED_THRESHOLD).trim() ||
        String(DEFAULT_AUTO_CLUSTER_OVERCROWDED_THRESHOLD_CONFIG),
      auto_cluster_debounce_seconds:
        value(CONFIG_AUTO_CLUSTER_DEBOUNCE_SECONDS).trim() || String(DEFAULT_AUTO_CLUSTER_DEBOUNCE_SECONDS),
      ingest_review_mode: spacePolicy.globalIngestReviewMode,
      auto_review_instance_id: value(CONFIG_AUTO_REVIEW_INSTANCE_ID),
      auto_review_model: value(CONFIG_AUTO_REVIEW_MODEL),
      session_tool_loop_max_rounds_ingest: sessionToolLoopMaxRoundsForResponse(
        value(CONFIG_SESSION_TOOL_LOOP_MAX_ROUNDS_INGEST),
        "ingest",
      ),
      session_tool_loop_max_rounds_qa: sessionToolLoopMaxRoundsForResponse(
        value(CONFIG_SESSION_TOOL_LOOP_MAX_ROUNDS_QA),
        "qa",
      ),
      session_tool_loop_max_rounds_organize: sessionToolLoopMaxRoundsForResponse(
        value(CONFIG_SESSION_TOOL_LOOP_MAX_ROUNDS_ORGANIZE),
        "organize",
      ),
      session_tool_loop_max_calls_per_round: sessionToolLoopMaxCallsForResponse(
        value(CONFIG_SESSION_TOOL_LOOP_MAX_CALLS_PER_ROUND),
      ),
      harnix_settings: harnixSettings,
      acp_agents_json: acpSettingsToLegacyAcpJson(harnixSettings.acp),
      default_agent_kind: harnixSettings.defaultKind,
      default_acp_agent_id: harnixSettings.acp.defaultAgentId,
      acp_max_concurrent_agents: String(harnixSettings.acp.maxConcurrentSessions),
      embedding_instance_id: value(CONFIG_EMBEDDING_INSTANCE_ID),
      embedding_model: value(CONFIG_EMBEDDING_MODEL),
      embedding_dim: value(CONFIG_EMBEDDING_DIM),
      embedding_auto_enabled: parseEmbeddingAutoEnabled(value(CONFIG_EMBEDDING_AUTO_ENABLED), false),
      embedding_min_cosine: parseEmbeddingMinCosine(value(CONFIG_EMBEDDING_MIN_COSINE), false),
      embedding_configured: value(CONFIG_EMBEDDING_INSTANCE_ID) !== "" && value(CONFIG_EMBEDDING_MODEL) !== "",
      api_token_set: value(CONFIG_API_TOKEN) !== "",
      api_token_masked: maskKey(value(CONFIG_API_TOKEN)),
      api_token_source: apiTokenSource(ctx, value(CONFIG_API_TOKEN)),
      archive_inline_max_bytes:
        value(CONFIG_ARCHIVE_INLINE_MAX_BYTES).trim() || String(DEFAULT_ARCHIVE_INLINE_MAX_BYTES),
      archive_storage_backend:
        value(CONFIG_ARCHIVE_STORAGE_BACKEND).trim().toLowerCase() === "s3" ? "s3" : "local",
      archive_local_dir: value(CONFIG_ARCHIVE_LOCAL_DIR),
      archive_local_dir_effective:
        value(CONFIG_ARCHIVE_LOCAL_DIR).trim() || defaultArchiveLocalDir(ctx.workspace),
      archive_s3_endpoint: value(CONFIG_ARCHIVE_S3_ENDPOINT),
      archive_s3_region: value(CONFIG_ARCHIVE_S3_REGION) || "us-east-1",
      archive_s3_bucket: value(CONFIG_ARCHIVE_S3_BUCKET),
      archive_s3_prefix: value(CONFIG_ARCHIVE_S3_PREFIX),
      archive_s3_force_path_style:
        value(CONFIG_ARCHIVE_S3_FORCE_PATH_STYLE).trim().toLowerCase() === "true",
      archive_s3_access_key_id_set: value(CONFIG_ARCHIVE_S3_ACCESS_KEY_ID) !== "",
      archive_s3_access_key_id_masked: maskKey(value(CONFIG_ARCHIVE_S3_ACCESS_KEY_ID)),
      archive_s3_secret_access_key_set: value(CONFIG_ARCHIVE_S3_SECRET_ACCESS_KEY) !== "",
      archive_s3_secret_access_key_masked: maskKey(value(CONFIG_ARCHIVE_S3_SECRET_ACCESS_KEY)),
      hela_notify_enabled: helaConfig.enabled,
      hela_notify_base_url: value(CONFIG_HELA_NOTIFY_BASE_URL),
      hela_notify_base_url_effective: helaConfig.baseUrl,
      hela_notify_api_key_set: helaConfig.apiKey !== "",
      hela_notify_api_key_masked: maskKey(helaConfig.apiKey),
      hela_notify_source: helaConfig.source,
      hela_notify_events: formatHelaNotifyEvents(helaConfig.events),
      auth_self_registration_enabled:
        value(CONFIG_AUTH_SELF_REGISTRATION_ENABLED).trim().toLowerCase() === "true",
      auth_auto_create_personal_space:
        value(CONFIG_AUTH_AUTO_CREATE_PERSONAL_SPACE).trim().toLowerCase() !== "false",
      public_wiki_enabled:
        value(CONFIG_PUBLIC_WIKI_ENABLED).trim().toLowerCase() === "true",
      mcp_enabled:
        value(CONFIG_MCP_ENABLED).trim().toLowerCase() === "true",
      mcp_allow_write:
        value(CONFIG_MCP_ALLOW_WRITE).trim().toLowerCase() === "true",
    });
  }

  return {
    getSettings,

    async updateSettings(c: Context): Promise<Response> {
      const req = await readJsonBody<Record<string, unknown>>(c);
      if (!req) return writeError(c, 400, "invalid request body");
      if (
        isApiKeyRequest(c) &&
        (CONFIG_API_TOKEN in req ||
          CONFIG_ARCHIVE_S3_ACCESS_KEY_ID in req ||
          CONFIG_ARCHIVE_S3_SECRET_ACCESS_KEY in req ||
          CONFIG_HELA_NOTIFY_API_KEY in req)
      ) {
        return writeError(c, 403, "api key cannot manage credentials");
      }

      if (!getAuthContext(c).canAccessGlobalSettings) {
        const globalInfraKeys = [
          CONFIG_API_TOKEN,
          CONFIG_PUBLIC_WIKI_ENABLED,
          CONFIG_MCP_ENABLED,
          CONFIG_MCP_ALLOW_WRITE,
          CONFIG_ARCHIVE_S3_ACCESS_KEY_ID,
          CONFIG_ARCHIVE_S3_SECRET_ACCESS_KEY,
          CONFIG_HELA_NOTIFY_API_KEY,
          CONFIG_AUTH_SELF_REGISTRATION_ENABLED,
          CONFIG_AUTH_AUTO_CREATE_PERSONAL_SPACE,
          CONFIG_ARCHIVE_STORAGE_BACKEND,
          CONFIG_ARCHIVE_LOCAL_DIR,
          CONFIG_ARCHIVE_S3_ENDPOINT,
          CONFIG_ARCHIVE_S3_REGION,
          CONFIG_ARCHIVE_S3_BUCKET,
          CONFIG_ARCHIVE_S3_PREFIX,
          CONFIG_ARCHIVE_INLINE_MAX_BYTES,
          CONFIG_HELA_NOTIFY_ENABLED,
          CONFIG_HELA_NOTIFY_BASE_URL,
          CONFIG_HELA_NOTIFY_EVENTS,
          CONFIG_HARNIX_SETTINGS,
          "harnix_settings",
          "acp_agents_json",
          "default_agent_kind",
          "default_acp_agent_id",
          "acp_max_concurrent_agents",
          "max_concurrent_jobs",
          "mcp_servers_json",
          CONFIG_EMBEDDING_INSTANCE_ID,
          CONFIG_EMBEDDING_MODEL,
          CONFIG_EMBEDDING_DIM,
          CONFIG_EMBEDDING_AUTO_ENABLED,
          CONFIG_EMBEDDING_MIN_COSINE,
          CONFIG_STRUCTURE_POLICY_MODE,
          CONFIG_INGEST_REVIEW_MODE,
          CONFIG_ARCHIVE_DEFAULT_SYNC_POLICY,
          CONFIG_AUTO_REVIEW_INSTANCE_ID,
          CONFIG_AUTO_REVIEW_MODEL,
          "job_events_max_count",
          "session_msg_events_max_count",
          "doc_language",
          CONFIG_GLOBAL_RULES,
        ];
        if (globalInfraKeys.some((key) => key in req)) {
          return writeError(c, 403, "forbidden: global admin required to modify global settings");
        }
      }

      const hasHarnessUpdates =
        "harnix_settings" in req ||
        CONFIG_HARNIX_SETTINGS in req ||
        "acp_agents_json" in req ||
        "default_agent_kind" in req ||
        "default_acp_agent_id" in req ||
        "acp_max_concurrent_agents" in req;

      let pendingHarnessSettings: HarnixSettings | null = null;
      if (hasHarnessUpdates) {
        try {
          let base = await loadHarnixSettings(ctx.db);
          if ("harnix_settings" in req && req.harnix_settings !== undefined) {
            base = normalizeHarnixSettings(req.harnix_settings);
          } else if (CONFIG_HARNIX_SETTINGS in req && req[CONFIG_HARNIX_SETTINGS] !== undefined) {
            base = normalizeHarnixSettings(req[CONFIG_HARNIX_SETTINGS]);
          }
          let nextDefaultKind = base.defaultKind;
          let nextAcp = base.acp;
          if ("acp_agents_json" in req) {
            const rawAcp = parseSettingsValue(req.acp_agents_json);
            nextAcp = legacyAcpJsonToAcpSettings(
              rawAcp,
              nextAcp.defaultAgentId,
              nextAcp.maxConcurrentSessions,
            );
          }
          if ("default_agent_kind" in req) {
            const kind = parseSettingsValue(req.default_agent_kind).trim().toLowerCase();
            if (kind !== "native" && kind !== "pi" && kind !== "acp") {
              return writeError(c, 400, "default_agent_kind must be native, pi, or acp");
            }
            nextDefaultKind = kind as HarnessKind;
          }
          if ("acp_max_concurrent_agents" in req) {
            const parsed = Number.parseInt(parseSettingsValue(req.acp_max_concurrent_agents), 10);
            if (!Number.isFinite(parsed) || parsed < 1 || parsed > 16) {
              return writeError(c, 400, "acp_max_concurrent_agents must be between 1 and 16");
            }
            nextAcp = { ...nextAcp, maxConcurrentSessions: parsed };
          }
          if ("default_acp_agent_id" in req) {
            const agentId = parseSettingsValue(req.default_acp_agent_id).trim();
            if (agentId && !nextAcp.agents[agentId]) {
              return writeError(c, 400, "default_acp_agent_id references an unknown agent");
            }
            nextAcp = { ...nextAcp, defaultAgentId: agentId };
          }
          pendingHarnessSettings = normalizeHarnixSettings({
            ...base,
            defaultKind: nextDefaultKind,
            acp: nextAcp,
          });
        } catch (error) {
          return writeError(c, 400, errorMessage(error));
        }
      }

      const spaceCtx = withRequestSpace(ctx, c);
      const targetSpaceId = spaceCtx.spaceId || DEFAULT_SPACE_ID;
      const spacePatch: {
        structure_policy_mode?: string;
        open_auto_folder_domains?: string[] | null;
        ingest_review_mode?: string;
        archive_default_sync_policy?: "" | ArchiveDefaultSyncPolicy;
        doc_language?: "" | DocLanguage;
      } = {};
      if ("space_structure_policy_mode" in req) {
        const rawMode = parseSettingsValue(req.space_structure_policy_mode).trim();
        if (!rawMode) {
          spacePatch.structure_policy_mode = "";
        } else {
          try {
            spacePatch.structure_policy_mode = parseStructurePolicyMode(rawMode);
          } catch (error) {
            return writeError(c, 400, errorMessage(error));
          }
        }
      }
      if ("open_auto_folder_domains" in req) {
        const rawDomains = req.open_auto_folder_domains;
        if (rawDomains === null || rawDomains === "") {
          spacePatch.open_auto_folder_domains = null;
        } else if (Array.isArray(rawDomains) && rawDomains.every((item) => typeof item === "string")) {
          try {
            spacePatch.open_auto_folder_domains = normalizeOpenAutoFolderDomains(rawDomains);
          } catch (error) {
            return writeError(c, 400, errorMessage(error));
          }
        } else {
          return writeError(c, 400, "open_auto_folder_domains must be a string array or null");
        }
      }
      if ("space_ingest_review_mode" in req) {
        try {
          spacePatch.ingest_review_mode = parseIngestReviewMode(
            parseSettingsValue(req.space_ingest_review_mode),
            { allowEmpty: true },
          );
        } catch (error) {
          return writeError(c, 400, errorMessage(error));
        }
      }
      if ("space_archive_default_sync_policy" in req) {
        try {
          spacePatch.archive_default_sync_policy = parseSpaceArchiveDefaultSyncPolicy(
            parseSettingsValue(req.space_archive_default_sync_policy),
          );
        } catch (error) {
          return writeError(c, 400, errorMessage(error));
        }
      }
      if ("space_doc_language" in req) {
        try {
          spacePatch.doc_language = parseDocLanguage(
            parseSettingsValue(req.space_doc_language),
            { allowEmpty: true },
          );
        } catch (error) {
          return writeError(c, 400, errorMessage(error));
        }
      }

      for (const [key, raw] of Object.entries(req)) {
        if (!ALLOWED_KEYS.has(key) || key === CONFIG_HARNIX_SETTINGS) continue;
        let value: string;
        try {
          value = parseSettingsValue(raw);
          if (key === "activity_logs_max_count") parseActivityMaxCount(value);
          if (key === "ingest_job_events_max_count") parseJobEventsMaxCount(value);
          if (key === "session_message_events_max_count") parseSessionMsgEventsMaxCount(value);
          if (key === "mcp_servers_json") value = validateAndCanonicalizeMcpJson(value);
          if ((key === "ui_language" || key === "doc_language") && value !== "zh" && value !== "en") {
            throw new Error(`${key} must be 'zh' or 'en'`);
          }
          if (key === CONFIG_GLOBAL_RULES) validateSpaceRuleText("global_rules", value);
          if (key === "rules_supplement") validateRulesSupplement(value);
          if (key === CONFIG_STRUCTURE_POLICY_MODE) {
            value = parseStructurePolicyMode(value);
          }
          if (key === CONFIG_INGEST_REVIEW_MODE) {
            value = parseIngestReviewMode(value) || DEFAULT_INGEST_REVIEW_MODE;
          }
          if (key === CONFIG_ARCHIVE_DEFAULT_SYNC_POLICY) {
            value = parseArchiveDefaultSyncPolicy(value, { allowEmpty: true });
          }
          if (key === CONFIG_ARCHIVE_SYNC_DEBOUNCE_SECONDS) {
            value = String(parseArchiveSyncDebounceSeconds(value));
          }
          if (key === CONFIG_AUTO_CLUSTER_MODE) {
            const clean = value.trim().toLowerCase() || DEFAULT_AUTO_CLUSTER_MODE;
            if (clean !== "off" && clean !== "suggest" && clean !== "auto") {
              throw new Error("auto_cluster_mode must be 'off', 'suggest', or 'auto'");
            }
            value = clean;
          }
          if (key === CONFIG_AUTO_CLUSTER_MIN_SIZE) {
            const parsed = Number.parseInt(value.trim() || String(DEFAULT_AUTO_CLUSTER_MIN_SIZE_CONFIG), 10);
            if (!Number.isFinite(parsed) || parsed < 2 || parsed > 20) {
              throw new Error("auto_cluster_min_size must be an integer between 2 and 20");
            }
            value = String(parsed);
          }
          if (key === CONFIG_AUTO_CLUSTER_OVERCROWDED_THRESHOLD) {
            const parsed = Number.parseInt(
              value.trim() || String(DEFAULT_AUTO_CLUSTER_OVERCROWDED_THRESHOLD_CONFIG),
              10,
            );
            if (!Number.isFinite(parsed) || parsed < 5 || parsed > 100) {
              throw new Error("auto_cluster_overcrowded_threshold must be an integer between 5 and 100");
            }
            value = String(parsed);
          }
          if (key === CONFIG_AUTO_CLUSTER_DEBOUNCE_SECONDS) {
            const parsed = Number.parseInt(value.trim() || String(DEFAULT_AUTO_CLUSTER_DEBOUNCE_SECONDS), 10);
            if (!Number.isFinite(parsed) || parsed < 0 || parsed > 600) {
              throw new Error("auto_cluster_debounce_seconds must be an integer between 0 and 600");
            }
            value = String(parsed);
          }
          if (
            key === CONFIG_SESSION_TOOL_LOOP_MAX_ROUNDS_INGEST ||
            key === CONFIG_SESSION_TOOL_LOOP_MAX_ROUNDS_QA ||
            key === CONFIG_SESSION_TOOL_LOOP_MAX_ROUNDS_ORGANIZE
          ) {
            parseToolLoopMaxRounds(value);
          }
          if (key === CONFIG_SESSION_TOOL_LOOP_MAX_CALLS_PER_ROUND) parseToolLoopMaxCallsPerRound(value);
          if (key === CONFIG_EMBEDDING_DIM && value !== "") {
            const parsed = Number.parseInt(value, 10);
            if (!Number.isFinite(parsed) || parsed < 1 || parsed > 8192) {
              throw new Error("embedding_dim must be an integer between 1 and 8192");
            }
          }
          if (key === CONFIG_EMBEDDING_AUTO_ENABLED) {
            value = parseEmbeddingAutoEnabled(value, true) ? "true" : "false";
          }
          if (key === CONFIG_EMBEDDING_MIN_COSINE) {
            value = value.trim() === "" ? "" : String(parseEmbeddingMinCosine(value, true));
          }
          if (key === CONFIG_API_TOKEN) {
            value = value.trim();
            validateApiToken(value);
          }
          if (key === CONFIG_ARCHIVE_INLINE_MAX_BYTES) {
            value = String(parseArchiveInlineMaxBytes(value));
          }
          if (key === CONFIG_ARCHIVE_STORAGE_BACKEND) {
            value = value.trim().toLowerCase() || "local";
            if (value !== "local" && value !== "s3") {
              throw new Error("archive_storage_backend must be 'local' or 's3'");
            }
          }
          if (key === CONFIG_ARCHIVE_S3_FORCE_PATH_STYLE) {
            value = value.trim().toLowerCase() === "true" || value.trim() === "1" ? "true" : "false";
          }
          if (key === "job_parallel_enabled") {
            const flag = value.trim().toLowerCase();
            if (flag !== "true" && flag !== "false" && flag !== "1" && flag !== "0") {
              throw new Error("job_parallel_enabled must be true or false");
            }
            value = flag === "true" || flag === "1" ? "true" : "false";
          }
          if (key === "job_max_concurrent") {
            const parsed = Number(value);
            if (!Number.isInteger(parsed) || parsed < MIN_CONCURRENT_JOBS || parsed > MAX_CONCURRENT_JOBS) {
              throw new Error(
                `job_max_concurrent must be an integer between ${MIN_CONCURRENT_JOBS} and ${MAX_CONCURRENT_JOBS}`,
              );
            }
            value = String(parsed);
          }
          if (
            (key === CONFIG_ARCHIVE_S3_ACCESS_KEY_ID ||
              key === CONFIG_ARCHIVE_S3_SECRET_ACCESS_KEY ||
              key === CONFIG_HELA_NOTIFY_API_KEY) &&
            !value.trim()
          ) {
            // Keep existing secret when form leaves password field blank unless explicitly cleared via separate action.
            continue;
          }
          if (key === CONFIG_HELA_NOTIFY_ENABLED) {
            const flag = value.trim().toLowerCase();
            if (flag !== "true" && flag !== "false" && flag !== "1" && flag !== "0") {
              throw new Error("hela_notify_enabled must be true or false");
            }
            value = flag === "true" || flag === "1" ? "true" : "false";
          }
          if (key === CONFIG_PUBLIC_WIKI_ENABLED) {
            const flag = value.trim().toLowerCase();
            if (flag !== "true" && flag !== "false" && flag !== "1" && flag !== "0") {
              throw new Error("public_wiki_enabled must be true or false");
            }
            value = flag === "true" || flag === "1" ? "true" : "false";
          }
          if (key === CONFIG_MCP_ENABLED || key === CONFIG_MCP_ALLOW_WRITE) {
            const flag = value.trim().toLowerCase();
            if (flag !== "true" && flag !== "false" && flag !== "1" && flag !== "0") {
              throw new Error(`${key} must be true or false`);
            }
            value = flag === "true" || flag === "1" ? "true" : "false";
          }
          if (key === CONFIG_HELA_NOTIFY_BASE_URL) {
            value = normalizeHelaBaseUrl(value);
          }
          if (key === CONFIG_HELA_NOTIFY_EVENTS) {
            const eventsRaw = Array.isArray(raw) ? raw.map((item) => String(item)).join(",") : value;
            value = formatHelaNotifyEvents(parseHelaNotifyEvents(eventsRaw));
          }
        } catch (error) {
          return writeError(c, 400, errorMessage(error));
        }
        try {
          await ctx.db.setConfig(key, value);
        } catch (error) {
          return writeError(c, 500, errorMessage(error));
        }
      }

      if (Object.keys(spacePatch).length > 0 && typeof ctx.db.updateSpace === "function") {
        try {
          await ctx.db.updateSpace(targetSpaceId, spacePatch);
        } catch (error) {
          return writeError(c, 500, errorMessage(error));
        }
      }

      if (pendingHarnessSettings) {
        try {
          await saveHarnixSettings(ctx.db, pendingHarnessSettings);
          if (pendingHarnessSettings.defaultKind === "native" || pendingHarnessSettings.defaultKind === "pi") {
            const bound = pendingHarnessSettings[pendingHarnessSettings.defaultKind];
            if (!("last_instance_id" in req) && bound.providerInstanceId) {
              await ctx.db.setConfig("last_instance_id", bound.providerInstanceId);
            }
            if (!("last_model" in req) && bound.model) {
              await ctx.db.setConfig("last_model", bound.model);
            }
          }
        } catch (error) {
          return writeError(c, 500, errorMessage(error));
        }
      } else if ("last_instance_id" in req || "last_model" in req) {
        try {
          const current = await loadHarnixSettings(ctx.db);
          if (current.defaultKind === "native" || current.defaultKind === "pi") {
            const nextInstanceId =
              "last_instance_id" in req
                ? parseSettingsValue(req.last_instance_id).trim()
                : current[current.defaultKind].providerInstanceId;
            const nextModel =
              "last_model" in req
                ? parseSettingsValue(req.last_model).trim()
                : current[current.defaultKind].model;
            const updatedKind = {
              ...current[current.defaultKind],
              ...(nextInstanceId ? { providerInstanceId: nextInstanceId } : {}),
              ...(nextModel ? { model: nextModel } : {}),
            };
            await saveHarnixSettings(ctx.db, {
              ...current,
              [current.defaultKind]: updatedKind,
            });
          }
        } catch (error) {
          return writeError(c, 500, errorMessage(error));
        }
      }

      if ("activity_logs_max_count" in req) {
        try {
          await trimActivityLogs(ctx);
        } catch (error) {
          return writeError(c, 500, errorMessage(error));
        }
      }
      if ("ingest_job_events_max_count" in req) {
        try {
          const maxN = parseJobEventsMaxCount(parseSettingsValue(req.ingest_job_events_max_count));
          await ctx.db.trimAllIngestJobEvents(maxN);
        } catch (error) {
          return writeError(c, 500, errorMessage(error));
        }
      }

      if (CONFIG_PUBLIC_WIKI_ENABLED in req) {
        const nextFlag = parseSettingsValue(req[CONFIG_PUBLIC_WIKI_ENABLED]).trim().toLowerCase();
        const enabled = nextFlag === "true" || nextFlag === "1";
        await recordSync(ctx.db, {
          level: "info",
          category: "system",
          action: "public_wiki_toggled",
          message: enabled ? "已开启全局公开只读访问（Public Wiki）" : "已关闭全局公开只读访问（Public Wiki）",
          source: "api",
          details: { enabled },
        });
      }

      if (CONFIG_MCP_ENABLED in req || CONFIG_MCP_ALLOW_WRITE in req) {
        const enabledRaw = (await ctx.db.getConfig(CONFIG_MCP_ENABLED).catch(() => "")).trim().toLowerCase();
        const writeRaw = (await ctx.db.getConfig(CONFIG_MCP_ALLOW_WRITE).catch(() => "")).trim().toLowerCase();
        const mcpEnabled = enabledRaw === "true" || enabledRaw === "1";
        const mcpAllowWrite = writeRaw === "true" || writeRaw === "1";
        await recordSync(ctx.db, {
          level: "info",
          category: "system",
          action: "mcp_settings_updated",
          message: `已更新远程 MCP 设置（启用：${mcpEnabled ? "是" : "否"}，允许写入：${mcpAllowWrite ? "是" : "否"}）`,
          source: "api",
          details: { mcp_enabled: mcpEnabled, mcp_allow_write: mcpAllowWrite },
        });
      }

      if (
        CONFIG_EMBEDDING_INSTANCE_ID in req ||
        CONFIG_EMBEDDING_MODEL in req ||
        CONFIG_EMBEDDING_DIM in req ||
        CONFIG_EMBEDDING_AUTO_ENABLED in req
      ) {
        ctx.wakeEmbeddingWorker?.({ resetBackoff: true });
      }

      return getSettings(c);
    },

    async updateLastModel(c: Context): Promise<Response> {
      const req = await readJsonBody<{ instance_id?: string; model?: string }>(c);
      if (!req) return writeError(c, 400, "invalid request body");
      if (!req.instance_id || !req.model) {
        return writeError(c, 400, "instance_id and model are required");
      }
      try {
        await ctx.db.setConfig("last_instance_id", req.instance_id);
        await ctx.db.setConfig("last_model", req.model);
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
      return writeJson(c, 200, {
        last_instance_id: req.instance_id,
        last_model: req.model,
      });
    },

    async listActivityLogs(c: Context): Promise<Response> {
      const limit = parseQueryInt(c, "limit", 50);
      const offset = parseQueryInt(c, "offset", 0);
      const category = c.req.query("category") ?? "";
      const level = c.req.query("level") ?? "";
      try {
        const db = withRequestSpace(ctx, c).db;
        const logs = await db.listActivityLogs({ limit, offset, category, level });
        const total = await db.countActivityLogs(category, level);
        return writeJson(c, 200, {
          logs,
          total,
          limit,
          offset,
          has_more: offset + logs.length < total,
        });
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async deleteAllActivityLogs(c: Context): Promise<Response> {
      try {
        const db = withRequestSpace(ctx, c).db;
        const deleted = await db.deleteAllActivityLogs();
        await recordSync(db, {
          level: "info",
          category: "system",
          action: "logs_cleared",
          message: "已清空全部系统日志",
          source: "api",
          details: { deleted_count: deleted },
        });
        return writeJson(c, 200, { deleted_count: deleted });
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async checkMcpStatus(c: Context): Promise<Response> {
      let raw = "";
      const body = await readJsonBody<{ mcp_servers_json?: string }>(c);
      if (body) raw = body.mcp_servers_json ?? "";
      if (!raw.trim()) {
        try {
          raw = await ctx.db.getConfig("mcp_servers_json");
        } catch (error) {
          return writeError(c, 500, errorMessage(error));
        }
      }
      let cfg;
      try {
        cfg = mcpConfig.parseConfig(raw);
      } catch (error) {
        return writeError(c, 400, errorMessage(error));
      }
      const { checkServers } = await import("../mcp/check.js");
      return writeJson(c, 200, { servers: await checkServers(cfg, c.req.raw.signal) });
    },

    async listHarnessDescriptors(c: Context): Promise<Response> {
      return writeJson(c, 200, { descriptors: getBuiltInHarnessDescriptors() });
    },

    async checkHarness(c: Context): Promise<Response> {
      const body =
        (await readJsonBody<{
          kind?: HarnessKind;
          harnix_settings?: unknown;
          instance_id?: string;
          model?: string;
          acp_agent_id?: string;
        }>(c)) ?? {};

      let settings: HarnixSettings;
      try {
        settings =
          body.harnix_settings !== undefined
            ? normalizeHarnixSettings(body.harnix_settings)
            : await loadHarnixSettings(ctx.db);
      } catch (error) {
        return writeError(c, 400, errorMessage(error));
      }

      const kind = body.kind ?? settings.defaultKind;
      if (kind !== "native" && kind !== "pi" && kind !== "acp") {
        return writeError(c, 400, "kind must be native, pi, or acp");
      }

      if (kind === "native" || kind === "pi") {
        const bound = kind === "pi" ? settings.pi : settings.native;
        const instanceId = (
          body.instance_id ??
          bound.providerInstanceId ??
          (await ctx.db.getConfig("last_instance_id"))
        ).trim();
        const model = (
          body.model ??
          bound.model ??
          (await ctx.db.getConfig("last_model"))
        ).trim();
        let provider;
        try {
          provider = await resolveProviderCredentials(ctx.db, instanceId, model);
        } catch (error) {
          return writeJson(c, 200, {
            kind,
            ok: false,
            status: "error",
            message: errorMessage(error),
          });
        }
        const result = await probeHarness({
          kind,
          settings,
          provider,
          signal: c.req.raw.signal,
        });
        return writeJson(c, 200, result);
      }

      const result = await probeHarness({
        kind: "acp",
        settings,
        acpAgentId: body.acp_agent_id,
        cwd: ctx.workspace || process.cwd(),
        signal: c.req.raw.signal,
      });
      return writeJson(c, 200, result);
    },

    async listAcpAgents(c: Context): Promise<Response> {
      let settings: HarnixSettings;
      try {
        settings = await loadHarnixSettings(ctx.db);
      } catch (error) {
        return writeJson(c, 200, { agents: [], config_error: errorMessage(error) });
      }
      const redacted = redactAcpAgents(settings.acp);
      const agents = await Promise.all(
        redacted.map(async (agent) => {
          const found = await lookPath(agent.command);
          return {
            id: agent.id,
            name: agent.name,
            enabled: agent.enabled,
            command: agent.command,
            args: [...agent.args],
            env_passthrough: [...agent.envPassthrough],
            cwd_policy: agent.cwdPolicy,
            init_timeout_ms: agent.initTimeoutMs,
            prompt_timeout_ms: agent.promptTimeoutMs,
            idle_timeout_ms: agent.idleTimeoutMs,
            permission: {
              mode: agent.permission.mode,
              allow_read: agent.permission.allowRead,
              allow_search: agent.permission.allowSearch,
              allow_fetch: agent.permission.allowFetch,
              allow_write: agent.permission.allowWrite,
              allow_execute: agent.permission.allowExecute,
            },
            available: Boolean(found),
            unavailable_reason: found ? "" : `命令 ${agent.command} 未找到（PATH 中不可用）`,
          };
        }),
      );
      return writeJson(c, 200, { agents });
    },

    async checkAcpAgents(c: Context): Promise<Response> {
      const body = await readJsonBody<{ acp_agents_json?: string }>(c);
      let settings: HarnixSettings;
      try {
        settings = await loadHarnixSettings(ctx.db);
        if (body?.acp_agents_json !== undefined) {
          const acp = legacyAcpJsonToAcpSettings(
            body.acp_agents_json,
            settings.acp.defaultAgentId,
            settings.acp.maxConcurrentSessions,
          );
          settings = normalizeHarnixSettings({ ...settings, acp });
        }
      } catch (error) {
        return writeError(c, 400, errorMessage(error));
      }
      const probe = await probeHarness({
        kind: "acp",
        settings,
        cwd: ctx.workspace || process.cwd(),
        signal: c.req.raw.signal,
      });
      const agents = (probe.details ?? []).map((d) => ({
        id: d.id,
        name: d.name,
        enabled: d.status !== "disabled",
        status: d.status,
        ...(d.code ? { code: d.code } : {}),
        ...(d.message ? { message: d.message } : {}),
        ...(d.agentName ? { agent_name: d.agentName } : {}),
        ...(d.agentVersion ? { agent_version: d.agentVersion } : {}),
        ...(d.protocolVersion !== undefined ? { protocol_version: d.protocolVersion } : {}),
      }));
      return writeJson(c, 200, { agents });
    },

    async checkArchiveStorage(c: Context): Promise<Response> {
      const body = (await readJsonBody<Record<string, unknown>>(c)) ?? {};
      const override: Record<string, string> = {};
      if (!isApiKeyRequest(c) && getAuthContext(c).canAccessGlobalSettings) {
        const candidateKeys = [
          CONFIG_ARCHIVE_STORAGE_BACKEND,
          CONFIG_ARCHIVE_LOCAL_DIR,
          CONFIG_ARCHIVE_S3_ENDPOINT,
          CONFIG_ARCHIVE_S3_REGION,
          CONFIG_ARCHIVE_S3_BUCKET,
          CONFIG_ARCHIVE_S3_PREFIX,
          CONFIG_ARCHIVE_S3_ACCESS_KEY_ID,
          CONFIG_ARCHIVE_S3_SECRET_ACCESS_KEY,
          CONFIG_ARCHIVE_S3_FORCE_PATH_STYLE,
        ];
        for (const key of candidateKeys) {
          if (key in body && body[key] !== undefined && body[key] !== null) {
            const parsed = parseSettingsValue(body[key]);
            if (
              (key === CONFIG_ARCHIVE_S3_ACCESS_KEY_ID || key === CONFIG_ARCHIVE_S3_SECRET_ACCESS_KEY) &&
              !parsed.trim()
            ) {
              continue;
            }
            override[key] = parsed;
          }
        }
      }
      try {
        const storage = new ArchiveStorageService(ctx.db, ctx.workspace);
        const result = await storage.checkConnectivity(override);
        return writeJson(c, 200, result);
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async testHelaNotification(c: Context): Promise<Response> {
      if (isApiKeyRequest(c)) {
        return writeError(c, 403, "api key cannot test notification credentials");
      }
      if (!getAuthContext(c).canAccessGlobalSettings) {
        return writeError(c, 403, "forbidden: global admin required");
      }
      const body = (await readJsonBody<Record<string, unknown>>(c)) ?? {};
      const override: { baseUrl?: string; apiKey?: string } = {};
      if (CONFIG_HELA_NOTIFY_BASE_URL in body && body[CONFIG_HELA_NOTIFY_BASE_URL] !== undefined) {
        const rawUrl = parseSettingsValue(body[CONFIG_HELA_NOTIFY_BASE_URL]).trim();
        if (rawUrl) {
          try {
            override.baseUrl = normalizeHelaBaseUrl(rawUrl);
          } catch (error) {
            return writeError(c, 400, errorMessage(error));
          }
        }
      }
      if (CONFIG_HELA_NOTIFY_API_KEY in body && body[CONFIG_HELA_NOTIFY_API_KEY] !== undefined) {
        const rawKey = parseSettingsValue(body[CONFIG_HELA_NOTIFY_API_KEY]).trim();
        if (rawKey) override.apiKey = rawKey;
      }
      try {
        const result = await sendHelaTestNotification(ctx.db, override);
        return writeJson(c, 200, result);
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
