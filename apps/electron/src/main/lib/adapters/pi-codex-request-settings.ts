import type { Api, Context, Model, SimpleStreamOptions } from '@earendil-works/pi-ai'
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent'
import { isCodexFastModeSupportedModel } from '@carpus/shared'

type ProviderPayload = Record<string, unknown>

export const CODEX_FAST_MODE_SERVICE_TIER = 'priority'

export interface CodexFastModeSettings {
  fastMode?: boolean
}

function isProviderPayload(payload: unknown): payload is ProviderPayload {
  return typeof payload === 'object' && payload !== null && !Array.isArray(payload)
}

/** 为符合条件的 Codex Responses 请求附加 OpenAI priority service tier。 */
export function injectCodexFastMode(payload: unknown): unknown {
  if (!isProviderPayload(payload)) return payload
  const modelId = typeof payload.model === 'string' ? payload.model : undefined
  if (!isCodexFastModeSupportedModel(modelId)) return payload
  return { ...payload, service_tier: CODEX_FAST_MODE_SERVICE_TIER }
}

/** Pi Agent 内部 stream function 使用的 provider 专属 service tier。 */
export function withCodexFastModeServiceTier<T extends object | undefined>(options: T): T & { serviceTier: typeof CODEX_FAST_MODE_SERVICE_TIER } {
  return { ...options, serviceTier: CODEX_FAST_MODE_SERVICE_TIER } as T & { serviceTier: typeof CODEX_FAST_MODE_SERVICE_TIER }
}

/** Fast Mode 的原生 stream 不接收通用 reasoning 选项，须与 Pi 的 streamSimple 使用同一档位映射。 */
export function streamCodexFastMode(
  pi: Pick<typeof import('@earendil-works/pi-ai/compat'), 'stream' | 'streamSimple' | 'clampThinkingLevel'>,
  model: Model<Api>,
  context: Context,
  options: SimpleStreamOptions,
) {
  // 同一会话可能切到不支持 priority 的型号，保留它正常的 streamSimple 行为。
  if (!isCodexFastModeSupportedModel(model.id)) return pi.streamSimple(model, context, options)
  const level = options.reasoning ? pi.clampThinkingLevel(model, options.reasoning) : 'off'
  const reasoningEffort = level === 'off' ? (model.reasoning ? 'none' : undefined) : level
  return pi.stream(model, context, withCodexFastModeServiceTier({ ...options, reasoningEffort }))
}

/** Pi inline extension for Codex priority service tier. */
export function createCodexFastModeExtension(settings: CodexFastModeSettings): (pi: ExtensionAPI) => void {
  return (pi) => {
    pi.on('before_provider_request', (event) => {
      if (!settings.fastMode) return undefined
      const updatedPayload = injectCodexFastMode(event.payload)
      return updatedPayload === event.payload ? undefined : updatedPayload
    })
  }
}
