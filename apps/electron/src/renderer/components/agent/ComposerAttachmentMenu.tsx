import { useEffect, useRef, useState } from 'react'
import { Paperclip, Plus, MessageSquareText } from 'lucide-react'
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'
import { Button } from '@/components/ui/button'
import { inputToolbarButtonClass, inputToolbarPlusIconClass } from '@/components/ai-elements/input-toolbar-styles'
import { cn } from '@/lib/utils'

interface ComposerAttachmentMenuProps {
  onAttachContent: () => Promise<void>
  onReferenceConversations: () => void
}

export function ComposerAttachmentMenu({ onAttachContent, onReferenceConversations }: ComposerAttachmentMenuProps): React.ReactElement {
  const pendingAction = useRef<(() => void | Promise<void>) | null>(null)
  const actionTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const fallbackTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [open, setOpen] = useState(false)

  useEffect(() => () => {
    if (actionTimer.current) clearTimeout(actionTimer.current)
    if (fallbackTimer.current) clearTimeout(fallbackTimer.current)
    pendingAction.current = null
  }, [])

  const executePendingAction = () => {
    if (fallbackTimer.current) {
      clearTimeout(fallbackTimer.current)
      fallbackTimer.current = null
    }
    if (actionTimer.current) {
      clearTimeout(actionTimer.current)
      actionTimer.current = null
    }
    const action = pendingAction.current
    if (!action) return
    pendingAction.current = null
    actionTimer.current = setTimeout(() => {
      actionTimer.current = null
      void action()
    }, 0)
  }

  const scheduleAction = (action: () => void | Promise<void>) => {
    pendingAction.current = action
    // 兜底定时器：若 onCloseAutoFocus 因焦点丢失、快捷键或动画未触发，确保仍能调用动作
    if (fallbackTimer.current) clearTimeout(fallbackTimer.current)
    fallbackTimer.current = setTimeout(() => {
      executePendingAction()
    }, 350)
  }

  // 鼠标、触摸和无障碍统一在完整 click 时开合；阻止 Radix 在 pointerdown 时抢先开合。
  // 键盘方向键、Enter 和 Space 仍由 Radix 管理。
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className={cn(inputToolbarButtonClass, inputToolbarPlusIconClass, 'titlebar-no-drag')}
              aria-label="添加附件或引用对话"
              onPointerDown={(event) => {
                if (event.button === 0 && !event.ctrlKey) event.preventDefault()
              }}
              onClick={(event) => {
                if (!event.ctrlKey) setOpen(previous => !previous)
              }}
            >
              <Plus />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top"><p>添加附件或引用对话</p></TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        align="start"
        side="top"
        className="z-[110] w-48 titlebar-no-drag"
        onCloseAutoFocus={(event) => {
          if (!pendingAction.current) return
          // 等菜单退出、焦点锁与 body pointer-events 都释放后再打开原生窗口。
          // 否则菜单的自动回焦会与 macOS 文件选择 sheet 抢焦点。
          event.preventDefault()
          executePendingAction()
        }}
      >
        <DropdownMenuItem
          onSelect={() => { scheduleAction(onAttachContent) }}
          className="flex items-center gap-2 cursor-pointer text-xs"
        >
          <Paperclip className="size-3.5" />
          <span>附加文件或文件夹</span>
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => { scheduleAction(onReferenceConversations) }}
          className="flex items-center gap-2 cursor-pointer text-xs"
        >
          <MessageSquareText className="size-3.5" />
          <span>引用对话</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
