// The simulation page: the panel with the story at the left, the stage with the picture beside it.
// app.js calls open() for every #/sim/... address and close() when the page is left.
import { canDraw, Stage, stillness } from "/assets/sim/stage.js";
import { element } from "/assets/sim/kit.js";
import { pressable } from "/assets/sim/panel.js";
import { glued, SHELL } from "/assets/sim/text.js";

const PLAYS = { learn: "play-learn.js", search: "play-search.js", settings: "play-settings.js" };
const READING = 11; // letters a second, for turning the pages by itself
const ARM_MS = 400; // the rest of a double click on "다음" must not press what the button has become
const FILE_TROUBLE = ["PREPARE_FAILED", "NO_FILES"]; // only other files help against these

const page = {
  root: null,
  stage: null,
  // The running play: { length, describe, extra, renew, enter, update, settled, chosen, restore,
  // hide, dispose } and maybe { start, tools, end, busy, leads, tap, over }.
  play: null,
  coming: null, // the next one, while its things are sent to the graphics card
  key: "", // which play is on, so that coming back does not start it again
  step: 0,
  playing: false,
  waited: 0,
  armed: 0, // when the button that just changed its meaning may be pressed again
  load: 0,
  failures: 0,
  again: null, // starts the same play once more, at a step and with what was chosen there
  makeStage: null,
  hint: "",
  turned: false, // the reader knows how to turn the picture, or does not want to
  held: -1, // the step in which something is held up to be read
  putBack: false, // the reader knows how to put it back
  parts: {},
};

/** The browser remembers a module it could not fetch, so another try needs another address. */
async function load(scene) {
  try {
    return await import(`/assets/sim/${PLAYS[scene]}${page.failures ? `?r=${page.failures}` : ""}`);
  } catch (error) {
    page.failures += 1;
    await api("GET", "/studio/state"); // if the program is off, this says so
    throw error;
  }
}

/** What is on: only the first scene depends on the question and on the texts. */
const keyOf = ({ scene, query, source, revision }) =>
  JSON.stringify(scene === "search" ? [scene, query, source, revision] : [scene]);

/** `options`: the scene; for the first one also the question, the texts (source, revision),
 * asked(question), which is told when the reader asks another one here, and broken(file), which
 * is told when one of the texts cannot be read. */
export async function open(root, options) {
  if (!page.root) build(root);
  const { parts } = page;
  for (const link of parts.scenes.children) {
    if (link.dataset.scene === options.scene) link.setAttribute("aria-current", "true");
    else link.removeAttribute("aria-current");
  }
  page.stage.start();
  if (keyOf(options) !== page.key) await start(options);
}

export function close() {
  setPlaying(false);
  page.stage?.stop();
}

/** `view`: what the server answered already, for a question that was asked on this page. `step`:
 * where to begin, if not where the play begins; `chosen`: what the reader had picked there. */
async function start(options, view = null, step = undefined, chosen = null) {
  const { parts, stage } = page;
  page.load += 1;
  const mine = page.load;
  page.key = keyOf(options);
  setPlaying(false);
  end();
  say(options.scene === "settings" ? SHELL.loadingSettings : SHELL.loading);
  const restart = (query, next) => {
    if (mine !== page.load) return; // the reader went on to something else meanwhile
    options.asked?.(query);
    start({ ...options, query }, next);
  };
  try {
    const { create } = await load(options.scene);
    const play = await create({ stage, api, refresh, options, view, restart });
    if (mine === page.load) {
      page.coming = play;
      await stage.warm();
    }
    if (mine !== page.load) {
      play.dispose();
      return;
    }
    page.coming = null;
    page.play = play;
    page.again = (at, picked) => start(options, view, at, picked);
    stage.play = { update: tick, tap: (ray) => play.tap?.(ray), over: (ray) => play.over?.(ray) };
    parts.loading.hidden = true;
    parts.story.hidden = false;
    parts.footer.hidden = false;
    parts.hint.hidden = false;
    parts.tools.replaceChildren(...(play.tools ? [play.tools] : []));
    drawDots();
    go(step ?? play.start ?? 0, true);
    if (chosen) play.restore(chosen);
    if (view || step !== undefined) parts.title.focus({ preventScroll: true }); // what had the focus is gone
  } catch (error) {
    if (mine !== page.load) return;
    page.key = "";
    if (error.file) options.broken?.(error.file);
    say(error.said || SHELL.failed, () => start(options, view, step, chosen), FILE_TROUBLE.includes(error.code));
    if (!error.said) console.error(error);
  }
}

/** Nothing is on: no story, and nothing in the picture that could be turned. */
function end() {
  const { parts, stage } = page;
  page.play?.dispose();
  page.coming?.hide(); // nothing may be put away on its way to the graphics card: start() does it then
  page.play = null;
  page.coming = null;
  page.again = null;
  stage.play = null;
  for (const part of [parts.story, parts.footer, parts.hint, parts.reset]) part.hidden = true;
  parts.tools.replaceChildren();
}

/** The graphics card has given the picture up and does not bring it back: make a new one, with
 * the same question at the same step, and with what the reader had picked there. */
function redraw() {
  const { parts, step, again } = page;
  const chosen = page.play?.chosen;
  if (!again || !canDraw()) {
    location.reload();
    return;
  }
  end();
  page.stage.close();
  page.stage = page.makeStage(true);
  page.stage.start();
  parts.lost.hidden = true;
  again(step, chosen);
}

async function api(method, path, body) {
  let response;
  try {
    response = await fetch(path, {
      method,
      cache: "no-store",
      ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }),
    });
  } catch (error) {
    throw Object.assign(new Error("offline"), { said: SHELL.offline(SHELL.retry), offline: true });
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || data === null) {
    const { message, code, file } = data?.error ?? {};
    throw Object.assign(new Error("refused"), { said: message ? glued(message) : SHELL.failed, code, file });
  }
  return data;
}

/* ---------- the panel ---------- */

function build(root) {
  const { parts } = page;
  page.root = root;
  const picture = canDraw();
  const frame = element("div", picture ? "sim" : "sim plain");
  const panel = element("section", "sim-panel");
  parts.scenes = element("nav", "sim-scenes");
  parts.scenes.setAttribute("aria-label", SHELL.scenesLabel);
  parts.scenes.append(...SHELL.scenes.map(({ id, name, note }) => {
    const link = element("a", "");
    link.href = `#/sim/${id}`;
    link.dataset.scene = id;
    link.append(element("strong", "", name), element("small", "", note));
    return link;
  }));
  const body = element("div", "sim-body");
  parts.body = body;
  parts.tools = element("div", "sim-tools");
  parts.loading = element("div", "sim-loading");
  parts.loading.setAttribute("aria-live", "polite");
  parts.story = element("div", "sim-story");
  parts.count = element("p", "sim-count");
  parts.title = element("h1", "sim-title");
  parts.title.tabIndex = -1;
  parts.lead = element("div", "sim-lead");
  parts.lines = element("div", "sim-lines");
  const spoken = element("div");
  spoken.setAttribute("aria-live", "polite");
  spoken.append(parts.title, parts.lead, parts.lines);
  parts.extra = element("div", "sim-extra");
  parts.story.append(parts.count, spoken, parts.extra);
  if (!picture) body.append(element("p", "sim-note", SHELL.noPicture));
  body.append(parts.tools, parts.loading, parts.story);

  parts.footer = element("div", "sim-footer");
  parts.dots = element("div", "sim-dots");
  parts.clock = element("span", "sim-clock");
  const row = element("div", "sim-buttons");
  parts.previous = pressable("button secondary", SHELL.previous, () => go(page.step - 1));
  parts.auto = pressable("button secondary", SHELL.play, () => {
    if (!page.playing && page.step === page.play.length - 1) go(0); // there is no page left to turn
    setPlaying(!page.playing);
  });
  parts.next = pressable("button primary", SHELL.next, forward);
  row.append(parts.previous, parts.auto, parts.next);
  parts.footer.append(parts.dots, parts.clock, row);
  panel.append(parts.scenes, body, parts.footer);

  const host = element("section", "sim-stage");
  parts.reset = pressable("button sim-reset", SHELL.reset, () => page.stage.resetHand());
  page.hint = window.matchMedia("(pointer: coarse)").matches ? SHELL.hintTouch : SHELL.hint;
  parts.hint = element("p", "sim-hint", page.hint);
  parts.lost = element("div", "sim-lost");
  parts.lost.setAttribute("role", "status");
  parts.lost.hidden = true;
  parts.lost.append(element("p", "", SHELL.lost), pressable("button secondary", SHELL.redraw, redraw));
  host.append(parts.hint, parts.reset, parts.lost);
  frame.append(panel, host);
  root.replaceChildren(frame);
  page.makeStage = (drawn) => new Stage(host, drawn, (lost) => {
    parts.lost.hidden = !lost;
  });
  page.stage = page.makeStage(picture);

  document.addEventListener("keydown", (event) => {
    if (root.hidden || !page.play || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.target.closest?.("input, textarea, select, dialog")) return;
    if (event.key === "ArrowRight") go(page.step + 1);
    else if (event.key === "ArrowLeft") go(page.step - 1);
    else return;
    event.preventDefault();
  });
  document.addEventListener("visibilitychange", () => {
    if (root.hidden) return;
    if (document.hidden) page.stage.stop();
    else page.stage.start();
  });
}

function say(text, retry = null, files = false) {
  const { loading } = page.parts;
  loading.hidden = false;
  loading.replaceChildren(element("p", retry ? "sim-problem-line" : "sim-wait", text));
  if (!retry) return;
  const ways = element("div", "sim-ways");
  if (files) {
    const way = element("a", "button primary", SHELL.toFiles);
    way.href = "#/source";
    ways.append(way);
  }
  ways.append(pressable("button secondary", SHELL.retry, retry));
  loading.append(ways);
}

function drawDots() {
  const { play, parts } = page;
  parts.dots.replaceChildren(...Array.from({ length: play.length }, (_, i) => {
    const dot = pressable("sim-dot", "", () => go(i));
    dot.setAttribute("aria-label", SHELL.jump(i + 1, play.describe(i).title));
    return dot;
  }));
}

/* ---------- moving through the steps ---------- */

function go(step, first = false) {
  const { play, parts } = page;
  if (!play || step < 0 || step >= play.length) return;
  page.step = step;
  page.waited = 0;
  page.stage.resetHand(); // every step has its own best view
  play.enter(step, stillness.matches);
  parts.count.textContent = SHELL.step(step + 1, play.length);
  // Lists and graphs stand below the text, but an answer comes before what is said about it.
  const extra = [play.extra(step)].filter(Boolean);
  const leads = play.leads?.(step) ?? false;
  parts.lead.replaceChildren(...(leads ? extra : []));
  parts.extra.replaceChildren(...(leads ? [] : extra));
  refresh();
  if (!first) parts.body.scrollTop = 0;
  parts.previous.setAttribute("aria-disabled", String(step === 0));
  const last = step === play.length - 1;
  parts.next.textContent = last ? play.end?.text ?? SHELL.again : SHELL.next;
  if (last) {
    setPlaying(false);
    page.armed = performance.now() + ARM_MS;
  }
  [...parts.dots.children].forEach((dot, i) => {
    dot.classList.toggle("done", i < step);
    if (i === step) dot.setAttribute("aria-current", "step");
    else dot.removeAttribute("aria-current");
  });
}

function forward() {
  const { play, step } = page;
  if (!play || performance.now() < page.armed) return;
  if (step < play.length - 1) go(step + 1);
  else if (play.end) play.end.run();
  else go(0);
}

/** Bring the text up to date; unchanged text is left alone so that it is not read out again. */
function refresh() {
  const { play, parts, step } = page;
  if (!play) return;
  const { title, lines } = play.describe(step);
  if (parts.title.textContent !== title) parts.title.textContent = title;
  const text = lines.join("\n");
  if (parts.lines.dataset.text !== text) {
    parts.lines.dataset.text = text;
    parts.lines.replaceChildren(...lines.map((line) => element("p", "", line)));
  }
  play.renew();
}

function setPlaying(on) {
  page.playing = on;
  page.waited = 0;
  const { auto, clock } = page.parts;
  if (!auto) return;
  auto.textContent = on ? SHELL.pause : SHELL.play;
  auto.setAttribute("aria-pressed", String(on));
  clock.style.transform = "scaleX(0)";
}

function tick(dt, time) {
  const { play, parts, stage, root } = page;
  play.update(dt, time);
  const settled = play.settled && stage.calm > 0.4;
  if (root.dataset.settled !== String(settled)) root.dataset.settled = String(settled);
  parts.reset.hidden = !stage.moved;
  page.turned ||= stage.moved || page.step > 2;
  const held = play.busy ? page.step : -1;
  if (held < 0 && page.held === page.step) page.putBack = true;
  page.held = held;
  const lost = held >= 0 && !page.putBack; // how do I get back from here?
  if (lost || !page.turned) parts.hint.textContent = lost ? SHELL.putBack : page.hint;
  parts.hint.classList.toggle("off", !lost && (page.turned || held >= 0));
  parts.hint.classList.toggle("needed", lost);
  // Time stands still while something moves and while the reader looks closer at something.
  if (!page.playing || !play.settled || play.busy || document.querySelector("dialog[open]")) return;
  page.waited += dt;
  const needed = Math.min(20, 3 + parts.lines.textContent.length / READING);
  parts.clock.style.transform = `scaleX(${Math.min(page.waited / needed, 1)})`;
  if (page.waited >= needed) go(page.step + 1);
}
