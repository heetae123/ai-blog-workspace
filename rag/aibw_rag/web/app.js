"use strict";

const TEXT = {
  title: "RAG 실험실",
  tagline: "글이 많을 때, 궁금한 내용이 어디에 적혀 있는지 찾아 주는 도구입니다.",
  helpSummary: "처음이신가요? 1분 설명 보기",
  helpWhatTitle: "이 도구는 무엇을 하나요?",
  helpWhat: [
    "글이 아주 많으면 궁금한 내용이 어디에 적혀 있는지 찾기 어렵습니다. 이 도구는 넣어 준 글을 미리 읽어 둡니다. 그리고 질문을 하면 그 질문과 가장 가까운 부분을 찾아서 보여 줍니다.",
    "도서관에서 사서 선생님이 “그 내용은 이 책 몇 쪽에 있어요” 하고 펼쳐 주는 것과 비슷합니다.",
    "이렇게 ‘답하기 전에 먼저 찾아보는 방식’을 RAG(래그)라고 부릅니다. 이 도구는 그 가운데 ‘찾아보기’를 합니다.",
  ],
  helpHowTitle: "쓰는 순서",
  helpHow: [
    "자료 — 찾아볼 글을 고릅니다. 처음에는 들어 있는 ‘예제 자료’로 해 보세요.",
    "준비 — ‘준비하기’를 누릅니다. 컴퓨터가 글을 읽고 작은 조각으로 나눈 뒤, 나중에 빨리 찾을 수 있게 정리합니다. 책 맨 뒤의 ‘찾아보기’를 만드는 일과 같습니다. 자료를 바꾸면 한 번 더 누릅니다.",
    "질문 — 궁금한 것을 적고 ‘질문하기’를 누릅니다.",
  ],
  helpKnowTitle: "꼭 알아 둘 것",
  helpKnow: [
    "이 도구는 글을 새로 지어내지 않습니다. 자료에 적힌 문장을 그대로 보여 줍니다.",
    "그래서 자료에 없는 내용은 찾지 못합니다. 그럴 때는 “자료에서 찾지 못했습니다”라고 알려 줍니다.",
    "컴퓨터는 글의 뜻을 알지 못합니다. 질문과 같은 낱말이 많이 있는 곳을 ‘가까운 부분’으로 봅니다. 그래서 자료에 나오는 낱말로 물어볼수록 잘 찾습니다.",
    "말투는 편하게 해도 됩니다. “언제 해?”처럼 물어도 되고 “알려 주세요”라고 해도 됩니다.",
    "보여 준 부분이 정답이 아닐 수도 있습니다. 아래에 함께 나오는 글 조각을 읽고 직접 확인하세요.",
    "넣은 글은 이 컴퓨터 안에만 있습니다. 인터넷으로 보내지 않습니다.",
  ],
  leadSource: "찾아볼 글을 고릅니다. 처음이라면 ‘예제 자료’ 그대로 두세요.",
  leadPrepare: "아래 단추를 눌러, 컴퓨터가 글을 미리 읽어 두게 합니다.",
  leadAsk: "궁금한 것을 적으면 자료에서 가장 가까운 부분을 찾아 보여 줍니다.",
  stepSource: "자료",
  stepPrepare: "준비",
  stepAsk: "질문",
  stepDone: " (완료)",
  loading: "불러오는 중입니다…",

  sourceLegend: "어떤 자료를 쓸까요?",
  sourceExample: "예제 자료",
  sourceMine: "내 자료",
  exampleLine: (n) => `연습용 글 ${n}개가 들어 있습니다. ‘RAG가 무엇이고 어떻게 만드는지’를 설명하는 글입니다.`,
  mineEmpty: "아직 넣은 글이 없습니다. ‘파일 추가’를 눌러 글이 든 파일을 넣어 주세요.",
  addFiles: "파일 추가",
  dropHint: "또는 파일을 이 칸에 끌어다 놓으세요.",
  limitHint: (kinds, size) =>
    `넣을 수 있는 파일: ${kinds}. 파일 하나는 ${size}까지. 한글(.hwp)·워드(.docx) 파일은 내용을 메모장에 붙여 넣어 저장한 뒤 넣어 주세요.`,
  kinds: {
    ".txt": "메모장 글(.txt)",
    ".md": "마크다운(.md)",
    ".markdown": "마크다운(.md)",
    ".html": "웹 문서(.html)",
    ".htm": "웹 문서(.html)",
    ".pdf": "PDF(.pdf)",
  },
  tiny: "1KB보다 작음",
  fileCount: (n) => `파일 ${n}개 (목록을 내리면 모두 볼 수 있습니다)`,
  remove: "빼기",
  removeLabel: (name) => `${name} 빼기`,
  removeConfirm: "실험실에 복사한 파일만 지웁니다. 원래 파일은 그대로 남습니다.",
  cancel: "취소",
  removed: (name) => `${name} 파일을 뺐습니다.`,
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
  badType: "읽을 수 없는 종류의 파일입니다. 내용을 메모장에 붙여 넣어 저장한 뒤 그 파일을 넣어 주세요.",
  tooBig: (size) => `파일이 너무 큽니다. ${size} 이하만 넣을 수 있습니다.`,

  prepare: "준비하기",
  prepareFirst: "먼저 1단계에서 파일을 추가해 주세요.",
  prepareUploading: "파일을 올리는 중입니다. 끝나면 준비할 수 있습니다.",
  prepareHint: "글을 읽고 작은 조각으로 나눈 뒤, 질문에 맞는 부분을 빨리 찾을 수 있게 정리합니다.",
  preparing: "준비 중입니다… 자료가 많으면 몇 분 걸릴 수 있습니다.",
  prepared: (docs, chunks) => `글 ${docs}개를 ${chunks}조각으로 나눠 정리했습니다. 이제 질문할 수 있습니다.`,
  changed: "자료나 찾는 방법이 바뀌었습니다. ‘준비하기’를 눌러 주세요.",
  skipped: (names) => {
    const rest = names.length > 3 ? ` 외 ${names.length - 3}개` : "";
    return `글이 없어서 빠진 파일: ${names.slice(0, 3).join(", ")}${rest}`;
  },

  methodSummary: "찾는 방법 바꾸기 (안 바꿔도 됩니다)",
  methodLegend: "찾는 방법",
  methodNote: "처음에는 바꾸지 않아도 됩니다. 방법을 바꾸면 ‘준비하기’를 한 번 더 눌러야 합니다.",
  methodKeyword: "낱말로 찾기 (추천)",
  methodKeywordHelp: "질문에 쓴 낱말이 들어 있는 글을 찾습니다. 대부분 이것으로 충분합니다.",
  methodMeaning: "비슷한 내용으로 찾기",
  methodMeaningHelp: "함께 자주 나오는 낱말을 묶어서, 낱말이 조금 달라도 비슷한 글을 찾아 봅니다. 뜻을 아는 것은 아닙니다. 글이 아주 많을 때 써 볼 만하고, 글이 적으면 ‘낱말로 찾기’보다 못할 수 있습니다.",
  methodBoth: "두 방법 함께 쓰기",
  methodBothHelp: "두 방법이 찾은 결과를 합칩니다. 어느 쪽이 나은지 모를 때 써 보세요.",

  queryLabel: "궁금한 것을 적어 주세요",
  askButton: "질문하기",
  askFirst: "2단계에서 준비를 마치면 질문할 수 있습니다.",
  asking: "자료에서 찾는 중입니다…",
  applying: "바꾼 것을 맞추는 중입니다. 잠시 뒤에 질문해 주세요.",
  dropped: "찾는 동안 자료나 찾는 방법이 바뀌었습니다. 그래서 결과를 보여 주지 않았습니다. 다시 질문해 주세요.",
  emptyQuery: "질문을 입력해 주세요.",
  examplesLabel: "이렇게 물어볼 수 있습니다. 눌러 보세요.",
  examples: ["긴 문서를 왜 작은 조각으로 나누나요?", "조각이 너무 크면 어떤 문제가 있나요?", "한국어 글은 왜 두 글자씩 잘라서 비교하나요?"],

  answerTitle: "질문과 가장 가까운 부분",
  answerNote: (n) =>
    `${n ? `아래 ${n}번 조각에` : "아래 조각에"} 적힌 문장을 그대로 옮겼습니다. 컴퓨터는 뜻을 알고 고른 것이 아닙니다. 질문과 같은 낱말이 많은 곳을 골랐을 뿐이라 답이 아닐 수 있습니다. 아래 조각도 함께 읽어 보세요.`,
  answerPartly: "나머지 낱말로 찾은 부분입니다.",
  noAnswer: "자료에서 찾지 못했습니다",
  missing: (words) => `질문의 이 낱말이 자료에 나오지 않습니다: ${words.map((word) => `‘${word}’`).join(", ")}.`,
  rephrase: "자료에 나오는 낱말로 바꿔서 다시 물어보세요.",
  noMatch: "질문에 쓴 낱말이 든 문장을 자료에서 찾지 못했습니다. 자료에 적힌 낱말을 넣어서 다시 물어보세요.",
  evidenceTitle: "찾은 글 조각 (질문과 가까운 순서)",
  evidenceWeak: "그나마 가까운 글 조각 (질문과 맞지 않을 수 있습니다)",
  evidenceWeakShow: "그나마 가까운 글 조각 보기",
  evidenceWeakHide: "그나마 가까운 글 조각 접기",
  cited: "위 부분이 나온 조각",
  sourceOf: (file, section) => (section ? `${file} › ${section}` : file),
  more: "더 보기",
  less: "접기",

  network: "실험실 프로그램과 연결이 끊겼습니다. 프로그램이 꺼졌거나 멈췄습니다. start\u2011lab.bat 파일을 다시 실행한 뒤 ‘다시 시도’를 눌러 주세요.",
  failed: "하려던 일을 마치지 못했습니다. 다시 시도해 주세요.",
  retry: "다시 시도",
};

const POLL_MS = 3000;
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
  version: 0,
  rechecking: false,
  askSeq: 0,
  resultSignature: "",
  confirming: null,
  fileListKey: "",
  pollTimer: 0,
};

class ApiError extends Error {
  constructor(message, offline, code) {
    super(message);
    this.offline = offline;
    this.code = code;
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
  // The lab answers again, so no card may keep saying that the connection is lost.
  for (const box of document.querySelectorAll(".alert[data-offline]")) emptyAlert(box);
  let data = null;
  try {
    data = await response.json();
  } catch (error) {
    data = null;
  }
  if (!response.ok || data === null) {
    const { message, code } = (data && data.error) || {};
    throw new ApiError(message || TEXT.failed, false, code);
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

/* ---------- errors ---------- */

function emptyAlert(box) {
  box.replaceChildren();
  box.classList.remove("notice");
  delete box.dataset.offline;
}

const clearAlert = (slot) => emptyAlert($(`alert-${slot}`));
const hasAlert = (slot) => $(`alert-${slot}`).hasChildNodes();

function showError(slot, error, retry) {
  const box = $(`alert-${slot}`);
  emptyAlert(box);
  box.append(element("span", "", error.message));
  if (!error.offline) return;
  box.dataset.offline = "true";
  box.append(button("secondary", TEXT.retry, async () => {
    clearAlert(slot);
    render();
    // The action goes along, so that it is still repeated after any number of failures.
    if (!(await refresh(slot, retry))) box.querySelector("button")?.focus();
    else if (retry) retry();
  }));
}

// Something to know that is not a failure.
function showNotice(slot, message) {
  const box = $(`alert-${slot}`);
  emptyAlert(box);
  box.classList.add("notice");
  box.append(element("span", "", message));
}

async function fail(slot, error, retry) {
  if (error.code === "CHANGED") {
    // Another window changed the material or method: show what is true now, then say so.
    clearResult();
    try {
      applyState(await api("GET", "/studio/state"));
      showNotice(slot, error.message);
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
    applyState(await api("GET", "/studio/state"));
    clearAlert(slot);
    clearAlert("top");
    render();
    return true;
  } catch (error) {
    showError(slot, error, retry);
    setText("loading", "");
    render();
    return false;
  }
}

const inFlight = () => ui.preparing || ui.uploading || ui.asking || ui.removing || ui.pendingSettings > 0;

// Another window may have changed things while this one was in the background.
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
      clearResult();
      applyState(state);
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
  }
  if (ui.resultSignature && ui.resultSignature !== signature(state)) clearResult();
  render();
  clearTimeout(ui.pollTimer);
  if (state.status === "busy" && !ui.preparing) {
    ui.pollTimer = setTimeout(() => refresh("prepare"), POLL_MS);
  }
}

/* ---------- rendering ---------- */

function render() {
  const state = ui.state;
  if (!state) return;
  document.body.classList.remove("not-loaded");
  setText("loading", "");
  const onPrepare = document.activeElement === $("prepare");
  renderSource(state);
  renderPrepare(state);
  renderAsk(state);
  renderSteps(state);
  // The button leaves once everything is ready: keyboard focus moves on to the next step.
  if (onPrepare && $("prepare").hidden && !$("query").disabled) $("query").focus();
}

function isBusy(state) {
  return ui.preparing || state.status === "busy";
}

function renderSteps(state) {
  const ready = state.status === "ready" && !ui.preparing;
  const done = [state.status !== "empty", ready, ui.resultSignature !== ""];
  const current = done.indexOf(false);
  Array.from($("steps").children).forEach((item, index) => {
    item.classList.toggle("done", done[index]);
    item.querySelector(".steps-mark").textContent = done[index] ? "✓" : String(index + 1);
    item.querySelector(".sr-only").textContent = done[index] ? TEXT.stepDone : "";
    if (index === current) item.setAttribute("aria-current", "step");
    else item.removeAttribute("aria-current");
  });
}

function renderSource(state) {
  const busy = isBusy(state);
  const locked = busy || ui.uploading || ui.removing;
  const available = state.example.available;
  $("source-choice").hidden = !available;
  $("source-example").disabled = locked;
  $("source-mine").disabled = locked;
  if (ui.pendingSettings === 0) {
    $("source-example").checked = state.source === "example";
    $("source-mine").checked = state.source === "mine";
  }
  const example = state.source === "example";
  $("example-line").hidden = !example;
  setText("example-line", TEXT.exampleLine(state.example.n_files));
  $("mine").hidden = example;

  const { extensions, max_file_bytes: maxBytes } = state.limits;
  $("file-input").accept = extensions.join(",");
  const kinds = [...new Set(extensions.map((ext) => TEXT.kinds[ext] || ext))].join(", ");
  setText("limit-hint", TEXT.limitHint(kinds, humanSize(maxBytes)));
  setOff($("add-files"), locked);
  $("mine-empty").hidden = state.files.length > 0;
  $("file-count").hidden = state.files.length <= 5;
  setText("file-count", TEXT.fileCount(state.files.length));
  $("file-list").classList.toggle("scrolls", state.files.length > 5);
  renderFiles(state, locked);
}

function renderFiles(state, locked) {
  const key = JSON.stringify([state.files, ui.confirming, locked]);
  if (key === ui.fileListKey) return;
  ui.fileListKey = key;
  const rows = state.files.map((file, index) => {
    const row = element("li");
    row.append(element("span", "file-name", file.name), element("span", "file-size", humanSize(file.bytes)));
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
  const empty = state.status === "empty";
  const node = $("prepare");
  // When ready there is nothing left to press.
  node.hidden = ready && !ui.uploading && !ui.repair;
  setOff(node, busy || empty || ui.uploading || ui.removing || ui.pendingSettings > 0);
  $("prepare-spinner").hidden = !busy;

  let line = ui.wasReady ? TEXT.changed : TEXT.prepareHint;
  // Next to a failure, "prepare again" would only send the user into the same failure.
  if (hasAlert("prepare")) line = "";
  if (busy) line = TEXT.preparing;
  else if (empty) line = TEXT.prepareFirst;
  else if (ui.uploading) line = TEXT.prepareUploading;
  else if (ready) line = state.prepared ? TEXT.prepared(state.prepared.n_documents, state.prepared.n_chunks) : "";
  setText("prepare-status", line);
  const skipped = (ready && !ui.uploading && state.prepared && state.prepared.skipped) || [];
  setText("prepare-skipped", skipped.length ? TEXT.skipped(skipped) : "");

  for (const radio of $("method-choice").querySelectorAll("input")) {
    radio.disabled = busy || ui.uploading || ui.removing;
    if (ui.pendingSettings === 0) radio.checked = radio.value === state.method;
  }
  $("card-prepare").classList.toggle("locked", empty);
}

function renderAsk(state) {
  const ready = state.status === "ready" && !ui.preparing;
  $("card-ask").classList.toggle("locked", !ready);
  $("query").disabled = !ready;
  // A question sent while something is changing would get an answer about the old material.
  const changing = ui.pendingSettings > 0 || ui.uploading || ui.removing;
  setOff($("ask"), !ready || ui.asking || changing);
  for (const chip of $("chips").children) setOff(chip, ui.asking || changing);
  $("ask-spinner").hidden = !ui.asking;
  let line = ready ? "" : TEXT.askFirst;
  if (ready && changing) line = TEXT.applying;
  if (ui.asking) line = TEXT.asking;
  setText("ask-status", line);
  $("examples").hidden = !(ready && state.source === "example");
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
  if (!extensions.includes(extension)) return TEXT.badType;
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

async function addDropped(files) {
  if (!ui.state || isBusy(ui.state) || ui.uploading) return;
  if (ui.state.source !== "mine") await changeSettings({ source: "mine" }, "source");
  if (ui.state.source === "mine") await uploadFiles(files);
}

// What this window is showing, so that the lab can tell when another window changed it.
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
    clearAlert("ask");
    applyState(result.state);
  } catch (error) {
    ui.preparing = false;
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
  ui.asking = true;
  render();
  try {
    const result = await api("POST", "/studio/ask", { query, ...shown() });
    ui.asking = false;
    // A result that arrives after the material or method changed is out of date.
    if (seq === ui.askSeq && asked === signature(ui.state)) showResult(result);
    else showNotice("ask", TEXT.dropped);
    render();
  } catch (error) {
    ui.asking = false;
    // For these the lab asks for another 준비하기, so the button has to be there.
    ui.repair = error.code === "ASK_FAILED" || error.code === "LAB_PROBLEM";
    await fail("ask", error, ask);
  }
}

/* ---------- result ---------- */

function clearResult() {
  ui.askSeq += 1;
  ui.resultSignature = "";
  // A button about to be hidden must not keep the keyboard: hand it to the question field.
  if ($("evidence").contains(document.activeElement)) $("query").focus();
  $("answer").hidden = true;
  $("evidence").hidden = true;
  $("evidence-list").replaceChildren();
}

function showResult({ answer, evidence }) {
  ui.resultSignature = signature(ui.state);
  const found = evidence.length > 0;
  const answered = found && answer !== null && !answer.abstained && Boolean(answer.text);
  // Words of the question that the material never uses, as the server named them.
  const words = answer !== null && Array.isArray(answer.missing_words) ? answer.missing_words : [];
  const missing = words.length > 0 ? `${TEXT.missing(words)} ` : "";
  setText("answer-title", answered ? TEXT.answerTitle : TEXT.noAnswer);
  setText("answer-text", answered ? answer.text : "");
  setText("answer-partly", answered && words.length > 0 ? missing + TEXT.answerPartly : "");
  $("answer-partly").hidden = !(answered && words.length > 0);
  setText("answer-note", answered ? TEXT.answerNote(answer.from) : missing ? missing + TEXT.rephrase : TEXT.noMatch);
  $("answer").hidden = false;
  $("evidence").hidden = !found;
  // Without a part to show, the passages matched only weakly: do not present them as found,
  // and keep them folded until asked for.
  setText("evidence-title", answered ? TEXT.evidenceTitle : TEXT.evidenceWeak);
  $("evidence-list").replaceChildren(...evidence.map(evidenceItem));
  $("evidence-toggle").hidden = answered;
  foldEvidence(!answered);
  // On a narrow screen the answer would otherwise appear below the fold.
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
  });
  more.setAttribute("aria-expanded", "false");
  more.setAttribute("aria-controls", passage.id);
  row.append(passage, more);
  return row;
}

function fitPassages() {
  // "더 보기" only where the passage really is cut off.
  for (const passage of $("evidence-list").querySelectorAll(".passage.clamped")) {
    passage.nextElementSibling.hidden = passage.scrollHeight <= passage.clientHeight + 1;
  }
}

/* ---------- start ---------- */

function start() {
  document.title = TEXT.title;
  for (const node of document.querySelectorAll("[data-text]")) {
    node.textContent = TEXT[node.dataset.text];
  }
  for (const node of document.querySelectorAll("[data-lines]")) {
    const tag = node.tagName === "DIV" ? "p" : "li";
    node.replaceChildren(...TEXT[node.dataset.lines].map((line) => element(tag, "", line)));
  }

  $("evidence-toggle").addEventListener("click", () => foldEvidence(!$("evidence-list").hidden));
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
    uploadFiles(files);
  });

  const card = $("card-source");
  const hasFiles = (event) => event.dataTransfer.types.includes("Files");
  // A file dropped beside the card must not replace the page with the file.
  window.addEventListener("dragover", (event) => hasFiles(event) && event.preventDefault());
  window.addEventListener("drop", (event) => hasFiles(event) && event.preventDefault());
  card.addEventListener("dragover", (event) => hasFiles(event) && card.classList.add("dragging"));
  card.addEventListener("dragleave", (event) => {
    if (!card.contains(event.relatedTarget)) card.classList.remove("dragging");
  });
  card.addEventListener("drop", (event) => {
    card.classList.remove("dragging");
    if (hasFiles(event)) addDropped(Array.from(event.dataTransfer.files));
  });

  $("prepare").addEventListener("click", prepare);
  $("ask-form").addEventListener("submit", (event) => {
    event.preventDefault();
    ask();
  });
  $("chips").append(...TEXT.examples.map((question) => button("secondary", question, () => {
    if (isOff($("ask"))) return;
    $("query").value = question;
    ask();
  })));
  window.addEventListener("resize", fitPassages);
  window.addEventListener("focus", recheck);
  document.addEventListener("visibilitychange", recheck);

  setText("loading", TEXT.loading);
  refresh();
}

start();
