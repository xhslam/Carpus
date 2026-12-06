import { open } from 'node:fs/promises'
import { StringDecoder } from 'node:string_decoder'

const CHUNK_BYTES = 128 * 1024

/** 仅读取打开文件时已有的字节，分块交还事件循环，不保留原始全文。 */
export async function readJsonlSnapshot<T>(
  path: string,
  normalize: (record: unknown) => T,
  onMalformed: (lineNumber: number, error: unknown) => void,
): Promise<T[]> {
  const handle = await open(path, 'r')
  try {
    const { size } = await handle.stat()
    if (size === 0) return []
    const buffer = Buffer.allocUnsafe(Math.min(size, CHUNK_BYTES))
    const decoder = new StringDecoder('utf8')
    const records: T[] = []
    let tail = ''
    let lineNumber = 0
    const consume = (line: string): void => {
      if (!line.trim()) return
      lineNumber++
      let record: unknown
      try { record = JSON.parse(line) } catch (error) { onMalformed(lineNumber, error); return }
      records.push(normalize(record))
    }
    for (let position = 0; position < size;) {
      const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, size - position), position)
      if (bytesRead === 0) throw new Error('历史文件在读取期间被截短，无法取得完整快照')
      position += bytesRead
      const lines = (tail + decoder.write(buffer.subarray(0, bytesRead))).split('\n')
      tail = lines.pop() ?? ''
      for (const line of lines) consume(line)
    }
    consume(tail + decoder.end())
    return records
  } finally {
    await handle.close()
  }
}
