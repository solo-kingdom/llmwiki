import { describe, expect, it } from "vitest";
import {
  OPEN_AUTO_FOLDER_DOMAINS,
  evaluateWikiPlacement,
  isDomainOpenForAutoFolder,
  normalizeOpenAutoFolderDomains,
  parseIngestReviewMode,
  parseStructurePolicyMode,
  resolveSpaceIngestPolicy,
  writeOriginForChangeSet,
} from "./placement_policy.js";

const folders = new Set(["system-network", "system-network/proxy-dns", "products"]);

describe("wiki placement policy", () => {
  it("defaults to report and parses only explicit modes", () => {
    expect(parseStructurePolicyMode("")).toBe("report");
    expect(parseStructurePolicyMode("REPORT")).toBe("report");
    expect(parseStructurePolicyMode("legacy")).toBe("legacy");
    expect(parseStructurePolicyMode("enforce")).toBe("enforce");
    expect(() => parseStructurePolicyMode("strict")).toThrow("structure_policy_mode");
  });

  it("reports but allows legacy roots in report mode", () => {
    const decision = evaluateWikiPlacement("wiki/concepts/DNS.md", {
      mode: "report",
      origin: "auto_ingest",
      existing: false,
      folders,
    });
    expect(decision.legacy).toBe(true);
    expect(decision.warnings).toHaveLength(1);
  });

  it("rejects new automatic legacy pages in enforce mode but allows existing updates", () => {
    expect(() => evaluateWikiPlacement("wiki/entities/DNS.md", {
      mode: "enforce",
      origin: "auto_ingest",
      existing: false,
      folders,
    })).toThrow("legacy");

    const update = evaluateWikiPlacement("wiki/entities/DNS.md", {
      mode: "enforce",
      origin: "auto_ingest",
      existing: true,
      folders,
    });
    expect(update.warnings[0]).toContain("旧页面原地更新");
  });

  it("requires a registered topic group and A1 kebab-case slug for new automatic pages", () => {
    expect(() => evaluateWikiPlacement("wiki/system-network/dns.md", {
      mode: "enforce",
      origin: "auto_ingest",
      existing: false,
      folders,
    })).toThrow("主题域/主题组");
    expect(() => evaluateWikiPlacement("wiki/system-network/unregistered/dns.md", {
      mode: "enforce",
      origin: "auto_ingest",
      existing: false,
      folders,
    })).toThrow("未登记");
    expect(() => evaluateWikiPlacement("wiki/system-network/proxy-dns/DNS中文.md", {
      mode: "enforce",
      origin: "auto_ingest",
      existing: false,
      folders,
    })).toThrow("kebab-case");
    expect(() => evaluateWikiPlacement("wiki/system-network/proxy-dns/dns.md", {
      mode: "enforce",
      origin: "auto_ingest",
      existing: false,
      folders,
    })).not.toThrow();
    expect(() => evaluateWikiPlacement("wiki/system-network/proxy-dns/_overview.md", {
      mode: "enforce",
      origin: "auto_ingest",
      existing: false,
      folders,
    })).not.toThrow();
    expect(OPEN_AUTO_FOLDER_DOMAINS.size).toBe(0);
  });

  it("keeps sources, migration, rollback and reindex compatible", () => {
    for (const origin of ["migration", "rollback", "reindex"] as const) {
      expect(() => evaluateWikiPlacement("wiki/concepts/legacy.md", {
        mode: "enforce",
        origin,
        existing: false,
        folders,
      })).not.toThrow();
    }
    expect(() => evaluateWikiPlacement("wiki/sources/input.md", {
      mode: "enforce",
      origin: "auto_ingest",
      existing: false,
      folders,
    })).not.toThrow();
    expect(writeOriginForChangeSet("rollback")).toBe("rollback");
    expect(writeOriginForChangeSet("import")).toBe("migration");
    expect(writeOriginForChangeSet("ingest")).toBe("auto_ingest");
  });

  it("parses ingestReviewMode and normalizes open auto folder domains", () => {
    expect(parseIngestReviewMode("")).toBe("auto");
    expect(parseIngestReviewMode("", { allowEmpty: true })).toBe("");
    expect(parseIngestReviewMode("SKIP")).toBe("skip");
    expect(parseIngestReviewMode("AUTO")).toBe("auto");
    expect(() => parseIngestReviewMode("manual")).toThrow("ingest_review_mode");
    expect(() => parseIngestReviewMode("unknown")).toThrow("ingest_review_mode");

    expect(normalizeOpenAutoFolderDomains([" Products ", "dev-tools", "products"])).toEqual([
      "products",
      "dev-tools",
    ]);
    expect(normalizeOpenAutoFolderDomains(["*"])).toEqual(["*"]);
    expect(() => normalizeOpenAutoFolderDomains(["Bad_Domain"])).toThrow("invalid open auto folder domain");
    expect(isDomainOpenForAutoFolder("dev-tools", "*")).toBe(true);
    expect(isDomainOpenForAutoFolder("dev-tools", ["products", "dev-tools"])).toBe(true);
    expect(isDomainOpenForAutoFolder("git-ops", ["products"])).toBe(false);
  });

  it("resolves space ingest policy uniformly via space override -> global config -> built-in default", async () => {
    const defaultPolicy = await resolveSpaceIngestPolicy({
      spaceId: "default",
      getConfig: async (key) => (key === "structure_policy_mode" ? "enforce" : key === "ingest_review_mode" ? "manual" : ""),
      getSpace: async () => ({
        id: "default",
        name: "Default",
        description: "",
        kind: "private",
        visibility: "private",
        allow_public: false,
        purpose: "",
        rules: "",
        prompts_step_appends: "",
        rules_supplement: "",
        structure_policy_mode: "",
        open_auto_folder_domains: null,
        ingest_review_mode: "",
        storage_config: {},
        redaction_terms: [],
        notify_policy: "full",
        sort_order: 0,
        archived_at: "",
        created_at: "",
        updated_at: "",
      }),
    });
    expect(defaultPolicy.structurePolicyMode).toBe("enforce");
    expect(defaultPolicy.structurePolicyModeOwn).toBe("");
    expect(defaultPolicy.globalStructurePolicyMode).toBe("enforce");
    expect(defaultPolicy.openAutoFolderDomains).toEqual([]);
    expect(defaultPolicy.ingestReviewMode).toBe("auto");

    // Non-default space with empty overrides inherits global config (same model as default)
    const devPolicy = await resolveSpaceIngestPolicy({
      spaceId: "development",
      getConfig: async () => "",
      getSpace: async () => ({
        id: "development",
        name: "Dev",
        description: "",
        kind: "private",
        visibility: "private",
        allow_public: false,
        purpose: "",
        rules: "",
        prompts_step_appends: "",
        rules_supplement: "",
        structure_policy_mode: "",
        open_auto_folder_domains: null,
        ingest_review_mode: "skip",
        storage_config: {},
        redaction_terms: [],
        notify_policy: "full",
        sort_order: 0,
        archived_at: "",
        created_at: "",
        updated_at: "",
      }),
    });
    expect(devPolicy.structurePolicyMode).toBe("report");
    expect(devPolicy.openAutoFolderDomains).toBe("*");
    expect(devPolicy.ingestReviewMode).toBe("skip");

    // Non-default space explicitly set to enforce without open_auto_folder_domains denies auto folder creation
    const strictDevPolicy = await resolveSpaceIngestPolicy({
      spaceId: "development",
      getConfig: async () => "",
      getSpace: async () => ({
        id: "development",
        name: "Dev",
        description: "",
        kind: "private",
        visibility: "private",
        allow_public: false,
        purpose: "",
        rules: "",
        prompts_step_appends: "",
        rules_supplement: "",
        structure_policy_mode: "enforce",
        open_auto_folder_domains: null,
        ingest_review_mode: "",
        storage_config: {},
        redaction_terms: [],
        notify_policy: "full",
        sort_order: 0,
        archived_at: "",
        created_at: "",
        updated_at: "",
      }),
    });
    expect(strictDevPolicy.structurePolicyMode).toBe("enforce");
    expect(strictDevPolicy.openAutoFolderDomains).toEqual([]);
    expect(strictDevPolicy.ingestReviewMode).toBe("auto");
  });

  it("blocks Chinese or mixed paths for manual writes under both report and enforce modes", () => {
    for (const mode of ["report", "enforce"] as const) {
      expect(() =>
        evaluateWikiPlacement("wiki/AI工程/Agent/page.md", {
          mode,
          origin: "manual",
          existing: false,
          folders,
        }),
      ).toThrow("kebab-case");
    }
    expect(() =>
      evaluateWikiPlacement("wiki/AI工程/Agent/page.md", {
        mode: "report",
        origin: "manual",
        existing: true,
        folders,
      }),
    ).not.toThrow();
  });

  it("enforces 2-4 level registered topic folders for manual creates under enforce mode", () => {
    expect(() =>
      evaluateWikiPlacement("wiki/notes/foo.md", {
        mode: "enforce",
        origin: "manual",
        existing: false,
        folders,
      }),
    ).toThrow("主题域/主题组");

    expect(() =>
      evaluateWikiPlacement("wiki/system-network/unregistered/foo.md", {
        mode: "enforce",
        origin: "manual",
        existing: false,
        folders,
      }),
    ).toThrow("未登记");

    expect(() =>
      evaluateWikiPlacement("wiki/system-network/proxy-dns/foo.md", {
        mode: "enforce",
        origin: "manual",
        existing: false,
        folders,
      }),
    ).not.toThrow();

    expect(() =>
      evaluateWikiPlacement("wiki/system-network/unregistered/existing.md", {
        mode: "enforce",
        origin: "manual",
        existing: true,
        folders,
      }),
    ).not.toThrow();
  });
});
