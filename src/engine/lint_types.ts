export const LINT_SEVERITY_ERROR = "error";
export const LINT_SEVERITY_WARNING = "warning";
export const LINT_SEVERITY_INFO = "info";

export const LINT_CODE_FRONTMATTER_INVALID = "frontmatter_invalid";
export const LINT_CODE_DEAD_LINK = "dead_link";
export const LINT_CODE_AMBIGUOUS_LINK = "ambiguous_link";
export const LINT_CODE_ORPHAN_PAGE = "orphan_page";
export const LINT_CODE_MISSING_FRONTMATTER = "missing_frontmatter";
export const LINT_CODE_TYPE_DIR_MISMATCH = "type_dir_mismatch";
export const LINT_CODE_MISPLACED_WIKI_PAGE = "misplaced_wiki_page";
export const LINT_CODE_DUPLICATE_PAGE = "duplicate_page";
export const LINT_CODE_ENTITY_CONCEPT_COUPLING = "entity_concept_coupling";
export const LINT_CODE_CONFIDENCE_INVALID = "confidence_invalid";
export const LINT_CODE_CONFIDENCE_MISSING = "confidence_missing";
export const LINT_CODE_VERIFICATION_MISSING = "verification_missing";
export const LINT_CODE_DATE_INVALID = "date_invalid";
export const LINT_CODE_ARCHIVE_METADATA_INVALID = "archive_metadata_invalid";
export const LINT_CODE_KIND_INVALID = "kind_invalid";
export const LINT_CODE_EXPERIENCE_STATUS_INVALID = "experience_status_invalid";
export const LINT_CODE_SOURCE_INVALID = "source_invalid";
export const LINT_CODE_SOURCES_MISSING = "sources_missing";
export const LINT_CODE_SOURCE_METADATA_MISSING = "source_metadata_missing";
export const LINT_CODE_DESCRIPTION_MISSING = "description_missing";
export const LINT_CODE_SYMPTOMS_MISSING = "symptoms_missing";
export const LINT_CODE_PATTERN_INSTANCES_INSUFFICIENT = "pattern_instances_insufficient";
export const LINT_CODE_ARCHIVED_REFERENCE = "archived_reference";
export const LINT_CODE_LEGACY_TYPE_ROOT = "legacy_type_root";
export const LINT_CODE_GLOBAL_DUPLICATE_PAGE = "global_duplicate_page";
export const LINT_CODE_FOLDER_METADATA_MISSING = "folder_metadata_missing";
export const LINT_CODE_FOLDER_FANOUT = "folder_fanout";
export const LINT_CODE_TOPIC_DEPTH_EXCEEDED = "topic_depth_exceeded";
export const LINT_CODE_FILENAME_NONCANONICAL = "filename_noncanonical";
export const LINT_CODE_TITLE_H1_MISMATCH = "title_h1_mismatch";
export const LINT_CODE_EXPERIENCE_SHAPE_MISMATCH = "experience_shape_mismatch";
export const LINT_CODE_REDACTION_TERM_HIT = "redaction_term_hit";
export const LINT_CODE_MIRROR_ITEM_UNCATEGORIZED = "mirror_item_uncategorized";
export const LINT_CODE_MIRROR_FOLDER_METADATA_MISSING = "mirror_folder_metadata_missing";
export const LINT_CODE_MIRROR_ORPHAN_FOLDER = "mirror_orphan_folder";
export const LINT_CODE_MIRROR_DEAD_LINK = "mirror_dead_link";
export const LINT_CODE_MIRROR_DANGLING_LINK = "mirror_dangling_link";
export const LINT_CODE_MIRROR_VERIFICATION_OVERDUE = "mirror_verification_overdue";
export const LINT_CODE_MIRROR_FLOW_DANGLING_REF = "mirror_flow_dangling_ref";
export const LINT_CODE_MIRROR_CANVAS_DANGLING_REF = "mirror_canvas_dangling_ref";
export const LINT_CODE_MIRROR_CANVAS_CYCLE = "mirror_canvas_cycle";

export type LintIssueDomain = "wiki" | "mirror" | "archive";
export type LintIssueTargetType =
  | "document"
  | "folder"
  | "mirror_item"
  | "mirror_folder"
  | "mirror_canvas"
  | "archive_folder";

export interface LintIssue {
  severity: string;
  code: string;
  path: string;
  message: string;
  line?: number;
  domain?: LintIssueDomain;
  target_type?: LintIssueTargetType;
  target_id?: string;
}

export interface LintStats {
  page_count: number;
  source_count: number;
  last_updated?: string;
  active: number;
  archived: number;
  draft: number;
  validated: number;
  deprecated: number;
}

export interface LintReport {
  issues: LintIssue[];
  stats: LintStats;
  checked_at: string;
}
