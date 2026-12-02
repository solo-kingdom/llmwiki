import { describe, expect, it } from "vitest";
import { ArchiveValidationError } from "../store/postgres/archives.js";
import {
  normalizeArchiveMetadata,
  normalizeArchiveTags,
  parseArchiveDefaultSyncPolicy,
  parseArchiveNodeSyncPolicy,
  resolveEffectiveArchiveSyncPolicy,
} from "./sync_policy.js";

describe("archive sync_policy & node helpers", () => {
  it("parses default and node sync policies and rejects invalid values", () => {
    expect(parseArchiveDefaultSyncPolicy("", { allowEmpty: true })).toBe("manual");
    expect(parseArchiveDefaultSyncPolicy("AUTO")).toBe("auto");
    expect(() => parseArchiveDefaultSyncPolicy("inherit")).toThrow(ArchiveValidationError);

    expect(parseArchiveNodeSyncPolicy("", { allowEmpty: true })).toBe("inherit");
    expect(parseArchiveNodeSyncPolicy("ignore")).toBe("ignore");
    expect(() => parseArchiveNodeSyncPolicy("bad")).toThrow(ArchiveValidationError);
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
