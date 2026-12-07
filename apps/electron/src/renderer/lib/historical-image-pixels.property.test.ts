import { describe, expect, test } from 'bun:test'
import { removeEdgeBackground } from './image-editing'

describe('Given 前景碰到图片角落且多数边缘为背景色', () => {
  test('When 移除背景 Then 只改外部连通背景的 alpha，保留前景和被围住的同色像素', () => {
    for (const width of [5, 8]) {
      for (const height of [5, 9]) {
        for (const light of [240, 255]) {
          for (const tolerance of [0, 8]) {
            for (const [x, y] of [[0, 0], [0, height - 1], [width - 1, 0], [width - 1, height - 1]] as const) {
              const centerX = Math.floor(width / 2)
              const centerY = Math.floor(height / 2)
              const center = centerY * width + centerX
              const foreground = new Set([
                y * width + x,
                y * width + x + (x === 0 ? 1 : -1),
                (y + (y === 0 ? 1 : -1)) * width + x,
              ])
              for (let dy = -1; dy <= 1; dy += 1) {
                for (let dx = -1; dx <= 1; dx += 1) {
                  if (dx !== 0 || dy !== 0) foreground.add((centerY + dy) * width + centerX + dx)
                }
              }

              const input = Uint8ClampedArray.from(Array.from({ length: width * height }, (_, index) =>
                foreground.has(index) ? [6, 19, 52, 255] : [light, light, light, 255]).flat())
              const original = input.slice()
              const result = removeEdgeBackground({ width, height, data: input }, tolerance)
              expect(result.removed, `${width}×${height} · 角落 ${x},${y}`).toBe(
                width * height - foreground.size - 1,
              )
              expect(input).toEqual(original)
              for (let pixel = 0; pixel < width * height; pixel += 1) {
                const byte = pixel * 4
                expect(result.data.slice(byte, byte + 3)).toEqual(original.slice(byte, byte + 3))
                expect(result.data[byte + 3]).toBe(foreground.has(pixel) || center === pixel ? 255 : 0)
              }
              expect(removeEdgeBackground({ width, height, data: result.data }, tolerance).removed).toBe(0)
            }
          }
        }
      }
    }
  })
})
