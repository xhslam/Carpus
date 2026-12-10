import { describe, expect, test } from 'bun:test'
import { YAML } from 'bun'
import { readFileSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { FileMatcher } from 'app-builder-lib/out/fileMatcher'

interface PackageConfig {
  files: string[]
}

const appDir = resolve(import.meta.dir, '..')
const config = YAML.parse(readFileSync(join(appDir, 'electron-builder.yml'), 'utf8')) as PackageConfig
const fileStat = statSync(join(appDir, 'package.json'))
const directoryStat = statSync(appDir)
const identity = (value: string): string => value
const mainFilter = new FileMatcher(appDir, '/unused', identity, config.files).createFilter()
// electron-builder 对依赖单独遍历，只继承 files 的排除规则。
const dependencyFilter = new FileMatcher(appDir, '/unused', identity, [
  '**/*',
  ...config.files.filter(pattern => pattern.startsWith('!')),
]).createFilter()

function includesDependency(path: string): boolean {
  return dependencyFilter(join(appDir, path), fileStat)
}

describe('Given 发布包包含已构建前端和独立主进程依赖', () => {
  test('When 收集依赖 Then 排除代码源码映射，但不误删运行时同名数据', () => {
    for (const extension of ['js', 'mjs', 'cjs', 'css', 'ts', 'mts', 'cts']) {
      expect(includesDependency(`node_modules/example/dist/index.${extension}.map`)).toBe(false)
      expect(includesDependency(`node_modules/parent/node_modules/example/index.${extension}.map`)).toBe(false)
    }
    expect(includesDependency('node_modules/example/cmaps/encoding.map')).toBe(true)
    expect(includesDependency('node_modules/example/dist/index.mjs')).toBe(true)
    expect(includesDependency('node_modules/example/runtime.ts')).toBe(true)
  })

  test('When 收集字体依赖 Then 只排除已编译的三份字体包，保留其他字体资源', () => {
    for (const name of ['@fontsource-variable/inter', '@fontsource/source-serif-4', '@fontsource/noto-serif-sc']) {
      expect(includesDependency(`node_modules/${name}/files/font.woff2`)).toBe(false)
      expect(dependencyFilter(join(appDir, 'node_modules', name), directoryStat)).toBe(false)
    }
    expect(includesDependency('node_modules/other-package/fonts/font.woff2')).toBe(true)
  })

  test('When 收集 PDF、Agent 与 native runtime Then 保留执行代码、字库和二进制', () => {
    for (const path of [
      'pdfjs-dist/package.json',
      'pdfjs-dist/build/pdf.min.mjs',
      'pdfjs-dist/build/pdf.worker.min.mjs',
      'pdfjs-dist/cmaps/Adobe-GB1-UCS2.bcmap',
      'pdfjs-dist/standard_fonts/FoxitSerif.pfb',
      'pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf',
      '@earendil-works/pi-coding-agent/package.json',
      '@earendil-works/pi-coding-agent/dist/index.js',
      '@earendil-works/pi-coding-agent/dist/bundle/chunks/runtime.js',
      '@earendil-works/pi-tui/native/helper.node',
      '@earendil-works/pi-schema/dist/index.js',
      '@earendil-works/pi-schema/dist/formats/index.js',
      'sharp/lib/index.js',
      '@img/sharp-darwin-arm64/lib/sharp-darwin-arm64.node',
      'node-pty/prebuilds/darwin-arm64/pty.node',
      '@esbuild/darwin-arm64/bin/esbuild',
      'example/runtime.wasm',
    ]) expect(includesDependency(`node_modules/${path}`)).toBe(true)
  })

  test('When 收集构建后的前端 Then 保留本地字体、预览、设计和界面入口', () => {
    for (const path of [
      'dist/renderer/index.html',
      'dist/renderer/assets/index.js',
      'dist/renderer/assets/index.css',
      'dist/renderer/assets/noto-serif-sc-400.woff2',
      'dist/renderer/assets/noto-serif-sc-700.woff2',
      'dist/renderer/assets/inter.woff2',
      'dist/renderer/assets/source-serif-4.woff2',
      'dist/renderer/genui-assets/mermaid.js',
      'dist/main.cjs',
      'dist/agent-runtime.cjs',
      'dist/terminal-runtime.cjs',
      'dist/preload.cjs',
    ]) expect(mainFilter(join(appDir, path), fileStat)).toBe(true)
  })
})
