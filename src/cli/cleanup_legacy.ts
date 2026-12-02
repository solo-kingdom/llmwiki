import { randomUUID } from "node:crypto";
import type { Store } from "../store/interfaces.js";
import type { Document, PageWrite } from "../store/types.js";
import { openCliStore } from "./workspace.js";

const LEGACY_EXACT_PATHS = new Set(["wiki/log.md", "wiki/index.md"]);
const AUTO_START = "<!-- AUTO_OVERVIEW_START -->";
const AUTO_END = "<!-- AUTO_OVERVIEW_END -->";

export function isLegacySystemPagePath(relativePath: string): boolean {
  const normalized = relativePath.trim().replace(/^\/+/, "");
  return LEGACY_EXACT_PATHS.has(normalized) || normalized.startsWith("wiki/templates/");
}

export function isLegacyOverviewPagePath(relativePath: string): boolean {
  const normalized = relativePath.trim().replace(/^\/+/, "");
  return normalized === "wiki/overview.md" || (normalized.startsWith("wiki/") && normalized.endsWith("/_overview.md"));
}

export function hasManualOverviewNotes(content: string): boolean {
  let text = content.replace(/^---\s*\n[\s\S]*?\n---\s*(\n|$)/, "");
  const startIdx = text.indexOf(AUTO_START);
  const endIdx = text.indexOf(AUTO_END);
  if (startIdx >= 0 && endIdx > startIdx) {
    text = `${text.slice(0, startIdx)}\n${text.slice(endIdx + AUTO_END.length)}`;
  }
  const meaningfulLines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => {
      if (!l) return false;
      if (l.startsWith("# ")) return false;
      if (l === "> 本页为目录自动聚合概览节点。") return false;
      if (l === "先按读者问题选择主题域，再进入主题组；page_type 只表示页面职责，不代表目录。") return false;
      if (l.startsWith("> ")) return false;
      return true;
    });
  return meaningfulLines.length > 0;
}

export interface CleanupLegacyResult {
  dryRun: boolean;
  candidates: Array<{ id: string; relative_path: string; title: string }>;
  skippedManualOverviews?: Array<{ id: string; relative_path: string; title: string }>;
  deletedCount: number;
  changeSetId: string;
}

export async function cleanupLegacyOverviewPages(
  store: Store,
  apply: boolean,
): Promise<CleanupLegacyResult> {
  const docs =
    typeof store.listDocumentsWithContent === "function"
      ? await store.listDocumentsWithContent()
      : await store.listDocumentsFiltered({ archived: "include" });
  const overviews = docs.filter((doc) => isLegacyOverviewPagePath(doc.relative_path));
  const safeToDelete: Document[] = [];
  const skippedManualOverviews: Array<{ id: string; relative_path: string; title: string }> = [];
  for (const doc of overviews) {
    if (hasManualOverviewNotes(doc.content ?? "")) {
      skippedManualOverviews.push({ id: doc.id, relative_path: doc.relative_path, title: doc.title });
    } else {
      safeToDelete.push(doc);
    }
  }
  const candidates = safeToDelete.map((doc) => ({
    id: doc.id,
    relative_path: doc.relative_path,
    title: doc.title,
  }));
  if (!apply || safeToDelete.length === 0) {
    return {
      dryRun: !apply,
      candidates,
      skippedManualOverviews,
      deletedCount: 0,
      changeSetId: "",
    };
  }
  const changeSetId = randomUUID();
  const writes: PageWrite[] = safeToDelete.map((doc) => ({
    relative_path: doc.relative_path,
    document: null,
    operation: "delete",
    chunks: [],
    refs: [],
  }));
  await store.applyChangeSet(
    {
      id: changeSetId,
      kind: "delete",
      summary: `cleanup ${safeToDelete.length} legacy overview page(s)`,
      page_count: writes.length,
      created_at: "",
    },
    writes,
  );
  return {
    dryRun: false,
    candidates,
    skippedManualOverviews,
    deletedCount: writes.length,
    changeSetId,
  };
}

export async function cleanupLegacySystemPages(
  store: Store,
  apply: boolean,
): Promise<CleanupLegacyResult> {
  const docs = await store.listDocumentsFiltered({ archived: "include" });
  const matches: Document[] = docs.filter((doc) => isLegacySystemPagePath(doc.relative_path));
  const candidates = matches.map((doc) => ({
    id: doc.id,
    relative_path: doc.relative_path,
    title: doc.title,
  }));

  if (!apply || matches.length === 0) {
    return {
      dryRun: !apply,
      candidates,
      deletedCount: 0,
      changeSetId: "",
    };
  }

  const changeSetId = randomUUID();
  const writes: PageWrite[] = matches.map((doc) => ({
    relative_path: doc.relative_path,
    document: null,
    operation: "delete",
    chunks: [],
    refs: [],
  }));
  await store.applyChangeSet(
    {
      id: changeSetId,
      kind: "delete",
      summary: `cleanup ${matches.length} legacy system page(s)`,
      page_count: writes.length,
      created_at: "",
    },
    writes,
  );
  return {
    dryRun: false,
    candidates,
    deletedCount: writes.length,
    changeSetId,
  };
}

export async function runCleanupLegacy(
  opts: { dryRun?: boolean; apply?: boolean; overviews?: boolean },
  databaseUrl?: string,
): Promise<void> {
  const apply = Boolean(opts.apply);
  const store = await openCliStore(databaseUrl);
  try {
    const result = await cleanupLegacySystemPages(store, apply);
    if (result.candidates.length === 0) {
      console.log("No legacy system pages (wiki/log.md, wiki/index.md, wiki/templates/*) found.");
    } else {
      for (const item of result.candidates) {
        console.log(`${apply ? "[DELETE]" : "[DRY-RUN]"} ${item.relative_path} (${item.id})`);
      }
      if (apply) {
        console.log(`Deleted ${result.deletedCount} legacy system page(s) (change_set: ${result.changeSetId}).`);
      } else {
        console.log(`Found ${result.candidates.length} legacy system page(s). Re-run with --apply to delete.`);
      }
    }

    if (opts.overviews) {
      const overviewResult = await cleanupLegacyOverviewPages(store, apply);
      const skipped = overviewResult.skippedManualOverviews ?? [];
      if (overviewResult.candidates.length === 0 && skipped.length === 0) {
        console.log("No legacy overview pages (wiki/overview.md, */_overview.md) found.");
        return;
      }
      for (const item of overviewResult.candidates) {
        console.log(`${apply ? "[DELETE]" : "[DRY-RUN]"} ${item.relative_path} (${item.id})`);
      }
      for (const item of skipped) {
        console.log(`[SKIP-MANUAL] ${item.relative_path} (${item.id}) — contains manual prose outside AUTO_OVERVIEW markers`);
      }
      if (apply) {
        console.log(
          `Deleted ${overviewResult.deletedCount} legacy overview page(s), skipped ${skipped.length} manual overview page(s) (change_set: ${overviewResult.changeSetId || "none"}).`,
        );
      } else {
        console.log(
          `Found ${overviewResult.candidates.length} deletable legacy overview page(s) and ${skipped.length} manual overview page(s) to preserve. Re-run with --apply to delete.`,
        );
      }
    }
  } finally {
    await store.close();
  }
}
