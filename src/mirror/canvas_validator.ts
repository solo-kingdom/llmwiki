import { isMirrorCategory, normalizeMirrorSlug } from "./categories.js";
import { findSecretLeakKind, type FlowValidationIssue } from "./flow_validator.js";
import {
  CanvasModuleLogicalPayloadSchema,
  CanvasModulePayloadSchema,
  type CanvasModuleLogicalPayload,
  type CanvasModulePayload,
  type FlowStep,
} from "./payload_schema.js";

export const MAX_CANVAS_NODES = 200;
export const MAX_CANVAS_EDGES = 500;
export const MAX_CANVAS_GROUPS = 50;

export interface CanvasValidationOptions {
  selfId?: string;
  selfSlug?: string;
  markdownBody?: string;
  /** When true, allows missing x/y/w/h on nodes and groups (pre-layout declarative input). */
  allowMissingCoords?: boolean;
}

export interface CanvasValidationResult {
  valid: boolean;
  errors: FlowValidationIssue[];
  warnings: FlowValidationIssue[];
  stats: {
    nodes: number;
    nestedNodes: number;
    edges: number;
    groups: number;
    rules: number;
    steps: number;
  };
}

function scanFlowStepsForSecrets(
  owner: string,
  steps: readonly FlowStep[] | undefined,
  errors: FlowValidationIssue[],
  target?: string,
): void {
  if (!steps) return;
  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i];
    if (!step) continue;
    if (typeof step === "string") {
      const leak = findSecretLeakKind(step);
      if (leak) {
        errors.push({
          severity: "error",
          code: "SECRET_LEAK",
          message: `${owner}.steps[${i}] appears to contain a plaintext ${leak}; replace with <redacted>`,
          target,
        });
      }
      continue;
    }
    const leakText = findSecretLeakKind(step.text);
    if (leakText) {
      errors.push({
        severity: "error",
        code: "SECRET_LEAK",
        message: `${owner}.steps[${i}].text appears to contain a plaintext ${leakText}; replace with <redacted>`,
        target,
      });
    }
    for (const block of step.sample?.blocks ?? []) {
      const leakCode = findSecretLeakKind(block.code);
      if (leakCode) {
        errors.push({
          severity: "error",
          code: "SECRET_LEAK",
          message: `${owner}.steps[${i}].sample(${block.label}) appears to contain a plaintext ${leakCode}; replace with <redacted>`,
          target,
        });
      }
    }
  }
}

function scanTextForSecret(
  label: string,
  text: string | undefined,
  errors: FlowValidationIssue[],
  target?: string,
): void {
  if (!text) return;
  const leak = findSecretLeakKind(text);
  if (!leak) return;
  errors.push({
    severity: "error",
    code: "SECRET_LEAK",
    message: `${label} appears to contain a plaintext ${leak}; replace with <redacted>`,
    target,
  });
}

/**
 * Validate a Free Canvas module payload (category === "canvas").
 * Empty canvas (atomic module with business logic only) is completely valid.
 */
export function validateCanvasPayload(
  raw: unknown,
  options: CanvasValidationOptions = {},
): CanvasValidationResult {
  const errors: FlowValidationIssue[] = [];
  const warnings: FlowValidationIssue[] = [];
  const schema = options.allowMissingCoords ? CanvasModuleLogicalPayloadSchema : CanvasModulePayloadSchema;
  const parsed = schema.safeParse(raw ?? {});
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const path = issue.path.length > 0 ? issue.path.join(".") : "payload";
      errors.push({
        severity: "error",
        code: "CANVAS_SCHEMA_INVALID",
        message: `invalid canvas payload at ${path}: ${issue.message}`,
        target: path,
      });
    }
    return {
      valid: false,
      errors,
      warnings,
      stats: { nodes: 0, nestedNodes: 0, edges: 0, groups: 0, rules: 0, steps: 0 },
    };
  }

  const payload = parsed.data as CanvasModuleLogicalPayload;
  const groups = payload.canvas?.groups ?? [];
  const nodes = payload.canvas?.nodes ?? [];
  const edges = payload.canvas?.edges ?? [];
  const rules = payload.logic?.rules ?? [];
  const steps = payload.logic?.steps ?? [];

  if (groups.length > MAX_CANVAS_GROUPS) {
    errors.push({
      severity: "error",
      code: "CANVAS_TOO_MANY_GROUPS",
      message: `canvas exceeds maximum of ${MAX_CANVAS_GROUPS} groups (got ${groups.length})`,
    });
  }
  if (nodes.length > MAX_CANVAS_NODES) {
    errors.push({
      severity: "error",
      code: "CANVAS_TOO_MANY_NODES",
      message: `canvas exceeds maximum of ${MAX_CANVAS_NODES} nodes (got ${nodes.length})`,
    });
  }
  if (edges.length > MAX_CANVAS_EDGES) {
    errors.push({
      severity: "error",
      code: "CANVAS_TOO_MANY_EDGES",
      message: `canvas exceeds maximum of ${MAX_CANVAS_EDGES} edges (got ${edges.length})`,
    });
  }

  // Unique group IDs
  const groupIds = new Set<string>();
  for (const g of groups) {
    if (groupIds.has(g.id)) {
      errors.push({
        severity: "error",
        code: "CANVAS_DUPLICATE_GROUP_ID",
        message: `duplicate canvas group id "${g.id}"`,
        target: g.id,
      });
    } else {
      groupIds.add(g.id);
    }
    scanTextForSecret(`group[${g.id}].subtitle`, g.subtitle, errors, g.id);
  }

  const normalizedSelfSlug = options.selfSlug?.trim()
    ? (() => {
        try {
          return normalizeMirrorSlug(options.selfSlug);
        } catch {
          return options.selfSlug.trim().toLowerCase();
        }
      })()
    : "";
  const selfId = options.selfId?.trim() ?? "";

  const nodeIds = new Set<string>();
  let nestedNodes = 0;

  for (const n of nodes) {
    if (nodeIds.has(n.id)) {
      errors.push({
        severity: "error",
        code: "CANVAS_DUPLICATE_NODE_ID",
        message: `duplicate canvas node id "${n.id}"`,
        target: n.id,
      });
    } else {
      nodeIds.add(n.id);
    }

    if (n.parentGroupId && !groupIds.has(n.parentGroupId)) {
      errors.push({
        severity: "error",
        code: "CANVAS_UNKNOWN_GROUP",
        message: `node "${n.id}" references unknown parentGroupId "${n.parentGroupId}"`,
        target: n.id,
      });
    }

    if (n.nodeType === "module") {
      if (n.displayMode === "nested") nestedNodes += 1;
      const tid = n.targetId?.trim() ?? "";
      const tslug = n.targetSlug?.trim() ?? "";
      if (!tid && !tslug) {
        errors.push({
          severity: "error",
          code: "CANVAS_NODE_MISSING_TARGET",
          message: `module node "${n.id}" must specify targetId or targetSlug`,
          target: n.id,
        });
      }
      if (selfId && tid && tid === selfId) {
        errors.push({
          severity: "error",
          code: "CANVAS_SELF_REFERENCE",
          message: `module node "${n.id}" cannot reference its own module entity`,
          target: n.id,
        });
      }
      if (normalizedSelfSlug && tslug) {
        const normTarget = tslug.toLowerCase();
        if (normTarget === normalizedSelfSlug) {
          errors.push({
            severity: "error",
            code: "CANVAS_SELF_REFERENCE",
            message: `module node "${n.id}" cannot reference its own slug "${normalizedSelfSlug}"`,
            target: n.id,
          });
        }
      }
    } else if (n.nodeType === "mirror_item") {
      const tid = n.targetId?.trim() ?? "";
      const tslug = n.targetSlug?.trim() ?? "";
      if (!tid && !tslug) {
        errors.push({
          severity: "error",
          code: "CANVAS_NODE_MISSING_TARGET",
          message: `mirror_item node "${n.id}" must specify targetId or targetSlug`,
          target: n.id,
        });
      }
      if (n.targetCategory && !isMirrorCategory(n.targetCategory.trim().toLowerCase())) {
        errors.push({
          severity: "error",
          code: "CANVAS_INVALID_TARGET_CATEGORY",
          message: `mirror_item node "${n.id}" has invalid targetCategory "${n.targetCategory}"`,
          target: n.id,
        });
      }
      if (!tid && tslug && !n.targetCategory?.trim()) {
        errors.push({
          severity: "error",
          code: "CANVAS_MISSING_TARGET_CATEGORY",
          message: `mirror_item node "${n.id}" using targetSlug must also specify targetCategory`,
          target: n.id,
        });
      }
    } else if (n.nodeType === "wiki_document") {
      const tid = n.targetId?.trim() ?? "";
      const tslug = n.targetSlug?.trim() ?? "";
      if (!tid && !tslug) {
        errors.push({
          severity: "error",
          code: "CANVAS_NODE_MISSING_TARGET",
          message: `wiki_document node "${n.id}" must specify targetId or targetSlug (relative path)`,
          target: n.id,
        });
      }
    } else if (n.nodeType === "note") {
      if (!n.title?.trim() && !n.body?.trim()) {
        warnings.push({
          severity: "warning",
          code: "CANVAS_EMPTY_NOTE",
          message: `note node "${n.id}" has empty title and body`,
          target: n.id,
        });
      }
      scanTextForSecret(`note[${n.id}].body`, n.body, errors, n.id);
    }

    scanTextForSecret(`node[${n.id}].localNote`, n.localNote, errors, n.id);
  }

  // Unique edge IDs & endpoint validation
  const edgeIds = new Set<string>();
  for (const e of edges) {
    if (edgeIds.has(e.id)) {
      errors.push({
        severity: "error",
        code: "CANVAS_DUPLICATE_EDGE_ID",
        message: `duplicate canvas edge id "${e.id}"`,
        target: e.id,
      });
    } else {
      edgeIds.add(e.id);
    }
    if (!nodeIds.has(e.from)) {
      errors.push({
        severity: "error",
        code: "CANVAS_UNKNOWN_EDGE_ENDPOINT",
        message: `edge "${e.id}" references unknown source node "${e.from}"`,
        target: e.id,
      });
    }
    if (!nodeIds.has(e.to)) {
      errors.push({
        severity: "error",
        code: "CANVAS_UNKNOWN_EDGE_ENDPOINT",
        message: `edge "${e.id}" references unknown target node "${e.to}"`,
        target: e.id,
      });
    }
    scanTextForSecret(`edge[${e.id}].desc`, e.desc, errors, e.id);
    scanTextForSecret(`edge[${e.id}].dataContract`, e.dataContract, errors, e.id);
    scanFlowStepsForSecrets(`edge[${e.id}]`, e.steps, errors, e.id);
  }

  // Business logic rules uniqueness & secret scan
  const ruleIds = new Set<string>();
  for (const r of rules) {
    if (ruleIds.has(r.id)) {
      errors.push({
        severity: "error",
        code: "CANVAS_DUPLICATE_RULE_ID",
        message: `duplicate business rule id "${r.id}"`,
        target: r.id,
      });
    } else {
      ruleIds.add(r.id);
    }
    scanTextForSecret(`logic.rule[${r.id}].condition`, r.condition, errors, r.id);
    scanTextForSecret(`logic.rule[${r.id}].action`, r.action, errors, r.id);
  }

  scanTextForSecret("logic.summary", payload.logic?.summary, errors);
  scanTextForSecret("logic.inputs", payload.logic?.inputs, errors);
  scanTextForSecret("logic.outputs", payload.logic?.outputs, errors);
  scanTextForSecret("logic.pseudocode", payload.logic?.pseudocode, errors);
  for (const note of payload.logic?.notes ?? []) {
    scanTextForSecret("logic.notes", note, errors);
  }
  scanFlowStepsForSecrets("logic", steps, errors);
  scanTextForSecret("markdown_body", options.markdownBody, errors);

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    stats: {
      nodes: nodes.length,
      nestedNodes,
      edges: edges.length,
      groups: groups.length,
      rules: rules.length,
      steps: steps.length,
    },
  };
}

export interface CanvasNestingGraphNode {
  key: string;
  label: string;
  nestedTargets: string[];
}

/**
 * Extract all nested module target keys (id preferred, fallback to `slug:<slug>`) from a canvas payload.
 */
export function extractNestedModuleTargets(
  payload: Pick<CanvasModulePayload | CanvasModuleLogicalPayload, "canvas"> | Record<string, unknown> | undefined,
  resolveSlugToKey?: (slug: string) => string | undefined,
): string[] {
  const canvas = (payload as { canvas?: { nodes?: unknown[] } } | undefined)?.canvas;
  const nodes = Array.isArray(canvas?.nodes) ? canvas.nodes : [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const rawNode of nodes) {
    if (!rawNode || typeof rawNode !== "object") continue;
    const node = rawNode as Record<string, unknown>;
    if (node.nodeType !== "module" || node.displayMode !== "nested") continue;
    const targetId = typeof node.targetId === "string" ? node.targetId.trim() : "";
    const targetSlug = typeof node.targetSlug === "string" ? node.targetSlug.trim().toLowerCase() : "";
    const key = targetId || (targetSlug ? (resolveSlugToKey?.(targetSlug) ?? `slug:${targetSlug}`) : "");
    if (key && !seen.has(key)) {
      seen.add(key);
      out.push(key);
    }
  }
  return out;
}

/**
 * Detect any directed cycle in a nested-module adjacency graph via 3-color DFS.
 * Returns the cycle path as human-readable labels (e.g. ["order", "payment", "order"]), or null if acyclic.
 */
export function detectCanvasNestingCycle(
  nodes: readonly CanvasNestingGraphNode[],
): string[] | null {
  const adj = new Map<string, string[]>();
  const labels = new Map<string, string>();
  for (const n of nodes) {
    adj.set(n.key, n.nestedTargets);
    labels.set(n.key, n.label || n.key);
  }

  // 0 = unvisited, 1 = visiting (on stack), 2 = done
  const color = new Map<string, number>();
  const stack: string[] = [];

  const dfs = (u: string): string[] | null => {
    color.set(u, 1);
    stack.push(u);
    for (const v of adj.get(u) ?? []) {
      const c = color.get(v) ?? 0;
      if (c === 1) {
        const startIdx = stack.indexOf(v);
        const cycleKeys = [...stack.slice(startIdx), v];
        return cycleKeys.map((k) => labels.get(k) ?? k);
      }
      if (c === 0 && adj.has(v)) {
        const found = dfs(v);
        if (found) return found;
      }
    }
    stack.pop();
    color.set(u, 2);
    return null;
  };

  for (const n of nodes) {
    if ((color.get(n.key) ?? 0) === 0) {
      const cycle = dfs(n.key);
      if (cycle) return cycle;
    }
  }
  return null;
}
