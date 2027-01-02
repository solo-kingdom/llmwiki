import { createHash } from "node:crypto";
import {
  isValidIsoDate,
  parseFrontmatter,
  upsertFrontmatterFields,
  type Frontmatter,
} from "./frontmatter.js";
import {
  LINT_CODE_ARCHIVE_METADATA_INVALID,
  LINT_CODE_CONFIDENCE_INVALID,
  LINT_CODE_CONFIDENCE_MISSING,
  LINT_CODE_DATE_INVALID,
  LINT_CODE_DESCRIPTION_MISSING,
  LINT_CODE_EXPERIENCE_STATUS_INVALID,
  LINT_CODE_FRONTMATTER_INVALID,
  LINT_CODE_KIND_INVALID,
  LINT_CODE_SOURCES_MISSING,
  LINT_CODE_SYMPTOMS_MISSING,
} from "./lint_types.js";
import {
  normalizeWikiContent,
  type ExtractedReferenceEntry,
} from "./ref_sections.js";
import {
  classifyWikiPath,
  isFolderOverviewPath,
  isValidConfidence,
  isValidExperienceKind,
  isValidExperienceStatus,
  isWikiSystemPath,
  resolvePageType,
} from "./wiki_org.js";

export interface DocumentMutationIssue {
  severity: "error" | "warning";
  code: string;
  message: string;
}

export class DocumentMutationValidationError extends Error {
  readonly status = 400;
  readonly code = "DOCUMENT_VALIDATION_ERROR";
  readonly issues: DocumentMutationIssue[];

  constructor(issues: DocumentMutationIssue[]) {
    const summary = issues.map((i) => `[${i.code}] ${i.message}`).join("; ");
    super(`document validation failed: ${summary}`);
    this.name = "DocumentMutationValidationError";
    this.issues = issues;
  }
}

export interface PrepareWikiMutationInput {
  relPath: string;
  content: string;
  sourceKind: string;
  fileType?: string;
  pageType?: string;
  hasArchiveSource?: boolean;
  linkedToMirror?: boolean;
  /** When true, skip blocking validation (e.g., archive/delete/system ops). */
  skipValidation?: boolean;
}

export interface PreparedWikiMutation {
  content: string;
  contentHash: string;
  entries: ExtractedReferenceEntry[];
  fm: Frontmatter;
  pageType: string;
  errors: DocumentMutationIssue[];
  warnings: DocumentMutationIssue[];
}

/**
 * Unified pre-write normalization and tiered validation pipeline for all Wiki write paths.
 *
 * - Normalizes content: strips deprecated `review_after` frontmatter field and extracts
 *   trailing reference sections via `normalizeWikiContent`.
 * - Error-level rules (malformed YAML, invalid confidence/kind/experience status/dates,
 *   contradictory archive metadata) block the write via `DocumentMutationValidationError`.
 * - Warning-level rules (missing description/confidence/sources/symptoms) never block
 *   writes and are returned as `warnings` (`lint_warnings[]`) in write responses.
 */
export function prepareWikiDocumentMutation(
  input: PrepareWikiMutationInput,
): PreparedWikiMutation {
  const sourceKind = input.sourceKind || "wiki";
  const fileType = input.fileType || "md";
  let rawContent = input.content ?? "";

  if (sourceKind === "wiki") {
    const preFm = parseFrontmatter(rawContent);
    if (preFm.review_after) {
      rawContent = upsertFrontmatterFields(rawContent, {}, ["review_after"]);
    }
  }

  const norm = normalizeWikiContent(rawContent, sourceKind, fileType);
  const content = norm.content;
  const contentHash = createHash("sha256").update(content, "utf8").digest("hex");
  const fm = sourceKind === "wiki" ? parseFrontmatter(content) : parseFrontmatter("");
  const pageType =
    sourceKind === "wiki"
      ? resolvePageType(fm.type, input.pageType ?? "", input.relPath)
      : (input.pageType ?? "");

  const errors: DocumentMutationIssue[] = [];
  const warnings: DocumentMutationIssue[] = [];

  if (
    sourceKind !== "wiki" ||
    input.skipValidation ||
    !input.relPath ||
    isWikiSystemPath(input.relPath) ||
    isFolderOverviewPath(input.relPath)
  ) {
    return { content, contentHash, entries: norm.entries, fm, pageType, errors, warnings };
  }

  // Error-level checks (block invalid metadata on write)
  for (const err of fm.parse_errors ?? []) {
    errors.push({
      severity: "error",
      code: LINT_CODE_FRONTMATTER_INVALID,
      message: err,
    });
  }

  if (fm.confidence && !isValidConfidence(fm.confidence)) {
    errors.push({
      severity: "error",
      code: LINT_CODE_CONFIDENCE_INVALID,
      message: `confidence 必须是 high / medium / low，当前为 "${fm.confidence}"`,
    });
  }

  if (fm.kind) {
    if (pageType !== "experience" || !isValidExperienceKind(fm.kind)) {
      errors.push({
        severity: "error",
        code: LINT_CODE_KIND_INVALID,
        message: `kind 只用于 experience，取值 practice / pitfall / pattern，当前 type="${pageType}" kind="${fm.kind}"`,
      });
    }
  }

  if (pageType === "experience" && fm.status && !isValidExperienceStatus(fm.status)) {
    errors.push({
      severity: "error",
      code: LINT_CODE_EXPERIENCE_STATUS_INVALID,
      message: `experience 的 status 必须是 draft / validated / active / deprecated，当前为 "${fm.status}"`,
    });
  }

  for (const [field, val] of [
    ["date", fm.date],
    ["created", fm.created ?? ""],
    ["last_verified", fm.last_verified ?? ""],
    ["archived_at", fm.archived_at ?? ""],
    ["captured_at", fm.captured_at ?? ""],
  ] as const) {
    if (val && !isValidIsoDate(val)) {
      errors.push({
        severity: "error",
        code: LINT_CODE_DATE_INVALID,
        message: `${field} 必须是有效的 YYYY-MM-DD，当前为 "${val}"`,
      });
    }
  }

  if (fm.archived_at && !fm.archive_reason) {
    errors.push({
      severity: "error",
      code: LINT_CODE_ARCHIVE_METADATA_INVALID,
      message: "已归档页缺少 archive_reason",
    });
  }
  if (!fm.archived_at && (fm.archive_reason || fm.superseded_by)) {
    errors.push({
      severity: "error",
      code: LINT_CODE_ARCHIVE_METADATA_INVALID,
      message: "archive_reason / superseded_by 需要与 archived_at 同时存在",
    });
  }

  // Warning-level checks (non-blocking, returned as lint_warnings[])
  const archived = Boolean(fm.archived_at);
  const inTypedSubdir = classifyWikiPath(input.relPath) === "typed_content";
  if (!archived && inTypedSubdir) {
    if (!fm.description) {
      warnings.push({
        severity: "warning",
        code: LINT_CODE_DESCRIPTION_MISSING,
        message: "活跃业务页缺少 description",
      });
    }
    if (!fm.confidence) {
      warnings.push({
        severity: "warning",
        code: LINT_CODE_CONFIDENCE_MISSING,
        message: "活跃业务页缺少 confidence",
      });
    }

    const originIsConversation = fm.origin === "user-input" || fm.origin === "conversation";
    const hasFmSources = (fm.sources?.length ?? 0) > 0;
    const hasEntrySources = norm.entries.some((e) => e.kind === "source");
    const synthesisLinked = pageType === "synthesis" && Boolean(input.linkedToMirror);
    if (
      !originIsConversation &&
      !synthesisLinked &&
      !input.hasArchiveSource &&
      !hasFmSources &&
      !hasEntrySources
    ) {
      warnings.push({
        severity: "warning",
        code: LINT_CODE_SOURCES_MISSING,
        message: "活跃业务页缺少来源（sources）",
      });
    }

    const expKind = fm.kind || (pageType === "experience" ? "practice" : "");
    if (pageType === "experience" && (expKind === "pitfall" || expKind === "pattern")) {
      if ((fm.symptoms?.length ?? 0) === 0) {
        warnings.push({
          severity: "warning",
          code: LINT_CODE_SYMPTOMS_MISSING,
          message: `${expKind} 经验缺少 symptoms（现象检索词）`,
        });
      }
    }
  }

  return { content, contentHash, entries: norm.entries, fm, pageType, errors, warnings };
}

/**
 * Prepare and assert no Error-level validation issues exist.
 * Throws `DocumentMutationValidationError` (HTTP 400) if any error-level rule fails.
 */
export function assertValidWikiDocumentMutation(
  input: PrepareWikiMutationInput,
): PreparedWikiMutation {
  const prepared = prepareWikiDocumentMutation(input);
  if (prepared.errors.length > 0) {
    throw new DocumentMutationValidationError(prepared.errors);
  }
  return prepared;
}
