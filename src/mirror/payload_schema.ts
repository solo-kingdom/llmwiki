import { z } from "zod";
import type { MirrorCategory } from "./categories.js";

// ---------------------------------------------------------------------------
// Shared sub-schemas (Flow steps, uses, samples, myths, tri-diagram Atlas spec)
// Self-contained in llmwiki: supports 1D Flow Atlas ("flow"), 2D layered &
// nested-zone Architecture Atlas ("architecture"), and Left->Right Logical
// Wide Matrix Atlas ("matrix") with Mirror twin refs.
// ---------------------------------------------------------------------------

export const FlowSampleBlockSchema = z.object({
  label: z.string(),
  badge: z.string().optional(),
  tone: z.enum(["blue", "warn", "ok"]).optional(),
  code: z.string(),
  note: z.string().optional(),
});

export const FlowStepSampleSchema = z.object({
  title: z.string().optional(),
  blocks: z.array(FlowSampleBlockSchema).default([]),
});

export const FlowStepUseSchema = z.object({
  kind: z.enum(["entity", "config", "enum"]),
  ref: z.string().min(1),
  op: z.string().optional(),
  note: z.string().optional(),
});

export const FlowStepObjectSchema = z.object({
  text: z.string(),
  depth: z.number().int().min(0).max(3).optional(),
  tag: z.string().optional(),
  nodeRef: z.string().min(1).optional(),
  uses: z.array(FlowStepUseSchema).optional(),
  sample: FlowStepSampleSchema.optional(),
});

export const FlowStepSchema = z.union([z.string(), FlowStepObjectSchema]);

export const MythItemSchema = z.object({
  no: z.string(),
  yes: z.string(),
  detail: z.string().optional(),
});

export const EntityStorageLocationSchema = z.object({
  layer: z.string().optional(),
  location: z.string().min(1),
  pk: z.string().optional(),
  sync: z.string().optional(),
});

// ---------------------------------------------------------------------------
// Flow Atlas Spec schema (compatible with flow-atlas spec-schema.md + twin refs)
// ---------------------------------------------------------------------------

export const AtlasDiagramTypeSchema = z.enum(["flow", "architecture", "matrix"]);
export type AtlasDiagramType = z.infer<typeof AtlasDiagramTypeSchema>;

export const AtlasLaneRoleSchema = z.enum(["stage", "layer", "zone", "infra"]);
export type AtlasLaneRole = z.infer<typeof AtlasLaneRoleSchema>;

export const AtlasLaneDirectionSchema = z.enum(["horizontal", "vertical", "grid"]);
export type AtlasLaneDirection = z.infer<typeof AtlasLaneDirectionSchema>;

export const AtlasNodeArchRoleSchema = z.enum([
  "entry",
  "service",
  "engine",
  "storage",
  "bus",
  "control",
  "external",
  "infra",
]);
export type AtlasNodeArchRole = z.infer<typeof AtlasNodeArchRoleSchema>;

export const AtlasEdgeKindSchema = z.enum(["sync", "async", "feedback", "control", "data"]);
export type AtlasEdgeKind = z.infer<typeof AtlasEdgeKindSchema>;

export const FlowAtlasMetaSchema = z.object({
  title: z.string().default(""),
  subtitle: z.string().optional(),
  diagramType: AtlasDiagramTypeSchema.optional(),
  mode: z.enum(["standard", "deep"]).optional(),
  width: z.number().positive().default(1680),
  height: z.number().positive().default(720),
});

export const FlowAtlasCategoryStyleSchema = z.object({
  label: z.string(),
  bg: z.string().optional(),
  fg: z.string().optional(),
});

export const FlowAtlasConfigEntrySchema = z.object({
  title: z.string(),
  source: z.string().default(""),
  verifiedAt: z.string().optional(),
  format: z.enum(["json", "text", "yaml", "sql", "tsv", "properties"]).optional(),
  content: z.string().default(""),
  note: z.string().optional(),
  folder_path: z.string().optional(),
  refItemId: z.string().optional(),
  refSlug: z.string().optional(),
});

export const FlowAtlasSpineItemSchema = z.object({
  title: z.string().optional(),
  label: z.string().optional(),
  sub: z.string().optional(),
  lane: z.string().optional(),
  x: z.number().optional(),
  y: z.number().optional(),
  w: z.number().optional(),
  h: z.number().optional(),
  bg: z.string().optional(),
  fg: z.string().optional(),
  border: z.string().optional(),
});

export const FlowAtlasLaneSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  shortLabel: z.string().optional(),
  stageCode: z.string().optional(),
  subtitle: z.string().optional(),
  plain: z.string().optional(),
  inputs: z.string().optional(),
  outputs: z.string().optional(),
  source: z.string().optional(),
  configRef: z.string().optional(),
  configRefs: z.array(z.string()).optional(),
  flow: z.array(FlowStepSchema).optional(),
  pseudocode: z.string().optional(),
  details: z.array(z.string()).optional(),
  role: AtlasLaneRoleSchema.optional(),
  parent: z.string().optional(),
  band: z.number().int().min(0).optional(),
  col: z.number().int().min(0).optional(),
  colSpan: z.number().int().min(1).optional(),
  rowSpan: z.number().int().min(1).optional(),
  direction: AtlasLaneDirectionSchema.optional(),
  gridCols: z.number().int().min(1).optional(),
  x: z.number(),
  y: z.number(),
  w: z.number().positive(),
  h: z.number().positive(),
  bg: z.string().optional(),
  border: z.string().optional(),
  badgeBg: z.string().optional(),
  badgeFg: z.string().optional(),
});

export const FlowAtlasServiceSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  tag: z.string().optional(),
  lane: z.string().optional(),
  repo: z.string().optional(),
  desc: z.string().optional(),
  files: z.array(z.string()).optional(),
  nodes: z.array(z.string()).default([]),
  x: z.number().optional(),
  y: z.number().optional(),
  w: z.number().optional(),
  h: z.number().optional(),
  stroke: z.string().optional(),
  fill: z.string().optional(),
  badgeBg: z.string().optional(),
  badgeFg: z.string().optional(),
  refItemId: z.string().optional(),
  refSlug: z.string().optional(),
});

export const FlowAtlasNodeSchema = z.object({
  id: z.string().min(1),
  entity: z.string().min(1),
  name: z.string().default(""),
  subtitle: z.string().optional(),
  kind: z.enum(["entity", "config", "process", "hub"]).default("process"),
  archRole: AtlasNodeArchRoleSchema.optional(),
  lane: z.string().default(""),
  x: z.number(),
  y: z.number(),
  w: z.number().positive(),
  h: z.number().positive(),
  row: z.number().int().min(0).optional(),
  col: z.number().int().min(0).optional(),
  colSpan: z.number().int().min(1).optional(),
  tier: z.enum(["config", "main", "aux"]).optional(),
  order: z.number().int().optional(),
  parent: z.string().optional(),
  container: z.boolean().optional(),
  milestone: z.boolean().optional(),
  mainline: z.boolean().optional(),
  plain: z.string().optional(),
  source: z.string().optional(),
  desc: z.string().optional(),
  inputs: z.string().optional(),
  outputs: z.string().optional(),
  configRef: z.string().optional(),
  configRefs: z.array(z.string()).optional(),
  quickEntities: z.array(z.string()).optional(),
  quickConfigs: z.array(z.string()).optional(),
  quickEnums: z.array(z.string()).optional(),
  flow: z.array(FlowStepSchema).optional(),
  pseudocode: z.string().optional(),
  details: z.array(z.string()).optional(),
  code: z.string().optional(),
  // Visual semantics extensions
  icon: z.string().optional(),
  metrics: z.record(z.string(), z.string()).optional(),
  // Mirror digital-twin extensions
  refItemId: z.string().optional(),
  refCategory: z.string().optional(),
  refSlug: z.string().optional(),
  drillDownFlowId: z.string().optional(),
  drillDownFlowSlug: z.string().optional(),
});

export const FlowAtlasEdgeSchema = z.object({
  id: z.string().min(1),
  from: z.string().min(1),
  to: z.string().min(1),
  name: z.string().optional(),
  plain: z.string().optional(),
  label: z.string().optional(),
  labelPos: z.tuple([z.number(), z.number()]).optional(),
  points: z.array(z.tuple([z.number(), z.number()])).optional(),
  color: z.string().optional(),
  dashed: z.boolean().optional(),
  branchKind: z.enum(["normal", "fallback", "error", "async"]).optional(),
  bidirectional: z.boolean().optional(),
  edgeKind: AtlasEdgeKindSchema.optional(),
  radius: z.number().optional(),
  source: z.string().optional(),
  desc: z.string().optional(),
  flow: z.array(FlowStepSchema).optional(),
  pseudocode: z.string().optional(),
  details: z.array(z.string()).optional(),
  code: z.string().optional(),
});

export const FlowAtlasConceptSchema = z.object({
  id: z.string().min(1),
  cat: z.string().min(1),
  name: z.string().min(1),
  plain: z.string().optional(),
  alias: z.string().optional(),
  source: z.string().optional(),
  nodes: z.array(z.string()).default([]),
  desc: z.string().default(""),
  configRef: z.string().optional(),
  configRefs: z.array(z.string()).optional(),
  code: z.string().optional(),
  storage: z.array(EntityStorageLocationSchema).optional(),
  fields: z.array(z.array(z.string())).optional(),
  values: z.array(z.array(z.string())).optional(),
  fromTo: z.string().optional(),
  why: z.string().optional(),
  // Mirror digital-twin extensions
  folder_path: z.string().optional(),
  refItemId: z.string().optional(),
  refCategory: z.string().optional(),
  refSlug: z.string().optional(),
});

export const FlowAtlasLogicDemoSchema = z.object({
  title: z.string(),
  pill: z.string().optional(),
  pillTone: z.string().optional(),
  table: z
    .object({
      headers: z.array(z.string()),
      rows: z.array(z.array(z.string())),
    })
    .optional(),
  boxes: z
    .array(
      z.object({
        title: z.string(),
        tone: z.enum(["info", "ok", "bad", "warn"]).optional(),
        body: z.string().optional(),
        chips: z
          .array(
            z.object({
              text: z.string(),
              state: z.string().optional(),
            }),
          )
          .optional(),
        code: z.string().optional(),
      }),
    )
    .optional(),
  code: z.string().optional(),
  foldableConfigs: z
    .array(
      z.object({
        configRef: z.string().optional(),
        title: z.string().optional(),
        source: z.string().optional(),
        content: z.string().optional(),
        open: z.boolean().optional(),
      }),
    )
    .optional(),
});

export const FlowAtlasLogicExplainerSchema = z.object({
  id: z.string().min(1),
  tab: z.string().min(1),
  tldr: z.string().default(""),
  steps: z
    .array(
      z.object({
        badge: z.string().optional(),
        title: z.string(),
        body: z.string().default(""),
        code: z.string().optional(),
        highlight: z.boolean().optional(),
      }),
    )
    .optional(),
  demos: z.array(FlowAtlasLogicDemoSchema).optional(),
  myths: z.array(MythItemSchema).optional(),
  jumps: z
    .array(
      z.object({
        type: z.enum(["node", "concept", "tab"]),
        id: z.string(),
        label: z.string(),
      }),
    )
    .optional(),
});

// ---------------------------------------------------------------------------
// Wide Matrix Atlas schema (meta.diagramType === "matrix")
// Left-to-right logical wide table with frozen source column, slim clickable
// conversion bridges, per-row ID pools, step/enum dictionaries, and optional
// cross-column interactive linkage & governance overlays.
// ---------------------------------------------------------------------------

export const WideMatrixToneSchema = z.enum(["slate", "indigo", "teal", "emerald", "amber", "rose"]);
export type WideMatrixTone = z.infer<typeof WideMatrixToneSchema>;

export const WideMatrixColumnSchema = z.object({
  id: z.string().min(1),
  num: z.string().optional(),
  title: z.string().min(1),
  entity: z.string().min(1),
  sub: z.string().optional(),
  phase: z.string().optional(),
  phaseTone: WideMatrixToneSchema.optional(),
  width: z.number().int().min(90).max(520).optional(),
  freeze: z.boolean().optional(),
  configKeys: z.array(z.string()).optional(),
  refItemId: z.string().optional(),
  refCategory: z.string().optional(),
  refSlug: z.string().optional(),
  drillDownFlowId: z.string().optional(),
  drillDownFlowSlug: z.string().optional(),
});

export const WideMatrixBridgeSchema = z.object({
  id: z.string().min(1),
  afterCol: z.number().int().min(0),
  short: z.string().min(1),
  hopTag: z.string().optional(),
  fromCol: z.number().int().min(0).optional(),
  fromLabel: z.string().min(1),
  toLabel: z.string().min(1),
  title: z.string().min(1),
  rules: z.array(z.string()).default([]),
  configKeys: z.array(z.string()).default([]),
});

export const WideMatrixPoolSchema = z.object({
  label: z.string().min(1),
  title: z.string().min(1),
  headers: z.array(z.string()).min(1),
  rows: z.array(z.array(z.string())).default([]),
});

export const WideMatrixRowSchema = z.object({
  id: z.string().min(1),
  group: z.string().min(1),
  mergeKey: z.string().optional(),
  isDead: z.boolean().optional(),
  stopAfterBridge: z.number().int().min(0).optional(),
  cells: z.array(z.string()),
  bridgeNotes: z.record(z.string(), z.string()).optional(),
  pools: z.record(z.string(), WideMatrixPoolSchema).optional(),
  configMatchers: z.record(z.string(), z.array(z.string())).optional(),
});

export const WideMatrixStepEnumRefSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
});

export const WideMatrixStepSchema = z.object({
  id: z.string().min(1),
  phase: z.string().min(1),
  phaseTone: WideMatrixToneSchema.optional(),
  step: z.string().min(1),
  entities: z.string().min(1),
  vars: z.string().optional(),
  enumRefs: z.array(WideMatrixStepEnumRefSchema).default([]),
  configKeys: z.array(z.string()).default([]),
  coupling: z.string().optional(),
  sop: z.string().optional(),
  refactor: z.string().optional(),
});

export const WideMatrixEnumGroupSchema = z.object({
  id: z.string().min(1),
  step: z.string().optional(),
  title: z.string().min(1),
  headers: z.array(z.string()).min(1),
  rows: z.array(z.array(z.string())).default([]),
});

export const WideMatrixLinkageItemSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  sub: z.string().optional(),
  tone: z.enum(["default", "warn", "dead"]).optional(),
  configKeys: z.array(z.string()).optional(),
  matchTokens: z.array(z.string()).optional(),
});

export const WideMatrixLinkageColumnSchema = z.object({
  id: z.string().min(1),
  num: z.string().optional(),
  title: z.string().min(1),
  entity: z.string().min(1),
  field: z.string().optional(),
  accent: z.string().optional(),
  width: z.number().int().min(120).max(360).optional(),
  configKeys: z.array(z.string()).optional(),
  refItemId: z.string().optional(),
  refCategory: z.string().optional(),
  refSlug: z.string().optional(),
  items: z.array(WideMatrixLinkageItemSchema).default([]),
});

export const WideMatrixLinkageEdgeSchema = z.object({
  from: z.string().min(1),
  to: z.string().min(1),
  role: z.enum(["primary", "companion", "global_req"]).default("primary"),
});

export const WideMatrixLinkageSchema = z.object({
  columns: z.array(WideMatrixLinkageColumnSchema).default([]),
  links: z.array(WideMatrixLinkageEdgeSchema).default([]),
});

export const WideMatrixGovernanceSchema = z.object({
  configMeta: z
    .record(
      z.string(),
      z.object({
        disposition: z.enum(["core", "consolidate", "retire"]).optional(),
        target: z.string().optional(),
        reason: z.string().optional(),
        drift: z.string().optional(),
        cluster: z.string().optional(),
        step: z.string().optional(),
      }),
    )
    .optional(),
  driftNotes: z
    .array(
      z.object({
        severity: z.enum(["error", "warn", "info"]).default("warn"),
        title: z.string().min(1),
        detail: z.string().default(""),
        configKeys: z.array(z.string()).optional(),
      }),
    )
    .optional(),
  couplingClusters: z
    .array(
      z.object({
        id: z.string().min(1),
        title: z.string().min(1),
        severity: z.string().optional(),
        configKeys: z.array(z.string()).default([]),
        pain: z.string().default(""),
        target: z.string().default(""),
      }),
    )
    .optional(),
  playbooks: z
    .array(
      z.object({
        id: z.string().min(1),
        title: z.string().min(1),
        kind: z.enum(["onboard", "sunset", "change"]).default("change"),
        steps: z
          .array(
            z.object({
              step: z.string().min(1),
              action: z.string().min(1),
              configKeys: z.array(z.string()).optional(),
              pitfall: z.string().optional(),
            }),
          )
          .default([]),
      }),
    )
    .optional(),
  refactorSummary: z
    .object({
      before: z.string().default(""),
      after: z.string().default(""),
      coreDomains: z.array(z.object({ name: z.string(), desc: z.string().default("") })).default([]),
      quickWins: z.array(z.string()).default([]),
    })
    .optional(),
});

export const WideMatrixSpecSchema = z.object({
  mergeCols: z.array(z.number().int().min(0)).optional(),
  mergeBridges: z.array(z.number().int().min(0)).optional(),
  defaultTab: z.enum(["flow", "steps", "configs", "enums", "linkage", "governance"]).optional(),
  columns: z.array(WideMatrixColumnSchema).default([]),
  bridges: z.array(WideMatrixBridgeSchema).default([]),
  rows: z.array(WideMatrixRowSchema).default([]),
  steps: z.array(WideMatrixStepSchema).optional(),
  enumGroups: z.array(WideMatrixEnumGroupSchema).optional(),
  linkage: WideMatrixLinkageSchema.optional(),
  governance: WideMatrixGovernanceSchema.optional(),
});

export const FlowAtlasSpecSchema = z.object({
  meta: FlowAtlasMetaSchema.default({ title: "", width: 1680, height: 720 }),
  categories: z.record(z.string(), FlowAtlasCategoryStyleSchema).optional(),
  configs: z.record(z.string(), FlowAtlasConfigEntrySchema).optional(),
  spine: z.array(FlowAtlasSpineItemSchema).optional(),
  lanes: z.array(FlowAtlasLaneSchema).default([]),
  services: z.array(FlowAtlasServiceSchema).default([]),
  nodes: z.array(FlowAtlasNodeSchema).default([]),
  edges: z.array(FlowAtlasEdgeSchema).default([]),
  concepts: z.array(FlowAtlasConceptSchema).default([]),
  logicExplainers: z.array(FlowAtlasLogicExplainerSchema).optional(),
  matrix: WideMatrixSpecSchema.optional(),
});

export const FlowAtlasLogicalMetaSchema = FlowAtlasMetaSchema.extend({
  width: z.number().positive().optional(),
  height: z.number().positive().optional(),
});

export const FlowAtlasLogicalLaneSchema = FlowAtlasLaneSchema.extend({
  x: z.number().optional(),
  y: z.number().optional(),
  w: z.number().positive().optional(),
  h: z.number().positive().optional(),
});

export const FlowAtlasLogicalNodeSchema = FlowAtlasNodeSchema.extend({
  x: z.number().optional(),
  y: z.number().optional(),
  w: z.number().positive().optional(),
  h: z.number().positive().optional(),
});

export const FlowAtlasLogicalSpecSchema = z.object({
  meta: FlowAtlasLogicalMetaSchema.default({ title: "" }),
  categories: z.record(z.string(), FlowAtlasCategoryStyleSchema).optional(),
  configs: z.record(z.string(), FlowAtlasConfigEntrySchema).optional(),
  spine: z.array(FlowAtlasSpineItemSchema).optional(),
  lanes: z.array(FlowAtlasLogicalLaneSchema).default([]),
  services: z.array(FlowAtlasServiceSchema).default([]),
  nodes: z.array(FlowAtlasLogicalNodeSchema).default([]),
  edges: z.array(FlowAtlasEdgeSchema).default([]),
  concepts: z.array(FlowAtlasConceptSchema).default([]),
  logicExplainers: z.array(FlowAtlasLogicExplainerSchema).optional(),
  matrix: WideMatrixSpecSchema.optional(),
});

export type WideMatrixSpec = z.infer<typeof WideMatrixSpecSchema>;
export type WideMatrixColumn = z.infer<typeof WideMatrixColumnSchema>;
export type WideMatrixBridge = z.infer<typeof WideMatrixBridgeSchema>;
export type WideMatrixPool = z.infer<typeof WideMatrixPoolSchema>;
export type WideMatrixRow = z.infer<typeof WideMatrixRowSchema>;
export type WideMatrixStep = z.infer<typeof WideMatrixStepSchema>;
export type WideMatrixEnumGroup = z.infer<typeof WideMatrixEnumGroupSchema>;
export type WideMatrixLinkage = z.infer<typeof WideMatrixLinkageSchema>;
export type WideMatrixGovernance = z.infer<typeof WideMatrixGovernanceSchema>;

export type FlowAtlasSpec = z.infer<typeof FlowAtlasSpecSchema>;
export type FlowAtlasLogicalSpec = z.infer<typeof FlowAtlasLogicalSpecSchema>;
export type FlowAtlasLogicalLane = z.infer<typeof FlowAtlasLogicalLaneSchema>;
export type FlowAtlasLogicalNode = z.infer<typeof FlowAtlasLogicalNodeSchema>;
export type FlowAtlasNode = z.infer<typeof FlowAtlasNodeSchema>;
export type FlowAtlasEdge = z.infer<typeof FlowAtlasEdgeSchema>;
export type FlowAtlasConcept = z.infer<typeof FlowAtlasConceptSchema>;
export type FlowAtlasService = z.infer<typeof FlowAtlasServiceSchema>;
export type FlowAtlasLane = z.infer<typeof FlowAtlasLaneSchema>;
export type FlowAtlasSpineItem = z.infer<typeof FlowAtlasSpineItemSchema>;
export type FlowAtlasConfigEntry = z.infer<typeof FlowAtlasConfigEntrySchema>;
export type FlowAtlasLogicExplainer = z.infer<typeof FlowAtlasLogicExplainerSchema>;
export type FlowStep = z.infer<typeof FlowStepSchema>;
export type FlowStepUse = z.infer<typeof FlowStepUseSchema>;
export type EntityStorageLocation = z.infer<typeof EntityStorageLocationSchema>;

// ---------------------------------------------------------------------------
// Free Canvas Module Entity payload schema (category === "canvas")
// Unified recursive model: each canvas item is an independent business module
// entity that carries structured business logic and an optional freeform
// canvas referencing or nesting other modules, Mirror registries, or Wiki docs.
// ---------------------------------------------------------------------------

export const CanvasModuleKindSchema = z.enum([
  "project",
  "domain",
  "capability",
  "service",
  "process",
  "rule",
  "data",
  "external",
]);
export type CanvasModuleKind = z.infer<typeof CanvasModuleKindSchema>;

export const CanvasToneSchema = z.enum([
  "indigo",
  "violet",
  "sky",
  "teal",
  "emerald",
  "amber",
  "orange",
  "rose",
  "slate",
]);
export type CanvasTone = z.infer<typeof CanvasToneSchema>;

export const CanvasEdgeKindSchema = z.enum([
  "flow",
  "sync",
  "async",
  "data",
  "control",
  "fallback",
]);
export type CanvasEdgeKind = z.infer<typeof CanvasEdgeKindSchema>;

export const CanvasPortSideSchema = z.enum(["auto", "top", "right", "bottom", "left"]);
export type CanvasPortSide = z.infer<typeof CanvasPortSideSchema>;

export const CanvasBusinessRuleSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  condition: z.string().optional(),
  action: z.string().default(""),
  tag: z.string().optional(),
  severity: z.enum(["normal", "key", "edge", "guard"]).optional(),
});
export type CanvasBusinessRule = z.infer<typeof CanvasBusinessRuleSchema>;

export const CanvasModuleLogicSchema = z.object({
  summary: z.string().optional(),
  triggers: z.array(z.string()).optional(),
  inputs: z.string().optional(),
  outputs: z.string().optional(),
  rules: z.array(CanvasBusinessRuleSchema).optional(),
  steps: z.array(FlowStepSchema).optional(),
  pseudocode: z.string().optional(),
  notes: z.array(z.string()).optional(),
});
export type CanvasModuleLogic = z.infer<typeof CanvasModuleLogicSchema>;

export const CanvasGroupSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  subtitle: z.string().optional(),
  tone: CanvasToneSchema.optional(),
  x: z.number(),
  y: z.number(),
  w: z.number().min(120).max(8000),
  h: z.number().min(80).max(6000),
});
export type CanvasGroup = z.infer<typeof CanvasGroupSchema>;

export const CanvasLogicalGroupSchema = CanvasGroupSchema.extend({
  x: z.number().optional(),
  y: z.number().optional(),
  w: z.number().min(120).max(8000).optional(),
  h: z.number().min(80).max(6000).optional(),
});
export type CanvasLogicalGroup = z.infer<typeof CanvasLogicalGroupSchema>;

export const CanvasNodeTypeSchema = z.enum(["module", "mirror_item", "wiki_document", "note"]);
export type CanvasNodeType = z.infer<typeof CanvasNodeTypeSchema>;

export const CanvasDisplayModeSchema = z.enum(["card", "nested"]);
export type CanvasDisplayMode = z.infer<typeof CanvasDisplayModeSchema>;

export const CanvasNodeVariantSchema = z.enum(["pill", "card", "panel", "note"]);
export type CanvasNodeVariant = z.infer<typeof CanvasNodeVariantSchema>;

export const CanvasLayoutModeSchema = z.enum(["hybrid", "mindmap", "free"]);
export type CanvasLayoutMode = z.infer<typeof CanvasLayoutModeSchema>;

export const CanvasNodeSchema = z.object({
  id: z.string().min(1),
  nodeType: CanvasNodeTypeSchema.default("module"),
  targetId: z.string().optional(),
  targetCategory: z.string().optional(),
  targetSlug: z.string().optional(),
  displayMode: CanvasDisplayModeSchema.optional(),
  variant: CanvasNodeVariantSchema.optional(),
  defaultCollapsed: z.boolean().optional(),
  x: z.number(),
  y: z.number(),
  w: z.number().min(96).max(4000),
  h: z.number().min(32).max(3000),
  parentGroupId: z.string().optional(),
  attachedToNodeId: z.string().optional(),
  roleLabel: z.string().optional(),
  localNote: z.string().optional(),
  title: z.string().optional(),
  body: z.string().optional(),
  tone: CanvasToneSchema.optional(),
});
export type CanvasNode = z.infer<typeof CanvasNodeSchema>;

export const CanvasLogicalNodeSchema = CanvasNodeSchema.extend({
  x: z.number().optional(),
  y: z.number().optional(),
  w: z.number().min(96).max(4000).optional(),
  h: z.number().min(32).max(3000).optional(),
});
export type CanvasLogicalNode = z.infer<typeof CanvasLogicalNodeSchema>;

export const CanvasEdgeSchema = z.object({
  id: z.string().min(1),
  from: z.string().min(1),
  to: z.string().min(1),
  fromPort: CanvasPortSideSchema.optional(),
  toPort: CanvasPortSideSchema.optional(),
  label: z.string().optional(),
  edgeKind: CanvasEdgeKindSchema.optional(),
  dashed: z.boolean().optional(),
  bidirectional: z.boolean().optional(),
  condition: z.string().optional(),
  plain: z.string().optional(),
  desc: z.string().optional(),
  dataContract: z.string().optional(),
  steps: z.array(FlowStepSchema).optional(),
});
export type CanvasEdge = z.infer<typeof CanvasEdgeSchema>;

export const CanvasBodySchema = z.object({
  gridSize: z.number().int().min(4).max(48).default(12),
  defaultExpandDepth: z.number().int().min(1).max(3).default(1),
  layoutMode: CanvasLayoutModeSchema.optional(),
  groups: z.array(CanvasGroupSchema).default([]),
  nodes: z.array(CanvasNodeSchema).default([]),
  edges: z.array(CanvasEdgeSchema).default([]),
});
export type CanvasBody = z.infer<typeof CanvasBodySchema>;

export const CanvasLogicalBodySchema = z.object({
  gridSize: z.number().int().min(4).max(48).default(12),
  defaultExpandDepth: z.number().int().min(1).max(3).default(1),
  layoutMode: CanvasLayoutModeSchema.optional(),
  groups: z.array(CanvasLogicalGroupSchema).default([]),
  nodes: z.array(CanvasLogicalNodeSchema).default([]),
  edges: z.array(CanvasEdgeSchema).default([]),
});
export type CanvasLogicalBody = z.infer<typeof CanvasLogicalBodySchema>;

export const CanvasModulePayloadSchema = z.object({
  moduleKind: CanvasModuleKindSchema.default("capability"),
  tone: CanvasToneSchema.optional(),
  icon: z.string().optional(),
  owner: z.string().optional(),
  metrics: z.record(z.string(), z.string()).optional(),
  logic: CanvasModuleLogicSchema.optional(),
  canvas: CanvasBodySchema.optional(),
});
export type CanvasModulePayload = z.infer<typeof CanvasModulePayloadSchema>;

export const CanvasModuleLogicalPayloadSchema = CanvasModulePayloadSchema.extend({
  canvas: CanvasLogicalBodySchema.optional(),
});
export type CanvasModuleLogicalPayload = z.infer<typeof CanvasModuleLogicalPayloadSchema>;

// ---------------------------------------------------------------------------
// Per-category structured payload schemas (8 converged mirror dimensions)
// 1 Free Canvas dimension (canvas) + 2 Atlas dimensions + 5 Spec Registry dimensions
// ---------------------------------------------------------------------------

export const AtlasPayloadSchema = z.object({
  spec: FlowAtlasSpecSchema,
});

export const ArchitecturePayloadSchema = AtlasPayloadSchema;
export const FlowsPayloadSchema = AtlasPayloadSchema;

export const EntityFieldSchema = z.object({
  name: z.string(),
  type: z.string().default("string"),
  required: z.boolean().optional(),
  desc: z.string().default(""),
  enumRef: z.string().optional(),
  alias: z.string().optional(),
});

export const EntitiesPayloadSchema = z.object({
  kind: z.enum(["domain", "proto", "table", "struct", "dto"]).default("domain"),
  primaryKey: z.string().optional(),
  lifecycle: z.string().optional(),
  schemaCode: z.string().optional(),
  storage: z.array(EntityStorageLocationSchema).default([]),
  fields: z.array(EntityFieldSchema).default([]),
});

export const EnumValueRowSchema = z.object({
  value: z.string(),
  name: z.string().default(""),
  desc: z.string().default(""),
  status: z.enum(["active", "deprecated", "unused"]).default("active"),
});

export const EnumsPayloadSchema = z.object({
  valueType: z.enum(["int", "string"]).default("int"),
  values: z.array(EnumValueRowSchema).default([]),
  collisionNotes: z.string().optional(),
});

export const ConfigsPayloadSchema = z.object({
  format: z.enum(["json", "yaml", "text", "sql", "tsv", "properties"]).default("json"),
  location: z.string().default(""),
  ttl: z.string().optional(),
  effectiveTiming: z.string().optional(),
  content: z.string().default(""),
  note: z.string().optional(),
  emptyReason: z.string().optional(),
});

export const DataPayloadSchema = z.object({
  dataKind: z
    .enum(["table_schema", "lineage", "sample", "matrix", "dict"])
    .default("table_schema"),
  storage: z.string().optional(),
  columns: z
    .array(
      z.object({
        name: z.string(),
        type: z.string().default(""),
        desc: z.string().default(""),
      }),
    )
    .optional(),
  lineageRows: z
    .array(
      z.object({
        field: z.string(),
        upstream: z.string().default(""),
        transform: z.string().default(""),
        downstream: z.string().default(""),
        closedLoop: z.boolean().optional(),
        note: z.string().optional(),
      }),
    )
    .optional(),
  sampleContent: z.string().optional(),
  sampleFormat: z.enum(["json", "yaml", "text", "sql", "tsv"]).optional(),
  matrixHeaders: z.array(z.string()).optional(),
  matrixRows: z.array(z.array(z.string())).optional(),
  note: z.string().optional(),
});

export const InterfacesPayloadSchema = z.object({
  protocol: z.enum(["http", "grpc", "openrtb", "mq", "rpc", "other"]).default("http"),
  methodOrTopic: z.string().optional(),
  endpoint: z.string().optional(),
  caller: z.string().optional(),
  callee: z.string().optional(),
  requestSchema: z.string().optional(),
  responseSchema: z.string().optional(),
  errorCodes: z
    .array(
      z.object({
        code: z.string(),
        desc: z.string().default(""),
      }),
    )
    .optional(),
});

export type AtlasPayload = z.infer<typeof AtlasPayloadSchema>;
export type ArchitecturePayload = AtlasPayload;
export type FlowsPayload = AtlasPayload;
export type EntitiesPayload = z.infer<typeof EntitiesPayloadSchema>;
export type EnumsPayload = z.infer<typeof EnumsPayloadSchema>;
export type ConfigsPayload = z.infer<typeof ConfigsPayloadSchema>;
export type DataPayload = z.infer<typeof DataPayloadSchema>;
export type InterfacesPayload = z.infer<typeof InterfacesPayloadSchema>;

export type MirrorPayload =
  | CanvasModulePayload
  | AtlasPayload
  | EntitiesPayload
  | EnumsPayload
  | ConfigsPayload
  | DataPayload
  | InterfacesPayload;

const PAYLOAD_SCHEMAS: Record<MirrorCategory, z.ZodTypeAny> = {
  canvas: CanvasModulePayloadSchema,
  architecture: ArchitecturePayloadSchema,
  flows: FlowsPayloadSchema,
  entities: EntitiesPayloadSchema,
  enums: EnumsPayloadSchema,
  configs: ConfigsPayloadSchema,
  data: DataPayloadSchema,
  interfaces: InterfacesPayloadSchema,
};

export function validateMirrorPayload(
  category: MirrorCategory,
  raw: unknown,
): Record<string, unknown> {
  const schema = PAYLOAD_SCHEMAS[category];
  const parsed = schema.safeParse(raw ?? {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = issue?.path?.length ? issue.path.join(".") : "payload";
    throw new Error(`invalid ${category} payload at ${path}: ${issue?.message ?? "validation failed"}`);
  }
  return parsed.data as Record<string, unknown>;
}
