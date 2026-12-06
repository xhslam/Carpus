import { app, BrowserWindow, screen } from 'electron'
import { join } from 'node:path'
import { WINDOWS_AGENT_ISLAND_IPC_CHANNELS } from '../types'
import type { NativeAgentIslandSnapshot } from '@carpus/shared'
import { calculateHoverWindowBounds } from './agent-status-hover-bounds'
import { shouldPrewarmDesktopWindow } from './lib/desktop-window-performance'

const HOVER_WINDOW_WIDTH = 320

const SHOW_DELAY_MS = 300
const TRAY_LEAVE_GRACE_MS = 1500
const HOVER_LEAVE_HIDE_MS = 300
const HIDDEN_IDLE_MS = 30_000

const HEADER_HEIGHT = 50
const ROW_HEIGHT = 72
const EMPTY_HEIGHT = 80
const MAX_HEIGHT = 600
const MAX_VISIBLE_SESSIONS = 10

function calculateHeight(sessionCount: number): number {
  if (sessionCount === 0) return EMPTY_HEIGHT
  const visible = Math.min(sessionCount, MAX_VISIBLE_SESSIONS)
  return Math.min(MAX_HEIGHT, HEADER_HEIGHT + visible * ROW_HEIGHT)
}

export class AgentStatusHoverWindow {
  private win: BrowserWindow | null = null
  private showTimer: ReturnType<typeof setTimeout> | null = null
  private hideTimer: ReturnType<typeof setTimeout> | null = null
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private pendingBounds: Electron.Rectangle | null = null
  private rendererReady = false
  private latestSnapshot: NativeAgentIslandSnapshot | null = null
  private currentHeight = EMPTY_HEIGHT
  private hoverActive = false
  private lastTrayBounds: Electron.Rectangle | null = null

  ensureCreated(): void {
    if (this.win && !this.win.isDestroyed()) return

    this.win = new BrowserWindow({
      width: HOVER_WINDOW_WIDTH,
      height: this.currentHeight,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      skipTaskbar: true,
      alwaysOnTop: true,
      focusable: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      show: false,
      hasShadow: false,
      webPreferences: {
        preload: join(__dirname, 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
      },
    })

    const win = this.win
    win.on('closed', () => {
      if (this.win !== win) return
      this.win = null
      this.rendererReady = false
      this.pendingBounds = null
      this.hoverActive = false
      this.clearHideTimer()
      this.clearIdleTimer()
    })
    win.on('blur', () => this.scheduleHide())
    win.webContents.on('did-start-loading', () => { this.rendererReady = false })
    const load = app.isPackaged
      ? win.loadFile(join(__dirname, 'renderer', 'index.html'), { query: { window: 'agent-status-hover' } })
      : win.loadURL('http://127.0.0.1:5173?window=agent-status-hover')
    void load.catch((error) => {
      if (win.isDestroyed()) return
      console.error('[托盘悬浮窗] 加载失败:', error)
      win.destroy()
    })
  }

  onRendererReady(senderId: number): void {
    if (!this.win || this.win.isDestroyed() || this.win.webContents.id !== senderId) return
    this.rendererReady = true
    if (this.pendingBounds) this.show(this.pendingBounds)
    else if (this.win.isVisible()) this.pushSnapshot()
    else this.scheduleIdleRelease()
  }

  onTrayMouseEnter(bounds: Electron.Rectangle): void {
    this.clearHideTimer()

    if (this.win && !this.win.isDestroyed() && this.win.isVisible()) {
      this.pushSnapshot()
      return
    }

    this.clearShowTimer()
    this.showTimer = setTimeout(() => {
      this.showTimer = null
      this.show(bounds)
    }, SHOW_DELAY_MS)
  }

  onTrayMouseMove(bounds: Electron.Rectangle): void {
    this.clearHideTimer()

    if (this.win && !this.win.isDestroyed() && this.win.isVisible()) {
      return
    }

    if (this.pendingBounds) {
      this.pendingBounds = bounds
      return
    }
    if (!this.showTimer) {
      this.showTimer = setTimeout(() => {
        this.showTimer = null
        this.show(bounds)
      }, SHOW_DELAY_MS)
    }
  }

  onTrayMouseLeave(): void {
    if (this.hoverActive) return
    this.clearShowTimer()
    this.pendingBounds = null
    this.scheduleHide(TRAY_LEAVE_GRACE_MS)
  }

  onHoverMouseEnter(): void {
    this.hoverActive = true
    this.clearHideTimer()
  }

  onHoverMouseLeave(): void {
    this.hoverActive = false
    this.scheduleHide()
  }

  updateSnapshot(snapshot: NativeAgentIslandSnapshot): void {
    this.latestSnapshot = snapshot
    if (this.win && !this.win.isDestroyed() && this.win.isVisible()) {
      if (snapshot.state.sessions.length === 0) {
        this.hide()
        return
      }
      this.resizeToFit(snapshot.state.sessions.length)
      this.pushSnapshot()
    }
  }

  dispose(): void {
    this.clearShowTimer()
    this.clearHideTimer()
    this.clearIdleTimer()
    this.pendingBounds = null
    if (this.win && !this.win.isDestroyed()) {
      this.win.destroy()
    }
    this.win = null
  }

  private show(bounds: Electron.Rectangle): void {
    this.pendingBounds = null
    if (!this.latestSnapshot || this.latestSnapshot.state.sessions.length === 0) {
      this.scheduleIdleRelease()
      return
    }
    this.clearIdleTimer()
    this.ensureCreated()
    if (!this.win || this.win.isDestroyed()) return
    if (!this.rendererReady) {
      this.pendingBounds = bounds
      return
    }

    this.lastTrayBounds = bounds
    this.resizeToFit(this.latestSnapshot.state.sessions.length)
    const display = screen.getDisplayNearestPoint({ x: bounds.x, y: bounds.y })
    const rect = calculateHoverWindowBounds(
      bounds,
      { width: HOVER_WINDOW_WIDTH, height: this.currentHeight },
      display,
    )
    this.win.setBounds(rect)
    this.win.showInactive()
    this.pushSnapshot()
  }

  private hide(): void {
    this.hoverActive = false
    this.pendingBounds = null
    if (this.win && !this.win.isDestroyed()) {
      this.win.hide()
      this.scheduleIdleRelease()
    }
  }

  private scheduleIdleRelease(): void {
    const win = this.win
    if (this.idleTimer || !win || win.isDestroyed() || win.isVisible()
      || shouldPrewarmDesktopWindow('tray-hover', process.env.CARPUS_PREWARM_AUX_WINDOWS)) return
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null
      if (this.win === win && !win.isDestroyed() && !win.isVisible() && !this.pendingBounds) win.destroy()
    }, HIDDEN_IDLE_MS)
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
  }

  private scheduleHide(delay = HOVER_LEAVE_HIDE_MS): void {
    if (this.hideTimer) clearTimeout(this.hideTimer)
    this.hideTimer = setTimeout(() => {
      this.hideTimer = null
      this.hide()
    }, delay)
  }

  private resizeToFit(sessionCount: number): void {
    const newHeight = calculateHeight(sessionCount)
    if (newHeight === this.currentHeight) return
    this.currentHeight = newHeight
    if (this.win && !this.win.isDestroyed() && this.win.isVisible() && this.lastTrayBounds) {
      const display = screen.getDisplayNearestPoint({
        x: this.lastTrayBounds.x,
        y: this.lastTrayBounds.y,
      })
      const rect = calculateHoverWindowBounds(
        this.lastTrayBounds,
        { width: HOVER_WINDOW_WIDTH, height: newHeight },
        display,
      )
      this.win.setBounds(rect)
    }
  }

  private pushSnapshot(): void {
    if (!this.win || this.win.isDestroyed() || !this.latestSnapshot || !this.rendererReady) return
    this.win.webContents.send(WINDOWS_AGENT_ISLAND_IPC_CHANNELS.PUSH_SNAPSHOT, this.latestSnapshot)
  }

  private clearShowTimer(): void {
    if (this.showTimer) {
      clearTimeout(this.showTimer)
      this.showTimer = null
    }
  }

  private clearHideTimer(): void {
    if (this.hideTimer) {
      clearTimeout(this.hideTimer)
      this.hideTimer = null
    }
  }
}

let hoverWindow: AgentStatusHoverWindow | null = null

export function getAgentStatusHoverWindow(): AgentStatusHoverWindow {
  if (!hoverWindow) hoverWindow = new AgentStatusHoverWindow()
  return hoverWindow
}

export function destroyAgentStatusHoverWindow(): void {
  hoverWindow?.dispose()
  hoverWindow = null
}
