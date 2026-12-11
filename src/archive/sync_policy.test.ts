import { describe, expect, it } from "vitest";
import { ArchiveValidationError } from "../store/postgres/archives.js";
import {
  normalizeArchiveMetadata,
  normalizeArchiveTags,
  parseArchiveDefaultSyncPolicy,
  parseArchiveNodeSyncPolicy,
  parseSpaceArchiveDefaultSyncPolicy,
  resolveEffectiveArchiveSyncPolicy,
  resolveSpaceArchiveSyncPolicy,
} from "./sync_policy.js";

describe("archive sync_policy & node helpers", () => {
  it("parses default and node sync policies and rejects invalid values", () => {
    expect(parseArchiveDefaultSyncPolicy("", { allowEmpty: true })).toBe("auto");
    expect(parseArchiveDefaultSyncPolicy("MANUAL")).toBe("manual");
    expect(() => parseArchiveDefaultSyncPolicy("inherit")).toThrow(ArchiveValidationError);

    expect(parseSpaceArchiveDefaultSyncPolicy("")).toBe("");
    expect(parseSpaceArchiveDefaultSyncPolicy("ignore")).toBe("ignore");
    expect(() => parseSpaceArchiveDefaultSyncPolicy("bad")).toThrow(ArchiveValidationError);

    expect(parseArchiveNodeSyncPolicy("", { allowEmpty: true })).toBe("inherit");
    expect(parseArchiveNodeSyncPolicy("ignore")).toBe("ignore");
    expect(() => parseArchiveNodeSyncPolicy("bad")).toThrow(ArchiveValidationError);
  });

  it("resolves space archive sync policy via space override -> global config -> auto default", async () => {
    const inheritedDefault = await resolveSpaceArchiveSyncPolicy({
      spaceId: "work",
      getConfig: async () => "",
      getSpace: async () => ({ archive_default_sync_policy: "" } as never),
    });
    expect(inheritedDefault).toEqual({ effective: "auto", own: "", global: "auto" });

    const inheritedGlobal = await resolveSpaceArchiveSyncPolicy({
      spaceId: "work",
      getConfig: async (key) => (key === "archive_default_sync_policy" ? "manual" : ""),
      getSpace: async () => ({ archive_default_sync_policy: "" } as never),
    });
    expect(inheritedGlobal).toEqual({ effective: "manual", own: "", global: "manual" });

    const overridden = await resolveSpaceArchiveSyncPolicy({
      spaceId: "work",
      getConfig: async (key) => (key === "archive_default_sync_policy" ? "manual" : ""),
      getSpace: async () => ({ archive_default_sync_policy: "ignore" } as never),
    });
    expect(overridden).toEqual({ effective: "ignore", own: "ignore", global: "manual" });
  });

  it("normalizes tags and metadata", () => {
    expect(normalizeArchiveTags([" a ", "b", "a", ""])).toEqual(["a", "b"]);
    expect(() => normalizeArchiveTags("not-array")).toThrow(ArchiveValidationError);

    expect(
      normalizeArchiveMetadata({
        wiki_folder_hint: "/git-operations/branch-audit/",
        page_type_hint: " Experience ",
        source: "agent",
      }),
    ).toEqual({
      wiki_folder_hint: "git-operations/branch-audit",
      page_type_hint: "experience",
      source: "agent",
    });
    expect(() => normalizeArchiveMetadata([])).toThrow(ArchiveValidationError);
  });

  it("resolves effective policy from file -> nearest ancestor folder -> space default", () => {
    const folderPolicies = new Map<string, "inherit" | "auto" | "manual" | "ignore">([
      ["projects", "auto"],
      ["projects/tmp", "ignore"],
    ]);

    expect(
      resolveEffectiveArchiveSyncPolicy({
        filePolicy: "manual",
        folderPath: "projects/tmp",
        folderPolicies,
        spaceDefaultPolicy: "auto",
      }),
    ).toBe("manual");

    expect(
      resolveEffectiveArchiveSyncPolicy({
        filePolicy: "inherit",
        folderPath: "projects/tmp/sub",
        folderPolicies,
        spaceDefaultPolicy: "manual",
      }),
    ).toBe("ignore");

    expect(
      resolveEffectiveArchiveSyncPolicy({
        filePolicy: "inherit",
        folderPath: "projects/specs",
        folderPolicies,
        spaceDefaultPolicy: "manual",
      }),
    ).toBe("auto");

    expect(
      resolveEffectiveArchiveSyncPolicy({
        filePolicy: "inherit",
        folderPath: "misc",
        folderPolicies,
        spaceDefaultPolicy: "manual",
      }),
    ).toBe("manual");
  });
});
