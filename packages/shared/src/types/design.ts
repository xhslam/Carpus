/** design 编辑器与 Skill 随应用内置，使用 Carpus 当前会话模型。 */
export const DESIGN_IPC_CHANNELS = {
  GET_STATUS: 'design:get-status',
  INSTALL: 'design:install',
} as const

export const DESIGN_SKILL_SLUG = 'claude-design'
export const DESIGN_SOURCE_URL = 'https://github.com/JimLiu/baoyu-design'
export const DESIGN_SOURCE_REVISION = '7db9784ac4f4974d78ab166c7db1c706c0481c3d'

// 白板使用独立快照，避免升级已有五类编辑器。
export const WHITEBOARD_SOURCE_REVISION = 'e8793e7420d8e8da89cded75a7f2d59132916a52'
export const DESIGN_BUNDLE_REVISION = `${DESIGN_SOURCE_REVISION}-whiteboard-${WHITEBOARD_SOURCE_REVISION}`

/**
 * 运行包的目录名只取两端 revision 的前 12 位；完整 revision 仍写入 `.carpus-design-revision` 标记。
 *
 * 不能直接用完整 revision 当目录名：Windows 应用内更新时 NSIS 旧卸载器会把安装目录逐文件改名到
 * `%TEMP%\nsXXXX.tmp\old-install\<相对路径>`，目标路径一旦超过 MAX_PATH(260) 就以退出码 2 中止，
 * 更新永远装不上。该目录下最深的相对路径为 113 字符，加上改名目标前缀后目录名必须远短于完整值。
 */
export const DESIGN_BUNDLE_DIR_NAME = `${DESIGN_SOURCE_REVISION.slice(0, 12)}-whiteboard-${WHITEBOARD_SOURCE_REVISION.slice(0, 12)}`

export interface DesignIntegrationStatus {
  workspaceId: string
  installed: boolean
  enabled: boolean
  /** 已验证的本地 Skill 根目录，供设计需求准确引用。 */
  skillPath?: string
}

export interface InstallDesignInput {
  workspaceId: string
  /** 兼容旧版安装接口；内置工作台不再调用。 */
  acceptedThirdPartyCode: boolean
}
