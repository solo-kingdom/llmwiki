import { describe, expect, it } from "vitest"
import {
  MAX_WHEEL_ZOOM_LOG_STEP,
  PINCH_ZOOM_SENSITIVITY,
  WHEEL_ZOOM_SENSITIVITY,
  computeWheelZoomFactor,
} from "./canvas-zoom"

describe("computeWheelZoomFactor", () => {
  it("returns 1 (no zoom) for zero or non-finite deltaY such as horizontal trackpad swipes", () => {
    expect(computeWheelZoomFactor({ deltaY: 0 })).toBe(1)
    expect(computeWheelZoomFactor({ deltaY: -0 })).toBe(1)
    expect(computeWheelZoomFactor({ deltaY: Number.NaN })).toBe(1)
    expect(computeWheelZoomFactor({ deltaY: Number.POSITIVE_INFINITY })).toBe(1)
  })

  it("scales proportionally for trackpad two-finger scroll instead of applying a fixed step per event", () => {
    // 25 tiny trackpad events of deltaY=4 (total 100px) should match a single 100px mouse notch,
    // rather than compounding (1/1.1)^25 ≈ 0.092x and slamming the scale floor.
    let trackpadScale = 1
    for (let i = 0; i < 25; i++) {
      trackpadScale *= computeWheelZoomFactor({ deltaY: 4, deltaMode: 0 })
    }
    const singleNotchScale = computeWheelZoomFactor({ deltaY: 100, deltaMode: 0 })
    expect(trackpadScale).toBeCloseTo(singleNotchScale, 10)
    expect(trackpadScale).toBeCloseTo(Math.exp(-100 * WHEEL_ZOOM_SENSITIVITY), 10)
    expect(trackpadScale).toBeGreaterThan(0.88)
    expect(trackpadScale).toBeLessThan(0.92)
  })

  it("is symmetric between zoom-in and zoom-out", () => {
    const zoomIn = computeWheelZoomFactor({ deltaY: -40 })
    const zoomOut = computeWheelZoomFactor({ deltaY: 40 })
    expect(zoomIn).toBeGreaterThan(1)
    expect(zoomOut).toBeLessThan(1)
    expect(zoomIn * zoomOut).toBeCloseTo(1, 10)
  })

  it("applies controlled sensitivity to trackpad pinch (ctrlKey/metaKey) gestures", () => {
    let pinchScale = 1
    for (let i = 0; i < 25; i++) {
      pinchScale *= computeWheelZoomFactor({ deltaY: -4, deltaMode: 0, ctrlKey: true })
    }
    expect(pinchScale).toBeCloseTo(Math.exp(100 * PINCH_ZOOM_SENSITIVITY), 10)
    expect(pinchScale).toBeGreaterThan(1.4)
    expect(pinchScale).toBeLessThan(1.6)

    const metaPinch = computeWheelZoomFactor({ deltaY: -5, deltaMode: 0, metaKey: true })
    expect(metaPinch).toBeCloseTo(Math.exp(5 * PINCH_ZOOM_SENSITIVITY), 10)
  })

  it("normalizes line-mode and page-mode wheel deltas", () => {
    const lineFactor = computeWheelZoomFactor({ deltaY: -3, deltaMode: 1 })
    expect(lineFactor).toBeCloseTo(Math.exp(72 * WHEEL_ZOOM_SENSITIVITY), 10)

    const pageFactor = computeWheelZoomFactor({ deltaY: 1, deltaMode: 2 })
    expect(pageFactor).toBeCloseTo(Math.exp(-MAX_WHEEL_ZOOM_LOG_STEP), 10)
  })

  it("clamps per-event zoom jump for extreme spikes or Ctrl + notched mouse wheel", () => {
    const maxFactor = Math.exp(MAX_WHEEL_ZOOM_LOG_STEP)
    const minFactor = Math.exp(-MAX_WHEEL_ZOOM_LOG_STEP)

    expect(computeWheelZoomFactor({ deltaY: -120, ctrlKey: true })).toBeCloseTo(maxFactor, 10)
    expect(computeWheelZoomFactor({ deltaY: 500 })).toBeCloseTo(minFactor, 10)
  })
})
