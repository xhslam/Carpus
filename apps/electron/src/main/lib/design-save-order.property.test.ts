import { describe, expect, test } from 'bun:test'
import { flushDesignEditor } from './design-editor-flush'
import { DesignSaveTracker } from './design-save-tracker'

const pageId = 7
const editorUrl = 'http://127.0.0.1:4000/design/token/'
const editor = {
  getURL: () => editorUrl,
  isDestroyed: () => false,
  executeJavaScript: async () => true,
}

function flush(tracker: DesignSaveTracker, contentsId = pageId) {
  return flushDesignEditor(editor, editorUrl, () => tracker.wait(contentsId, { quietMs: 0 }))
}

type SaveEvent = 'start failing' | 'start successful' | 'failed' | 'succeeded'
function* shuffles(left: SaveEvent[], right: SaveEvent[], prefix: SaveEvent[] = []): Generator<SaveEvent[]> {
  if (left.length === 0 && right.length === 0) {
    yield prefix
    return
  }
  if (left[0]) yield* shuffles(left.slice(1), right, [...prefix, left[0]])
  if (right[0]) yield* shuffles(left, right.slice(1), [...prefix, right[0]])
}

describe('同一设计稿的并发保存屏障', () => {
  test('Given 同一页的两个写入 When 枚举所有交错 Then 只有失败后新发出的成功写入可解除阻挡', async () => {
    for (const events of shuffles(['start failing', 'failed'], ['start successful', 'succeeded'])) {
      const tracker = new DesignSaveTracker()
      for (const event of events) {
        if (event === 'start failing') tracker.started(1, pageId)
        if (event === 'start successful') tracker.started(2, pageId)
        if (event === 'failed') tracker.finished(1, false)
        if (event === 'succeeded') tracker.finished(2, true)
      }
      const startedAfterFailure = events.indexOf('start successful') > events.indexOf('failed')
      if (startedAfterFailure) await expect(flush(tracker)).resolves.toBeUndefined()
      else await expect(flush(tracker)).rejects.toThrow('写入失败')
    }
  })

  test('Given 写入 ID 不变 When 失败后同一请求再次经过 listener Then 不算新发出的重试', async () => {
    const tracker = new DesignSaveTracker()
    tracker.started(1, pageId)
    tracker.started(2, pageId)
    tracker.finished(1, false)
    tracker.started(2, pageId)
    tracker.finished(2, true)
    await expect(flush(tracker)).rejects.toThrow('写入失败')
    tracker.started(3, pageId)
    tracker.finished(3, true)
    await expect(flush(tracker)).resolves.toBeUndefined()
  })

  test('Given 另一页成功或已关闭页的迟到结果 When 保存当前页 Then 不传播错误或清除失败', async () => {
    const tracker = new DesignSaveTracker()
    tracker.started(1, pageId)
    tracker.started(2, pageId)
    tracker.finished(1, false)
    tracker.started(3, pageId + 1)
    tracker.finished(3, true)
    await expect(flush(tracker, pageId + 1)).resolves.toBeUndefined()
    await expect(flush(tracker)).rejects.toThrow('写入失败')
    tracker.clear(pageId)
    tracker.finished(2, false)
    await expect(flush(tracker)).resolves.toBeUndefined()
  })
})
