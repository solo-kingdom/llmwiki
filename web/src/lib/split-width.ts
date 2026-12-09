export type SideWidthPreset = {
  defaultWidth: number
  minWidth: number
  maxWidth: number
}

export const MIN_MAIN_WIDTH = 320

export const SPLIT_SIDE_PRESETS = {
  sm: { defaultWidth: 224, minWidth: 180, maxWidth: 360 },
  md: { defaultWidth: 264, minWidth: 200, maxWidth: 440 },
  lg: { defaultWidth: 340, minWidth: 220, maxWidth: 560 },
} as const satisfies Record<"sm" | "md" | "lg", SideWidthPreset>

export const LIST_DETAIL_SIDE_PRESET: SideWidthPreset = {
  defaultWidth: 300,
  minWidth: 220,
  maxWidth: 480,
}

export function storageKeyForSplit(key: string): string {
  return `llmwiki:split-width:${key}`
}

export function effectiveMaxWidth(
  minWidth: number,
  maxWidth: number,
  containerWidth: number,
  minMainWidth = MIN_MAIN_WIDTH,
): number {
  if (containerWidth > 0) {
    return Math.max(minWidth, Math.min(maxWidth, Math.floor(containerWidth - minMainWidth)))
  }
  return maxWidth
}

export function clampSideWidth(
  width: number,
  minWidth: number,
  maxWidth: number,
  containerWidth: number,
): number {
  const maxAllowed = effectiveMaxWidth(minWidth, maxWidth, containerWidth)
  return Math.max(minWidth, Math.min(maxAllowed, Math.round(width)))
}

export function readStoredSideWidth(key: string): number | null {
  try {
    const raw = window.localStorage.getItem(storageKeyForSplit(key))
    if (raw === null) return null
    const parsed = Number(raw)
    if (!Number.isFinite(parsed) || parsed <= 0) return null
    return parsed
  } catch {
    return null
  }
}

export function writeStoredSideWidth(key: string, width: number): void {
  try {
    window.localStorage.setItem(storageKeyForSplit(key), String(Math.round(width)))
  } catch {
    /* storage unavailable */
  }
}

export function clearStoredSideWidth(key: string): void {
  try {
    window.localStorage.removeItem(storageKeyForSplit(key))
  } catch {
    /* storage unavailable */
  }
}

export function storageKeyForSplitCollapsed(key: string): string {
  return `llmwiki:split-collapsed:${key}`
}

export function readStoredSideCollapsed(key: string): boolean {
  try {
    return window.localStorage.getItem(storageKeyForSplitCollapsed(key)) === "1"
  } catch {
    return false
  }
}

export function writeStoredSideCollapsed(key: string, collapsed: boolean): void {
  try {
    if (collapsed) {
      window.localStorage.setItem(storageKeyForSplitCollapsed(key), "1")
    } else {
      window.localStorage.removeItem(storageKeyForSplitCollapsed(key))
    }
  } catch {
    /* storage unavailable */
  }
}
