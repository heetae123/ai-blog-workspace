// Every word of the question page, in one place (docs/planning/B01_WORKSPACE_LINK.md 3). Written for somebody who has
// never heard of RAG: no word from that world is used here, and no name of a model outside of the command to install it.
import type { AskAnswer } from './api'

type State = AskAnswer['state']
type Trouble = NonNullable<AskAnswer['trouble']>

const quoted = (words: readonly string[]) => words.map((word) => `‘${word}’`).join(', ')

export const ASK = {
  title: '내 글에 물어보기',
  empty: '질문을 먼저 적어 주세요.',

  /* before a question */
  lead: (posts: number) => `지금까지 쓴 글 ${posts}개를 모두 읽어 두었습니다. 궁금한 것을 적으면 AI가 글에서 찾아 답합니다.`,
  stepsTitle: '이렇게 답합니다',
  steps: [
    { title: '글에서 찾기', text: '질문에 쓴 낱말이 많이 나오는 곳을 내 글에서 찾습니다.' },
    { title: 'AI가 읽기', text: '찾은 부분만 AI에게 보여 줍니다. AI는 이 컴퓨터 안에서 움직이고, 글을 인터넷으로 보내지 않습니다.' },
    { title: '새 문장으로 답하기', text: '어느 글을 보고 답했는지 함께 보여 줍니다. 글에 없으면 없다고 말합니다.' },
  ],
  see: '이 과정을 입체로 보기',
  examplesTitle: '이런 것을 물어볼 수 있습니다',
  examples: [(title: string) => `‘${title}’ 글에는 무슨 내용이 있어?`, (title: string) => `‘${title}’ 글을 짧게 정리해 줘`],
  scope: '휴지통에 있는 글은 찾지 않습니다. 글을 고치면 저절로 다시 읽습니다.',

  /* while it is answered */
  asking: '내 글에서 찾고 있습니다…',
  waits: {
    WAITING: 'AI가 답할 준비를 하고 있습니다…',
    WAKING: 'AI를 깨우고 있습니다. 쉬고 있던 AI가 깨어나는 데 30초쯤 걸립니다.',
    READING: 'AI가 찾은 글을 읽고 있습니다…',
    SEARCHING: '답이 안 보여서, 다른 낱말로 한 번 더 찾고 있습니다…',
    WRITING: 'AI가 답을 쓰고 있습니다…',
    DONE: '',
  } satisfies Record<State, string>,

  /* the answer */
  answerTitle: 'AI의 답',
  care: 'AI가 쓴 답은 틀릴 수 있습니다. 중요한 내용은 원래 글에서 확인하세요.',
  numbers: (figures: readonly string[]) => `찾은 글에 없는 숫자가 답에 있습니다: ${quoted(figures)}. 꼭 원래 글에서 확인하세요.`,
  how: '어떻게 찾았는지 입체로 보기',
  again: '다시 물어보기',
  goSource: (n: number) => `근거 ${n}번 글 보기`,
  finished: (text: string) => `답이 나왔습니다. ${text}`,
  finishedQuoting: (text: string) => `글에서 그대로 옮긴 문장입니다. ${text}`,

  /* the posts it comes from */
  sourcesTitle: '답을 찾은 글',
  readTitle: 'AI가 읽은 글', // the answer does not say which of them it comes from
  marked: '답과 비슷한 문장에 색을 칠했습니다.',
  foundTitle: '먼저 찾은 글',
  others: (n: number) => `함께 찾은 다른 부분 ${n}곳`,
  source: (n: number) => `${n}번`,
  samePost: '같은 글의 다른 부분',
  openPost: '이 글 열기',
  openPostNamed: (title: string) => `‘${title}’ 글 열기`,

  /* no answer */
  notFoundTitle: '내 글에서 답을 찾지 못했습니다',
  missing: (words: readonly string[]) => `글에 없는 말이 질문에 있습니다: ${quoted(words)}`,
  notFound: '지어내지 않고 찾지 못했다고 말씀드립니다. 글에 쓴 낱말로 바꿔서 다시 물어보세요.',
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
    AI_OFF: 'AI가 꺼져 있거나 설치되지 않아서 글자가 같은 낱말로만 찾았습니다. AI가 켜지면 비슷한 말로도 찾습니다.',
    AI_NO_MODEL: 'AI를 아직 내려받지 않아서 글자가 같은 낱말로만 찾았습니다. AI를 내려받으면 비슷한 말로도 찾습니다.',
    AI_FAILED: 'AI가 답을 끝내지 못했습니다. 다시 물어보면 될 수 있습니다.',
    AI_TOO_SLOW: 'AI가 너무 오래 걸려서 멈췄습니다. 다시 물어보면 될 수 있습니다.',
  } satisfies Record<Trouble, string>,

  /* how to get the AI going, one step after the other: the page looks by itself how far it is */
  aiOffTitle: 'AI가 꺼져 있거나 아직 설치되지 않았습니다',
  aiOff: '설치한 적이 있으면 Windows 시작 메뉴에서 Ollama(올라마)를 찾아 누르세요. 처음이면 먼저 내려받아 설치해야 합니다.',
  aiDownload: 'Ollama 내려받기 (새 창)',
  aiDownloadPage: 'https://ollama.com/download',
  aiOffNext: '다 되면 이 안내가 저절로 바뀝니다. 그동안에도 물어볼 수 있고, 글에 있는 문장을 그대로 보여 드립니다.',
  aiMissingTitle: 'Ollama는 켜졌습니다. 이제 AI를 내려받으세요',
  aiMissing:
    'Windows 시작 메뉴에서 ‘cmd’를 찾아 연 다음, 아래 한 줄을 붙여 넣고 Enter를 누르세요. 크기가 6GB쯤이라 오래 걸릴 수 있지만 한 번만 하면 됩니다.',
  aiMissingNext: '맨 아랫줄에 ‘success’가 나오면 끝입니다. 이 안내도 저절로 사라집니다.',
  aiThere: 'AI가 준비되었습니다.',
  aiReady: 'AI가 준비되었습니다. ‘다시 물어보기’를 누르면 새 문장으로 답합니다.',
  installCommand: (model: string) => `ollama pull ${model}`,
  copy: '복사',
  copied: '복사했습니다',
  copyFailed: '복사하지 못했습니다. 글자를 끌어서 복사해 주세요.',
  sleeping: 'AI를 미리 깨우고 있습니다. 처음 답은 30초쯤 걸릴 수 있습니다.',

  /* ways out */
  noPostsTitle: '아직 물어볼 글이 없습니다.',
  noPosts: '글을 쓰면 여기에서 바로 물어볼 수 있습니다. 따로 준비할 것은 없습니다.',
  write: '새 글 쓰기',
  search: '글 검색으로 찾기',

  /* the 3D page */
  sceneTitle: '어떻게 찾는지 입체로 보기',
  toAnswer: '답으로 돌아가기',
  toAsk: '물어보기로 돌아가기',
  openMenu: '메뉴 열기',
} as const
