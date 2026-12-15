import {
  computeRulesHash,
  loadWorkspaceRules,
  RULES_SCAFFOLD_MD,
  type WorkspaceRulesBundle,
} from "../ingest/prompts.js";
import type { Store } from "../store/interfaces.js";
import {
  DEFAULT_ARCHIVE_DEFAULT_SYNC_POLICY,
  DEFAULT_INGEST_REVIEW_MODE,
  DEFAULT_SPACE_ID,
  type ArchiveDefaultSyncPolicy,
  type DocLanguage,
  type IngestReviewMode,
  type MirrorFolderWithCounts,
  type Space,
} from "../store/types.js";
import { isMirrorAtlasCategory } from "../mirror/categories.js";
import {
  MAX_GLOBAL_RULES_LEN,
  MAX_SPACE_PURPOSE_LEN,
  MAX_SPACE_RULES_LEN,
  RULE_LIMITS,
  resolveEffectiveSpacePolicies,
  systemContractSummaryMarkdown,
  type EffectiveSpacePolicies,
} from "./system_contract.js";

export { MAX_GLOBAL_RULES_LEN, MAX_SPACE_PURPOSE_LEN, MAX_SPACE_RULES_LEN, RULE_LIMITS };
/** Backward-compatible alias for max `rules` / `global_rules` length. */
export const MAX_SPACE_RULE_TEXT_LEN = MAX_SPACE_RULES_LEN;

export interface SpaceWritePoliciesView {
  effective_doc_language: DocLanguage;
  doc_language: "" | DocLanguage;
  structure_policy_mode: string;
  open_auto_folder_domains: string[] | null;
  effective_open_auto_folder_domains: string[] | "*";
  ingest_review_mode: "" | IngestReviewMode;
  effective_ingest_review_mode: IngestReviewMode;
  archive_default_sync_policy: ArchiveDefaultSyncPolicy;
  mirror_enabled: boolean;
  redaction_terms_count: number;
}

export interface SpaceMirrorFolderSummary {
  path: string;
  display_name: string;
  description: string;
  categories: string[];
}

export interface SpaceRulesView {
  space_id: string;
  space_name: string;
  description: string;
  system_contract_summary: string;
  rule_limits: typeof RULE_LIMITS;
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
  mirror_folders?: SpaceMirrorFolderSummary[];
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

export function maxLengthForRuleField(field: "purpose" | "rules" | "global_rules"): number {
  if (field === "purpose") return MAX_SPACE_PURPOSE_LEN;
  if (field === "global_rules") return MAX_GLOBAL_RULES_LEN;
  return MAX_SPACE_RULES_LEN;
}

export function validateSpaceRuleText(
  field: "purpose" | "rules" | "global_rules",
  value: string,
): void {
  const limit = maxLengthForRuleField(field);
  if ([...value].length > limit) {
    throw new Error(`${field} exceeds maximum length of ${limit} characters`);
  }
}

export function formatSpaceRulesMarkdown(view: Omit<SpaceRulesView, "rendered_markdown">): string {
  const lines: string[] = [];
  const label = view.space_name ? `${view.space_name} (\`${view.space_id}\`)` : `\`${view.space_id}\``;
  lines.push(`# 空间规则（Space Rules）：${label}`);
  lines.push("");
  lines.push(
    "> **写入前必读（Mandatory Before Writing）**：在向本空间新建、修改、移动、归档、摄取页面/目录或维护蓝图前，必须先阅读并严格遵循以下系统内置规范、生效写入策略、全局规则与空间设置。",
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
  const effectiveOpen = view.write_policies.effective_open_auto_folder_domains;
  const openLabel =
    effectiveOpen === "*"
      ? "`*`（允许自动建目录）"
      : effectiveOpen.length > 0
        ? effectiveOpen.join(", ")
        : "（无，新目录需经自动评审放行）";
  lines.push(`- **允许自动建目录的顶层域（\`effective_open_auto_folder_domains\`）**：${openLabel}`);
  lines.push(
    `- **自动摄入审阅模式（\`effective_ingest_review_mode\`）**：\`${view.write_policies.effective_ingest_review_mode}\`${view.write_policies.ingest_review_mode ? "（空间覆盖）" : "（继承全局）"}`,
  );
  lines.push(
    `- **档案默认同步策略（\`archive_default_sync_policy\`）**：\`${view.write_policies.archive_default_sync_policy}\``,
  );
  lines.push(
    `- **蓝图（Mirror）**：${view.write_policies.mirror_enabled ? "已开启" : "未开启（写操作已禁止）"}`,
  );
  if (view.write_policies.redaction_terms_count > 0) {
    lines.push(
      `- **敏感词脱敏表**：已配置 ${view.write_policies.redaction_terms_count} 项（跨空间提炼与通知自动脱敏，空间内 lint 检查告警）`,
    );
  }

  if (view.system_contract_summary.trim()) {
    lines.push("");
    lines.push("## 系统内置规范（L0，所有空间默认生效，无需重复配置）");
    lines.push("");
    lines.push(view.system_contract_summary.trim());
  }

  if (view.global_rules.trim()) {
    lines.push("");
    lines.push("## 全局通用规则（L1，所有空间共同遵守）");
    lines.push("");
    lines.push(view.global_rules.trim());
  }

  if (view.purpose.trim()) {
    lines.push("");
    lines.push("## 空间定位与收录边界（L2 Purpose）");
    lines.push("");
    lines.push(view.purpose.trim());
  }

  if (view.rules.trim()) {
    lines.push("");
    lines.push("## 空间专属规则（L2 差异与补充）");
    lines.push("");
    lines.push(view.rules.trim());
  }

  if (view.rules_supplement.trim()) {
    lines.push("");
    lines.push("## 历史补充规则（已弃用，兼容读取）");
    lines.push("");
    lines.push(view.rules_supplement.trim());
  }

  if (!view.has_rules) {
    lines.push("");
    lines.push("## 空间专属规则（L2 差异与补充）");
    lines.push("");
    lines.push(
      view.has_global_rules
        ? "该空间暂未配置专属空间规则；请遵循上述系统内置规范、全局通用规则与生效写入策略。"
        : "该空间暂未配置专属空间规则；请遵循上述系统内置规范与生效写入策略。",
    );
  }

  if (view.write_policies.mirror_enabled && view.mirror_folders && view.mirror_folders.length > 0) {
    lines.push("");
    lines.push("## 蓝图已有字典目录（Mirror Registry Folders）");
    lines.push("");
    lines.push(
      "向 `entities` / `enums` / `configs` / `data` / `interfaces` 写条目或 `import-spec` 拆解资产时，优先复用以下已注册 `folder_path`（缺目录时先调 `POST /api/v1/mirror/folders` 或 MCP `mirror_folder` 补建并填写中文 `display_name` 与边界 `description`）：",
    );
    lines.push("");
    for (const mf of view.mirror_folders) {
      const dn = mf.display_name ? `（${mf.display_name}）` : "";
      const cats = mf.categories.length > 0 ? ` [${mf.categories.join("/")}]` : "";
      const desc = mf.description ? `：${mf.description}` : "";
      lines.push(`- \`${mf.path}\`${dn}${cats}${desc}`);
    }
  }

  return `${lines.join("\n")}\n`;
}

function summarizeMirrorFolders(folders: MirrorFolderWithCounts[]): SpaceMirrorFolderSummary[] {
  const byPath = new Map<string, SpaceMirrorFolderSummary>();
  for (const f of folders) {
    if (isMirrorAtlasCategory(f.category)) continue;
    const key = f.path.trim();
    if (!key) continue;
    const existing = byPath.get(key);
    if (!existing) {
      byPath.set(key, {
        path: key,
        display_name: f.display_name.trim(),
        description: f.description.trim(),
        categories: [f.category],
      });
    } else {
      if (!existing.display_name && f.display_name.trim()) existing.display_name = f.display_name.trim();
      if (!existing.description && f.description.trim()) existing.description = f.description.trim();
      if (!existing.categories.includes(f.category)) existing.categories.push(f.category);
    }
  }
  return [...byPath.values()];
}

export async function loadSpaceRulesView(
  db: Partial<Pick<Store, "spaceId" | "forSpace" | "getConfig" | "getSpace" | "listMirrorFolders">> | null | undefined,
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

  const [{ space, policies }, bundle] = await Promise.all([
    resolveEffectiveSpacePolicies(scopedLike, spaceId),
    loadWorkspaceRules(scopedLike),
  ]);

  let mirrorFolders: SpaceMirrorFolderSummary[] | undefined;
  const folderDb =
    db && typeof db.forSpace === "function" && db.spaceId !== spaceId ? db.forSpace(spaceId) : db;
  if (policies.mirror_enabled && typeof folderDb?.listMirrorFolders === "function") {
    const rawFolders = await folderDb.listMirrorFolders().catch(() => [] as MirrorFolderWithCounts[]);
    const summarized = summarizeMirrorFolders(rawFolders);
    if (summarized.length > 0) {
      mirrorFolders = summarized;
    }
  }

  return buildSpaceRulesViewFromPolicies(spaceId, space, bundle, policies, mirrorFolders);
}

export function buildSpaceRulesViewFromPolicies(
  spaceId: string,
  space: Space | null,
  bundle: WorkspaceRulesBundle,
  policies: EffectiveSpacePolicies,
  mirrorFolders?: SpaceMirrorFolderSummary[],
): SpaceRulesView {
  const globalRules = (bundle.globalRules ?? "").trim();
  const purpose = bundle.purpose.trim();
  const rules = bundle.rules.trim();
  const supplement = bundle.supplement.trim();
  const flags = computeSpaceRuleFlags({ purpose, rules, rules_supplement: supplement });
  const mirrorKey = mirrorFolders?.map((f) => `${f.path}:${f.categories.join(",")}`).join(";") ?? "";
  const policyKey = `${policies.structure_policy_mode}|${policies.effective_ingest_review_mode}|${policies.mirror_enabled ? "1" : "0"}|${mirrorKey}`;
  const rulesHash = computeRulesHash(
    { globalRules, purpose, rules, supplement },
    "",
    policies.effective_doc_language,
    policyKey,
  );
  const systemSummary = systemContractSummaryMarkdown(policies.effective_doc_language, policies);
  const base: Omit<SpaceRulesView, "rendered_markdown"> = {
    space_id: space?.id ?? spaceId,
    space_name: space?.name ?? spaceId,
    description: space?.description ?? "",
    system_contract_summary: systemSummary,
    rule_limits: RULE_LIMITS,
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
      effective_doc_language: policies.effective_doc_language,
      doc_language: policies.doc_language,
      structure_policy_mode: policies.structure_policy_mode,
      open_auto_folder_domains: policies.open_auto_folder_domains,
      effective_open_auto_folder_domains: policies.effective_open_auto_folder_domains,
      ingest_review_mode: policies.ingest_review_mode,
      effective_ingest_review_mode: policies.effective_ingest_review_mode,
      archive_default_sync_policy: policies.archive_default_sync_policy,
      mirror_enabled: policies.mirror_enabled,
      redaction_terms_count: policies.redaction_terms_count,
    },
    ...(mirrorFolders ? { mirror_folders: mirrorFolders } : {}),
  };
  return {
    ...base,
    rendered_markdown: formatSpaceRulesMarkdown(base),
  };
}

/** Backward-compatible builder for callers/tests passing explicit resolved fields. */
export function buildSpaceRulesView(
  spaceId: string,
  space: Space | null,
  bundle: WorkspaceRulesBundle,
  resolved: {
    effectiveDocLang: DocLanguage;
    ownDocLang: "" | DocLanguage;
    effectiveStructureMode: string;
    effectiveArchiveSyncPolicy?: ArchiveDefaultSyncPolicy;
    effectiveIngestReviewMode?: IngestReviewMode;
    effectiveOpenAutoFolderDomains?: string[] | "*";
  },
): SpaceRulesView {
  const structureMode = (space?.structure_policy_mode?.trim() || resolved.effectiveStructureMode || "report") as EffectiveSpacePolicies["structure_policy_mode"];
  const effectiveOpen =
    resolved.effectiveOpenAutoFolderDomains ??
    (space?.open_auto_folder_domains !== null && space?.open_auto_folder_domains !== undefined
      ? space.open_auto_folder_domains
      : structureMode === "enforce"
        ? []
        : "*");
  const rawOwnReview = (space?.ingest_review_mode ?? "").trim().toLowerCase();
  const normalizedOwnReview: "" | "skip" | "auto" =
    rawOwnReview === "skip" ? "skip" : rawOwnReview === "auto" || rawOwnReview === "manual" ? "auto" : "";
  const policies: EffectiveSpacePolicies = {
    space_id: space?.id ?? spaceId,
    effective_doc_language: resolved.effectiveDocLang,
    doc_language: resolved.ownDocLang,
    structure_policy_mode: structureMode,
    structure_policy_mode_own: (space?.structure_policy_mode ?? "") as EffectiveSpacePolicies["structure_policy_mode_own"],
    open_auto_folder_domains: space?.open_auto_folder_domains ?? null,
    effective_open_auto_folder_domains: effectiveOpen,
    ingest_review_mode: normalizedOwnReview,
    effective_ingest_review_mode:
      normalizedOwnReview || resolved.effectiveIngestReviewMode || DEFAULT_INGEST_REVIEW_MODE,
    archive_default_sync_policy:
      space?.archive_default_sync_policy ||
      resolved.effectiveArchiveSyncPolicy ||
      DEFAULT_ARCHIVE_DEFAULT_SYNC_POLICY,
    archive_default_sync_policy_own: space?.archive_default_sync_policy ?? "",
    mirror_enabled: Boolean(space?.mirror_enabled),
    redaction_terms_count: space?.redaction_terms?.length ?? 0,
  };
  return buildSpaceRulesViewFromPolicies(spaceId, space, bundle, policies);
}
