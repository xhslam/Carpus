interface PendingSave {
  contentsId: number
  startedOrder: number
}

/** 在 Electron 唯一 webRequest listener 中观察写入；不改变目标授权或请求内容。 */
export class DesignSaveTracker {
  private readonly pending = new Map<number, PendingSave>()
  private readonly changed = new Map<number, number>()
  private readonly failureOrder = new Map<number, number>()
  private eventOrder = 0

  started(requestId: number, contentsId: number): void {
    // 重定向可能以同一请求 ID 再次经过 listener，仍保留首次发出顺序。
    if (!this.pending.has(requestId)) {
      this.pending.set(requestId, { contentsId, startedOrder: ++this.eventOrder })
    }
    this.changed.set(contentsId, Date.now())
  }

  finished(requestId: number, success: boolean): void {
    const request = this.pending.get(requestId)
    if (request === undefined) return
    this.pending.delete(requestId)
    const { contentsId, startedOrder } = request
    this.changed.set(contentsId, Date.now())
    if (!success) {
      this.failureOrder.set(contentsId, ++this.eventOrder)
    } else if (startedOrder > (this.failureOrder.get(contentsId) ?? 0)) {
      // 同一批较晚完成的成功不能抹去另一笔失败。只有失败后新发出的写入可以解除。
      this.failureOrder.delete(contentsId)
    }
  }

  clear(contentsId: number): void {
    for (const [id, request] of this.pending) if (request.contentsId === contentsId) this.pending.delete(id)
    this.changed.delete(contentsId)
    this.failureOrder.delete(contentsId)
  }

  async wait(contentsId: number, options: { timeoutMs?: number; quietMs?: number } = {}): Promise<void> {
    const began = Date.now()
    const deadline = began + (options.timeoutMs ?? 8_000)
    const quietMs = options.quietMs ?? 750
    while (Date.now() <= deadline) {
      if (this.failureOrder.has(contentsId)) throw new Error('设计稿写入失败，请在编辑器中完成保存后重试')
      const busy = [...this.pending.values()].some(request => request.contentsId === contentsId)
      if (!busy && Date.now() - Math.max(began, this.changed.get(contentsId) ?? 0) >= quietMs) return
      await new Promise(resolve => setTimeout(resolve, 25))
    }
    throw new Error('设计稿仍在写入，请稍后重试')
  }
}
