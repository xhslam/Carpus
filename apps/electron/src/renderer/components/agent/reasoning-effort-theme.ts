import { motionThemes as rawMotionThemes } from './effort/motion-themes.mjs'
import { createUpstreamEffort as rawCreateUpstreamEffort } from './effort/upstream-effort.mjs'

/** 参考实现（agy-capsule，MIT）导出的调色板结构；此处显式声明，避免依赖 JS 推断。 */
export interface EffortPalette {
  readonly id: string
  readonly family: 'gemini' | 'claude' | 'codex'
  readonly stops: readonly string[]
  readonly accent: string
  readonly accentLow: string
  readonly accentMax: string
  readonly back: readonly number[]
  readonly core: readonly number[]
  readonly glow: readonly number[]
  readonly sec: readonly number[]
  readonly speedMul: number
}

export interface EffortTheme {
  readonly family: 'gemini' | 'claude' | 'codex'
  readonly palette: EffortPalette
}

export interface EffortSeatLevel {
  readonly effort: string
  readonly label: string
}

/** 上游滑杆读取的档位席位；字段可在运行期原地更新后再调用 refresh()。 */
export interface EffortSeat {
  baseName: string
  currentEffort: string
  effortLevels: EffortSeatLevel[]
  locked?: boolean
  selectEffort(item: EffortSeatLevel | string, index: number): void
}

export interface EffortVisualInfo {
  readonly index: number
  readonly count: number
  readonly label: string
  readonly effort: string
  readonly isMax: boolean
  readonly locked: boolean
  readonly theme: string
  readonly energy: number
  readonly pct: number
}

export interface MountEffortOptions {
  container: HTMLElement
  row?: HTMLElement
  valueElement?: HTMLElement
  seat: EffortSeat
  caption?: string
  onVisualChange?: (info: EffortVisualInfo) => void
}

export interface MountedEffortSlider {
  unmount(): void
  refresh(): void
}

interface MotionThemesApi {
  resolveThemeFamily(baseName: string, themePref?: string): 'gemini' | 'claude' | 'codex'
  resolvePalette(baseName: string, themePref?: string): EffortPalette
}

interface UpstreamEffortApi {
  mountCodexEffortSlider(options: MountEffortOptions): MountedEffortSlider
}

let themesSingleton: MotionThemesApi | null = null
let effortSingleton: UpstreamEffortApi | null = null

function motionApi(): MotionThemesApi {
  themesSingleton ??= (rawMotionThemes as unknown as () => MotionThemesApi)()
  return themesSingleton
}

function effortApi(): UpstreamEffortApi {
  effortSingleton ??= (rawCreateUpstreamEffort as unknown as () => UpstreamEffortApi)()
  return effortSingleton
}

/**
 * 仅按模型 ID 解析主题与调色板，不改动 capability 或请求参数。
 * Claude 走点阵，Google 走元素流体，其余厂商走 Codex 星云结构并各用一套配色。
 */
export function resolveEffortTheme(modelId: string | undefined): EffortTheme {
  const baseName = modelId?.trim() ?? ''
  const themes = motionApi()
  return {
    family: themes.resolveThemeFamily(baseName, 'auto'),
    palette: themes.resolvePalette(baseName, 'auto'),
  }
}

/** 在弹层打开期间挂载上游滑杆；卸载即停止全部帧循环与 Canvas 绘制。 */
export function mountEffortSlider(options: MountEffortOptions): MountedEffortSlider {
  return effortApi().mountCodexEffortSlider(options)
}

/**
 * 自定义 codex 调色板需要覆盖能量层与星尘颜色；默认 Codex 配色保持参考项目原样。
 * 返回值直接作为 CSS 变量写到轨道行上。
 */
export function getEffortThemeVariables(palette: EffortPalette): Record<string, string> {
  if (palette.family !== 'codex' || palette.id === 'codex') return {}
  const [s0 = palette.accentLow, s1 = palette.accent, s2 = palette.accent, s3 = palette.accentMax] = palette.stops
  const [r = 255, g = 255, b = 255] = palette.glow
  return {
    '--ces-energy-bg': `linear-gradient(90deg, ${s0} 0%, ${s1} 30%, ${s2} 62%, ${s3} 100%)`,
    '--ces-star-color': `rgb(${r}, ${g}, ${b})`,
    '--ces-star-glow': `rgba(${r}, ${g}, ${b}, 0.95)`,
  }
}
