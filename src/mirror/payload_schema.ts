import { z } from "zod";
import type { MirrorCategory } from "./categories.js";

// ---------------------------------------------------------------------------
// Shared sub-schemas (Flow steps, samples, myths, Flow Atlas spec)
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

export const FlowStepObjectSchema = z.object({
  text: z.string(),
  depth: z.number().int().min(0).max(3).optional(),
  tag: z.string().optional(),
  sample: FlowStepSampleSchema.optional(),
});

export const FlowStepSchema = z.union([z.string(), FlowStepObjectSchema]);

export const MythItemSchema = z.object({
  no: z.string(),
  yes: z.string(),
  detail: z.string().optional(),
});

// ---------------------------------------------------------------------------
// Flow Atlas Spec schema (compatible with flow-atlas spec-schema.md + twin refs)
// ---------------------------------------------------------------------------

export const FlowAtlasMetaSchema = z.object({
  title: z.string().default(""),
  subtitle: z.string().optional(),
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
  lane: z.string().default(""),
  x: z.number(),
  y: z.number(),
  w: z.number().positive(),
  h: z.number().positive(),
  container: z.boolean().optional(),
  milestone: z.boolean().optional(),
  plain: z.string().optional(),
  source: z.string().optional(),
  desc: z.string().optional(),
  inputs: z.string().optional(),
  outputs: z.string().optional(),
  configRef: z.string().optional(),
  configRefs: z.array(z.string()).optional(),
  quickConfigs: z.array(z.string()).optional(),
  quickEnums: z.array(z.string()).optional(),
  flow: z.array(FlowStepSchema).optional(),
  pseudocode: z.string().optional(),
  details: z.array(z.string()).optional(),
  code: z.string().optional(),
  // Mirror digital-twin extensions
  refItemId: z.string().optional(),
  refCategory: z.string().optional(),
  refSlug: z.string().optional(),
  drillDownFlowId: z.string().optional(),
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
  values: z.array(z.array(z.string())).optional(),
  fromTo: z.string().optional(),
  why: z.string().optional(),
  // Mirror digital-twin extensions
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
});

export type FlowAtlasSpec = z.infer<typeof FlowAtlasSpecSchema>;
export type FlowAtlasNode = z.infer<typeof FlowAtlasNodeSchema>;
export type FlowAtlasEdge = z.infer<typeof FlowAtlasEdgeSchema>;
export type FlowAtlasConcept = z.infer<typeof FlowAtlasConceptSchema>;
export type FlowAtlasService = z.infer<typeof FlowAtlasServiceSchema>;
export type FlowAtlasLane = z.infer<typeof FlowAtlasLaneSchema>;
export type FlowAtlasConfigEntry = z.infer<typeof FlowAtlasConfigEntrySchema>;
export type FlowAtlasLogicExplainer = z.infer<typeof FlowAtlasLogicExplainerSchema>;
export type FlowStep = z.infer<typeof FlowStepSchema>;

// ---------------------------------------------------------------------------
// Per-category structured payload schemas (9 fixed mirror dimensions)
// ---------------------------------------------------------------------------

export const ArchitecturePayloadSchema = z.object({
  kind: z
    .enum(["layer", "subdomain", "service", "module", "storage", "infra"])
    .default("service"),
  repo: z.string().optional(),
  language: z.string().optional(),
  owner: z.string().optional(),
  entrypoints: z.array(z.string()).default([]),
  responsibilities: z.array(z.string()).default([]),
  dependencies: z
    .array(
      z.object({
        targetRef: z.string().optional(),
        name: z.string(),
        protocol: z.string().optional(),
        desc: z.string().optional(),
      }),
    )
    .default([]),
  deployInfo: z.string().optional(),
});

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
  fields: z.array(EntityFieldSchema).default([]),
});

export const IdentifiersPayloadSchema = z.object({
  kind: z.enum(["id", "key", "term"]).default("id"),
  format: z.string().optional(),
  example: z.string().optional(),
  scope: z.string().optional(),
  generationRule: z.string().optional(),
  mappingNotes: z.string().optional(),
  confusionWarnings: z.array(z.string()).default([]),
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

export const RulesPayloadSchema = z.object({
  ruleKind: z
    .enum(["business", "algorithm", "transform", "formula", "filter"])
    .default("business"),
  fromTo: z.string().optional(),
  why: z.string().optional(),
  formula: z.string().optional(),
  steps: z.array(FlowStepSchema).optional(),
  pseudocode: z.string().optional(),
  myths: z.array(MythItemSchema).optional(),
});

export const FlowsPayloadSchema = z.object({
  spec: FlowAtlasSpecSchema.default({
    meta: { title: "", width: 1680, height: 720 },
    lanes: [],
    services: [],
    nodes: [],
    edges: [],
    concepts: [],
  }),
});

export type ArchitecturePayload = z.infer<typeof ArchitecturePayloadSchema>;
export type EntitiesPayload = z.infer<typeof EntitiesPayloadSchema>;
export type IdentifiersPayload = z.infer<typeof IdentifiersPayloadSchema>;
export type EnumsPayload = z.infer<typeof EnumsPayloadSchema>;
export type ConfigsPayload = z.infer<typeof ConfigsPayloadSchema>;
export type DataPayload = z.infer<typeof DataPayloadSchema>;
export type InterfacesPayload = z.infer<typeof InterfacesPayloadSchema>;
export type RulesPayload = z.infer<typeof RulesPayloadSchema>;
export type FlowsPayload = z.infer<typeof FlowsPayloadSchema>;

export type MirrorPayload =
  | ArchitecturePayload
  | EntitiesPayload
  | IdentifiersPayload
  | EnumsPayload
  | ConfigsPayload
  | DataPayload
  | InterfacesPayload
  | RulesPayload
  | FlowsPayload;

const PAYLOAD_SCHEMAS: Record<MirrorCategory, z.ZodTypeAny> = {
  architecture: ArchitecturePayloadSchema,
  entities: EntitiesPayloadSchema,
  identifiers: IdentifiersPayloadSchema,
  enums: EnumsPayloadSchema,
  configs: ConfigsPayloadSchema,
  data: DataPayloadSchema,
  interfaces: InterfacesPayloadSchema,
  rules: RulesPayloadSchema,
  flows: FlowsPayloadSchema,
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
