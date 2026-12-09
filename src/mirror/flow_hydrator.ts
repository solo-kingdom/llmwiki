import type { MirrorCategory } from "./categories.js";
import type {
  ArchitecturePayload,
  ConfigsPayload,
  EntitiesPayload,
  EnumsPayload,
  FlowAtlasSpec,
  IdentifiersPayload,
  RulesPayload,
} from "./payload_schema.js";
import type { MirrorItem } from "../store/types.js";

export interface DerivedMirrorLinkInput {
  target_type: "mirror_item";
  target_id: string;
  relation: string;
  meta: Record<string, unknown>;
}

export interface HydratedFlowRefSummary {
  id: string;
  category: MirrorCategory;
  slug: string;
  title: string;
  subtitle: string;
  plain: string;
  status: string;
  source_ref: string;
  verified_at: string;
}

export interface HydratedFlowResult {
  spec: FlowAtlasSpec;
  resolvedItems: Record<string, HydratedFlowRefSummary>;
  drillDownFlows: Record<string, { id: string; slug: string; title: string; subtitle: string }>;
}

function relationForCategory(category?: string): string {
  switch (category) {
    case "architecture":
      return "uses_service";
    case "entities":
      return "uses_entity";
    case "identifiers":
      return "uses_identifier";
    case "enums":
      return "uses_enum";
    case "configs":
      return "uses_config";
    case "data":
      return "uses_data";
    case "interfaces":
      return "uses_interface";
    case "rules":
      return "uses_rule";
    case "flows":
      return "drill_down";
    default:
      return "references";
  }
}

/**
 * Extract all mirror_item references declared inside a FlowAtlasSpec so the store
 * can atomically sync auto-derived mirror_links on flow save.
 */
export function extractDerivedLinksFromFlowSpec(spec: FlowAtlasSpec): DerivedMirrorLinkInput[] {
  const out: DerivedMirrorLinkInput[] = [];
  const seen = new Set<string>();
  const add = (targetId: string, relation: string, meta: Record<string, unknown>) => {
    const cleanId = targetId.trim();
    if (!cleanId) return;
    const key = `${cleanId}|${relation}|${String(meta.nodeId ?? meta.conceptId ?? meta.serviceId ?? meta.configKey ?? "")}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ target_type: "mirror_item", target_id: cleanId, relation, meta });
  };

  for (const node of spec.nodes ?? []) {
    if (node.refItemId) {
      add(node.refItemId, relationForCategory(node.refCategory), {
        nodeId: node.id,
        nodeEntity: node.entity,
      });
    }
    if (node.drillDownFlowId) {
      add(node.drillDownFlowId, "drill_down", {
        nodeId: node.id,
        nodeEntity: node.entity,
      });
    }
  }
  for (const svc of spec.services ?? []) {
    if (svc.refItemId) {
      add(svc.refItemId, "uses_service", { serviceId: svc.id, serviceName: svc.name });
    }
  }
  for (const [cfgKey, cfg] of Object.entries(spec.configs ?? {})) {
    if (cfg.refItemId) {
      add(cfg.refItemId, "uses_config", { configKey: cfgKey, configTitle: cfg.title });
    }
  }
  for (const concept of spec.concepts ?? []) {
    if (concept.refItemId) {
      add(concept.refItemId, relationForCategory(concept.refCategory ?? concept.cat), {
        conceptId: concept.id,
        conceptName: concept.name,
        nodes: concept.nodes,
      });
    }
  }
  return out;
}

/**
 * Collect all mirror item IDs referenced by a FlowAtlasSpec for single-query batch fetch.
 */
export function collectFlowSpecRefIds(spec: FlowAtlasSpec): string[] {
  const ids = new Set<string>();
  for (const node of spec.nodes ?? []) {
    if (node.refItemId) ids.add(node.refItemId);
    if (node.drillDownFlowId) ids.add(node.drillDownFlowId);
  }
  for (const svc of spec.services ?? []) {
    if (svc.refItemId) ids.add(svc.refItemId);
  }
  for (const cfg of Object.values(spec.configs ?? {})) {
    if (cfg.refItemId) ids.add(cfg.refItemId);
  }
  for (const c of spec.concepts ?? []) {
    if (c.refItemId) ids.add(c.refItemId);
  }
  return [...ids];
}

/**
 * Hydrate a FlowAtlasSpec with live mirror_items so single-source edits to entities,
 * enums, configs, services, and rules immediately reflect across every referencing Flow Atlas.
 */
export function hydrateFlowSpec(
  spec: FlowAtlasSpec,
  itemsById: Map<string, MirrorItem>,
): HydratedFlowResult {
  const resolvedItems: Record<string, HydratedFlowRefSummary> = {};
  const drillDownFlows: Record<string, { id: string; slug: string; title: string; subtitle: string }> = {};

  const recordResolved = (item: MirrorItem) => {
    resolvedItems[item.id] = {
      id: item.id,
      category: item.category,
      slug: item.slug,
      title: item.title,
      subtitle: item.subtitle,
      plain: item.plain,
      status: item.status,
      source_ref: item.source_ref,
      verified_at: item.verified_at,
    };
  };

  const hydratedConfigs: NonNullable<FlowAtlasSpec["configs"]> = {};
  for (const [key, cfg] of Object.entries(spec.configs ?? {})) {
    const item = cfg.refItemId ? itemsById.get(cfg.refItemId) : undefined;
    if (item && item.category === "configs") {
      recordResolved(item);
      const payload = item.payload as ConfigsPayload;
      hydratedConfigs[key] = {
        ...cfg,
        title: item.title || cfg.title,
        source: payload.location || item.source_ref || cfg.source,
        verifiedAt: item.verified_at || cfg.verifiedAt,
        format: payload.format ?? cfg.format,
        content: payload.content !== "" ? payload.content : cfg.content,
        note: payload.note ?? cfg.note,
      };
    } else {
      hydratedConfigs[key] = cfg;
    }
  }

  const hydratedServices = (spec.services ?? []).map((svc) => {
    const item = svc.refItemId ? itemsById.get(svc.refItemId) : undefined;
    if (!item) return svc;
    recordResolved(item);
    const payload = item.payload as ArchitecturePayload;
    return {
      ...svc,
      name: item.title || svc.name,
      repo: payload.repo || svc.repo,
      desc: item.plain || svc.desc,
      files: payload.entrypoints?.length ? payload.entrypoints : svc.files,
    };
  });

  const hydratedNodes = (spec.nodes ?? []).map((node) => {
    let next = node;
    const refItem = node.refItemId ? itemsById.get(node.refItemId) : undefined;
    if (refItem) {
      recordResolved(refItem);
      next = {
        ...next,
        refCategory: refItem.category,
        refSlug: refItem.slug,
        plain: refItem.plain || next.plain,
        source: refItem.source_ref || next.source,
      };
    }
    const drillFlow = node.drillDownFlowId ? itemsById.get(node.drillDownFlowId) : undefined;
    if (drillFlow && drillFlow.category === "flows") {
      drillDownFlows[drillFlow.id] = {
        id: drillFlow.id,
        slug: drillFlow.slug,
        title: drillFlow.title,
        subtitle: drillFlow.subtitle,
      };
    }
    return next;
  });

  const hydratedConcepts = (spec.concepts ?? []).map((concept) => {
    const refItem = concept.refItemId ? itemsById.get(concept.refItemId) : undefined;
    if (!refItem) return concept;
    recordResolved(refItem);
    const liveDesc = refItem.markdown_body?.trim() ? refItem.markdown_body : concept.desc;
    const base = {
      ...concept,
      refCategory: refItem.category,
      refSlug: refItem.slug,
      plain: refItem.plain || concept.plain,
      source: refItem.source_ref || concept.source,
      alias: refItem.aliases.length > 0 ? refItem.aliases.join(", ") : concept.alias,
      desc: liveDesc,
    };
    if (refItem.category === "entities") {
      const payload = refItem.payload as EntitiesPayload;
      return {
        ...base,
        code: payload.schemaCode?.trim() ? payload.schemaCode : base.code,
      };
    }
    if (refItem.category === "identifiers") {
      const payload = refItem.payload as IdentifiersPayload;
      return {
        ...base,
        desc: refItem.markdown_body?.trim() || payload.mappingNotes?.trim() || base.desc,
      };
    }
    if (refItem.category === "enums") {
      const payload = refItem.payload as EnumsPayload;
      if (payload.values?.length) {
        return {
          ...base,
          values: payload.values.map((v) => [v.value, v.name, v.desc]),
        };
      }
    }
    if (refItem.category === "rules") {
      const payload = refItem.payload as RulesPayload;
      return {
        ...base,
        fromTo: payload.fromTo || base.fromTo,
        why: payload.why || base.why,
        code: payload.pseudocode?.trim() ? payload.pseudocode : base.code,
      };
    }
    if (refItem.category === "configs") {
      const payload = refItem.payload as ConfigsPayload;
      return {
        ...base,
        desc: refItem.markdown_body?.trim() || payload.note?.trim() || base.desc,
        code: payload.content?.trim() ? payload.content : base.code,
      };
    }
    return base;
  });

  return {
    spec: {
      ...spec,
      configs: hydratedConfigs,
      services: hydratedServices,
      nodes: hydratedNodes,
      concepts: hydratedConcepts,
    },
    resolvedItems,
    drillDownFlows,
  };
}
