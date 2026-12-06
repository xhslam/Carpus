import { describe, expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ReasoningCapability } from '@carpus/shared'
import { ReasoningStrengthSlider, getReasoningSliderSelection } from './ReasoningStrengthSlider'

const capability: ReasoningCapability = {
  source: 'pi-catalog', levels: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'], defaultLevel: 'high',
}

describe('推理强度滑杆', () => {
  test('Given 模型支持 minimal When 渲染 Then 标题与当前档位使用中文文案', () => {
    const html = renderToStaticMarkup(<ReasoningStrengthSlider capability={capability} thinkingLevel="minimal" onThinkingLevelChange={() => {}} />)
    expect(html).toContain('推理强度')
    expect(html).toContain('最小')
    expect(html).toContain('ces-ag-effort-row')
    expect(html).toContain('ces-inline')
  })

  test('Given 模型不允许关闭且存有 off When 渲染 Then 显示有效档位而非不受支持的档位', () => {
    const html = renderToStaticMarkup(<ReasoningStrengthSlider capability={capability} thinkingLevel="off" onThinkingLevelChange={() => {}} />)
    expect(html).toContain('高')
    expect(html).not.toContain('关闭')
    expect(html).not.toContain('NaN')
  })

  test('Given 只支持一个档位 When 渲染 Then 仍给出轨道容器供上游按锁定态渲染', () => {
    const html = renderToStaticMarkup(<ReasoningStrengthSlider capability={{ ...capability, levels: ['high'] }} thinkingLevel="high" onThinkingLevelChange={() => {}} />)
    expect(html).toContain('ces-inline')
    expect(html).not.toContain('NaN')
  })

  test('Given 用户拖动到各刻度 When 解析提交值 Then 仅返回模型支持的档位', () => {
    for (let index = 0; index < capability.levels.length; index += 1) {
      expect(getReasoningSliderSelection(capability.levels, index)).toBe(capability.levels[index])
    }
    for (const position of [undefined, -1, 99, 1.5, NaN]) {
      expect(getReasoningSliderSelection(capability.levels, position)).toBeUndefined()
    }
  })

  test('Given 渲染推理面板 When 尚未提交交互 Then 不调用持久化回调', () => {
    const selected: string[] = []
    const html = renderToStaticMarkup(<ReasoningStrengthSlider capability={capability} thinkingLevel="max" onThinkingLevelChange={(level) => selected.push(level)} />)
    expect(selected).toEqual([])
    expect(html).toContain('最大')
  })

  test('Given Claude 模型 When 渲染 Then 标记为点阵主题且不注入自定义星云配色', () => {
    const html = renderToStaticMarkup(<ReasoningStrengthSlider modelId="claude-sonnet-4.5" capability={capability} thinkingLevel="high" onThinkingLevelChange={() => {}} />)
    expect(html).toContain('data-reasoning-family="claude"')
    expect(html).toContain('data-reasoning-element="sonnet"')
    expect(html).not.toContain('--ces-energy-bg')
  })

  test('Given DeepSeek 模型 When 渲染 Then 使用 Codex 星云结构并注入专属配色变量', () => {
    const html = renderToStaticMarkup(<ReasoningStrengthSlider modelId="deepseek-v4-pro" capability={{ ...capability, levels: ['off', 'low', 'high'], defaultLevel: 'high' }} thinkingLevel="off" onThinkingLevelChange={() => {}} />)
    expect(html).toContain('data-reasoning-family="codex"')
    expect(html).toContain('data-reasoning-element="deepseek"')
    expect(html).toContain('--ces-energy-bg')
    expect(html).toContain('关闭')
  })
})
