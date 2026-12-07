import { describe, expect, mock, test } from 'bun:test'
import { fetchWithRetry } from './fetch-with-retry'

describe('Given 构建资源下载的实际重试入口和离线模拟传输', () => {
  test('When HTTP 与网络失败任意交错 Then 只对约定的瞬时故障退避，第三次结果原样返回', async () => {
    const http = [200, 403, 404, 408, 429, 500, 503] as const
    const events = [...http, '断网'] as const
    const transient = new Set<number | '断网'>([408, 429, 500, 503, '断网'])
    const original = console.warn
    console.warn = mock(() => {})
    try {
      for (const first of events) {
        for (const second of events) {
          for (const third of events) {
            const trace = [first, second, third] as const
            const firstPermanent = trace.findIndex((event) => !transient.has(event))
            const expectedEnd = firstPermanent >= 0 ? firstPermanent : 2
            const called: Array<number | '断网'> = []
            const delays: number[] = []
            const failure = new Error('模拟断网')
            const run = fetchWithRetry('https://example.invalid/synthetic-asset', { redirect: 'manual' }, {
              fetch: async (_url, options) => {
                expect(options.redirect).toBe('manual')
                expect(options.signal).toBeInstanceOf(AbortSignal)
                const event = trace[called.length]!
                called.push(event)
                if (event === '断网') throw failure
                return new Response('测试构建产物', { status: event })
              },
              sleep: async (delay) => { delays.push(delay) },
            })
            if (trace[expectedEnd] === '断网') await expect(run).rejects.toBe(failure)
            else expect((await run).status).toBe(trace[expectedEnd] as number)
            expect(called).toEqual(trace.slice(0, expectedEnd + 1))
            expect(delays).toEqual([10_000, 20_000].slice(0, expectedEnd))
          }
        }
      }
    } finally {
      console.warn = original
    }
  })
})
