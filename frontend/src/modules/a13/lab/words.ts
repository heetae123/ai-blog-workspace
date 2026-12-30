// The words and sentences of the practice network.

export const GROUPS: readonly (readonly [string, readonly string[]])[] = [
  ['동물', ['고양이', '강아지', '토끼', '햄스터']],
  ['먹이', ['밥', '사료', '간식', '당근']],
  ['자는 곳', ['방석', '상자', '이불']],
  ['탈것', ['버스', '택시', '트럭', '기차']],
  ['길', ['도로', '시내', '다리']],
  ['서는 곳', ['정류장', '주차장', '역']],
  ['움직임', ['먹는다', '잔다', '달린다', '선다']],
]
export const WORDS: readonly string[] = GROUPS.flatMap(([, words]) => words)
export const GROUP_OF: readonly number[] = GROUPS.flatMap(([, words], g) => words.map(() => g))
/** The group of the verbs: it is left out when asking whether words of one kind came together. */
export const VERBS = GROUPS.length - 1
export const V = WORDS.length
export const word = (text: string) => WORDS.indexOf(text)

/** Sentences never practised; a guess that makes one of them counts as right too. */
const NEW: readonly (readonly [string, string, string])[] = [
  ['강아지', '간식', '먹는다'],
  ['햄스터', '이불', '잔다'],
  ['토끼', '방석', '잔다'],
  ['택시', '다리', '달린다'],
  ['트럭', '시내', '달린다'],
]
export const NEW_TRIPLES: readonly (readonly number[])[] = NEW.map((s) => s.map(word))

/** 0 = who, 1 = what or where, 2 = does what. */
export const role = (w: number) => (GROUP_OF[w] === VERBS ? 2 : GROUP_OF[w] === 0 || GROUP_OF[w] === 3 ? 0 : 1)
/** Three words of a sentence in the order they are said. */
export const inOrder = (words: readonly number[]) => [...words].sort((a, b) => role(a) - role(b))

const hasFinal = (text: string) => (text.charCodeAt(text.length - 1) - 0xac00) % 28 !== 0
const PARTICLES = { 은: ['은', '는'], 을: ['을', '를'], 이: ['이', '가'], 과: ['과', '와'], 으로: ['으로', '로'] } as const
/** The word with the particle that fits its last letter. */
export function josa(text: string, particle: keyof typeof PARTICLES): string {
  const [closed, open] = PARTICLES[particle]
  const final = (text.charCodeAt(text.length - 1) - 0xac00) % 28
  // 로 follows ㄹ (8) as it follows a vowel.
  return text + (hasFinal(text) && !(particle === '으로' && final === 8) ? closed : open)
}

/** "‘목욕’이": the particle stands behind the quotation mark. */
export const quoted = (text: string, particle: keyof typeof PARTICLES) => `‘${text}’${josa(text, particle).slice(text.length)}`

/** The sentence with its particles: ["토끼는", "당근을", "먹는다"]. */
export function written(words: readonly number[]): [string, string, string] {
  const [who, what, does] = inOrder(words).map((w) => WORDS[w])
  const where = does === '잔다' ? `${what}에서` : does === '선다' ? `${what}에` : josa(what, '을')
  return [josa(who, '은'), where, does]
}
