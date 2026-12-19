import { describe, expect, it } from "vitest"
import type { MirrorFolder, MirrorItemSummary } from "@/types"
import {
  MIRROR_TREE_ROOT,
  type MirrorTreeToggleMap,
  buildFlowHierarchy,
  buildMirrorFolderHierarchy,
  getAtlasAncestorIds,
  getFolderAncestorPaths,
  resolveTreeNodeOpen,
  toggleTreeNodeEntry,
} from "./mirror-tree"

function makeItem(id: string, parent_flow_id: string | null = null): MirrorItemSummary {
  return {
    id,
    space_id: "personal",
    category: "flows",
    folder_path: "",
    slug: id,
    title: id,
    subtitle: "",
    plain: "",
    aliases: [],
    source_ref: "",
    status: "verified",
    verified_at: "",
    tags: [],
    parent_flow_id,
    sort_order: 0,
    version: 1,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
  }
}

function makeFolder(path: string): MirrorFolder {
  return {
    id: `folder-${path}`,
    space_id: "personal",
    category: "entities",
    path,
    display_name: path,
    description: "",
    sort_order: 0,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
  }
}

describe("mirror-tree helpers", () => {
  it("builds multi-level atlas hierarchy and guards self-reference", () => {
    const items = [
      makeItem("root"),
      makeItem("child", "root"),
      makeItem("grandchild", "child"),
      makeItem("self-loop", "self-loop"),
      makeItem("orphan", "missing-parent"),
    ]
    const hierarchy = buildFlowHierarchy(items)
    expect(hierarchy.get(MIRROR_TREE_ROOT)?.map((i) => i.id)).toEqual(["root", "self-loop", "orphan"])
    expect(hierarchy.get("root")?.map((i) => i.id)).toEqual(["child"])
    expect(hierarchy.get("child")?.map((i) => i.id)).toEqual(["grandchild"])
  })

  it("toggles nodes cleanly, auto-reveals ancestors on navigation, and allows re-collapsing on the same route", () => {
    let state: MirrorTreeToggleMap = {}
    expect(
      resolveTreeNodeOpen({
        entry: state["root"],
        defaultOpen: true,
        isActiveAncestor: false,
        currentRouteKey: "personal:",
      }),
    ).toBe(true)

    // Collapse on overview route
    state = toggleTreeNodeEntry(state, "root", true, "personal:")
    expect(
      resolveTreeNodeOpen({
        entry: state["root"],
        defaultOpen: true,
        isActiveAncestor: false,
        currentRouteKey: "personal:",
      }),
    ).toBe(false)

    // Navigate to root itself: stays collapsed
    expect(
      resolveTreeNodeOpen({
        entry: state["root"],
        defaultOpen: true,
        isActiveAncestor: false,
        currentRouteKey: "personal:root",
      }),
    ).toBe(false)

    // Navigate to child: ancestor auto-reveals
    expect(
      resolveTreeNodeOpen({
        entry: state["root"],
        defaultOpen: true,
        isActiveAncestor: true,
        currentRouteKey: "personal:child",
      }),
    ).toBe(true)

    // Manually collapse ancestor while staying on child route: stays collapsed
    state = toggleTreeNodeEntry(state, "root", true, "personal:child")
    expect(
      resolveTreeNodeOpen({
        entry: state["root"],
        defaultOpen: true,
        isActiveAncestor: true,
        currentRouteKey: "personal:child",
      }),
    ).toBe(false)
  })

  it("collects atlas ancestors up to root and stops on cycles", () => {
    const items = [
      makeItem("root"),
      makeItem("child", "root"),
      makeItem("grandchild", "child"),
      makeItem("cyc-a", "cyc-b"),
      makeItem("cyc-b", "cyc-a"),
    ]
    expect(getAtlasAncestorIds(items, "grandchild")).toEqual(["child", "root"])
    expect(getAtlasAncestorIds(items, "root")).toEqual([])
    expect(getAtlasAncestorIds(items, "cyc-a")).toEqual(["cyc-b"])
  })

  it("builds nested mirror folder hierarchy and ancestor paths", () => {
    const { byParent } = buildMirrorFolderHierarchy([
      makeFolder("core"),
      makeFolder("core/order"),
      makeFolder("core/order/detail"),
    ])
    expect(byParent.get(MIRROR_TREE_ROOT)?.map((f) => f.path)).toEqual(["core"])
    expect(byParent.get("core")?.map((f) => f.path)).toEqual(["core/order"])
    expect(byParent.get("core/order")?.map((f) => f.path)).toEqual(["core/order/detail"])
    expect(getFolderAncestorPaths("core/order/detail")).toEqual(["core", "core/order", "core/order/detail"])
    expect(getFolderAncestorPaths("")).toEqual([])
  })
})
