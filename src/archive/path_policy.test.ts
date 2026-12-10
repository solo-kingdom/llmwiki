import { describe, expect, it, vi } from "vitest";
import {
  defaultDirectUploadFolder,
  defaultSessionAttachmentsFolder,
  evaluateArchiveFolderPlacement,
  isBareSlugDisplayName,
  isCanonicalArchiveFolderPath,
  isDefaultSemanticArchiveFolder,
  isSystemAutoArchiveFolder,
  resolveDefaultArchiveTags,
  resolveDefaultTextIngestArchiveFolder,
  syncArchiveFolderMetaFromWiki,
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

  it("detects bare slug display_name and syncs Chinese metadata from wiki_folders to archive_folders", async () => {
    expect(isBareSlugDisplayName("", "infra")).toBe(true);
    expect(isBareSlugDisplayName("infra", "infra")).toBe(true);
    expect(isBareSlugDisplayName("consul", "infra/consul")).toBe(true);
    expect(isBareSlugDisplayName("基础设施与平台", "infra")).toBe(false);

    const wikiFolders = new Map([
      ["infra", { path: "infra", display_name: "基础设施与平台", description: "收基础设施" }],
      ["infra/consul", { path: "infra/consul", display_name: "Consul 配置", description: "收 Consul" }],
    ]);
    const archiveFolders = new Map<string, { path: string; display_name: string; description: string }>([
      ["infra", { path: "infra", display_name: "infra", description: "" }],
      ["infra/consul", { path: "infra/consul", display_name: "自定义名称", description: "" }],
    ]);
    const db = {
      getFolder: vi.fn().mockImplementation(async (p: string) => wikiFolders.get(p) ?? null),
      getArchiveFolder: vi.fn().mockImplementation(async (p: string) => archiveFolders.get(p) ?? null),
      createArchiveFolder: vi.fn().mockImplementation(async (input: { path: string; display_name?: string; description?: string }) => {
        const rec = { path: input.path, display_name: input.display_name ?? "", description: input.description ?? "" };
        archiveFolders.set(input.path, rec);
        return rec;
      }),
      updateArchiveFolder: vi.fn().mockImplementation(async (p: string, patch: { display_name?: string; description?: string }) => {
        const cur = archiveFolders.get(p);
        if (!cur) return null;
        const next = {
          ...cur,
          ...(patch.display_name !== undefined ? { display_name: patch.display_name } : {}),
          ...(patch.description !== undefined ? { description: patch.description } : {}),
        };
        archiveFolders.set(p, next);
        return next;
      }),
    } as unknown as Partial<Store>;

    await syncArchiveFolderMetaFromWiki(db, "infra/consul");
    expect(archiveFolders.get("infra")).toEqual({
      path: "infra",
      display_name: "基础设施与平台",
      description: "收基础设施",
    });
    // Preserves custom non-slug display_name while backfilling missing description
    expect(archiveFolders.get("infra/consul")).toEqual({
      path: "infra/consul",
      display_name: "自定义名称",
      description: "收 Consul",
    });
  });
});
