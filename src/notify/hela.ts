import { logger } from "../logger.js";
import type { Store } from "../store/interfaces.js";
import {
  CONFIG_HELA_NOTIFY_API_KEY,
  CONFIG_HELA_NOTIFY_BASE_URL,
  CONFIG_HELA_NOTIFY_ENABLED,
  CONFIG_HELA_NOTIFY_EVENTS,
  DEFAULT_HELA_NOTIFY_EVENTS,
} from "../store/types.js";

export type HelaNotifyEventType = "ingest_failed" | "server_error";
export type HelaNotifyLevel = "info" | "success" | "warning" | "error";
export type HelaMetaModule = "ingest" | "server" | "test";
export type HelaMetaTrigger = "event" | "manual" | "system";
export type HelaMetaSubjectKind = "space" | "general";
export type HelaMetaFieldTone = "default" | "muted" | "info" | "success" | "warning" | "error";
export type HelaMetaActionStyle = "primary" | "default" | "danger";

export const ALL_HELA_NOTIFY_EVENTS: readonly HelaNotifyEventType[] = [
  "ingest_failed",
  "server_error",
];

const RETIRED_HELA_NOTIFY_EVENTS = new Set<string>(["review_required"]);

const VALID_EVENT_SET = new Set<string>(ALL_HELA_NOTIFY_EVENTS);
const VALID_LEVEL_SET = new Set<HelaNotifyLevel>(["info", "success", "warning", "error"]);
const VALID_MODULE_SET = new Set<HelaMetaModule>(["ingest", "server", "test"]);
const VALID_TRIGGER_SET = new Set<HelaMetaTrigger>(["event", "manual", "system"]);
const VALID_FIELD_TONE_SET = new Set<HelaMetaFieldTone>([
  "default",
  "muted",
  "info",
  "success",
  "warning",
  "error",
]);
const VALID_ACTION_STYLE_SET = new Set<HelaMetaActionStyle>(["primary", "default", "danger"]);

const HELA_SOURCE = "llmwiki" as const;
const DEDUPE_WINDOW_MS = 60_000;
const REQUEST_TIMEOUT_MS = 8_000;
const RETRY_DELAY_MS = 500;
const MAX_TITLE_CHARS = 200;
const MAX_CONTENT_CHARS = 2_000;
const MAX_GROUP_KEY_CHARS = 128;
const MAX_TAGS = 10;
const MAX_TAG_CHARS = 32;
const MAX_META_BYTES = 16 * 1024;
const MAX_META_SUMMARY_CHARS = 200;
const MAX_META_EVENT_TYPE_CHARS = 64;
const MAX_META_SUBJECT_NAME_CHARS = 80;
const MAX_META_SUBJECT_ID_CHARS = 64;
const MAX_META_URL_CHARS = 512;
const MAX_META_FIELDS = 8;
const MAX_META_FIELD_LABEL_CHARS = 24;
const MAX_META_FIELD_VALUE_CHARS = 120;
const MAX_META_ACTIONS = 3;
const MAX_META_ACTION_LABEL_CHARS = 24;

export interface HelaMessageSender {
  app: typeof HELA_SOURCE;
  module?: HelaMetaModule;
  trigger?: HelaMetaTrigger;
}

export interface HelaMessageSubject {
  kind?: HelaMetaSubjectKind;
  name?: string;
  host?: string;
  id?: string;
  url?: string;
}

export interface HelaMessageField {
  label: string;
  value: string;
  tone?: HelaMetaFieldTone;
  mono?: boolean;
}

export interface HelaMessageAction {
  label: string;
  url: string;
  style?: HelaMetaActionStyle;
}

export interface HelaMessageMeta {
  version: 1;
  sender?: HelaMessageSender;
  subject?: HelaMessageSubject;
  summary?: string;
  eventType?: string;
  occurredAt?: string;
  fields?: HelaMessageField[];
  actions?: HelaMessageAction[];
}

export interface HelaNotifyOverrides {
  enabled?: boolean | string;
  baseUrl?: string;
  apiKey?: string;
  events?: string;
}

export interface ResolvedHelaConfig {
  enabled: boolean;
  baseUrl: string;
  apiKey: string;
  events: HelaNotifyEventType[];
  source: "settings" | "env" | "none";
}

export interface HelaNotifyEvent {
  type: HelaNotifyEventType;
  title: string;
  content: string;
  level?: HelaNotifyLevel;
  summary?: string;
  module?: HelaMetaModule;
  trigger?: HelaMetaTrigger;
  fields?: HelaMessageField[];
  url?: string;
  actions?: HelaMessageAction[];
  tags?: string[];
  dedupeKey?: string;
  spaceId?: string;
  redactedContent?: string;
}

export interface HelaNotifyTestResult {
  ok: boolean;
  status?: number;
  message_id?: string;
  target: string;
  message: string;
}

export interface HelaFetchOptions {
  fetchImpl?: typeof fetch;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  retryDelayMs?: number;
}

interface HelaMessagePayload {
  title: string;
  source: typeof HELA_SOURCE;
  level: HelaNotifyLevel;
  groupKey: string;
  tags: string[];
  format: "markdown";
  content: string;
  meta?: HelaMessageMeta;
}

const dedupeTimestamps = new Map<string, number>();

export function resetHelaNotifyDedupeForTests(): void {
  dedupeTimestamps.clear();
}

export function normalizeHelaBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("hela_notify_base_url must be a valid http(s) URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("hela_notify_base_url must use http:// or https://");
  }
  return trimmed;
}

export function parseHelaNotifyEvents(raw: string): HelaNotifyEventType[] {
  const trimmed = raw.trim();
  if (!trimmed) {
    return [...ALL_HELA_NOTIFY_EVENTS];
  }
  if (trimmed.toLowerCase() === "none") {
    return [];
  }
  const seen = new Set<HelaNotifyEventType>();
  const result: HelaNotifyEventType[] = [];
  for (const part of trimmed.split(",")) {
    const token = part.trim().toLowerCase();
    if (!token || RETIRED_HELA_NOTIFY_EVENTS.has(token)) continue;
    if (!VALID_EVENT_SET.has(token)) {
      throw new Error(`unsupported hela_notify_events item: "${token}"`);
    }
    const typed = token as HelaNotifyEventType;
    if (!seen.has(typed)) {
      seen.add(typed);
      result.push(typed);
    }
  }
  return result;
}

export function formatHelaNotifyEvents(events: HelaNotifyEventType[]): string {
  if (events.length === 0) return "none";
  return events.join(",");
}

async function safeGetConfig(db: Store | null | undefined, key: string): Promise<string> {
  if (!db || typeof db.getConfig !== "function") return "";
  try {
    return (await db.getConfig(key)) ?? "";
  } catch {
    return "";
  }
}

function parseBoolString(raw: string): boolean | null {
  const value = raw.trim().toLowerCase();
  if (value === "true" || value === "1") return true;
  if (value === "false" || value === "0") return false;
  return null;
}

export async function resolveHelaConfig(
  db: Store | null | undefined,
  overrides: HelaNotifyOverrides = {},
  env: NodeJS.ProcessEnv = process.env,
): Promise<ResolvedHelaConfig> {
  const [dbEnabledRaw, dbBaseRaw, dbKeyRaw, dbEventsRaw] = await Promise.all([
    safeGetConfig(db, CONFIG_HELA_NOTIFY_ENABLED),
    safeGetConfig(db, CONFIG_HELA_NOTIFY_BASE_URL),
    safeGetConfig(db, CONFIG_HELA_NOTIFY_API_KEY),
    safeGetConfig(db, CONFIG_HELA_NOTIFY_EVENTS),
  ]);

  const envBaseRaw = (env.LLMWIKI_HELA_API_BASE ?? "").trim();
  const envKeyRaw = (env.LLMWIKI_HELA_API_KEY ?? "").trim();
  const envEnabledRaw = (env.LLMWIKI_HELA_NOTIFY_ENABLED ?? "").trim();

  const rawBase =
    overrides.baseUrl !== undefined
      ? overrides.baseUrl
      : dbBaseRaw.trim() || envBaseRaw;
  let baseUrl = "";
  if (rawBase.trim()) {
    try {
      baseUrl = normalizeHelaBaseUrl(rawBase);
    } catch {
      baseUrl = "";
    }
  }

  const apiKey =
    overrides.apiKey !== undefined && overrides.apiKey.trim()
      ? overrides.apiKey.trim()
      : dbKeyRaw.trim() || envKeyRaw;

  let source: "settings" | "env" | "none" = "none";
  if (dbBaseRaw.trim() || dbKeyRaw.trim() || dbEnabledRaw.trim()) {
    source = "settings";
  } else if (envBaseRaw || envKeyRaw || envEnabledRaw) {
    source = "env";
  }

  let enabled = false;
  if (overrides.enabled !== undefined) {
    enabled =
      typeof overrides.enabled === "boolean"
        ? overrides.enabled
        : (parseBoolString(overrides.enabled) ?? false);
  } else {
    const dbEnabled = parseBoolString(dbEnabledRaw);
    if (dbEnabled !== null) {
      enabled = dbEnabled;
    } else {
      const envEnabled = parseBoolString(envEnabledRaw);
      if (envEnabled === false) {
        enabled = false;
      } else if (envEnabled === true || (Boolean(envBaseRaw) && Boolean(envKeyRaw))) {
        enabled = true;
      }
    }
  }

  let events: HelaNotifyEventType[] = [...ALL_HELA_NOTIFY_EVENTS];
  const rawEvents = overrides.events !== undefined ? overrides.events : dbEventsRaw || DEFAULT_HELA_NOTIFY_EVENTS;
  try {
    events = parseHelaNotifyEvents(rawEvents);
  } catch {
    events = [...ALL_HELA_NOTIFY_EVENTS];
  }

  return { enabled, baseUrl, apiKey, events, source };
}

function truncateChars(value: string, max: number): string {
  const chars = [...value.trim()];
  if (chars.length <= max) return chars.join("");
  if (max <= 1) return chars.slice(0, max).join("");
  return `${chars.slice(0, max - 1).join("")}…`;
}

function cleanSingleLine(value: string): string {
  return value
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[\x00-\x1f\x7f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function truncateSingleLine(value: string, max: number): string {
  return truncateChars(cleanSingleLine(value), max);
}

function stripRedundantTitlePrefixes(raw: string): string {
  let out = cleanSingleLine(raw);
  const prefixPattern = /^(?:\[(?:llmwiki|space:[^\]]+)\]|【(?:llmwiki|space:[^】]+)】)\s*/i;
  while (prefixPattern.test(out)) {
    out = out.replace(prefixPattern, "").trim();
  }
  return out;
}

function eventDisplayLabel(type: HelaNotifyEventType): string {
  switch (type) {
    case "ingest_failed":
      return "摄入任务失败";
    case "server_error":
      return "服务端异常";
  }
}

function resolveEventLevel(event: HelaNotifyEvent): HelaNotifyLevel {
  if (event.level && VALID_LEVEL_SET.has(event.level)) {
    return event.level;
  }
  switch (event.type) {
    case "ingest_failed":
    case "server_error":
      return "error";
  }
}

function levelToTone(level: HelaNotifyLevel): HelaMetaFieldTone {
  switch (level) {
    case "error":
      return "error";
    case "warning":
      return "warning";
    case "success":
      return "success";
    case "info":
      return "info";
  }
}

function resolveEventModule(event: HelaNotifyEvent): HelaMetaModule {
  if (event.module && VALID_MODULE_SET.has(event.module)) {
    return event.module;
  }
  return event.type === "ingest_failed" ? "ingest" : "server";
}

function resolveEventTrigger(event: HelaNotifyEvent): HelaMetaTrigger {
  if (event.trigger && VALID_TRIGGER_SET.has(event.trigger)) {
    return event.trigger;
  }
  return event.type === "ingest_failed" ? "event" : "system";
}

function buildGroupKey(spaceId: string, eventType: string): string {
  const spacePart = cleanSingleLine(spaceId).replace(/\s+/g, "-") || "global";
  const eventPart = cleanSingleLine(eventType).replace(/\s+/g, "_") || "event";
  const raw = `${HELA_SOURCE}:${spacePart}:${eventPart}`;
  const chars = [...raw];
  return chars.length <= MAX_GROUP_KEY_CHARS ? raw : chars.slice(0, MAX_GROUP_KEY_CHARS).join("");
}

function sanitizeTag(raw: string): string {
  let tag = raw
    .replace(/[\x00-\x1f\x7f]/g, "")
    .replace(/[,，]/g, " ")
    .trim()
    .replace(/^#+/, "")
    .trim();
  if (!tag || tag === "__untagged__") return "";
  const chars = [...tag];
  if (chars.length > MAX_TAG_CHARS) {
    tag = chars.slice(0, MAX_TAG_CHARS).join("").trim();
  }
  return tag === "__untagged__" ? "" : tag;
}

function containsRedactionTerm(text: string, terms: string[]): boolean {
  if (!text || terms.length === 0) return false;
  const lower = text.toLowerCase();
  for (const term of terms) {
    const clean = term.trim();
    if (!clean) continue;
    if (lower.includes(clean.toLowerCase())) {
      return true;
    }
  }
  return false;
}

function buildTags(
  spaceId: string,
  extraTags: string[] = [],
  redactionTerms: string[] = [],
): string[] {
  const candidates: string[] = [];
  const cleanSpaceId = sanitizeTag(spaceId);
  if (cleanSpaceId === "work") {
    candidates.push("work");
  }
  candidates.push(HELA_SOURCE, "知识库");
  if (cleanSpaceId) {
    candidates.push(cleanSpaceId);
  }
  for (const raw of extraTags) {
    if (containsRedactionTerm(raw, redactionTerms)) continue;
    candidates.push(raw);
  }

  const seen = new Set<string>();
  const tags: string[] = [];
  for (const raw of candidates) {
    const tag = sanitizeTag(raw);
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    tags.push(tag);
    if (tags.length >= MAX_TAGS) break;
  }
  return tags;
}

function normalizeOptionalHttpUrl(raw: string | undefined): string {
  const s = (raw ?? "").trim();
  if (!s) return "";
  if (/[\x00-\x1f\x7f]/.test(s)) return "";
  if ([...s].length > MAX_META_URL_CHARS) return "";
  try {
    const parsed = new URL(s);
    if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || !parsed.host) {
      return "";
    }
    return s;
  } catch {
    return "";
  }
}

function deriveSummaryFromMarkdown(content: string, fallback: string): string {
  const lines = content
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/^\s*(?:[-*+]\s+|\d+\.\s+|#{1,6}\s+|>\s*)/, "")
        .replace(/`([^`]*)`/g, "$1")
        .replace(/\*\*([^*]*)\*\*/g, "$1")
        .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
        .trim(),
    )
    .filter(Boolean);
  const combined = lines.join("；");
  return truncateSingleLine(combined || fallback, MAX_META_SUMMARY_CHARS);
}

function applyRedactionTerms(text: string, terms: string[]): string {
  let out = text;
  for (const term of terms) {
    const clean = term.trim();
    if (!clean) continue;
    const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(escaped, "gi"), "<REDACTED>");
  }
  return out;
}

function sanitizeFields(
  rawFields: HelaMessageField[],
  redactionTerms: string[] = [],
): HelaMessageField[] {
  const out: HelaMessageField[] = [];
  for (const item of rawFields) {
    const labelText = redactionTerms.length > 0 ? applyRedactionTerms(item.label, redactionTerms) : item.label;
    const valueText = redactionTerms.length > 0 ? applyRedactionTerms(item.value, redactionTerms) : item.value;
    const label = truncateSingleLine(labelText, MAX_META_FIELD_LABEL_CHARS);
    const value = truncateSingleLine(valueText, MAX_META_FIELD_VALUE_CHARS);
    if (!label || !value) continue;
    const field: HelaMessageField = { label, value };
    if (item.tone && VALID_FIELD_TONE_SET.has(item.tone) && item.tone !== "default") {
      field.tone = item.tone;
    }
    if (item.mono) {
      field.mono = true;
    }
    out.push(field);
    if (out.length >= MAX_META_FIELDS) break;
  }
  return out;
}

function sanitizeActions(
  rawActions: HelaMessageAction[],
  redactionTerms: string[] = [],
): HelaMessageAction[] {
  const out: HelaMessageAction[] = [];
  const seenUrls = new Set<string>();
  for (const item of rawActions) {
    const url = normalizeOptionalHttpUrl(item.url);
    if (!url || seenUrls.has(url) || containsRedactionTerm(url, redactionTerms)) continue;
    const labelText = redactionTerms.length > 0 ? applyRedactionTerms(item.label, redactionTerms) : item.label;
    const label = truncateSingleLine(labelText, MAX_META_ACTION_LABEL_CHARS);
    if (!label) continue;
    const style: HelaMetaActionStyle =
      item.style && VALID_ACTION_STYLE_SET.has(item.style) ? item.style : "default";
    seenUrls.add(url);
    out.push({ label, url, style });
    if (out.length >= MAX_META_ACTIONS) break;
  }
  return out;
}

function enforceMetaSizeLimit(meta: HelaMessageMeta): HelaMessageMeta {
  const fits = (): boolean => Buffer.byteLength(JSON.stringify(meta), "utf8") <= MAX_META_BYTES;
  if (fits()) return meta;
  if (meta.actions) {
    delete meta.actions;
    if (fits()) return meta;
  }
  while (meta.fields && meta.fields.length > 0 && !fits()) {
    meta.fields.pop();
  }
  if (meta.fields && meta.fields.length === 0) {
    delete meta.fields;
  }
  if (!fits() && meta.summary) {
    meta.summary = truncateSingleLine(meta.summary, 80);
  }
  return meta;
}

function isDeduplicated(key: string | undefined, nowMs: number): boolean {
  if (!key) return false;
  const last = dedupeTimestamps.get(key);
  if (last !== undefined && nowMs - last < DEDUPE_WINDOW_MS) {
    return true;
  }
  dedupeTimestamps.set(key, nowMs);
  if (dedupeTimestamps.size > 500) {
    for (const [k, ts] of dedupeTimestamps) {
      if (nowMs - ts >= DEDUPE_WINDOW_MS) dedupeTimestamps.delete(k);
    }
  }
  return false;
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface PostHelaResult {
  ok: boolean;
  status?: number;
  messageId?: string;
  error?: string;
}

async function postHelaMessage(
  baseUrl: string,
  apiKey: string,
  message: HelaMessagePayload,
  options: HelaFetchOptions = {},
): Promise<PostHelaResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const retryDelay = options.retryDelayMs ?? RETRY_DELAY_MS;
  const endpoint = `${baseUrl}/api/v1/messages`;
  const normalizedPayload: HelaMessagePayload = {
    title: truncateSingleLine(message.title, MAX_TITLE_CHARS),
    source: message.source,
    level: message.level,
    groupKey: message.groupKey,
    tags: message.tags,
    format: message.format,
    content: truncateChars(message.content, MAX_CONTENT_CHARS),
    ...(message.meta ? { meta: enforceMetaSizeLimit(message.meta) } : {}),
  };
  const payload = JSON.stringify(normalizedPayload);

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetchImpl(endpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: payload,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      if (response.ok) {
        let messageId = "";
        try {
          const data = (await response.json()) as { id?: unknown };
          if (typeof data?.id === "string") messageId = data.id;
        } catch {
          // ignore non-JSON body
        }
        return { ok: true, status: response.status, ...(messageId ? { messageId } : {}) };
      }

      const bodyText = await response.text().catch(() => "");
      const shouldRetry = attempt === 0 && (response.status === 429 || response.status >= 500);
      if (shouldRetry) {
        await sleep(retryDelay);
        continue;
      }
      return {
        ok: false,
        status: response.status,
        error: bodyText ? `HTTP ${response.status}: ${bodyText}` : `HTTP ${response.status}`,
      };
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (attempt === 0) {
        await sleep(retryDelay);
        continue;
      }
      return { ok: false, error: msg };
    }
  }

  return { ok: false, error: "unexpected retry exhaustion" };
}

export async function notifyHelaEvent(
  db: Store | null | undefined,
  event: HelaNotifyEvent,
  options: HelaFetchOptions = {},
): Promise<boolean> {
  try {
    const env = options.env ?? process.env;
    const cfg = await resolveHelaConfig(db, {}, env);
    if (!cfg.enabled || !cfg.baseUrl || !cfg.apiKey) return false;
    if (!cfg.events.includes(event.type)) return false;

    const effectiveSpaceId = cleanSingleLine(event.spaceId?.trim() || db?.spaceId || "");
    const space =
      effectiveSpaceId && typeof db?.getSpace === "function"
        ? await db.getSpace(effectiveSpaceId).catch(() => null)
        : null;

    if (space?.notify_policy === "mute") {
      return false;
    }

    const nowMs = (options.now ?? Date.now)();
    if (isDeduplicated(event.dedupeKey, nowMs)) return false;

    const isRedacted = space?.notify_policy === "redacted";
    const redactionTerms = space?.redaction_terms ?? [];
    const applyTerms = (text: string): string =>
      redactionTerms.length > 0 ? applyRedactionTerms(text, redactionTerms) : text;

    const level = resolveEventLevel(event);
    const occurredAt = new Date(nowMs).toISOString();
    const publicBaseUrlRaw = normalizeOptionalHttpUrl(env.LLMWIKI_PUBLIC_URL);
    const publicBaseUrl =
      publicBaseUrlRaw && !containsRedactionTerm(publicBaseUrlRaw, redactionTerms)
        ? publicBaseUrlRaw
        : "";

    let title: string;
    let content: string;
    let summary: string;
    let fields: HelaMessageField[];
    let actions: HelaMessageAction[];
    let subject: HelaMessageSubject;
    let tags: string[];

    if (isRedacted && space) {
      const label = eventDisplayLabel(event.type);
      title = applyTerms(`${space.id} 空间：${label}`);
      const rawRedactedContent =
        event.redactedContent?.trim() ||
        `空间 ${space.id} 触发事件：${event.type}（详情已按空间通知策略脱敏，请在系统内查看）`;
      content = applyTerms(rawRedactedContent);
      summary = truncateSingleLine(
        event.redactedContent?.trim()
          ? deriveSummaryFromMarkdown(content, title)
          : applyTerms(`空间 ${space.id} 触发${label}（详情已按空间通知策略脱敏）`),
        MAX_META_SUMMARY_CHARS,
      );
      subject = {
        kind: "space",
        name: truncateSingleLine(applyTerms(space.id), MAX_META_SUBJECT_NAME_CHARS),
        id: truncateSingleLine(space.id, MAX_META_SUBJECT_ID_CHARS),
        ...(publicBaseUrl ? { url: publicBaseUrl } : {}),
      };
      fields = sanitizeFields(
        [
          { label: "空间", value: space.id, mono: true },
          { label: "事件", value: event.type, tone: levelToTone(level), mono: true },
          { label: "通知策略", value: "redacted", tone: "muted", mono: true },
        ],
        redactionTerms,
      );
      actions = publicBaseUrl
        ? sanitizeActions([{ label: "打开 llmwiki", url: publicBaseUrl, style: "default" }], redactionTerms)
        : [];
      tags = buildTags(space.id, [], redactionTerms);
    } else {
      const cleanedTitle = stripRedundantTitlePrefixes(event.title) || eventDisplayLabel(event.type);
      const hasSpacePrefix =
        effectiveSpaceId !== "" &&
        (cleanedTitle.startsWith(`${effectiveSpaceId} 空间：`) ||
          cleanedTitle.startsWith(`${effectiveSpaceId} 空间:`));
      title = applyTerms(
        effectiveSpaceId && !hasSpacePrefix ? `${effectiveSpaceId} 空间：${cleanedTitle}` : cleanedTitle,
      );
      content = applyTerms(event.content);

      const rawSummary = event.summary?.trim()
        ? applyTerms(event.summary)
        : deriveSummaryFromMarkdown(content, title);
      summary = truncateSingleLine(rawSummary, MAX_META_SUMMARY_CHARS);

      const eventUrlRaw = normalizeOptionalHttpUrl(event.url);
      const eventUrl =
        eventUrlRaw && !containsRedactionTerm(eventUrlRaw, redactionTerms) ? eventUrlRaw : "";
      const subjectUrl = eventUrl || publicBaseUrl;

      if (effectiveSpaceId) {
        const subjectName = applyTerms(space?.name?.trim() || effectiveSpaceId);
        subject = {
          kind: "space",
          name: truncateSingleLine(subjectName, MAX_META_SUBJECT_NAME_CHARS),
          id: truncateSingleLine(effectiveSpaceId, MAX_META_SUBJECT_ID_CHARS),
          ...(subjectUrl ? { url: subjectUrl } : {}),
        };
      } else {
        subject = {
          kind: "general",
          name: HELA_SOURCE,
          ...(subjectUrl ? { url: subjectUrl } : {}),
        };
      }

      const rawFields: HelaMessageField[] = [];
      const callerFields = event.fields ?? [];
      const hasSpaceField = callerFields.some((f) => cleanSingleLine(f.label) === "空间");
      if (effectiveSpaceId && !hasSpaceField) {
        rawFields.push({ label: "空间", value: effectiveSpaceId, mono: true });
      }
      if (callerFields.length > 0) {
        rawFields.push(...callerFields);
      } else {
        rawFields.push({ label: "事件", value: event.type, tone: levelToTone(level), mono: true });
      }
      fields = sanitizeFields(rawFields, redactionTerms);

      const rawActions: HelaMessageAction[] = [];
      if (eventUrl) {
        rawActions.push({ label: "查看详情", url: eventUrl, style: "primary" });
      }
      if (event.actions && event.actions.length > 0) {
        rawActions.push(...event.actions);
      }
      if (rawActions.length === 0 && publicBaseUrl) {
        rawActions.push({ label: "打开 llmwiki", url: publicBaseUrl, style: "primary" });
      }
      actions = sanitizeActions(rawActions, redactionTerms);
      tags = buildTags(effectiveSpaceId, event.tags ?? [], redactionTerms);
    }

    const meta: HelaMessageMeta = {
      version: 1,
      sender: {
        app: HELA_SOURCE,
        module: resolveEventModule(event),
        trigger: resolveEventTrigger(event),
      },
      subject,
      ...(summary ? { summary } : {}),
      eventType: truncateSingleLine(event.type, MAX_META_EVENT_TYPE_CHARS),
      occurredAt,
      ...(fields.length > 0 ? { fields } : {}),
      ...(actions.length > 0 ? { actions } : {}),
    };

    const result = await postHelaMessage(
      cfg.baseUrl,
      cfg.apiKey,
      {
        title,
        source: HELA_SOURCE,
        level,
        groupKey: buildGroupKey(effectiveSpaceId, event.type),
        tags,
        format: "markdown",
        content,
        meta,
      },
      options,
    );
    if (!result.ok) {
      logger.warn(
        { eventType: event.type, status: result.status, error: result.error },
        "hela notify failed",
      );
      return false;
    }
    return true;
  } catch (error) {
    logger.warn({ error, eventType: event.type }, "hela notify threw unexpectedly");
    return false;
  }
}

export function notifyHelaEventAsync(
  db: Store | null | undefined,
  event: HelaNotifyEvent,
  options: HelaFetchOptions = {},
): void {
  void notifyHelaEvent(db, event, options);
}

export async function sendHelaTestNotification(
  db: Store | null | undefined,
  overrides: HelaNotifyOverrides = {},
  options: HelaFetchOptions = {},
): Promise<HelaNotifyTestResult> {
  const env = options.env ?? process.env;
  const cfg = await resolveHelaConfig(db, overrides, env);
  if (!cfg.baseUrl) {
    return {
      ok: false,
      target: "",
      message: "请先配置合法的 Hela API Base URL（http:// 或 https://）",
    };
  }
  if (!cfg.apiKey) {
    return {
      ok: false,
      target: cfg.baseUrl,
      message: "请先配置 Hela API Key",
    };
  }

  const nowMs = (options.now ?? Date.now)();
  const occurredAt = new Date(nowMs).toISOString();
  const publicBaseUrl = normalizeOptionalHttpUrl(env.LLMWIKI_PUBLIC_URL);
  const eventsText = formatHelaNotifyEvents(cfg.events);

  const meta: HelaMessageMeta = {
    version: 1,
    sender: {
      app: HELA_SOURCE,
      module: "test",
      trigger: "manual",
    },
    subject: {
      kind: "general",
      name: HELA_SOURCE,
      ...(publicBaseUrl ? { url: publicBaseUrl } : {}),
    },
    summary: truncateSingleLine(`通知连通性测试（来源：${cfg.source}）`, MAX_META_SUMMARY_CHARS),
    eventType: "notify_test",
    occurredAt,
    fields: sanitizeFields([
      { label: "配置来源", value: cfg.source, mono: true },
      {
        label: "启用状态",
        value: cfg.enabled ? "enabled" : "disabled",
        tone: cfg.enabled ? "success" : "muted",
        mono: true,
      },
      { label: "订阅事件", value: eventsText, mono: true },
    ]),
    ...(publicBaseUrl
      ? { actions: sanitizeActions([{ label: "打开 llmwiki", url: publicBaseUrl, style: "primary" }]) }
      : {}),
  };

  const result = await postHelaMessage(
    cfg.baseUrl,
    cfg.apiKey,
    {
      title: "通知连通性测试",
      source: HELA_SOURCE,
      level: "info",
      groupKey: buildGroupKey("", "notify_test"),
      tags: buildTags(""),
      format: "markdown",
      content: [
        "来自 **llmwiki** 的连通性测试通知：",
        "",
        `- 配置来源：\`${cfg.source}\``,
        `- 启用状态：\`${cfg.enabled ? "enabled" : "disabled"}\``,
        `- 订阅事件：\`${eventsText}\``,
        `- 时间：\`${occurredAt}\``,
      ].join("\n"),
      meta,
    },
    options,
  );
  if (!result.ok) {
    return {
      ok: false,
      ...(result.status !== undefined ? { status: result.status } : {}),
      target: cfg.baseUrl,
      message: result.error || "发送失败",
    };
  }
  return {
    ok: true,
    ...(result.status !== undefined ? { status: result.status } : {}),
    ...(result.messageId ? { message_id: result.messageId } : {}),
    target: cfg.baseUrl,
    message: result.messageId ? `测试通知已发送（id=${result.messageId}）` : "测试通知已发送",
  };
}
