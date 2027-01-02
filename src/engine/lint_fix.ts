import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { loadChunkConfig } from "./chunker.js";
import { parseFrontmatter, titleFromFilename, upsertFrontmatterFields } from "./frontmatter.js";
import { ReferenceParser } from "./references.js";
import { classifyWikiPath, isFolderOverviewPath } from "./wiki_org.js";
import { buildPageChunks, loadSpaceReferenceCatalog, rebuildReferences } from "../ingest/dbapply.js";
import type { Store } from "../store/interfaces.js";
import { syncDocumentMetaFromContent } from "../store/postgres/doc_meta.js";
import type { Document, PageWrite, ReferenceEntryInput, ReferenceEntryView } from "../store/types.js";

export type LintFixRule =
  | "clean_dead_reference_entries"
  | "fill_confidence"
  | "extract_description"
  | "clear_verified_stale";

export const ALL_LINT_FIX_RULES: readonly LintFixRule[] = [
  "clean_dead_reference_entries",
  "fill_confidence",
  "extract_description",
  "clear_verified_stale",
];

export interface LintFixItem {
  document_id: string;
  relative_path: string;
  title: string;
  rule: LintFixRule;
  summary: string;
  before?: string;
  after?: string;
}

export interface LintFixOptions {
  dry_run?: boolean;
  rules?: LintFixRule[];
  document_ids?: string[];
}

export interface LintFixResult {
  dry_run: boolean;
  applied: boolean;
  change_set_id?: string;
  total_fixes: number;
  affected_documents: number;
  by_rule: Record<LintFixRule, number>;
  items: LintFixItem[];
}

/**
 * Extract a concise single-line description from the first meaningful Markdown paragraph
 * (skipping YAML frontmatter, headings, fenced code blocks, blockquotes, and list-only lines).
 */
export function extractDescriptionFromBody(content: string, maxChars = 120): string {
  const withoutFm = content.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "");
  const lines = withoutFm.split(/\r?\n/);
  let fenceChar = "";
  let fenceLen = 0;
  const paragraphLines: string[] = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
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

    if (!trimmed) {
      if (paragraphLines.length > 0) break;
      continue;
    }
    if (/^#{1,6}\s/.test(trimmed) || /^[-*_]{3,}$/.test(trimmed) || trimmed.startsWith("|")) {
      if (paragraphLines.length > 0) break;
      continue;
    }
    if (/^(?:[-*+]|\d+\.)\s+/.test(trimmed) && paragraphLines.length === 0) {
      continue;
    }
    paragraphLines.push(trimmed.replace(/^>\s*/, ""));
    if (paragraphLines.join(" ").length >= maxChars * 1.5) break;
  }

  if (paragraphLines.length === 0) return "";
  const plain = paragraphLines
    .join(" ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/\s+/g, " ")
    .trim();

  if (!plain) return "";
  const chars = [...plain];
  if (chars.length <= maxChars) return plain;
  return `${chars.slice(0, maxChars - 1).join("").trimEnd()}…`;
}

function isExternalOrCitationEntry(rawText: string, kind: "related" | "source"): boolean {
  const t = rawText.trim();
  if (!t) return false;
  if (/^(?:https?:\/\/|mailto:|#|\[[^\]]+\]\(\s*(?:https?:\/\/|mailto:))/i.test(t)) return true;
  if (!t.startsWith("[[") && !t.startsWith("archive:") && /\bhttps?:\/\/\S+/i.test(t)) return true;
  if (kind === "source" && !t.includes("[[") && !/^(?:archive:|blueprint:|mirror:|wiki\/|raw\/)/i.test(t)) {
    if (/[：，。（）→]|`/.test(t)) return true;
    if (t.includes(" — ") && !t.split(" — ")[0]!.includes("/")) return true;
  }
  return false;
}

function matchesArchive(target: string, archivePaths: ReadonlySet<string>): boolean {
  const norm = target.trim().replace(/^\/+/, "");
  if (!norm) return false;
  if (archivePaths.has(norm)) return true;
  if (norm.startsWith("archives/") && archivePaths.has(norm.slice("archives/".length))) return true;
  return archivePaths.has(path.posix.basename(norm));
}

export async function runDeterministicLintFix(
  db: Store,
  options: LintFixOptions = {},
): Promise<LintFixResult> {
  const dryRun = options.dry_run !== false;
  const enabledRules = new Set<LintFixRule>(
    options.rules && options.rules.length > 0
      ? options.rules.filter((r): r is LintFixRule => ALL_LINT_FIX_RULES.includes(r))
      : ALL_LINT_FIX_RULES,
  );
  const targetDocIds = options.document_ids?.length ? new Set(options.document_ids) : null;

  const [docs, archiveFiles, refEntriesByDoc] = await Promise.all([
    db.listDocumentsWithContent(),
    typeof db.listArchiveFiles === "function" ? db.listArchiveFiles({}).catch(() => []) : Promise.resolve([]),
    typeof db.listReferenceEntriesBySpace === "function"
      ? db.listReferenceEntriesBySpace().catch(() => null)
      : Promise.resolve(null),
  ]);

  const archivePaths = new Set<string>();
  for (const af of archiveFiles) {
    if (af.deleted_at) continue;
    if (af.id) archivePaths.add(af.id);
    if (af.relative_path) {
      archivePaths.add(af.relative_path);
      archivePaths.add(`archives/${af.relative_path}`);
    }
    if (af.filename) archivePaths.add(af.filename);
  }

  const wikiDocs = docs.filter((d) => d.source_kind === "wiki" && !d.deleted_at && Boolean(d.relative_path));
  const rawSourceIds = new Set(docs.filter((d) => d.source_kind !== "wiki").map((d) => d.id));
  const docById = new Map(wikiDocs.map((d) => [d.id, d]));
  const refParser = new ReferenceParser(
    wikiDocs.map((d) => ({
      id: d.id,
      filename: d.filename,
      title: d.title || titleFromFilename(d.filename),
      path: d.path,
      aliases: d.aliases ?? [],
    })),
  );

  // Load mounted shared-space active documents so clean_dead_reference_entries never removes valid cross-space links.
  const mountedDocIds = new Set<string>();
  let mountedRefParser: ReferenceParser | null = null;
  if (typeof db.listMountedSpaces === "function" && typeof db.forSpace === "function") {
    const mountedSpaces = await db.listMountedSpaces(db.spaceId ?? "default").catch(() => []);
    if (mountedSpaces.length > 0) {
      const mountedCatalogs = await Promise.all(
        mountedSpaces.map(async (ms) => {
          const mStore = db.forSpace!(ms.id);
          if (typeof mStore.listDocumentCatalog === "function") {
            return mStore.listDocumentCatalog({ archived: "exclude", source_kind: "wiki" }).catch(() => []);
          }
          if (typeof mStore.listDocumentsFiltered === "function") {
            return mStore.listDocumentsFiltered({ archived: "exclude", source_kind: "wiki" }).catch(() => []);
          }
          return [];
        }),
      );
      const flatMounted = mountedCatalogs.flat();
      for (const md of flatMounted) {
        if (md.id) mountedDocIds.add(md.id);
      }
      if (flatMounted.length > 0) {
        mountedRefParser = new ReferenceParser(
          flatMounted.map((d) => ({
            id: d.id,
            filename: d.filename,
            title: d.title || titleFromFilename(d.filename),
            path: d.path,
            aliases: d.aliases ?? [],
          })),
        );
      }
    }
  }

  const byRule: Record<LintFixRule, number> = {
    clean_dead_reference_entries: 0,
    fill_confidence: 0,
    extract_description: 0,
    clear_verified_stale: 0,
  };
  const items: LintFixItem[] = [];
  const plannedWrites: PageWrite[] = [];
  const refOnlyUpdates: Array<{ docId: string; relPath: string; entries: ReferenceEntryInput[] }> = [];
  const touchedDocIds = new Set<string>();
  const chunkConfig = dryRun ? null : await loadChunkConfig(db);

  for (const doc of wikiDocs) {
    if (targetDocIds && !targetDocIds.has(doc.id)) continue;
    const relPath = doc.relative_path;
    const kind = classifyWikiPath(relPath);
    if (kind === "system" || kind === "reserved_top_level" || isFolderOverviewPath(relPath)) continue;

    const fm = parseFrontmatter(doc.content ?? "");
    const archived = Boolean(doc.archived_at || fm.archived_at);
    if (archived) continue;

    let nextContent = doc.content ?? "";
    let nextStaleSince = doc.stale_since ?? "";
    let contentChanged = false;
    let staleCleared = false;
    const fmPatch: Record<string, string> = {};

    // 1. fill_confidence
    if (enabledRules.has("fill_confidence") && kind === "typed_content" && !fm.confidence) {
      fmPatch.confidence = "medium";
      byRule.fill_confidence += 1;
      items.push({
        document_id: doc.id,
        relative_path: relPath,
        title: doc.title || doc.filename,
        rule: "fill_confidence",
        summary: "补齐默认 confidence: medium",
        before: "(缺失)",
        after: "confidence: medium",
      });
    }

    // 2. extract_description
    if (enabledRules.has("extract_description") && kind === "typed_content" && !fm.description) {
      const extractedDesc = extractDescriptionFromBody(nextContent);
      if (extractedDesc) {
        fmPatch.description = extractedDesc;
        byRule.extract_description += 1;
        items.push({
          document_id: doc.id,
          relative_path: relPath,
          title: doc.title || doc.filename,
          rule: "extract_description",
          summary: `从首段提取 description`,
          before: "(缺失)",
          after: extractedDesc,
        });
      }
    }

    if (Object.keys(fmPatch).length > 0) {
      nextContent = upsertFrontmatterFields(nextContent, fmPatch);
      contentChanged = true;
    }

    // 3. clear_verified_stale
    const hasVerified = Boolean((doc.last_verified || fm.last_verified || "").trim());
    if (enabledRules.has("clear_verified_stale") && nextStaleSince.trim() && hasVerified) {
      byRule.clear_verified_stale += 1;
      items.push({
        document_id: doc.id,
        relative_path: relPath,
        title: doc.title || doc.filename,
        rule: "clear_verified_stale",
        summary: `清除已核实页面的 stale_since（last_verified=${doc.last_verified || fm.last_verified}）`,
        before: nextStaleSince,
        after: "",
      });
      nextStaleSince = "";
      staleCleared = true;
    }

    // 4. clean_dead_reference_entries
    let cleanedEntries: ReferenceEntryInput[] | undefined;
    if (enabledRules.has("clean_dead_reference_entries")) {
      const entries: ReferenceEntryView[] = refEntriesByDoc
        ? (refEntriesByDoc.get(doc.id) ?? [])
        : typeof db.listReferenceEntries === "function"
          ? await db.listReferenceEntries(doc.id).catch(() => [])
          : [];
      if (entries.length > 0) {
        const kept: ReferenceEntryView[] = [];
        const removed: ReferenceEntryView[] = [];
        for (const entry of entries) {
          const boundId = (entry.targetDocumentId ?? "").trim();
          if (boundId) {
            const target = docById.get(boundId);
            if (target && !target.archived_at) {
              kept.push(entry);
              continue;
            }
            if (rawSourceIds.has(boundId) || mountedDocIds.has(boundId)) {
              kept.push(entry);
              continue;
            }
            // Bound target is deleted or archived -> remove
            removed.push(entry);
            continue;
          }
          const raw = entry.rawText.trim();
          if (!raw) {
            removed.push(entry);
            continue;
          }
          if (isExternalOrCitationEntry(raw, entry.kind)) {
            kept.push(entry);
            continue;
          }
          const unwrappedArchive = raw.replace(/^\[\[/, "").replace(/\]\]$/, "").trim();
          if (/^archive:/i.test(unwrappedArchive)) {
            const target = unwrappedArchive.replace(/^archive:/i, "").split("|")[0]!.split("#")[0]!.trim();
            if (target && matchesArchive(target, archivePaths)) kept.push(entry);
            else removed.push(entry);
            continue;
          }
          if (/^(?:blueprint|mirror):/i.test(unwrappedArchive)) {
            kept.push(entry);
            continue;
          }
          const candidate = unwrappedArchive.split("|")[0]!.split("#")[0]!.trim();
          const resolvedId = refParser.resolveLink(candidate, `${doc.path}${doc.filename}`);
          const resolvedTarget = resolvedId ? docById.get(resolvedId) : undefined;
          const resolvedInMounted = Boolean(
            mountedRefParser && mountedRefParser.resolveLink(candidate, `${doc.path}${doc.filename}`),
          );
          if ((resolvedTarget && !resolvedTarget.archived_at) || resolvedInMounted) {
            kept.push(entry);
          } else {
            removed.push(entry);
          }
        }
        if (removed.length > 0) {
          byRule.clean_dead_reference_entries += removed.length;
          items.push({
            document_id: doc.id,
            relative_path: relPath,
            title: doc.title || doc.filename,
            rule: "clean_dead_reference_entries",
            summary: `清理 ${removed.length} 条死链/归档尾部引用`,
            before: removed.map((r) => r.rawText).join(", "),
            after: "(已移除)",
          });
          cleanedEntries = kept.map((e, idx) => ({
            kind: e.kind,
            rawText: e.rawText,
            targetDocumentId: e.targetDocumentId,
            annotation: e.annotation,
            position: idx,
          }));
        }
      }
    }

    if (contentChanged || staleCleared || cleanedEntries !== undefined) {
      touchedDocIds.add(doc.id);
      if (!dryRun) {
        if (contentChanged || staleCleared) {
          const updatedDoc: Document = {
            ...doc,
            content: nextContent,
            content_hash: createHash("sha256").update(nextContent, "utf8").digest("hex"),
            stale_since: nextStaleSince,
          };
          syncDocumentMetaFromContent(updatedDoc);
          const parsedRefs = refParser.parseReferences(nextContent, `${updatedDoc.path}${updatedDoc.filename}`);
          plannedWrites.push({
            relative_path: relPath,
            document: updatedDoc,
            operation: "update",
            chunks: buildPageChunks(updatedDoc.id, nextContent, chunkConfig!),
            refs: parsedRefs.map((ref) => ({
              source_id: updatedDoc.id,
              target_id: ref.targetPath,
              ref_type: ref.refType,
              page: ref.page,
            })),
            ...(cleanedEntries !== undefined
              ? { ref_entries: cleanedEntries, ref_entries_mode: "replace" as const }
              : {}),
          });
        } else if (cleanedEntries !== undefined) {
          refOnlyUpdates.push({ docId: doc.id, relPath, entries: cleanedEntries });
        }
      }
    }
  }

  let changeSetId: string | undefined;
  if (!dryRun && (plannedWrites.length > 0 || refOnlyUpdates.length > 0)) {
    if (plannedWrites.length > 0) {
      changeSetId = randomUUID();
      await db.applyChangeSet(
        {
          id: changeSetId,
          kind: "manual",
          summary: `lint fix: ${items.length} deterministic fix(es) across ${touchedDocIds.size} page(s)`,
          page_count: plannedWrites.length,
          created_at: "",
        },
        plannedWrites,
      );
      const unpersisted = plannedWrites.filter((w) => w.document && !w.refs_persisted_in_tx);
      if (unpersisted.length > 0) {
        for (const w of unpersisted) {
          if (w.ref_entries !== undefined && w.document?.id) {
            await db.replaceReferenceEntriesInTx(w.document.id, w.ref_entries);
          }
        }
        const catalog = await loadSpaceReferenceCatalog(
          db,
          unpersisted.map((w) => w.document!).filter(Boolean),
        );
        await rebuildReferences(
          db,
          unpersisted.map((w) => w.relative_path),
          catalog,
        );
      }
    }
    if (refOnlyUpdates.length > 0) {
      for (const upd of refOnlyUpdates) {
        await db.replaceReferenceEntriesInTx(upd.docId, upd.entries);
      }
      await rebuildReferences(
        db,
        refOnlyUpdates.map((u) => u.relPath),
      );
      if (typeof db.bumpSpaceDataRevision === "function") {
        await db.bumpSpaceDataRevision().catch(() => undefined);
      }
    }
  }

  return {
    dry_run: dryRun,
    applied: !dryRun && items.length > 0,
    ...(changeSetId ? { change_set_id: changeSetId } : {}),
    total_fixes: items.length,
    affected_documents: touchedDocIds.size,
    by_rule: byRule,
    items,
  };
}
