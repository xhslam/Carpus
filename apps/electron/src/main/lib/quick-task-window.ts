/**
 * 快速任务窗口管理
 *
 * 默认通过全局快捷键按需创建。
 * 无边框 + 透明 + 置顶，失焦自动隐藏。
 */

import { BrowserWindow, screen } from 'electron'
import { join } from 'path'
import { app } from 'electron'

/** 快速任务窗口单例 */
let quickTaskWindow: BrowserWindow | null = null
let quickTaskDialogActive = false
let readyToShow = false
let showWhenReady = false

/** 设置快速任务窗口是否正处于系统对话框激活态 */
export function setQuickTaskDialogActive(active: boolean): void {
  quickTaskDialogActive = active
}

/** 查询快速任务窗口是否正处于系统对话框激活态 */
export function isQuickTaskDialogActive(): boolean {
  return quickTaskDialogActive
}

/** 窗口宽高 */
const WINDOW_WIDTH = 680
const WINDOW_HEIGHT = 320

/**
 * 创建快速任务窗口，首帧就绪前不显示。
 */
export function createQuickTaskWindow(): void {
  if (quickTaskWindow && !quickTaskWindow.isDestroyed()) return

  const win = new BrowserWindow({
    width: WINDOW_WIDTH,
    height: WINDOW_HEIGHT,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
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

  quickTaskWindow = win
  readyToShow = false
  showWhenReady = false
  win.once('ready-to-show', () => {
    if (quickTaskWindow !== win || win.isDestroyed()) return
    readyToShow = true
    if (showWhenReady) {
      showWhenReady = false
      positionAndShow()
    }
  })
  win.on('blur', () => {
    // 系统附件对话框显示期间，窗口失焦不代表用户退出。
    if (!quickTaskDialogActive && !win.isDestroyed()) win.hide()
  })
  win.on('closed', () => {
    if (quickTaskWindow !== win) return
    quickTaskWindow = null
    readyToShow = false
    showWhenReady = false
  })

  const load = app.isPackaged
    ? win.loadFile(join(__dirname, 'renderer', 'index.html'), { query: { window: 'quick-task' } })
    : win.loadURL('http://127.0.0.1:5173?window=quick-task')
  void load.catch((error) => {
    if (win.isDestroyed()) return
    console.error('[快速任务窗口] 加载失败:', error)
    win.destroy()
  })
}

/**
 * 切换快速任务窗口显示/隐藏
 *
 * 窗口居中于鼠标所在显示器的上方 25% 位置。
 */
export function toggleQuickTaskWindow(): void {
  if (!quickTaskWindow || quickTaskWindow.isDestroyed()) createQuickTaskWindow()
  if (quickTaskDialogActive) return
  if (!readyToShow) {
    showWhenReady = !showWhenReady
    return
  }

  if (quickTaskWindow?.isVisible()) {
    quickTaskWindow.hide()
  } else {
    positionAndShow()
  }
}

/** 定位到鼠标所在显示器并显示 */
function positionAndShow(): void {
  if (!quickTaskWindow || quickTaskWindow.isDestroyed()) return

  // 获取鼠标所在的显示器
  const cursorPoint = screen.getCursorScreenPoint()
  const display = screen.getDisplayNearestPoint(cursorPoint)
  const { x, y, width, height } = display.workArea

  // 居中水平，垂直方向位于屏幕上方 25%
  const posX = Math.round(x + (width - WINDOW_WIDTH) / 2)
  const posY = Math.round(y + height * 0.25)

  quickTaskWindow.setBounds({
    x: posX,
    y: posY,
    width: WINDOW_WIDTH,
    height: WINDOW_HEIGHT,
  })

  quickTaskWindow.show()
  quickTaskWindow.focus()

  // 通知渲染进程聚焦输入框
  quickTaskWindow.webContents.send('quick-task:focus')
}

/**
 * 隐藏快速任务窗口
 */
export function hideQuickTaskWindow(): void {
  showWhenReady = false
  if (quickTaskWindow && !quickTaskWindow.isDestroyed() && quickTaskWindow.isVisible()) {
    quickTaskWindow.hide()
  }
}

/**
 * 获取快速任务窗口实例（用于 IPC 注册）
 */
export function getQuickTaskWindow(): BrowserWindow | null {
  return quickTaskWindow
}

/**
 * 销毁快速任务窗口（应用退出时调用）
 */
export function destroyQuickTaskWindow(): void {
  if (quickTaskWindow && !quickTaskWindow.isDestroyed()) {
    quickTaskWindow.destroy()
    quickTaskWindow = null
  }
}
