import { describe, expect, test } from 'bun:test'
import { buildWorkspaceKnowledgeBootstrapPrompt, PROJECT_KNOWLEDGE_MAINTENANCE_BLOCK } from './workspaceMemoryInitPrompt'

describe('知识维护受管区块', () => {
  test('Given 项目已有受管区块 When 启动知识维护 Then 按标记后缀识别并复用，不显示历史产品名', () => {
    const prompt = buildWorkspaceKnowledgeBootstrapPrompt()
    expect(prompt).toContain(':knowledge-maintenance:start')
    expect(prompt).toContain('保留原标记并做最小修订，不另建区块')
    expect(prompt).not.toMatch(/gamma|proma/i)
  })

  test('Given 项目尚未建立受管区块 When 首次创建 Then 使用完整的 Carpus 区块', () => {
    expect(PROJECT_KNOWLEDGE_MAINTENANCE_BLOCK).toStartWith('<!-- carpus:knowledge-maintenance:start -->')
    expect(PROJECT_KNOWLEDGE_MAINTENANCE_BLOCK).toEndWith('<!-- carpus:knowledge-maintenance:end -->')
    expect(buildWorkspaceKnowledgeBootstrapPrompt()).toContain(PROJECT_KNOWLEDGE_MAINTENANCE_BLOCK)
  })
})
