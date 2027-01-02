import { loadChunkConfig } from "../engine/chunker.js";
import { isOverviewPseudoPath } from "../engine/folder_overview.js";
import { normalizeWikiContent, type ExtractedReferenceEntry } from "../engine/ref_sections.js";
import { syncWikiDocumentBlueprintLinksFromContent } from "../mirror/wiki_sync.js";
import type { Store } from "../store/interfaces.js";
import { syncDocumentMetaFromContent } from "../store/postgres/doc_meta.js";
import {
  buildPageChunks,
  loadSpaceReferenceCatalog,
  rebuildReferences,
  storeReferenceEntries,
} from "./dbapply.js";

export async function rebuildDerived(db: Store): Promise<number> {
  const [docs, chunkConfig] = await Promise.all([
    db.listDocumentsWithContent(),
    loadChunkConfig(db),
  ]);
  const wikiPaths: string[] = [];
  for (const doc of docs) {
    syncDocumentMetaFromContent(doc);
    await db.storeChunks(doc.id, buildPageChunks(doc.id, doc.content, chunkConfig));
    if (doc.source_kind === "wiki" && doc.relative_path && !isOverviewPseudoPath(doc.relative_path)) {
      wikiPaths.push(doc.relative_path);
    }
  }

  await rebuildReferences(db, wikiPaths);
  return docs.length;
}

/**
 * Rebuild reference entries, reference edges, and auto-derived mirror_links
 * for the documents touched by a change set (e.g. rollback or single-revision restore).
 * Chunks are already incrementally updated inside the revision transaction, so unrelated
 * documents and their embeddings stay completely untouched.
 */
export async function rebuildReferencesForChangeSet(db: Store, changeSetId: string): Promise<string[]> {
  if (!changeSetId || typeof db.listChangeSetRevisions !== "function") return [];
  const revisions = await db.listChangeSetRevisions(changeSetId);
  const paths = new Set<string>();
  const deletedDocIds = new Set<string>();
  for (const rev of revisions) {
    if (rev.operation === "delete") {
      if (rev.document_id) deletedDocIds.add(rev.document_id);
      continue;
    }
    const rel = (rev.relative_path ?? "").trim();
    if (!rel || isOverviewPseudoPath(rel)) continue;
    if (rev.source_kind && rev.source_kind !== "wiki") continue;
    paths.add(rel);
  }
  const affected = [...paths];
  if (affected.length > 0) {
    const docs = [];
    const extracted = new Map<string, ExtractedReferenceEntry[]>();
    for (const rel of affected) {
      const doc = await db.getDocumentByRelativePath(rel).catch(() => null);
      if (!doc) continue;
      docs.push(doc);
      const norm = normalizeWikiContent(doc.content ?? "", doc.source_kind, doc.file_type);
      if (norm.entries.length > 0) {
        extracted.set(rel, norm.entries);
      }
    }
    const catalog = await loadSpaceReferenceCatalog(db, docs);
    if (extracted.size > 0) {
      await storeReferenceEntries(db, extracted, undefined, catalog);
    }
    await rebuildReferences(db, affected, catalog);
    for (const doc of docs) {
      await syncWikiDocumentBlueprintLinksFromContent(db, doc).catch(() => undefined);
    }
  }
  if (deletedDocIds.size > 0 && typeof db.deleteMirrorLinksForTarget === "function") {
    for (const docId of deletedDocIds) {
      await db.deleteMirrorLinksForTarget("wiki_document", docId).catch(() => undefined);
    }
  }
  return affected;
}
