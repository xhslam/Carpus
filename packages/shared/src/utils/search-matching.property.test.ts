import assert from 'node:assert/strict'
import { describe, test } from 'bun:test'
import {
  createNormalizedSearchMatcher,
  findBestSearchMatchInNormalized,
  normalizeSearchText,
} from './search-matching'
import type { NormalizedSearchText, SearchMatch, SearchMatchKind } from './search-matching'

function referenceNormalize(text: string): NormalizedSearchText {
  const chars: string[] = []
  const starts: number[] = []
  const ends: number[] = []
  let offset = 0
  for (const codePoint of text) {
    const end = offset + codePoint.length
    for (const char of codePoint.normalize('NFKC').toLowerCase()) {
      if (!/^[\s,.!?;:，。！？、；：“”‘’（）()【】\[\]《》<>〈〉「」『』·…—–\-_\\/]+$/u.test(char)) {
        chars.push(char)
        starts.push(offset)
        ends.push(end)
      }
    }
    offset = end
  }
  return { chars, starts, ends }
}

/** 独立穷举各窗口，模糊距离用二维递推，不使用候选实现的回退或跳步。 */
function referenceMatch(haystack: NormalizedSearchText, needle: NormalizedSearchText): SearchMatch | null {
  const length = needle.chars.length
  if (length < 2 || length > 256) return null
  const match = (start: number, count: number, score: number, kind: SearchMatchKind): SearchMatch => {
    const matchStart = haystack.starts[start]!
    return { matchStart, matchLength: haystack.ends[start + count - 1]! - matchStart, score, kind }
  }
  function firstOccurrence(fragment: string[]): number {
    return haystack.chars.findIndex((_char, start) =>
      start + fragment.length <= haystack.chars.length
      && fragment.every((item, offset) => item === haystack.chars[start + offset]),
    )
  }
  const exact = firstOccurrence(needle.chars)
  if (exact >= 0) return match(exact, length, 1000, 'exact')
  if (length === 2) return null
  const minimumFragmentLength = length === 3 ? 2 : Math.ceil(length * 0.75)
  for (let count = length - 1; count >= minimumFragmentLength; count--) {
    for (let queryStart = 0; queryStart <= length - count; queryStart++) {
      const start = firstOccurrence(needle.chars.slice(queryStart, queryStart + count))
      if (start >= 0) return match(start, count, 700 + Math.round((count / length) * 200), 'fragment')
    }
  }
  let best: SearchMatch | null = null
  for (let count = length - 1; count <= length + 1; count++) {
    for (let start = 0; start <= haystack.chars.length - count; start++) {
      const distances = Array.from({ length: length + 1 }, (_, row) =>
        Array.from({ length: count + 1 }, (_, column) => row === 0 ? column : column === 0 ? row : 0),
      )
      for (let row = 1; row <= length; row++) {
        for (let column = 1; column <= count; column++) {
          const cost = needle.chars[row - 1] === haystack.chars[start + column - 1] ? 0 : 1
          distances[row]![column] = Math.min(
            distances[row - 1]![column]! + 1,
            distances[row]![column - 1]! + 1,
            distances[row - 1]![column - 1]! + cost,
          )
        }
      }
      const score = 650 - 20 * Math.abs(count - length)
      if (distances[length]![count]! <= 1 && (!best || score > best.score)) {
        best = match(start, count, score, 'fuzzy')
      }
    }
  }
  return best
}

function wordsThrough(maxLength: number): string[] {
  let current = ['']
  const words = ['']
  while (current[0]!.length < maxLength) {
    current = current.flatMap((word) => [word + 'a', word + 'b'])
    words.push(...current)
  }
  return words
}

describe('Given an indexed search query', () => {
  test('When searching exhaustive short inputs Then scores, order and source offsets equal the independent oracle', () => {
    const sources = wordsThrough(7).map((text) => normalizeSearchText(text))
    for (const query of wordsThrough(5)) {
      const needle = normalizeSearchText(query)
      const find = createNormalizedSearchMatcher(needle)
      for (const source of sources) {
        assert.deepStrictEqual(find(source), referenceMatch(source, needle), JSON.stringify({ source: source.chars, query }))
      }
    }
  })

  test('When searching normalized Unicode with edits and ties Then original UTF-16 offsets are unchanged', () => {
    let seed = 0x7f534b12
    const sample = (max: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return (seed >>> 9) % max
    }
    const characters = ['a', 'B', 'Ａ', 'ﬃ', '汉', '🙂', 'ø', 'K', '“', ' ', '＿', '\ud83d', '\ude42', '\u0301']
    const word = (length: number) =>
      Array.from({ length }, () => characters[sample(characters.length)]).join('')

    const ascii = Array.from({ length: 128 }, (_, code) => String.fromCharCode(code)).join('')
    assert.deepStrictEqual(normalizeSearchText(ascii), referenceNormalize(ascii))
    for (let index = 0; index < 1200; index++) {
      const query = word(sample(22))
      const edit = sample(query.length + 1)
      const input = word(sample(34)) + query.slice(0, edit) + word(index % 2) + query.slice(edit + (index % 3 === 0 ? 1 : 0)) + word(sample(35))
      const haystack = referenceNormalize(input)
      const needle = referenceNormalize(query)
      assert.deepStrictEqual(normalizeSearchText(input), haystack)
      assert.deepStrictEqual(normalizeSearchText(query), needle)
      assert.deepStrictEqual(findBestSearchMatchInNormalized(haystack, needle), referenceMatch(haystack, needle), JSON.stringify({ input, query }))
    }
  })

  test('When fragments tie Then query order precedes document order, and distance-one ties keep the shorter window', () => {
    assert.deepStrictEqual(findBestSearchMatchInNormalized(normalizeSearchText('bcd…abc'), normalizeSearchText('abcd')), {
      kind: 'fragment', matchStart: 4, matchLength: 3, score: 850,
    })
    assert.deepStrictEqual(findBestSearchMatchInNormalized(normalizeSearchText('abXcd——acd'), normalizeSearchText('abcd')), {
      kind: 'fuzzy', matchStart: 7, matchLength: 3, score: 630,
    })
    const query = normalizeSearchText('abcdef')
    for (const input of ['abcXdef', 'abXdef', 'abdef', 'abcXdef abab abdef']) {
      const source = normalizeSearchText(input)
      assert.deepStrictEqual(findBestSearchMatchInNormalized(source, query), referenceMatch(source, query))
    }
    // 保留最长片段，即使更短的片段舍入后仍是同一分数。
    const longQuery = normalizeSearchText('a'.repeat(254) + 'bc')
    const longest = normalizeSearchText('a'.repeat(253) + 'X' + 'a'.repeat(254))
    assert.deepStrictEqual(findBestSearchMatchInNormalized(longest, longQuery), {
      kind: 'fragment', matchStart: 254, matchLength: 254, score: 898,
    })
  })
})
