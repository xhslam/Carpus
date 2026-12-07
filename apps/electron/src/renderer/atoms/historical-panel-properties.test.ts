import { describe, expect, test } from 'bun:test'
import { createStore } from 'jotai'
import {
  agentSidePanelOpenMapAtom,
  currentAgentSessionIdAtom,
  currentSessionSidePanelOpenAtom,
} from './agent-atoms'
import { previewFileMapAtom, type PreviewFile } from './preview-atoms'
import {
  activeOnDemandOverlayAtom,
  closeOnDemandOverlayAtom,
  onDemandOverlayPreferenceAtom,
  openInBigPanelAtom,
  toggleOnDemandOverlayAtom,
} from './on-demand-panel-atoms'

describe('Given 正式 Jotai 改动列表与文件预览入口', () => {
  test('When 文件预览后跨会话跳转和手动调整 Then 只在原会话消费一次返回列表意图', () => {
    const paths = ['src/index.ts', '中文目录/说明.md', 'nested/with space.txt']
    const traces = [[], [1], [2], [1, 2], [2, 1], [1, 1, 2], [2, 1, 2]]
    for (const filePath of paths) {
      for (const targetOverlay of ['files', 'changes'] as const) {
        for (const trace of traces) {
          const store = createStore()
          const sourceSession = 'source'
          const file: PreviewFile = {
            filePath,
            dirPath: '/example-project',
            gitRoot: '/example-project',
            baseRef: 'origin/main',
          }
          store.set(onDemandOverlayPreferenceAtom, 'changes')
          store.set(agentSidePanelOpenMapAtom, {})
          store.set(currentAgentSessionIdAtom, sourceSession)
          expect(store.get(activeOnDemandOverlayAtom)).toBe('changes')
          if (targetOverlay === 'files') store.set(toggleOnDemandOverlayAtom, 'files')
          store.set(openInBigPanelAtom, {
            target: file,
            ...(targetOverlay === 'changes' ? { sourceOverlay: 'changes' as const } : {}),
          })
          expect(store.get(activeOnDemandOverlayAtom)).toBeNull()
          expect(store.get(currentSessionSidePanelOpenAtom)).toBe(true)
          expect(store.get(previewFileMapAtom).get(sourceSession)).toEqual(file)

          for (const secondary of trace) {
            store.set(currentAgentSessionIdAtom, `other-${secondary}`)
            store.set(closeOnDemandOverlayAtom)
            store.set(currentSessionSidePanelOpenAtom, false)
            expect(store.get(activeOnDemandOverlayAtom)).toBeNull()
            expect(store.get(previewFileMapAtom).get(`other-${secondary}`)).toBeUndefined()
          }
          const preference = store.get(onDemandOverlayPreferenceAtom)
          store.set(currentAgentSessionIdAtom, sourceSession)
          expect(store.get(activeOnDemandOverlayAtom)).toBeNull()
          store.set(currentSessionSidePanelOpenAtom, false)
          expect(store.get(activeOnDemandOverlayAtom), `${targetOverlay}:${trace.join(',')}`).toBe(
            targetOverlay === 'changes' ? 'changes' : null,
          )
          expect(store.get(onDemandOverlayPreferenceAtom)).toBe(preference)
          store.set(closeOnDemandOverlayAtom)
          store.set(currentSessionSidePanelOpenAtom, true)
          store.set(currentSessionSidePanelOpenAtom, false)
          expect(store.get(activeOnDemandOverlayAtom)).toBeNull()
        }
      }
    }
  })
})
