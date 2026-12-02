import { describe, expect, it, vi } from "vitest";
import {
  defaultDirectUploadFolder,
  defaultSessionAttachmentsFolder,
  evaluateArchiveFolderPlacement,
  isCanonicalArchiveFolderPath,
  isSystemAutoArchiveFolder,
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
        { path: "experience", display_name: "经验" },
      ]),
    } as unknown as Partial<Store>;

    await expect(
      evaluateArchiveFolderPlacement(db, "experience", { origin: "upload" }),
    ).resolves.toBe("experience");
    await expect(
      evaluateArchiveFolderPlacement(db, "inbox/2026-12", { origin: "upload" }),
    ).resolves.toBe("inbox/2026-12");
    await expect(
      evaluateArchiveFolderPlacement(db, "random-new-folder", { origin: "upload" }),
    ).rejects.toThrow(/not registered under enforce policy/);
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
