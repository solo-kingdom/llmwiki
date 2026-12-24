import type { MirrorAtlasCategory } from "./categories.js";
import {
  autoEdgePoints,
  bestLabelPos,
  computeServiceBox,
  edgeLabelRect,
  laneBadgeRect,
  layoutAtlasSpec,
  needsAutoLayout,
  rectContains,
  resolveDiagramType,
  segCrossesRect,
  serviceBadgeRect,
  spineCapsuleRect,
} from "./atlas_layout.js";
import { FlowAtlasSpecSchema, type AtlasDiagramType, type FlowAtlasSpec, type FlowStep } from "./payload_schema.js";

export interface FlowValidationOptions {
  category?: MirrorAtlasCategory;
  markdownBody?: string;
  /** When true, materialize missing pixel coordinates with built-in layout before validating. */
  autoLayout?: boolean;
  /** Force full coordinate re-layout before validating. */
  forceLayout?: boolean;
}

export interface FlowValidationIssue {
  severity: "error" | "warning";
  code: string;
  message: string;
  target?: string;
}

export interface FlowValidationResult {
  valid: boolean;
  diagramType?: AtlasDiagramType;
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

export function findSecretLeakKind(text: string): string | null {
  if (!text) return null;
  for (const { label: kind, re } of SECRET_PATTERNS) {
    const m = text.match(re);
    if (!m) continue;
    const captured = (m[1] ?? m[0] ?? "").trim();
    if (PLACEHOLDER_RE.test(captured)) continue;
    return kind;
  }
  return null;
}

function checkSecretLeak(label: string, text: string, errors: FlowValidationIssue[], target?: string): void {
  const kind = findSecretLeakKind(text);
  if (!kind) return;
  errors.push({
    severity: "error",
    code: "SECRET_LEAK",
    message: `${label} appears to contain a plaintext ${kind}; replace with <redacted>`,
    target,
  });
}

const MIXED_SERVICE_NAME_A =
  /[A-Za-z0-9_-]+(?:service|svc|server|worker|gateway|engine|scheduler|adapter|processor|api|proxy|daemon)\s*[/+]\s*[A-Za-z0-9_-]+/i;
const MIXED_SERVICE_NAME_B =
  /[A-Za-z0-9_-]+\s*[/+]\s*[A-Za-z0-9_-]+(?:service|svc|server|worker|gateway|engine|scheduler|adapter|processor|api|proxy|daemon)\b/i;
const GENERIC_STEP_RE = /\bStep\s*\d+\b/i;
const REDUNDANT_ITER_RE = /在迭代器回调内|回调内再次遍历/;
const MAP_TYPE_RE = /\b(?:map\[|Map<|dict\[|HashMap<)/;
const FORBIDDEN_CANVAS_BADGES = ["[补]", "[旧]", "[待]", "[TBD]", "TODO"] as const;
const PSEUDOCODE_LANG_NOISE: Array<{ label: string; re: RegExp }> = [
  { label: "Go ':= range' syntax", re: /:=\s*range\b/ },
  { label: "Go 'func(...)' closure syntax", re: /\bfunc\s*\(/ },
  { label: "Python 'def ...' syntax", re: /^\s*def\s+\w+\s*\(/m },
  { label: "Java/C++ access modifier", re: /^\s*(?:public|private|protected)\s+/m },
];
const FAKE_CONFIG_PATTERNS: Array<{ label: string; re: RegExp }> = [
  { label: "ellipsis truncation line ('...')", re: /^\s*(?:\.\.\.|…)\s*,?\s*$/m },
  { label: "comment indicates truncated/demo config", re: /\/\/\s*(?:节选|示例|省略|略|demo)/i },
  { label: "placeholder domain 'example.com'", re: /\bexample\.com\b/i },
  { label: "unfinished 'TODO' marker", re: /\bTODO\b/ },
];
const ALIAS_FILE_LINE_RE = /\.(?:proto|go|py|ts|js|java|cc|cpp|h|sql):\d+/;
const ALIAS_WILDCARD_RE = /[{}*]/;
const LONG_NOSPACE_TOKEN_THRESHOLD = 44;
const NON_CJK_RUN_RE = new RegExp(`[^\\s\\u4e00-\\u9fff\\u3000-\\u303f\\uff00-\\uffef]{${LONG_NOSPACE_TOKEN_THRESHOLD},}`, "g");
const PLAIN_PATH_RE = /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+(?::\d+(?:-\d+)?)?$/;
const ENUM_DISAMBIGUATION_KEYWORDS = ["区分", "不同", "不是", "重号", "别混", "勿混", "两套"] as const;
const SVC_BADGE_PROTRUSION = 14;

function findLongNoSpaceTokens(text: string): string[] {
  if (!text) return [];
  const hits: string[] = [];
  for (const m of text.matchAll(NON_CJK_RUN_RE)) {
    const tok = m[0].replace(/^[`'"(),;:]+|[`'"(),;:]+$/g, "");
    if (tok.length < LONG_NOSPACE_TOKEN_THRESHOLD) continue;
    if (tok.startsWith("http://") || tok.startsWith("https://") || PLAIN_PATH_RE.test(tok)) continue;
    hits.push(tok);
  }
  return hits;
}

function checkFakeConfig(label: string, text: string, warnings: FlowValidationIssue[], target?: string): void {
  if (!text) return;
  for (const { label: reason, re } of FAKE_CONFIG_PATTERNS) {
    if (re.test(text)) {
      warnings.push({
        severity: "warning",
        code: "FAKE_OR_TRUNCATED_CONFIG",
        message: `${label} looks truncated or synthetic (${reason}) — use complete real config`,
        target,
      });
      return;
    }
  }
}

function checkPseudocodeNoise(ownerLabel: string, pseudocode: string | undefined, warnings: FlowValidationIssue[], target?: string): void {
  const pc = pseudocode?.trim();
  if (!pc) return;
  for (const { label, re } of PSEUDOCODE_LANG_NOISE) {
    if (re.test(pc)) {
      warnings.push({
        severity: "warning",
        code: "PSEUDOCODE_LANG_NOISE",
        message: `${ownerLabel} pseudocode contains ${label} — prefer language-agnostic Chinese pseudocode`,
        target,
      });
      return;
    }
  }
}

const NARRATIVE_HEAVY_MD_THRESHOLD = 2000;
const NARRATIVE_HEAVY_MAX_NODES = 3;

/**
 * Validate a FlowAtlasSpec for structural integrity, diagram essence (preventing empty
 * shells, single-node cards, or unlinked prose masquerading as architecture/flow diagrams),
 * dangling references, secret hygiene, symbol collisions, layout overlap, and flow-atlas
 * quality rules.
 */
export function validateFlowAtlasSpec(
  raw: unknown,
  options: FlowValidationOptions = {},
): FlowValidationResult {
  const errors: FlowValidationIssue[] = [];
  const warnings: FlowValidationIssue[] = [];
  const category = options.category;
  const markdownBody = (options.markdownBody ?? "").trim();

  let candidateRaw: unknown = raw;
  if (options.forceLayout === true || (options.autoLayout === true && needsAutoLayout(raw))) {
    try {
      candidateRaw = layoutAtlasSpec(raw, { force: options.forceLayout === true });
    } catch {
      // Fall through to FlowAtlasSpecSchema.safeParse to report structured schema issues
    }
  }

  const parsed = FlowAtlasSpecSchema.safeParse(candidateRaw);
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
  const diagramType = resolveDiagramType(spec);
  const mode = spec.meta.mode ?? "standard";
  const lanes = spec.lanes ?? [];
  const services = spec.services ?? [];
  const nodes = spec.nodes ?? [];
  const edges = spec.edges ?? [];
  const concepts = spec.concepts ?? [];
  const configs = spec.configs ?? {};
  const explainers = spec.logicExplainers ?? [];

  if (diagramType === "matrix") {
    for (const [cfgKey, cfg] of Object.entries(configs)) {
      checkSecretLeak(`config "${cfgKey}"`, cfg.content, errors, cfgKey);
    }
    const matrix = spec.matrix;
    if (!matrix) {
      errors.push({
        severity: "error",
        code: "MATRIX_SPEC_REQUIRED",
        message: 'matrix diagram (meta.diagramType="matrix") requires a non-empty matrix object with columns[], bridges[], and rows[]',
      });
      return {
        valid: false,
        diagramType,
        errors,
        warnings,
        stats: { lanes: 0, services: 0, nodes: 0, edges: 0, concepts: concepts.length, configs: Object.keys(configs).length, logicExplainers: explainers.length },
      };
    }

    const columns = matrix.columns ?? [];
    const bridges = matrix.bridges ?? [];
    const rows = matrix.rows ?? [];
    const steps = matrix.steps ?? [];
    const enumGroups = matrix.enumGroups ?? [];

    if (columns.length < 2) {
      errors.push({
        severity: "error",
        code: "MATRIX_TOO_FEW_COLUMNS",
        message: `matrix requires at least 2 entity columns (found ${columns.length})`,
      });
    }
    if (rows.length < 1) {
      errors.push({
        severity: "error",
        code: "MATRIX_EMPTY_ROWS",
        message: "matrix requires at least 1 logical row in matrix.rows[]",
      });
    }

    const colIds = new Set<string>();
    for (const col of columns) {
      if (colIds.has(col.id)) {
        errors.push({ severity: "error", code: "DUPLICATE_MATRIX_COLUMN_ID", message: `duplicate matrix column id "${col.id}"`, target: col.id });
      }
      colIds.add(col.id);
      for (const ck of col.configKeys ?? []) {
        if (!configs[ck]) {
          errors.push({ severity: "error", code: "DANGLING_CONFIG_REF", message: `matrix column "${col.id}" references missing config "${ck}"`, target: col.id });
        }
      }
    }

    const bridgeIds = new Set<string>();
    const seenAfterCols = new Set<number>();
    for (const br of bridges) {
      if (bridgeIds.has(br.id)) {
        errors.push({ severity: "error", code: "DUPLICATE_MATRIX_BRIDGE_ID", message: `duplicate matrix bridge id "${br.id}"`, target: br.id });
      }
      bridgeIds.add(br.id);
      if (columns.length >= 2 && (br.afterCol < 0 || br.afterCol >= columns.length - 1)) {
        errors.push({
          severity: "error",
          code: "MATRIX_BRIDGE_OUT_OF_RANGE",
          message: `matrix bridge "${br.id}" afterCol=${br.afterCol} must be in [0, ${columns.length - 2}]`,
          target: br.id,
        });
      }
      if (seenAfterCols.has(br.afterCol)) {
        warnings.push({
          severity: "warning",
          code: "DUPLICATE_BRIDGE_POSITION",
          message: `multiple bridges share afterCol=${br.afterCol}; only the first bridge at each boundary is rendered inline`,
          target: br.id,
        });
      }
      seenAfterCols.add(br.afterCol);
      if (br.fromCol !== undefined && (br.fromCol < 0 || br.fromCol >= columns.length)) {
        errors.push({
          severity: "error",
          code: "MATRIX_BRIDGE_OUT_OF_RANGE",
          message: `matrix bridge "${br.id}" fromCol=${br.fromCol} must be in [0, ${Math.max(0, columns.length - 1)}]`,
          target: br.id,
        });
      }
      for (const rule of br.rules ?? []) {
        checkSecretLeak(`matrix bridge "${br.id}" rule`, rule, errors, br.id);
      }
      for (const ck of br.configKeys ?? []) {
        if (!configs[ck]) {
          errors.push({ severity: "error", code: "DANGLING_CONFIG_REF", message: `matrix bridge "${br.id}" references missing config "${ck}"`, target: br.id });
        }
      }
    }

    const POOL_TOKEN_RE = /\{\{pool:([a-zA-Z0-9_.-]+)\}\}/g;
    const rowIds = new Set<string>();
    for (const row of rows) {
      if (rowIds.has(row.id)) {
        errors.push({ severity: "error", code: "DUPLICATE_MATRIX_ROW_ID", message: `duplicate matrix row id "${row.id}"`, target: row.id });
      }
      rowIds.add(row.id);
      if (row.cells.length !== columns.length) {
        errors.push({
          severity: "error",
          code: "MATRIX_CELL_COUNT_MISMATCH",
          message: `matrix row "${row.id}" has ${row.cells.length} cells, expected ${columns.length} to match matrix.columns[]`,
          target: row.id,
        });
      }
      const pools = row.pools ?? {};
      for (let ci = 0; ci < row.cells.length; ci += 1) {
        const cell = row.cells[ci] ?? "";
        checkSecretLeak(`matrix row "${row.id}" cell[${ci}]`, cell, errors, row.id);
        for (const match of cell.matchAll(POOL_TOKEN_RE)) {
          const poolId = match[1]!;
          if (!pools[poolId]) {
            errors.push({
              severity: "error",
              code: "DANGLING_MATRIX_POOL",
              message: `matrix row "${row.id}" cell[${ci}] references missing pool "${poolId}"`,
              target: row.id,
            });
          }
        }
      }
      for (const [bId, note] of Object.entries(row.bridgeNotes ?? {})) {
        checkSecretLeak(`matrix row "${row.id}" bridgeNote "${bId}"`, note, errors, row.id);
        if (!bridgeIds.has(bId)) {
          warnings.push({
            severity: "warning",
            code: "DANGLING_BRIDGE_NOTE",
            message: `matrix row "${row.id}" bridgeNotes references unknown bridge "${bId}"`,
            target: row.id,
          });
        }
      }
      for (const ck of Object.keys(row.configMatchers ?? {})) {
        if (!configs[ck]) {
          warnings.push({
            severity: "warning",
            code: "DANGLING_CONFIG_MATCHER",
            message: `matrix row "${row.id}" configMatchers references unknown config "${ck}"`,
            target: row.id,
          });
        }
      }
    }

    const enumGroupIds = new Set<string>();
    for (const eg of enumGroups) {
      if (enumGroupIds.has(eg.id)) {
        errors.push({ severity: "error", code: "DUPLICATE_ENUM_GROUP_ID", message: `duplicate matrix enumGroup id "${eg.id}"`, target: eg.id });
      }
      enumGroupIds.add(eg.id);
    }

    const stepIds = new Set<string>();
    for (const st of steps) {
      if (stepIds.has(st.id)) {
        errors.push({ severity: "error", code: "DUPLICATE_STEP_ID", message: `duplicate matrix step id "${st.id}"`, target: st.id });
      }
      stepIds.add(st.id);
      for (const ck of st.configKeys ?? []) {
        if (!configs[ck]) {
          errors.push({ severity: "error", code: "DANGLING_CONFIG_REF", message: `matrix step "${st.id}" references missing config "${ck}"`, target: st.id });
        }
      }
      for (const er of st.enumRefs ?? []) {
        if (!enumGroupIds.has(er.id)) {
          errors.push({ severity: "error", code: "DANGLING_MATRIX_ENUM_GROUP", message: `matrix step "${st.id}" enumRef "${er.id}" not found in matrix.enumGroups[]`, target: st.id });
        }
      }
    }

    if (matrix.linkage) {
      const linkageItemIds = new Set<string>();
      for (const lcol of matrix.linkage.columns ?? []) {
        for (const ck of lcol.configKeys ?? []) {
          if (!configs[ck]) {
            errors.push({ severity: "error", code: "DANGLING_CONFIG_REF", message: `matrix linkage column "${lcol.id}" references missing config "${ck}"`, target: lcol.id });
          }
        }
        for (const item of lcol.items ?? []) {
          if (linkageItemIds.has(item.id)) {
            errors.push({ severity: "error", code: "DUPLICATE_LINKAGE_ITEM_ID", message: `duplicate linkage item id "${item.id}"`, target: item.id });
          }
          linkageItemIds.add(item.id);
          for (const ck of item.configKeys ?? []) {
            if (!configs[ck]) {
              errors.push({ severity: "error", code: "DANGLING_CONFIG_REF", message: `matrix linkage item "${item.id}" references missing config "${ck}"`, target: item.id });
            }
          }
        }
      }
      for (const link of matrix.linkage.links ?? []) {
        if (!linkageItemIds.has(link.from) || !linkageItemIds.has(link.to)) {
          errors.push({
            severity: "error",
            code: "DANGLING_LINKAGE_REF",
            message: `matrix linkage edge "${link.from}" -> "${link.to}" references missing item id`,
            target: `${link.from}->${link.to}`,
          });
        }
      }
    }

    // Warn on unreferenced top-level configs (orphan config drift)
    const referencedCfgs = new Set<string>();
    for (const col of columns) for (const ck of col.configKeys ?? []) referencedCfgs.add(ck);
    for (const br of bridges) for (const ck of br.configKeys ?? []) referencedCfgs.add(ck);
    for (const st of steps) for (const ck of st.configKeys ?? []) referencedCfgs.add(ck);
    for (const lcol of matrix.linkage?.columns ?? []) {
      for (const ck of lcol.configKeys ?? []) referencedCfgs.add(ck);
      for (const it of lcol.items ?? []) for (const ck of it.configKeys ?? []) referencedCfgs.add(ck);
    }
    for (const ck of Object.keys(configs)) {
      if (!referencedCfgs.has(ck)) {
        warnings.push({
          severity: "warning",
          code: "MATRIX_ORPHAN_CONFIG",
          message: `config "${ck}" is declared in configs{} but not attached to any matrix column, bridge, step, or linkage item`,
          target: ck,
        });
      }
    }

    return {
      valid: errors.length === 0,
      diagramType,
      errors,
      warnings,
      stats: {
        lanes: rows.length,
        services: steps.length,
        nodes: columns.length,
        edges: bridges.length,
        concepts: concepts.length,
        configs: Object.keys(configs).length,
        logicExplainers: explainers.length,
      },
    };
  }

  // Diagram essence checks: ensure the item actually represents a diagram (not an empty shell,
  // legacy migration stub, or single-service / prose card placed into architecture/flows).
  const hasLegacyPlaceholder = nodes.some((n) => n.id === "node_legacy");
  if (hasLegacyPlaceholder && (nodes.length <= 1 || edges.length === 0)) {
    errors.push({
      severity: "error",
      code: "ATLAS_LEGACY_PLACEHOLDER",
      message:
        'spec contains a legacy placeholder node ("node_legacy"), which is not a real diagram; author a multi-component diagram or store single-service / narrative docs in Wiki',
      target: "node_legacy",
    });
  }

  if (nodes.length < 2) {
    const guidance =
      category === "architecture"
        ? "architecture only stores architecture diagrams showing relationships/boundaries across at least 2 components; keep single-service notes inside a flow's services[] or in Wiki, and domain models in entities"
        : category === "flows"
          ? "flows only stores business/data flow diagrams with at least 2 nodes and connecting edges; store single-step or narrative notes in Wiki"
          : "an atlas diagram must contain at least 2 nodes; store single-object descriptions or narrative documents in Wiki or a structured registry";
    errors.push({
      severity: "error",
      code: "ATLAS_NOT_A_DIAGRAM",
      message: `found ${nodes.length} node(s), minimum is 2: ${guidance}`,
    });
  } else {
    const validNodeIds = new Set(nodes.map((n) => n.id));
    const hasEdges = edges.length >= 1;
    const hasParentContainment = nodes.some((n) => Boolean(n.parent && validNodeIds.has(n.parent)));
    const distinctLanes = new Set(nodes.map((n) => n.lane).filter(Boolean));
    const hasMultiLaneLayering = lanes.length >= 2 && distinctLanes.size >= 2;
    const hasServiceBoundary = services.some(
      (s) => s.nodes.filter((nid) => validNodeIds.has(nid)).length >= 2,
    );

    if (category === "flows") {
      if (!hasEdges) {
        errors.push({
          severity: "error",
          code: "ATLAS_NO_TOPOLOGY_STRUCTURE",
          message:
            "flows diagram must contain at least 1 edge showing execution/data flow; use architecture for static layered topology or Wiki for narrative documents",
        });
      }
    } else if (!hasEdges && !hasParentContainment && !hasMultiLaneLayering && !hasServiceBoundary) {
      errors.push({
        severity: "error",
        code: "ATLAS_NO_TOPOLOGY_STRUCTURE",
        message:
          "diagram has isolated nodes with no edges, container nesting, multi-lane layering, or service boundaries; if this content is a narrative architecture doc/ADR, store it in Wiki and link via mirror_links",
      });
    }
  }

  if (markdownBody.length >= NARRATIVE_HEAVY_MD_THRESHOLD && nodes.length <= NARRATIVE_HEAVY_MAX_NODES) {
    warnings.push({
      severity: "warning",
      code: "ATLAS_NARRATIVE_HEAVY",
      message: `markdown_body is long (${markdownBody.length} chars) while the diagram only has ${nodes.length} node(s); move long-form architecture docs/ADRs to Wiki and link them via mirror_links`,
    });
  }

  if (category === "architecture" && nodes.length >= 2 && services.length === 0 && lanes.length <= 1) {
    const stepHeavyNodes = nodes.filter(
      (n) => (n.flow && n.flow.length > 0) || Boolean(n.pseudocode?.trim()),
    );
    if (stepHeavyNodes.length >= 2) {
      warnings.push({
        severity: "warning",
        code: "ARCHITECTURE_LOOKS_LIKE_FLOW",
        message:
          "spec focuses on single-lane step-by-step flow[]/pseudocode without service boundaries or multi-lane layering; verify whether this belongs in flows rather than architecture",
      });
    }
  }

  for (const [cfgKey, cfg] of Object.entries(configs)) {
    checkSecretLeak(`config "${cfgKey}"`, cfg.content, errors, cfgKey);
    checkFakeConfig(`config "${cfgKey}"`, cfg.content, warnings, cfgKey);
  }

  const laneIds = new Set<string>();
  const laneById = new Map<string, (typeof lanes)[number]>();
  for (const lane of lanes) {
    if (laneIds.has(lane.id)) {
      errors.push({ severity: "error", code: "DUPLICATE_LANE_ID", message: `duplicate lane id "${lane.id}"`, target: lane.id });
    }
    laneIds.add(lane.id);
    laneById.set(lane.id, lane);
  }

  // Nested zone/layer parent integrity & cycle detection (2D architecture diagrams)
  const isLaneAncestor = (ancestorId: string, childId: string): boolean => {
    const seen = new Set<string>([childId]);
    let cur = laneById.get(childId)?.parent?.trim();
    while (cur) {
      if (cur === ancestorId) return true;
      if (seen.has(cur)) return false;
      seen.add(cur);
      cur = laneById.get(cur)?.parent?.trim();
    }
    return false;
  };

  for (const lane of lanes) {
    const parentId = lane.parent?.trim();
    if (!parentId) continue;
    if (parentId === lane.id || !laneIds.has(parentId)) {
      errors.push({
        severity: "error",
        code: "DANGLING_LANE_PARENT",
        message: `lane/zone "${lane.id}" references missing or self parent "${parentId}"`,
        target: lane.id,
      });
      continue;
    }
    if (isLaneAncestor(lane.id, parentId)) {
      errors.push({
        severity: "error",
        code: "LANE_PARENT_CYCLE",
        message: `lane/zone "${lane.id}" has a cyclic parent chain via "${parentId}"`,
        target: lane.id,
      });
    }
  }

  if (diagramType === "architecture") {
    // Non-ancestor/descendant lane/zone boxes should not overlap
    for (let i = 0; i < lanes.length; i += 1) {
      for (let j = i + 1; j < lanes.length; j += 1) {
        const a = lanes[i]!;
        const b = lanes[j]!;
        if (isLaneAncestor(a.id, b.id) || isLaneAncestor(b.id, a.id)) continue;
        if (rectsOverlap(a, b)) {
          errors.push({
            severity: "error",
            code: "LANE_OVERLAP",
            message: `architecture regions "${a.id}" (${a.label}) and "${b.id}" (${b.label}) overlap`,
            target: `${a.id},${b.id}`,
          });
        }
      }
    }
    if (lanes.length < 2 && !nodes.some((n) => Boolean(n.parent))) {
      warnings.push({
        severity: "warning",
        code: "ARCH_FLAT_NO_LAYERS",
        message:
          "architecture diagram has fewer than 2 layers/zones and no container nesting; organize components into clear layers (e.g. online/nearline/offline) or domain zones",
      });
    }
    if (lanes.length >= 3 && spec.meta.height > 0 && spec.meta.width / spec.meta.height > 3.2) {
      warnings.push({
        severity: "warning",
        code: "ARCH_ASPECT_TOO_WIDE",
        message: `architecture canvas aspect ratio is ${(spec.meta.width / spec.meta.height).toFixed(1)}:1 (>3.2:1); use 2D horizontal bands + nested zones instead of a single wide linear strip`,
      });
    }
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
      if (node.kind === "config") {
        checkFakeConfig(`config node "${node.id}"`, node.code, warnings, node.id);
      }
    }
    for (const bad of FORBIDDEN_CANVAS_BADGES) {
      if (node.entity.includes(bad) || (node.subtitle ?? "").includes(bad)) {
        warnings.push({
          severity: "warning",
          code: "FORBIDDEN_CANVAS_BADGE",
          message: `node "${node.id}" contains forbidden canvas badge "${bad}" — move details into modal`,
          target: node.id,
        });
        break;
      }
    }
    checkPseudocodeNoise(`node "${node.id}"`, node.pseudocode, warnings, node.id);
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
    const checkProcessFlow = diagramType === "flow" && (mode === "deep" || node.milestone === true);
    if (isMainline && node.kind === "process" && !node.container && checkProcessFlow) {
      if (!node.flow || node.flow.length === 0) {
        warnings.push({
          severity: "warning",
          code: "MAINLINE_PROCESS_MISSING_FLOW",
          message: `mainline process node "${node.entity}" (${node.id}) is missing structured flow[] steps`,
          target: node.id,
        });
      }
      if (!node.inputs?.trim() || !node.outputs?.trim()) {
        warnings.push({
          severity: "warning",
          code: "MAINLINE_PROCESS_MISSING_IO",
          message: `mainline process node "${node.entity}" (${node.id}) is missing inputs or outputs handoff`,
          target: node.id,
        });
      }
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
    checkPseudocodeNoise(`edge "${edge.id}"`, edge.pseudocode, warnings, edge.id);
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
    for (const nid of svc.nodes) {
      const n = nodeById.get(nid);
      if (!n) {
        errors.push({
          severity: "error",
          code: "DANGLING_SERVICE_NODE",
          message: `service "${svc.id}" references missing node "${nid}"`,
          target: svc.id,
        });
      }
    }
    const hasMixedName = MIXED_SERVICE_NAME_A.test(svc.name) || MIXED_SERVICE_NAME_B.test(svc.name);
    if (hasMixedName) {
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
  const configConceptIds = new Set<string>();
  for (const c of concepts) {
    if (conceptIds.has(c.id)) {
      errors.push({ severity: "error", code: "DUPLICATE_CONCEPT_ID", message: `duplicate concept id "${c.id}"`, target: c.id });
    }
    conceptIds.add(c.id);
    if (c.cat === "enum") enumIds.add(c.id);
    if (c.cat === "entity") entityIds.add(c.id);
    if (c.cat === "config") configConceptIds.add(c.id);
    if (c.code) {
      checkSecretLeak(`concept "${c.id}" code`, c.code, errors, c.id);
      if (c.cat === "config") {
        checkFakeConfig(`config concept "${c.name}"`, c.code, warnings, c.id);
      }
    }
    const aliasStr = (c.alias ?? "").trim();
    if (aliasStr) {
      if (ALIAS_FILE_LINE_RE.test(aliasStr)) {
        warnings.push({
          severity: "warning",
          code: "CONCEPT_ALIAS_POLLUTION",
          message: `concept "${c.id}" alias "${aliasStr}" contains file:line — move path/line into source`,
          target: c.id,
        });
      }
      if (ALIAS_WILDCARD_RE.test(aliasStr)) {
        warnings.push({
          severity: "warning",
          code: "CONCEPT_ALIAS_POLLUTION",
          message: `concept "${c.id}" alias "${aliasStr}" contains brace/wildcard pattern — use literal identifier(s)`,
          target: c.id,
        });
      }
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
      for (const longTok of findLongNoSpaceTokens(text).slice(0, 2)) {
        warnings.push({
          severity: "warning",
          code: "LONG_NOSPACE_TOKEN",
          message: `${ownerLabel} flow[${idx}] contains long non-breaking token (${longTok.length} chars) "${longTok.slice(0, 28)}..." — insert spaces or separators to avoid modal overflow`,
          target,
        });
      }
      if (typeof step !== "string" && step.nodeRef && !nodeIds.has(step.nodeRef)) {
        errors.push({
          severity: "error",
          code: "DANGLING_STEP_NODE_REF",
          message: `${ownerLabel} flow[${idx}].nodeRef references missing node "${step.nodeRef}"`,
          target,
        });
      }
      if (typeof step !== "string" && step.uses) {
        for (let uidx = 0; uidx < step.uses.length; uidx += 1) {
          const u = step.uses[uidx]!;
          if (u.kind === "config" && !configs[u.ref]) {
            if (configConceptIds.has(u.ref)) {
              errors.push({
                severity: "error",
                code: "DANGLING_STEP_USE",
                message: `${ownerLabel} flow[${idx}].uses[${uidx}] config ref "${u.ref}" points to a concept id instead of a top-level configs{} key — reference a key in configs{}`,
                target,
              });
            } else {
              errors.push({
                severity: "error",
                code: "DANGLING_STEP_USE",
                message: `${ownerLabel} flow[${idx}].uses references missing config "${u.ref}"`,
                target,
              });
            }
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
          const noteTxt = (u.note ?? "").trim();
          if (!noteTxt) {
            warnings.push({
              severity: "warning",
              code: "MISSING_STEP_USE_NOTE",
              message: `${ownerLabel} flow[${idx}].uses[${uidx}] is missing usage note`,
              target,
            });
          } else {
            for (const longTok of findLongNoSpaceTokens(noteTxt).slice(0, 1)) {
              warnings.push({
                severity: "warning",
                code: "LONG_NOSPACE_TOKEN",
                message: `${ownerLabel} flow[${idx}].uses[${uidx}] note contains long non-breaking token (${longTok.length} chars) "${longTok.slice(0, 28)}..." — insert spaces to avoid modal overflow`,
                target,
              });
            }
          }
        }
      }
      if (typeof step !== "string" && step.sample?.blocks) {
        for (let bidx = 0; bidx < step.sample.blocks.length; bidx += 1) {
          const blk = step.sample.blocks[bidx]!;
          checkSecretLeak(`${ownerLabel} flow[${idx}].sample.blocks[${bidx}]`, blk.code, errors, target);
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
  for (const lane of lanes) {
    if (lane.configRef && !configs[lane.configRef]) {
      errors.push({
        severity: "error",
        code: "DANGLING_CONFIG_REF",
        message: `lane "${lane.id}" references missing config "${lane.configRef}"`,
        target: lane.id,
      });
    }
    for (const ref of lane.configRefs ?? []) {
      if (!configs[ref]) {
        errors.push({
          severity: "error",
          code: "DANGLING_CONFIG_REF",
          message: `lane "${lane.id}" references missing config "${ref}"`,
          target: lane.id,
        });
      }
    }
    validateFlowSteps(`lane "${lane.id}"`, lane.id, lane.flow);
  }
  for (const edge of edges) {
    validateFlowSteps(`edge "${edge.id}"`, edge.id, edge.flow);
  }

  // Cross-enum numeric code collision check
  const numEnumOwners = new Map<string, Array<(typeof concepts)[number]>>();
  for (const c of concepts) {
    if (c.cat !== "enum" || !c.values) continue;
    for (const row of c.values) {
      const val = String(row[0] ?? "").trim();
      if (/^-?\d+$/.test(val)) {
        const list = numEnumOwners.get(val) ?? [];
        if (!list.includes(c)) list.push(c);
        numEnumOwners.set(val, list);
      }
    }
  }
  const warnedEnumPairs = new Set<string>();
  for (const [, owners] of numEnumOwners) {
    if (owners.length < 2) continue;
    const pairKey = owners.map((o) => o.id).sort().join("|");
    if (warnedEnumPairs.has(pairKey)) continue;
    warnedEnumPairs.add(pairKey);
    const sharedVals = Array.from(numEnumOwners.entries())
      .filter(([, list]) => owners.every((o) => list.includes(o)))
      .map(([v]) => v);
    for (const o of owners) {
      const blob = `${o.plain ?? ""} ${o.desc ?? ""}`;
      if (!ENUM_DISAMBIGUATION_KEYWORDS.some((kw) => blob.includes(kw))) {
        const names = owners.map((x) => x.name || x.id).join(" vs ");
        warnings.push({
          severity: "warning",
          code: "ENUM_NUMERIC_OVERLAP",
          message: `enum numeric overlap (${sharedVals.slice(0, 5).join(", ")}) between ${names} — explicitly distinguish in "${o.name}" plain/desc`,
          target: o.id,
        });
        break;
      }
    }
  }

  // 1D Flow geometry collision warnings (non-blocking to preserve manual edits)
  if (diagramType === "flow") {
    const laneByLabel = new Map<string, (typeof lanes)[number]>();
    for (const lane of lanes) {
      if (lane.label) laneByLabel.set(lane.label, lane);
    }
    for (const node of nodes) {
      if (!node.lane) continue;
      const laneRef = laneById.get(node.lane) ?? laneByLabel.get(node.lane);
      if (laneRef) {
        const outer = { x: laneRef.x - 2, y: laneRef.y - 2, w: laneRef.w + 4, h: laneRef.h + 4 };
        if (!rectContains(outer, node, 0)) {
          warnings.push({
            severity: "warning",
            code: "NODE_OUTSIDE_LANE",
            message: `node "${node.id}" extends outside its lane "${laneRef.id}"`,
            target: node.id,
          });
        }
      }
    }

    const svcBoxes: Array<{ id: string; outer: { x: number; y: number; w: number; h: number }; box: { x: number; y: number; w: number; h: number }; svc: (typeof services)[number] }> = [];
    for (const svc of services) {
      const hasMembers = svc.nodes.some((nid) => nodeById.has(nid));
      if (!hasMembers && (svc.x === undefined || svc.y === undefined || svc.w === undefined || svc.h === undefined)) {
        continue;
      }
      const box = computeServiceBox(svc, nodeById);
      const outer = { x: box.x, y: box.y - SVC_BADGE_PROTRUSION, w: box.w, h: box.h + SVC_BADGE_PROTRUSION };
      svcBoxes.push({ id: svc.id, outer, box, svc });
    }
    for (let i = 0; i < svcBoxes.length; i += 1) {
      for (let j = i + 1; j < svcBoxes.length; j += 1) {
        if (rectsOverlap(svcBoxes[i]!.outer, svcBoxes[j]!.outer)) {
          warnings.push({
            severity: "warning",
            code: "SERVICE_OVERLAP",
            message: `service boxes "${svcBoxes[i]!.id}" and "${svcBoxes[j]!.id}" overlap (including top badge)`,
            target: `${svcBoxes[i]!.id},${svcBoxes[j]!.id}`,
          });
        }
      }
    }

    const laneBadges = lanes.map((l) => ({ label: `lane badge "${l.id}"`, rect: laneBadgeRect(l) }));
    const spineBoxes = (spec.spine ?? []).map((sp, idx) => ({
      label: `spine capsule "${sp.title || sp.label || `#${idx}`}"`,
      rect: spineCapsuleRect(sp, idx, laneById),
    }));
    const serviceBadges: Array<{ label: string; rect: { x: number; y: number; w: number; h: number } }> = [];
    for (const item of svcBoxes) {
      const sBadge = serviceBadgeRect(item.svc, item.box);
      serviceBadges.push({ label: `service badge "${item.id}"`, rect: sBadge });
      for (const lb of laneBadges) {
        if (rectsOverlap(sBadge, lb.rect)) {
          warnings.push({
            severity: "warning",
            code: "BADGE_COLLISION",
            message: `service badge "${item.id}" collides with ${lb.label}`,
            target: item.id,
          });
        }
      }
      for (const sb of spineBoxes) {
        if (rectsOverlap(sBadge, sb.rect)) {
          warnings.push({
            severity: "warning",
            code: "BADGE_COLLISION",
            message: `service badge "${item.id}" collides with ${sb.label}`,
            target: item.id,
          });
        }
      }
    }

    const allBadges = [...laneBadges, ...serviceBadges];
    for (const edge of edges) {
      const src = nodeById.get(edge.from);
      const dst = nodeById.get(edge.to);
      if (!src || !dst) continue;
      const pts = edge.points && edge.points.length >= 2 ? edge.points : autoEdgePoints(src, dst);
      for (let i = 0; i < pts.length - 1; i += 1) {
        let crossed = false;
        for (const n of leafNodes) {
          if (n.id === edge.from || n.id === edge.to) continue;
          if (segCrossesRect(pts[i]!, pts[i + 1]!, n)) {
            warnings.push({
              severity: "warning",
              code: "EDGE_CROSSES_NODE",
              message: `edge "${edge.id}" segment crosses node "${n.id}" — route around with explicit points or run auto-layout`,
              target: edge.id,
            });
            crossed = true;
            break;
          }
        }
        if (crossed) break;
      }
      if (edge.label) {
        const lpos = edge.labelPos ?? bestLabelPos(pts);
        const lrect = edgeLabelRect(edge.label, lpos);
        for (const badge of allBadges) {
          if (rectsOverlap(lrect, badge.rect)) {
            warnings.push({
              severity: "warning",
              code: "BADGE_COLLISION",
              message: `edge label "${edge.label}" (${edge.id}) collides with ${badge.label}`,
              target: edge.id,
            });
            break;
          }
        }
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
    diagramType,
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

/**
 * Validate the payload object of a Mirror Atlas item ("architecture" or "flows").
 * Requires a non-empty `payload.spec` object and runs full diagram-essence & schema validation.
 */
export function validateMirrorAtlasPayload(
  category: MirrorAtlasCategory,
  payload: Record<string, unknown>,
  markdownBody?: string,
): FlowValidationResult {
  const rawSpec = payload.spec;
  if (!rawSpec || typeof rawSpec !== "object" || Array.isArray(rawSpec)) {
    const guidance =
      category === "architecture"
        ? "architecture items require a real diagram in payload.spec (multi-component topology); write prose architecture docs to Wiki instead"
        : "flows items require a real diagram in payload.spec (nodes + edges); write prose notes to Wiki instead";
    return {
      valid: false,
      errors: [
        {
          severity: "error",
          code: "ATLAS_SPEC_REQUIRED",
          message: `payload.spec is required: ${guidance}`,
        },
      ],
      warnings: [],
      stats: { lanes: 0, services: 0, nodes: 0, edges: 0, concepts: 0, configs: 0, logicExplainers: 0 },
    };
  }
  return validateFlowAtlasSpec(rawSpec, { category, markdownBody });
}
