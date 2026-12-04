/** 右侧工作区中的单个文件预览内容。标题与关闭由外层动态 Tab 承担。 */

import * as React from 'react'
import { useAtomValue } from 'jotai'
import type { TurnFileDiff } from '@carpus/shared'
import { Spinner } from '@/components/ui/spinner'
import { getPreviewFileId, type PreviewFile } from '@/atoms/preview-atoms'
import { agentSessionPathMapAtom } from '@/atoms/agent-atoms'
import { DiffTabContent } from './DiffTabContent'
import { DiffView } from './DiffView'
import { PreviewContentErrorBoundary } from './PreviewContentErrorBoundary'

interface PreviewPanelProps {
  sessionId: string
  file: PreviewFile
  onClose: () => void
  focused?: boolean
}

function TurnDiffPreview({ sessionId, file, focused, fallback }: Pick<PreviewPanelProps, 'sessionId' | 'file' | 'focused'> & { fallback: React.ReactElement }): React.ReactElement {
  const [result, setResult] = React.useState<{ file: PreviewFile; diff: TurnFileDiff | null } | null>(null)
  React.useEffect(() => {
    let current = true
    async function load(): Promise<void> {
      const diff = await window.electronAPI.getTurnFileDiff?.({
        sessionId, filePath: file.filePath, toolIds: file.turnFileToolIds ?? [],
      }).catch(() => null)
      if (current) setResult({ file, diff: diff ?? null })
    }
    void load()
    return () => { current = false }
  }, [sessionId, file])

  if (result?.file !== file) return <div className="grid h-full place-items-center"><Spinner size="sm" /></div>
  if (!result.diff) return fallback
  return (
    <section aria-label="本轮改动" className="h-full">
      <DiffView {...result.diff} filePath={file.filePath} viewMode="unified" highlightChanges revealFirstChange={focused !== false} />
    </section>
  )
}

function PreviewPanelContent({ sessionId, file, onClose, focused }: PreviewPanelProps): React.ReactElement {
  const sessionPath = useAtomValue(agentSessionPathMapAtom).get(sessionId) ?? ''
  const previewId = getPreviewFileId(file)
  const contentKey = `${sessionId}:${previewId}`
  const filePreview = (
    <DiffTabContent
      key={contentKey}
      filePath={file.filePath}
      dirPath={file.dirPath || sessionPath}
      sessionId={sessionId}
      gitRoot={file.gitRoot}
      previewOnly={file.previewOnly}
      readOnly={file.readOnly}
      basePaths={file.basePaths}
      unrestricted={file.unrestricted}
      workspaceSkillSlug={file.workspaceSkillSlug}
      legacySkillFilePath={file.legacySkillFilePath}
      baseRef={file.baseRef}
      htmlPreviewTarget={focused === undefined ? undefined : { id: previewId, focused }}
      imageEditorPresentation="inline"
      onEmptyDiff={onClose}
    />
  )
  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-content-area titlebar-no-drag">
      <div className="min-h-0 flex-1 overflow-hidden">
        <PreviewContentErrorBoundary resetKey={contentKey}>
          {file.turnFileToolIds?.length ? (
            <TurnDiffPreview key={contentKey} sessionId={sessionId} file={file} focused={focused} fallback={filePreview} />
          ) : filePreview}
        </PreviewContentErrorBoundary>
      </div>
    </div>
  )
}

/** Pure file previews only re-render when their own file descriptor changes. */
export const PreviewPanel = React.memo(PreviewPanelContent, (previous, next) => {
  if (previous.sessionId !== next.sessionId || previous.file !== next.file || previous.focused !== next.focused) return false
  // previewOnly never calls onEmptyDiff, so its parent callback must not defeat render isolation.
  return previous.file.previewOnly || previous.onClose === next.onClose
})
