import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  MAX_CANVAS_EDGES,
  MAX_CANVAS_GROUPS,
  MAX_CANVAS_NODES,
} from "./canvas_validator.js";
import {
  CanvasBodySchema,
  CanvasBusinessRuleSchema,
  CanvasDisplayModeSchema,
  CanvasEdgeKindSchema,
  CanvasEdgeSchema,
  CanvasGroupSchema,
  CanvasLayoutModeSchema,
  CanvasModuleKindSchema,
  CanvasModuleLogicSchema,
  CanvasModulePayloadSchema,
  CanvasNodeSchema,
  CanvasNodeTypeSchema,
  CanvasNodeVariantSchema,
  CanvasPortSideSchema,
  CanvasToneSchema,
} from "./payload_schema.js";

export interface CanvasSchemaDocRequirement {
  section: string;
  tokens: string[];
}

export function collectCanvasSchemaRequirements(): CanvasSchemaDocRequirement[] {
  return [
    { section: "CanvasModulePayload", tokens: Object.keys(CanvasModulePayloadSchema.shape) },
    { section: "CanvasModuleKind enum", tokens: [...CanvasModuleKindSchema.options] },
    { section: "CanvasTone enum", tokens: [...CanvasToneSchema.options] },
    { section: "CanvasModuleLogic", tokens: Object.keys(CanvasModuleLogicSchema.shape) },
    { section: "CanvasBusinessRule", tokens: Object.keys(CanvasBusinessRuleSchema.shape) },
    { section: "CanvasBody", tokens: Object.keys(CanvasBodySchema.shape) },
    { section: "CanvasLayoutMode enum", tokens: [...CanvasLayoutModeSchema.options] },
    { section: "CanvasGroup", tokens: Object.keys(CanvasGroupSchema.shape) },
    { section: "CanvasNode", tokens: Object.keys(CanvasNodeSchema.shape) },
    { section: "CanvasNodeType enum", tokens: [...CanvasNodeTypeSchema.options] },
    { section: "CanvasDisplayMode enum", tokens: [...CanvasDisplayModeSchema.options] },
    { section: "CanvasNodeVariant enum", tokens: [...CanvasNodeVariantSchema.options] },
    { section: "CanvasEdge", tokens: Object.keys(CanvasEdgeSchema.shape) },
    { section: "CanvasEdgeKind enum", tokens: [...CanvasEdgeKindSchema.options] },
    { section: "CanvasPortSide enum", tokens: [...CanvasPortSideSchema.options] },
    {
      section: "Validator limits & constraints",
      tokens: [
        String(MAX_CANVAS_NODES),
        String(MAX_CANVAS_EDGES),
        String(MAX_CANVAS_GROUPS),
        "CANVAS_NESTING_CYCLE",
        "CANVAS_SELF_REFERENCE",
        "resolve=1&depth=",
        "drilldown",
      ],
    },
  ];
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function docMentionsToken(docContent: string, token: string): boolean {
  if (/^[A-Za-z0-9_]+$/.test(token)) {
    return new RegExp(`(^|[^A-Za-z0-9_])${escapeRegExp(token)}([^A-Za-z0-9_]|$)`, "m").test(docContent);
  }
  return docContent.includes(token);
}

export function findMissingCanvasSkillTokens(
  docContent: string,
  docPath: string,
): Array<{ section: string; token: string; docPath: string }> {
  const missing: Array<{ section: string; token: string; docPath: string }> = [];
  for (const req of collectCanvasSchemaRequirements()) {
    for (const token of req.tokens) {
      if (!docMentionsToken(docContent, token)) {
        missing.push({ section: req.section, token, docPath });
      }
    }
  }
  return missing;
}

export function assertCanvasSkillCoversSchema(docContent: string, docPath: string): void {
  const missing = findMissingCanvasSkillTokens(docContent, docPath);
  if (missing.length > 0) {
    const details = missing
      .map((item) => `missing field/constraint "${item.token}" (${item.section}) in ${item.docPath}`)
      .join("\n");
    throw new Error(`Canvas skill documentation drift detected:\n${details}`);
  }
}

describe("Canvas payload schema <-> skills/llmwiki-canvas-atlas consistency (#284)", () => {
  const skillDocs = [
    "skills/llmwiki-canvas-atlas/SKILL.md",
    "skills/llmwiki-canvas-atlas/SKILL.zh.md",
  ];

  for (const relDocPath of skillDocs) {
    it(`covers all public Canvas schema fields, enums, and validator constraints in ${relDocPath}`, () => {
      const absPath = path.resolve(process.cwd(), relDocPath);
      const content = readFileSync(absPath, "utf8");
      assertCanvasSkillCoversSchema(content, relDocPath);
    });
  }

  it("fails with missing field name and doc path when a required public Canvas field is omitted", () => {
    const relDocPath = "skills/llmwiki-canvas-atlas/SKILL.md";
    const original = readFileSync(path.resolve(process.cwd(), relDocPath), "utf8");

    for (const probeField of ["defaultCollapsed", "attachedToNodeId", "localNote", "dataContract", "variant"]) {
      const stripped = original.replaceAll(probeField, "REMOVED_FIELD");
      expect(() => assertCanvasSkillCoversSchema(stripped, relDocPath)).toThrowError(
        new RegExp(`${probeField}.*${escapeRegExp(relDocPath)}`),
      );
    }
  });
});
