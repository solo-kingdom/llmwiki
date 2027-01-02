import { createHash } from "node:crypto";
import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import {
  isBareSlugDisplayName,
  isCanonicalArchiveFolderPath,
  isDefaultSemanticArchiveFolder,
  isSystemAutoArchiveFolder,
} from "../archive/path_policy.js";
import { findRedactionTermMatches } from "../promote/sanitize.js";
import { MIRROR_CATEGORY_KEYS, isMirrorAtlasCategory, isMirrorCanvasCategory } from "../mirror/categories.js";
import { collectCanvasPayloadRefs } from "../mirror/canvas_hydrator.js";
import { detectCanvasNestingCycle, extractNestedModuleTargets } from "../mirror/canvas_validator.js";
import { collectFlowSpecRefIds } from "../mirror/flow_hydrator.js";
import type { CanvasModulePayload, FlowAtlasSpec } from "../mirror/payload_schema.js";
import type { Store } from "../store/interfaces.js";
import { todayIsoDate } from "../store/postgres/doc_meta.js";
import { DEFAULT_SPACE_ID, type ReferenceEntryView, type WikiFolderWithCounts } from "../store/types.js";
import { normalizeCanonicalPageName } from "./canonical.js";
import { lintEntityConceptCoupling } from "./entity_concept_coupling.js";
import {
  isValidIsoDate,
  parseFrontmatter,
  titleFromFilename,
  validateFrontmatter,
  type Frontmatter,
} from "./frontmatter.js";
import {
  LINT_CODE_AMBIGUOUS_LINK,
  LINT_CODE_ARCHIVE_METADATA_INVALID,
  LINT_CODE_ARCHIVED_REFERENCE,
  LINT_CODE_CONFIDENCE_INVALID,
  LINT_CODE_CONFIDENCE_MISSING,
  LINT_CODE_DATE_INVALID,
  LINT_CODE_DEAD_LINK,
  LINT_CODE_DESCRIPTION_MISSING,
  LINT_CODE_DUPLICATE_PAGE,
  LINT_CODE_EXPERIENCE_STATUS_INVALID,
  LINT_CODE_EXPERIENCE_SHAPE_MISMATCH,
  LINT_CODE_FILENAME_NONCANONICAL,
  LINT_CODE_TITLE_H1_MISMATCH,
  LINT_CODE_FOLDER_FANOUT,
  LINT_CODE_FOLDER_METADATA_MISSING,
  LINT_CODE_FRONTMATTER_INVALID,
  LINT_CODE_GLOBAL_DUPLICATE_PAGE,
  LINT_CODE_KIND_INVALID,
  LINT_CODE_LEGACY_TYPE_ROOT,
  LINT_CODE_MIRROR_CANVAS_CYCLE,
  LINT_CODE_MIRROR_CANVAS_DANGLING_REF,
  LINT_CODE_MIRROR_DANGLING_LINK,
  LINT_CODE_MIRROR_DEAD_LINK,
  LINT_CODE_MIRROR_FLOW_DANGLING_REF,
  LINT_CODE_MIRROR_FOLDER_METADATA_MISSING,
  LINT_CODE_MIRROR_ITEM_UNCATEGORIZED,
  LINT_CODE_MIRROR_ORPHAN_FOLDER,
  LINT_CODE_MIRROR_VERIFICATION_OVERDUE,
  LINT_CODE_MISPLACED_WIKI_PAGE,
  LINT_CODE_MISSING_FRONTMATTER,
  LINT_CODE_ORPHAN_PAGE,
  LINT_CODE_PATTERN_INSTANCES_INSUFFICIENT,
  LINT_CODE_REDACTION_TERM_HIT,
  LINT_CODE_SOURCE_INVALID,
  LINT_CODE_SOURCE_METADATA_MISSING,
  LINT_CODE_SOURCES_MISSING,
  LINT_CODE_SYMPTOMS_MISSING,
  LINT_CODE_TOPIC_DEPTH_EXCEEDED,
  LINT_CODE_VERIFICATION_MISSING,
  LINT_SEVERITY_ERROR,
  LINT_SEVERITY_WARNING,
  type LintIssue,
  type LintReport,
  type LintStats,
} from "./lint_types.js";
import {
  LEGACY_TYPE_ROOTS,
  parseStructurePolicyMode,
  resolveSpaceIngestPolicy,
  type StructurePolicyMode,
} from "./placement_policy.js";
import {
  extractBlueprintLinks,
  isBlueprintLinkTarget,
  ReferenceParser,
  stripFencedCodeBlocks,
  stripInlineCodeSpans,
  WIKI_DOUBLE_BRACKET_RE,
  WIKI_LINK_RE,
} from "./references.js";
import type { EngineStore } from "./store_iface.js";
import {
  classifyWikiPath,
  isCanonicalSlugSegment,
  isCanonicalWikiSlugPath,
  isFolderOverviewPath,
  isValidConfidence,
  isValidExperienceKind,
  isValidExperienceStatus,
  isWikiSystemPath,
  misplacedWikiPageMessage,
  WIKI_TOPIC_MAX_DEPTH,
  wikiSubdirFromPath,
} from "./wiki_org.js";

export interface WikiPage {
  relPath: string;
  absPath: string;
  subdir: string;
  inTypedSubdir: boolean;
  isSystem: boolean;
  isMisplaced: boolean;
}

export interface LintPageInput extends WikiPage {
  /** Database document ID when linted from Store (used to honor bound reference_entries.targetDocumentId). */
  id?: string;
  content: string;
  referenceEntries?: ReferenceEntryView[];
  /** True when at least one active Mirror item links to this wiki document. */
  linkedToMirror?: boolean;
  /** Number of archive files bound via document_archive_sources. */
  archiveSourceCount?: number;
}

export interface LintOptions {
  today?: string;
  rawSources?: Set<string>;
  /** Document IDs of non-wiki raw source documents in this space. */
  rawSourceIds?: Set<string>;
  archivePaths?: Set<string>;
  /** Set of "<category>/<slug>" keys for existing Mirror items in this space. */
  mirrorItemKeys?: Set<string>;
  workspaceRoot?: string;
  logContent?: string;
  sourceCount?: number;
  folders?: WikiFolderWithCounts[];
  structurePolicyMode?: StructurePolicyMode;
  approvedDeepFolders?: Set<string>;
  minTotalDocsForSmallFanout?: number;
  redactionTerms?: string[];
  /** Active blueprint items keyed by lowercase `<category>/<slug>` when space has mirror enabled. */
  mirrorSlugKeys?: Set<string>;
  /** Lightweight document catalog from mounted shared spaces so cross-space links are not flagged as dead_link. */
  mountedDocs?: Array<{
    id: string;
    filename: string;
    title: string;
    path: string;
    aliases?: string[];
  }>;
}

interface ParsedLintPage {
  page: LintPageInput;
  fm: Frontmatter;
  archived: boolean;
  dirPath: string;
  docId: string;
}

const SHA256_HEX_RE = /^[0-9a-fA-F]{64}$/;

export function lintPages(pages: LintPageInput[], options: LintOptions = {}): LintReport {
  const today = options.today || todayIsoDate();
  const issues: LintIssue[] = [];
  const pageContents = new Map<string, string>();
  const parsedPages: ParsedLintPage[] = [];
  const byRelPath = new Map<string, ParsedLintPage>();
  const byDocId = new Map<string, ParsedLintPage>();
  const rawSources = options.rawSources ?? new Set<string>();
  const rawSourceIds = options.rawSourceIds ?? new Set<string>();
  const archivePaths = options.archivePaths;
  const mirrorItemKeys = options.mirrorItemKeys;

  for (const page of pages) {
    pageContents.set(page.relPath, page.content);
    const fm = parseFrontmatter(page.content);
    const archived = Boolean(fm.archived_at);
    const dir = path.posix.dirname(`/${page.relPath}`);
    const dirPath = dir === "/" ? "/" : `${dir}/`;
    const parsed: ParsedLintPage = {
      page,
      fm,
      archived,
      dirPath,
      docId: page.relPath,
    };
    parsedPages.push(parsed);
    byRelPath.set(page.relPath, parsed);
    if (page.id) {
      byDocId.set(page.id, parsed);
    }
  }

  const refParser = new ReferenceParser(
    parsedPages
      .filter((item) => !item.page.isSystem)
      .map((item) => ({
        id: item.docId,
        filename: path.posix.basename(item.page.relPath),
        title: item.fm.title || titleFromFilename(path.posix.basename(item.page.relPath)),
        path: item.dirPath,
        aliases: item.fm.aliases ?? [],
      })),
  );

  const mountedRefParser =
    options.mountedDocs && options.mountedDocs.length > 0
      ? new ReferenceParser(
          options.mountedDocs.map((doc) => ({
            id: doc.id,
            filename: doc.filename,
            title: doc.title || titleFromFilename(doc.filename),
            path: doc.path,
            aliases: doc.aliases ?? [],
          })),
        )
      : null;

  const incoming = new Map<string, number>();

  for (const item of parsedPages) {
    const { page, fm, archived } = item;
    if (page.isSystem) continue;
    const isOverview = isFolderOverviewPath(page.relPath);

    if (page.isMisplaced) {
      issues.push({
        severity: LINT_SEVERITY_WARNING,
        code: LINT_CODE_MISPLACED_WIKI_PAGE,
        path: page.relPath,
        message: misplacedWikiPageMessage(page.relPath, fm.type),
      });
    }

    if (page.inTypedSubdir) {
      for (const err of fm.parse_errors ?? []) {
        issues.push({
          severity: LINT_SEVERITY_ERROR,
          code: LINT_CODE_FRONTMATTER_INVALID,
          path: page.relPath,
          message: err,
        });
      }

      issues.push(...validateFrontmatter(page.relPath, fm, page.subdir));

      if (!archived && LEGACY_TYPE_ROOTS.has(page.subdir.toLowerCase())) {
        issues.push({
          severity: options.structurePolicyMode === "enforce" ? LINT_SEVERITY_ERROR : LINT_SEVERITY_WARNING,
          code: LINT_CODE_LEGACY_TYPE_ROOT,
          path: page.relPath,
          message: "活跃业务页仍位于 legacy 类型根，应迁移到主题域/主题组",
        });
      }

      const filename = path.posix.basename(page.relPath);
      if (!archived && !isOverview) {
        if (/\s/u.test(filename) || filename.includes("_")) {
          issues.push({
            severity: LINT_SEVERITY_WARNING,
            code: LINT_CODE_FILENAME_NONCANONICAL,
            path: page.relPath,
            message: "文件名应保留可读规范名，连续空白统一为 -，不使用 _ 分词",
          });
        } else if (options.structurePolicyMode !== "legacy" && !isCanonicalWikiSlugPath(page.relPath)) {
          issues.push({
            severity: LINT_SEVERITY_WARNING,
            code: LINT_CODE_FILENAME_NONCANONICAL,
            path: page.relPath,
            message: "路径应符合 A1 英文小写 kebab-case slug 规范",
          });
        }
      }
      const h1 = extractFirstMarkdownH1(page.content);
      if (
        !archived &&
        !isOverview &&
        fm.title &&
        h1 &&
        normalizeTitleForComparison(fm.title) !== normalizeTitleForComparison(h1)
      ) {
        issues.push({
          severity: LINT_SEVERITY_WARNING,
          code: LINT_CODE_TITLE_H1_MISMATCH,
          path: page.relPath,
          message: `frontmatter title 与 H1 含义不一致: "${fm.title}" / "${h1}"`,
        });
      }
      if (!archived && fm.type === "concept" && experienceShapeScore(page.content) >= 3) {
        issues.push({
          severity: LINT_SEVERITY_WARNING,
          code: LINT_CODE_EXPERIENCE_SHAPE_MISMATCH,
          path: page.relPath,
          message: "concept 正文主要呈现症状、判别、根因或验证等经验结构，请复核是否应为 experience",
        });
      }

      if ((fm.type === "experience" || fm.type === "ledger") && !fm.status) {
        issues.push({
          severity: LINT_SEVERITY_ERROR,
          code: LINT_CODE_MISSING_FRONTMATTER,
          path: page.relPath,
          message: `${fm.type} 页面缺少必需 frontmatter 字段：status`,
        });
      }

      if (fm.confidence) {
        if (!isValidConfidence(fm.confidence)) {
          issues.push({
            severity: LINT_SEVERITY_ERROR,
            code: LINT_CODE_CONFIDENCE_INVALID,
            path: page.relPath,
            message: `confidence 必须是 high / medium / low，当前为 "${fm.confidence}"`,
          });
        }
      } else if (!archived && !isOverview) {
        issues.push({
          severity: LINT_SEVERITY_WARNING,
          code: LINT_CODE_CONFIDENCE_MISSING,
          path: page.relPath,
          message: "活跃业务页缺少 confidence",
        });
      }

      if (fm.kind) {
        if (fm.type !== "experience" || !isValidExperienceKind(fm.kind)) {
          issues.push({
            severity: LINT_SEVERITY_ERROR,
            code: LINT_CODE_KIND_INVALID,
            path: page.relPath,
            message: `kind 只用于 experience，取值 practice / pitfall / pattern，当前 type="${fm.type}" kind="${fm.kind}"`,
          });
        }
      }

      if (fm.type === "experience" && fm.status && !isValidExperienceStatus(fm.status)) {
        issues.push({
          severity: LINT_SEVERITY_ERROR,
          code: LINT_CODE_EXPERIENCE_STATUS_INVALID,
          path: page.relPath,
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
          issues.push({
            severity: LINT_SEVERITY_ERROR,
            code: LINT_CODE_DATE_INVALID,
            path: page.relPath,
            message: `${field} 必须是有效的 YYYY-MM-DD，当前为 "${val}"`,
          });
        }
      }

      if (fm.confidence === "high" && !fm.last_verified) {
        issues.push({
          severity: LINT_SEVERITY_ERROR,
          code: LINT_CODE_VERIFICATION_MISSING,
          path: page.relPath,
          message: "high confidence 页面缺少 last_verified",
        });
      }

      if (fm.type === "experience" && fm.status === "validated" && !fm.last_verified) {
        issues.push({
          severity: LINT_SEVERITY_ERROR,
          code: LINT_CODE_VERIFICATION_MISSING,
          path: page.relPath,
          message: "validated 经验缺少: last_verified",
        });
      }

      if (fm.archived_at && !fm.archive_reason) {
        issues.push({
          severity: LINT_SEVERITY_ERROR,
          code: LINT_CODE_ARCHIVE_METADATA_INVALID,
          path: page.relPath,
          message: "已归档页缺少 archive_reason",
        });
      }
      if (!fm.archived_at && (fm.archive_reason || fm.superseded_by)) {
        issues.push({
          severity: LINT_SEVERITY_ERROR,
          code: LINT_CODE_ARCHIVE_METADATA_INVALID,
          path: page.relPath,
          message: "archive_reason / superseded_by 需要与 archived_at 同时存在",
        });
      }

      if (!archived && fm.type === "source") {
        if (!fm.origin || !fm.captured_at) {
          const missingSrc = [
            ...(!fm.origin ? ["origin"] : []),
            ...(!fm.captured_at ? ["captured_at"] : []),
          ];
          issues.push({
            severity: LINT_SEVERITY_WARNING,
            code: LINT_CODE_SOURCE_METADATA_MISSING,
            path: page.relPath,
            message: `活跃 source 页缺少: ${missingSrc.join(", ")}`,
          });
        }
      }

      if (fm.content_hash && !SHA256_HEX_RE.test(fm.content_hash)) {
        issues.push({
          severity: LINT_SEVERITY_ERROR,
          code: LINT_CODE_SOURCE_INVALID,
          path: page.relPath,
          message: "content_hash 必须是 64 位 SHA-256 十六进制摘要",
        });
      }

      const dbSourceEntries = (page.referenceEntries ?? []).filter((e) => e.kind === "source");
      const fmSources = fm.sources ?? [];
      const hasArchiveSource = (page.archiveSourceCount ?? 0) > 0;
      const originIsConversation =
        fm.origin === "user-input" || fm.origin === "conversation";
      const synthesisLinkedToMirror = fm.type === "synthesis" && Boolean(page.linkedToMirror);
      if (
        !archived &&
        !isOverview &&
        !originIsConversation &&
        !synthesisLinkedToMirror &&
        !hasArchiveSource &&
        fmSources.length === 0 &&
        dbSourceEntries.length === 0
      ) {
        issues.push({
          severity: LINT_SEVERITY_WARNING,
          code: LINT_CODE_SOURCES_MISSING,
          path: page.relPath,
          message: "活跃业务页缺少来源（sources）",
        });
      }

      for (const srcRef of fmSources) {
        const err = validateSourceRef(
          srcRef,
          item.dirPath,
          refParser,
          byRelPath,
          rawSources,
          archivePaths,
          mirrorItemKeys,
        );
        if (err) {
          issues.push({
            severity: LINT_SEVERITY_ERROR,
            code: LINT_CODE_SOURCE_INVALID,
            path: page.relPath,
            message: err,
          });
        }
      }

      if (!archived && !fm.description) {
        issues.push({
          severity: LINT_SEVERITY_WARNING,
          code: LINT_CODE_DESCRIPTION_MISSING,
          path: page.relPath,
          message: "活跃业务页缺少 description",
        });
      }

      const expKind = fm.kind || (fm.type === "experience" ? "practice" : "");
      if (!archived && fm.type === "experience" && (expKind === "pitfall" || expKind === "pattern")) {
        if ((fm.symptoms ?? []).length === 0) {
          issues.push({
            severity: LINT_SEVERITY_WARNING,
            code: LINT_CODE_SYMPTOMS_MISSING,
            path: page.relPath,
            message: `${expKind} 经验缺少 symptoms（现象检索词）`,
          });
        }
        if (expKind === "pattern") {
          const instances = countActivePitfallInstances(
            item,
            refParser,
            byRelPath,
          );
          if (instances < 2) {
            issues.push({
              severity: LINT_SEVERITY_WARNING,
              code: LINT_CODE_PATTERN_INSTANCES_INSUFFICIENT,
              path: page.relPath,
              message: `related 中的活跃 pitfall 实例为 ${instances} 个，至少需要 2 个`,
            });
          }
        }
      }
    }

    // Link resolution (both body links and DB reference entries)
    const archivedRefs = new Set<string>();
    if (isFolderOverviewPath(page.relPath)) continue;
    const seenIncomingFromThisPage = new Set<string>();
    const targets = extractRawLinkTargets(page.content, page.relPath);
    for (const rawTarget of targets) {
      if (/^archive:/i.test(rawTarget.target)) {
        if (archivePaths) {
          const archiveTarget = rawTarget.target
            .replace(/^archive:/i, "")
            .split("|")[0]!
            .split("#")[0]!
            .trim();
          if (!archiveTarget || !matchesArchiveSource(archiveTarget, archivePaths)) {
            issues.push({
              severity: LINT_SEVERITY_ERROR,
              code: LINT_CODE_DEAD_LINK,
              path: page.relPath,
              message: `死链：档案不存在 "${rawTarget.raw}"`,
            });
          }
        }
        continue;
      }
      if (rawTarget.isDoubleBracket) {
        const res = refParser.resolveLinkDetailed(rawTarget.target, item.dirPath);
        if (res.ambiguous) {
          issues.push({
            severity: LINT_SEVERITY_ERROR,
            code: LINT_CODE_AMBIGUOUS_LINK,
            path: page.relPath,
            message: `链接有歧义 [[${rawTarget.raw}]]，请使用路径限定`,
          });
          continue;
        }
        if (!res.targetId) {
          if (mountedRefParser && mountedRefParser.resolveLinkDetailed(rawTarget.target, item.dirPath).targetId) {
            continue;
          }
          issues.push({
            severity: LINT_SEVERITY_ERROR,
            code: LINT_CODE_DEAD_LINK,
            path: page.relPath,
            message: `死链：目标不存在 "${rawTarget.raw}"`,
          });
          continue;
        }
        recordTargetLink(res.targetId, item, byRelPath, archivedRefs, seenIncomingFromThisPage, incoming, issues, `[[${rawTarget.raw}]]`);
      } else {
        const res = refParser.resolveLinkDetailed(rawTarget.target, item.dirPath);
        if (!res.targetId) {
          if (mountedRefParser && mountedRefParser.resolveLinkDetailed(rawTarget.target, item.dirPath).targetId) {
            continue;
          }
          issues.push({
            severity: LINT_SEVERITY_ERROR,
            code: LINT_CODE_DEAD_LINK,
            path: page.relPath,
            message: `死链：目标不存在 "${rawTarget.raw}"`,
          });
          continue;
        }
        recordTargetLink(res.targetId, item, byRelPath, archivedRefs, seenIncomingFromThisPage, incoming, issues, `(${rawTarget.raw})`);
      }
    }

    if (options.mirrorSlugKeys !== undefined) {
      const seenBlueprintKeys = new Set<string>();
      for (const bpRef of extractBlueprintLinks(page.content)) {
        const bpKey = `${bpRef.category}/${bpRef.slug}`;
        if (seenBlueprintKeys.has(bpKey)) continue;
        seenBlueprintKeys.add(bpKey);
        if (!options.mirrorSlugKeys.has(bpKey)) {
          issues.push({
            severity: LINT_SEVERITY_ERROR,
            code: LINT_CODE_MIRROR_DANGLING_LINK,
            path: page.relPath,
            message: `蓝图悬空引用：目标不存在 "${bpRef.raw}"`,
          });
        }
      }
    }

    for (const entry of page.referenceEntries ?? []) {
      const linkText = entry.rawText.trim();
      const boundDocId = (entry.targetDocumentId ?? "").trim();

      // Prefer DB-bound targetDocumentId when it resolves to a known document in this space,
      // so renamed/moved slugs keep valid incoming edges instead of false-positive dead_link.
      if (boundDocId) {
        const boundTarget = byDocId.get(boundDocId);
        if (boundTarget) {
          recordTargetLink(
            boundTarget.docId,
            item,
            byRelPath,
            archivedRefs,
            seenIncomingFromThisPage,
            incoming,
            issues,
            `[[${linkText || boundTarget.page.relPath}]]`,
          );
          continue;
        }
        if (rawSourceIds.has(boundDocId)) {
          continue;
        }
      }

      if (!linkText) continue;
      if (isExternalReferenceText(linkText)) continue;

      if (isBlueprintLinkTarget(linkText) || /^\[\[\s*(?:blueprint|mirror):/i.test(linkText)) {
        if (options.mirrorSlugKeys !== undefined) {
          const wrapped = linkText.startsWith("[[") ? linkText : `[[${linkText}]]`;
          for (const bpRef of extractBlueprintLinks(wrapped)) {
            const bpKey = `${bpRef.category}/${bpRef.slug}`;
            if (!options.mirrorSlugKeys.has(bpKey)) {
              issues.push({
                severity: LINT_SEVERITY_ERROR,
                code: LINT_CODE_MIRROR_DANGLING_LINK,
                path: page.relPath,
                message: `尾部蓝图引用悬空：目标不存在 "${linkText}"`,
              });
            }
          }
        }
        continue;
      }

      const archivePrefixedText = linkText
        .replace(/^\[\[/, "")
        .replace(/\]\]$/, "")
        .trim();
      if (/^archive:/i.test(archivePrefixedText)) {
        if (archivePaths) {
          const archiveTarget = stripReferenceAnnotation(
            archivePrefixedText.replace(/^archive:/i, "").split("|")[0]!.split("#")[0]!.trim(),
          );
          if (!archiveTarget || !matchesArchiveSource(archiveTarget, archivePaths)) {
            issues.push({
              severity: LINT_SEVERITY_ERROR,
              code: LINT_CODE_DEAD_LINK,
              path: page.relPath,
              message: `尾部引用死链：档案不存在 "${linkText}"`,
            });
          }
        }
        continue;
      }

      const candidateText = stripReferenceAnnotation(linkText);
      const unwrappedSource =
        entry.kind === "source" && /^\[[^[\]]+\.md\]$/i.test(candidateText)
          ? candidateText.slice(1, -1).trim()
          : candidateText;

      if (
        entry.kind === "source" &&
        (rawSources.has(linkText) ||
          rawSources.has(unwrappedSource) ||
          rawSources.has(path.posix.basename(unwrappedSource)) ||
          (archivePaths !== undefined &&
            (matchesArchiveSource(linkText, archivePaths) || matchesArchiveSource(unwrappedSource, archivePaths))))
      ) {
        continue;
      }

      const unwrapped = unwrappedSource
        .replace(/^\[\[/, "")
        .replace(/\]\]$/, "")
        .split("|")[0]!
        .split("#")[0]!
        .trim();
      const res = refParser.resolveLinkDetailed(unwrapped || linkText, item.dirPath);
      if (res.targetId) {
        recordTargetLink(
          res.targetId,
          item,
          byRelPath,
          archivedRefs,
          seenIncomingFromThisPage,
          incoming,
          issues,
          `[[${linkText}]]`,
        );
      } else if (
        mountedRefParser &&
        mountedRefParser.resolveLinkDetailed(unwrapped || linkText, item.dirPath).targetId
      ) {
        continue;
      } else if (entry.kind === "source" && isPlainTextBibliographicCitation(linkText)) {
        continue;
      } else {
        issues.push({
          severity: LINT_SEVERITY_ERROR,
          code: LINT_CODE_DEAD_LINK,
          path: page.relPath,
          message: `尾部引用死链：目标不存在 "${linkText}"`,
        });
      }
    }
  }

  const parsedFrontmatters = new Map<string, Frontmatter>();
  for (const item of parsedPages) {
    parsedFrontmatters.set(item.page.relPath, item.fm);
  }
  issues.push(...lintEntityConceptCoupling(pages, pageContents, parsedFrontmatters));
  issues.push(...lintDuplicatePages(pages));
  issues.push(...lintGlobalDuplicatePages(parsedPages));
  issues.push(...lintPyramidFolders(parsedPages, options));

  for (const item of parsedPages) {
    if (item.archived || isOrphanExcluded(item.page.relPath)) continue;
    if ((incoming.get(item.page.relPath) ?? 0) === 0) {
      issues.push({
        severity: LINT_SEVERITY_WARNING,
        code: LINT_CODE_ORPHAN_PAGE,
        path: item.page.relPath,
        message: "孤立页面：无其他活跃 wiki 页面链接到此页",
      });
    }
  }

  if (options.redactionTerms && options.redactionTerms.length > 0) {
    for (const item of parsedPages) {
      if (item.archived || item.page.isSystem) continue;
      const hits = findRedactionTermMatches(item.page.content, options.redactionTerms);
      if (hits.length === 0) continue;
      const first = hits[0]!;
      const sample = hits
        .slice(0, 3)
        .map((h) => `${h.match_masked}(L${h.line})`)
        .join(", ");
      issues.push({
        severity: LINT_SEVERITY_WARNING,
        code: LINT_CODE_REDACTION_TERM_HIT,
        path: item.page.relPath,
        line: first.line,
        message: `命中空间脱敏词表 ${hits.length} 处（${sample}），跨空间提炼或对外分享前请脱敏`,
      });
    }
  }

  // Enrich wiki document issues with domain/target_type/target_id for O(1) navigation.
  for (const issue of issues) {
    if (issue.domain || issue.target_type) continue;
    const matched = byRelPath.get(issue.path);
    if (matched) {
      issue.domain = "wiki";
      issue.target_type = "document";
      if (matched.page.id) issue.target_id = matched.page.id;
    }
  }

  const stats = computeStatsFromParsed(parsedPages, issues, options.sourceCount ?? rawSources.size);
  return {
    issues,
    stats,
    checked_at: new Date().toISOString(),
  };
}

function recordTargetLink(
  targetRelPath: string,
  sourceItem: ParsedLintPage,
  byRelPath: Map<string, ParsedLintPage>,
  archivedRefs: Set<string>,
  seenIncoming: Set<string>,
  incoming: Map<string, number>,
  issues: LintIssue[],
  displayLink: string,
): void {
  const target = byRelPath.get(targetRelPath);
  if (!target) return;
  if (!sourceItem.archived && target.archived && targetRelPath !== sourceItem.page.relPath && !archivedRefs.has(targetRelPath)) {
    archivedRefs.add(targetRelPath);
    issues.push({
      severity: LINT_SEVERITY_WARNING,
      code: LINT_CODE_ARCHIVED_REFERENCE,
      path: sourceItem.page.relPath,
      message: `活跃页引用了归档页 ${displayLink}`,
    });
  }
  // Archived pages do not count toward keeping active pages non-orphaned.
  if (!sourceItem.archived && targetRelPath !== sourceItem.page.relPath && !seenIncoming.has(targetRelPath)) {
    seenIncoming.add(targetRelPath);
    incoming.set(targetRelPath, (incoming.get(targetRelPath) ?? 0) + 1);
  }
}

function stripInlineMarkdownFormatting(value: string): string {
  return value
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .trim();
}

function normalizeTitleForComparison(value: string): string {
  return normalizeCanonicalPageName(stripInlineMarkdownFormatting(value)).replace(/[\p{P}\p{S}]+/gu, "");
}

export function extractFirstMarkdownH1(content: string): string | undefined {
  const withoutFrontmatter = content.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "");
  let fenceChar = "";
  let fenceLen = 0;
  for (const rawLine of withoutFrontmatter.split(/\r?\n/)) {
    const trimmed = rawLine.trimStart();
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fenceMatch) {
      const marker = fenceMatch[1]!;
      if (!fenceChar) {
        fenceChar = marker[0]!;
        fenceLen = marker.length;
      } else if (marker[0] === fenceChar && marker.length >= fenceLen && trimmed.slice(marker.length).trim() === "") {
        fenceChar = "";
        fenceLen = 0;
      }
      continue;
    }
    if (fenceChar) continue;
    const h1Match = /^#\s+(.+)$/.exec(rawLine);
    if (h1Match?.[1]?.trim()) {
      return h1Match[1].trim();
    }
  }
  return undefined;
}

function matchesArchiveSource(target: string, archivePaths: Set<string>): boolean {
  const normalized = target.trim().replace(/^\/+/, "");
  if (!normalized) return false;
  if (archivePaths.has(normalized)) return true;
  if (normalized.startsWith("archives/")) {
    const stripped = normalized.slice("archives/".length);
    if (archivePaths.has(stripped)) return true;
  }
  return archivePaths.has(path.posix.basename(normalized));
}

const REPO_SOURCE_RE = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*(?:@[A-Za-z0-9._/-]+)?$/;
const MIRROR_SLUG_RE = /^[a-z0-9][a-z0-9._-]*$/i;
const MIRROR_CATEGORY_SET = new Set<string>(MIRROR_CATEGORY_KEYS);

function validateSourceRef(
  reference: string,
  docDirPath: string,
  refParser: ReferenceParser,
  byRelPath: Map<string, ParsedLintPage>,
  rawSources: Set<string>,
  archivePaths?: Set<string>,
  mirrorItemKeys?: Set<string>,
): string | null {
  const value = reference.trim();
  if (!value) return "空来源";
  if (value.startsWith("repo:")) {
    const repoTarget = value.slice("repo:".length).trim();
    if (!repoTarget || !REPO_SOURCE_RE.test(repoTarget)) {
      return `代码仓来源格式无效: ${value}`;
    }
    return null;
  }
  if (value.startsWith("mirror:")) {
    const mirrorTarget = value.slice("mirror:".length).trim().replace(/^\/+/, "");
    const slashIdx = mirrorTarget.indexOf("/");
    const cat = slashIdx > 0 ? mirrorTarget.slice(0, slashIdx) : "";
    const slug = slashIdx > 0 ? mirrorTarget.slice(slashIdx + 1) : "";
    if (!cat || !slug || !MIRROR_CATEGORY_SET.has(cat) || !MIRROR_SLUG_RE.test(slug)) {
      return `蓝图来源格式无效: ${value}`;
    }
    if (mirrorItemKeys && !mirrorItemKeys.has(`${cat}/${slug}`)) {
      return `蓝图来源不存在: ${value}`;
    }
    return null;
  }
  if (value.startsWith("archive:")) {
    if (!archivePaths) return null;
    const archiveTarget = value.slice("archive:".length).trim();
    if (!archiveTarget) return `档案来源为空: ${value}`;
    if (matchesArchiveSource(archiveTarget, archivePaths)) return null;
    return `档案来源不存在: ${value}`;
  }
  const isWikilink = value.startsWith("[[") && value.endsWith("]]");
  if (!isWikilink && archivePaths && matchesArchiveSource(value, archivePaths)) {
    return null;
  }
  const target = isWikilink ? value.slice(2, -2).split("|")[0]?.split("#")[0]?.trim() ?? "" : value;
  const res = refParser.resolveLinkDetailed(target, docDirPath);
  if (res.ambiguous) return `来源有歧义: ${value}`;
  if (res.targetId) {
    const targetPage = byRelPath.get(res.targetId);
    if (targetPage && targetPage.fm.type === "source") return null;
    if (targetPage && targetPage.page.subdir === "sources") return null;
    return `来源不是 wiki/sources 页面: ${value}`;
  }
  if (isWikilink) return `来源页不存在: ${value}`;

  const normalized = value.replace(/^\/+/, "");
  if (
    rawSources.has(normalized) ||
    rawSources.has(`raw/sources/${normalized}`) ||
    rawSources.has(path.posix.basename(normalized))
  ) {
    return null;
  }
  return `raw 来源不存在: ${value}`;
}

function countActivePitfallInstances(
  patternItem: ParsedLintPage,
  refParser: ReferenceParser,
  byRelPath: Map<string, ParsedLintPage>,
): number {
  const found = new Set<string>();
  const candidates = [
    ...(patternItem.fm.related ?? []),
    ...(patternItem.page.referenceEntries ?? [])
      .filter((e) => e.kind === "related")
      .map((e) => e.rawText),
  ];
  for (const raw of candidates) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const target = trimmed.startsWith("[[") && trimmed.endsWith("]]")
      ? trimmed.slice(2, -2).split("|")[0]?.split("#")[0]?.trim() ?? ""
      : trimmed;
    if (!target) continue;
    const res = refParser.resolveLinkDetailed(target, patternItem.dirPath);
    if (res.ambiguous || !res.targetId || res.targetId === patternItem.page.relPath) continue;
    const targetPage = byRelPath.get(res.targetId);
    if (
      targetPage &&
      !targetPage.archived &&
      targetPage.fm.type === "experience" &&
      targetPage.fm.kind === "pitfall"
    ) {
      found.add(res.targetId);
    }
  }
  return found.size;
}

function computeStatsFromParsed(
  parsedPages: ParsedLintPage[],
  _issues: LintIssue[],
  sourceCount: number,
): LintStats {
  const business = parsedPages.filter((p) => !p.page.isSystem);
  let lastUpdated = "";
  let active = 0;
  let archived = 0;
  let draft = 0;
  let validated = 0;
  let deprecated = 0;

  for (const item of business) {
    if (item.archived) archived += 1;
    else active += 1;
    if (item.fm.status === "draft") draft += 1;
    else if (item.fm.status === "validated") validated += 1;
    else if (item.fm.status === "deprecated") deprecated += 1;
    if (item.fm.date && (!lastUpdated || item.fm.date > lastUpdated)) {
      lastUpdated = item.fm.date;
    }
  }

  return {
    page_count: business.length,
    source_count: sourceCount,
    ...(lastUpdated ? { last_updated: lastUpdated } : {}),
    active,
    archived,
    draft,
    validated,
    deprecated,
  };
}

/** Lint directly against PostgreSQL SSOT documents + structured reference entries. */
export async function lintDocuments(
  store: Store,
  options: { workspace?: string; today?: string } = {},
): Promise<LintReport> {
  const [
    docs,
    folders,
    spacePolicy,
    archiveFolders,
    archiveFiles,
    currentSpace,
    refEntriesByDocId,
    archiveSourceCountsByDocId,
  ] = await Promise.all([
    store.listDocumentsWithContent(),
    typeof store.listFolders === "function" ? store.listFolders(true, true).catch(() => []) : Promise.resolve([]),
    resolveSpaceIngestPolicy(store),
    typeof store.listArchiveFolders === "function" ? store.listArchiveFolders().catch(() => []) : Promise.resolve([]),
    typeof store.listArchiveFiles === "function" ? store.listArchiveFiles({}).catch(() => null) : Promise.resolve(null),
    typeof store.getSpace === "function"
      ? store.getSpace(store.spaceId ?? DEFAULT_SPACE_ID).catch(() => null)
      : Promise.resolve(null),
    typeof store.listReferenceEntriesBySpace === "function"
      ? store.listReferenceEntriesBySpace().catch(() => null)
      : Promise.resolve(null),
    typeof store.listDocumentArchiveSourceCountsBySpace === "function"
      ? store.listDocumentArchiveSourceCountsBySpace().catch(() => null)
      : Promise.resolve(null),
  ]);
  const storedPolicyMode = spacePolicy.structurePolicyMode;
  const rawSources = new Set<string>();
  const rawSourceIds = new Set<string>();
  const archivePaths = archiveFiles ? new Set<string>() : undefined;
  if (archiveFiles && archivePaths) {
    for (const file of archiveFiles) {
      if (file.deleted_at) continue;
      if (file.id) archivePaths.add(file.id);
      if (file.relative_path) {
        archivePaths.add(file.relative_path);
        archivePaths.add(`archives/${file.relative_path}`);
      }
      if (file.filename) archivePaths.add(file.filename);
    }
  }
  const mirrorEnabled = Boolean(currentSpace?.mirror_enabled);
  const [mirrorFolders, mirrorItems, deadLinks, mirrorLinkedDocIds] = mirrorEnabled
    ? await Promise.all([
        typeof store.listMirrorFolders === "function" ? store.listMirrorFolders().catch(() => []) : Promise.resolve([]),
        typeof store.listMirrorItems === "function" ? store.listMirrorItems({}).catch(() => []) : Promise.resolve([]),
        typeof store.listMirrorDeadLinks === "function" ? store.listMirrorDeadLinks().catch(() => []) : Promise.resolve([]),
        typeof store.listMirrorLinkedDocumentIds === "function"
          ? store.listMirrorLinkedDocumentIds().catch(() => [])
          : Promise.resolve([]),
      ])
    : [[], [], [], []];
  const mirrorItemKeys = mirrorEnabled
    ? new Set(mirrorItems.map((mi) => `${mi.category}/${mi.slug}`))
    : undefined;
  const linkedDocIdSet = new Set(mirrorLinkedDocIds);

  const pages: LintPageInput[] = [];
  let sourceCount = 0;

  for (const doc of docs) {
    if (doc.source_kind !== "wiki") {
      sourceCount += 1;
      if (doc.id) rawSourceIds.add(doc.id);
      if (doc.relative_path) rawSources.add(doc.relative_path);
      if (doc.filename) rawSources.add(doc.filename);
      continue;
    }
    const relPath = doc.relative_path;
    if (!relPath) continue;
    const kind = classifyWikiPath(relPath);
    const [referenceEntries, archiveSourceCount] = await Promise.all([
      refEntriesByDocId
        ? Promise.resolve(refEntriesByDocId.get(doc.id) ?? [])
        : typeof store.listReferenceEntries === "function"
          ? store.listReferenceEntries(doc.id).catch(() => [])
          : Promise.resolve([]),
      archiveSourceCountsByDocId
        ? Promise.resolve(archiveSourceCountsByDocId.get(doc.id) ?? 0)
        : typeof store.listDocumentArchiveSources === "function"
          ? store.listDocumentArchiveSources(doc.id).then((list) => list.length).catch(() => 0)
          : Promise.resolve(0),
    ]);
    pages.push({
      id: doc.id,
      relPath,
      absPath: options.workspace ? path.join(options.workspace, relPath) : relPath,
      subdir: wikiSubdirFromPath(relPath),
      inTypedSubdir: kind === "typed_content",
      isSystem: kind === "system" || kind === "reserved_top_level",
      isMisplaced: kind === "misplaced",
      content: doc.content ?? "",
      referenceEntries,
      linkedToMirror: linkedDocIdSet.has(doc.id),
      archiveSourceCount,
    });
  }

  if (typeof store.listSourceBlobs === "function") {
    const blobs = await store.listSourceBlobs().catch(() => []);
    for (const blob of blobs) {
      if (blob.filename) rawSources.add(blob.filename);
    }
  }

  const approvedDeepFolders = new Set<string>();
  for (const folder of folders) {
    const depth = folder.path.split("/").filter(Boolean).length;
    if (
      depth === WIKI_TOPIC_MAX_DEPTH &&
      folder.display_name.trim() &&
      folder.description.trim() &&
      !isBareSlugDisplayName(folder.display_name, folder.path)
    ) {
      approvedDeepFolders.add(folder.path);
    }
  }

  const mirrorSlugKeys = mirrorEnabled
    ? new Set(mirrorItems.map((mi) => `${mi.category.toLowerCase()}/${mi.slug.toLowerCase()}`))
    : undefined;

  let mountedDocs: LintOptions["mountedDocs"];
  if (typeof store.listMountedSpaces === "function" && typeof store.forSpace === "function") {
    const mountedSpaces = await store.listMountedSpaces(store.spaceId ?? DEFAULT_SPACE_ID).catch(() => []);
    if (mountedSpaces.length > 0) {
      const mountedCatalogs = await Promise.all(
        mountedSpaces.map(async (ms) => {
          const mStore = store.forSpace!(ms.id);
          if (typeof mStore.listDocumentCatalog === "function") {
            return mStore.listDocumentCatalog({ archived: "exclude", source_kind: "wiki" }).catch(() => []);
          }
          if (typeof mStore.listDocumentsFiltered === "function") {
            return mStore.listDocumentsFiltered({ archived: "exclude", source_kind: "wiki" }).catch(() => []);
          }
          return [];
        }),
      );
      mountedDocs = mountedCatalogs.flat().map((d) => ({
        id: d.id,
        filename: d.filename,
        title: d.title,
        path: d.path,
        aliases: d.aliases ?? [],
      }));
    }
  }

  const report = lintPages(pages, {
    today: options.today,
    rawSources,
    rawSourceIds,
    archivePaths,
    mirrorItemKeys,
    workspaceRoot: options.workspace,
    sourceCount,
    folders,
    structurePolicyMode: parseStructurePolicyMode(storedPolicyMode),
    approvedDeepFolders,
    minTotalDocsForSmallFanout: 20,
    redactionTerms: currentSpace?.redaction_terms ?? [],
    mirrorSlugKeys,
    ...(mountedDocs && mountedDocs.length > 0 ? { mountedDocs } : {}),
  });
  if (storedPolicyMode !== "legacy" && archiveFolders.length > 0) {
    for (const af of archiveFolders) {
      if (!isCanonicalArchiveFolderPath(af.path)) {
        report.issues.push({
          severity: LINT_SEVERITY_WARNING,
          code: LINT_CODE_FILENAME_NONCANONICAL,
          path: `archives/${af.path}`,
          message: "档案目录路径应使用全英文小写 kebab-case（最多 4 级），中文名称请写入 display_name",
          domain: "archive",
          target_type: "archive_folder",
          target_id: af.path,
        });
      }
      if (!isSystemAutoArchiveFolder(af.path) && !isDefaultSemanticArchiveFolder(af.path)) {
        if (isBareSlugDisplayName(af.display_name, af.path) || !af.description.trim()) {
          report.issues.push({
            severity: LINT_SEVERITY_WARNING,
            code: LINT_CODE_FOLDER_METADATA_MISSING,
            path: `archives/${af.path}`,
            message: "档案目录应填写人类可读简体中文 display_name（勿留英文 slug 占位）与边界 description",
            domain: "archive",
            target_type: "archive_folder",
            target_id: af.path,
          });
        }
      }
    }
  }
  if (mirrorEnabled) {
    // Load all Atlas items once (batch preferred) and reuse across drillDown & dangling-ref checks.
    const atlasSummaries = mirrorItems.filter((mi) => isMirrorAtlasCategory(mi.category));
    const fullAtlasById = new Map<
      string,
      { id: string; category: string; slug: string; title: string; payload: Record<string, unknown> }
    >();
    if (atlasSummaries.length > 0) {
      const missingIds: string[] = [];
      for (const a of atlasSummaries) {
        const inlinePayload = (a as { payload?: unknown }).payload;
        if (inlinePayload && typeof inlinePayload === "object" && !Array.isArray(inlinePayload)) {
          fullAtlasById.set(a.id, {
            id: a.id,
            category: a.category,
            slug: a.slug,
            title: a.title,
            payload: inlinePayload as Record<string, unknown>,
          });
        } else {
          missingIds.push(a.id);
        }
      }
      if (missingIds.length > 0) {
        let fetched: Array<{ id: string; category: string; slug: string; title: string; payload: Record<string, unknown> }> = [];
        if (typeof store.batchGetMirrorItems === "function") {
          fetched = await store.batchGetMirrorItems(missingIds).catch(() => []);
        } else if (typeof store.getMirrorItem === "function") {
          const results = await Promise.all(missingIds.map((id) => store.getMirrorItem!(id).catch(() => null)));
          fetched = results.filter((x): x is NonNullable<typeof x> => Boolean(x));
        }
        for (const item of fetched) {
          if (item.payload && typeof item.payload === "object" && !Array.isArray(item.payload)) {
            fullAtlasById.set(item.id, {
              id: item.id,
              category: item.category,
              slug: item.slug,
              title: item.title,
              payload: item.payload as Record<string, unknown>,
            });
          }
        }
      }
    }

    if (storedPolicyMode !== "legacy") {
      const registeredMirrorFolders = new Set<string>();
      for (const mf of mirrorFolders) {
        registeredMirrorFolders.add(`${mf.category}|${mf.path.trim()}`);
        const segments = mf.path.split("/").filter(Boolean);
        if (segments.some((seg) => !isCanonicalSlugSegment(seg))) {
          report.issues.push({
            severity: storedPolicyMode === "enforce" ? LINT_SEVERITY_ERROR : LINT_SEVERITY_WARNING,
            code: LINT_CODE_FILENAME_NONCANONICAL,
            path: `mirror/${mf.category}/${mf.path}`,
            message: "蓝图目录路径每段应使用全英文小写 kebab-case，中文名称请写入 display_name",
            domain: "mirror",
            target_type: "mirror_folder",
            target_id: `${mf.category}/${mf.path}`,
          });
        }
        if (isBareSlugDisplayName(mf.display_name, mf.path) || !mf.description.trim()) {
          report.issues.push({
            severity: LINT_SEVERITY_WARNING,
            code: LINT_CODE_MIRROR_FOLDER_METADATA_MISSING,
            path: `mirror/${mf.category}/${mf.path}`,
            message: "蓝图目录应填写人类可读简体中文 display_name（勿留空或英文 slug 占位）与边界 description",
            domain: "mirror",
            target_type: "mirror_folder",
            target_id: `${mf.category}/${mf.path}`,
          });
        }
      }
      const mirrorItemById = new Map(mirrorItems.map((m) => [m.id, m]));
      const seenDeadDrillDown = new Set<string>(
        deadLinks
          .filter((dl) => dl.relation === "drill_down")
          .map((dl) => `${dl.source_item_id}|${dl.target_id}`),
      );
      for (const mi of mirrorItems) {
        if (isMirrorAtlasCategory(mi.category)) {
          const rawPayload = fullAtlasById.get(mi.id)?.payload;
          const specObj =
            rawPayload && typeof rawPayload.spec === "object" && rawPayload.spec !== null
              ? (rawPayload.spec as Record<string, unknown>)
              : rawPayload;
          const nodes = Array.isArray(specObj?.nodes) ? (specObj.nodes as Array<Record<string, unknown>>) : [];
          for (const node of nodes) {
            const targetId = typeof node?.drillDownFlowId === "string" ? node.drillDownFlowId.trim() : "";
            if (!targetId) continue;
            const nodeLabel = String(node.entity || node.id || "unknown");
            const targetItem = mirrorItemById.get(targetId);
            if (!targetItem) {
              const key = `${mi.id}|${targetId}`;
              if (seenDeadDrillDown.has(key)) continue;
              seenDeadDrillDown.add(key);
              report.issues.push({
                severity: LINT_SEVERITY_WARNING,
                code: LINT_CODE_MIRROR_DEAD_LINK,
                path: `mirror/${mi.category}/${mi.slug}`,
                message: `蓝图图谱「${mi.title}」节点「${nodeLabel}」的 drillDownFlowId 指向不存在的蓝图条目 "${targetId}"`,
                domain: "mirror",
                target_type: "mirror_item",
                target_id: mi.id,
              });
            } else if (!isMirrorAtlasCategory(targetItem.category)) {
              report.issues.push({
                severity: LINT_SEVERITY_WARNING,
                code: LINT_CODE_MIRROR_DEAD_LINK,
                path: `mirror/${mi.category}/${mi.slug}`,
                message: `蓝图图谱「${mi.title}」节点「${nodeLabel}」的 drillDownFlowId "${targetId}" 指向非图谱条目 (${targetItem.category}/${targetItem.slug})`,
                domain: "mirror",
                target_type: "mirror_item",
                target_id: mi.id,
              });
            }
          }
          continue;
        }
        const fp = mi.folder_path.trim();
        if (isMirrorCanvasCategory(mi.category)) {
          // Canvas root-level entry items (empty folder_path) are allowed; non-empty folder_path must be registered
          if (fp && !registeredMirrorFolders.has(`${mi.category}|${fp}`)) {
            report.issues.push({
              severity: storedPolicyMode === "enforce" ? LINT_SEVERITY_ERROR : LINT_SEVERITY_WARNING,
              code: LINT_CODE_MIRROR_ORPHAN_FOLDER,
              path: `mirror/${mi.category}/${mi.slug}`,
              message: `蓝图画布「${mi.title}」指向未注册分组目录 "${mi.category}/${fp}"，请注册该目录或迁移至已有目录`,
              domain: "mirror",
              target_type: "mirror_item",
              target_id: mi.id,
            });
          }
          continue;
        }
        if (!fp) {
          report.issues.push({
            severity: storedPolicyMode === "enforce" ? LINT_SEVERITY_ERROR : LINT_SEVERITY_WARNING,
            code: LINT_CODE_MIRROR_ITEM_UNCATEGORIZED,
            path: `mirror/${mi.category}/${mi.slug}`,
            message: `蓝图字典条目「${mi.title}」未归类（folder_path 为空），请移入已注册子目录`,
            domain: "mirror",
            target_type: "mirror_item",
            target_id: mi.id,
          });
        } else if (!registeredMirrorFolders.has(`${mi.category}|${fp}`)) {
          report.issues.push({
            severity: storedPolicyMode === "enforce" ? LINT_SEVERITY_ERROR : LINT_SEVERITY_WARNING,
            code: LINT_CODE_MIRROR_ORPHAN_FOLDER,
            path: `mirror/${mi.category}/${mi.slug}`,
            message: `蓝图字典条目「${mi.title}」指向未注册目录 "${mi.category}/${fp}"，请注册该目录或迁移至已有目录`,
            domain: "mirror",
            target_type: "mirror_item",
            target_id: mi.id,
          });
        }
      }
    }

    // Rule 1: mirror_dangling_link (error) — mirror_links pointing to deleted/archived Wiki or deleted Archive/Mirror item
    for (const dl of deadLinks) {
      report.issues.push({
        severity: LINT_SEVERITY_ERROR,
        code: LINT_CODE_MIRROR_DANGLING_LINK,
        path: `mirror/${dl.source_category}/${dl.source_slug}`,
        message: `蓝图条目「${dl.source_title}」存在悬空关联（${dl.relation} -> ${dl.target_type}:${dl.target_id}）`,
        domain: "mirror",
        target_type: "mirror_item",
        target_id: dl.source_item_id,
      });
    }

    // Rule 2: mirror_verification_overdue (warning) — verified_at > 90 days or draft > 30 days
    const todayStr = options.today || todayIsoDate();
    const todayMs = Date.parse(`${todayStr}T00:00:00Z`);
    const DAY_MS = 86_400_000;
    if (Number.isFinite(todayMs)) {
      for (const mi of mirrorItems) {
        if (mi.status === "deprecated") continue;
        const verifiedDate = (mi.verified_at ?? "").trim().slice(0, 10);
        if (verifiedDate && isValidIsoDate(verifiedDate)) {
          const verifiedMs = Date.parse(`${verifiedDate}T00:00:00Z`);
          if (Number.isFinite(verifiedMs) && todayMs - verifiedMs > 90 * DAY_MS) {
            const overdueDays = Math.floor((todayMs - verifiedMs) / DAY_MS);
            report.issues.push({
              severity: LINT_SEVERITY_WARNING,
              code: LINT_CODE_MIRROR_VERIFICATION_OVERDUE,
              path: `mirror/${mi.category}/${mi.slug}`,
              message: `蓝图条目「${mi.title}」核验已逾期（verified_at=${verifiedDate}，距今 ${overdueDays} 天，超过 90 天阈值）`,
              domain: "mirror",
              target_type: "mirror_item",
              target_id: mi.id,
            });
            continue;
          }
        }
        if (mi.status === "draft") {
          const stamp = (mi.updated_at || mi.created_at || "").trim().slice(0, 10);
          if (stamp && isValidIsoDate(stamp)) {
            const stampMs = Date.parse(`${stamp}T00:00:00Z`);
            if (Number.isFinite(stampMs) && todayMs - stampMs > 30 * DAY_MS) {
              const draftDays = Math.floor((todayMs - stampMs) / DAY_MS);
              report.issues.push({
                severity: LINT_SEVERITY_WARNING,
                code: LINT_CODE_MIRROR_VERIFICATION_OVERDUE,
                path: `mirror/${mi.category}/${mi.slug}`,
                message: `蓝图条目「${mi.title}」长期处于 draft 状态（已 ${draftDays} 天未核验，超过 30 天阈值）`,
                domain: "mirror",
                target_type: "mirror_item",
                target_id: mi.id,
              });
            }
          }
        }
      }
    }

    // Rule 3: mirror_flow_dangling_ref (warning) — flow/architecture refItemId / drillDownFlowId pointing to missing item
    const activeMirrorIds = new Set(mirrorItems.map((mi) => mi.id));
    for (const atlas of fullAtlasById.values()) {
      const spec = (atlas.payload as { spec?: FlowAtlasSpec } | undefined)?.spec;
      if (!spec || typeof spec !== "object") continue;
      const refIds = collectFlowSpecRefIds(spec);
      for (const refId of refIds) {
        if (!activeMirrorIds.has(refId)) {
          report.issues.push({
            severity: LINT_SEVERITY_WARNING,
            code: LINT_CODE_MIRROR_FLOW_DANGLING_REF,
            path: `mirror/${atlas.category}/${atlas.slug}`,
            message: `蓝图图谱「${atlas.title}」存在悬空引用 refItemId="${refId}"（目标条目不存在或已删除）`,
            domain: "mirror",
            target_type: "mirror_item",
            target_id: atlas.id,
          });
        }
      }
    }

    // Rule 4: Free Canvas dangling refs (warning) & nesting cycles (error)
    const canvasSummaries = mirrorItems.filter((mi) => isMirrorCanvasCategory(mi.category));
    if (canvasSummaries.length > 0) {
      let fullCanvasItems: Array<{ id: string; category: string; slug: string; title: string; payload: Record<string, unknown> }> = [];
      if (typeof store.batchGetMirrorItems === "function") {
        fullCanvasItems = await store.batchGetMirrorItems(canvasSummaries.map((c) => c.id)).catch(() => []);
      } else if (typeof store.getMirrorItem === "function") {
        const fetched = await Promise.all(
          canvasSummaries.map((c) => store.getMirrorItem!(c.id).catch(() => null)),
        );
        fullCanvasItems = fetched.filter((x): x is NonNullable<typeof x> => Boolean(x));
      }
      const activeWikiIds = new Set(docs.map((d) => d.id));
      const canvasBySlug = new Map(fullCanvasItems.map((c) => [c.slug.toLowerCase(), c.id]));
      const nestingGraph = fullCanvasItems.map((c) => ({
        key: c.id,
        label: `${c.title} (${c.slug})`,
        nestedTargets: extractNestedModuleTargets(c.payload as CanvasModulePayload, (s) => canvasBySlug.get(s)),
      }));
      const cycle = detectCanvasNestingCycle(nestingGraph);
      if (cycle) {
        report.issues.push({
          severity: LINT_SEVERITY_ERROR,
          code: LINT_CODE_MIRROR_CANVAS_CYCLE,
          path: `mirror/canvas`,
          message: `自由画布存在循环嵌套：${cycle.join(" → ")}`,
          domain: "mirror",
          target_type: "mirror_canvas",
          target_id: "canvas",
        });
      }
      for (const canvasItem of fullCanvasItems) {
        const refs = collectCanvasPayloadRefs(canvasItem.payload as CanvasModulePayload);
        for (const targetId of [...refs.moduleIds, ...refs.mirrorItemIds]) {
          if (!activeMirrorIds.has(targetId)) {
            report.issues.push({
              severity: LINT_SEVERITY_WARNING,
              code: LINT_CODE_MIRROR_CANVAS_DANGLING_REF,
              path: `mirror/canvas/${canvasItem.slug}`,
              message: `蓝图画布「${canvasItem.title}」引用了不存在或已删除的蓝图条目 "${targetId}"`,
              domain: "mirror",
              target_type: "mirror_item",
              target_id: canvasItem.id,
            });
          }
        }
        for (const wikiId of refs.wikiDocIds) {
          if (!activeWikiIds.has(wikiId)) {
            report.issues.push({
              severity: LINT_SEVERITY_WARNING,
              code: LINT_CODE_MIRROR_CANVAS_DANGLING_REF,
              path: `mirror/canvas/${canvasItem.slug}`,
              message: `蓝图画布「${canvasItem.title}」引用了不存在或已归档的 Wiki 文档 "${wikiId}"`,
              domain: "mirror",
              target_type: "mirror_item",
              target_id: canvasItem.id,
            });
          }
        }
      }
    }
  }
  return report;
}

export async function lintWorkspace(workspace: string): Promise<LintReport> {
  const resolvedWorkspace = path.resolve(workspace);
  const diskPages = await collectWikiPages(resolvedWorkspace);
  const pages: LintPageInput[] = [];
  for (const page of diskPages) {
    const content = await readFile(page.absPath, "utf8");
    pages.push({ ...page, content });
  }

  const rawSources = new Set<string>();
  let sourceCount = 0;
  const sourcesDir = path.join(resolvedWorkspace, "raw", "sources");
  try {
    for (const entry of await readdir(sourcesDir, { withFileTypes: true })) {
      if (!entry.isDirectory() && entry.name !== ".gitkeep") {
        sourceCount += 1;
        rawSources.add(entry.name);
        rawSources.add(`raw/sources/${entry.name}`);
      }
    }
  } catch (error) {
    if (!isNotFound(error)) throw error;
  }

  let logContent: string | undefined;
  const logPath = path.join(resolvedWorkspace, "wiki", "log.md");
  try {
    logContent = await readFile(logPath, "utf8");
  } catch (error) {
    if (!isNotFound(error)) throw error;
  }

  const report = lintPages(pages, {
    rawSources,
    workspaceRoot: resolvedWorkspace,
    logContent,
    sourceCount,
    structurePolicyMode: "report",
  });

  // Disk-only check: verify source content_hash against actual raw file bytes.
  for (const page of pages) {
    if (page.isSystem) continue;
    const fm = parseFrontmatter(page.content);
    if (
      fm.type === "source" &&
      fm.origin &&
      fm.origin !== "user-input" &&
      fm.origin !== "conversation" &&
      fm.content_hash &&
      SHA256_HEX_RE.test(fm.content_hash)
    ) {
      const originPath = path.resolve(resolvedWorkspace, fm.origin);
      const rawRoot = path.resolve(resolvedWorkspace, "raw");
      if (!originPath.startsWith(rawRoot + path.sep)) {
        report.issues.push({
          severity: LINT_SEVERITY_ERROR,
          code: LINT_CODE_SOURCE_INVALID,
          path: page.relPath,
          message: `origin 必须位于 raw 内: ${fm.origin}`,
        });
        continue;
      }
      try {
        const bytes = await readFile(originPath);
        const actual = createHash("sha256").update(bytes).digest("hex");
        if (actual !== fm.content_hash.toLowerCase()) {
          report.issues.push({
            severity: LINT_SEVERITY_ERROR,
            code: LINT_CODE_SOURCE_INVALID,
            path: page.relPath,
            message: "content_hash 与 origin 文件内容不匹配",
          });
        }
      } catch {
        report.issues.push({
          severity: LINT_SEVERITY_ERROR,
          code: LINT_CODE_SOURCE_INVALID,
          path: page.relPath,
          message: `origin 文件不存在: ${fm.origin}`,
        });
      }
    }
  }

  return report;
}

export function lintHasErrors(report: LintReport): boolean {
  return report.issues.some((issue) => issue.severity === LINT_SEVERITY_ERROR);
}

export async function collectWikiPages(workspace: string): Promise<WikiPage[]> {
  const wikiRoot = path.join(workspace, "wiki");
  const pages: WikiPage[] = [];

  async function walk(dir: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      if (isNotFound(error)) return;
      throw error;
    }
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath);
        continue;
      }
      if (!entry.name.toLowerCase().endsWith(".md") || entry.name === ".gitkeep") continue;
      const relPath = path.relative(workspace, fullPath).split(path.sep).join("/");
      const kind = classifyWikiPath(relPath);
      pages.push({
        relPath,
        absPath: fullPath,
        subdir: wikiSubdirFromPath(relPath),
        inTypedSubdir: kind === "typed_content",
        isSystem: kind === "system" || kind === "reserved_top_level",
        isMisplaced: kind === "misplaced",
      });
    }
  }

  await walk(wikiRoot);
  return pages;
}

/** Map every accepted alias (full path, path without .md, basename) to the
 * canonical page path, so orphan checks compare against `page.relPath`. */
export function buildWikiPathIndex(pages: WikiPage[]): Map<string, string> {
  const index = new Map<string, string>();
  for (const page of pages) {
    index.set(page.relPath.toLowerCase(), page.relPath);
    const base = path.posix.basename(page.relPath).toLowerCase();
    const stem = base.endsWith(".md") ? base.slice(0, -3) : base;
    const dir = path.posix.dirname(page.relPath);
    if (dir !== ".") index.set(`${dir}/${stem}`.toLowerCase(), page.relPath);
    index.set(stem.toLowerCase(), page.relPath);
  }
  return index;
}

interface RawLinkTarget {
  raw: string;
  target: string;
  isDoubleBracket: boolean;
}

function extractRawLinkTargets(content: string, sourceRelPath: string): RawLinkTarget[] {
  const cleaned = stripInlineCodeSpans(stripFencedCodeBlocks(content));
  const targets: RawLinkTarget[] = [];
  const seen = new Set<string>();
  const add = (raw: string, target: string, isDoubleBracket: boolean) => {
    const key = `${isDoubleBracket ? "w" : "m"}:${target}`;
    if (!target || seen.has(key)) return;
    seen.add(key);
    targets.push({ raw, target, isDoubleBracket });
  };

  for (const match of cleaned.matchAll(WIKI_DOUBLE_BRACKET_RE)) {
    const raw = (match[1] ?? "").trim();
    if (!raw || isBlueprintLinkTarget(raw)) continue;
    add(raw, raw, true);
  }

  const wikiRel = wikiRelDir(sourceRelPath);
  for (const match of cleaned.matchAll(WIKI_LINK_RE)) {
    if (match[1] === "!") continue;
    const href = (match[3] ?? "").trim();
    if (!href || isExternalOrAssetLink(href)) continue;
    add(href, resolveHrefToWikiTarget(href, wikiRel), false);
  }
  return targets;
}

export function extractLinkTargets(content: string, sourceRelPath: string): string[] {
  return extractRawLinkTargets(content, sourceRelPath).map((t) => t.target);
}

function wikiRelDir(relPath: string): string {
  const normalized = relPath.split(path.sep).join("/");
  if (!normalized.startsWith("wiki/")) return "";
  const dir = path.posix.dirname(normalized);
  if (dir === "wiki") return "";
  return `${dir.replace(/^wiki\//, "")}/`;
}

function resolveHrefToWikiTarget(href: string, wikiRel: string): string {
  const value = href.trim();
  if (!value) return "";
  if (/^archive:/i.test(value)) return value;
  if (value.startsWith("/wiki/")) return value.slice("/wiki/".length);
  if (value.startsWith("wiki/")) return value.slice("wiki/".length);
  if (value.startsWith("./")) return normalizeWikiPath(wikiRel + value.slice(2));
  if (value.startsWith("../")) return normalizeWikiPath(wikiRel + value);
  if (!value.includes("/")) return normalizeWikiPath(wikiRel + value);
  return normalizeWikiPath(value);
}

function normalizeWikiPath(value: string): string {
  const clean: string[] = [];
  for (const part of value.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (clean.length > 0) clean.pop();
    } else {
      clean.push(part);
    }
  }
  return clean.join("/");
}

export function resolveWikiTarget(index: Map<string, string>, target: string): string {
  const trimmed = target.trim().replace(/^\/+|\/+$/g, "");
  if (!trimmed) return "";
  // Links often write spaces where filenames/titles use underscores
  // ([[Adam Foroughi]] vs Adam_Foroughi.md); check both variants.
  const variants = new Set([trimmed, trimmed.replace(/ /g, "_"), trimmed.replace(/_/g, " ")]);
  for (const variant of variants) {
    const lower = variant.toLowerCase();
    const candidates = [`wiki/${lower}`, `wiki/${lower}.md`, lower, `${lower}.md`];
    for (const candidate of candidates) {
      const resolved = index.get(candidate);
      if (resolved) return resolved;
    }
  }
  return "";
}
function isExternalOrAssetLink(href: string): boolean {
  if (
    href.startsWith("http://") ||
    href.startsWith("https://") ||
    href.startsWith("#") ||
    href.startsWith("mailto:")
  ) {
    return true;
  }
  const lower = href.toLowerCase();
  return [".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"].some((ext) => lower.endsWith(ext));
}

function isExternalReferenceText(text: string): boolean {
  if (isExternalOrAssetLink(text)) return true;
  if (/^\[[^\]]+\]\(\s*(?:https?:\/\/|mailto:)/i.test(text)) return true;
  if (!text.startsWith("[[") && !text.startsWith("archive:") && /\bhttps?:\/\/\S+/i.test(text)) {
    return true;
  }
  return false;
}

function stripReferenceAnnotation(text: string): string {
  if (text.startsWith("[[")) return text;
  const idx = text.indexOf(" — ");
  return idx > 0 ? text.slice(0, idx).trim() : text;
}

function isPlainTextBibliographicCitation(text: string): boolean {
  if (!text) return false;
  if (text.includes("[[") || text.includes("]]")) return false;
  if (/^(?:archive:|blueprint:|mirror:|wiki\/|raw\/|sources\/|concepts\/|entities\/|experiences\/|synthesis\/|\.\.?\/)/i.test(text)) {
    return false;
  }
  const stripped = stripReferenceAnnotation(text);
  if (/\.md\]?$/i.test(stripped)) return false;
  // Descriptive prose citations (book/podcast/portal note/ledger reference) contain punctuation/spaces
  // rather than a bare slug or file path.
  if (/[：，。（）→]|`/.test(text)) return true;
  if (text.includes(" — ") && !stripped.includes("/")) return true;
  return false;
}

function isOrphanExcluded(relPath: string): boolean {
  const normalized = relPath.split(path.sep).join("/");
  if (isWikiSystemPath(normalized)) return true;
  if (isFolderOverviewPath(normalized)) return true;
  if (normalized === "wiki/overview.md") return true;
  if (normalized.startsWith("wiki/sources/")) {
    return !normalized.slice("wiki/sources/".length).includes("/");
  }
  return false;
}

function normalizeNameKey(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[ _\-　]/g, "");
}

function lintDuplicatePages(pages: WikiPage[]): LintIssue[] {
  const groups = new Map<string, WikiPage[]>();
  for (const page of pages) {
    if (!page.inTypedSubdir || page.isSystem) continue;
    const dir = path.posix.dirname(page.relPath);
    const list = groups.get(dir) ?? [];
    list.push(page);
    groups.set(dir, list);
  }

  const issues: LintIssue[] = [];
  for (const group of groups.values()) {
    const normalized = new Map<string, string[]>();
    for (const page of group) {
      const base = path.posix.basename(page.relPath);
      const ext = path.posix.extname(base);
      const stem = ext ? base.slice(0, -ext.length) : base;
      const key = normalizeNameKey(stem);
      const list = normalized.get(key) ?? [];
      list.push(page.relPath);
      normalized.set(key, list);
    }
    for (const paths of normalized.values()) {
      if (paths.length < 2) continue;
      for (const relPath of paths) {
        issues.push({
          severity: LINT_SEVERITY_WARNING,
          code: LINT_CODE_DUPLICATE_PAGE,
          path: relPath,
          message: `疑似重复页面：同目录下存在归一化文件名相同的页面 [${paths.join(" ")}]`,
        });
      }
    }
  }
  return issues;
}

function lintGlobalDuplicatePages(parsedPages: ParsedLintPage[]): LintIssue[] {
  const groups = new Map<string, Set<string>>();
  for (const item of parsedPages) {
    if (item.archived || item.page.isSystem || !item.page.inTypedSubdir || item.page.subdir === "sources" || isFolderOverviewPath(item.page.relPath)) continue;
    const filename = path.posix.basename(item.page.relPath);
    const values = [
      item.fm.title || titleFromFilename(filename),
      filename.slice(0, -path.posix.extname(filename).length),
      ...(item.fm.aliases ?? []),
    ];
    for (const value of values) {
      const key = normalizeCanonicalPageName(value);
      if (!key) continue;
      const paths = groups.get(key) ?? new Set<string>();
      paths.add(item.page.relPath);
      groups.set(key, paths);
    }
  }

  const issues = new Map<string, LintIssue>();
  for (const paths of groups.values()) {
    if (paths.size < 2) continue;
    const all = [...paths].sort();
    for (const relPath of paths) {
      if (issues.has(relPath)) continue;
      issues.set(relPath, {
        severity: LINT_SEVERITY_ERROR,
        code: LINT_CODE_GLOBAL_DUPLICATE_PAGE,
        path: relPath,
        message: `全局规范化标题、文件名或 alias 冲突: [${all.join(" ")}]`,
      });
    }
  }
  return [...issues.values()];
}

function lintPyramidFolders(parsedPages: ParsedLintPage[], options: LintOptions): LintIssue[] {
  const folderMeta = new Map((options.folders ?? []).map((folder) => [folder.path, folder]));
  const allFolders = new Set<string>();
  const directPages = new Map<string, number>();
  for (const item of parsedPages) {
    if (item.archived || !item.page.inTypedSubdir || item.page.isSystem || isFolderOverviewPath(item.page.relPath)) continue;
    const folder = path.posix.dirname(item.page.relPath).replace(/^wiki\/?/, "");
    if (!folder || folder === "." || !isTopicFolder(folder)) continue;
    directPages.set(folder, (directPages.get(folder) ?? 0) + 1);
    const parts = folder.split("/");
    for (let index = 1; index <= parts.length; index += 1) {
      const ancestor = parts.slice(0, index).join("/");
      if (isTopicFolder(ancestor)) allFolders.add(ancestor);
    }
  }
  if (options.folders) {
    for (const folder of options.folders) {
      if (isTopicFolder(folder.path)) allFolders.add(folder.path);
    }
  }

  const directChildCount = new Map<string, number>();
  for (const candidate of allFolders) {
    const slashIdx = candidate.lastIndexOf("/");
    if (slashIdx > 0) {
      const parent = candidate.slice(0, slashIdx);
      directChildCount.set(parent, (directChildCount.get(parent) ?? 0) + 1);
    }
  }

  const totalTopicDocs = [...directPages.values()].reduce((sum, count) => sum + count, 0);
  const checkSmallFanout = totalTopicDocs >= (options.minTotalDocsForSmallFanout ?? 0);
  const issues: LintIssue[] = [];
  for (const folder of [...allFolders].sort()) {
    const depth = folder.split("/").length;
    if (options.structurePolicyMode !== "legacy" && !folder.split("/").every((seg) => isCanonicalSlugSegment(seg))) {
      issues.push({
        severity: LINT_SEVERITY_WARNING,
        code: LINT_CODE_FILENAME_NONCANONICAL,
        path: `wiki/${folder}`,
        message: "Wiki 目录段应使用全英文小写 kebab-case slug（^[a-z0-9]+(?:-[a-z0-9]+)*$）",
        domain: "wiki",
        target_type: "folder",
        target_id: folder,
      });
    }
    const meta = folderMeta.get(folder);
    if (
      options.folders &&
      (!meta?.display_name.trim() ||
        !meta.description.trim() ||
        (options.structurePolicyMode !== "legacy" && isBareSlugDisplayName(meta.display_name, folder)))
    ) {
      issues.push({
        severity: LINT_SEVERITY_WARNING,
        code: LINT_CODE_FOLDER_METADATA_MISSING,
        path: `wiki/${folder}`,
        message: "主题域/组必须填写人类可读 display_name（勿用英文 slug 占位）与收什么/不收什么/相邻边界的 description",
        domain: "wiki",
        target_type: "folder",
        target_id: folder,
      });
    }
    if (depth > WIKI_TOPIC_MAX_DEPTH || (depth === WIKI_TOPIC_MAX_DEPTH && !options.approvedDeepFolders?.has(folder))) {
      issues.push({
        severity: depth > WIKI_TOPIC_MAX_DEPTH ? LINT_SEVERITY_ERROR : LINT_SEVERITY_WARNING,
        code: LINT_CODE_TOPIC_DEPTH_EXCEEDED,
        path: `wiki/${folder}`,
        message: depth > WIKI_TOPIC_MAX_DEPTH ? "主题目录超过四层" : "第四层主题目录缺少书面复核理由",
        domain: "wiki",
        target_type: "folder",
        target_id: folder,
      });
    }

    const childGroups = directChildCount.get(folder) ?? 0;
    const pages = directPages.get(folder) ?? 0;
    const tooSmall = checkSmallFanout && (depth === 1 ? childGroups < 4 : childGroups === 0 && pages < 3);
    const tooLarge = depth === 1 ? childGroups > 10 : childGroups > 12 || pages > 50;
    if (tooSmall || tooLarge) {
      issues.push({
        severity: LINT_SEVERITY_WARNING,
        code: LINT_CODE_FOLDER_FANOUT,
        path: `wiki/${folder}`,
        message: `目录扇出需语义复核（主题组 ${childGroups} 个，直属页面 ${pages} 页）；不要为凑阈值自动拆并`,
        domain: "wiki",
        target_type: "folder",
        target_id: folder,
      });
    }
  }
  return issues;
}

function isTopicFolder(folder: string): boolean {
  const root = folder.split("/")[0]?.toLowerCase() ?? "";
  return Boolean(root) && !LEGACY_TYPE_ROOTS.has(root) && !["sources", "templates", "raw"].includes(root);
}

export function experienceShapeScore(content: string): number {
  const headings = [...content.matchAll(/^#{2,3}\s+(.+)$/gm)].map((match) =>
    (match[1] ?? "").trim().toLowerCase().replace(/[：:].*$/, ""),
  );
  const signals = ["症状", "现象", "最短判别", "根因", "处理", "验证", "复发记录", "symptoms", "root cause", "verification"];
  return new Set(headings.filter((heading) => signals.some((signal) => heading.includes(signal)))).size;
}

export function docRelativePath(doc: { path: string; filename: string }): string {
  return `${doc.path.replace(/^\/+/, "")}${doc.filename}`;
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: string }).code === "ENOENT"
  );
}
