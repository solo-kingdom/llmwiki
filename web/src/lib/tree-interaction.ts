export function folderKey(folderPath: string): string {
  return `folder:${folderPath}`
}

export function ancestorFolderKeys(folderPath: string | undefined, includeSelf: boolean): string[] {
  if (!folderPath) return []
  const parts = folderPath.split("/").filter(Boolean)
  const limit = includeSelf ? parts.length : Math.max(0, parts.length - 1)
  const keys: string[] = []
  let prefix = ""
  for (let i = 0; i < limit; i += 1) {
    const part = parts[i]!
    prefix = prefix === "" ? part : `${prefix}/${part}`
    keys.push(folderKey(prefix))
  }
  return keys
}

export type FolderClickResolution = {
  action: "select" | "toggle"
  nextOverrides: Map<string, boolean> | null
}

/**
 * Folder row click behavior:
 * - Unselected: select only, without toggling open/collapsed state. If currently open only implicitly
 *   (e.g. as an ancestor of the previously open file with no explicit override), pin `true` in overrides
 *   so navigating to the folder does not unexpectedly collapse it.
 * - Selected: toggle open/collapsed state.
 */
export function resolveFolderRowClick({
  key,
  isSelected,
  isOpen,
  overrides,
}: {
  key: string
  isSelected: boolean
  isOpen: boolean
  overrides: ReadonlyMap<string, boolean>
}): FolderClickResolution {
  if (isSelected) {
    const nextOverrides = new Map(overrides)
    nextOverrides.set(key, !isOpen)
    return { action: "toggle", nextOverrides }
  }
  if (isOpen && !overrides.has(key)) {
    const nextOverrides = new Map(overrides)
    nextOverrides.set(key, true)
    return { action: "select", nextOverrides }
  }
  return { action: "select", nextOverrides: null }
}
