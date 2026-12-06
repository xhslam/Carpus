import { describe, expect, test } from 'bun:test'
import type { AgentSession } from '@earendil-works/pi-coding-agent'
import { Agent } from '@earendil-works/pi-agent-core'
import type { SDKUserMessageInput } from '@carpus/shared'
import { PiAgentAdapter, PiQueuedMessageAdmissionGate } from './pi-agent-adapter'
import { PendingPromptSkillActivationTracker } from './pi-skill-activation-tracker'
import { isModelSwitchFailedQueueError, isStaleActiveQueueError } from '../agent-queue-routing'

const message = (content: string): SDKUserMessageInput => ({
  type: 'user',
  message: { role: 'user', content },
  parent_tool_use_id: null,
  priority: 'now',
  uuid: `uuid-${content}`,
  session_id: 'session',
})

interface FixtureOptions {
  /** 当前运行模型 ID */
  currentModelId?: string
  /** 解析目标模型时抛错（例如模型不存在） */
  resolveError?: string
  /** session.setModel 抛错（例如鉴权失败） */
  setModelError?: string
}

function fixture(options: FixtureOptions = {}) {
  const order: string[] = []
  const agent = new Agent({ streamFn: () => { throw new Error('模型切换夹具不应请求模型') } })
  let currentModel = { id: options.currentModelId ?? 'gpt-6.2-astra', contextWindow: 200_000 }
  const session = {
    agent,
    get model() { return currentModel },
    setModel: async (model: { id: string }) => {
      if (options.setModelError) throw new Error(options.setModelError)
      order.push(`setModel:${model.id}`)
      currentModel = model as typeof currentModel
    },
    steer: async (text: string) => { order.push(`steer:${text}`) },
    followUp: async (text: string) => { order.push(`followUp:${text}`) },
  } as unknown as AgentSession
  const active = {
    ready: Promise.resolve(session),
    session,
    abortRequested: false,
    disposed: false,
    pendingInterruptPrompts: [],
    pendingSkillActivations: new PendingPromptSkillActivationTracker(),
    queuedMessageAdmission: new PiQueuedMessageAdmissionGate(),
    resourceLoader: undefined,
    queryInput: {
      model: options.currentModelId ?? 'gpt-6.2-astra',
      onModelResolved: (modelId: string) => { order.push(`onModelResolved:${modelId}`) },
    } as { model: string; onModelResolved?: (modelId: string) => void } | undefined,
    modelId: currentModel.id,
    model: currentModel,
    resolveModel: async (modelId: string) => {
      if (options.resolveError) throw new Error(options.resolveError)
      order.push(`resolve:${modelId}`)
      return { id: modelId, contextWindow: 400_000 } as never
    },
  }
  const adapter = new PiAgentAdapter()
  const sessions = (adapter as unknown as { activeSessions: Map<string, typeof active> }).activeSessions
  sessions.set('session', active)
  return { adapter, active, session, order }
}

describe('Given 运行中的 Pi 会话收到带模型 ID 的注入消息', () => {
  test('When 目标模型与当前不同 Then 先切换模型再注入消息', async () => {
    const { adapter, active, order } = fixture()
    await adapter.sendQueuedMessage('session', message('继续'), { modelId: 'gpt-6.2-sol' })
    expect(order).toEqual(['resolve:gpt-6.2-sol', 'setModel:gpt-6.2-sol', 'onModelResolved:gpt-6.2-sol', 'steer:继续'])
    expect(active.modelId).toBe('gpt-6.2-sol')
  })

  test('When 目标模型与当前一致 Then 不重复切换模型', async () => {
    const { adapter, order } = fixture({ currentModelId: 'gpt-6.2-sol' })
    await adapter.sendQueuedMessage('session', message('继续'), { modelId: 'gpt-6.2-sol' })
    expect(order).toEqual(['steer:继续'])
  })

  test('When 未传模型 ID Then 沿用当前运行模型', async () => {
    const { adapter, order } = fixture()
    await adapter.sendQueuedMessage('session', message('继续'))
    expect(order).toEqual(['steer:继续'])
  })

  test('When 目标模型无法解析 Then 拒绝注入并交回主进程排队', async () => {
    const { adapter, order } = fixture({ resolveError: '未找到指定的 ChatGPT (Codex) 模型' })
    const error = await adapter
      .sendQueuedMessage('session', message('继续'), { modelId: 'gpt-6.2-terra' })
      .then(() => undefined, (failure: unknown) => failure)
    expect(isModelSwitchFailedQueueError(error)).toBe(true)
    expect(isStaleActiveQueueError(error)).toBe(false)
    expect(order).toEqual([])
  })

  test('When 切换模型鉴权失败 Then 拒绝注入而不是静默沿用旧模型', async () => {
    const { adapter, order } = fixture({ setModelError: 'No API key for openai-codex/gpt-6.2-sol' })
    const error = await adapter
      .sendQueuedMessage('session', message('继续'), { modelId: 'gpt-6.2-sol' })
      .then(() => undefined, (failure: unknown) => failure)
    expect(isModelSwitchFailedQueueError(error)).toBe(true)
    expect(order).toEqual(['resolve:gpt-6.2-sol'])
  })

  test('When 并发注入不同模型 Then 按提交顺序串行切换且最终生效最后一次', async () => {
    const { adapter, active, order } = fixture()
    await Promise.all([
      adapter.sendQueuedMessage('session', message('第一条'), { modelId: 'gpt-6.2-sol' }),
      adapter.sendQueuedMessage('session', message('第二条'), { modelId: 'gpt-6.2-luna' }),
    ])
    expect(active.modelId).toBe('gpt-6.2-luna')
    expect(order.filter((entry) => entry.startsWith('setModel:'))).toEqual(['setModel:gpt-6.2-sol', 'setModel:gpt-6.2-luna'])
  })

  test('When 切换模型后注入失败 Then 不回滚已切换的模型', async () => {
    const { adapter, active, session } = fixture()
    session.steer = async () => { throw Object.assign(new Error('当前会话没有正在运行的 Agent'), { code: 'agent.query.not_active' }) }
    const error = await adapter
      .sendQueuedMessage('session', message('继续'), { modelId: 'gpt-6.2-sol' })
      .then(() => undefined, (failure: unknown) => failure)
    expect(isStaleActiveQueueError(error)).toBe(true)
    expect(active.modelId).toBe('gpt-6.2-sol')
  })

  test('When 缺少本轮运行上下文 Then 拒绝注入而不是静默沿用旧模型', async () => {
    const { adapter, active, order } = fixture()
    active.queryInput = undefined
    const error = await adapter
      .sendQueuedMessage('session', message('继续'), { modelId: 'gpt-6.2-sol' })
      .then(() => undefined, (failure: unknown) => failure)
    expect(isModelSwitchFailedQueueError(error)).toBe(true)
    expect(order).toEqual([])
  })
})
