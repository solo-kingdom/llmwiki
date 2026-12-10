import { FlowAtlasSpecSchema, type FlowAtlasSpec, type FlowStep } from "./payload_schema.js";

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

const PLACEHOLDER_RE = /<(?:redacted|secret|token|password|placeholder|key)>|^\*+$|^x{3,}$|^changeme$|^example/i;

const SECRET_PATTERNS: Array<{ label: string; re: RegExp }> = [
  { label: "private key block", re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  { label: "credential URI", re: /\b(?:mysql|postgres(?:ql)?|mongodb(?:\+srv)?|redis|amqp|https?):\/\/[^/\s:@]+:([^@\s/]{4,})@/i },
  { label: "bearer/provider token", re: /\b(?:sk-[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16})\b/ },
  {
    label: "plaintext secret assignment",
    re: /"(?:password|passwd|secret|api_key|apikey|access_secret|private_key|token)"\s*:\s*"([^"\s]{8,})"/i,
  },
];

function checkSecretLeak(label: string, text: string, errors: FlowValidationIssue[], target?: string): void {
  if (!text) return;
  for (const { label: kind, re } of SECRET_PATTERNS) {
    const m = text.match(re);
    if (!m) continue;
    const captured = (m[1] ?? m[0] ?? "").trim();
    if (PLACEHOLDER_RE.test(captured)) continue;
    errors.push({
      severity: "error",
      code: "SECRET_LEAK",
      message: `${label} appears to contain a plaintext ${kind}; replace with <redacted>`,
      target,
    });
    return;
  }
}

const MIXED_SERVICE_NAME_A =
  /[A-Za-z0-9_-]+(?:service|svc|server|worker|gateway|engine|scheduler|adapter|processor|api|proxy|daemon)\s*[/+]\s*[A-Za-z0-9_-]+/i;
const MIXED_SERVICE_NAME_B =
  /[A-Za-z0-9_-]+\s*[/+]\s*[A-Za-z0-9_-]+(?:service|svc|server|worker|gateway|engine|scheduler|adapter|processor|api|proxy|daemon)\b/i;
const MIXED_REPO_RE = /[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\s+\+\s+[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+/;
const GENERIC_STEP_RE = /\bStep\s*\d+\b/i;
const REDUNDANT_ITER_RE = /在迭代器回调内|回调内再次遍历/;
const MAP_TYPE_RE = /\b(?:map\[|Map<|dict\[|HashMap<)/;

/**
 * Validate a FlowAtlasSpec for structural integrity, dangling references,
 * secret hygiene, symbol collisions, layout overlap, and flow-atlas quality rules.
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
  const mode = spec.meta.mode ?? "standard";
  const lanes = spec.lanes ?? [];
  const services = spec.services ?? [];
  const nodes = spec.nodes ?? [];
  const edges = spec.edges ?? [];
  const concepts = spec.concepts ?? [];
  const configs = spec.configs ?? {};
  const explainers = spec.logicExplainers ?? [];

  for (const [cfgKey, cfg] of Object.entries(configs)) {
    checkSecretLeak(`config "${cfgKey}"`, cfg.content, errors, cfgKey);
  }

  const laneIds = new Set<string>();
  for (const lane of lanes) {
    if (laneIds.has(lane.id)) {
      errors.push({ severity: "error", code: "DUPLICATE_LANE_ID", message: `duplicate lane id "${lane.id}"`, target: lane.id });
    }
    laneIds.add(lane.id);
  }

  const nodeIds = new Set<string>();
  const nodeById = new Map<string, (typeof nodes)[number]>();
  const leafNodes = [];
  const hasExplicitMainline = nodes.some((n) => n.mainline === true);

  for (const node of nodes) {
    if (nodeIds.has(node.id)) {
      errors.push({ severity: "error", code: "DUPLICATE_NODE_ID", message: `duplicate node id "${node.id}"`, target: node.id });
    }
    nodeIds.add(node.id);
    nodeById.set(node.id, node);
    if (!node.container) {
      leafNodes.push(node);
    }
    if (node.code) {
      checkSecretLeak(`node "${node.id}" code`, node.code, errors, node.id);
    }
    const needsPlain =
      !node.container &&
      (mode === "deep" || node.milestone === true || node.kind === "entity" || node.kind === "config" || node.kind === "hub");
    if (needsPlain && !node.plain?.trim() && !node.refItemId) {
      warnings.push({
        severity: "warning",
        code: "MISSING_PLAIN",
        message: `node "${node.entity}" (${node.id}) is missing a plain-language summary`,
        target: node.id,
      });
    }
    const isMainline = hasExplicitMainline ? node.mainline === true : node.kind !== "config";
    const checkProcessFlow = mode === "deep" || node.milestone === true;
    if (isMainline && node.kind === "process" && !node.container && checkProcessFlow && (!node.flow || node.flow.length === 0)) {
      warnings.push({
        severity: "warning",
        code: "MAINLINE_PROCESS_MISSING_FLOW",
        message: `mainline process node "${node.entity}" (${node.id}) is missing structured flow[] steps`,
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
    if (edge.code) {
      checkSecretLeak(`edge "${edge.id}" code`, edge.code, errors, edge.id);
    }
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

  // Service membership & mixed-service quality checks
  const serviceIds = new Set<string>();
  for (const svc of services) {
    if (serviceIds.has(svc.id)) {
      errors.push({ severity: "error", code: "DUPLICATE_SERVICE_ID", message: `duplicate service id "${svc.id}"`, target: svc.id });
    }
    serviceIds.add(svc.id);
    const memberKinds = new Set<string>();
    for (const nid of svc.nodes) {
      const n = nodeById.get(nid);
      if (!n) {
        errors.push({
          severity: "error",
          code: "DANGLING_SERVICE_NODE",
          message: `service "${svc.id}" references missing node "${nid}"`,
          target: svc.id,
        });
      } else {
        memberKinds.add(n.kind);
      }
    }
    const repoOuter = (svc.repo ?? "").replace(/\([^)]*\)|（[^）]*）/g, "");
    const hasMixedName = MIXED_SERVICE_NAME_A.test(svc.name) || MIXED_SERVICE_NAME_B.test(svc.name);
    const hasMixedRepo = memberKinds.has("process") && MIXED_REPO_RE.test(repoOuter);
    if (hasMixedName || hasMixedRepo) {
      warnings.push({
        severity: "warning",
        code: "MIXED_DEPLOYED_SERVICES",
        message: `service "${svc.id}" ("${svc.name}") appears to mix multiple deployed services — split into one dashed box per deployed service`,
        target: svc.id,
      });
    }
  }

  // Concept & symbol collision checks
  const conceptIds = new Set<string>();
  const symbolOwners = new Map<string, string>();
  const enumIds = new Set<string>();
  const entityIds = new Set<string>();
  for (const c of concepts) {
    if (conceptIds.has(c.id)) {
      errors.push({ severity: "error", code: "DUPLICATE_CONCEPT_ID", message: `duplicate concept id "${c.id}"`, target: c.id });
    }
    conceptIds.add(c.id);
    if (c.cat === "enum") enumIds.add(c.id);
    if (c.cat === "entity") entityIds.add(c.id);
    if (c.code) {
      checkSecretLeak(`concept "${c.id}" code`, c.code, errors, c.id);
    }

    if (c.cat === "entity" && /Id$/.test(c.name)) {
      const blob = `${c.plain ?? ""} ${c.desc ?? ""} ${c.code ?? ""}`;
      if (MAP_TYPE_RE.test(blob)) {
        warnings.push({
          severity: "warning",
          code: "MAP_NAMED_AS_ID",
          message: `entity concept "${c.name}" ends with "Id" but describes a Map — normalize name (e.g. *Map/*Index) and keep legacy code var in alias`,
          target: c.id,
        });
      }
    }

    for (const [fIdx, row] of (c.fields ?? []).entries()) {
      if (!Array.isArray(row) || row.length < 2 || !String(row[0] ?? "").trim()) {
        errors.push({
          severity: "error",
          code: "INVALID_CONCEPT_FIELD",
          message: `concept "${c.id}" fields[${fIdx}] must be [field, type, desc]`,
          target: c.id,
        });
      }
    }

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

  // Validate flow[] steps (depth jumps, generic StepN, redundant callback, uses[] refs)
  const validateFlowSteps = (ownerLabel: string, target: string, steps?: FlowStep[]) => {
    if (!steps || steps.length === 0) return;
    let prevDepth = 0;
    for (let idx = 0; idx < steps.length; idx += 1) {
      const step = steps[idx]!;
      const text = typeof step === "string" ? step : step.text;
      const depth = typeof step === "string" ? 0 : (step.depth ?? 0);
      if (idx === 0 && depth > 0) {
        warnings.push({
          severity: "warning",
          code: "FLOW_DEPTH_JUMP",
          message: `${ownerLabel} flow[0] starts at depth ${depth} (expected 0)`,
          target,
        });
      } else if (depth > prevDepth + 1) {
        warnings.push({
          severity: "warning",
          code: "FLOW_DEPTH_JUMP",
          message: `${ownerLabel} flow[${idx}] jumps depth ${prevDepth} -> ${depth}`,
          target,
        });
      }
      prevDepth = depth;
      if (GENERIC_STEP_RE.test(text)) {
        warnings.push({
          severity: "warning",
          code: "GENERIC_STEP_LABEL",
          message: `${ownerLabel} flow[${idx}] uses generic "StepN" wording instead of domain semantics`,
          target,
        });
      }
      if (depth > 0 && REDUNDANT_ITER_RE.test(text)) {
        warnings.push({
          severity: "warning",
          code: "REDUNDANT_ITERATOR_CALLBACK",
          message: `${ownerLabel} flow[${idx}] repeats redundant iterator callback phrasing inside nested loop`,
          target,
        });
      }
      if (typeof step !== "string" && step.uses) {
        for (const u of step.uses) {
          if (u.kind === "config" && !configs[u.ref]) {
            errors.push({
              severity: "error",
              code: "DANGLING_STEP_USE",
              message: `${ownerLabel} flow[${idx}].uses references missing config "${u.ref}"`,
              target,
            });
          } else if (u.kind === "entity" && !entityIds.has(u.ref) && !conceptIds.has(u.ref)) {
            errors.push({
              severity: "error",
              code: "DANGLING_STEP_USE",
              message: `${ownerLabel} flow[${idx}].uses references missing entity concept "${u.ref}"`,
              target,
            });
          } else if (u.kind === "enum" && !enumIds.has(u.ref) && !conceptIds.has(u.ref)) {
            errors.push({
              severity: "error",
              code: "DANGLING_STEP_USE",
              message: `${ownerLabel} flow[${idx}].uses references missing enum concept "${u.ref}"`,
              target,
            });
          }
        }
      }
    }
  };

  for (const node of nodes) {
    validateFlowSteps(`node "${node.id}"`, node.id, node.flow);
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
    for (const entId of node.quickEntities ?? []) {
      if (!entityIds.has(entId) && !conceptIds.has(entId)) {
        errors.push({
          severity: "error",
          code: "DANGLING_QUICK_ENTITY",
          message: `node "${node.id}" quickEntities references missing entity concept "${entId}"`,
          target: node.id,
        });
      }
    }
  }
  for (const edge of edges) {
    validateFlowSteps(`edge "${edge.id}"`, edge.id, edge.flow);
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
