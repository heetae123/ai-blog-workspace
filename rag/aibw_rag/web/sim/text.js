// Every word the simulation shows, in one place. Numbers always come from what was computed.
// The lab and the workspace show the same scenes. Where they say something else, `d.lab` decides:
// in the workspace the texts are the reader's own posts, and an AI writes the answer.

/** The same texts with an invisible joiner where a browser would break a line inside a word:
 * ‘밥’|이라는, 4.2%|밖에. (The first page has a copy of this: it must work without modules.) */
export const glued = (value) => {
  if (typeof value === "string") return value.replace(/([’”'")%])(?=[가-힣])/g, "$1\u2060").replace(/([가-힣])(?=\()/g, "$1\u2060");
  if (typeof value === "function") return (...given) => glued(value(...given));
  if (Array.isArray(value)) return value.map(glued);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, one]) => [key, glued(one)]));
};

export const percent = (part) => {
  const value = part * 100;
  if (part < 1 && value >= 99.5) return `${Math.min(value, 99.9).toFixed(1)}%`; // not quite all
  if (value >= 9.95 || value < 0.05) return `${Math.round(value)}%`;
  return `${value.toFixed(1)}%`;
};
export const count = (n) => n.toLocaleString("ko-KR");

/** A particle that fits the end of a word: ("밥", "을/를") -> "을", ("7", "은/는") -> "은". Nobody
 * knows how a foreign word is read, so it gets both: ("Docker", "은/는") -> "은(는)". */
export function particle(word, pair) {
  const [closed, open] = pair.split("/");
  const code = word.charCodeAt(word.length - 1) - 0xac00;
  const hangul = code >= 0 && code < 11172;
  if (!hangul && !/[0-9]$/.test(word)) return `${closed}(${open})`;
  const ends = hangul ? code % 28 !== 0 : /[013678]$/.test(word); // in a consonant
  const softly = hangul ? code % 28 === 8 : /[178]$/.test(word); // in ㄹ
  return ends && !(pair === "으로/로" && softly) ? closed : open;
}
const quoted = (word, pair) => `‘${word}’${particle(word, pair)}`;
const NTH = ["첫", "두", "세", "네", "다섯", "여섯", "일곱", "여덟", "아홉", "열"];
const nth = (n) => (n > NTH.length ? `${n}번째` : `${NTH[n - 1]} 번째`);

export const SHELL = glued({
  scenes: [
    { id: "search", name: "답을 찾는 과정", note: "질문하면 안에서 생기는 일" },
    { id: "learn", name: "신경망이 배우는 과정", note: "전구와 전선이 배우는 모습" },
    { id: "settings", name: "설정을 바꾸면", note: "같은 시험을 보게 해서 비교" },
  ],
  scenesLabel: "어떤 과정을 볼까요?",
  loading: "장면을 만드는 중입니다…",
  loadingSettings: "글을 다섯 가지 방법으로 준비하고 시험을 보게 하는 중입니다…",
  step: (n, all) => `${n} / ${all}`,
  previous: "이전",
  next: "다음",
  again: "처음부터 다시",
  play: "저절로 넘기기",
  pause: "멈추기",
  jump: (n, title) => `${n}번 장면: ${title}`,
  reset: "처음 위치로",
  hint: "끌면 돌아가고, 휠을 굴리면 가까워집니다",
  hintTouch: "끌면 돌아가고, 두 손가락으로 벌리면 가까워집니다",
  putBack: "그림에서 아무 곳이나 누르면 제자리로 돌아갑니다", // while something is held up to be read
  noPicture: "이 컴퓨터에서는 입체 그림을 그릴 수 없습니다. 같은 내용을 글과 숫자로 보여 드립니다.",
  retry: "다시 시도",
  offline: (press) => `실험실 프로그램과 연결이 끊겼습니다. 프로그램이 꺼졌거나 멈췄습니다. start\u2011lab.bat 파일을 다시 실행한 뒤 ‘${press}’를 눌러 주세요.`,
  failed: "장면을 만들지 못했습니다. 다시 시도해 주세요.",
  toFiles: "자료 고치러 가기",
  lost: "그림이 잠시 멈췄습니다. 글과 숫자는 그대로 볼 수 있습니다.",
  redraw: "그림 다시 그리기",
});

/* ---------- scene 2: the network learns ---------- */

export const LEARN = glued({
  captionShown: "보이는 낱말",
  captionCells: "가운데 전구",
  captionAnswer: "빈칸에 들어갈 낱말",
  legendStrong: "앞 전구가 밝으면 다음 전구도 밝게 하는 전선",
  legendWeak: "앞 전구가 밝으면 다음 전구를 어둡게 하는 전선",
  legendThick: "굵을수록 신호를 세게 보냅니다",
  solved: "푼 문제",
  right: "맞힌 문제",
  outOf: (n, all) => `${all}개 중 ${n}개`,
  graphLabel: "문제를 풀수록 맞힌 문제가 늘어나는 그림",
  slider: "배우는 정도를 직접 움직여 보기",
  replay: "처음부터 다시 배우기",
  pickTitle: "직접 물어보기",
  pickHint: "왼쪽 선반에서 전구나 낱말을 두 개 눌러 보세요.",
  pickHintPlain: "다른 낱말 두 개로도 물어보세요.",
  pickOne: "하나 더 골라 주세요.",
  samples: "눌러 보세요",
  practised: "연습할 때 본 문제입니다.",
  fresh: "연습할 때 본 적이 없는 문제입니다.",
  nonsense: "연습 문장에 없던 짝이라서, 맞는 답을 정해 두지 않았습니다. 신경망은 모른다고 말할 줄 몰라서 언제나 무언가를 답합니다. 그럴듯한지 직접 판단해 보세요.",
  rightAnswer: "맞는 답",
  beforeOnce: "고치기 전",
  afterOnce: "한 번 고친 뒤",
  before: "배우기 전",
  after: "배운 뒤",
  word: "낱말",
  nearest: "가장 닮은 낱말",
  legendAlike: "가장 닮은 낱말끼리 이은 선 (굵을수록 많이 닮음)",
  closer: "배우기 전에는 점들이 가운데에 몰려 있어서, 더 가까이에서 보여 드립니다.",
  flattened: "색은 보기 쉽게 사람이 칠했습니다. 점의 자리는 그림으로 그리려고 간단히 줄인 것입니다. 그래서 가까워 보여도 덜 닮은 낱말일 수 있습니다. 정말로 가장 닮은 낱말끼리는 선으로 이었습니다.",
  counted: "맞는 낱말이 여럿인 문제는 그중 하나만 답해도 맞힌 것으로 셉니다.",
  question: "질문",
  likeness: "닮은 정도",
  sameWords: (n) => (n ? `질문과 같은 낱말 ${n}개` : "질문과 같은 낱말 없음"),
  steps: [
    (d) => ({
      title: d.picture ? "신경망을 전구와 전선으로 그렸습니다" : "신경망은 뇌를 흉내 낸 계산입니다",
      lines: [
        `${d.picture ? "신경망은 뇌를 흉내 낸 계산 방법입니다." : "전구와 전선으로 생각해 보세요."} 전구 하나가 뇌세포 하나이고, 전구끼리는 전선으로 이어져 있습니다.`,
        `왼쪽 전구 ${d.words}개는 보이는 낱말, 가운데 ${d.cells}개는 생각하는 자리, 오른쪽 ${d.words}개는 답할 낱말입니다. 전선은 모두 ${d.wires}개입니다.`,
        "이 신경망은 이 컴퓨터에서 실제로 배웠습니다. 전선 굵기도, 문제를 풀 때 전구 밝기도 모두 진짜로 계산한 값입니다.",
      ],
    }),
    (d) => ({
      title: "문제를 하나 냅니다",
      lines: [
        `“${d.problem}” 빈칸에 들어갈 낱말을 맞히는 문제입니다.`,
        `빈칸 말고 보이는 낱말은 ‘${d.shown[0]}’와 ‘${d.shown[1]}’입니다. 이 두 낱말의 전구를 켭니다.`.replace(`‘${d.shown[0]}’와`, quoted(d.shown[0], "과/와")),
      ],
    }),
    () => ({
      title: "신호가 전선을 따라 흐릅니다",
      lines: [
        "켜진 전구에서 가운데로 신호가 갑니다. 굵은 전선은 세게, 가는 전선은 약하게 보냅니다.",
        "가운데 전구는 받은 신호를 모두 더해서 얼마나 밝을지 정합니다. 그리고 오른쪽으로 다시 신호를 보냅니다.",
        "오른쪽에서 가장 밝은 전구가 신경망의 답입니다.",
      ],
    }),
    (d) => ({
      title: "처음에는 아무렇게나 답합니다",
      lines: [
        "아직 배운 적이 없어서 전선 굵기가 제멋대로입니다. 그래서 모든 낱말이 비슷비슷하게 나옵니다.",
        d.picture ? "오른쪽 전구는 작은 차이도 보이도록 늘 실제보다 밝게 그립니다. 정확한 값은 숫자로 적습니다." : "",
        `숫자는 그 낱말을 얼마나 자신 있게 골랐는지입니다. ${d.words}개를 모두 더하면 100%입니다. 1등으로 고른 ${quoted(d.guess, "이/가")} ${d.guessPart}이고, 맞는 답 ${quoted(d.answer, "은/는")} ${d.answerPart}밖에 안 됩니다.`,
        `이때 연습 문제 ${d.problems}개를 풀게 하면 ${d.rightBefore}개만 맞힙니다. ${LEARN.counted}`,
      ],
    }),
    (d) => ({
      title: "틀린 만큼 전선을 조금 고칩니다",
      lines: [
        "맞는 답을 알려 줍니다. 그러면 오른쪽에서 왼쪽으로 거꾸로 거슬러 가며 전선을 고칩니다. 맞는 답은 더 밝아지고, 틀린 답은 대부분 조금 어두워집니다.",
        `한 번 고치자 ${quoted(d.answer, "이/가")} ${d.answerPart}에서 ${d.answerOnce}로 올랐습니다. 아주 조금입니다.`,
        d.picture ? `눈에 보이지 않을 만큼 작아서, 그림에서는 바뀐 양을 ${d.exaggerated}배로 키워 그렸습니다.` : "",
      ],
    }),
    (d) => ({
      title: "연습을 되풀이합니다",
      lines: [
        `문장 ${d.sentences}개로 문제 ${d.problems}개를 만들었습니다. 이것을 ${d.rounds}번 되풀이합니다. 풀고, 틀린 만큼 고치고, 또 풉니다.`,
        "전선이 점점 굵어지면서 맞히는 문제가 늘어납니다. 이렇게 전선을 고쳐 가는 일이 ‘배우는 것’입니다. 어려운 말로는 ‘학습’이라고 합니다.",
      ],
    }),
    (d) => ({
      title: "다시 물어봅니다",
      lines: [
        `${quoted(d.shown[0], "과/와")} ${quoted(d.shown[1], "을/를")} 다시 보여 주니 ${quoted(d.answer, "이/가")} ${d.answerEnd}가 됐습니다. 처음에는 ${d.answerPart}였습니다.`,
        `연습할 때 보여 주지 않은 문제도 ${d.fresh}개 중 ${d.rightFresh}개를 맞혔습니다. 답을 통째로 외운 것만은 아니라는 뜻입니다.`,
      ],
    }),
    (d) => ({
      title: "비슷한 낱말끼리 모입니다",
      lines: [
        `낱말마다 가운데로 가는 전선이 ${d.cells}개 있습니다. ${d.picture ? "이 전선들의 굵기와 색이 비슷한 낱말끼리 가까이 오도록 점을 찍었습니다." : "이 전선들이 보내는 신호가 비슷할수록 서로 닮은 낱말입니다."}`,
        "배우기 전에는 뒤죽박죽이었는데, 배우고 나니 비슷한 낱말끼리 모였습니다. 비슷하다고 알려 준 적은 없습니다. 같은 빈칸에 들어가는 낱말이라서 가까워졌습니다.",
        `낱말 ${d.words}개 중 ${d.alikeRight}개는 가장 닮은 낱말이 같은 종류입니다. 배우기 전에는 ${d.alikeBefore}개뿐이었습니다.${d.alikeWrong ? ` ${quoted(d.alikeWrong[0], "은/는")} 배운 뒤에도 엉뚱하게 ${quoted(d.alikeWrong[1], "과/와")} 가장 닮았습니다. 신경망도 이렇게 틀립니다.` : ""}`,
      ],
    }),
    (d) => ({
      title: "글을 찾을 때 이렇게 씁니다",
      lines: [
        `“${d.question}”이라고 물으면 “${d.found}”를 찾아냅니다. ‘밥’이라는 글자가 없어도, ‘밥’과 ${quoted(d.like, "이/가")} 닮은 낱말이기 때문입니다.`,
        `글을 먼저 찾아보고 답하는 방법을 RAG(래그)라고 합니다. 큰 RAG는 아주 큰 신경망으로 이렇게 뜻이 가까운 글을 찾습니다. ${d.lab ? "이 실험실의 ‘찾는 방법’에는 아직 신경망이 없습니다. 글자를 세고 비교해서 찾습니다."
          : "내 글에 물어볼 때, 글을 찾는 일은 신경망이 하지 않습니다. 글자를 세고 비교해서 찾습니다. 찾은 글을 읽고 답을 쓰는 AI가 아주 큰 신경망입니다."}`,
        "꼭 기억하세요. RAG는 내 글을 외우지 않습니다. 물어볼 때마다 글을 찾아봅니다. 신경망의 공부는 그 전에 미리 끝나 있습니다.",
      ],
    }),
  ],
});

/* ---------- scene 1: from a question to its answer ---------- */

export const points = (score) => {
  if (score >= 9.95) return `${Math.round(score)}점`;
  return `${score >= 0.05 || score === 0 ? score.toFixed(1) : Number(score.toPrecision(1))}점`; // 0.02점, not 0.0점
};
const listed = (words) => words.map((word) => `‘${word}’`).join(", ");
const listedWith = (words, pair) => [...words.slice(0, -1).map((word) => `‘${word}’`), quoted(words.at(-1), pair)].join(", ");

const ELSEWHERE = {
  words: "질문에 쓴 낱말로는 답을 찾지 못했습니다. 그래서 AI가 비슷한 말을 떠올려 한 번 더 찾았습니다. 이 답은 그때 찾은 조각을 읽고 쓴 것이라, 그 조각은 그림에 없습니다.",
  changed: "이 답을 쓴 뒤에 글이 바뀌었습니다. 그래서 답을 쓸 때 읽은 조각은 그림에 없습니다. 같은 질문을 다시 물어보면 지금 글로 답합니다.",
};

/** The last step where an AI writes the answer: `d.ai` is what is known of it (writing.js). */
const AI_WRITES = (d) => {
  const { state, refused, elsewhere } = d.ai;
  const other = "질문에 쓴 말과 글에 쓴 말이 다를 수 있어서, AI가 비슷한 말을 떠올려 한 번 더 찾습니다.";
  if (state === "reading") {
    return {
      title: "AI가 조각을 읽습니다",
      lines: [
        `꺼낸 조각 ${d.best.length}개와 질문만 AI에게 줍니다. AI는 아주 큰 신경망이고, 이 컴퓨터 안에서 움직입니다.`,
        "AI에게는 이 조각에 적힌 것만 보고 답하라고 시킵니다. 그래서 내 글에 근거한 답을 쓸 수 있습니다.",
      ],
    };
  }
  if (state === "searching") return { title: "다른 낱말로 한 번 더 찾습니다", lines: [`${d.best.length ? "꺼낸 조각에는" : "똑같은 카드가 나온 조각이 없어서"} 답이 없었습니다. ${other}`] };
  if (refused) {
    return {
      title: "찾지 못했다고 말합니다",
      lines: [
        d.missing.length ? `${listedWith(d.missing, "은/는")} 글에 없는 말입니다.` : "",
        `${d.best.length ? "AI가 꺼낸 조각을 읽었지만 답이 없었습니다. " : ""}비슷한 말로 한 번 더 찾아봐도 없었습니다. 그래서 지어내지 않고, 찾지 못했다고 말합니다.`,
        "모르는 것을 모른다고 말하는 것은 아주 중요합니다. AI는 모르면서도 그럴듯하게 지어낼 때가 있기 때문입니다.",
        "글에 분명히 답이 있다면, 글에 나오는 낱말로 바꿔 물어보세요.",
      ],
    };
  }
  return {
    title: "AI가 새 문장으로 답을 씁니다",
    lines: [
      ELSEWHERE[elsewhere] ?? "AI가 꺼낸 조각을 읽고, 거기 적힌 것으로 답을 씁니다. 문장 끝의 번호는 몇 번 조각을 보고 썼는지입니다.",
      "글을 먼저 찾아보고 답하는 이 방법을 RAG(래그)라고 합니다.",
      "조심하세요. AI는 모르면서도 그럴듯하게 지어낼 때가 있습니다. 중요한 내용은 원래 글에서 꼭 확인하세요.",
    ],
  };
};

export const SEARCH = glued({
  points,
  rank: (n) => `${n}등`,
  // Pieces are found by their cards. A letter in the middle of a word has no card of its own (밥
  // of 아침밥), so none of these may speak of letters "that are there".
  inPieces: (n) => `${count(n)}조각에서 나옴`,
  card: (text) => `‘${text}’ 카드`,
  sharing: "낱말마다 똑같은 카드가 나온 조각을 세었습니다.",
  shared: (n) => `${count(n)}조각`,
  nowhere: "똑같은 카드 없음",
  notThere: "글에 없는 말",
  answerTitle: "찾은 답",
  aiTitle: "AI의 답",
  aiReads: "AI가 읽고 있습니다…",
  aiSearches: "다른 낱말로 한 번 더 찾고 있습니다…",
  ai: "AI",
  numbered: (n) => `${n}번`,
  usedPiece: (n, name, number) => `${n}번: ${name} · ${nth(number)} 조각`,
  doubtful: "엉뚱한 답일 수 있음",
  notFound: "찾지 못했습니다",
  refusal: "글에서 답을 찾지 못했습니다.",
  asked: "질문",
  ask: "물어보기",
  asking: "찾는 중…",
  empty: "질문을 먼저 적어 주세요.",
  shortened: (n) => `질문이 길어서 앞의 ${n}자만 썼습니다.`,
  full: (n) => `질문은 ${n}자까지 쓸 수 있습니다.`,
  usesMine: "내 글로 보여 줍니다.",
  noneOfMine: "내 글이 아직 없어서 예제 글로 보여 줍니다.",
  askOwn: "내 글에서 궁금한 것을 적어 주세요.",
  write: "질문 적기",
  usesExample: "예제 글로 보여 줍니다.",
  onlyKeyword: "이 장면은 늘 ‘낱말로 찾기’로 찾습니다. 지금 고른 방법의 답과 다를 수 있습니다.",
  part: (name, number) => `${name} · ${nth(number)} 조각`,
  press: "그림에서 조각을 누르거나 아래에서 고르면 크게 볼 수 있습니다.",
  pressPlain: "아래에서 고르면 그 조각을 읽을 수 있습니다.",
  allPieces: "모든 조각 보기",
  noPiece: "조각 고르기",
  pressCard: "카드를 누르면 그 카드가 나온 조각만 밝아집니다.",
  pressCardPlain: "글자를 누르면 그 카드가 몇 조각에서 나왔는지 알려 줍니다.",
  pressRow: "누르면 그 조각을 크게 볼 수 있습니다.",
  more: (n) => `그 밖에 ${count(n)}개`,
  noWords: "질문에 찾을 수 있는 낱말이 없습니다.",
  steps: [
    (d) => ({
      title: "글을 읽습니다",
      lines: [
        d.picture ? `${d.mine ? "내 글" : "예제 글"} ${count(d.texts)}개${d.texts > d.drawnTexts ? ` 중 ${d.drawnTexts}개가` : "가"} 책상 위에 있습니다. 컴퓨터는 글을 처음부터 끝까지 모두 읽습니다.`
          : `컴퓨터가 ${d.mine ? "내 글" : "예제 글"} ${count(d.texts)}개를 처음부터 끝까지 모두 읽습니다.`,
        "아직 뜻은 모릅니다. 글자를 그대로 읽어 둘 뿐입니다.",
      ],
    }),
    (d) => ({
      title: "조각으로 나눕니다",
      lines: [
        `긴 글을 400자쯤 되는 조각으로 나눕니다. 되도록 문장이 끝나는 곳에서 자릅니다. 모두 ${count(d.pieces)}조각이 됐습니다.${d.pieces > d.drawnPieces ? ` ${d.picture ? "그림에는" : "아래에서는"} ${d.drawnPieces}조각만 볼 수 있습니다.` : ""}`,
        "나누어 두면 나중에 질문과 맞는 부분만 골라 볼 수 있습니다.",
        d.titled ? "조각이 제목 아래에 있던 글이면, 맨 위에 그 제목을 함께 적어 둡니다. 그러면 제목에 있는 낱말로도 찾을 수 있습니다." : "",
        d.paged ? "PDF에서 온 조각에는, 맨 위에 그 조각이 시작하는 쪽을 적어 둡니다. p.1은 1쪽입니다. 글에 있는 말이 아니라서, 쪽 번호로 물어보면 답을 잘 찾지 못합니다." : "",
        !d.repeats ? "" : d.picture ? "회색으로 칠한 곳은 앞 조각의 마지막 문장입니다. 이야기가 끊기지 않게 한 번 더 적어 둡니다."
          : "이야기가 끊기지 않게, 앞 조각의 마지막 문장을 다음 조각에 한 번 더 적어 두기도 합니다.",
      ],
    }),
    (d) => ({
      title: "찾아보기 카드를 만듭니다",
      lines: [
        "글을 잘게 잘라 카드를 만들고, 어느 조각에서 나왔는지 적어 둡니다. 책 맨 뒤에 있는 ‘찾아보기’와 같습니다.",
        `컴퓨터는 어디까지가 한 낱말인지 잘 모릅니다. 그래서 한글은 첫 글자와, 두 글자씩 자른 것을 적습니다. 예를 들어 ${quoted(d.sample.text, "은/는")} ${listedWith(d.sample.cut, "이/가")} 됩니다.`,
        `카드는 모두 ${count(d.entries)}장${d.cards && d.cards < d.entries ? `이고, ${d.picture ? "그림에는" : "아래에는"} ${d.cards}장만 보입니다` : "입니다"}. ${d.lab ? "여기까지가 ‘준비하기’입니다. 글이 바뀌지 않으면 한 번만 하면 됩니다." : "여기까지는 글을 고치지 않으면 한 번만 하면 됩니다."}`,
        d.waiting ? "이제 질문할 차례입니다. 위에 있는 칸에 궁금한 것을 적고 ‘물어보기’를 눌러 주세요. 다음 장면으로 이어집니다." : "",
      ],
    }),
    (d) => ({
      title: "질문을 낱말로 나눕니다",
      lines: d.words.length ? [
        "질문도 카드를 만들 때와 똑같이 자릅니다. 그래야 서로 맞춰 볼 수 있습니다.",
        d.plainWords ? `낱말이 많아서, 똑같은 카드가 있는 낱말 중 앞의 ${d.colored}개에만 색을 하나씩 줬습니다. 나머지 ${d.plainWords}개는 모두 갈색입니다.` : "낱말마다 색을 하나씩 줬습니다. 이 색을 끝까지 따라가 보세요.",
        d.nowhere.length ? `회색인 ${listedWith(d.nowhere, "은/는")} 똑같은 카드가 하나도 없는 낱말입니다.` : "",
        d.hidden ? `한 글자 카드는 낱말의 맨 앞 글자나, 숫자·영어 바로 뒤의 글자로만 만듭니다. 그래서 ‘${d.hidden.word}’ 카드로는 글에 있는 ${quoted(d.hidden.other, "을/를")} 찾지 못합니다.` : "",
      ] : [SEARCH.noWords, "글자나 숫자가 든 질문으로 바꿔 보세요."],
    }),
    (d) => ({
      title: "똑같은 카드를 찾습니다",
      lines: d.matched ? [
        `질문으로 만든 카드와 똑같은 카드를 찾아봅니다. 그 카드가 나온 조각 ${count(d.matched)}개에 형광펜을 칠합니다.${d.picture && d.matched > d.drawnMatched ? ` 그림에는 ${d.drawnMatched}개만 보입니다.` : ""} 글 전체를 다시 읽지 않아서 아주 빠릅니다.`,
        `글자만 비교하고 뜻은 모릅니다. ${d.stray ? `${quoted(d.stray.word, "과/와")} 첫 글자가 같은 ‘${d.stray.other}’에도 칠했습니다. 뜻이 같을 때도 있고, 전혀 다를 때도 있습니다.` : "그래서 뜻이 다른 곳에도 칠할 수 있습니다."}`,
      ] : ["질문으로 만든 카드와 똑같은 카드가 하나도 없습니다. 그래서 형광펜을 칠할 곳이 없습니다."],
    }),
    (d) => ({
      title: "조각마다 점수를 매깁니다",
      lines: d.matched ? [
        d.picture ? "조각마다 블록을 쌓습니다. 블록 색은 낱말 색과 같습니다. 탑이 높을수록 점수가 높습니다."
          : "조각마다 막대를 이어 붙입니다. 막대 색은 낱말 색과 같습니다. 막대가 길수록 점수가 높습니다.",
        "질문과 똑같은 카드가 많을수록 점수가 높아집니다. 여기저기 나오는 흔한 카드보다, 몇 군데에만 나오는 드문 카드가 점수를 더 많이 받습니다.",
        d.best[0]?.score < 0.1 ? "이번에는 점수가 모두 아주 낮습니다. 질문의 카드가 거의 모든 조각에 있어서, 어느 조각이 답인지 가리기 어렵기 때문입니다." : "",
      ] : ["칠한 곳이 없어서 점수를 받은 조각이 없습니다."],
    }),
    (d) => ({
      title: d.best.length > 1 ? `점수가 높은 조각 ${d.best.length}개를 꺼냅니다` : "점수가 높은 조각을 꺼냅니다",
      lines: d.best.length ? [
        d.matched > d.best.length ? "답이 있을 것 같은 조각만 앞으로 꺼냅니다. 나머지 조각은 더 보지 않습니다." : "점수를 받은 조각을 모두 앞으로 꺼냅니다.",
        `1등은 ‘${d.best[0].name}’의 ${nth(d.best[0].number)} 조각입니다. ${points(d.best[0].score)}입니다.`,
      ] : ["점수를 받은 조각이 없어서 꺼낼 조각도 없습니다."],
    }),
    (d) => (d.ai ? AI_WRITES(d) : d.abstained ? {
      title: "찾지 못했다고 말합니다",
      lines: [
        d.missing.length ? `${listedWith(d.missing, "은/는")} 글에 없는 말입니다.${d.overlap ? ` ${quoted(d.overlap.letters, "이라는/라는")} 글자가 겹쳤을 뿐, ${quoted(d.overlap.word, "이라는/라는")} 낱말은 없습니다.` : ""} 그래서 답을 만들지 않고, 찾지 못했다고 말합니다.`
          : d.matched ? "글자가 겹치는 조각은 있지만, 답으로 옮길 만한 문장을 고르지 못했습니다. 그래서 답을 만들지 않고, 찾지 못했다고 말합니다."
            : "질문으로 만든 카드와 똑같은 카드가 하나도 없었습니다. 그래서 답을 만들지 않고, 찾지 못했다고 말합니다.",
        "모르는 것을 모른다고 말하는 것은 아주 중요합니다. AI는 모르면서도 그럴듯하게 지어낼 때가 있기 때문입니다.",
        "글에 분명히 답이 있다면, 글에 나오는 낱말로 바꿔 물어보세요.",
      ],
    } : {
      title: "문장을 그대로 옮깁니다",
      lines: [
        `1등 조각부터 차례로 보다가, 질문과 맞는 문장이 있으면 거기서 멈춥니다. 이번에는 ${d.quotedRank}등 조각에서 멈췄습니다.`,
        d.missing.length ? `조심하세요. ${listedWith(d.missing, "은/는")} 글에 없는 말이라 답이 틀릴 수 있습니다.`
          : "낱말만 맞춰 고른 답이라 틀릴 수 있습니다. 원래 글도 보세요.",
        `글을 먼저 찾아보고 답하는 방법을 RAG(래그)라고 합니다. 보통은 AI가 꺼낸 조각을 읽고 자기 말로 답을 씁니다. ${d.lab ? "이 실험실에는 그런 AI가 없어서"
          : d.mine ? "지금은 AI가 답을 쓰지 못해서" : "예제 글에는 AI를 부르지 않아서"} 문장을 그대로 보여 줍니다.`,
      ],
    }),
  ],
});

/* ---------- scene 3: the same exam under other settings ---------- */

const items = (n) => `${count(n)}개`;
const letters = (n) => `${count(n)}자`;
const times = (ratio) => `${ratio >= 1.95 && ratio < 2.05 ? 2 : ratio.toFixed(1)}배`;

export const SETTINGS = glued({
  sizes: { small: "작게", medium: "보통", whole: "통째로" },
  methods: { keyword: "낱말로 찾기", meaning: "비슷한 내용으로 찾기", both: "두 방법 함께 쓰기" },
  items,
  letters,
  pieces: (n) => `${count(n)}조각`,
  score: (right, all) => `${all}개 중 ${right}개`,
  rank: (n) => (n ? `${n}등` : "✕"),
  chosen: "이 실험실의 설정",
  chosenHere: "지금 쓰는 설정",
  has: "답이 들어 있음 ✓",
  hasNot: "답이 없음 ✕",
  nothing: "꺼낼 조각이 없습니다.",
  columnSize: "조각 크기",
  columnPieces: "조각 수",
  columnRight: "1등으로 맞힌 문제",
  columnRead: "1등 조각의 평균 길이",
  choose: "질문 고르기",
  answer: (text) => `맞는 답: ${text}`,
  found: (rank) => (rank === 1 ? "1등 조각에 답이 있음" : rank ? `${rank}등 조각에 답이 있음` : "5등 안에 답이 없음"),
  press: "조각을 누르면 크게 볼 수 있습니다. 초록 핀은 답이 든 다른 조각입니다.",
  pressPlain: "누르면 1등으로 뽑힌 조각을 읽을 수 있습니다.",
  pressLamp: "전구를 누르거나 아래에서 고르면 어떤 문제인지 알 수 있습니다.",
  noLamp: "문제 고르기",
  lampFirst: "답이 든 조각을 1등으로 찾음",
  lampFive: "2~5등으로 찾음",
  lampNone: "5등 안에 없음 (꺼진 전구)",
  steps: [
    (d) => ({
      title: "글을 세 가지 크기로 잘라 봅니다",
      lines: [
        `같은 예제 글 ${d.texts}개를 상자 세 개에 담았습니다. ‘작게’는 100자쯤, ‘보통’은 400자쯤으로 잘랐습니다. ‘통째로’는 자르지 않았습니다.`,
        "어느 크기가 좋을까요? 생각만으로는 알기 어렵습니다. 그래서 똑같은 시험을 보게 합니다.",
      ],
    }),
    (d) => ({
      title: "똑같은 질문을 합니다",
      lines: [
        d.picture ? "상자마다 1등으로 뽑힌 조각을 꺼냈습니다. 노란 줄이 답이 든 문장입니다."
          : "상자마다 1등으로 뽑힌 조각을 꺼냈습니다. 아래에서 누르면 읽을 수 있습니다. 노란 곳이 답이 든 문장입니다.",
        d.opening ? "차이가 잘 보이는 질문을 먼저 골라 두었습니다. 다른 질문도 골라 보세요." : "",
        d.ranks.every((rank) => rank === 1) ? "이번에는 세 상자가 모두 답을 찾았습니다. 다른 질문도 골라 보세요."
          : d.lost ? `‘작게’의 1등 조각에는 답이 없습니다. 답이 든 작은 조각에는 ${quoted(d.lost, "이라는/라는")} 말이 없어서 점수를 덜 받았습니다. 너무 작게 자르면 이렇게 앞뒤 이야기가 끊깁니다.`
            : "답이 없는 조각을 꺼낸 상자가 있습니다. 글자만 비교하기 때문에 이렇게 틀릴 때가 있습니다.",
      ],
    }),
    (d) => ({
      title: `시험 문제 ${d.questions}개를 풀게 합니다`,
      lines: [
        `답을 이미 알고 있는 질문을 시험 문제로 냈습니다.${d.picture ? " 전구 하나가 문제 하나입니다." : ""}`,
        `‘작게’는 ${items(d.sizes[0].right)}, ‘보통’은 ${items(d.sizes[1].right)}, ‘통째로’는 ${items(d.sizes[2].right)}를 1등으로 맞혔습니다.`,
      ],
    }),
    (d) => ({
      title: "읽을 양도 비교합니다",
      lines: [
        `문제 ${d.questions}개에서 1등으로 뽑힌 조각의 길이를 평균 냈습니다. ${d.picture ? "종이가 높이 쌓일수록 읽을 글이 많습니다." : "길수록 읽을 글이 많습니다."}`,
        `‘통째로’는 ‘보통’보다 ${times(d.sizes[2].read / d.sizes[1].read)} 많이 읽어야 합니다. ${d.sizes[2].right === d.sizes[1].right ? "그런데 맞힌 문제 수는 똑같습니다."
          : `${d.sizes[2].right < d.sizes[1].right ? "그런데 " : ""}맞힌 문제는 ${items(d.sizes[2].right)}로, ‘보통’의 ${items(d.sizes[1].right)}보다 ${d.sizes[2].right < d.sizes[1].right ? "적습니다" : "많습니다"}.`}`,
        d.lab ? "AI가 답을 쓰는 RAG에서는 읽을 글이 많을수록 느리고 돈도 더 듭니다." : "AI가 읽을 글이 많을수록 답이 늦게 나옵니다.",
      ],
    }),
    (d) => ({
      title: "찾는 방법도 바꿔 봅니다",
      lines: [
        `이번에는 크기를 ‘보통’으로 두고, 찾는 방법만 바꿨습니다. ${d.lab ? "‘준비하기’ 화면에서 고를 수 있는 세 가지입니다." : "내 글에 물어볼 때는 첫 번째 ‘낱말로 찾기’를 씁니다."}`,
        d.lab ? "그 화면에서 뒤의 두 방법을 고르면 글을 자르는 방법도 함께 바뀝니다. 여기서는 찾는 방법만 비교하려고 모두 똑같이 잘랐습니다." : "",
        d.methods.every(({ right }) => right === d.methods[0].right)
          ? `세 방법 모두 ${items(d.methods[0].right)}로 똑같습니다. 이 글은 적고 쉬워서 차이가 나지 않았습니다. 글이 많아지면 달라질 수 있습니다.`
          : `맞힌 문제는 ${d.methods.map(({ right }) => items(right)).join(", ")}입니다.`,
      ],
    }),
    (d) => ({
      title: d.lab ? "그래서 이 실험실은 ‘보통’을 씁니다" : "그래서 ‘보통’을 씁니다",
      lines: [
        `많이 맞히면서도 읽을 양은 알맞기 때문입니다. ${d.lab ? "따로 바꾸지 않으면 글을 이 크기로 자릅니다." : "내 글도 모두 이 크기로 자릅니다. 직접 고를 것은 없습니다."}`,
        "설정은 느낌으로 고르지 않습니다. 답을 아는 문제를 만들어 풀게 하고, 점수를 보고 고릅니다. 글이 바뀌면 시험도 다시 봐야 합니다.",
        `문제가 ${d.questions}개뿐이라서 한두 문제 차이는 우연일 수도 있습니다.`,
      ],
    }),
  ],
});
