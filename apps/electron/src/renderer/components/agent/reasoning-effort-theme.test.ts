import { describe, expect, test } from 'bun:test'
import { getEffortThemeVariables, resolveEffortTheme } from './reasoning-effort-theme'

describe('推理强度主题映射', () => {
  test('Given 主流模型 ID When 解析主题 Then 按模型族分配三套主题与专属元素', () => {
    expect(resolveEffortTheme('claude-opus-4.5')).toMatchObject({ family: 'claude', palette: { id: 'opus' } })
    expect(resolveEffortTheme('claude-sonnet-4.5')).toMatchObject({ family: 'claude', palette: { id: 'sonnet' } })
    expect(resolveEffortTheme('claude-haiku-4.5')).toMatchObject({ family: 'claude', palette: { id: 'haiku' } })
    expect(resolveEffortTheme('gemini-3-pro')).toMatchObject({ family: 'gemini', palette: { id: 'flash' } })
    expect(resolveEffortTheme('gpt-5.5')).toMatchObject({ family: 'codex', palette: { id: 'codex' } })
    expect(resolveEffortTheme('grok-4')).toMatchObject({ family: 'codex', palette: { id: 'grok' } })
    expect(resolveEffortTheme('kimi-k3')).toMatchObject({ family: 'codex', palette: { id: 'kimi' } })
    expect(resolveEffortTheme('MiniMax-M2')).toMatchObject({ family: 'codex', palette: { id: 'minimax' } })
    expect(resolveEffortTheme('qwen3-max')).toMatchObject({ family: 'codex', palette: { id: 'qwen' } })
    expect(resolveEffortTheme('glm-5.3')).toMatchObject({ family: 'codex', palette: { id: 'glm' } })
    expect(resolveEffortTheme('MiMo-7B')).toMatchObject({ family: 'codex', palette: { id: 'mimo' } })
    expect(resolveEffortTheme('deepseek-v4-pro')).toMatchObject({ family: 'codex', palette: { id: 'deepseek' } })
  })

  test('Given 未知或空模型 When 解析主题 Then 回退到参考项目默认 Codex 配色', () => {
    for (const modelId of [undefined, '', '   ', 'my-private-model']) {
      const theme = resolveEffortTheme(modelId)
      expect(theme.family).toBe('codex')
      expect(theme.palette.id).toBe('codex')
    }
  })

  test('Given 默认 Codex 配色 When 生成 CSS 变量 Then 不覆盖参考项目原样视觉', () => {
    expect(getEffortThemeVariables(resolveEffortTheme('gpt-5.5').palette)).toEqual({})
    expect(getEffortThemeVariables(resolveEffortTheme('claude-opus-4.5').palette)).toEqual({})
  })

  test('Given 自定义厂商配色 When 生成 CSS 变量 Then 提供能量层与星尘颜色', () => {
    const variables = getEffortThemeVariables(resolveEffortTheme('qwen3-max').palette)
    expect(variables['--ces-energy-bg']).toContain('linear-gradient(90deg')
    expect(variables['--ces-star-color']).toMatch(/^rgb\(\d+, \d+, \d+\)$/)
    expect(variables['--ces-star-glow']).toMatch(/^rgba\(\d+, \d+, \d+, 0\.95\)$/)
  })
})
