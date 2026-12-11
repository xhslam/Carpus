import * as React from 'react'
import { useStore } from 'jotai'
import { ClipboardList, ExternalLink } from 'lucide-react'
import { useMessageSessionId } from '@/components/ai-elements/message'
import {
  agentDiffPanelTabAtom,
  agentSessionsAtom,
  agentSideDelegationMapAtom,
  agentSidePanelOpenAtomFamily,
  agentSidePanelSplitMapAtom,
  getDelegationSidePanelTab,
  type AgentSidePanelTab,
} from '@/atoms/agent-atoms'
import { openAgyTaskAtom } from '@/atoms/agy-task-atoms'
import { Button } from '@/components/ui/button'
import { selectRightWorkspaceSplitTab } from '@/lib/right-workspace-split'
import type { SDKMessage } from '@carpus/shared'
import { selectTurnAcceptance, type TurnAcceptanceTask } from './turn-acceptance'

interface TurnAcceptanceCardProps {
  turnMessages: SDKMessage[]
  stoppedByUser?: boolean
}

export const TurnAcceptanceCard = React.memo(function TurnAcceptanceCard({
  turnMessages, stoppedByUser,
}: TurnAcceptanceCardProps): React.ReactElement | null {
  const store = useStore()
  const sessionId = useMessageSessionId()
  const [unavailableTask, setUnavailableTask] = React.useState<string>()
  const evidence = React.useMemo(() => sessionId ? selectTurnAcceptance(turnMessages, sessionId) : null, [turnMessages, sessionId])
  if (!sessionId || !evidence) return null
  const { commands, fileReceipts, plan, tasks } = evidence
  const commandCount = commands.returned + commands.errors + commands.unobserved

  function openTask(parentSessionId: string, task: TurnAcceptanceTask): void {
    let tab: AgentSidePanelTab
    if (task.kind === 'agy') {
      store.set(openAgyTaskAtom, { sessionId: parentSessionId, taskId: task.id })
      tab = 'agy:' + task.id as AgentSidePanelTab
    } else {
      // 子会话可能已被移除。只跳转到仍属于此父会话、与该次委派匹配的记录。
      const child = store.get(agentSessionsAtom).find(item => item.id === task.childSessionId
        && item.parentSessionId === parentSessionId && item.sourceDelegationId === task.id)
      if (!child) {
        setUnavailableTask(task.id)
        return
      }
      store.set(agentSideDelegationMapAtom, previous => new Map(previous).set(parentSessionId, child.id))
      tab = getDelegationSidePanelTab()
    }
    setUnavailableTask(undefined)
    store.set(agentDiffPanelTabAtom, previous => new Map(previous).set(parentSessionId, tab))
    store.set(agentSidePanelSplitMapAtom, previous => {
      const split = previous.get(parentSessionId)
      return split ? new Map(previous).set(parentSessionId, selectRightWorkspaceSplitTab(split, tab)) : previous
    })
    store.set(agentSidePanelOpenAtomFamily(parentSessionId), true)
  }

  return (
    <section aria-label="本轮验收" className="my-1 min-w-0 rounded-xl border border-border/70 bg-muted/20 px-3 py-2.5">
      <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <div className="flex items-center gap-2 text-sm font-medium">
          <ClipboardList aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          本轮验收
        </div>
        <span className="rounded-full border border-border px-2 py-0.5 text-[11px] text-muted-foreground">
          {stoppedByUser ? '已停止，结果未核验' : '结果未核验'}
        </span>
      </header>
      <dl className="mt-2 space-y-1.5 text-xs leading-relaxed">
        {fileReceipts > 0 && <div className="flex flex-wrap gap-x-2">
          <dt className="font-medium">文件</dt>
          <dd className="text-muted-foreground">{fileReceipts} 条修改工具回执，实际差异请在本轮文件变更中核对。</dd>
        </div>}
        {plan && <div className="flex flex-wrap gap-x-2">
          <dt className="font-medium">计划</dt>
          <dd className="text-muted-foreground">{plan === 'approved' ? '已有批准记录，不代表交付结果通过。' : '未找到可确认的批准记录。'}</dd>
        </div>}
        {commandCount > 0 && <div className="flex flex-wrap gap-x-2">
          <dt className="font-medium">命令</dt>
          <dd className="text-muted-foreground">
            {[
              commands.returned ? commands.returned + ' 条正常回执' : '',
              commands.errors ? commands.errors + ' 条工具报错' : '',
              commands.unobserved ? commands.unobserved + ' 条无可核实回执' : '',
            ].filter(Boolean).join('，')}。命令回执不等于测试通过。
          </dd>
        </div>}
      </dl>
      {tasks.length > 0 && <div className="mt-2 border-t border-border/50 pt-2">
        <div className="text-xs font-medium">子任务 <span className="font-normal text-muted-foreground">· 本轮最后记录</span></div>
        <ul className="mt-1 max-h-48 space-y-0.5 overflow-y-auto">
          {tasks.map(task => <li key={task.kind + ':' + task.id} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
            <span className="min-w-0 flex-1 break-words text-muted-foreground [overflow-wrap:anywhere]">
              {task.title} <span className="whitespace-nowrap">· {task.statusLabel}</span>
            </span>
            <Button type="button" variant="ghost" size="sm" className="h-7 shrink-0 px-2 text-xs"
                aria-label={'查看记录：' + task.title} onClick={() => openTask(sessionId, task)}>
              查看记录 <ExternalLink aria-hidden="true" className="size-3" />
            </Button>
          </li>)}
        </ul>
        {unavailableTask && <p role="status" className="text-xs text-muted-foreground">此子会话已不可打开，仍可在本轮过程查看原始回执。</p>}
      </div>}
    </section>
  )
})
