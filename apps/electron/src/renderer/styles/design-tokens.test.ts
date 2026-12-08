import { describe, expect, test } from 'bun:test'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { relative, resolve, sep } from 'node:path'
import postcss from 'postcss'

const tokenPath = resolve(import.meta.dir, 'design-tokens.css')
const palette = new Set(['#1f1e1d', '#262624', '#30302e', '#f0eee6', '#b0aea5', '#85837b', '#d97757', '#faf9f5', '#ffffff', '#141413', '#5e5d59', '#8a887f', '#1e3a8a', '#3156a3'])

const repository = resolve(import.meta.dir, '../../../../../')
const featurePalettes = JSON.parse(readFileSync(
  resolve(import.meta.dir, 'design-color-inventory.json'),
  'utf8',
)) as Record<string, { readonly reason: string; readonly literals: readonly string[] }>

// 对固有像素色、终端配色和效果色，冻结精确字面量及其出现次数，不跳过整份文件。
const colorLiteral = /(?:['"`]|:\s*)(#[\da-f]{3,8}\b)|(?:rgba?|hsla?)\(\s*\d(?:(?:[^()\r\n]|\([^()\r\n]*\))*\))?|(?:text|bg|border|ring|fill|stroke)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d+|(?:stroke|fill)=["'](?:white|black)["']/gi

function localColorLiterals(source: string): string[] {
  const code = source.split('\n').filter(line => !/^\s*(?:\/\/|\*|\/\*)/.test(line)).join('\n')
  return [...code.matchAll(colorLiteral)].map(match => (match[1] ?? match[0]).trim().toLowerCase()).sort()
}

describe('Given 使用指定暖色板与深蓝背景交互色的全局设计令牌', () => {
  test('When 读取颜色单一源 Then 只包含指定色值且包含完整亮暗映射', () => {
    expect(existsSync(tokenPath)).toBe(true)
    const css = readFileSync(tokenPath, 'utf8')
    const colors = [...css.matchAll(/#[\da-f]{6}\b/gi)].map(match => match[0].toLowerCase())
    expect(new Set(colors)).toEqual(palette)
    const rules = new Map<string, Map<string, string>>()
    postcss.parse(css).walkRules(rule => {
      const declarations = new Map<string, string>()
      rule.walkDecls(decl => { declarations.set(decl.prop, decl.value) })
      rules.set(rule.selector, declarations)
    })
    expect(rules.get(':root')?.get('--background')).toBe('var(--palette-light-background-hsl)')
    expect(rules.get('.dark')?.get('--background')).toBe('var(--palette-dark-background-hsl)')
    expect(rules.get('.dark')?.get('--border')).toBe('var(--palette-light-background-hsl) / 0.08')
    expect(rules.get(':root')?.get('--border')).toBe('var(--palette-light-text-hsl) / 0.08')
    expect(rules.get(':root')?.get('--background-interaction')).toBe('var(--palette-light-background-interaction-hsl)')
    expect(rules.get('.dark')?.get('--background-interaction')).toBe('var(--palette-dark-background-interaction-hsl)')
    expect(rules.get(':root')?.get('--primary')).toBe('var(--palette-accent-hsl)')
  })

  test('When 检查应用自有 UI 源码 Then 仅有明确记录的局部功能色，禁止引入新的硬编码颜色', () => {
    const roots = [resolve(import.meta.dir, '..'), resolve(repository, 'packages/ui/src')]
    const observed: Record<string, readonly string[]> = {}
    function inspect(directory: string): void {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const path = resolve(directory, entry.name)
        if (entry.isDirectory()) { if (entry.name !== 'vmark') inspect(path); continue }
        // 保持 VMark 移植、alpha 遮罩及上游智能 UI 宿主映射的原有边界。
        if (!/\.(?:ts|tsx|css)$/.test(entry.name) || /\.(?:test|spec)\./.test(entry.name) || ['design-tokens.css', 'scroll-fade-policy.ts', 'intelligent-ui.css'].includes(entry.name)) continue
        const literals = localColorLiterals(readFileSync(path, 'utf8'))
        if (literals.length > 0) observed[relative(repository, path).split(sep).join('/')] = literals
      }
    }
    for (const root of roots) inspect(root)
    const approved = Object.fromEntries(
      Object.entries(featurePalettes).map(([path, { literals }]) => [path, literals]),
    )
    expect(observed).toEqual(approved)
  })

  test('When 校验局部功能色 Then 重复色值仍计数且区分不同透明度', () => {
    expect(localColorLiterals(`'rgba(0, 1, 2, 0.1)'; 'rgba(0, 1, 2, 0.2)'; '#F00'; '#f00'`))
      .toEqual(['#f00', '#f00', 'rgba(0, 1, 2, 0.1)', 'rgba(0, 1, 2, 0.2)'])
  })

  test('When 组件消费颜色 Then CSS 中不再出现独立色值或冷灰覆盖', () => {
    const paths = ['globals.css', '../components/agent/process-timeline.css', '../components/welcome/code-field-background.css']
    for (const path of paths) {
      const css = readFileSync(resolve(import.meta.dir, path), 'utf8')
      const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '')
      expect(withoutComments).not.toMatch(/#[\da-f]{3,8}\b|\b(?:rgba?|hsla?|oklch)\(\s*\d/i)
    }
  })
})
