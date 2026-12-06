import * as React from 'react'
import { normalizeReasoningCapabilityLevel } from '@carpus/shared'
import type { AgentThinkingLevel, ReasoningCapability } from '@carpus/shared'
import {
  getEffortThemeVariables,
  mountEffortSlider,
  resolveEffortTheme,
} from './reasoning-effort-theme'
import type { EffortSeat, EffortSeatLevel, MountedEffortSlider } from './reasoning-effort-theme'

const THINKING_LABELS: Record<AgentThinkingLevel, string> = {
  off: '关闭', minimal: '最小', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最大',
}

interface ReasoningStrengthSliderProps {
  modelId?: string
  capability: ReasoningCapability
  thinkingLevel: AgentThinkingLevel
  onThinkingLevelChange: (level: AgentThinkingLevel) => void
}

/** 上游滑杆以刻度索引回调；拒绝空值和越界值，不能持久化不受支持的档位。 */
export function getReasoningSliderSelection(
  levels: readonly AgentThinkingLevel[],
  position: number | undefined,
): AgentThinkingLevel | undefined {
  return position !== undefined && Number.isInteger(position) ? levels[position] : undefined
}

function toSeatLevels(levels: readonly AgentThinkingLevel[]): EffortSeatLevel[] {
  return levels.map((level) => ({ effort: level, label: THINKING_LABELS[level] }))
}

/**
 * 推理强度滑杆：视觉与动效直接复用参考实现（agy-capsule）的胶囊轨道。
 * 组件只在弹层打开期间存在，卸载时上游会停止全部帧循环与 Canvas 绘制。
 */
export function ReasoningStrengthSlider({
  modelId, capability, thinkingLevel, onThinkingLevelChange,
}: ReasoningStrengthSliderProps): React.ReactElement {
  const containerRef = React.useRef<HTMLDivElement>(null)
  const rowRef = React.useRef<HTMLDivElement>(null)
  const valueRef = React.useRef<HTMLSpanElement>(null)
  const mountedRef = React.useRef<MountedEffortSlider | null>(null)
  const seatRef = React.useRef<EffortSeat | null>(null)

  const savedLevel = normalizeReasoningCapabilityLevel(capability, thinkingLevel) ?? capability.defaultLevel
  const levels = capability.levels
  const levelsKey = levels.join(',')
  const commitRef = React.useRef(onThinkingLevelChange)
  commitRef.current = onThinkingLevelChange
  const levelsRef = React.useRef(levels)
  levelsRef.current = levels
  const lastCommittedRef = React.useRef(savedLevel)
  lastCommittedRef.current = savedLevel

  const theme = resolveEffortTheme(modelId)
  const themeVariables = getEffortThemeVariables(theme.palette)

  // 只挂载一次；后续档位/模型变化走下面的同步 effect。
  React.useEffect(() => {
    const container = containerRef.current
    const row = rowRef.current
    const valueElement = valueRef.current
    if (!container || !row || !valueElement) return

    const seat: EffortSeat = {
      baseName: modelId ?? '',
      currentEffort: savedLevel,
      effortLevels: toSeatLevels(levelsRef.current),
      selectEffort(_item, index) {
        const level = getReasoningSliderSelection(levelsRef.current, index)
        // 同一键盘事件可能在父级更新前重复提交，先记录以免重复写入会话。
        if (!level || level === lastCommittedRef.current) return
        lastCommittedRef.current = level
        commitRef.current(level)
      },
    }
    seatRef.current = seat
    const mounted = mountEffortSlider({ container, row, valueElement, seat, caption: '推理强度' })
    mountedRef.current = mounted
    return () => {
      mounted.unmount()
      mountedRef.current = null
      seatRef.current = null
    }
  }, [])

  React.useEffect(() => {
    const seat = seatRef.current
    const mounted = mountedRef.current
    if (!seat || !mounted) return
    seat.baseName = modelId ?? ''
    seat.effortLevels = toSeatLevels(levels)
    seat.currentEffort = savedLevel
    mounted.refresh()
  }, [modelId, savedLevel, levelsKey])

  return (
    <div
      ref={rowRef}
      className="ces-ag-effort-row"
      data-ces-effort-row="true"
      data-reasoning-family={theme.family}
      data-reasoning-element={theme.palette.id}
      style={themeVariables as React.CSSProperties}
    >
      <div className="ces-ag-effort-head">
        <span className="ces-ag-effort-title">推理强度</span>
        <span ref={valueRef} className="ces-ag-effort-value">{THINKING_LABELS[savedLevel]}</span>
      </div>
      <div ref={containerRef} className="ces-inline" />
    </div>
  )
}
