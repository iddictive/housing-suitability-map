import type { LayerMode, ThemeMode } from './types'

type RgbStop = readonly [position: number, r: number, g: number, b: number]
type Oklab = readonly [L: number, a: number, b: number]

const LUT_SIZE = 256

/**
 * High-dynamic-range editorial cartographic ramps tuned for Dark Obsidian and Light Stone:
 * - suitability: crimson (#b5322d) -> terracotta (#d65439) -> amber (#e6a63c) ->
 *                yellow-green (#96bf4b) -> emerald (#29b372) -> teal-cyan (#17a8ba) ->
 *                luminous cerulean-cobalt blue (#2692f2 -> #4f86ff) for elite 86–100 pockets
 * - risk:        cool neutral -> warm amber (#ee9430) -> clear crimson (#c62428)
 * - opportunity: pale slate -> seafoam -> luminous teal (#14ae9e) -> deep emerald-teal (#0e8a80)
 */
const SUITABILITY_STOPS: readonly RgbStop[] = [
  [0.0, 181, 50, 45],
  [0.22, 214, 84, 57],
  [0.42, 230, 166, 60],
  [0.6, 150, 191, 75],
  [0.74, 41, 179, 114],
  [0.85, 23, 168, 186],
  [0.93, 38, 146, 242],
  [1.0, 79, 134, 255],
]

const RISK_STOPS: readonly RgbStop[] = [
  [0.0, 198, 196, 190],
  [0.26, 234, 190, 118],
  [0.52, 238, 148, 48],
  [0.78, 220, 74, 48],
  [1.0, 198, 36, 40],
]

const OPPORTUNITY_STOPS: readonly RgbStop[] = [
  [0.0, 188, 200, 214],
  [0.28, 106, 202, 194],
  [0.62, 20, 174, 158],
  [1.0, 14, 138, 128],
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
  const samplePoints =
    mode === 'suitability'
      ? [0, 0.12, 0.24, 0.36, 0.48, 0.6, 0.72, 0.82, 0.89, 0.95, 1]
      : [0, 0.16, 0.33, 0.5, 0.67, 0.84, 1]
  const darkBase: readonly [number, number, number] = [24, 27, 34]

  const cssStops = samplePoints.map((t) => {
    let rgb = colorForLayerValue(mode, t)

    if (theme === 'dark' && mode !== 'suitability' && t < 0.36) {
      // Match the softer translucent low-end appearance over Esri Dark Gray Canvas
      const blendAmount = (1 - t / 0.36) * 0.68
      rgb = blendRgb(rgb, darkBase, blendAmount)
    }

    const percent = Math.round(t * 100)
    return `${rgbToHex(rgb[0], rgb[1], rgb[2])} ${percent}%`
  })

  return `linear-gradient(90deg, ${cssStops.join(', ')})`
}
