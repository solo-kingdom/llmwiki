import type { Pool } from "pg";
import { folderPathFromWikiRelPath, wikiPageType } from "../../engine/wiki_org.js";
import type { IndexStore } from "../interfaces.js";
import {
  DEFAULT_SPACE_ID,
  type BuildKnowledgeGraphOptions,
  type GraphData,
  type GraphEdge,
  type GraphNode,
  type GraphOrphanMode,
} from "../types.js";
import { hiddenSubdirsWhere } from "./documents.js";
import { asNumber, asString, queryRows } from "./sql.js";

function normalizeGraphOptions(
  folderOrOptions?: string | BuildKnowledgeGraphOptions,
): {
  folderPrefix: string;
  domains: Set<"wiki" | "mirror" | "archives">;
  orphansOnly: boolean;
  orphanMode: GraphOrphanMode;
} {
  if (typeof folderOrOptions === "string" || folderOrOptions === undefined) {
    return {
      folderPrefix: folderOrOptions ?? "",
      domains: new Set(["wiki"]),
      orphansOnly: false,
      orphanMode: "isolated",
    };
  }
  const domains = new Set<"wiki" | "mirror" | "archives">();
  for (const raw of folderOrOptions.includeDomains ?? ["wiki"]) {
    if (raw === "wiki" || raw === "mirror" || raw === "archives") {
      domains.add(raw);
    }
  }
  if (domains.size === 0) domains.add("wiki");
  return {
    folderPrefix: folderOrOptions.folderPrefix ?? "",
    domains,
    orphansOnly: Boolean(folderOrOptions.orphansOnly),
    orphanMode: folderOrOptions.orphanMode === "no_inlink" ? "no_inlink" : "isolated",
  };
}

export function graphRepo(
  pool: Pool,
  spaceId = DEFAULT_SPACE_ID,
): Pick<IndexStore, "listWikiGraphEdges" | "buildKnowledgeGraph"> {
  return {
    async listWikiGraphEdges(): Promise<GraphEdge[]> {
      const rows = await queryRows(
        pool,
        `SELECT src.relative_path, tgt.relative_path, dr.reference_type
         FROM document_references dr
         JOIN documents src ON dr.source_document_id = src.id
         JOIN documents tgt ON dr.target_document_id = tgt.id
         WHERE dr.reference_type = 'links_to'
           AND src.space_id = $1 AND tgt.space_id = $1
           AND src.status != 'failed' AND tgt.status != 'failed'
           AND COALESCE(src.deleted_at, '') = '' AND COALESCE(tgt.deleted_at, '') = ''
           AND COALESCE(src.archived_at, '') = '' AND COALESCE(tgt.archived_at, '') = ''
           AND src.source_kind = 'wiki' AND tgt.source_kind = 'wiki'
           AND src.relative_path != '' AND tgt.relative_path != ''`,
        [spaceId],
      );
      return rows.map((row) => ({
        source: asString(row[0]),
        target: asString(row[1]),
        type: asString(row[2]),
      }));
    },

    async buildKnowledgeGraph(
      limit: number,
      folderOrOptions?: string | BuildKnowledgeGraphOptions,
    ): Promise<GraphData> {
      const opts = normalizeGraphOptions(folderOrOptions);
      const hiddenExclude = `AND NOT (${hiddenSubdirsWhere("d.relative_path")}) `;
      const cleanFolder = opts.folderPrefix.trim().replace(/^\/+|\/+$/g, "").replace(/^wiki\//, "");

      const nodeById = new Map<string, GraphNode>();
      const wikiIdToNodeId = new Map<string, string>();
      const rawEdges: GraphEdge[] = [];

      // 1. Wiki domain nodes & edges
      if (opts.domains.has("wiki")) {
        const args: unknown[] = [spaceId];
        let folderFilter = "";
        if (cleanFolder) {
          args.push(`wiki/${cleanFolder}/%`);
          folderFilter = `AND d.relative_path LIKE $2 `;
        }

        // Note: COUNT(dr.source_document_id) (NOT COUNT(*)) so orphan pages without
        // matching rows in document_references evaluate to 0 instead of 1.
        const wikiRows = await queryRows<[string, string, string, string, number]>(
          pool,
          `SELECT d.relative_path, d.id, COALESCE(d.title, ''), COALESCE(d.page_type, ''),
                  COUNT(dr.source_document_id) AS cnt
           FROM documents d
           LEFT JOIN document_references dr ON (
             (dr.source_document_id = d.id OR dr.target_document_id = d.id)
             AND dr.reference_type = 'links_to'
           )
           WHERE d.space_id = $1
             AND d.source_kind = 'wiki' AND d.status != 'failed' AND COALESCE(d.deleted_at, '') = ''
             AND COALESCE(d.archived_at, '') = ''
             AND d.relative_path != ''
             AND d.relative_path != 'wiki/overview.md'
             AND d.filename != '_overview.md'
             ${hiddenExclude}
             ${folderFilter}
           GROUP BY d.relative_path, d.id, d.title, d.page_type
           ORDER BY cnt DESC, d.relative_path`,
          args,
        );

        for (const row of wikiRows) {
          const relPath = asString(row[0]);
          const docId = asString(row[1]);
          const title = asString(row[2]);
          const storedType = asString(row[3]);
          const rawCnt = asNumber(row[4]);
          if (!relPath || !docId) continue;
          wikiIdToNodeId.set(docId, relPath);
          nodeById.set(relPath, {
            id: relPath,
            document_id: docId,
            title,
            type: storedType || wikiPageType(relPath),
            link_count: rawCnt,
            folder_path: folderPathFromWikiRelPath(relPath),
            in_degree: 0,
            out_degree: 0,
            domain: "wiki",
          });
        }

        const wikiEdgeRows = await queryRows(
          pool,
          `SELECT src.relative_path, tgt.relative_path, dr.reference_type
           FROM document_references dr
           JOIN documents src ON dr.source_document_id = src.id
           JOIN documents tgt ON dr.target_document_id = tgt.id
           WHERE dr.reference_type = 'links_to'
             AND src.space_id = $1 AND tgt.space_id = $1
             AND src.status != 'failed' AND tgt.status != 'failed'
             AND COALESCE(src.deleted_at, '') = '' AND COALESCE(tgt.deleted_at, '') = ''
             AND COALESCE(src.archived_at, '') = '' AND COALESCE(tgt.archived_at, '') = ''
             AND src.source_kind = 'wiki' AND tgt.source_kind = 'wiki'
             AND src.relative_path != '' AND tgt.relative_path != ''
             AND src.relative_path != 'wiki/overview.md' AND tgt.relative_path != 'wiki/overview.md'
             AND src.filename != '_overview.md' AND tgt.filename != '_overview.md'
             AND NOT (${hiddenSubdirsWhere("src.relative_path")})
             AND NOT (${hiddenSubdirsWhere("tgt.relative_path")})
           ORDER BY src.relative_path, tgt.relative_path`,
          [spaceId],
        );

        for (const row of wikiEdgeRows) {
          const source = asString(row[0]);
          const target = asString(row[1]);
          if (!source || !target || source === target) continue;
          rawEdges.push({
            source,
            target,
            type: asString(row[2]) || "links_to",
          });
        }
      }

      // 2. Mirror (Blueprint) domain nodes & mirror_links
      if (opts.domains.has("mirror")) {
        const mirrorRows = await queryRows<[string, string, string, string, string]>(
          pool,
          `SELECT id, category, slug, COALESCE(title, ''), COALESCE(folder_path, '')
           FROM mirror_items
           WHERE space_id = $1 AND COALESCE(deleted_at, '') = ''
           ORDER BY category, slug`,
          [spaceId],
        );
        for (const row of mirrorRows) {
          const itemId = asString(row[0]);
          const category = asString(row[1]) || "mirror";
          const slug = asString(row[2]);
          const title = asString(row[3]) || slug;
          const folderPath = asString(row[4]) || category;
          if (!itemId) continue;
          const nodeId = `mirror:${itemId}`;
          nodeById.set(nodeId, {
            id: nodeId,
            document_id: itemId,
            title,
            type: category,
            link_count: 0,
            folder_path: folderPath,
            in_degree: 0,
            out_degree: 0,
            domain: "mirror",
          });
        }

        const mirrorLinkRows = await queryRows<[string, string, string, string]>(
          pool,
          `SELECT source_item_id, target_type, target_id, COALESCE(relation, 'references')
           FROM mirror_links
           WHERE space_id = $1`,
          [spaceId],
        );
        for (const row of mirrorLinkRows) {
          const sourceItemId = asString(row[0]);
          const targetType = asString(row[1]);
          const targetId = asString(row[2]);
          const relation = asString(row[3]) || "references";
          const sourceNodeId = `mirror:${sourceItemId}`;
          let targetNodeId = "";
          if (targetType === "mirror_item") {
            targetNodeId = `mirror:${targetId}`;
          } else if (targetType === "wiki_document") {
            targetNodeId = wikiIdToNodeId.get(targetId) ?? "";
          } else if (targetType === "archive_file" && opts.domains.has("archives")) {
            targetNodeId = `archive:${targetId}`;
          }
          if (sourceNodeId && targetNodeId && sourceNodeId !== targetNodeId) {
            rawEdges.push({ source: sourceNodeId, target: targetNodeId, type: relation });
          }
        }
      }

      // 3. Archives domain nodes & document_archive_sources edges
      if (opts.domains.has("archives")) {
        const archiveRows = await queryRows<[string, string, string, string, string]>(
          pool,
          `SELECT id, filename, COALESCE(title, ''), COALESCE(kind, 'other'), COALESCE(folder_path, '')
           FROM archive_files
           WHERE space_id = $1 AND COALESCE(deleted_at, '') = ''
           ORDER BY relative_path`,
          [spaceId],
        );
        for (const row of archiveRows) {
          const fileId = asString(row[0]);
          const filename = asString(row[1]);
          const title = asString(row[2]) || filename;
          const kind = asString(row[3]) || "archive";
          const folderPath = asString(row[4]);
          if (!fileId) continue;
          const nodeId = `archive:${fileId}`;
          nodeById.set(nodeId, {
            id: nodeId,
            document_id: fileId,
            title,
            type: kind,
            link_count: 0,
            folder_path: folderPath,
            in_degree: 0,
            out_degree: 0,
            domain: "archive",
          });
        }

        const archiveEdgeRows = await queryRows<[string, string, string]>(
          pool,
          `SELECT das.archive_file_id, d.relative_path, COALESCE(das.relation, 'ingest_source')
           FROM document_archive_sources das
           JOIN documents d ON das.document_id = d.id
           JOIN archive_files af ON das.archive_file_id = af.id
           WHERE d.space_id = $1 AND af.space_id = $1
             AND COALESCE(d.deleted_at, '') = '' AND COALESCE(d.archived_at, '') = ''
             AND COALESCE(af.deleted_at, '') = ''
             AND d.source_kind = 'wiki' AND d.relative_path != ''`,
          [spaceId],
        );
        for (const row of archiveEdgeRows) {
          const sourceNodeId = `archive:${asString(row[0])}`;
          const targetNodeId = asString(row[1]);
          const relation = asString(row[2]) || "ingest_source";
          if (sourceNodeId && targetNodeId && sourceNodeId !== targetNodeId) {
            rawEdges.push({ source: sourceNodeId, target: targetNodeId, type: relation });
          }
        }
      }

      // Deduplicate valid edges & compute accurate in_degree / out_degree / link_count
      const dedupEdges: GraphEdge[] = [];
      const seenEdgeKeys = new Set<string>();
      const inDeg = new Map<string, number>();
      const outDeg = new Map<string, number>();

      for (const edge of rawEdges) {
        if (!nodeById.has(edge.source) || !nodeById.has(edge.target)) continue;
        const key = `${edge.source}\0${edge.target}\0${edge.type}`;
        if (seenEdgeKeys.has(key)) continue;
        seenEdgeKeys.add(key);
        dedupEdges.push(edge);
        outDeg.set(edge.source, (outDeg.get(edge.source) ?? 0) + 1);
        inDeg.set(edge.target, (inDeg.get(edge.target) ?? 0) + 1);
      }

      const allNodes: GraphNode[] = [];
      for (const node of nodeById.values()) {
        const ind = inDeg.get(node.id) ?? 0;
        const outd = outDeg.get(node.id) ?? 0;
        const computedCount = ind + outd;
        allNodes.push({
          ...node,
          in_degree: ind,
          out_degree: outd,
          link_count: computedCount,
        });
      }

      // Default `isolated` filters 0-edge nodes (link_count === 0); `no_inlink` matches Lint `orphan_page` (in_degree === 0).
      const filteredNodes = opts.orphansOnly
        ? allNodes.filter((n) => (opts.orphanMode === "no_inlink" ? (n.in_degree ?? 0) === 0 : n.link_count === 0))
        : allNodes;

      filteredNodes.sort((a, b) => b.link_count - a.link_count || a.id.localeCompare(b.id));

      const totalNodes = filteredNodes.length;
      const truncated = limit > 0 && totalNodes > limit;
      const effectiveLimit = limit <= 0 || totalNodes <= limit ? totalNodes : limit;
      const nodes = filteredNodes.slice(0, effectiveLimit);
      const selectedIds = new Set(nodes.map((n) => n.id));
      const edges =
        opts.orphansOnly && opts.orphanMode === "isolated"
          ? []
          : dedupEdges.filter((edge) => selectedIds.has(edge.source) && selectedIds.has(edge.target));

      return { nodes, edges, total_nodes: totalNodes, truncated };
    },
  };
}
