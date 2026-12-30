import type { LayerMode, ThemeMode } from './types'

type RgbStop = readonly [position: number, r: number, g: number, b: number]
type Oklab = readonly [L: number, a: number, b: number]

const LUT_SIZE = 256

/**
 * Modern cartographic ramps (no neon rainbow):
 * - suitability: terracotta-coral (#c94a3c) -> warm amber (#e2a93b) -> sage-emerald (#1f9d68)
 * - risk:        pale neutral -> warm amber (#e5922e) -> crimson (#b91c1c)
 * - opportunity: pale slate -> teal (#0d9488) -> deep emerald-teal (#0f766e)
 */
const SUITABILITY_STOPS: readonly RgbStop[] = [
  [0.0, 178, 54, 44],
  [0.15, 201, 74, 60],
  [0.33, 220, 126, 58],
  [0.5, 226, 169, 59],
  [0.67, 128, 181, 95],
  [0.85, 31, 157, 104],
  [1.0, 19, 124, 91],
]

const RISK_STOPS: readonly RgbStop[] = [
  [0.0, 216, 212, 200],
  [0.26, 230, 189, 122],
  [0.52, 229, 146, 46],
  [0.78, 206, 68, 38],
  [1.0, 185, 28, 28],
]

const OPPORTUNITY_STOPS: readonly RgbStop[] = [
  [0.0, 203, 213, 225],
  [0.28, 118, 198, 192],
  [0.62, 13, 148, 136],
  [1.0, 15, 118, 110],
]

function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    return 0
  }
  if (value <= 0) {
    return 0
  }
  if (value >= 1) {
    return 1
  }
  return value
}

function srgbChannelToLinear(channel255: number): number {
  const c = channel255 / 255
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}

function linearChannelToSrgb(linear: number): number {
  const clamped = linear <= 0 ? 0 : linear >= 1 ? 1 : linear
  const srgb = clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * clamped ** (1 / 2.4) - 0.055
  return Math.round(srgb * 255)
}

function rgbToOklab(r: number, g: number, b: number): Oklab {
  const lr = srgbChannelToLinear(r)
  const lg = srgbChannelToLinear(g)
  const lb = srgbChannelToLinear(b)

  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb)
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb)
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb)

  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ]
}

function oklabToRgb(L: number, a: number, b: number): [number, number, number] {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b
  const s_ = L - 0.0894841775 * a - 1.291485548 * b

  const l = l_ * l_ * l_
  const m = m_ * m_ * m_
  const s = s_ * s_ * s_

  const lr = +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s
  const lg = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s
  const lb = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s

  return [linearChannelToSrgb(lr), linearChannelToSrgb(lg), linearChannelToSrgb(lb)]
}

function buildRampLut(stops: readonly RgbStop[]): Uint8Array {
  const labStops = stops.map(([pos, r, g, b]) => ({
    pos,
    lab: rgbToOklab(r, g, b),
  }))
  const lut = new Uint8Array(LUT_SIZE * 3)

  for (let i = 0; i < LUT_SIZE; i += 1) {
    const t = i / (LUT_SIZE - 1)
    let segmentIndex = 0

    while (segmentIndex < labStops.length - 2 && t > labStops[segmentIndex + 1].pos) {
      segmentIndex += 1
    }

    const start = labStops[segmentIndex]
    const end = labStops[segmentIndex + 1]
    const span = Math.max(1e-6, end.pos - start.pos)
    const localT = clamp01((t - start.pos) / span)

    const L = start.lab[0] + (end.lab[0] - start.lab[0]) * localT
    const a = start.lab[1] + (end.lab[1] - start.lab[1]) * localT
    const b = start.lab[2] + (end.lab[2] - start.lab[2]) * localT

    const [r, g, blue] = oklabToRgb(L, a, b)
    const offset = i * 3
    lut[offset] = r
    lut[offset + 1] = g
    lut[offset + 2] = blue
  }

  return lut
}

const LAYER_LUTS: Record<LayerMode, Uint8Array> = {
  suitability: buildRampLut(SUITABILITY_STOPS),
  risk: buildRampLut(RISK_STOPS),
  opportunity: buildRampLut(OPPORTUNITY_STOPS),
}

function rgbToHex(r: number, g: number, b: number): string {
  const toHex = (v: number) => v.toString(16).padStart(2, '0')
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`
}

function blendRgb(
  base: readonly [number, number, number],
  tint: readonly [number, number, number],
  amount: number,
): [number, number, number] {
  const t = clamp01(amount)
  return [
    Math.round(base[0] + (tint[0] - base[0]) * t),
    Math.round(base[1] + (tint[1] - base[1]) * t),
    Math.round(base[2] + (tint[2] - base[2]) * t),
  ]
}

export function colorForLayerValue(mode: LayerMode, value: number): [number, number, number] {
  const lut = LAYER_LUTS[mode]
  const offset = Math.round(clamp01(value) * (LUT_SIZE - 1)) * 3
  return [lut[offset], lut[offset + 1], lut[offset + 2]]
}

export function cssColorForLayerValue(mode: LayerMode, value0to1: number): string {
  const [r, g, b] = colorForLayerValue(mode, value0to1)
  return rgbToHex(r, g, b)
}

export function cssColorForScore(score0to100: number): string {
  const safe = Number.isFinite(score0to100) ? Math.min(100, Math.max(0, score0to100)) : 0
  return cssColorForLayerValue('suitability', safe / 100)
}

export function getLayerGradientCss(mode: LayerMode, theme: ThemeMode): string {
  const samplePoints = [0, 0.16, 0.33, 0.5, 0.67, 0.84, 1]
  const darkBase: readonly [number, number, number] = [34, 34, 34]

  const cssStops = samplePoints.map((t) => {
    let rgb = colorForLayerValue(mode, t)

    if (theme === 'dark' && mode !== 'suitability' && t < 0.36) {
      // Match the softer translucent low-end appearance over CARTO Dark Matter
      const blendAmount = (1 - t / 0.36) * 0.62
      rgb = blendRgb(rgb, darkBase, blendAmount)
    }

    const percent = Math.round(t * 100)
    return `${rgbToHex(rgb[0], rgb[1], rgb[2])} ${percent}%`
  })

  return `linear-gradient(90deg, ${cssStops.join(', ')})`
}
