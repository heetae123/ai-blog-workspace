"use strict";

// Texts with an invisible joiner where a browser would break a line inside a word: ‘밥’|이라는.
const glued = (value) => {
  if (typeof value === "string") return value.replace(/([’”'")%])(?=[가-힣])/g, "$1\u2060").replace(/([가-힣])(?=\()/g, "$1\u2060");
  if (typeof value === "function") return (...given) => glued(value(...given));
  if (Array.isArray(value)) return value.map(glued);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, one]) => [key, glued(one)]));
};

const TEXT = glued({
  title: "RAG 실험실",
  skip: "본문으로 바로 가기",
  tabUse: "써 보기",
  tabSim: "시뮬레이션",
  helpButton: "1분 설명",
  close: "닫기",
  helpWhatTitle: "이 도구는 무엇을 하나요?",
  helpWhat: [
    "글이 아주 많으면 궁금한 내용이 어디에 적혀 있는지 찾기 어렵습니다. 이 도구는 넣어 준 글을 미리 읽어 둡니다. 그리고 질문을 하면 그 질문과 가장 가까운 부분을 찾아서 보여 줍니다.",
    "도서관에서 사서 선생님이 “그 내용은 이 책 몇 쪽에 있어요” 하고 펼쳐 주는 것과 비슷합니다.",
    "이렇게 ‘답하기 전에 먼저 찾아보는 방식’을 RAG(래그)라고 부릅니다. 이 도구는 그 가운데 ‘찾는 일’을 합니다.",
  ],
  helpHowTitle: "쓰는 순서",
  helpHow: [
    "자료 — 찾아볼 글을 고르고 ‘다음: 준비’를 누릅니다. 처음에는 ‘예제 글로 해 보기’로 해 보세요.",
    "준비 — ‘준비하기’를 누릅니다. 컴퓨터가 글을 읽고 작은 조각으로 나눈 뒤 찾아보기를 만듭니다. 끝나면 ‘다음: 질문하기’를 누릅니다. 자료를 바꾸면 한 번 더 준비합니다.",
    "질문 — 궁금한 것을 적고 ‘질문하기’를 누릅니다.",
  ],
  helpKnowTitle: "꼭 알아 둘 것",
  helpKnow: [
    "이 도구는 글을 새로 지어내지 않습니다. 자료에 적힌 문장을 그대로 보여 줍니다.",
    "그래서 자료에 없는 내용은 찾지 못합니다. 그럴 때는 “자료에서 찾지 못했습니다”라고 알려 줍니다.",
    "컴퓨터는 글의 뜻을 알지 못합니다. 질문과 같은 낱말이 많이 있는 곳을 ‘가까운 부분’으로 봅니다. 그래서 자료에 나오는 낱말로 물어볼수록 잘 찾습니다.",
    "말투는 편하게 해도 됩니다. “언제 해?”처럼 물어도 되고 “알려 주세요”라고 해도 됩니다.",
    "보여 준 부분이 정답이 아닐 수도 있습니다. 함께 나오는 글 조각을 읽고 직접 확인하세요.",
    "넣은 글은 이 컴퓨터 안에만 있습니다. 인터넷으로 보내지 않습니다.",
  ],
  stepSource: "자료",
  stepPrepare: "준비",
  stepAsk: "질문",
  stepDone: " (완료)",
  loading: "불러오는 중입니다…",
  back: "← 이전",

  titleSource: "어떤 글에서 찾아볼까요?",
  leadSource: "글이 많을 때, 궁금한 내용이 어디에 적혀 있는지 찾아 주는 도구입니다. 먼저 찾아볼 글을 고르세요.",
  sourceLegend: "어떤 글을 쓸까요?",
  sourceExample: "예제 글로 해 보기",
  sourceTag: "처음이라면 이것",
  exampleLine: (n) => `쉬운 글 ${n}개가 들어 있습니다. 제목을 누르면 읽어 볼 수 있습니다.`,
  sourceMine: "내 글 넣기",
  mineText: "내 컴퓨터에 있는 글을 넣습니다. 인터넷으로 보내지 않습니다.",
  dropHint: "여기에 파일을 끌어다 놓거나",
  addFiles: "파일 고르기",
  limitHint: (kinds, size) =>
    `넣을 수 있는 파일: ${kinds}. 파일 하나는 ${size}까지. 한글(.hwp)·워드(.docx) 파일은 내용을 메모장에 붙여 넣어 저장한 뒤 넣어 주세요.`,
  kinds: {
    ".txt": "메모장 글(.txt)",
    ".pdf": "PDF(.pdf)",
    ".html": "웹 문서(.html)",
    ".htm": "웹 문서(.html)",
    ".md": "마크다운(.md)",
    ".markdown": "마크다운(.md)",
  },
  tiny: "1KB보다 작음",
  fileCount: (n) => `파일 ${n}개`,
  fileCountScroll: (n) => `파일 ${n}개 (목록을 내리면 모두 볼 수 있습니다)`,
  remove: "빼기",
  removeLabel: (name) => `${name} 빼기`,
  removeConfirm: "실험실에 복사한 파일만 지웁니다. 원래 파일은 그대로 남습니다.",
  cancel: "취소",
  removed: (name) => `${name} 파일을 뺐습니다.`,
  brokenFile: "이 파일은 읽지 못했습니다. ‘빼기’를 눌러 주세요.",
  progress: (now, total) => `파일 ${now} / ${total}개 올리는 중…`,
  uploaded: (added, replaced) => {
    if (added && replaced) return `파일 ${added}개를 추가하고 ${replaced}개를 바꿨습니다.`;
    if (replaced) return `같은 이름의 파일 ${replaced}개를 새 파일로 바꿨습니다.`;
    return `파일 ${added}개를 추가했습니다.`;
  },
  interrupted: (done, left) =>
    done ? `파일 ${done}개를 올렸고, ${left}개는 올리지 못했습니다.` : `파일 ${left}개를 올리지 못했습니다.`,
  moreRefused: (n) => `넣지 못한 파일이 ${n}개 더 있습니다.`,
  refused: (name, reason) => (reason.includes(name) ? reason : `${name} — ${reason}`),
  isPicture: "사진이나 그림은 넣을 수 없습니다. 그 안의 글을 메모장에 적어 저장한 뒤 그 파일을 넣어 주세요.",
  badType: "읽을 수 없는 종류의 파일입니다. 내용을 메모장에 붙여 넣어 저장한 뒤 그 파일을 넣어 주세요.",
  tooBig: (size) => `파일이 너무 큽니다. ${size} 이하만 넣을 수 있습니다.`,
  nextPrepare: "다음: 준비",
  needFile: "먼저 파일을 하나 이상 넣어 주세요.",
  waitUpload: "파일을 올리는 중입니다. 끝나면 다음으로 갈 수 있습니다.",
  lockedBusy: "지금 준비하는 중이라 글을 바꿀 수 없습니다.",

  readerLoading: "글을 불러오는 중입니다…",
  readerMissing: "이 글은 여기에서 읽을 수 없습니다.",

  titlePrepare: "컴퓨터가 글을 미리 읽어 둡니다",
  leadPrepare: "책 맨 뒤의 ‘찾아보기’를 만드는 일과 같습니다. 한 번 해 두면 몇 번이든 물어볼 수 있습니다.",
  tileRead: "글 읽기",
  tileCut: "조각으로 나누기",
  tileIndex: "찾아보기 만들기",
  tileBefore: [
    "고른 글을 모두 읽습니다.",
    "긴 글을 작은 조각으로 나눕니다. 그래야 꼭 맞는 곳을 집어낼 수 있습니다.",
    "어떤 낱말이 어느 조각에 있는지 적어 둡니다.",
  ],
  tileAfter: (docs, chunks) => [`글 ${docs}개를 읽었습니다.`, `${chunks}조각으로 나눴습니다.`, "찾아보기를 만들었습니다."],
  prepare: "준비하기",
  nextAsk: "다음: 질문하기",
  prepareUploading: "파일을 올리는 중입니다. 끝나면 준비할 수 있습니다.",
  prepareHint: "‘준비하기’를 눌러 주세요.",
  prepareAgain: "‘준비하기’를 한 번 더 눌러 주세요.",
  preparing: "준비 중입니다… 글이 많으면 몇 분 걸릴 수 있습니다.",
  prepared: "준비가 끝났습니다. 이제 질문할 수 있습니다.",
  changed: "자료나 찾는 방법이 바뀌었습니다. ‘준비하기’를 눌러 주세요.",
  skipped: (names) => {
    const rest = names.length > 3 ? ` 외 ${names.length - 3}개` : "";
    return `글이 없어서 빠진 파일: ${names.slice(0, 3).join(", ")}${rest}`;
  },
  seePrepare: "이 과정을 입체로 보기 →",

  methodSummary: "찾는 방법 바꾸기 (안 바꿔도 됩니다)",
  methodLegend: "찾는 방법",
  methodNote: "처음에는 바꾸지 않아도 됩니다. 방법을 바꾸면 ‘준비하기’를 한 번 더 눌러야 합니다.",
  methodKeyword: "낱말로 찾기 (추천)",
  methodKeywordHelp: "질문에 쓴 낱말이 들어 있는 글을 찾습니다. 대부분 이것으로 충분합니다.",
  methodMeaning: "비슷한 내용으로 찾기",
  methodMeaningHelp: "함께 자주 나오는 낱말을 묶어서, 낱말이 조금 달라도 비슷한 글을 찾아 봅니다. 뜻을 아는 것은 아닙니다. 글이 아주 많을 때 써 볼 만하고, 글이 적으면 ‘낱말로 찾기’보다 못할 수 있습니다.",
  methodBoth: "두 방법 함께 쓰기",
  methodBothHelp: "두 방법이 찾은 결과를 합칩니다. 어느 쪽이 나은지 모를 때 써 보세요.",

  titleAsk: "무엇이 궁금한가요?",
  leadAsk: "글에 적힌 낱말로 물어보면 더 잘 찾습니다. 말투는 편하게 해도 됩니다.",
  queryLabel: "궁금한 것을 적어 주세요",
  askButton: "질문하기",
  asking: "자료에서 찾는 중입니다…",
  applying: "바꾼 것을 맞추는 중입니다. 잠시 뒤에 질문해 주세요.",
  dropped: "찾는 동안 자료나 찾는 방법이 바뀌었습니다. 그래서 결과를 보여 주지 않았습니다. 다시 질문해 주세요.",
  emptyQuery: "질문을 입력해 주세요.",
  goPrepare: "‘준비하기’ 하러 가기",
  examplesLabel: "이렇게 물어볼 수 있습니다. 눌러 보세요.",
  examples: ["소풍은 언제 가?", "비가 오면 소풍은 어떻게 돼?", "도서관은 몇 시에 닫아?", "토마토 뿌리가 썩는 이유는?"],
  outsideLabel: "글에 없는 것도 물어보세요.",
  outside: "우주선 요금은 얼마야?",

  answerTo: (query) => `질문: ${query}`,
  answerTitle: "질문과 가장 가까운 부분",
  answerNote: (n) =>
    `함께 나온 ${n ? `${n}번 ` : ""}조각에 적힌 문장을 그대로 옮겼습니다. 컴퓨터는 뜻을 알고 고른 것이 아닙니다. 질문과 같은 낱말이 많은 곳을 골랐을 뿐이라 답이 아닐 수 있습니다. 함께 나온 조각도 읽어 보세요.`,
  answerPartly: "나머지 낱말로 찾은 부분입니다.",
  noAnswer: "자료에서 찾지 못했습니다",
  missing: (words) => `질문의 이 낱말이 자료에 나오지 않습니다: ${words.map((word) => `‘${word}’`).join(", ")}.`,
  rephrase: "자료에 나오는 낱말로 바꿔서 다시 물어보세요.",
  noMatch: "질문에 쓴 낱말이 든 문장을 자료에서 찾지 못했습니다. 자료에 적힌 낱말을 넣어서 다시 물어보세요.",
  seeAnswer: "이 답을 어떻게 찾았는지 입체로 보기 →",
  seeRefused: "왜 찾지 못했는지 입체로 보기 →",
  seeKeyword: "‘낱말로 찾기’는 어떻게 찾는지 입체로 보기 →", // the picture always shows that method
  evidenceTitle: "찾은 글 조각 (질문과 가까운 순서)",
  evidenceWeak: "그나마 가까운 글 조각 (질문과 맞지 않을 수 있습니다)",
  evidenceWeakShow: "그나마 가까운 글 조각 보기",
  evidenceWeakHide: "그나마 가까운 글 조각 접기",
  cited: "가장 가까운 부분이 나온 조각",
  sourceOf: (file, section) => (section ? `${file} › ${section}` : file),
  more: "더 보기",
  less: "접기",

  simLoading: "입체 그림을 불러오는 중입니다…",
  simFailed: "입체 그림을 불러오지 못했습니다.",

  elsewhere: "다른 창에서 자료나 찾는 방법이 바뀌었습니다. 화면을 지금 상태에 맞췄습니다.",
  network: "실험실 프로그램과 연결이 끊겼습니다. 프로그램이 꺼졌거나 멈췄습니다. start\u2011lab.bat 파일을 다시 실행한 뒤 ‘다시 시도’를 눌러 주세요.",
  failed: "하려던 일을 마치지 못했습니다. 다시 시도해 주세요.",
  retry: "다시 시도",
});

const STEPS = ["source", "prepare", "ask"];
const SCENES = ["search", "learn", "settings"];
const POLL_MS = 3000;
// A button that just turned from 준비하기 into "next" ignores the rest of a double click.
const ARM_MS = 400;
const $ = (id) => document.getElementById(id);

const ui = {
  state: null,
  wasReady: false,
  preparing: false,
  uploading: false,
  asking: false,
  pendingSettings: 0,
  settingsQueue: Promise.resolve(),
  removing: false,
  // The lab asked for another 준비하기 although it still calls the material ready.
  repair: false,
  // The user's file that the lab could not read; it has to be taken out.
  broken: null,
  version: 0,
  rechecking: false,
  askSeq: 0,
  resultSignature: "",
  confirming: null,
  fileListKey: "",
  namesKey: "",
  pollTimer: 0,
  holdUntil: 0,
  // The wizard step on screen (null while the simulation is), and the one last used.
  step: null,
  lastStep: null,
  scene: null,
  booted: false,
  loadError: "",
  // Where the wizard was scrolled to when the simulation was opened.
  left: null,
  // The last question asked, here or in the simulation, and the one whose answer is shown here.
  lastQuery: null,
  answeredQuery: null,
  sim: null,
  simHost: null,
  simSeq: 0,
  simTry: 0,
  simNote: null,
  examples: null,
  reading: "",
  opener: null,
};

class ApiError extends Error {
  constructor(message, offline, code, file) {
    super(message);
    this.offline = offline;
    this.code = code;
    this.file = file;
  }
}

async function api(method, path, body) {
  const options = { method, cache: "no-store" };
  if (body instanceof Blob) {
    options.body = body;
  } else if (body !== undefined) {
    options.body = JSON.stringify(body);
    options.headers = { "Content-Type": "application/json" };
  }
  let response;
  try {
    response = await fetch(path, options);
  } catch (error) {
    throw new ApiError(TEXT.network, true);
  }
  // The lab answers again, so no step may keep saying that the connection is lost.
  for (const box of document.querySelectorAll(".alert[data-offline]")) emptyAlert(box);
  let data = null;
  try {
    data = await response.json();
  } catch (error) {
    data = null;
  }
  if (!response.ok || data === null) {
    const { message, code, file } = (data && data.error) || {};
    throw new ApiError(message ? glued(message) : TEXT.failed, false, code, file);
  }
  return data;
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(className, text, onClick) {
  const node = element("button", `button ${className}`, text);
  node.type = "button";
  node.addEventListener("click", onClick);
  return node;
}

function setOff(node, off) {
  // aria-disabled keeps the button focusable, so keyboard focus is not thrown away.
  node.setAttribute("aria-disabled", String(off));
}

const isOff = (node) => node.getAttribute("aria-disabled") === "true";

function setText(id, text) {
  // Unchanged text is left alone so that live regions do not repeat it.
  if ($(id).textContent !== text) $(id).textContent = text;
}

function setCurrent(node, current, kind) {
  if (current) node.setAttribute("aria-current", kind);
  else node.removeAttribute("aria-current");
}

/* ---------- errors ---------- */

function emptyAlert(box) {
  box.replaceChildren();
  box.classList.remove("notice");
  delete box.dataset.offline;
}

const clearAlert = (slot) => emptyAlert($(`alert-${slot}`));
const hasAlert = (slot) => $(`alert-${slot}`).hasChildNodes();

// Takes a message along when its step is left because it can no longer be shown.
function moveAlert(from, to) {
  const source = $(`alert-${from}`);
  const target = $(`alert-${to}`);
  source.querySelector("[data-goto]")?.remove();
  if (!source.hasChildNodes()) return;
  emptyAlert(target);
  target.classList.toggle("notice", source.classList.contains("notice"));
  if (source.dataset.offline) target.dataset.offline = "true";
  target.append(...source.childNodes);
  emptyAlert(source);
}

const reveal = (box) => box.scrollIntoView({ block: "nearest" });

function showError(slot, error, retry) {
  const box = $(`alert-${slot}`);
  emptyAlert(box);
  box.append(element("span", "", error.message));
  if (slot === "ask" && ui.repair) {
    const go = button("secondary", TEXT.goPrepare, () => {
      location.hash = "#/prepare";
    });
    go.dataset.goto = "prepare";
    box.append(go);
  }
  if (error.offline) {
    box.dataset.offline = "true";
    box.append(button("secondary", TEXT.retry, async (event) => {
      // The message may have moved to another step since it was written.
      const place = event.currentTarget.closest(".alert");
      const at = place.id.slice("alert-".length);
      clearAlert(at);
      render();
      // The action goes along, so that it is still repeated after any number of failures.
      if (!(await refresh(at, retry))) place.querySelector("button")?.focus();
      else if (retry) retry();
    }));
  }
  reveal(box);
}

// Something to know that is not a failure.
function showNotice(slot, message) {
  const box = $(`alert-${slot}`);
  emptyAlert(box);
  box.classList.add("notice");
  box.append(element("span", "", message));
  reveal(box);
}

async function fail(slot, error, retry) {
  if (error.code === "CHANGED") {
    // Another window changed the material or method: show what is true now, then say so.
    clearResult();
    clearAlert(slot);
    try {
      applyState(await api("GET", "/studio/state"));
      showNotice(ui.step && !canOpen(slot) ? ui.step : slot, error.message);
    } catch (again) {
      showError(slot, again, retry);
    }
    render();
    return;
  }
  showError(slot, error, retry);
  render(); // what the message asks for (e.g. 준비하기) is on screen together with it
  // The server stays the source of truth, also after a refused request.
  if (!error.offline) {
    try {
      applyState(await api("GET", "/studio/state"));
    } catch (ignored) {
      // The message of the request itself is already on screen.
    }
  }
  render();
}

/* ---------- state ---------- */

async function refresh(slot = "top", retry = undefined) {
  try {
    const state = await api("GET", "/studio/state");
    clearAlert(slot);
    clearAlert("top");
    applyState(state);
    return true;
  } catch (error) {
    showError(slot, error, retry);
    setText("loading", "");
    if (!ui.state) {
      // Whatever comes after a retry counts as a change of screen.
      ui.loadError = error.message;
      ui.booted = true;
      if (ui.scene) openSim();
    }
    render();
    return false;
  }
}

const inFlight = () => ui.preparing || ui.uploading || ui.asking || ui.removing || ui.pendingSettings > 0;

// Another window, or the simulation, may have changed things meanwhile.
async function recheck() {
  if (document.visibilityState !== "visible" || !ui.state || ui.rechecking || inFlight()) return;
  // A "다시 시도" button must not vanish under the pointer that brought the window back.
  if (document.querySelector(".alert[data-offline]")) return;
  const { version } = ui;
  ui.rechecking = true;
  try {
    const state = await api("GET", "/studio/state");
    const outdated = version !== ui.version || inFlight();
    if (!outdated && JSON.stringify(state) !== JSON.stringify(ui.state)) {
      const { step } = ui;
      clearResult();
      applyState(state);
      if (step && ui.step !== step && !hasAlert(ui.step)) showNotice(ui.step, TEXT.elsewhere);
    }
  } catch (ignored) {
    // The next thing the user does reports a lost connection, with a way to retry it.
  } finally {
    ui.rechecking = false;
  }
}

function material(state) {
  const files = state.files.map((f) => `${f.name}:${f.bytes}`).join("|");
  return `${state.source}/${state.method}/${files}`;
}

const signature = (state) => `${state.status === "ready"}/${material(state)}`;

// What was said about the old material or method no longer applies.
function forgetFailures() {
  clearAlert("prepare");
  clearAlert("ask");
  ui.repair = false;
  ui.broken = null;
}

function applyState(state) {
  const before = ui.state;
  ui.state = state;
  ui.version += 1;
  if (state.status === "ready") ui.wasReady = true;
  if (before && material(before) !== material(state)) forgetFailures();
  if (before && before.source !== state.source) {
    $("upload-list").replaceChildren();
    setText("upload-status", "");
    ui.lastQuery = null; // it was about the other texts
  }
  if (ui.resultSignature && ui.resultSignature !== signature(state)) clearResult();
  if (!before) {
    route();
    ui.booted = true;
  } else if (ui.scene && before.revision !== state.revision) {
    openSim(); // the picture shows the texts and the method as they were
  }
  render();
  clearTimeout(ui.pollTimer);
  if (state.status === "busy" && !ui.preparing) {
    ui.pollTimer = setTimeout(() => refresh(ui.step || "prepare"), POLL_MS);
  }
}

/* ---------- routes ---------- */

function parseRoute(hash) {
  const [, first, second] = hash.match(/^#\/(\w+)(?:\/(\w+))?$/) || [];
  if (STEPS.includes(first) && !second) return { step: first };
  if (first === "sim" && SCENES.includes(second)) return { scene: second };
  return null;
}

function isBusy(state) {
  return ui.preparing || state.status === "busy";
}

function canOpen(step) {
  const { state } = ui;
  if (step === "prepare") return state.source === "example" || state.files.length > 0;
  if (step === "ask") return state.status === "ready" && !ui.preparing;
  return true;
}

// The step itself, or the closest one before it that can be shown.
const nearest = (step) => STEPS.slice(0, STEPS.indexOf(step) + 1).reverse().find(canOpen);

function homeStep() {
  if (isBusy(ui.state)) return nearest("prepare");
  return canOpen("ask") ? "ask" : "source";
}

function route() {
  const wanted = parseRoute(location.hash);
  if (wanted?.scene) {
    showSim(wanted.scene);
    return;
  }
  // Which steps can be shown is only known once the lab has answered. Until then the wizard
  // side shows that it is loading, or why it could not.
  if (!ui.state) {
    if (ui.scene) {
      leaveSim();
      renderTabs();
    }
    return;
  }
  const step = wanted ? nearest(wanted.step) : homeStep();
  if (location.hash !== `#/${step}`) history.replaceState(null, "", `#/${step}`);
  showStep(step);
}

function leaveSim() {
  closeSim();
  ui.scene = null;
  document.body.classList.remove("sim-open");
  $("sim").hidden = true;
  $("use").hidden = false;
}

function showStep(step) {
  const fromSim = ui.scene !== null;
  if (!fromSim && step === ui.step) return;
  if (fromSim) leaveSim();
  ui.step = step;
  ui.lastStep = step;
  for (const name of STEPS) $(`step-${name}`).hidden = name !== step;
  render();
  document.title = `${TEXT[`step${step[0].toUpperCase()}${step.slice(1)}`]} · ${TEXT.title}`;
  // Hidden text cannot be measured, so this waits until the step is on screen.
  if (step === "ask") fitResult();
  window.scrollTo(0, fromSim && ui.left?.step === step ? ui.left.y : 0);
  if (step === "source") $("file-list").querySelector(".broken")?.scrollIntoView({ block: "center" });
  if (ui.booted) $(`h-${step}`).focus({ preventScroll: true });
  if (fromSim) recheck();
}

function showSim(scene) {
  const entering = ui.scene === null;
  if (entering) {
    ui.left = ui.step && { step: ui.step, y: window.scrollY };
    window.scrollTo(0, 0);
    $("use").hidden = true;
    $("sim").hidden = false;
    document.body.classList.add("sim-open");
  }
  ui.step = null;
  ui.scene = scene;
  renderTabs();
  document.title = `${TEXT.tabSim} · ${TEXT.title}`;
  openSim();
  if (entering && ui.booted) $("sim").focus({ preventScroll: true });
}

/* ---------- simulation ---------- */

function simStatus(message, retry) {
  const node = element("div", "app-sim-status");
  node.setAttribute("role", "status");
  node.append(element("p", "", message));
  if (retry) node.append(button("primary", TEXT.retry, retry));
  ui.simNote?.remove();
  ui.simNote = node;
  $("sim").append(node);
}

// The simulation is another module, fetched when it is first wanted.
async function openSim() {
  ui.simSeq += 1;
  const seq = ui.simSeq;
  if (!ui.state) {
    if (!ui.loadError) simStatus(TEXT.loading);
    else simStatus(ui.loadError, () => {
      simStatus(TEXT.loading);
      $("sim").focus();
      refresh();
    });
    return;
  }
  try {
    if (!ui.sim) {
      simStatus(TEXT.simLoading);
      // A browser may remember a failed import, so another try needs another address. That
      // holds even when the simulation was left before the failure arrived.
      const again = ui.simTry ? `?r=${ui.simTry}` : "";
      [ui.sim, { host: ui.simHost }] = await Promise.all([
        import(`/assets/sim/sim.js${again}`), import(`/assets/sim/lab.js${again}`),
      ]).catch(async (error) => {
        ui.simTry += 1;
        await api("GET", "/studio/state"); // if the program is off, this says so
        throw error;
      });
      if (seq !== ui.simSeq) return;
    }
    ui.simNote?.remove();
    const { source, revision } = ui.state;
    const asked = (query) => {
      ui.lastQuery = query;
    };
    const broken = (file) => {
      ui.broken = file;
      recheck(); // the file may have come from another window: then this one does not list it yet
    };
    await ui.sim.open($("sim"), { host: ui.simHost, scene: ui.scene, query: ui.lastQuery, source, revision, asked, broken });
  } catch (error) {
    if (seq !== ui.simSeq) return;
    if (!error.offline) console.error(error);
    closeSim();
    // A module that loaded but does not work is fetched afresh as well.
    if (ui.sim) ui.simTry += 1;
    ui.sim = null;
    $("sim").replaceChildren();
    simStatus(error.offline ? error.message : TEXT.simFailed, () => {
      $("sim").focus();
      openSim();
    });
  }
}

function closeSim() {
  ui.simSeq += 1;
  try {
    ui.sim?.close();
  } catch (error) {
    console.error(error);
  }
}

/* ---------- rendering ---------- */

function render() {
  const { state } = ui;
  if (!state) return;
  document.body.classList.remove("not-loaded");
  setText("loading", "");
  if (ui.step && !canOpen(ui.step)) {
    const to = nearest(ui.step);
    moveAlert(ui.step, to);
    history.replaceState(null, "", `#/${to}`);
    showStep(to);
    return;
  }
  renderTabs();
  renderSteps(state);
  renderSource(state);
  renderPrepare(state);
  renderAsk(state);
}

function renderTabs() {
  const sim = ui.scene !== null;
  setCurrent($("tab-use"), !sim, "page");
  setCurrent($("tab-sim"), sim, "page");
  $("tab-use").setAttribute("href", `#/${ui.lastStep || (ui.state ? homeStep() : "source")}`);
}

function renderSteps(state) {
  const done = [state.status !== "empty", state.status === "ready" && !ui.preparing, ui.resultSignature !== ""];
  STEPS.forEach((step, index) => {
    const link = $(`nav-${step}`);
    // Without an address a link is plain text: not clickable, not in the tab order.
    if (canOpen(step)) link.setAttribute("href", `#/${step}`);
    else link.removeAttribute("href");
    // The step on screen keeps its number: it tells where one is, not what is done.
    const ticked = done[index] && step !== ui.step;
    link.classList.toggle("done", ticked);
    link.querySelector(".mark").textContent = ticked ? "✓" : String(index + 1);
    link.querySelector(".sr-only").textContent = ticked ? TEXT.stepDone : "";
    setCurrent(link, step === ui.step, "step");
  });
}

const baseName = (name) => name.replace(/\.[^./]+$/, "");

function renderSource(state) {
  const busy = isBusy(state);
  const locked = busy || ui.uploading || ui.removing;
  const { available, files: examples = [] } = state.example;
  $("picks").classList.toggle("single", !available);
  $("pick-example").hidden = !available;
  $("source-mine").hidden = !available;
  $("source-example").disabled = locked;
  $("source-mine").disabled = locked;
  if (ui.pendingSettings === 0) {
    $("source-example").checked = state.source === "example";
    $("source-mine").checked = state.source === "mine";
  }
  setText("example-line", TEXT.exampleLine(state.example.n_files));
  renderNames(examples);

  const { extensions, max_file_bytes: maxBytes } = state.limits;
  $("file-input").accept = extensions.join(",");
  const known = Object.keys(TEXT.kinds).filter((ext) => extensions.includes(ext)); // the best known first
  const kinds = [...new Set([...known, ...extensions].map((ext) => TEXT.kinds[ext] || ext))].join(", ");
  setText("limit-hint", TEXT.limitHint(kinds, humanSize(maxBytes)));
  setOff($("add-files"), locked);
  const count = state.files.length;
  const scrolls = count > 4;
  $("file-count").hidden = count === 0;
  setText("file-count", scrolls ? TEXT.fileCountScroll(count) : TEXT.fileCount(count));
  $("file-list").classList.toggle("scrolls", scrolls);
  renderFiles(state, locked);

  const needsFile = state.source === "mine" && count === 0;
  setOff($("next-source"), needsFile || ui.uploading || ui.removing || ui.pendingSettings > 0);
  let reason = needsFile ? TEXT.needFile : "";
  if (ui.uploading) reason = TEXT.waitUpload;
  if (busy) reason = TEXT.lockedBusy;
  setText("source-reason", reason);
}

function renderNames(names) {
  const key = JSON.stringify(names);
  if (key === ui.namesKey) return;
  ui.namesKey = key;
  $("example-names").replaceChildren(...names.map((name) => {
    const row = element("li");
    const open = button("secondary", baseName(name), () => readExample(name, open));
    open.setAttribute("aria-haspopup", "dialog");
    row.append(open);
    return row;
  }));
}

function renderFiles(state, locked) {
  const key = JSON.stringify([state.files, ui.confirming, ui.broken, locked]);
  if (key === ui.fileListKey) return;
  ui.fileListKey = key;
  const rows = state.files.map((file, index) => {
    const row = element("li");
    row.append(element("span", "file-name", file.name), element("span", "file-size", humanSize(file.bytes)));
    if (file.name === ui.broken) {
      row.className = "broken";
      row.append(element("p", "", TEXT.brokenFile));
    }
    if (ui.confirming === file.name && !locked) {
      const box = element("div", "confirm");
      const cancel = button("secondary", TEXT.cancel, () => {
        ui.confirming = null;
        render();
        focusRemove(index);
      });
      box.append(
        element("p", "", TEXT.removeConfirm),
        button("primary", TEXT.remove, () => removeFile(file.name, index)),
        cancel,
      );
      box.addEventListener("keydown", (event) => {
        if (event.key === "Escape") cancel.click();
      });
      row.append(box);
    } else {
      const remove = button("secondary remove", TEXT.remove, () => {
        if (isOff(remove)) return;
        ui.confirming = file.name;
        render();
        $("file-list").querySelector(".confirm .secondary").focus();
      });
      remove.setAttribute("aria-label", TEXT.removeLabel(file.name));
      setOff(remove, locked);
      row.append(remove);
    }
    return row;
  });
  $("file-list").replaceChildren(...rows);
}

function focusRemove(index) {
  const buttons = $("file-list").querySelectorAll(".remove");
  const target = buttons[Math.min(index, buttons.length - 1)] || $("add-files");
  target.focus();
}

function renderPrepare(state) {
  const busy = isBusy(state);
  const ready = state.status === "ready" && !busy;
  const node = $("prepare");

  const { prepared } = state;
  const done = ready && !ui.uploading && Boolean(prepared);
  const after = done ? TEXT.tileAfter(prepared.n_documents, prepared.n_chunks) : null;
  Array.from($("tiles").children).forEach((tile, index) => {
    tile.classList.toggle("done", done);
    tile.querySelector(".mark").textContent = done ? "✓" : String(index + 1);
    tile.querySelector(".sr-only").textContent = done ? TEXT.stepDone : "";
    const text = done ? after[index] : TEXT.tileBefore[index];
    const line = tile.querySelector("p");
    if (line.textContent !== text) line.textContent = text;
  });

  // One button for both, so that it can be pressed twice without moving.
  const meaning = ready && !ui.uploading && !ui.repair ? "next" : "prepare";
  if (node.dataset.meaning !== meaning) {
    if (node.dataset.meaning === "prepare" && ui.step === "prepare") ui.holdUntil = performance.now() + ARM_MS;
    node.dataset.meaning = meaning;
    node.textContent = meaning === "next" ? TEXT.nextAsk : TEXT.prepare;
  }
  setOff(node, busy || ui.uploading || ui.removing || ui.pendingSettings > 0);
  $("prepare-spinner").hidden = !busy;

  let line = ui.wasReady ? TEXT.changed : TEXT.prepareHint;
  // Next to a failure, "prepare again" would only send the user into the same failure.
  if (hasAlert("prepare")) line = "";
  if (busy) line = TEXT.preparing;
  else if (ui.uploading) line = TEXT.prepareUploading;
  else if (ready) line = ui.repair ? TEXT.prepareAgain : TEXT.prepared;
  setText("prepare-status", line);
  const skipped = (done && prepared.skipped) || [];
  setText("prepare-skipped", skipped.length ? TEXT.skipped(skipped) : "");

  for (const radio of $("method-choice").querySelectorAll("input")) {
    radio.disabled = busy || ui.uploading || ui.removing;
    if (ui.pendingSettings === 0) radio.checked = radio.value === state.method;
  }
}

function renderAsk(state) {
  const ready = state.status === "ready" && !ui.preparing;
  // A question sent while something is changing would get an answer about the old material.
  const changing = ui.pendingSettings > 0 || ui.uploading || ui.removing;
  setOff($("ask"), !ready || ui.asking || changing);
  for (const chip of document.querySelectorAll("#examples button")) setOff(chip, ui.asking || changing);
  $("ask-spinner").hidden = !ui.asking;
  let line = changing ? TEXT.applying : "";
  if (ui.asking) line = TEXT.asking;
  setText("ask-status", line);
  $("examples").hidden = state.source !== "example";
}

function humanSize(bytes) {
  if (bytes < 1024) return TEXT.tiny;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${Number(value.toFixed(1))}${units[unit]}`;
}

/* ---------- actions ---------- */

async function changeSettings(change, slot) {
  ui.pendingSettings += 1;
  clearAlert(slot);
  render();
  // One at a time, so that the last choice is also the last one the lab receives.
  const request = ui.settingsQueue.then(() => api("POST", "/studio/settings", change));
  ui.settingsQueue = request.catch(() => {});
  try {
    const state = await request;
    ui.pendingSettings -= 1;
    forgetFailures();
    applyState(state);
  } catch (error) {
    ui.pendingSettings -= 1;
    await fail(slot, error, () => changeSettings(change, slot));
  }
}

async function removeFile(name, index) {
  ui.confirming = null;
  ui.removing = true;
  clearAlert("source");
  $("upload-list").replaceChildren();
  render();
  try {
    const state = await api("DELETE", `/studio/files/${encodeURIComponent(name)}`);
    ui.removing = false;
    forgetFailures();
    applyState(state);
    setText("upload-status", TEXT.removed(name));
  } catch (error) {
    ui.removing = false;
    await fail("source", error, () => removeFile(name, index));
  }
  focusRemove(index);
}

function checkFile(file) {
  const { extensions, max_file_bytes: maxBytes } = ui.state.limits;
  const dot = file.name.lastIndexOf(".");
  const extension = dot < 0 ? "" : file.name.slice(dot).toLowerCase();
  if (!extensions.includes(extension)) return file.type.startsWith("image/") ? TEXT.isPicture : TEXT.badType;
  if (file.size > maxBytes) return TEXT.tooBig(humanSize(maxBytes));
  return "";
}

const sameName = (name) => name.normalize("NFC").toLowerCase();

function showRefused(refused) {
  const rows = refused.slice(0, 5);
  if (refused.length > 5) rows.push(TEXT.moreRefused(refused.length - 5));
  $("upload-list").replaceChildren(...rows.map((text) => element("li", "refused", text)));
}

async function uploadFiles(files) {
  if (!files.length || !ui.state || ui.uploading || ui.removing || isBusy(ui.state)) return;
  ui.uploading = true;
  ui.confirming = null;
  clearAlert("source");
  $("upload-list").replaceChildren();
  const names = new Set(ui.state.files.map((file) => sameName(file.name)));
  const refused = [];
  let added = 0;
  let replaced = 0;
  const refuse = (file, reason) => {
    refused.push(TEXT.refused(file.name, reason));
    showRefused(refused);
  };
  for (let index = 0; index < files.length; index += 1) {
    const file = files[index];
    setText("upload-status", TEXT.progress(index + 1, files.length));
    render();
    const problem = checkFile(file);
    if (problem) {
      refuse(file, problem);
      continue;
    }
    try {
      const state = await api("PUT", `/studio/files/${encodeURIComponent(file.name)}`, file);
      if (names.has(sameName(file.name))) replaced += 1;
      else added += 1;
      names.add(sameName(file.name));
      forgetFailures();
      applyState(state);
    } catch (error) {
      if (error.offline) {
        const rest = files.slice(index);
        ui.uploading = false;
        setText("upload-status", TEXT.interrupted(added + replaced, rest.length));
        showError("source", error, () => uploadFiles(rest));
        render();
        return;
      }
      refuse(file, error.message);
    }
  }
  ui.uploading = false;
  setText("upload-status", added || replaced ? TEXT.uploaded(added, replaced) : "");
  await refresh("source");
}

// Files chosen or dropped are one's own: with the example selected, switch over first.
async function addFiles(files) {
  if (!files.length || !ui.state || isBusy(ui.state) || ui.uploading) return;
  if (ui.state.source !== "mine") await changeSettings({ source: "mine" }, "source");
  if (ui.state.source === "mine") await uploadFiles(files);
}

// What this window shows; the server refuses the request if it has something else by now.
const shown = () => ({
  source: ui.state.source,
  method: ui.state.method,
  revision: ui.state.revision,
});

async function prepare() {
  if (isOff($("prepare"))) return;
  ui.preparing = true;
  clearTimeout(ui.pollTimer);
  clearAlert("prepare");
  $("upload-list").replaceChildren();
  clearResult();
  render();
  try {
    const result = await api("POST", "/studio/prepare", shown());
    ui.preparing = false;
    ui.repair = false;
    ui.broken = null;
    clearAlert("ask");
    applyState(result.state);
  } catch (error) {
    ui.preparing = false;
    ui.broken = error.file ?? ui.broken;
    await fail("prepare", error, prepare);
  }
}

async function ask() {
  if (isOff($("ask"))) return;
  const query = $("query").value.trim();
  clearAlert("ask");
  if (!query) {
    showError("ask", new ApiError(TEXT.emptyQuery, false));
    $("query").focus();
    return;
  }
  clearResult();
  const seq = ui.askSeq;
  const asked = signature(ui.state);
  ui.lastQuery = query;
  ui.asking = true;
  render();
  try {
    const result = await api("POST", "/studio/ask", { query, ...shown() });
    ui.asking = false;
    // A result that arrives after the material or method changed is out of date.
    if (seq === ui.askSeq && asked === signature(ui.state)) showResult(result, query);
    else showNotice("ask", TEXT.dropped);
    render();
  } catch (error) {
    ui.asking = false;
    // For these the lab asks for another 준비하기, so there has to be a way to it.
    ui.repair = error.code === "ASK_FAILED" || error.code === "LAB_PROBLEM";
    await fail("ask", error, ask);
  }
}

/* ---------- result ---------- */

function clearResult() {
  ui.askSeq += 1;
  ui.resultSignature = "";
  // A button about to be hidden must not keep the keyboard: hand it to the question field.
  if ($("evidence").contains(document.activeElement) || document.activeElement === $("see-answer")) {
    $("query").focus();
  }
  $("answer").hidden = true;
  $("see-answer").hidden = true;
  $("evidence").hidden = true;
  $("evidence-list").replaceChildren();
}

function showResult({ answer, evidence }, query) {
  ui.resultSignature = signature(ui.state);
  ui.answeredQuery = query;
  const found = evidence.length > 0;
  const answered = found && answer !== null && !answer.abstained && Boolean(answer.text);
  // Words of the question that the material never uses, as the server named them.
  const words = answer !== null && Array.isArray(answer.missing_words) ? answer.missing_words : [];
  const missing = words.length > 0 ? `${TEXT.missing(words)} ` : "";
  setText("answer-query", TEXT.answerTo(query)); // another one may be typed above by now
  setText("answer-title", answered ? TEXT.answerTitle : TEXT.noAnswer);
  setText("answer-text", answered ? answer.text : "");
  setText("answer-partly", answered && words.length > 0 ? missing + TEXT.answerPartly : "");
  $("answer-partly").hidden = !(answered && words.length > 0);
  setText("answer-note", answered ? TEXT.answerNote(answer.from) : missing ? missing + TEXT.rephrase : TEXT.noMatch);
  $("answer").hidden = false;
  $("see-answer").hidden = false;
  $("see-answer").textContent = ui.state.method !== "keyword" ? TEXT.seeKeyword : answered ? TEXT.seeAnswer : TEXT.seeRefused;
  $("evidence").hidden = !found;
  // Without a part to show, the passages matched only weakly: do not present them as found,
  // and keep them folded until asked for.
  setText("evidence-title", answered ? TEXT.evidenceTitle : TEXT.evidenceWeak);
  $("evidence-list").replaceChildren(...evidence.map(evidenceItem));
  $("evidence-toggle").hidden = answered;
  foldEvidence(!answered);
  fitResult();
  // On a small screen the answer would otherwise appear below the fold.
  $("answer").scrollIntoView({ block: "nearest" });
}

function foldEvidence(folded) {
  const toggle = $("evidence-toggle");
  $("evidence-title").hidden = folded;
  $("evidence-list").hidden = folded;
  toggle.textContent = folded ? TEXT.evidenceWeakShow : TEXT.evidenceWeakHide;
  toggle.setAttribute("aria-expanded", String(!folded));
  if (!folded) fitPassages();
}

function evidenceItem(item) {
  const row = element("li");
  row.append(element("p", "source-line", TEXT.sourceOf(item.file, item.section)));
  if (item.cited) row.append(element("span", "badge", TEXT.cited));
  const passage = element("p", "passage clamped", item.text.replace(/\n\s*\n/g, "\n"));
  passage.id = `passage-${item.rank}`;
  const more = button("secondary more", TEXT.more, () => {
    const open = !passage.classList.toggle("clamped");
    more.textContent = open ? TEXT.less : TEXT.more;
    more.setAttribute("aria-expanded", String(open));
    // The button moves with the text: keep the piece in sight, from its start if it is long.
    row.scrollIntoView({ block: "nearest" });
  });
  more.setAttribute("aria-expanded", "false");
  more.setAttribute("aria-controls", passage.id);
  row.append(passage, more);
  return row;
}

function fitPassages() {
  // "더 보기" only where the passage really is cut off. What is not on screen has no height.
  for (const passage of $("evidence-list").querySelectorAll(".passage.clamped")) {
    if (!passage.clientHeight) continue;
    passage.nextElementSibling.hidden = passage.scrollHeight <= passage.clientHeight + 1;
  }
}

function fitResult() {
  fitPassages();
  // The answer stays beside the pieces only while all of it fits on the screen.
  const main = $("result-main");
  const drawn = (node) => node.getBoundingClientRect().height; // on a big monitor more than its own pixels
  const room = window.innerHeight - drawn(main.closest(".step").querySelector(".actions"));
  main.classList.toggle("sticks", drawn(main) + drawn($("tabs")) + 24 < room);
}

/* ---------- dialogs ---------- */

function openDialog(dialog, opener) {
  ui.opener = opener;
  dialog.showModal();
}

async function readExample(name, opener) {
  ui.reading = name;
  setText("reader-title", baseName(name));
  setText("reader-text", "");
  setText("reader-status", TEXT.readerLoading);
  $("reader-retry").hidden = true;
  if (!$("reader").open) openDialog($("reader"), opener);
  try {
    // Fetched once; a failure is forgotten so that it can be tried again.
    ui.examples ||= api("GET", "/studio/examples");
    const { files } = await ui.examples;
    if (ui.reading !== name) return;
    const found = files.find((file) => file.name === name);
    setText("reader-status", found ? "" : TEXT.readerMissing);
    setText("reader-text", found ? found.text : "");
  } catch (error) {
    ui.examples = null;
    if (ui.reading !== name) return;
    setText("reader-status", error.message);
    $("reader-retry").hidden = false;
  }
}

function setUpDialogs() {
  $("help-open").addEventListener("click", () => openDialog($("help"), $("help-open")));
  $("reader-retry").addEventListener("click", () => {
    $("reader").querySelector(".dialog-body").focus();
    readExample(ui.reading, ui.opener);
  });
  for (const dialog of document.querySelectorAll("dialog")) {
    // A click that starts and ends beside the box, not one dragged out of it.
    let beside = false;
    dialog.addEventListener("pointerdown", (event) => {
      beside = event.target === dialog;
    });
    dialog.addEventListener("click", (event) => {
      if (beside && event.target === dialog) dialog.close();
    });
    dialog.addEventListener("close", () => ui.opener?.focus({ preventScroll: true }));
  }
}

/* ---------- start ---------- */

function setUpDrop() {
  const card = $("pick-mine");
  const hasFiles = (event) => event.dataTransfer.types.includes("Files");
  const welcome = () => ui.step === "source" && !document.querySelector("dialog[open]");
  // A file dropped anywhere must never replace the page with the file.
  window.addEventListener("dragover", (event) => {
    if (!hasFiles(event)) return;
    event.preventDefault();
    card.classList.toggle("dragging", welcome());
  });
  window.addEventListener("dragleave", (event) => {
    if (!event.relatedTarget) card.classList.remove("dragging");
  });
  window.addEventListener("drop", (event) => {
    card.classList.remove("dragging");
    if (!hasFiles(event)) return;
    event.preventDefault();
    if (welcome()) addFiles(Array.from(event.dataTransfer.files));
  });
}

function start() {
  document.title = TEXT.title;
  // Scrolling is decided here: to the top for a new step, back to the place after the simulation.
  history.scrollRestoration = "manual";
  for (const node of document.querySelectorAll("[data-text]")) {
    node.textContent = TEXT[node.dataset.text];
  }
  for (const node of document.querySelectorAll("[data-lines]")) {
    const tag = node.tagName === "DIV" ? "p" : "li";
    node.replaceChildren(...TEXT[node.dataset.lines].map((line) => element(tag, "", line)));
  }

  // The address is the route, so the skip link moves the focus itself.
  $("skip").addEventListener("click", (event) => {
    event.preventDefault();
    const target = ui.scene ? $("sim") : ui.step ? $(`h-${ui.step}`) : $("use");
    target.setAttribute("tabindex", "-1");
    target.focus();
  });
  window.addEventListener("hashchange", () => {
    // Closed by the route, not by the user: the new screen takes the focus, not the old opener.
    for (const dialog of document.querySelectorAll("dialog[open]")) {
      ui.opener = null;
      dialog.close();
    }
    route();
  });
  setUpDialogs();
  setUpDrop();

  $("evidence-toggle").addEventListener("click", () => foldEvidence(!$("evidence-list").hidden));
  $("see-answer").addEventListener("click", () => {
    ui.lastQuery = ui.answeredQuery; // something else may have been asked in the simulation since
  });
  for (const radio of document.querySelectorAll('input[name="source"]')) {
    radio.addEventListener("change", () => {
      ui.confirming = null;
      $("upload-list").replaceChildren();
      setText("upload-status", "");
      changeSettings({ source: radio.value }, "source");
    });
  }
  for (const radio of document.querySelectorAll('input[name="method"]')) {
    radio.addEventListener("change", () => changeSettings({ method: radio.value }, "prepare"));
  }

  $("add-files").addEventListener("click", () => {
    if (!isOff($("add-files"))) $("file-input").click();
  });
  $("file-input").addEventListener("change", (event) => {
    const files = Array.from(event.target.files);
    event.target.value = "";
    addFiles(files);
  });

  $("next-source").addEventListener("click", () => {
    if (!isOff($("next-source"))) location.hash = "#/prepare";
  });
  $("prepare").addEventListener("click", () => {
    const node = $("prepare");
    if (isOff(node) || performance.now() < ui.holdUntil) return;
    if (node.dataset.meaning === "next") location.hash = "#/ask";
    else prepare();
  });
  $("ask-form").addEventListener("submit", (event) => {
    event.preventDefault();
    ask();
  });
  const chip = (question) => button("secondary", question, () => {
    if (isOff($("ask"))) return;
    $("query").value = question;
    ask();
  });
  $("chips").append(...TEXT.examples.map(chip));
  $("chips-outside").append(chip(TEXT.outside));
  window.addEventListener("resize", () => {
    if (ui.step === "ask") fitResult();
  });
  window.addEventListener("focus", recheck);
  document.addEventListener("visibilitychange", recheck);

  setText("loading", TEXT.loading);
  route();
  refresh();
}

start();
