import { describe, expect, it, vi } from "vitest";
import {
  defaultDirectUploadFolder,
  defaultSessionAttachmentsFolder,
  evaluateArchiveFolderPlacement,
  isCanonicalArchiveFolderPath,
  isDefaultSemanticArchiveFolder,
  isSystemAutoArchiveFolder,
  resolveDefaultArchiveTags,
  resolveDefaultTextIngestArchiveFolder,
  validateCanonicalArchiveFolderPath,
} from "./path_policy.js";
import type { Store } from "../store/interfaces.js";

describe("archive path_policy", () => {
  it("accepts lowercase kebab-case folder paths up to depth 4", () => {
    expect(isCanonicalArchiveFolderPath("")).toBe(true);
    expect(isCanonicalArchiveFolderPath("docs/specs")).toBe(true);
    expect(isCanonicalArchiveFolderPath("ingest/texts/2026-12")).toBe(true);
    expect(isCanonicalArchiveFolderPath("a/b/c/d")).toBe(true);
    expect(validateCanonicalArchiveFolderPath("docs/specs")).toBe("docs/specs");
  });

  it("rejects Chinese, spaces, uppercase, underscores, and depth > 4", () => {
    for (const bad of ["经验", "docs/中文", "Docs/Specs", "my folder", "a_b", "a/b/c/d/e"]) {
      expect(isCanonicalArchiveFolderPath(bad)).toBe(false);
      expect(() => validateCanonicalArchiveFolderPath(bad)).toThrow();
    }
  });

  it("identifies system auto folders and defaults", () => {
    const now = new Date(2026, 11, 2);
    expect(defaultDirectUploadFolder(now)).toBe("inbox/2026-12");
    expect(defaultSessionAttachmentsFolder(now)).toBe("ingest/sessions/2026-12/attachments");
    expect(isSystemAutoArchiveFolder("inbox/2026-12")).toBe(true);
    expect(isSystemAutoArchiveFolder("ingest/texts/2026-12")).toBe(true);
    expect(isSystemAutoArchiveFolder("ingest/sessions/2026-12/attachments")).toBe(true);
    expect(isSystemAutoArchiveFolder("random-folder")).toBe(false);
  });

  it("blocks unregistered archive folders under enforce policy on upload/ingest", async () => {
    const db = {
      spaceId: "work",
      getSpace: vi.fn().mockResolvedValue({
        id: "work",
        structure_policy_mode: "enforce",
      }),
      listArchiveFolders: vi.fn().mockResolvedValue([
        { path: "ad-business/creative", display_name: "广告创意" },
      ]),
    } as unknown as Partial<Store>;

    await expect(
      evaluateArchiveFolderPlacement(db, "ad-business/creative", { origin: "upload" }),
    ).resolves.toBe("ad-business/creative");
    await expect(
      evaluateArchiveFolderPlacement(db, "inbox", { origin: "ingest" }),
    ).resolves.toBe("inbox");
    await expect(
      evaluateArchiveFolderPlacement(db, "inbox/2026-12", { origin: "upload" }),
    ).resolves.toBe("inbox/2026-12");
    await expect(
      evaluateArchiveFolderPlacement(db, "knowledge", { origin: "ingest" }),
    ).rejects.toThrow(/not registered under enforce policy/);
    await expect(
      evaluateArchiveFolderPlacement(db, "random-new-folder", { origin: "upload" }),
    ).rejects.toThrow(/not registered under enforce policy/);
  });

  it("routes default text ingest to target domain pyramid folder or inbox, and moves knowledge/experience into tags", () => {
    expect(isDefaultSemanticArchiveFolder("inbox")).toBe(true);
    expect(isDefaultSemanticArchiveFolder("experience")).toBe(false);
    expect(isDefaultSemanticArchiveFolder("knowledge")).toBe(false);
    expect(isDefaultSemanticArchiveFolder("ingest/texts/2026-12")).toBe(false);

    expect(
      resolveDefaultTextIngestArchiveFolder({ page_type: "experience", target_folder: "ad-business/creative/offline-pipeline" }),
    ).toBe("ad-business/creative/offline-pipeline");
    expect(
      resolveDefaultTextIngestArchiveFolder(null, "entity", "wiki/ad-business/creative/pad-creative.md"),
    ).toBe("ad-business/creative");
    expect(resolveDefaultTextIngestArchiveFolder({ page_type: "experience" })).toBe("inbox");
    expect(resolveDefaultTextIngestArchiveFolder(null, "concept")).toBe("inbox");
    expect(resolveDefaultTextIngestArchiveFolder(null, "")).toBe("inbox");

    expect(resolveDefaultArchiveTags({ page_type: "experience", experience_kind: "pitfall", tags: ["k8s"] })).toEqual([
      "k8s",
      "experience",
      "pitfall",
    ]);
    expect(resolveDefaultArchiveTags({ page_type: "entity", tags: ["creative"] }, undefined, ["Knowledge"])).toEqual([
      "Knowledge",
      "creative",
    ]);
    expect(resolveDefaultArchiveTags(null, "concept")).toEqual(["knowledge"]);
  });

  it("allows canonical unregistered folders under report policy", async () => {
    const db = {
      spaceId: "work",
      getSpace: vi.fn().mockResolvedValue({
        id: "work",
        structure_policy_mode: "report",
      }),
      listArchiveFolders: vi.fn().mockResolvedValue([]),
    } as unknown as Partial<Store>;

    await expect(
      evaluateArchiveFolderPlacement(db, "docs/specs", { origin: "upload" }),
    ).resolves.toBe("docs/specs");
  });
});
