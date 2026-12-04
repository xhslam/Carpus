import type { TurnFileDiffRequest } from '@carpus/shared'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { createElectronRendererHarness, type ElectronRendererHarness } from '../../../test-utils/electron-renderer'

const fixture = String.raw`
  import React from 'react'
  import { createRoot } from 'react-dom/client'
  import { Provider, createStore, useAtomValue } from 'jotai'
  import { PreviewPanel } from '@/components/diff/PreviewPanel'
  import { TooltipProvider } from '@/components/ui/tooltip'
  import { themeModeAtom } from '@/atoms/theme'
  import { TurnFileChangesSummary } from '@/components/agent/TurnFileChangesSummary'
  import { BasePathsProvider, Message, MessageContent } from '@/components/ai-elements/message'
  import { Conversation, ConversationContent } from '@/components/ai-elements/conversation'
  import { previewFileMapAtom } from '@/atoms/preview-atoms'
  import { activeOnDemandOverlayAtom } from '@/atoms/on-demand-base-atoms'
  import '@/styles/globals.css'

  const store = createStore()
  const paths = ['src/file.ts', 'src/second.ts', 'src/third.ts', 'src/fourth.ts', 'src/' + 'longfilename'.repeat(48) + '.ts']
  const files = paths.map(path => ({ path: '/project/' + path, additions: 1, deletions: 1, created: false }))
  const result = { files, coveredToolIds: paths.map((_, i) => 'edit-' + i), canUndo: true, undone: false }
  let undone = 0
  const requests = []
  const stable = n => Array.from({ length: n }, (_, i) => 'const original' + i + ' = ' + i + ';').join('\n')
  const before = stable(80) + '\n'
  const after = stable(80).replace('const original46 = 46;', 'const firstChange = 460;').replace('const original63 = 63;', 'const secondChange = 630;') + '\n'
  window.electronAPI = {
    getTurnFileChanges: async request => { if (request.sessionId !== 's') throw new Error('unexpected Carpus session'); return result },
    getTurnFileDiff: async request => {
      requests.push(request)
      return request.sessionId === 's' && request.filePath === '/project/src/file.ts' && request.toolIds.join() === 'edit-0'
        ? { oldContent: before, newContent: after }
        : null
    },
    getDefaultAppForFile: async () => null,
    resolveAndReadFile: async path => ({ resolvedPath: path, content: 'const ordinaryPreview = true;' }),
    undoTurnFileChanges: async () => { undone++; return { ...result, canUndo: false, undone: true } },
  }
  const messages = [
    { type: 'assistant', message: { content: [
      ...paths.map((path, i) => ({ type: 'tool_use', id: 'edit-' + i, name: 'Edit', input: { file_path: path } })),
      { type: 'tool_use', id: 'failed', name: 'Write', input: { file_path: 'failed.ts' } },
    ] } },
    { type: 'user', message: { content: [
      ...paths.map((_, i) => ({ type: 'tool_result', tool_use_id: 'edit-' + i })),
      { type: 'tool_result', tool_use_id: 'failed', is_error: true },
    ] } },
  ]
  const button = label => Array.from(document.querySelectorAll('button')).find(node => node.textContent.trim() === label)
  const until = async predicate => {
    for (let i = 0; i < 400; i++) {
      if (predicate()) return
      await new Promise(resolve => setTimeout(resolve, 15))
    }
    throw new Error(previewError ?? document.body.innerText)
  }
  const logError = console.error
  let previewError
  console.error = (...args) => { previewError = args.map(String).join(' '); logError(...args) }
  const h = React.createElement
  function TestPreview() {
    const file = useAtomValue(previewFileMapAtom).get('s')
    return h('aside', { id: 'file-preview', className: 'h-[280px] w-[420px]' },
      file && h(TooltipProvider, null, h(PreviewPanel, { sessionId: 's', file, onClose: () => {} })))
  }
  const previewRoot = document.body.appendChild(document.createElement('div'))
  createRoot(previewRoot).render(h(Provider, { store }, h(TestPreview)))
  createRoot(document.getElementById('root')).render(h(Provider, { store },
    h(BasePathsProvider, { sessionId: 's', basePaths: ['/project'] },
      h('div', { className: 'flex h-[280px] min-w-0' },
        h(Conversation, null, h(ConversationContent, null,
          h(Message, { from: 'assistant' }, h(MessageContent, null,
            h('div', { id: 'answer-column' }, '任务已完成。'.repeat(60)),
            h(TurnFileChangesSummary, { basePath: '/project', turnMessages: messages })))))))))
  window.measureCardAlignment = async () => {
    await until(() => document.querySelector('[aria-label="本轮文件变更"]'))
    const card = document.querySelector('[aria-label="本轮文件变更"]')
    button('展开文件').click()
    await until(() => button('收起文件'))
    const output = document.getElementById('answer-column')
    const root = document.getElementById('root')
    const viewport = document.querySelector('[data-conversation-scroll-viewport]')
    return [820, 340, 240].map(width => {
      root.style.width = width + 'px'
      const cardRect = card.getBoundingClientRect()
      const outputRect = output.getBoundingClientRect()
      viewport.scrollLeft = 100
      return {
        left: Math.abs(cardRect.left - outputRect.left) < 1,
        right: Math.abs(cardRect.right - outputRect.right) < 1,
        horizontalLock: viewport.scrollWidth === viewport.clientWidth && viewport.scrollLeft === 0 && getComputedStyle(viewport).overscrollBehaviorX === 'none',
        verticalScroll: viewport.scrollHeight > viewport.clientHeight,
      }
    })
  }
  window.exerciseDiff = async () => {
    await until(() => button('撤销') && !button('撤销').disabled)
    button('展开文件').click()
    await until(() => button('收起文件'))
    const clickFile = name => document.querySelector('[title="查看文件：src/' + name + '.ts"]').click()
    const pane = document.querySelector('#file-preview')
    const shadow = () => pane.querySelector('[aria-label="本轮改动"] diffs-container')?.shadowRoot
    const added = () => shadow()?.querySelector('[data-line][data-line-type="change-addition"]')
    const removed = () => shadow()?.querySelector('[data-line][data-line-type="change-deletion"]')
    const jump = () => {
      const viewport = pane.querySelector('.diff-scroll')
      if (!viewport || viewport.scrollTop < 100 || !removed()) return false
      const viewportBounds = viewport.getBoundingClientRect()
      const row = removed().getBoundingClientRect()
      return row.top >= viewportBounds.top && row.bottom <= viewportBounds.bottom
    }
    const openAndJump = async () => {
      const previous = pane.querySelector('.diff-scroll')
      if (previous) previous.scrollTop = 0
      clickFile('file')
      let background
      await until(() => {
        const viewport = pane.querySelector('.diff-scroll')
        const addition = added(), deletion = removed()
        if (viewport === previous || !addition?.textContent.includes('firstChange') || !deletion || !jump()) return false
        background = [addition, deletion].map(row => getComputedStyle(row).backgroundColor)
        return true
      })
      return background
    }
    const colors = []
    for (const theme of ['light', 'dark']) {
      store.set(themeModeAtom, theme)
      document.documentElement.classList.toggle('dark', theme === 'dark')
      const background = await openAndJump()
      const [green, red] = background.map(value => value.match(/\d+(?:\.\d+)?/g)?.map(Number))
      colors.push(green[1] > green[0] && red[0] > red[1] && green[3] > 0 && red[3] > 0)
      await openAndJump()
    }
    const request = requests[0]
    clickFile('second')
    await until(() => !pane.querySelector('[aria-label="本轮改动"]') && pane.querySelector('diffs-container')?.shadowRoot?.textContent.includes('ordinaryPreview'))
    return { request, colors, fallback: requests.at(-1).filePath }
  }
  window.exercise = async () => {
    await until(() => button('撤销') && !button('撤销').disabled)
    const list = document.querySelector('section ul')
    const edited = document.body.innerText.includes('已编辑 5 个文件') && !list.textContent.includes('failed.ts')
    const card = list.closest('section')
    const lightBorder = getComputedStyle(card).borderTopColor
    document.documentElement.classList.add('dark')
    const darkBorder = getComputedStyle(card).borderTopColor
    document.documentElement.classList.remove('dark')
    const themedBorder = lightBorder !== darkBorder && getComputedStyle(card).borderTopWidth === '1px'
    const initiallyCollapsed = button('展开文件')?.getAttribute('aria-expanded') === 'false' && getComputedStyle(list).display === 'none'
    button('展开文件').click()
    await until(() => button('收起文件')?.getAttribute('aria-expanded') === 'true')
    const expandedRows = list.children.length
    list.querySelector('button').click()
    const previewPath = store.get(previewFileMapAtom).get('s')?.filePath
    button('收起文件').click()
    await until(() => button('展开文件')?.getAttribute('aria-expanded') === 'false' && getComputedStyle(list).display === 'none')
    store.set(activeOnDemandOverlayAtom, 'files')
    button('查看变更').click()
    const openedChanges = store.get(activeOnDemandOverlayAtom) === 'changes'
    button('查看变更').click()
    const keptChangesOpen = store.get(activeOnDemandOverlayAtom) === 'changes' && !document.querySelector('[role="dialog"]')
    button('撤销').click()
    await until(() => button('取消'))
    button('取消').click()
    await until(() => !document.querySelector('[role="alertdialog"]'))
    const cancelled = undone === 0
    button('撤销').click()
    await until(() => button('确认撤销'))
    button('确认撤销').click()
    await until(() => document.body.innerText.includes('已撤销'))
    return { edited, previewPath, openedChanges, keptChangesOpen, cancelled, undone, initiallyCollapsed, expandedRows, themedBorder }
  }
`

let renderer: ElectronRendererHarness
beforeAll(async () => { renderer = await createElectronRendererHarness(fixture) }, 180_000)
afterAll(async () => { await renderer?.dispose() })

test('任务完成后文件列表默认收起，展开可预览且保留查看变更和撤销', async () => {
  expect(await renderer.run<{ edited: boolean; previewPath: string; openedChanges: boolean; keptChangesOpen: boolean; cancelled: boolean; undone: number; initiallyCollapsed: boolean; expandedRows: number; themedBorder: boolean }>('return await window.exercise()')).toEqual({
    edited: true, previewPath: '/project/src/file.ts', openedChanges: true, keptChangesOpen: true, cancelled: true, undone: 1,
    initiallyCollapsed: true,
    expandedRows: 5, themedBorder: true,
  })
}, 30_000)


test('宽窄对话列中卡片与正文对齐，长文件名不会使对话横向滚动', async () => {
  const alignment = await renderer.run<Array<{ left: boolean; right: boolean; horizontalLock: boolean; verticalScroll: boolean }>>('return await window.measureCardAlignment()')
  expect(alignment).toEqual(Array(3).fill({ left: true, right: true, horizontalLock: true, verticalScroll: true }))
}, 30_000)


test('点击文件后定位本轮首处改动，深浅主题均区分新增与删除，缺少快照时正常预览', async () => {
  const result = await renderer.run<{ request: TurnFileDiffRequest; colors: boolean[]; fallback: string }>('return await window.exerciseDiff()')
  expect(result).toEqual({
    request: { sessionId: 's', filePath: '/project/src/file.ts', toolIds: ['edit-0'] },
    colors: [true, true],
    fallback: '/project/src/second.ts',
  })
}, 30_000)
