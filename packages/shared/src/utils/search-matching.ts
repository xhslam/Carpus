export type SearchMatchKind = 'exact' | 'fragment' | 'fuzzy'

export interface SearchMatch {
  matchStart: number
  matchLength: number
  score: number
  kind: SearchMatchKind
}

export interface NormalizedSearchText {
  chars: string[]
  starts: number[]
  ends: number[]
}

const IGNORABLE_SEPARATOR_RE = /^[\s,.!?;:，。！？、；：“”‘’（）()【】\[\]《》<>〈〉「」『』·…—–\-_\\/]+$/u
// ASCII 的 NFKC 不改变字符，继承相同的小写与分隔符规则。
const NORMALIZED_ASCII = Array.from({ length: 128 }, (_, code) => {
  const char = String.fromCharCode(code)
  return IGNORABLE_SEPARATOR_RE.test(char) ? '' : char.toLowerCase()
})
/** 在规范化前拒绝异常长输入，避免粘贴日志耗尽事件循环与内存。 */
export const MAX_SEARCH_QUERY_SOURCE_LENGTH = 4_096
/** 防止 fragment / fuzzy 匹配在粘贴超长文本时占用事件循环。 */
export const MAX_NORMALIZED_SEARCH_QUERY_LENGTH = 256

export function normalizeSearchText(text: string): NormalizedSearchText {
  const chars: string[] = []
  const starts: number[] = []
  const ends: number[] = []

  for (let index = 0; index < text.length;) {
    const ascii = NORMALIZED_ASCII[text.charCodeAt(index)]
    if (ascii !== undefined) {
      if (ascii) {
        chars.push(ascii)
        starts.push(index)
        ends.push(index + 1)
      }
      index++
      continue
    }

    const codePoint = text.codePointAt(index)
    if (codePoint === undefined) break
    const originalChar = String.fromCodePoint(codePoint)
    const originalEnd = index + originalChar.length
    const normalized = originalChar.normalize('NFKC').toLowerCase()

    for (const char of normalized) {
      if (IGNORABLE_SEPARATOR_RE.test(char)) continue
      chars.push(char)
      starts.push(index)
      ends.push(originalEnd)
    }
    index = originalEnd
  }

  return { chars, starts, ends }
}

function findSequence(haystack: string[], needle: string[]): number {
  if (needle.length === 0 || haystack.length < needle.length) return -1
  const lastStart = haystack.length - needle.length
  for (let start = 0; start <= lastStart; start++) {
    let matches = true
    for (let offset = 0; offset < needle.length; offset++) {
      if (haystack[start + offset] !== needle[offset]) {
        matches = false
        break
      }
    }
    if (matches) return start
  }
  return -1
}

function buildMatch(
  normalizedHaystack: NormalizedSearchText,
  start: number,
  length: number,
  score: number,
  kind: SearchMatchKind,
): SearchMatch {
  const end = start + length - 1
  const originalStart = normalizedHaystack.starts[start] ?? 0
  const originalEnd = normalizedHaystack.ends[end] ?? originalStart
  return { matchStart: originalStart, matchLength: Math.max(0, originalEnd - originalStart), score, kind }
}

interface SearchSuffixState {
  length: number
  firstEnd: number
  suffix: SearchSuffixState | null
  next: Map<string, SearchSuffixState>
}

/** 查询的后缀自动机；同一状态下的所有子串共享最早结束位置。 */
function buildSearchSuffixes(needle: readonly string[]): SearchSuffixState {
  const root: SearchSuffixState = { length: 0, firstEnd: -1, suffix: null, next: new Map() }
  let last = root

  for (const [index, char] of needle.entries()) {
    const state: SearchSuffixState = { length: last.length + 1, firstEnd: index, suffix: root, next: new Map() }
    let parent: SearchSuffixState | null = last
    while (parent && !parent.next.has(char)) {
      parent.next.set(char, state)
      parent = parent.suffix
    }
    if (parent) {
      const target = parent.next.get(char)!
      if (parent.length + 1 === target.length) {
        state.suffix = target
      } else {
        const clone: SearchSuffixState = { ...target, length: parent.length + 1, next: new Map(target.next) }
        while (parent && parent.next.get(char) === target) {
          parent.next.set(char, clone)
          parent = parent.suffix
        }
        target.suffix = state.suffix = clone
      }
    }
    last = state
  }

  return root
}

interface SearchFragment {
  start: number
  length: number
}

/** 一次扫描同时查找精确和最长连续匹配；同长度优先查询位置，再优先正文位置。 */
function longestSearchFragment(
  root: SearchSuffixState,
  haystack: readonly string[],
  needleLength: number,
): SearchFragment | null {
  let state = root
  let length = 0
  let bestStart = -1
  let bestLength = 0
  let bestQueryStart = Infinity

  for (let end = 0; end < haystack.length; end++) {
    const char = haystack[end]!
    let next = state.next.get(char)
    while (!next && state.suffix) {
      state = state.suffix
      length = state.length
      next = state.next.get(char)
    }
    if (!next) continue // 此时已回到根状态，length 为 0。
    state = next
    length++
    if (length < bestLength) continue
    const queryStart = state.firstEnd - length + 1
    if (length > bestLength || queryStart < bestQueryStart) {
      bestStart = end - length + 1
      bestLength = length
      bestQueryStart = queryStart
      if (length === needleLength) break
    }
  }

  return bestStart < 0 ? null : { start: bestStart, length: bestLength }
}

/** 最多允许一次编辑，所以第一处差异已决定后缀如何对齐，无需编辑距离矩阵。 */
function firstOneEditMatch(haystack: readonly string[], needle: readonly string[], length: number): number {
  const skipNeedle = length <= needle.length ? 1 : 0
  const skipHaystack = length >= needle.length ? 1 : 0
  const comparable = Math.min(length, needle.length)
  const lastStart = haystack.length - length

  for (let start = 0; start <= lastStart; start++) {
    let offset = 0
    while (offset < comparable && needle[offset] === haystack[start + offset]) offset++
    if (offset === comparable) return start
    let left = offset + skipNeedle
    let right = start + offset + skipHaystack
    while (left < needle.length && needle[left] === haystack[right]) {
      left++
      right++
    }
    if (left === needle.length) return start
  }

  return -1
}

export interface SearchResultRank {
  score: number
  role: 'user' | 'assistant'
}

export interface SearchSnippet {
  snippet: string
  matchStart: number
  matchLength: number
}

/**
 * 生成可高亮的结果摘要。摘要会缩短前后上下文，但永远不会截断命中的文本。
 */
export function createSearchSnippet(
  text: string,
  matchStart: number,
  matchLength: number,
  contextLength = 40,
): SearchSnippet {
  const safeStart = Math.max(0, Math.min(matchStart, text.length))
  const safeLength = Math.max(0, Math.min(matchLength, text.length - safeStart))
  const snippetStart = Math.max(0, safeStart - contextLength)
  const snippetEnd = Math.min(text.length, safeStart + safeLength + contextLength)
  const prefix = snippetStart > 0 ? '...' : ''
  const suffix = snippetEnd < text.length ? '...' : ''
  return {
    snippet: `${prefix}${text.slice(snippetStart, snippetEnd)}${suffix}`,
    matchStart: safeStart - snippetStart + prefix.length,
    matchLength: safeLength,
  }
}

/** Maintains a fixed-size, score-sorted set of the best message search results. */
export function insertTopSearchResult<T extends SearchResultRank>(
  results: T[],
  candidate: T,
  maxResults: number,
): void {
  if (maxResults <= 0) return

  const candidateRoleScore = candidate.role === 'user' ? 0 : 1
  const insertAt = results.findIndex((result) => {
    const resultRoleScore = result.role === 'user' ? 0 : 1
    return candidate.score > result.score
      || (candidate.score === result.score && candidateRoleScore < resultRoleScore)
  })

  if (insertAt < 0) {
    if (results.length < maxResults) results.push(candidate)
  } else {
    results.splice(insertAt, 0, candidate)
  }

  if (results.length > maxResults) results.pop()
}

/**
 * 为同一个查询创建可复用的匹配器。所有坐标仍取自每条正文原有的 Unicode 映射。
 */
export function createNormalizedSearchMatcher(
  normalizedQuery: NormalizedSearchText,
): (normalizedHaystack: NormalizedSearchText) => SearchMatch | null {
  const length = normalizedQuery.chars.length
  if (length < 2 || length > MAX_NORMALIZED_SEARCH_QUERY_LENGTH) return () => null
  const needle = normalizedQuery.chars.slice()
  if (length === 2) {
    return (source) => {
      const start = findSequence(source.chars, needle)
      return start < 0 ? null : buildMatch(source, start, length, 1000, 'exact')
    }
  }

  // 没有正文时无需构造索引，同一查询在多条消息间共享此索引。
  const minimumFragmentLength = length === 3 ? 2 : Math.ceil(length * 0.75)
  let suffixes: SearchSuffixState | undefined
  return (source) => {
    const haystack = source.chars
    if (haystack.length < minimumFragmentLength) return null
    suffixes ??= buildSearchSuffixes(needle)
    const fragment = longestSearchFragment(suffixes, haystack, length)
    // 一次编辑最多把剩余的 length - 1 个匹配字符分成前后两段。
    if (!fragment || fragment.length * 2 < length - 1) return null
    if (fragment.length >= minimumFragmentLength) {
      return fragment.length === length
        ? buildMatch(source, fragment.start, length, 1000, 'exact')
        : buildMatch(source, fragment.start, fragment.length, 700 + Math.round((fragment.length / length) * 200), 'fragment')
    }

    // 连续片段分数始终高于模糊命中。模糊分数并列时，过去短窗口先遍历。
    for (const windowLength of [length, length - 1, length + 1]) {
      const start = firstOneEditMatch(haystack, needle, windowLength)
      if (start >= 0) {
        return buildMatch(source, start, windowLength, 650 - Math.abs(length - windowLength) * 20, 'fuzzy')
      }
    }
    return null
  }
}

export function findBestSearchMatchInNormalized(
  normalizedHaystack: NormalizedSearchText,
  normalizedQuery: NormalizedSearchText,
): SearchMatch | null {
  return createNormalizedSearchMatcher(normalizedQuery)(normalizedHaystack)
}

export function createSearchMatcher(query: string): (text: string) => SearchMatch | null {
  if (query.length > MAX_SEARCH_QUERY_SOURCE_LENGTH) return () => null
  const normalizedQuery = normalizeSearchText(query)
  if (normalizedQuery.chars.length < 2 || normalizedQuery.chars.length > MAX_NORMALIZED_SEARCH_QUERY_LENGTH) return () => null
  const findMatch = createNormalizedSearchMatcher(normalizedQuery)
  return (text) => findMatch(normalizeSearchText(text))
}

export function findBestSearchMatch(text: string, query: string): SearchMatch | null {
  return createSearchMatcher(query)(text)
}
