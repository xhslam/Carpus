import * as React from 'react'
import { useAtomValue, useSetAtom } from 'jotai'
import { ArrowDown, Check, Copy, FileDiff, SquareTerminal } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  agentSessionStreamingStateAtomFamily, agentTerminalTabsAtom, allPendingPermissionRequestsAtom,
  getTerminalSidePanelTab, type AgentSidePanelTab,
} from '@/atoms/agent-atoms'
import { activeOnDemandOverlayAtom, toggleOnDemandOverlayAtom } from '@/atoms/on-demand-panel-atoms'
import { commandPreviewsAtomFamily, runSelectionAtomFamily, sameCommandRun } from '@/atoms/run-workbench-atoms'
import { getToolExecutionPresentation } from '@/lib/tool-execution-presentation'
import { cn } from '@/lib/utils'

/** TerminalExecute 只表示命令已交给可见终端，成功发起并不代表进程成功退出。 */
function readTerminalId(result: string | undefined, sessionId: string): string | undefined {
  if (!result) return
  try {
    const data = JSON.parse(result) as { terminal?: { terminalId?: string; sessionId?: string }; commandStarted?: boolean }
    if (data?.commandStarted && data.terminal?.sessionId === sessionId) return data.terminal.terminalId
  } catch { /* 旧记录或失败信息无需解析。 */ }
}

interface RunWorkbenchProps {
  sessionId: string
  onTabChange: (tab: AgentSidePanelTab) => void
}

export function RunWorkbench({ sessionId, onTabChange }: RunWorkbenchProps): React.ReactElement | null {
  const selected = useAtomValue(runSelectionAtomFamily(sessionId))
  const previews = useAtomValue(commandPreviewsAtomFamily(sessionId))
  const state = useAtomValue(agentSessionStreamingStateAtomFamily(sessionId))
  const pending = useAtomValue(allPendingPermissionRequestsAtom).get(sessionId)
  const terminalTabs = useAtomValue(agentTerminalTabsAtom).get(sessionId)
  const overlay = useAtomValue(activeOnDemandOverlayAtom)
  const toggleOverlay = useSetAtom(toggleOnDemandOverlayAtom)
  const viewport = React.useRef<HTMLPreElement>(null)
  const [following, setFollowing] = React.useState(true)
  const [copied, setCopied] = React.useState(false)
  const preview = selected && sameCommandRun(selected.run, previews?.run) ? previews?.outputs.get(selected.toolId) : undefined
  const result = selected?.result
  const terminalLaunch = selected?.toolName.toLowerCase() === 'terminalexecute' && result && !result.isError
  const terminalId = terminalLaunch ? readTerminalId(result.result, sessionId) : undefined
  const output = terminalLaunch ? '' : result?.result ?? preview ?? ''

  React.useLayoutEffect(() => {
    const element = viewport.current
    if (element && following) element.scrollTop = element.scrollHeight
  }, [output, following])
  React.useEffect(() => {
    if (!copied) return
    const id = window.setTimeout(() => setCopied(false), 1600)
    return () => window.clearTimeout(id)
  }, [copied])
  if (!selected) return null
  const live = sameCommandRun(selected.run, state) && !!(state?.running || state?.backgroundWaiting)
  const status = getToolExecutionPresentation({
    result, isStreaming: live,
    approval: live && pending?.some(request => request.toolUseId === selected.toolId) ? 'pending' : undefined,
  })

  return (
    <section aria-label="运行详情" data-run-workbench="" className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden text-xs">
      <header className="flex flex-wrap items-center gap-2 border-b border-border/50 px-3 py-2">
        <span role="status" data-run-status={terminalLaunch ? 'submitted' : status.status} className={cn(
          'font-medium', (terminalLaunch || status.tone === 'muted') && 'text-muted-foreground',
          !terminalLaunch && status.tone === 'success' && 'text-emerald-700 dark:text-emerald-400',
          status.tone === 'error' && 'text-destructive', status.tone === 'active' && 'text-primary',
        )}>
          {terminalLaunch ? '已发送至终端' : status.label}
        </span>
        {result?.exitCode !== undefined && (
          <span data-run-exit-code={result.exitCode} className="font-mono text-muted-foreground">退出码 {result.exitCode}</span>
        )}
        <Button type="button" size="sm" variant="ghost" className="ml-auto gap-1.5" aria-pressed={overlay === 'changes'}
          onClick={() => toggleOverlay('changes')} title="查看当前工作区的全部改动">
          <FileDiff />工作区改动
        </Button>
      </header>
      <div className="max-h-[35%] shrink-0 overflow-auto border-b border-border/50 bg-muted/30 px-4 py-3">
        <div className="mb-1.5 flex items-center gap-1.5 text-muted-foreground"><SquareTerminal className="size-3.5" />{selected.toolName}</div>
        <pre className="select-text whitespace-pre-wrap break-words font-mono text-[13px] leading-relaxed">{selected.command || '未记录命令内容'}</pre>
      </div>
      {terminalLaunch ? (
        <div className="space-y-3 p-4 text-muted-foreground">
          <p>执行进度和输出保留在原终端中。</p>
          {terminalId && terminalTabs?.some(tab => tab.terminalId === terminalId) ? (
            <Button type="button" size="sm" variant="outline" onClick={() => onTabChange(getTerminalSidePanelTab(terminalId))}>查看原终端</Button>
          ) : <p>当前会话没有对应的终端标签。</p>}
        </div>
      ) : (
        <>
          <div className="flex items-center gap-1 px-3 pb-1 pt-2 text-muted-foreground">
            <span className="mr-auto pl-1">{live && !result ? '实时输出' : '输出'}</span>
            {!following && <Button type="button" size="sm" variant="ghost" onClick={() => setFollowing(true)}><ArrowDown />回到底部</Button>}
            <Button type="button" size="icon-sm" variant="ghost" disabled={!output} aria-label="复制输出" title="复制输出"
              onClick={() => void navigator.clipboard.writeText(output).then(() => setCopied(true), () => toast.error('无法复制输出'))}>
              {copied ? <Check /> : <Copy />}
            </Button>
          </div>
          <pre ref={viewport} data-run-output="" tabIndex={0} aria-label="命令输出"
            onScroll={event => {
              const el = event.currentTarget
              setFollowing(el.scrollHeight - el.scrollTop - el.clientHeight < 24)
            }}
            className={cn('min-h-0 flex-1 select-text overflow-auto whitespace-pre-wrap break-words px-4 pb-4 font-mono text-[13px] leading-relaxed', !output && 'text-muted-foreground')}>
            {output || (live && !result ? '等待命令输出…' : '没有记录到文本输出')}
          </pre>
        </>
      )}
    </section>
  )
}
