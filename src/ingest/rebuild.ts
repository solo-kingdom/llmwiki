import { loadChunkConfig } from "../engine/chunker.js";
import { isOverviewPseudoPath } from "../engine/folder_overview.js";
import type { Store } from "../store/interfaces.js";
import { syncDocumentMetaFromContent } from "../store/postgres/doc_meta.js";
import { buildPageChunks, rebuildReferences } from "./dbapply.js";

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
 * Rebuild reference edges only for the documents touched by a change set
 * (e.g. rollback or single-revision restore). Chunks are already incrementally
 * updated inside the revision transaction, so unrelated documents and their
 * embeddings stay completely untouched.
 */
export async function rebuildReferencesForChangeSet(db: Store, changeSetId: string): Promise<string[]> {
  if (!changeSetId || typeof db.listChangeSetRevisions !== "function") return [];
  const revisions = await db.listChangeSetRevisions(changeSetId);
  const paths = new Set<string>();
  for (const rev of revisions) {
    if (rev.operation === "delete") continue;
    const rel = (rev.relative_path ?? "").trim();
    if (!rel || isOverviewPseudoPath(rel)) continue;
    if (rev.source_kind && rev.source_kind !== "wiki") continue;
    paths.add(rel);
  }
  const affected = [...paths];
  if (affected.length > 0) {
    await rebuildReferences(db, affected);
  }
  return affected;
}
