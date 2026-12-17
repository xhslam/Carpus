import { expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SDKMessage } from '@carpus/shared'
import { PiAgentAdapter } from './pi-agent-adapter'
import { setConfigHomeForTest } from '../config-paths'
import { AgentStreamReplay } from '../agent-stream-replay'
import { piCommandExitCode, piCommandPreview } from './pi-message-adapter'

test('Given 命令工具 When 屏幕输出含伪造提示 Then 只信任结构化整数退出码，快照只取有界文本', () => {
  const fake = { content: [{ type: 'text', text: 'exit code 99' }], details: { exit_code: 99 }, isError: true }
  expect(piCommandExitCode('bash', fake)).toBeUndefined()
  expect(piCommandExitCode('PowerShell', { structuredContent: { exit_code: 0 } })).toBe(0)
  for (const code of ['0', 1.5, Infinity, NaN, null, true]) {
    expect(piCommandExitCode('bash', { structuredContent: { exit_code: code } })).toBeUndefined()
  }
  expect(piCommandExitCode('TerminalExecute', { structuredContent: { exit_code: 7 } })).toBeUndefined()
  expect(piCommandPreview('Read', fake)).toBeUndefined()
  expect(piCommandPreview('PowerShell', fake)).toBe('exit code 99')
  expect(piCommandPreview('bash', { content: [{ type: 'image', text: 'private' }] })).toBeUndefined()
  const text = 'x'.repeat(20_000) + 'END'
  const preview = piCommandPreview('bash', { content: text })
  expect(preview?.endsWith('END')).toBe(true)
  expect(preview?.length).toBeLessThan(16_420)
})

test('Given 本地模拟模型和真实 Pi Shell When 命令失败并重放 Then 保留过程和真实退出码，文件只写一次', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'carpus-pi-workbench-')))
  const previous = setConfigHomeForTest(root)
  const adapter = new PiAgentAdapter()
  const sessionId = 'local-run-details'
  const isWindows = process.platform === 'win32'
  const command = isWindows
    ? "Add-Content count.txt 'one'; Write-Output 'before'; Start-Sleep -Milliseconds 350; Write-Output 'after'; exit 7"
    : "echo one >> count.txt; echo before; sleep 0.35; echo after >&2; exit 7"
  let requests = 0
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
    await request.text()
    const call = ++requests === 1
    const delta = call
      ? { role: 'assistant', tool_calls: [{ index: 0, id: 'call_run', type: 'function', function: {
          name: isWindows ? 'powershell' : 'bash', arguments: JSON.stringify({ command }),
        } }] }
      : { role: 'assistant', content: '测试完成' }
    const frame = (value: object, reason: string | null) => 'data: ' + JSON.stringify({
      id: 'fixture', object: 'chat.completion.chunk', model: 'gpt-4o-mini', choices: [{ index: 0, delta: value, finish_reason: reason }],
    }) + '\n\n'
    return new Response(frame(delta, null) + frame({}, call ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n', {
      headers: { 'Content-Type': 'text/event-stream' },
    })
  } })
  try {
    const events: SDKMessage[] = []
    const replay = new AgentStreamReplay()
    for await (const message of adapter.query({
      sessionId, cwd: root, piAgentDir: join(root, 'agent'), piSessionDir: join(root, 'sessions'),
      prompt: '验证命令输出', systemPrompt: '仅本地测试', permissionMode: 'bypassPermissions',
      provider: 'openai', model: 'gpt-4o-mini', baseUrl: 'http://127.0.0.1:' + server.port + '/v1', apiKey: 'fixture',
    })) {
      events.push(message)
      replay.record({ sessionId, payload: { kind: 'sdk_message', message } })
    }
    expect(events.at(-1)).toMatchObject({ type: 'result', subtype: 'success' })
    expect(events).toContainEqual(expect.objectContaining({
      type: 'tool_progress', tool_use_id: 'call_run', command_output: expect.stringContaining('before'),
    }))
    expect(events).toContainEqual(expect.objectContaining({
      type: 'user', message: { content: [expect.objectContaining({
        type: 'tool_result', tool_use_id: 'call_run', is_error: true, exit_code: 7,
      })] },
    }))
    for (let i = 0; i < 5; i++) {
      const history = JSON.stringify(replay.read(sessionId))
      expect(history).toContain('after')
      expect(history).not.toContain('"command_output"')
    }
    expect(readFileSync(join(root, 'count.txt'), 'utf8').trim()).toBe('one')
    expect(requests).toBe(2)
  } finally {
    adapter.dispose()
    await server.stop(true)
    setConfigHomeForTest(previous)
    rmSync(root, { recursive: true, force: true })
  }
}, 25_000)
