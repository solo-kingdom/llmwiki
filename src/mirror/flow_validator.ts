import { FlowAtlasSpecSchema, type FlowAtlasSpec } from "./payload_schema.js";

export interface FlowValidationIssue {
  severity: "error" | "warning";
  code: string;
  message: string;
  target?: string;
}

export interface FlowValidationResult {
  valid: boolean;
  errors: FlowValidationIssue[];
  warnings: FlowValidationIssue[];
  stats: {
    lanes: number;
    services: number;
    nodes: number;
    edges: number;
    concepts: number;
    configs: number;
    logicExplainers: number;
  };
}

function rectsOverlap(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number },
): boolean {
  return a.x < b.x + b.w - 1 && a.x + a.w > b.x + 1 && a.y < b.y + b.h - 1 && a.y + a.h > b.y + 1;
}

/**
 * Validate a FlowAtlasSpec for structural integrity, dangling references,
 * symbol collisions, and basic layout overlap checks.
 */
export function validateFlowAtlasSpec(raw: unknown): FlowValidationResult {
  const errors: FlowValidationIssue[] = [];
  const warnings: FlowValidationIssue[] = [];

  const parsed = FlowAtlasSpecSchema.safeParse(raw);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      errors.push({
        severity: "error",
        code: "SCHEMA_INVALID",
        message: `${issue.path.join(".") || "spec"}: ${issue.message}`,
      });
    }
    return {
      valid: false,
      errors,
      warnings,
      stats: { lanes: 0, services: 0, nodes: 0, edges: 0, concepts: 0, configs: 0, logicExplainers: 0 },
    };
  }

  const spec: FlowAtlasSpec = parsed.data;
  const lanes = spec.lanes ?? [];
  const services = spec.services ?? [];
  const nodes = spec.nodes ?? [];
  const edges = spec.edges ?? [];
  const concepts = spec.concepts ?? [];
  const configs = spec.configs ?? {};
  const explainers = spec.logicExplainers ?? [];

  const laneIds = new Set<string>();
  for (const lane of lanes) {
    if (laneIds.has(lane.id)) {
      errors.push({ severity: "error", code: "DUPLICATE_LANE_ID", message: `duplicate lane id "${lane.id}"`, target: lane.id });
    }
    laneIds.add(lane.id);
  }

  const nodeIds = new Set<string>();
  const leafNodes = [];
  for (const node of nodes) {
    if (nodeIds.has(node.id)) {
      errors.push({ severity: "error", code: "DUPLICATE_NODE_ID", message: `duplicate node id "${node.id}"`, target: node.id });
    }
    nodeIds.add(node.id);
    if (!node.container) {
      leafNodes.push(node);
    }
    if ((node.kind === "entity" || node.kind === "config") && !node.plain?.trim() && !node.refItemId) {
      warnings.push({
        severity: "warning",
        code: "MISSING_PLAIN",
        message: `node "${node.entity}" (${node.id}) is missing a plain-language summary`,
        target: node.id,
      });
    }
    if (node.configRef && !configs[node.configRef]) {
      errors.push({
        severity: "error",
        code: "DANGLING_CONFIG_REF",
        message: `node "${node.id}" references missing config "${node.configRef}"`,
        target: node.id,
      });
    }
    for (const ref of node.configRefs ?? []) {
      if (!configs[ref]) {
        errors.push({
          severity: "error",
          code: "DANGLING_CONFIG_REF",
          message: `node "${node.id}" references missing config "${ref}"`,
          target: node.id,
        });
      }
    }
    for (const ref of node.quickConfigs ?? []) {
      if (!configs[ref]) {
        errors.push({
          severity: "error",
          code: "DANGLING_QUICK_CONFIG",
          message: `node "${node.id}" quickConfigs references missing config "${ref}"`,
          target: node.id,
        });
      }
    }
  }

  // Leaf node overlap check
  for (let i = 0; i < leafNodes.length; i += 1) {
    for (let j = i + 1; j < leafNodes.length; j += 1) {
      const a = leafNodes[i]!;
      const b = leafNodes[j]!;
      if (rectsOverlap(a, b)) {
        errors.push({
          severity: "error",
          code: "NODE_OVERLAP",
          message: `nodes "${a.id}" (${a.entity}) and "${b.id}" (${b.entity}) overlap`,
          target: `${a.id},${b.id}`,
        });
      }
    }
  }

  // Edge endpoint checks
  const edgeIds = new Set<string>();
  for (const edge of edges) {
    if (edgeIds.has(edge.id)) {
      errors.push({ severity: "error", code: "DUPLICATE_EDGE_ID", message: `duplicate edge id "${edge.id}"`, target: edge.id });
    }
    edgeIds.add(edge.id);
    if (!nodeIds.has(edge.from)) {
      errors.push({
        severity: "error",
        code: "DANGLING_EDGE_FROM",
        message: `edge "${edge.id}" from="${edge.from}" does not exist`,
        target: edge.id,
      });
    }
    if (!nodeIds.has(edge.to)) {
      errors.push({
        severity: "error",
        code: "DANGLING_EDGE_TO",
        message: `edge "${edge.id}" to="${edge.to}" does not exist`,
        target: edge.id,
      });
    }
  }

  // Service membership checks
  const serviceIds = new Set<string>();
  for (const svc of services) {
    if (serviceIds.has(svc.id)) {
      errors.push({ severity: "error", code: "DUPLICATE_SERVICE_ID", message: `duplicate service id "${svc.id}"`, target: svc.id });
    }
    serviceIds.add(svc.id);
    for (const nid of svc.nodes) {
      if (!nodeIds.has(nid)) {
        errors.push({
          severity: "error",
          code: "DANGLING_SERVICE_NODE",
          message: `service "${svc.id}" references missing node "${nid}"`,
          target: svc.id,
        });
      }
    }
  }

  // Concept & symbol collision checks
  const conceptIds = new Set<string>();
  const symbolOwners = new Map<string, string>();
  const enumIds = new Set<string>();
  for (const c of concepts) {
    if (conceptIds.has(c.id)) {
      errors.push({ severity: "error", code: "DUPLICATE_CONCEPT_ID", message: `duplicate concept id "${c.id}"`, target: c.id });
    }
    conceptIds.add(c.id);
    if (c.cat === "enum") enumIds.add(c.id);

    const nameKey = c.name.trim().toLowerCase();
    if (nameKey) {
      const prev = symbolOwners.get(nameKey);
      if (prev && prev !== c.id) {
        warnings.push({
          severity: "warning",
          code: "SYMBOL_COLLISION",
          message: `concept symbol "${c.name}" is shared by "${prev}" and "${c.id}"`,
          target: c.id,
        });
      } else {
        symbolOwners.set(nameKey, c.id);
      }
    }

    for (const nid of c.nodes ?? []) {
      if (!nodeIds.has(nid)) {
        errors.push({
          severity: "error",
          code: "DANGLING_CONCEPT_NODE",
          message: `concept "${c.id}" references missing node "${nid}"`,
          target: c.id,
        });
      }
    }
    if (c.configRef && !configs[c.configRef]) {
      errors.push({
        severity: "error",
        code: "DANGLING_CONFIG_REF",
        message: `concept "${c.id}" references missing config "${c.configRef}"`,
        target: c.id,
      });
    }
    for (const ref of c.configRefs ?? []) {
      if (!configs[ref]) {
        errors.push({
          severity: "error",
          code: "DANGLING_CONFIG_REF",
          message: `concept "${c.id}" references missing config "${ref}"`,
          target: c.id,
        });
      }
    }
  }

  // Check node quickEnums references
  for (const node of nodes) {
    for (const eid of node.quickEnums ?? []) {
      if (!enumIds.has(eid)) {
        errors.push({
          severity: "error",
          code: "DANGLING_QUICK_ENUM",
          message: `node "${node.id}" quickEnums references missing enum concept "${eid}"`,
          target: node.id,
        });
      }
    }
  }

  // Logic explainer jump target checks
  const tabIds = new Set(explainers.map((e) => e.id));
  for (const exp of explainers) {
    for (const jump of exp.jumps ?? []) {
      if (jump.type === "node" && !nodeIds.has(jump.id)) {
        errors.push({
          severity: "error",
          code: "DANGLING_EXPLAINER_JUMP",
          message: `logicExplainer "${exp.id}" jumps to missing node "${jump.id}"`,
          target: exp.id,
        });
      } else if (jump.type === "concept" && !conceptIds.has(jump.id)) {
        errors.push({
          severity: "error",
          code: "DANGLING_EXPLAINER_JUMP",
          message: `logicExplainer "${exp.id}" jumps to missing concept "${jump.id}"`,
          target: exp.id,
        });
      } else if (jump.type === "tab" && !tabIds.has(jump.id)) {
        errors.push({
          severity: "error",
          code: "DANGLING_EXPLAINER_JUMP",
          message: `logicExplainer "${exp.id}" jumps to missing tab "${jump.id}"`,
          target: exp.id,
        });
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    stats: {
      lanes: lanes.length,
      services: services.length,
      nodes: nodes.length,
      edges: edges.length,
      concepts: concepts.length,
      configs: Object.keys(configs).length,
      logicExplainers: explainers.length,
    },
  };
}
