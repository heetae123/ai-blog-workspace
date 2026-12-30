// Every word of the question page, in one place (docs/planning/B01_WORKSPACE_LINK.md 3). Written for somebody who has
// never heard of RAG: no word from that world is used here, and no name of a model outside of the command to install it.
import type { AskAnswer, AskReady } from './api'

type State = AskAnswer['state']
type Trouble = NonNullable<AskAnswer['trouble']>

const quoted = (words: readonly string[]) => words.map((word) => `‘${word}’`).join(', ')

const SLEEPING = 'AI를 미리 깨우고 있습니다. 처음 답은 30초쯤 걸릴 수 있습니다.'
const THERE = 'AI가 준비되었습니다.'
const OFF = 'AI가 꺼져 있거나 아직 설치되지 않았습니다'
const MISSING = 'Ollama는 켜졌습니다. 이제 AI를 내려받으세요'

export const ASK = {
  title: '내 글에 물어보기',
  empty: '질문을 먼저 적어 주세요.',

  /* on or off, and by which RAG (RagBar, RagPicker) */
  withPosts: '내 글로 답하기',
  onlyAi: 'AI가 원래 아는 것으로만 답합니다',
  changeRag: (name: string) => `${name}, 다른 RAG 고르기`,
  ragsFailed: '어떤 방법으로 답하는지 불러오지 못했습니다.',
  settingFailed: (why: string) => `바꾸지 못해서 원래대로 두었습니다. ${why}`,
  notSent: (why: string) => `방금 누른 것을 바꾸지 못해서, 질문을 보내지 않았습니다. ${why}`,
  pickTitle: '어떤 RAG로 답할까요?',
  pickText: '내가 승인한 RAG만 나옵니다. RAG는 AI가 내 글을 찾는 방법입니다.',
  pickYes: '확인',
  pickNo: '취소',
  marks: (all: number, right: number) => `시험 ${all}문제 중 ${right}개 맞힘`,
  newRag: '새 RAG 만들기',
  notApproved: (n: number) => `승인하지 않은 RAG ${n}개 보기`,
  turnedOff: '내 글로 답하기를 껐습니다',
  turnedOn: (name: string) => `내 글로 답하기를 켰습니다 · ${name}`,
  changedTo: (name: string) => `RAG를 바꿨습니다 · ${name}`,

  /* the box for a question */
  box: '내 글에 물어볼 질문',
  boxOff: 'AI에게 물어볼 질문',
  placeholder: '내 글에서 궁금한 것을 물어보세요',
  placeholderOff: 'AI에게 궁금한 것을 물어보세요',
  placeholderOn: '이어서 물어보세요. “그럼 주말에는?”처럼 짧게 물어도 됩니다',
  placeholderOnShort: '이어서 물어보세요',
  send: '물어보기',
  full: (letters: number) => `질문은 ${letters}자까지 쓸 수 있습니다.`,
  keys: { enter: '물어보기', shiftEnter: '줄 바꾸기' },

  /* before a question */
  hello: '무엇이 궁금하세요?',
  lead: (posts: number) => `지금까지 쓴 글 ${posts}개를 모두 읽어 두었습니다. 궁금한 것을 적으면 AI가 글에서 찾아 답합니다.`,
  leadOff: '지금은 내 글을 보지 않습니다. AI가 원래 아는 것으로만 답해서, 틀릴 수 있습니다.',
  stepsTitle: 'AI는 어떻게 답하나요?',
  steps: [
    { title: '글에서 찾기', text: '질문과 가장 잘 맞는 부분을 내 글에서 찾습니다.' },
    { title: 'AI가 읽기', text: '찾은 부분만 AI에게 보여 줍니다. AI는 이 컴퓨터 안에서 움직이고, 글을 인터넷으로 보내지 않습니다.' },
    { title: '새 문장으로 답하기', text: '어느 글을 보고 답했는지 함께 보여 줍니다. 글에 없으면 없다고 말합니다.' },
  ],
  see: '이 과정을 한 단계씩 보기',
  examplesTitle: '이렇게 물어보세요',
  examples: [(title: string) => `‘${title}’ 글에는 무슨 내용이 있어?`, (title: string) => `‘${title}’ 글을 짧게 정리해 줘`],
  scope: '휴지통에 있는 글은 찾지 않습니다. 글을 고치면 저절로 다시 읽습니다. 물어본 대화는 이 컴퓨터에 저장됩니다.',

  /* the conversations */
  talks: '지난 대화',
  noTalks: '물어본 대화가 여기에 차곡차곡 모입니다.',
  newTalk: '새 대화',
  moreTalks: '지난 대화 더 보기',
  earlier: '앞에 한 질문 더 보기',
  deleteTalk: (title: string) => `‘${title}’ 대화 지우기`,
  deleteTitle: '이 대화를 지울까요?',
  deleteText: (title: string) => `‘${title}’ 대화의 질문과 답이 모두 지워지며, 되돌릴 수 없습니다. 내 글은 그대로 남습니다.`,
  deleteYes: '대화 지우기',
  deleteNo: '그대로 두기',
  talkGone: '이 대화는 더 이상 없습니다. 지웠거나 주소가 잘못되었습니다.',

  /* a question */
  mine: '내 질문:',
  understood: (question: string) => `이렇게 알아들었습니다: ‘${question}’`,

  /* while it is answered */
  asking: '내 글에서 찾고 있습니다…',
  askingOff: 'AI에게 물어보고 있습니다…',
  waits: {
    WAITING: 'AI가 답할 준비를 하고 있습니다…',
    UNDERSTANDING: '앞에서 나눈 이야기와 이어서 질문을 이해하고 있습니다…',
    WAKING: 'AI를 깨우고 있습니다. 쉬고 있던 AI가 깨어나는 데 30초쯤 걸립니다.',
    READING: 'AI가 찾은 글을 읽고 있습니다…',
    SEARCHING: '답이 안 보여서, 다른 낱말로 한 번 더 찾고 있습니다…',
    WRITING: 'AI가 답을 쓰고 있습니다…',
    DONE: '',
  } satisfies Record<State, string>,

  /* the answer */
  answerTitle: 'AI의 답',
  found: '내 글에서 찾은 답',
  looked: '내 글에서 찾아봤습니다',
  without: '내 글을 보지 않은 답',
  withoutText: 'AI가 원래 아는 것으로만 답했습니다. 틀릴 수 있습니다.',
  trailTitle: '어떻게 찾았나:',
  trail: ({ posts, pieces }: { posts: number; pieces: number }, given: number) => [`글 ${posts}개`, `조각 ${pieces}개`, '점수 매기기', given > 0 ? `${given}개 고르기` : '맞는 조각 없음', '답'],
  care: 'AI가 쓴 답은 틀릴 수 있습니다. 중요한 내용은 원래 글에서 확인하세요.',
  numbers: (figures: readonly string[]) => `찾은 글에 없는 숫자가 답에 있습니다: ${quoted(figures)}. 꼭 원래 글에서 확인하세요.`,
  how: '어떻게 찾았는지 보기',
  again: '다시 물어보기',
  goSource: (n: number) => `근거 ${n}번 글 보기`,
  lost: '이 질문의 답은 끝까지 쓰지 못했습니다.',
  forgotten: '이 답은 완전히 지운 글을 보고 쓴 것이라, 글과 함께 지웠습니다.',
  finished: (text: string) => `답이 나왔습니다. ${text}`,
  finishedQuoting: (text: string) => `글에서 그대로 옮긴 문장입니다. ${text}`,

  /* the posts it comes from */
  sourcesTitle: '답을 찾은 글',
  readTitle: 'AI가 읽은 글', // the answer does not say which of them it comes from
  marked: '답과 비슷한 문장에 색을 칠했습니다.',
  others: (n: number) => `함께 찾은 다른 부분 ${n}곳 보기`,
  source: (n: number, title: string) => `${n}번 ${title}`,
  openPost: '이 글 열기',
  openPostNamed: (title: string) => `‘${title}’ 글 열기`,

  /* no answer */
  notFoundTitle: '내 글에서 답을 찾지 못했습니다',
  missing: (words: readonly string[]) => `글에 없는 말이 질문에 있습니다: ${quoted(words)}`,
  notFound: '지어내지 않고 찾지 못했다고 말씀드립니다. 글에 쓴 낱말로 바꿔서 다시 물어보세요.',
  closestTitle: '그나마 가까운 부분',
  closest: (n: number) => `그나마 가까운 부분 ${n}곳 보기`,

  /* the AI could not write it */
  quoteTitle: '글에서 그대로 옮긴 문장',
  troubles: {
    AI_OFF: 'AI가 꺼져 있거나 설치되지 않아서, 가장 알맞은 문장을 글에서 그대로 옮겼습니다.',
    AI_NO_MODEL: 'AI를 아직 내려받지 않아서, 가장 알맞은 문장을 글에서 그대로 옮겼습니다.',
    AI_FAILED: 'AI가 답을 끝내지 못해서, 가장 알맞은 문장을 글에서 그대로 옮겼습니다.',
    AI_TOO_SLOW: 'AI가 너무 오래 걸려서, 가장 알맞은 문장을 글에서 그대로 옮겼습니다.',
  } satisfies Record<Trouble, string>,
  nothingToQuote: {
    AI_OFF: 'AI가 꺼져 있거나 설치되지 않아서, 비슷한 말을 떠올려 다시 찾아보지는 못했습니다. 지금은 줄이지 말고 다 적어서 물어보세요.',
    AI_NO_MODEL: 'AI를 아직 내려받지 않아서, 비슷한 말을 떠올려 다시 찾아보지는 못했습니다. 지금은 줄이지 말고 다 적어서 물어보세요.',
    AI_FAILED: 'AI가 답을 끝내지 못했습니다. 다시 물어보면 될 수 있습니다.',
    AI_TOO_SLOW: 'AI가 너무 오래 걸려서 멈췄습니다. 다시 물어보면 될 수 있습니다.',
  } satisfies Record<Trouble, string>,

  /* the AI could not write an answer that needs no post */
  withoutNothing: '답하지 못했습니다',
  withoutTroubles: {
    AI_OFF: 'AI가 꺼져 있거나 설치되지 않았습니다. ‘내 글로 답하기’를 켜면, AI가 없어도 글에서 알맞은 문장을 찾아 드립니다.',
    AI_NO_MODEL: 'AI를 아직 내려받지 않았습니다. ‘내 글로 답하기’를 켜면, AI가 없어도 글에서 알맞은 문장을 찾아 드립니다.',
    AI_FAILED: 'AI가 답을 끝내지 못했습니다. 다시 물어보면 될 수 있습니다.',
    AI_TOO_SLOW: 'AI가 너무 오래 걸려서 멈췄습니다. 다시 물어보면 될 수 있습니다.',
  } satisfies Record<Trouble, string>,

  /* how to get the AI going, one step after the other: the page looks by itself how far it is */
  aiOffTitle: OFF,
  aiOff: '설치한 적이 있으면 Windows 시작 메뉴에서 Ollama(올라마)를 찾아 누르세요. 처음이면 먼저 내려받아 설치해야 합니다.',
  aiDownload: 'Ollama 내려받기 (새 창)',
  aiDownloadPage: 'https://ollama.com/download',
  aiOffNext: '다 되면 이 안내가 저절로 바뀝니다. 그동안에도 물어볼 수 있고, 글에 있는 문장을 그대로 보여 드립니다.',
  aiOffNextOff: '다 되면 이 안내가 저절로 바뀝니다. 그동안에는 위의 ‘내 글로 답하기’를 켜고 물어보세요. 글에 있는 문장을 그대로 찾아 드립니다.',
  aiMissingTitle: MISSING,
  aiMissing:
    'Windows 시작 메뉴에서 ‘cmd’를 찾아 연 다음, 아래 한 줄을 붙여 넣고 Enter를 누르세요. 크기가 6GB쯤이라 오래 걸릴 수 있지만 한 번만 하면 됩니다.',
  aiMissingNext: '맨 아랫줄에 ‘success’가 나오면 끝입니다. 이 안내도 저절로 사라집니다.',
  aiThere: THERE,
  aiNow: { READY: THERE, WAKING: SLEEPING, OFF, NO_MODEL: MISSING, ASLEEP: '' } satisfies Record<AskReady['ai'], string>,
  aiReady: 'AI가 준비되었습니다. ‘다시 물어보기’를 누르면 새 문장으로 답합니다.',
  installCommand: (model: string) => `ollama pull ${model}`,
  copy: '복사',
  copied: '복사했습니다',
  copyFailed: '복사하지 못했습니다. 글자를 끌어서 복사해 주세요.',
  sleeping: SLEEPING,

  /* ways out */
  noPostsTitle: '아직 물어볼 글이 없습니다.',
  noPosts: '글을 쓰면 여기에서 바로 물어볼 수 있습니다. 따로 준비할 것은 없습니다.',
  write: '새 글 쓰기',
  search: '글 검색으로 찾기',
} as const
