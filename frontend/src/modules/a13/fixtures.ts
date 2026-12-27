import type { AskScene } from './api'

/** What the service answers to POST /ask/scene for two short posts, as it came. */
export const SCENE: AskScene = {
  source: 'mine',
  chosen: 'mine',
  method: 'keyword',
  answer: { text: '도서관은 아침 9시에 열고 저녁 8시에 닫습니다.', abstained: false, from: 1, missing_words: [] },
  query: '도서관은 몇 시에 닫아?',
  n_texts: 2,
  n_pieces: 2,
  n_matched: 1,
  n_entries: 72,
  texts: [
    {
      name: '마을 도서관 안내',
      opening: '마을 도서관 안내\n\n여는 시간\n\n도서관은 아침 9시에 열고 저녁 8시에 닫습니다. 매주 월요일은 쉽니다.\n\n책 빌리기\n\n책은 한 사람이 다섯 권까지 빌릴 수 있습니다.',
      n_pieces: 1,
    },
    { name: '집안일 나누기', opening: '집안일 나누기\n\n쓰레기는 월요일에 버립니다. 설거지는 저녁에 합니다.', n_pieces: 1 },
  ],
  pieces: [
    {
      text: 0,
      number: 1,
      body: '마을 도서관 안내\n마을 도서관 안내\n\n여는 시간\n\n도서관은 아침 9시에 열고 저녁 8시에 닫습니다. 매주 월요일은 쉽니다.\n\n책 빌리기\n\n책은 한 사람이 다섯 권까지 빌릴 수 있습니다.',
      above: 'title',
      marks: [[3, 6, 0], [13, 16, 0], [24, 25, 2], [28, 32, 0], [37, 39, 2], [47, 49, 2], [50, 51, 3]],
      repeated: [10, 10],
      score: 6.148247,
      parts: [3.654456, 0.0, 1.885239, 0.608552],
      rank: 1,
    },
    {
      text: 1,
      number: 1,
      body: '집안일 나누기\n집안일 나누기\n\n쓰레기는 월요일에 버립니다. 설거지는 저녁에 합니다.',
      above: 'title',
      marks: [],
      repeated: [8, 8],
      score: 0.0,
      parts: [0.0, 0.0, 0.0, 0.0],
      rank: null,
    },
  ],
  words: [
    { text: '도서관은', cut: ['도', '도서', '서관', '관은'], n_pieces: 1 },
    { text: '몇', cut: ['몇'], n_pieces: 0 },
    { text: '시에', cut: ['시', '시에'], n_pieces: 1 },
    { text: '닫아', cut: ['닫', '닫아'], n_pieces: 1 },
  ],
  cards: [
    { text: '도서', word: 0, pieces: [0], n_pieces: 1 },
    { text: '시에', word: 2, pieces: [0], n_pieces: 1 },
    { text: '닫', word: 3, pieces: [0], n_pieces: 1 },
    { text: '권까', word: null, pieces: [0], n_pieces: 1 },
    { text: '나누', word: null, pieces: [1], n_pieces: 1 },
    { text: '다섯', word: null, pieces: [0], n_pieces: 1 },
    { text: '월요', word: null, pieces: [0, 1], n_pieces: 2 },
    { text: '저녁', word: null, pieces: [0, 1], n_pieces: 2 },
  ],
  quote: { piece: 0, parts: [[28, 55]] },
}

/** The same posts before anybody has asked something. */
export const UNASKED: AskScene = {
  ...SCENE,
  answer: { text: '', abstained: true, from: null, missing_words: [] },
  query: '',
  n_matched: 0,
  pieces: SCENE.pieces.map((piece) => ({ ...piece, marks: [], score: 0, parts: [], rank: null })),
  words: [],
  cards: SCENE.cards.map((card) => ({ ...card, word: null })),
  quote: null,
}
