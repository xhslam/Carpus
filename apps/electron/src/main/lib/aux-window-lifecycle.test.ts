import { describe, expect, test } from 'bun:test'
import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { WINDOWS_AGENT_ISLAND_IPC_CHANNELS } from '../../types'
import type { NativeAgentIslandSnapshot } from '@carpus/shared'
import { loadIsolatedModule } from '../../test-utils/isolated-module'
import { calculateHoverWindowBounds } from '../agent-status-hover-bounds'
import { shouldPrewarmDesktopWindow } from './desktop-window-performance'

const bounds = { x: 30, y: 45, width: 20, height: 20 }
const display = { workArea: { x: 0, y: 0, width: 800, height: 600 } }

function fixture(mode?: string) {
  const windows: FakeWindow[] = []
  const timers = new Map<number, { delay: number; callback: () => void }>()
  let serial = 0
  class FakeWindow extends EventEmitter {
    visible = false
    destroyed = false
    webContents = Object.assign(new EventEmitter(), {
      id: windows.length + 1,
      send: (...args: unknown[]) => this.sent.push(args),
    })
    sent: unknown[][] = []
    constructor() { super(); windows.push(this) }
    loadFile(): Promise<void> { return Promise.resolve() }
    isVisible(): boolean { return this.visible }
    isDestroyed(): boolean { return this.destroyed }
    setBounds(): void { /* 与生命周期无关 */ }
    focus(): void { /* 与生命周期无关 */ }
    show(): void { this.visible = true }
    showInactive(): void { this.show() }
    hide(): void { this.visible = false }
    destroy(): void { this.hide(); this.destroyed = true; this.emit('closed') }
  }
  const deps = {
    electron: { app: { isPackaged: true }, BrowserWindow: FakeWindow, screen: {
      getCursorScreenPoint: () => ({ x: 0, y: 0 }), getDisplayNearestPoint: () => display,
    } },
    path: { join },
    'node:path': { join },
    '../types': { WINDOWS_AGENT_ISLAND_IPC_CHANNELS },
    './agent-status-hover-bounds': { calculateHoverWindowBounds },
    './lib/desktop-window-performance': { shouldPrewarmDesktopWindow },
  }
  const globals = {
    process: { env: { CARPUS_PREWARM_AUX_WINDOWS: mode } },
    setTimeout(callback: () => void, delay: number) {
      timers.set(++serial, { callback, delay }); return serial
    },
    clearTimeout(id: number) { timers.delete(id) },
  }
  return {
    windows,
    load<T>(relative: string) { return loadIsolatedModule<T>(join(import.meta.dir, relative), deps, globals) },
    runTimers(delay: number) {
      for (const [id, timer] of [...timers]) {
        if (timer.delay === delay && timers.delete(id)) timer.callback()
      }
    },
  }
}

const taskSnapshot = { state: { sessions: [{ sessionId: 'test-session' }] } } as NativeAgentIslandSnapshot

describe('Given 辅助窗口默认按需加载', () => {
  test('When 快捷键在首帧前按两次 Then 不晚弹，下一次立即显示；附件对话框失焦不关闭', () => {
    const f = fixture()
    const quick = f.load<typeof import('./quick-task-window')>('quick-task-window.ts')
    expect(f.windows).toHaveLength(0)
    quick.toggleQuickTaskWindow()
    quick.toggleQuickTaskWindow()
    const [window] = f.windows
    if (!window) throw new Error('预期辅助窗口已创建')
    window.emit('ready-to-show')
    expect(window.visible).toBe(false)
    quick.toggleQuickTaskWindow()
    expect(window.visible).toBe(true)
    expect(window.sent).toEqual([['quick-task:focus']])
    quick.setQuickTaskDialogActive(true)
    window.emit('blur')
    expect(window.visible).toBe(true)
    quick.setQuickTaskDialogActive(false)
    window.emit('blur')
    expect(window.visible).toBe(false)
    quick.toggleQuickTaskWindow()
    expect(f.windows).toHaveLength(1)
    expect(window.visible).toBe(true)
  })

  test('When 托盘冷加载中鼠标离开 Then 就绪不显示；重新悬浮推送快照，之后隐藏回收', () => {
    const f = fixture()
    const { AgentStatusHoverWindow } = f.load<typeof import('../agent-status-hover-window')>('../agent-status-hover-window.ts')
    const hover = new AgentStatusHoverWindow()
    hover.onTrayMouseEnter(bounds)
    f.runTimers(300)
    expect(f.windows).toHaveLength(0)
    hover.updateSnapshot(taskSnapshot)
    hover.onTrayMouseEnter(bounds)
    f.runTimers(300)
    const [window] = f.windows
    if (!window) throw new Error('预期辅助窗口已创建')
    hover.onRendererReady(window.webContents.id + 1)
    expect(window.visible).toBe(false)
    hover.onTrayMouseLeave()
    hover.onRendererReady(window.webContents.id)
    expect(window.visible).toBe(false)
    expect(window.sent).toHaveLength(0)
    hover.onTrayMouseEnter(bounds)
    f.runTimers(300)
    expect(window.visible).toBe(true)
    expect(window.sent).toEqual([[WINDOWS_AGENT_ISLAND_IPC_CHANNELS.PUSH_SNAPSHOT, taskSnapshot]])
    hover.onTrayMouseLeave()
    f.runTimers(1_500)
    expect(window.visible).toBe(false)
    f.runTimers(30_000)
    expect(window.destroyed).toBe(true)
  })

  test('When 开启 A/B 预热 Then 悬浮窗隐藏后保留以还原原基线', () => {
    const f = fixture('all')
    const { AgentStatusHoverWindow } = f.load<typeof import('../agent-status-hover-window')>('../agent-status-hover-window.ts')
    const hover = new AgentStatusHoverWindow()
    hover.ensureCreated()
    const [window] = f.windows
    if (!window) throw new Error('预期辅助窗口已创建')
    hover.onRendererReady(window.webContents.id)
    f.runTimers(30_000)
    expect(window.destroyed).toBe(false)
    hover.dispose()
    expect(window.destroyed).toBe(true)
  })
})
