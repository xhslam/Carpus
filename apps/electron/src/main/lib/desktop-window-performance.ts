export type DesktopAuxiliaryWindow = 'quick-task' | 'tray-hover'

/** 留出同一构建内的 A/B 对照，不把实验设置写入用户配置。 */
export function shouldPrewarmDesktopWindow(window: DesktopAuxiliaryWindow, mode: string | undefined): boolean {
  return mode === 'all' || mode === window
}
