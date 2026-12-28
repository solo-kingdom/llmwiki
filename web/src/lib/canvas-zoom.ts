export interface WheelZoomEventLike {
  deltaY: number
  deltaMode?: number
  ctrlKey?: boolean
  metaKey?: boolean
}

const DOM_DELTA_LINE = 1
const DOM_DELTA_PAGE = 2

/** Pixel-equivalent multiplier for line-mode wheel events (e.g. Firefox notched mouse wheel). */
const LINE_DELTA_PX = 24
/** Pixel-equivalent multiplier for page-mode wheel events. */
const PAGE_DELTA_PX = 240

/**
 * Exponential zoom sensitivities (log-scale per normalized pixel delta):
 * - Plain wheel / two-finger scroll: ~10.5% per 100px mouse notch, smooth & controllable on 60-120Hz trackpads.
 * - Trackpad pinch (`ctrlKey` / `metaKey`): ~49% over a 100px pinch gesture (~1.5x), avoiding sudden jumps.
 */
export const WHEEL_ZOOM_SENSITIVITY = 0.001
export const PINCH_ZOOM_SENSITIVITY = 0.004

/** Caps any single wheel event (e.g. Ctrl+notched wheel or coalesced spike) to ~±15% (`exp(0.14) ≈ 1.15`). */
export const MAX_WHEEL_ZOOM_LOG_STEP = 0.14

/**
 * Converts a browser WheelEvent into a smooth, frequency-invariant multiplicative zoom factor.
 * Because `exp(-k * sum(dy)) === prod(exp(-k * dy))`, high-frequency trackpad two-finger gestures
 * with many small `deltaY` events produce the same controlled zoom as a single equivalent delta.
 */
export function computeWheelZoomFactor(event: WheelZoomEventLike): number {
  const rawDeltaY = event.deltaY
  if (!Number.isFinite(rawDeltaY) || rawDeltaY === 0) return 1

  const mode = event.deltaMode ?? 0
  const normalizedDeltaY =
    mode === DOM_DELTA_LINE
      ? rawDeltaY * LINE_DELTA_PX
      : mode === DOM_DELTA_PAGE
        ? rawDeltaY * PAGE_DELTA_PX
        : rawDeltaY

  const sensitivity = event.ctrlKey || event.metaKey ? PINCH_ZOOM_SENSITIVITY : WHEEL_ZOOM_SENSITIVITY
  const unclampedStep = -normalizedDeltaY * sensitivity
  const step = Math.max(-MAX_WHEEL_ZOOM_LOG_STEP, Math.min(MAX_WHEEL_ZOOM_LOG_STEP, unclampedStep))
  return Math.exp(step)
}
