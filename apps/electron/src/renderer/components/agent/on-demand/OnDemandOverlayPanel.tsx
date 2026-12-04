/** 按需快捷侧栏：历史组件名保留兼容，实际在会话布局内占位，不使用 Portal。 */
import * as React from 'react'
import { useAtomValue, useSetAtom } from 'jotai'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  activeOnDemandOverlayAtom,
  closeOnDemandOverlayAtom,
  onDemandOverlayFocusRequestAtom,
} from '@/atoms/on-demand-panel-atoms'
import { OnDemandFilesContent } from './OnDemandFilesContent'
import { OnDemandChangesContent } from './OnDemandChangesContent'
import { OnDemandExplorationContent } from './OnDemandExplorationContent'

interface OnDemandOverlayPanelProps {
  sessionId: string
  activeOverlay: 'files' | 'changes' | 'exploration'
  open: boolean
}
const labels = { files: '文件', changes: '改动', exploration: '调研' }

export function OnDemandOverlayPanel({ sessionId, activeOverlay, open }: OnDemandOverlayPanelProps): React.ReactElement {
  const closeOverlay = useSetAtom(closeOnDemandOverlayAtom)
  const setActiveOverlay = useSetAtom(activeOnDemandOverlayAtom)
  const focusRequest = useAtomValue(onDemandOverlayFocusRequestAtom)
  const handledFocusSeqRef = React.useRef(0)
  const panelRef = React.useRef<HTMLElement>(null)
  const selectionClosesPanel = React.useRef(false)
  const restoreFocusOnClose = React.useRef(false)
  const returnFocusRef = React.useRef<HTMLElement | null>(null)
  // 切换标签时更新回焦目标，但不重新挂载布局或抢走内容区域焦点。
  React.useLayoutEffect(() => {
    if (panelRef.current) panelRef.current.inert = !open
    if (!open) return
    const nav = panelRef.current?.closest('[data-agent-conversation-root]')?.querySelector('[data-testid="on-demand-right-panel-nav"]')
      ?? document.querySelector('[data-testid="on-demand-right-panel-nav"]')
    returnFocusRef.current = nav?.querySelector<HTMLElement>(`button[data-active="true"]`) ?? null
  }, [activeOverlay, open])

  React.useEffect(() => {
    if (!open) {
      handledFocusSeqRef.current = 0
      return
    }
    selectionClosesPanel.current = false
    restoreFocusOnClose.current = false
    const panel = panelRef.current
    if (focusRequest > 0 && focusRequest !== handledFocusSeqRef.current) {
      handledFocusSeqRef.current = focusRequest
      // 仅在用户主动打开/切换时聚焦搜索框或首控件，默认展开或切会话不抢走聊天输入框焦点。
      const firstControl = panel?.querySelector<HTMLElement>('input')
        ?? panel?.querySelector<HTMLElement>('[role="option"], button:not([data-panel-close])')
      ;(firstControl ?? panel)?.focus({ preventScroll: true })
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      restoreFocusOnClose.current = true
      closeOverlay()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      // 仅在用户通过 Esc 或关闭按钮收起时回焦入口；点击文件进大预览或切会话不抢焦点。
      if (restoreFocusOnClose.current && !selectionClosesPanel.current && returnFocusRef.current?.isConnected) {
        returnFocusRef.current.focus({ preventScroll: true })
      }
    }
  }, [closeOverlay, focusRequest, open])

  const handleItemSelect = React.useCallback(() => {
    selectionClosesPanel.current = true
    setActiveOverlay(null)
  }, [setActiveOverlay])

  return (
    <aside
      ref={panelRef}
      tabIndex={-1}
      aria-hidden={!open || undefined}
      data-state={open ? 'open' : 'closed'}
      aria-label={`${labels[activeOverlay]}快捷侧栏`}
      data-testid="on-demand-overlay-panel"
      data-active-overlay={activeOverlay}
      data-presentation="docked"
      data-panel="quick-sidebar"
      // 文件与改动使用原可用高度的一半，保持顶部对齐；调研沿用全高。
      style={{ height: activeOverlay === 'files' || activeOverlay === 'changes' ? 'calc(50% - 0.75rem)' : 'calc(100% - 1.5rem)' }}
      className="carpus-panel carpus-on-demand-panel my-3 flex min-h-0 min-w-0 w-full shrink-0 flex-col overflow-hidden text-foreground outline-none"
    >
      <header className="flex shrink-0 items-center justify-between gap-2 px-3 py-2">
        <span className="text-sm font-medium text-muted-foreground">{labels[activeOverlay]}</span>
        <Button
          data-icon-button="true"
          data-panel-close=""
          type="button"
          variant="ghost"
          size="icon"
          className="size-7"
          aria-label="关闭快捷侧栏"
          onClick={() => {
            restoreFocusOnClose.current = true
            closeOverlay()
          }}
        >
          <X className="size-4" />
        </Button>
      </header>
      <div key={activeOverlay} className="carpus-on-demand-content flex min-h-0 flex-1 flex-col overflow-hidden">
        {activeOverlay === 'files' && <OnDemandFilesContent sessionId={sessionId} onItemSelect={handleItemSelect} />}
        {activeOverlay === 'changes' && <OnDemandChangesContent sessionId={sessionId} onItemSelect={handleItemSelect} />}
        {activeOverlay === 'exploration' && <OnDemandExplorationContent sessionId={sessionId} onItemSelect={handleItemSelect} />}
      </div>
    </aside>
  )
}
