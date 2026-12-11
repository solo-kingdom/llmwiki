import { pageSchemaBlock } from "./system_contract.js";

export function templateGuidanceForGeneration(docLang: string): string {
  return pageSchemaBlock(docLang, { detailedTemplates: true });
}
