"use strict";

const TEXT = {
  title: "RAG 실험실",
  tagline: "질문하면 내 자료에서 관련 있는 글을 찾아 줍니다.",
  stepSource: "자료",
  stepPrepare: "준비",
  stepAsk: "질문",
  stepDone: " (완료)",
  loading: "불러오는 중입니다…",

  sourceLegend: "어떤 자료를 쓸까요?",
  sourceExample: "예제 자료",
  sourceMine: "내 자료",
  exampleLine: (n) => `학습 노트 ${n}개가 들어 있습니다.`,
  mineEmpty: "아직 파일이 없습니다. 파일을 추가해 주세요.",
  addFiles: "파일 추가",
  dropHint: "또는 파일을 이 칸에 끌어다 놓으세요.",
  limitHint: (kinds, size) => `${kinds} 파일, 하나에 ${size} 이하`,
  kinds: { ".md": "마크다운", ".markdown": "마크다운", ".txt": "텍스트", ".html": "HTML", ".htm": "HTML", ".pdf": "PDF" },
  bytes: "바이트",
  fileCount: (n) => `파일 ${n}개 (목록을 내리면 모두 볼 수 있습니다)`,
  remove: "빼기",
  removeLabel: (name) => `${name} 빼기`,
  removeConfirm: "실험실에 복사한 파일만 지웁니다. 원래 파일은 그대로 남습니다.",
  cancel: "취소",
  removed: (name) => `${name} 파일을 뺐습니다.`,
  uploading: (name) => `${name} — 올리는 중…`,
  waiting: (name) => `${name} — 기다리는 중`,
  uploaded: (n) => `파일 ${n}개를 추가했습니다.`,
  refused: (name, reason) => (reason.includes(name) ? reason : `${name} — ${reason}`),
  badType: "지원하지 않는 형식입니다.",
  tooBig: (size) => `파일이 너무 큽니다. ${size} 이하만 넣을 수 있습니다.`,

  prepare: "준비하기",
  prepareAgain: "다시 준비하기",
  prepareFirst: "먼저 1단계에서 파일을 추가해 주세요.",
  prepareUploading: "파일을 올리는 중입니다. 끝나면 준비할 수 있습니다.",
  prepareHint: "자료를 읽고, 질문에 맞는 글을 빨리 찾을 수 있게 정리합니다.",
  preparing: "준비 중입니다… 자료가 많으면 몇 분 걸릴 수 있습니다.",
  prepared: (docs, chunks) => `자료 ${docs}개를 ${chunks}조각으로 나눠 정리했습니다. 이제 질문할 수 있습니다.`,
  changed: "자료나 방법이 바뀌었습니다. 다시 준비해 주세요.",

  methodSummary: "검색 방법 바꾸기 (선택)",
  methodLegend: "검색 방법",
  methodKeyword: "낱말로 찾기 (추천)",
  methodKeywordHelp: "질문의 낱말이 들어 있는 글을 찾습니다. 자료가 적어도 잘 됩니다.",
  methodMeaning: "뜻이 비슷한 글 찾기",
  methodMeaningHelp: "낱말이 달라도 내용이 가까운 글을 찾습니다. 자료가 적으면 효과가 작습니다.",
  methodBoth: "둘을 함께",
  methodBothHelp: "위의 두 방법으로 찾은 결과를 합칩니다.",

  queryLabel: "궁금한 것을 적어 주세요",
  askButton: "질문하기",
  askFirst: "2단계에서 준비를 마치면 질문할 수 있습니다.",
  asking: "자료에서 찾는 중입니다…",
  emptyQuery: "질문을 입력해 주세요.",
  examples: ["청킹에서 겹침을 두는 목적은?", "LSA는 행렬을 어떤 분해로 근사하나?", "IVF에서 nprobe를 nlist와 같게 하면?"],

  answerTitle: "자료에서 뽑은 문장",
  answerNote: "질문과 낱말이 많이 겹치는 문장을 그대로 옮긴 것입니다. 질문의 답이 아닐 수 있으니 아래 근거를 함께 확인하세요.",
  noAnswer: "뽑을 만한 문장을 찾지 못했습니다",
  noEvidence: "질문과 맞는 내용을 자료에서 찾지 못했습니다",
  rephrase: "다른 낱말로 바꾸거나 더 구체적으로 물어보세요.",
  evidenceTitle: "근거",
  cited: "위 문장의 출처",
  sourceOf: (file, section) => (section ? `${file} › ${section}` : file),
  more: "더 보기",
  less: "접기",

  network: "실험실 서버와 연결이 끊겼습니다. 서버를 다시 켠 뒤 새로 고침해 주세요",
  failed: "요청을 처리하지 못했습니다. 다시 시도해 주세요.",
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
  askSeq: 0,
  resultSignature: "",
  confirming: null,
  fileListKey: "",
  pollTimer: 0,
};

class ApiError extends Error {
  constructor(message, offline) {
    super(message);
    this.offline = offline;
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
  let data = null;
  try {
    data = await response.json();
  } catch (error) {
    data = null;
  }
  if (!response.ok || data === null) {
    const message = data && data.error && data.error.message;
    throw new ApiError(message || TEXT.failed, false);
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

function clearAlert(slot) {
  $(`alert-${slot}`).replaceChildren();
}

function showError(slot, error, retry) {
  const nodes = [element("span", "", error.message)];
  if (error.offline) {
    nodes.push(button("secondary", TEXT.retry, async () => {
      clearAlert(slot);
      if (await refresh(slot) && retry) retry();
    }));
  }
  $(`alert-${slot}`).replaceChildren(...nodes);
}

async function fail(slot, error, retry) {
  showError(slot, error, retry);
  // The server stays the source of truth, also after a refused request.
  if (!error.offline) {
    try {
      applyState(await api("GET", "/studio/state"));
    } catch (ignored) {
      render();
    }
  }
}

/* ---------- state ---------- */

async function refresh(slot = "top") {
  try {
    applyState(await api("GET", "/studio/state"));
    clearAlert(slot);
    clearAlert("top");
    return true;
  } catch (error) {
    showError(slot, error);
    setText("loading", "");
    return false;
  }
}

function signature(state) {
  const files = state.files.map((f) => `${f.name}:${f.bytes}`).join("|");
  return `${state.status === "ready"}/${state.source}/${state.method}/${files}`;
}

function applyState(state) {
  ui.state = state;
  if (state.status === "ready") ui.wasReady = true;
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
  renderSource(state);
  renderPrepare(state);
  renderAsk(state);
  renderSteps(state);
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
  const available = state.example.available;
  $("source-choice").hidden = !available;
  $("source-example").disabled = busy || ui.uploading;
  $("source-mine").disabled = busy || ui.uploading;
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
  const kinds = [...new Set(extensions.map((ext) => TEXT.kinds[ext] || ext))].join(" · ");
  setText("limit-hint", TEXT.limitHint(kinds, humanSize(maxBytes)));
  setOff($("add-files"), busy || ui.uploading);
  $("mine-empty").hidden = state.files.length > 0;
  $("file-count").hidden = state.files.length <= 5;
  setText("file-count", TEXT.fileCount(state.files.length));
  $("file-list").classList.toggle("scrolls", state.files.length > 5);
  renderFiles(state, busy || ui.uploading);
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
  node.className = `button ${ready ? "secondary" : "primary"}`;
  setText("prepare", ready ? TEXT.prepareAgain : TEXT.prepare);
  setOff(node, busy || empty || ui.uploading);
  $("prepare-spinner").hidden = !busy;

  let line = ui.wasReady ? TEXT.changed : TEXT.prepareHint;
  if (busy) line = TEXT.preparing;
  else if (empty) line = TEXT.prepareFirst;
  else if (ui.uploading) line = TEXT.prepareUploading;
  else if (ready) line = state.prepared ? TEXT.prepared(state.prepared.n_documents, state.prepared.n_chunks) : "";
  setText("prepare-status", line);

  for (const radio of $("method-choice").querySelectorAll("input")) {
    radio.disabled = busy || ui.uploading;
    if (ui.pendingSettings === 0) radio.checked = radio.value === state.method;
  }
  $("card-prepare").classList.toggle("locked", empty);
}

function renderAsk(state) {
  const ready = state.status === "ready" && !ui.preparing;
  $("card-ask").classList.toggle("locked", !ready);
  $("query").disabled = !ready;
  setOff($("ask"), !ready || ui.asking);
  $("ask-spinner").hidden = !ui.asking;
  setText("ask-status", ui.asking ? TEXT.asking : ready ? "" : TEXT.askFirst);
  $("chips").hidden = !(ready && state.source === "example");
}

function humanSize(bytes) {
  if (bytes < 1024) return `${bytes}${TEXT.bytes}`;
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
  try {
    const state = await api("POST", "/studio/settings", change);
    ui.pendingSettings -= 1;
    applyState(state);
  } catch (error) {
    ui.pendingSettings -= 1;
    await fail(slot, error, () => changeSettings(change, slot));
    render();
  }
}

async function removeFile(name, index) {
  ui.confirming = null;
  clearAlert("source");
  $("upload-list").replaceChildren();
  try {
    applyState(await api("DELETE", `/studio/files/${encodeURIComponent(name)}`));
    setText("upload-status", TEXT.removed(name));
  } catch (error) {
    await fail("source", error, () => removeFile(name, index));
    render();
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

async function uploadFiles(files) {
  if (!files.length || !ui.state || ui.uploading || isBusy(ui.state)) return;
  ui.uploading = true;
  ui.confirming = null;
  clearAlert("source");
  setText("upload-status", "");
  const jobs = files.map((file) => ({ file, row: element("li", "", TEXT.waiting(file.name)) }));
  $("upload-list").replaceChildren(...jobs.map((job) => job.row));
  render();

  let added = 0;
  const refuse = (job, reason) => {
    job.row.className = "refused";
    job.row.textContent = TEXT.refused(job.file.name, reason);
  };
  for (let index = 0; index < jobs.length; index += 1) {
    const job = jobs[index];
    const problem = checkFile(job.file);
    if (problem) {
      refuse(job, problem);
      continue;
    }
    job.row.textContent = TEXT.uploading(job.file.name);
    try {
      const state = await api("PUT", `/studio/files/${encodeURIComponent(job.file.name)}`, job.file);
      added += 1;
      job.row.remove();
      applyState(state);
    } catch (error) {
      if (error.offline) {
        const rest = files.slice(index);
        $("upload-list").replaceChildren();
        ui.uploading = false;
        render();
        showError("source", error, () => uploadFiles(rest));
        return;
      }
      refuse(job, error.message);
    }
  }
  ui.uploading = false;
  if (added) setText("upload-status", TEXT.uploaded(added));
  await refresh("source");
  render();
}

async function addDropped(files) {
  if (!ui.state || isBusy(ui.state) || ui.uploading) return;
  if (ui.state.source !== "mine") await changeSettings({ source: "mine" }, "source");
  if (ui.state.source === "mine") await uploadFiles(files);
}

async function prepare() {
  if (isOff($("prepare"))) return;
  ui.preparing = true;
  clearTimeout(ui.pollTimer);
  clearAlert("prepare");
  clearResult();
  render();
  try {
    const result = await api("POST", "/studio/prepare");
    ui.preparing = false;
    applyState(result.state);
  } catch (error) {
    ui.preparing = false;
    await fail("prepare", error, prepare);
    render();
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
    const result = await api("POST", "/studio/ask", { query });
    ui.asking = false;
    // A result that arrives after the material or method changed is out of date.
    if (seq === ui.askSeq && asked === signature(ui.state)) showResult(result);
    render();
  } catch (error) {
    ui.asking = false;
    await fail("ask", error, ask);
    render();
  }
}

/* ---------- result ---------- */

function clearResult() {
  ui.askSeq += 1;
  ui.resultSignature = "";
  $("answer").hidden = true;
  $("evidence").hidden = true;
  $("evidence-list").replaceChildren();
}

function showResult({ answer, evidence }) {
  ui.resultSignature = signature(ui.state);
  const found = evidence.length > 0;
  const answered = found && answer !== null && !answer.abstained && Boolean(answer.text);
  setText("answer-title", answered ? TEXT.answerTitle : found ? TEXT.noAnswer : TEXT.noEvidence);
  setText("answer-text", answered ? answer.text : "");
  setText("answer-note", answered ? TEXT.answerNote : TEXT.rephrase);
  $("answer").hidden = false;
  $("evidence").hidden = !found;
  $("evidence-list").replaceChildren(...evidence.map(evidenceItem));
  fitPassages();
  // On a narrow screen the answer would otherwise appear below the fold.
  $("answer").scrollIntoView({ block: "nearest" });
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
    if (ui.asking) return;
    $("query").value = question;
    ask();
  })));
  window.addEventListener("resize", fitPassages);

  setText("loading", TEXT.loading);
  refresh();
}

start();
