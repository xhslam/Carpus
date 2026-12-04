/**
 * DiffView — @pierre/diffs 渲染组件
 *
 * 接收 old/new 文件内容，使用 @pierre/diffs/react 的 MultiFileDiff 渲染。
 * 背景使用 Carpus 主题色（disableBackground），滚动条自定义样式。
 *
 * 超过 MAX_DIFF_LINES 行的文件不渲染 diff（避免 Myers 算法 O(N*D) 阻塞主线程），
 * 改为纯文本预览。
 */

import * as React from 'react'
import { useAtomValue } from 'jotai'
import { MultiFileDiff } from '@pierre/diffs/react'
import type { FileContents } from '@pierre/diffs'
import { resolvedThemeAtom } from '@/atoms/theme'
import './diff-scroll.css'

/** 单侧超过此行数的文件不计算 diff，避免 Myers O(N*D) + shiki 阻塞主线程 */
const MAX_DIFF_LINES = 5_000

interface DiffViewProps {
  oldContent: string
  newContent: string
  filePath: string
  viewMode: 'split' | 'unified'
  highlightChanges?: boolean
  revealFirstChange?: boolean
}

function countLines(content: string): number {
  if (!content) return 0
  let count = 1
  for (let i = 0; i < content.length; i++) {
    if (content[i] === '\n') count++
  }
  return count
}

export const DiffView = React.memo(function DiffView({ oldContent, newContent, filePath, viewMode, highlightChanges = false, revealFirstChange = false }: DiffViewProps): React.ReactElement {
  const theme = useAtomValue(resolvedThemeAtom)
  const scrollRef = React.useRef<HTMLDivElement>(null)
  const hostRef = React.useRef<HTMLElement | null>(null)
  const revealedRef = React.useRef(false)
  const revealFrame = React.useRef(0)
  const reveal = React.useCallback(() => {
    if (!revealFirstChange || revealedRef.current || revealFrame.current) return
    revealFrame.current = requestAnimationFrame(() => {
      revealFrame.current = 0
      const viewport = scrollRef.current
      const line = hostRef.current?.shadowRoot?.querySelector('[data-line][data-line-type="change-addition"], [data-line][data-line-type="change-deletion"]')
      if (!viewport?.clientHeight || !line) return
      const bounds = viewport.getBoundingClientRect()
      viewport.scrollTop += line.getBoundingClientRect().top - bounds.top - bounds.height / 3
      revealedRef.current = true
    })
  }, [revealFirstChange])

  React.useLayoutEffect(() => {
    reveal()
    return () => {
      cancelAnimationFrame(revealFrame.current)
      revealFrame.current = 0
    }
  }, [reveal])

  const handlePostRender = React.useCallback((host: HTMLElement) => {
    hostRef.current = host
    reveal()
  }, [reveal])

  const oldLines = React.useMemo(() => countLines(oldContent), [oldContent])
  const newLines = React.useMemo(() => countLines(newContent), [newContent])
  const tooLarge = oldLines > MAX_DIFF_LINES || newLines > MAX_DIFF_LINES

  const oldFile: FileContents = React.useMemo(() => ({
    name: filePath,
    contents: oldContent,
  }), [filePath, oldContent])

  const newFile: FileContents = React.useMemo(() => ({
    name: filePath,
    contents: newContent,
  }), [filePath, newContent])

  const options = React.useMemo(() => ({
    diffStyle: viewMode,
    theme: { dark: 'one-dark-pro' as const, light: 'one-light' as const },
    disableFileHeader: true,
    diffIndicators: highlightChanges ? 'classic' as const : 'bars' as const,
    hunkSeparators: 'line-info' as const,
    expandUnchanged: highlightChanges,
    onPostRender: highlightChanges ? handlePostRender : undefined,
    lineDiffType: 'none' as const,
    overflow: 'scroll' as const,
    themeType: theme as 'light' | 'dark' | 'system',
    unsafeCSS: `
      :root, :host {
        --diffs-bg: transparent;
    --diffs-fg: hsl(var(--foreground));
    --diffs-fg-number: hsl(var(--muted-foreground));
    --diffs-modified-base: hsl(var(--primary));
    --diffs-mixer: hsl(var(--foreground));
    --diffs-bg-context: hsl(var(--muted));
    --diffs-bg-buffer: hsl(var(--muted));
    --diffs-bg-separator: hsl(var(--background));
    --diffs-bg-addition: hsl(var(--muted));
    --diffs-bg-deletion: hsl(var(--primary) / 0.08);
    --diffs-bg-addition-emphasis: hsl(var(--muted));
    --diffs-bg-deletion-emphasis: hsl(var(--primary) / 0.16);
        --diffs-addition-base: hsl(var(--success));
        --diffs-deletion-base: hsl(var(--destructive));
        --diffs-addition-bg: ${highlightChanges ? 'light-dark(rgb(22 128 66 / 18%), rgb(73 197 118 / 20%))' : 'hsl(var(--muted))'};
        --diffs-deletion-bg: ${highlightChanges ? 'light-dark(rgb(198 50 51 / 15%), rgb(244 96 100 / 20%))' : 'hsl(var(--primary) / 0.08)'};
        --diffs-separator-bg: hsl(var(--background));
        --diffs-gap-style: 3px solid hsl(var(--content-area));
        --diffs-scrollbar-thumb: light-dark(hsl(var(--muted-foreground) / 0.6), hsl(var(--muted-foreground) / 0.2));
        --diffs-scrollbar-thumb-hover: light-dark(hsl(var(--muted-foreground) / 0.8), hsl(var(--muted-foreground) / 0.35));
      }
      [data-line] span { color: hsl(var(--foreground)) !important; background-color: transparent !important; }
      .diff-scroll [data-code]::-webkit-scrollbar {
        width: 6px;
        height: 6px;
      }
      .diff-scroll [data-code]::-webkit-scrollbar-track {
        background: transparent;
      }
      .diff-scroll [data-code]::-webkit-scrollbar-thumb {
        background: var(--diffs-scrollbar-thumb);
        border-radius: 3px;
      }
      .diff-scroll [data-code]::-webkit-scrollbar-thumb:hover {
        background: var(--diffs-scrollbar-thumb-hover);
      }
      .diff-scroll [data-code]::-webkit-scrollbar-corner {
        background: transparent;
      }
      [data-separator=line-info],
      [data-separator=line-info] [data-separator-wrapper],
      [data-separator=line-info] [data-separator-content],
      [data-separator=line-info] [data-expand-button] {
        background-color: var(--diffs-separator-bg) !important;
      }
      [data-line-type=change-addition] {
        background-color: var(--diffs-addition-bg) !important;
      }
      [data-line-type=change-deletion] {
        background-color: var(--diffs-deletion-bg) !important;
      }
      [data-line-type=change-addition] [data-column-number],
      [data-line-type=change-addition] [data-gutter-buffer]:not([data-gutter-buffer=buffer]) {
        color: hsl(var(--success)) !important;
        background-color: var(--diffs-addition-bg) !important;
      }
      [data-line-type=change-deletion] [data-column-number],
      [data-line-type=change-deletion] [data-gutter-buffer]:not([data-gutter-buffer=buffer]) {
        color: hsl(var(--destructive)) !important;
        background-color: var(--diffs-deletion-bg) !important;
      }
      [data-gutter-buffer=buffer] {
        background: none !important;
      }
      [data-line-type=context] [data-column-number],
      [data-line-type=metadata] [data-column-number],
      [data-line-type=expanded] [data-column-number],
      [data-gutter] {
        background-color: hsl(var(--content-area)) !important;
      }
    `,
  }), [viewMode, theme, highlightChanges, handlePostRender])

  if (tooLarge) {
    return (
      <div className="h-full bg-content-area overflow-auto">
        <div className="flex items-center justify-center h-full">
          <div className="text-center text-muted-foreground px-4">
            <p className="text-[13px] font-medium mb-1">文件过大，无法显示差异对比</p>
            <p className="text-[12px]">
              旧文件 {oldLines.toLocaleString()} 行，新文件 {newLines.toLocaleString()} 行
            </p>
            <p className="text-[12px] text-muted-foreground/60 mt-2">
              请使用命令行 <code className="px-1 py-0.5 rounded bg-muted text-[11px]">git diff</code> 查看
            </p>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div ref={scrollRef} className="h-full diff-scroll bg-content-area overflow-auto">
      <MultiFileDiff oldFile={oldFile} newFile={newFile} options={options} className="h-full" />
    </div>
  )
})
