// The simulation page: the panel with the story at the left, the stage with the picture beside it.
// app.js calls open() for every #/sim/... address and close() when the page is left.
import { canDraw, Stage, stillness } from "/assets/sim/stage.js";
import { element } from "/assets/sim/kit.js";
import { pressable } from "/assets/sim/panel.js";
import { SHELL } from "/assets/sim/text.js";

const PLAYS = { learn: "play-learn.js", search: "play-search.js", settings: "play-settings.js" };
const READING = 11; // letters a second, for turning the pages by itself

const page = {
  root: null,
  stage: null,
  play: null, // the running play: { length, describe, extra, renew, enter, update, settled, dispose }
  key: "", // which play is on, so that coming back does not start it again
  step: 0,
  playing: false,
  waited: 0,
  load: 0,
  failures: 0,
  parts: {},
};

/** The browser remembers a module it could not fetch, so another try needs another address. */
async function load(scene) {
  try {
    return await import(`/assets/sim/${PLAYS[scene]}${page.failures ? `?r=${page.failures}` : ""}`);
  } catch (error) {
    page.failures += 1;
    throw error;
  }
}

export async function open(root, options) {
  if (!page.root) build(root);
  const { parts } = page;
  for (const link of parts.scenes.children) {
    if (link.dataset.scene === options.scene) link.setAttribute("aria-current", "true");
    else link.removeAttribute("aria-current");
  }
  page.stage.start();
  const key = JSON.stringify([options.scene, options.scene === "search" ? [options.query, options.source] : null]);
  if (key === page.key) return;
  await start(options, key);
}

export function close() {
  setPlaying(false);
  page.stage?.stop();
}

async function start(options, key, request = {}) {
  const { parts, stage } = page;
  page.load += 1;
  const mine = page.load;
  page.key = key;
  setPlaying(false);
  end();
  say(options.scene === "settings" ? SHELL.loadingSettings : SHELL.loading);
  try {
    const { create } = await load(options.scene);
    const play = await create({ stage, api, refresh, options, request, restart: (next) => start(options, key, next) });
    await stage.warm();
    if (mine !== page.load) {
      play.dispose();
      return;
    }
    page.play = play;
    stage.play = { update: tick, tap: (ray) => play.tap?.(ray), over: (ray) => play.over?.(ray) };
    parts.loading.hidden = true;
    parts.story.hidden = false;
    parts.footer.hidden = false;
    parts.tools.replaceChildren(...(play.tools ? [play.tools] : []));
    drawDots();
    go(0, true);
  } catch (error) {
    if (mine !== page.load) return;
    page.key = "";
    say(error.said || SHELL.failed, () => start(options, key, request));
    if (!error.said) console.error(error);
  }
}

function end() {
  page.play?.dispose();
  page.play = null;
  page.stage.play = null;
  page.parts.story.hidden = true;
  page.parts.footer.hidden = true;
  page.parts.tools.replaceChildren();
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
    throw Object.assign(new Error("offline"), { said: SHELL.offline });
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || data === null) throw Object.assign(new Error("refused"), { said: data?.error?.message || SHELL.failed });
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
  parts.lines = element("div", "sim-lines");
  const spoken = element("div");
  spoken.setAttribute("aria-live", "polite");
  spoken.append(parts.title, parts.lines);
  parts.extra = element("div", "sim-extra");
  parts.story.append(parts.count, spoken, parts.extra);
  if (!picture) body.append(element("p", "sim-note", SHELL.noPicture));
  body.append(parts.tools, parts.loading, parts.story);

  parts.footer = element("div", "sim-footer");
  parts.dots = element("div", "sim-dots");
  parts.clock = element("span", "sim-clock");
  const row = element("div", "sim-buttons");
  parts.previous = pressable("button secondary", SHELL.previous, () => go(page.step - 1));
  parts.auto = pressable("button secondary", SHELL.play, () => setPlaying(!page.playing));
  parts.next = pressable("button primary", SHELL.next, forward);
  row.append(parts.previous, parts.auto, parts.next);
  parts.footer.append(parts.dots, parts.clock, row);
  panel.append(parts.scenes, body, parts.footer);

  const host = element("section", "sim-stage");
  parts.reset = pressable("button sim-reset", SHELL.reset, () => page.stage.resetHand());
  const touch = window.matchMedia("(pointer: coarse)").matches;
  parts.hint = element("p", "sim-hint", touch ? SHELL.hintTouch : SHELL.hint);
  host.append(parts.hint, parts.reset);
  frame.append(panel, host);
  root.replaceChildren(frame);
  page.stage = new Stage(host, picture);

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

function say(text, retry = null) {
  const { loading } = page.parts;
  loading.hidden = false;
  loading.replaceChildren(element("p", retry ? "sim-problem-line" : "sim-wait", text));
  if (retry) loading.append(pressable("button secondary", SHELL.retry, retry));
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
  play.enter(step, stillness.matches);
  parts.count.textContent = SHELL.step(step + 1, play.length);
  parts.extra.replaceChildren(...[play.extra(step)].filter(Boolean));
  refresh();
  if (!first) parts.body.scrollTop = 0;
  parts.previous.setAttribute("aria-disabled", String(step === 0));
  const last = step === play.length - 1;
  parts.next.textContent = last ? SHELL.again : SHELL.next;
  if (last) setPlaying(false);
  [...parts.dots.children].forEach((dot, i) => {
    dot.classList.toggle("done", i < step);
    if (i === step) dot.setAttribute("aria-current", "step");
    else dot.removeAttribute("aria-current");
  });
}

function forward() {
  if (!page.play) return;
  go(page.step === page.play.length - 1 ? 0 : page.step + 1);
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
  if (stage.moved || page.step > 2) parts.hint.classList.add("off"); // understood, or not wanted
  if (!page.playing || !play.settled) return;
  page.waited += dt;
  const needed = Math.min(20, 3 + parts.lines.textContent.length / READING);
  parts.clock.style.transform = `scaleX(${Math.min(page.waited / needed, 1)})`;
  if (page.waited >= needed) go(page.step + 1);
}
