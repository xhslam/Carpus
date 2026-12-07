import { describe, expect, test } from 'bun:test'
import type { AgentSessionTreeItem } from './collapsed-agent-rail'
import { createAgentSendGuard, getAgentSendRecoveryState, isAgentDraftUnchanged } from './agent-send-draft-recovery'
import { buildImageCommentPrompt, calculateCenteredAspectCrop } from './image-editing'
import { migrateLegacyRendererStorage } from './legacy-storage-migration'
import { getProjectPreviewSessions, SIDEBAR_PROJECT_PREVIEW_LIMIT } from './sidebar-project-preview'

function* sequences<T>(alphabet: readonly T[], length: number): Generator<T[]> {
  if (length === 0) {
    yield []
    return
  }
  for (const head of alphabet) {
    for (const suffix of sequences(alphabet, length - 1)) yield [head, ...suffix]
  }
}

describe('Given 已修复的渲染层行为', () => {
  test('When 草稿内容、富文本或任一版本不一致 Then 不允许覆盖当前草稿', () => {
    const languages = ['普通话', 'hello 🌱', ' a → b → a '] as const
    for (const text of languages) {
      const before = { text, html: `<p>${text}</p>`, editVersion: 8, syncVersion: 13 }
      for (let mask = 0; mask < 16; mask += 1) {
        const after = {
          text: mask & 1 ? text + '。' : text,
          html: mask & 2 ? `<p><b>${text}</b></p>` : before.html,
          editVersion: before.editVersion + ((mask & 4) ? 1 : 0),
          syncVersion: before.syncVersion + ((mask & 8) ? 1 : 0),
        }
        expect(isAgentDraftUnchanged(before, after), `mask=${mask}`).toBe(mask === 0)
      }
    }
  })

  test('When 两个会话交错开始、完成或收到旧回复 Then 当前请求只由其原令牌结束', () => {
    const actions = ['开始甲', '开始乙', '完成甲', '完成乙', '甲旧回复', '乙旧回复', '跨会话回复'] as const
    for (const trace of sequences(actions, 4)) {
      const guard = createAgentSendGuard()
      const expected: Record<'甲' | '乙', number | null> = { 甲: null, 乙: null }
      const tokens: Record<'甲' | '乙', symbol[]> = { 甲: [], 乙: [] }

      for (const action of trace) {
        const side = action.includes('乙') ? '乙' : '甲'
        if (action.startsWith('开始')) {
          const token = guard.begin(side)
          if (expected[side] === null) {
            expect(token, trace.join(' → ')).not.toBeNull()
            expected[side] = tokens[side].length
            tokens[side].push(token!)
          } else {
            expect(token, trace.join(' → ')).toBeNull()
          }
        } else if (action === '跨会话回复') {
          if (tokens.乙[0]) guard.finish('甲', tokens.乙[0])
          if (tokens.甲[0]) guard.finish('乙', tokens.甲[0])
        } else {
          const index = action.includes('旧') ? 0 : tokens[side].length - 1
          const token = tokens[side][index]
          if (token) guard.finish(side, token)
          if (expected[side] === index) expected[side] = null
        }
        expect(guard.isPending('甲'), trace.join(' → ')).toBe(expected.甲 !== null)
        expect(guard.isPending('乙'), trace.join(' → ')).toBe(expected.乙 !== null)
      }
    }

    const store = {}, other = {}
    const scoped = getAgentSendRecoveryState(store)
    scoped.guard.begin('甲')
    expect(getAgentSendRecoveryState(store).guard.isPending('甲')).toBe(true)
    expect(getAgentSendRecoveryState(other).guard.isPending('甲')).toBe(false)
  })

  test('When 旧版缓存以任意顺序出现 Then 新选择优先、旧值原样保留，且重复运行不再写入', () => {
    for (const separator of ['-', ':']) {
      for (const newValue of [null, '', '用户选的新配置']) {
        for (const failed of [false, true]) {
          for (const reverse of [false, true]) {
            const key = `carpus${separator}layout`
            const legacy: [string, string][] = [
              [`proma${separator}layout`, '较旧的布局'],
              [`gamma${separator}layout`, '最近的旧布局'],
              [`gamma${separator}theme`, '暗色'],
              ['unrelated-layout', '别的应用'],
            ]
            if (reverse) legacy.reverse()
            const rows = new Map(legacy)
            if (newValue !== null) rows.set(key, newValue)
            let attempts = 0
            const storage = {
              get length() { return rows.size },
              key: (index: number) => [...rows.keys()][index] ?? null,
              getItem: (id: string) => rows.get(id) ?? null,
              setItem: (id: string, value: string) => {
                attempts += 1
                if (failed && id === key) throw new Error('配额不足')
                rows.set(id, value)
              },
            }
            migrateLegacyRendererStorage(storage)
            const first = [...rows.entries()]
            const firstAttempts = attempts
            migrateLegacyRendererStorage(storage)
            expect([...rows.entries()]).toEqual(first)
            if (!failed || newValue !== null) expect(attempts).toBe(firstAttempts)
            expect(rows.get(key)).toBe(newValue ?? (failed ? undefined : '最近的旧布局'))
            expect(rows.get(`carpus${separator}theme`)).toBe('暗色')
            for (const [legacyKey, value] of legacy) expect(rows.get(legacyKey)).toBe(value)
          }
        }
      }
    }
  })

  test('When 项目会话预览收起 Then 保留当前会话或其父行，不重复并可恢复完整顺序', () => {
    for (let size = 0; size <= 16; size += 1) {
      const items: AgentSessionTreeItem[] = Array.from({ length: size }, (_, index) => {
        const id = `会话-${index}`
        const session = { id, title: id, workspaceId: 'project', createdAt: index, updatedAt: index }
        return { session, childSessions: [{ ...session, id: `子-${id}`, parentSessionId: id }] }
      })
      const before = items.map(({ session }) => session.id)
      for (const target of [null, '不存在', ...items.flatMap((item) => [item.session.id, item.childSessions[0]!.id])]) {
        const preview = getProjectPreviewSessions(items, target, false)
        const ids = preview.map(({ session }) => session.id)
        const limit = SIDEBAR_PROJECT_PREVIEW_LIMIT
        expect(ids).toHaveLength(Math.min(limit, size))
        expect(new Set(ids).size).toBe(ids.length)
        expect(ids.slice(0, Math.min(limit - 1, size))).toEqual(before.slice(0, Math.min(limit - 1, size)))
        const active = items.find((item) => item.session.id === target || item.childSessions[0]?.id === target)
        if (active) expect(ids).toContain(active.session.id)
        expect(getProjectPreviewSessions(items, target, true).map(({ session }) => session.id)).toEqual(before)
        expect(items.map(({ session }) => session.id)).toEqual(before)
      }
    }
  })

  test('When 图片评论有空行、Unicode 和边界位置 Then 略过空评论且编号和坐标对应', () => {
    const coords = [-0.01, 0, 0.123, 0.5, 0.91, 1, 1.01] as const
    const normalized = ['0.0', '0.0', '12.3', '50.0', '91.0', '100.0', '100.0'] as const
    for (const [ix, x] of coords.entries()) {
      for (const [iy, y] of coords.entries()) {
        for (const blanks of [0, 1, 2]) {
          const comments = [
            ...Array.from({ length: blanks }, (_, index) => ({ id: `empty-${index}`, x, y, text: ' \t ' })),
            { id: '1', x, y, text: ' 修改这里 🌱 ' },
            { id: '2', x: y, y: x, text: '并保留原色' },
          ]
          expect(buildImageCommentPrompt(comments).split('\n').slice(1)).toEqual([
            `1. (x: ${normalized[ix]}%, y: ${normalized[iy]}%) 修改这里 🌱`,
            `2. (x: ${normalized[iy]}%, y: ${normalized[ix]}%) 并保留原色`,
          ])
        }
      }
    }
  })

  test('When 比例和方向变化 Then 裁剪留在图像内、尽量填充，且按像素居中', () => {
    for (const width of [1, 2, 7, 100, 513]) {
      for (const height of [1, 3, 11, 80, 362]) {
        for (const ratio of [0.5, 1, 4 / 3, 16 / 9, 9 / 16, 3]) {
          for (const angle of [0, 90, 180, 270]) {
            const box = calculateCenteredAspectCrop(width, height, ratio, angle)
            expect(box.w).toBeGreaterThan(0)
            expect(box.h).toBeGreaterThan(0)
            expect(box.x).toBeGreaterThanOrEqual(0)
            expect(box.y).toBeGreaterThanOrEqual(0)
            expect(box.x + box.w).toBeLessThanOrEqual(width)
            expect(box.y + box.h).toBeLessThanOrEqual(height)
            expect(Math.abs(box.x * 2 + box.w - width)).toBeLessThanOrEqual(1)
            expect(Math.abs(box.y * 2 + box.h - height)).toBeLessThanOrEqual(1)
            expect(box.w === width || box.h === height).toBe(true)
            const desired = angle % 180 === 0 ? ratio : 1 / ratio
            // 最短边可能只有 1 像素；允许一次像素舍入，不把数学比例误当成光栅精度。
            if (box.h === height && width / height > desired) expect(Math.abs(box.w - height * desired)).toBeLessThanOrEqual(1)
            else if (box.w === width) expect(Math.abs(box.h - width / desired)).toBeLessThanOrEqual(1)
          }
        }
      }
    }
  })
})
