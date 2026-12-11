import {
  computeRulesHash,
  loadWorkspaceRules,
  RULES_SCAFFOLD_MD,
  type WorkspaceRulesBundle,
} from "../ingest/prompts.js";
import type { Store } from "../store/interfaces.js";
import { resolveSpaceArchiveSyncPolicy } from "../archive/sync_policy.js";
import {
  DEFAULT_ARCHIVE_DEFAULT_SYNC_POLICY,
  DEFAULT_INGEST_REVIEW_MODE,
  DEFAULT_SPACE_ID,
  type ArchiveDefaultSyncPolicy,
  type DocLanguage,
  type IngestReviewMode,
  type Space,
} from "../store/types.js";
import {
  DEFAULT_STRUCTURE_POLICY_MODE,
  resolveSpaceDocLanguage,
  resolveSpaceIngestPolicy,
} from "./placement_policy.js";

export const MAX_SPACE_RULE_TEXT_LEN = 20000;

export interface SpaceWritePoliciesView {
  effective_doc_language: DocLanguage;
  doc_language: "" | DocLanguage;
  structure_policy_mode: string;
  open_auto_folder_domains: string[] | null;
  ingest_review_mode: "" | IngestReviewMode;
  archive_default_sync_policy: ArchiveDefaultSyncPolicy;
  mirror_enabled: boolean;
  redaction_terms_count: number;
}

export interface SpaceRulesView {
  space_id: string;
  space_name: string;
  description: string;
  global_rules: string;
  has_global_rules: boolean;
  purpose: string;
  rules: string;
  rules_supplement: string;
  has_rules: boolean;
  is_custom_rules: boolean;
  rules_hash: string;
  updated_at: string;
  write_policies: SpaceWritePoliciesView;
  rendered_markdown: string;
}

export interface SpaceRuleFlags {
  has_rules: boolean;
  is_custom_rules: boolean;
}

export function computeSpaceRuleFlags(input: {
  purpose?: string | null;
  rules?: string | null;
  rules_supplement?: string | null;
}): SpaceRuleFlags {
  const purpose = (input.purpose ?? "").trim();
  const rules = (input.rules ?? "").trim();
  const supplement = (input.rules_supplement ?? "").trim();
  const scaffold = RULES_SCAFFOLD_MD.trim();
  const has_rules = Boolean(purpose || rules || supplement);
  const is_custom_rules = Boolean(purpose || supplement || (rules && rules !== scaffold));
  return { has_rules, is_custom_rules };
}

export function validateSpaceRuleText(
  field: "purpose" | "rules" | "global_rules",
  value: string,
): void {
  if ([...value].length > MAX_SPACE_RULE_TEXT_LEN) {
    throw new Error(`${field} exceeds maximum length of ${MAX_SPACE_RULE_TEXT_LEN} characters`);
  }
}

export function formatSpaceRulesMarkdown(view: Omit<SpaceRulesView, "rendered_markdown">): string {
  const lines: string[] = [];
  const label = view.space_name ? `${view.space_name} (\`${view.space_id}\`)` : `\`${view.space_id}\``;
  lines.push(`# 空间规则（Space Rules）：${label}`);
  lines.push("");
  lines.push(
    "> **写入前必读（Mandatory Before Writing）**：在向本空间新建、修改、移动、归档、摄取页面/目录或维护蓝图前，必须先阅读并严格遵循以下空间规则、研究目标与写入策略。",
  );
  if (view.description.trim()) {
    lines.push("");
    lines.push(`- **空间说明**：${view.description.trim()}`);
  }

  lines.push("");
  lines.push("## 生效写入策略（Effective Write Policies）");
  lines.push("");
  lines.push(
    `- **内容生成语言（\`effective_doc_language\`）**：\`${view.write_policies.effective_doc_language}\`${view.write_policies.doc_language ? "（空间覆盖）" : "（继承全局）"}`,
  );
  lines.push(
    `- **主题目录策略（\`structure_policy_mode\`）**：\`${view.write_policies.structure_policy_mode}\``,
  );
  if (view.write_policies.open_auto_folder_domains !== null) {
    const domains =
      view.write_policies.open_auto_folder_domains.length > 0
        ? view.write_policies.open_auto_folder_domains.join(", ")
        : "（无）";
    lines.push(`- **允许自动建目录的顶层域**：${domains}`);
  }
  if (view.write_policies.ingest_review_mode) {
    lines.push(`- **自动摄入审阅模式**：\`${view.write_policies.ingest_review_mode}\``);
  }
  lines.push(
    `- **档案默认同步策略**：\`${view.write_policies.archive_default_sync_policy}\``,
  );
  lines.push(`- **蓝图（Mirror）**：${view.write_policies.mirror_enabled ? "已开启" : "未开启"}`);
  if (view.write_policies.redaction_terms_count > 0) {
    lines.push(
      `- **自定义脱敏词表**：已配置 ${view.write_policies.redaction_terms_count} 项（严禁明文写入敏感信息）`,
    );
  }

  if (view.global_rules.trim()) {
    lines.push("");
    lines.push("## 全局通用规则（所有空间共同遵守）");
    lines.push("");
    lines.push(view.global_rules.trim());
  }

  if (view.purpose.trim()) {
    lines.push("");
    lines.push("## 研究目标与收录边界（Purpose）");
    lines.push("");
    lines.push(view.purpose.trim());
  }

  if (view.rules.trim()) {
    lines.push("");
    lines.push("## 空间规则（写入规则与文档组织规则）");
    lines.push("");
    lines.push(view.rules.trim());
  }

  if (view.rules_supplement.trim()) {
    lines.push("");
    lines.push("## 补充规则（Supplement）");
    lines.push("");
    lines.push(view.rules_supplement.trim());
  }

  if (!view.has_rules) {
    lines.push("");
    lines.push("## 空间规则（写入规则与文档组织规则）");
    lines.push("");
    lines.push(
      view.has_global_rules
        ? "该空间暂未配置专属空间规则；请遵循上述全局通用规则、LLM Wiki 默认写入规范与生效写入策略。"
        : "该空间暂未配置自定义空间规则；请遵循 LLM Wiki 默认写入规范与上述生效写入策略。",
    );
  }

  return `${lines.join("\n")}\n`;
}

export async function loadSpaceRulesView(
  db: Partial<Pick<Store, "spaceId" | "getConfig" | "getSpace">> | null | undefined,
  explicitSpaceId?: string,
): Promise<SpaceRulesView> {
  const spaceId = (explicitSpaceId ?? db?.spaceId ?? "").trim() || DEFAULT_SPACE_ID;
  const scopedLike = db
    ? {
        spaceId,
        getConfig: (key: string) =>
          typeof db.getConfig === "function" ? db.getConfig(key) : Promise.resolve(""),
        ...(typeof db.getSpace === "function" ? { getSpace: (id: string) => db.getSpace!(id) } : {}),
      }
    : null;

  const [space, bundle, lang, policy, archiveSync] = await Promise.all([
    scopedLike?.getSpace ? scopedLike.getSpace(spaceId).catch(() => null) : Promise.resolve(null),
    loadWorkspaceRules(scopedLike),
    resolveSpaceDocLanguage(scopedLike).catch(() => ({
      effective: "zh" as DocLanguage,
      own: "" as "" | DocLanguage,
      global: "zh" as DocLanguage,
    })),
    resolveSpaceIngestPolicy(scopedLike).catch(() => ({
      spaceId,
      structurePolicyMode: DEFAULT_STRUCTURE_POLICY_MODE,
      structurePolicyModeOwn: "" as const,
      globalStructurePolicyMode: DEFAULT_STRUCTURE_POLICY_MODE,
      openAutoFolderDomains: "*" as const,
      openAutoFolderDomainsOwn: null,
      ingestReviewMode: DEFAULT_INGEST_REVIEW_MODE,
      ingestReviewModeOwn: "" as const,
      globalIngestReviewMode: DEFAULT_INGEST_REVIEW_MODE,
    })),
    resolveSpaceArchiveSyncPolicy(scopedLike).catch(() => ({
      effective: DEFAULT_ARCHIVE_DEFAULT_SYNC_POLICY,
      own: "" as const,
      global: DEFAULT_ARCHIVE_DEFAULT_SYNC_POLICY,
    })),
  ]);

  return buildSpaceRulesView(spaceId, space, bundle, {
    effectiveDocLang: lang.effective,
    ownDocLang: lang.own,
    effectiveStructureMode: policy.structurePolicyMode,
    effectiveArchiveSyncPolicy: archiveSync.effective,
  });
}

export function buildSpaceRulesView(
  spaceId: string,
  space: Space | null,
  bundle: WorkspaceRulesBundle,
  resolved: {
    effectiveDocLang: DocLanguage;
    ownDocLang: "" | DocLanguage;
    effectiveStructureMode: string;
    effectiveArchiveSyncPolicy?: ArchiveDefaultSyncPolicy;
  },
): SpaceRulesView {
  const globalRules = (bundle.globalRules ?? "").trim();
  const purpose = bundle.purpose.trim();
  const rules = bundle.rules.trim();
  const supplement = bundle.supplement.trim();
  const flags = computeSpaceRuleFlags({ purpose, rules, rules_supplement: supplement });
  const rulesHash = computeRulesHash(
    { globalRules, purpose, rules, stepAppends: bundle.stepAppends, supplement },
    "",
    resolved.effectiveDocLang,
  );
  const base: Omit<SpaceRulesView, "rendered_markdown"> = {
    space_id: space?.id ?? spaceId,
    space_name: space?.name ?? spaceId,
    description: space?.description ?? "",
    global_rules: globalRules,
    has_global_rules: Boolean(globalRules),
    purpose,
    rules,
    rules_supplement: supplement,
    has_rules: flags.has_rules,
    is_custom_rules: flags.is_custom_rules,
    rules_hash: rulesHash,
    updated_at: space?.updated_at ?? "",
    write_policies: {
      effective_doc_language: resolved.effectiveDocLang,
      doc_language: resolved.ownDocLang,
      structure_policy_mode: space?.structure_policy_mode?.trim() || resolved.effectiveStructureMode,
      open_auto_folder_domains: space?.open_auto_folder_domains ?? null,
      ingest_review_mode: space?.ingest_review_mode ?? "",
      archive_default_sync_policy:
        space?.archive_default_sync_policy ||
        resolved.effectiveArchiveSyncPolicy ||
        DEFAULT_ARCHIVE_DEFAULT_SYNC_POLICY,
      mirror_enabled: Boolean(space?.mirror_enabled),
      redaction_terms_count: space?.redaction_terms?.length ?? 0,
    },
  };
  return {
    ...base,
    rendered_markdown: formatSpaceRulesMarkdown(base),
  };
}
