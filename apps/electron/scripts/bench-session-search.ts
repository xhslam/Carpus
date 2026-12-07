/**
 * 重现会话内搜索入口的 JavaScript 耗时，不含 Electron 绘制或 JSONL 磁盘读取。
 *
 * bun apps/electron/scripts/bench-session-search.ts /tmp/carpus-before
 * 也可将两份 session-message-search.ts 用 bun build --target=node 分别打包后，
 * 通过 Node 22+ 传入两个文件路径测量 V8 的时间。基线工作树需要正确解析自己的 @carpus/shared。
 * 快速模式：CARPUS_BENCH_LONG_MESSAGES=1000 CARPUS_BENCH_SAMPLES=3。
 */
import assert from 'node:assert/strict'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { pathToFileURL } from 'node:url'
import type * as SessionSearch from '../src/renderer/lib/session-message-search'

const entry = 'apps/electron/src/renderer/lib/session-message-search.ts'
const baselinePath = process.argv[2]
const candidatePath = process.argv[3]
const longMessageCount = Number(process.env.CARPUS_BENCH_LONG_MESSAGES ?? 10000)
const samples = Number(process.env.CARPUS_BENCH_SAMPLES ?? 5)
if (!Number.isSafeInteger(longMessageCount) || longMessageCount < 1 || !Number.isSafeInteger(samples) || samples < 3 || samples % 2 === 0) {
  throw new Error('消息数量必须为正整数，样本数量必须为至少 3 的奇数')
}
if (!baselinePath) throw new Error('请提供基线工作树（或基线与候选的 JS 入口）')
const load = async (file: string): Promise<typeof SessionSearch> => import(pathToFileURL(file).href)
const baseline = await load(candidatePath ? path.resolve(baselinePath) : path.resolve(baselinePath, entry))
const candidate = await load(candidatePath ? path.resolve(candidatePath) : path.resolve(import.meta.dirname, '../../..', entry))

const paragraphs = [
  'I reproduced the settings issue, reviewed the path, and built a small fixture for the next run.',
  'The editor opens the current document, restores the active tab and keeps the unsaved selection.',
  '回到第二篇笔记后，仍应显示之前选中的段落。工作区的草稿暂不覆盖远端文件。',
  'We record UI timings in a synthetic fixture. Each step uses a fresh temporary folder.',
  '安装包验证通过后再发布。Windows 和 macOS 的构建日志分开记录。',
  'After the verification completes, retry the save and compare the before and after file contents.',
]
const names = ['cache', 'release', 'layout', 'workspace', 'session', 'preview']
const fixture = (count: number) => Array.from({ length: count }, (_, i) => ({
  messageId: `message-${i}`,
  role: i % 3 === 0 ? 'user' as const : 'assistant' as const,
  text: [
    `Progress ${i}: ${names[i % names.length]}.`,
    paragraphs[i % paragraphs.length],
    paragraphs[(i * 3 + 1) % paragraphs.length],
    paragraphs[Math.floor(i / 11) % paragraphs.length],
    i % 53 === 0 ? 'Check the transcript retention policy before switching accounts.' : '',
  ].join('\n'),
}))

for (const [count, query] of [
  [1000, 'cache'],
  [longMessageCount, 'transcript retention policy'],
  [1000, '回到第二篇'],
] as const) {
  const inputs = fixture(count)
  const before = baseline.createLocalSearchRecords(inputs)
  const after = candidate.createLocalSearchRecords(inputs)
  assert.deepStrictEqual(after, before, '两次索引使用同样的规范化与位置映射')
  const baselineSearch = () => baseline.searchLocalSessionMessages(before, query)
  const candidateSearch = () => candidate.searchLocalSessionMessages(after, query)
  const expected = baselineSearch()
  assert.deepStrictEqual(candidateSearch(), expected, '搜索结果、高亮坐标与排名必须完全一致')
  const measure = (run: () => ReturnType<typeof candidateSearch>): number => {
    const start = performance.now()
    const result = run()
    const elapsed = performance.now() - start
    assert.equal(result.results.length, expected.results.length)
    return elapsed
  }

  const scenarios = [
    { phase: 'warm', baselineSearch, candidateSearch },
    {
      phase: 'cold',
      baselineSearch: () => baseline.searchLocalSessionMessages(() => baseline.createLocalSearchRecords(inputs), query),
      candidateSearch: () => candidate.searchLocalSessionMessages(() => candidate.createLocalSearchRecords(inputs), query),
    },
  ]
  for (const scenario of scenarios) {
    measure(scenario.baselineSearch)
    measure(scenario.candidateSearch)
    const before: number[] = []
    const after: number[] = []
    for (let i = 0; i < samples; i++) {
      if (i % 2 === 0) {
        before.push(measure(scenario.baselineSearch))
        after.push(measure(scenario.candidateSearch))
      } else {
        after.push(measure(scenario.candidateSearch))
        before.push(measure(scenario.baselineSearch))
      }
    }
    const median = (times: number[]) => [...times].sort((a, b) => a - b)[Math.floor(samples / 2)]!
    const beforeMs = median(before)
    const afterMs = median(after)
    console.log(JSON.stringify({ count, query, phase: scenario.phase, hits: expected.results.length, beforeMs, afterMs, speedup: beforeMs / afterMs, before, after }))
  }
}
