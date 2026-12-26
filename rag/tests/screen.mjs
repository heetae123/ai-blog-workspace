// What the simulation screens say, calculate and draw, and how they are used, for
// tests/test_screen.py. Node runs the very modules the browser loads, with stand-ins for the page
// and for the graphics card. The scenes are built as in the browser, down to every block, wire and
// letter; only nothing turns them into a picture.
//   node screen.mjs <address of aibw_rag/web/>   stdin: [job, ...]   stdout: [result, ...]
import { register } from "node:module";
import { argv, stdin, stdout } from "node:process";
import { json } from "node:stream/consumers";

const WEB = argv[2];
register(`data:text/javascript,${encodeURIComponent(`
  export const load = (url, context, next) =>
    next(url, url.startsWith(${JSON.stringify(WEB)}) ? { ...context, format: "module" } : context);
`)}`);

const [WIDE, HIGH] = [900, 640]; // the picture

/** As much of an HTML element as the pages use. */
class Element {
  constructor(tag) {
    Object.assign(this, { tag, className: "", hidden: false, parent: null, children: [], attributes: {}, style: {}, dataset: {}, heard: {} });
    Object.assign(this, { clientWidth: WIDE, clientHeight: HIGH, offsetWidth: 40, offsetHeight: 20 });
    const names = () => new Set(this.className.split(" ").filter(Boolean));
    const change = (name, on) => {
      const now = names();
      now[on ? "add" : "delete"](name);
      this.className = [...now].join(" ");
    };
    this.classList = {
      add: (name) => change(name, true),
      remove: (name) => change(name, false),
      toggle: (name, on = !names().has(name)) => change(name, on),
      contains: (name) => names().has(name),
    };
  }

  set textContent(text) {
    this.children = [String(text)];
  }

  get textContent() {
    return this.children.map((child) => (typeof child === "string" ? child : child.textContent)).join("");
  }

  append(...nodes) {
    for (const node of nodes) {
      if (node instanceof Element) {
        node.remove();
        node.parent = this;
      }
      this.children.push(node);
    }
  }

  prepend(...nodes) {
    this.append(...nodes, ...this.children);
  }

  replaceChildren(...nodes) {
    this.children = [];
    this.append(...nodes);
  }

  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter((child) => child !== this);
    this.parent = null;
  }

  setAttribute(name, value) {
    this.attributes[name] = value;
  }

  removeAttribute(name) {
    delete this.attributes[name];
  }

  addEventListener(kind, run, { signal } = {}) {
    (this.heard[kind] ??= []).push(run);
    signal?.addEventListener("abort", () => this.heard[kind].splice(this.heard[kind].indexOf(run), 1));
  }

  removeEventListener() {}

  /** Something happens to it: it is pressed, say. */
  fire(kind, event = {}) {
    for (const run of this.heard[kind] ?? []) run({ target: this, preventDefault() {}, ...event });
  }

  focus() {
    document.activeElement = this;
  }

  getBoundingClientRect() {
    return { left: 0, top: 0, width: this.clientWidth, height: this.clientHeight };
  }

  scrollIntoView() {}

  setPointerCapture() {}

  /** This element and all in it, except what is hidden. */
  *within() {
    if (this.hidden) return;
    yield this;
    for (const child of this.children) if (child instanceof Element) yield* child.within();
  }

  /** The texts a reader sees, one for every element that has any. */
  get seen() {
    if (this.hidden) return [];
    return this.children.flatMap((child) => (typeof child === "string" ? [child] : child.seen)).filter(Boolean);
  }

  /** How long every bar is, in percent of the longest there can be. */
  get bars() {
    const { width, height } = this.style;
    const own = [width, height].filter((one) => one?.endsWith("%")).map(parseFloat);
    return [...own, ...this.children.flatMap((child) => (typeof child === "string" ? [] : child.bars))];
  }
}

/** A canvas that remembers what is written on it and where. A letter is as wide as it is high; a
 * space and whatever is not Hangul take half of that. */
class Canvas extends Element {
  constructor() {
    super("canvas");
    const size = () => Number(/(\d+)px/.exec(this.pen.font)[1]);
    this.written = [];
    this.pen = new Proxy({
      font: "10px",
      measureText: (text) => ({ width: size() * wide(text) }),
      fillText: (text, x, y) => this.written.push({ text, x, y, size: size() }),
      createRadialGradient: () => ({ addColorStop() {} }),
    }, { get: (pen, name) => (name in pen ? pen[name] : () => {}) });
  }

  getContext(kind) {
    return kind === "2d" ? this.pen : (this.card ??= graphicsCard());
  }
}

const wide = (text) => [...text].reduce((sum, letter) => sum + (/[가-힣]/.test(letter) ? 1 : 0.5), 0);

/** A graphics card that takes everything and draws nothing. Its constants are their own names. */
function graphicsCard() {
  const says = {
    getContextAttributes: () => ({}),
    getExtension: () => null,
    getShaderPrecisionFormat: () => ({ precision: 23 }),
    getParameter: (what) => (what.endsWith("VERSION") ? "WebGL 2.0" : /BOX|VIEWPORT/.test(what) ? [0, 0, WIDE, HIGH] : 16),
    getProgramParameter: (_, what) => (what.startsWith("ACTIVE") ? 0 : true),
    getShaderParameter: () => true,
    getShaderInfoLog: () => "",
    getProgramInfoLog: () => "",
    checkFramebufferStatus: () => "FRAMEBUFFER_COMPLETE",
    isContextLost: () => false,
  };
  return new Proxy(says, { get: (_, name) => says[name] ?? (/^[A-Z]/.test(name) ? name : () => ({})) });
}

globalThis.window = { matchMedia: () => ({ matches: false, addEventListener() {} }), devicePixelRatio: 1 };
globalThis.document = Object.assign(new Element("document"), {
  createElement: (tag) => (tag === "canvas" ? new Canvas() : new Element(tag)),
  createElementNS: (_, tag) => document.createElement(tag),
  querySelector: () => null, // no dialog is open
  activeElement: null,
});
globalThis.ResizeObserver = class {
  observe() {}
  disconnect() {}
};
console.log = console.error; // the results are written to where it would write

// Time passes only when a test wants it to.
let clock = 0; // milliseconds
const pictures = new Map(); // what is to be called for the next picture
Object.defineProperty(globalThis, "performance", { value: { now: () => clock } });
globalThis.requestAnimationFrame = (draw) => pictures.set(draw, draw) && draw;
globalThis.cancelAnimationFrame = (draw) => pictures.delete(draw);
function pass(seconds) {
  for (const end = clock + seconds * 1000; clock < end;) {
    clock += 50;
    const due = [...pictures.values()];
    pictures.clear();
    for (const draw of due) draw(clock);
  }
}

const load = (name) => import(new URL(`sim/${name}.js`, WEB));
const text = await load("text");
const { tint } = await load("kit");
const { Stage } = await load("stage");
const searching = await load("search");
const { SearchScene } = searching;
const { SearchStory } = await load("search-story");
const { create: playSearch } = await load("play-search");
const { writingOf } = await load("writing");
const { host: lab } = await load("lab");
const learn = await load("learn");
const { LearnStory } = await load("learn-story");
const setting = await load("settings");
const { SettingsScene } = setting;
const { SettingsStory } = await load("settings-story");

/** The scene without anything to draw: enough for what is said about it. */
const bare = (Scene, view) => new (class extends Scene { build() {} })(null, view, { refresh() {} });

/** A stage of an ordinary size. */
function newStage() {
  const stage = new Stage(new Element("section"), false);
  Object.assign(stage, { width: WIDE, height: HIGH });
  stage.camera.aspect = WIDE / HIGH;
  stage.camera.updateProjectionMatrix();
  return stage;
}

/** The scene as it is in the browser; `at(step)` goes there and lets everything arrive. */
function whole(Scene, view, ...more) {
  const scene = new Scene(newStage(), view, { refresh() {} }, ...more);
  const at = (step) => {
    scene.enter(step, true);
    for (let i = 0; i < 3; i += 1) scene.update(10, 0);
    return scene;
  };
  return { scene, at };
}

const told = (story, length) => Array.from({ length }, (_, step) => {
  const panel = story.extra(step);
  const signs = panel ? [...panel.within()].filter(({ classList }) => classList.contains("key")) : [];
  return {
    ...story.describe(step),
    panel: panel ? panel.seen : [],
    bars: panel ? panel.bars : [],
    signs: signs.map(({ className, parent }) => [className.replace("key ", ""), parent.textContent]),
  };
});

const hex = (color) => `#${color.getHexString()}`;

/** The letters of a sheet that lie under a stroke of the highlighter. */
function under({ geometry, userData }, { x, y, wide: long, tall }) {
  const { width, height } = geometry.parameters;
  const { width: across, height: down, written } = userData.front.map.image;
  const [left, right] = [x, x + long].map((at) => (at / width + 0.5) * across);
  const [top, bottom] = [y + tall / 2, y - tall / 2].map((at) => (0.5 - at / height) * down);
  let found = "";
  written.forEach((line, i) => {
    if (line.y < top || line.y > bottom || line.text === written[i - 1]?.text) return; // most are written twice
    let at = line.x;
    for (const letter of line.text) {
      const next = at + line.size * wide(letter);
      if ((at + next) / 2 > left && (at + next) / 2 < right) found += letter;
      at = next;
    }
  });
  return found;
}
const strokes = (paper, list) => list.strokes.map((one) => [under(paper, one), one.color]);
const tag = ({ shown, node }) => (shown ? node.textContent : null);

const JOINER = "\u2060"; // keeps a line from being broken there; nobody sees it

const JOBS = {
  joined({ texts }) {
    return texts.map((one) => text.glued(one).replaceAll(JOINER, "|"));
  },
  words({ particles, points, percent }) {
    return {
      particles: particles.map(([word, pair]) => word + text.particle(word, pair)),
      points: points.map(text.points),
      percent: percent.map(text.percent),
    };
  },
  search({ view, picture = true, lab: inLab = true }) {
    const scene = bare(SearchScene, view);
    const { colors, best } = scene;
    return { steps: told(new SearchStory(view, view.source, scene, picture, inLab), scene.length), best, colors, tints: colors.map((color) => tint(color)) };
  },
  /** How the page opens the first scene: what it asks the server for, and what it says about that. */
  async play({ views, query = "" }) {
    const asked = [];
    const host = { ...lab, search: async (one) => views[asked.push(one) - 1] };
    const play = await playSearch({ stage: newStage(), refresh() {}, options: { host, query } });
    return { asked, note: play.tools.children.at(-1).textContent, steps: play.length, first: play.describe(0).lines };
  },
  learn({ view, picture = true, map = 1, pairs = [], lab: inLab = true }) {
    const scene = Object.assign(bare(learn.LearnScene, view), { step: 0, clock: 0, corrected: false, passage: 0, mapAt: map });
    const story = new LearnStory(view, scene, picture, inLab);
    const { history, first, problems } = view;
    const last = history.at(-1);
    const guess = (net, shown) => learn.ranked(learn.think(net, shown).chances)[0].word;
    const likeness = learn.likenesses(last.a);
    return {
      steps: told(story, scene.length),
      right: history.map((net) => problems.filter(([one, other]) => scene.isKnown([one, other], guess(net, [one, other]))).length),
      chances: [0, 1, history.length - 1].map((moment) => learn.think(history[moment], first.shown).chances),
      nearest: likeness.map((_, w) => learn.mostAlike(likeness, w)),
      asked: pairs.map((pair) => {
        scene.pair = pair;
        return story.extra(learn.STEP.ask).seen;
      }),
    };
  },
  settings({ view, picture = true, question, lab: inLab = true }) {
    const scene = bare(SettingsScene, view);
    const { opening } = scene;
    scene.question = question ?? opening;
    return { steps: told(new SettingsStory(view, scene, picture, inLab), scene.length), opening };
  },
  /** The last step of the first scene while an AI writes: what stands on the stage after each of
   * the `answers`, which are what the workspace is told one after another. */
  writing({ view, answers }) {
    const known = (answer) => writingOf(answer, view.pieces, searching.bestOf(view.pieces));
    const { scene, at } = whole(SearchScene, view, known(answers[0]));
    at(searching.STEP.answer);
    const letter = () => {
      const { written } = scene.letter.node.userData.front.map.image;
      const lines = [...written].sort((one, other) => one.y - other.y).map((line) => line.text);
      return lines.filter((line, i) => line !== lines[i - 1]); // most are written twice
    };
    const pieces = (what) => scene.pieces.map(what);
    return answers.map((answer) => {
      scene.wrote(known(answer));
      for (let i = 0; i < 3; i += 1) scene.update(10, 0);
      return {
        letter: scene.letter.node.visible ? letter() : null,
        ai: tag(scene.mindTag),
        light: scene.mind.light.now[0],
        bright: pieces((_, i) => scene.shade.now[i] > 0.9),
        numbers: pieces(({ rank }) => tag(rank)),
        quote: pieces(({ paper, quote }) => (quote.mesh.visible ? strokes(paper, quote) : [])),
        settled: scene.settled,
      };
    });
  },
};

const PICTURES = {
  search(view) {
    const { scene, at } = whole(SearchScene, view);
    const { STEP } = searching;
    const pieces = (what) => scene.pieces.map(what);
    const lines = (kind) => scene.lines.flatMap((line, i) => (line[kind] >= 0 && scene.lineFade.now[i] > 0.1 ? [[line[kind], line.piece]] : []));
    at(STEP.index);
    const cards = lines("card");
    at(STEP.match);
    const match = { lines: lines("word"), marks: pieces(({ paper, marks }) => strokes(paper, marks)), bright: [...scene.shade.now] };
    at(STEP.score);
    const towers = pieces(({ blocks }) => blocks.map(({ mesh, word }) => ({ word, high: mesh.scale.z, color: hex(mesh.material.color) })));
    const scores = pieces(({ score }) => tag(score));
    at(STEP.pick);
    const ranks = pieces(({ rank }) => tag(rank));
    at(STEP.answer);
    const quote = pieces(({ paper, quote: one }) => strokes(paper, one));
    return { cards, ...match, towers, scores, ranks, quote, repeated: pieces(({ paper, repeated }) => strokes(paper, repeated)) };
  },
  learn(view) {
    const { scene, at } = whole(learn.LearnScene, view);
    const { STEP } = learn;
    const moments = {};
    for (const [name, step] of Object.entries(STEP)) {
      at(step);
      const { shown, cell, answer, size, wires } = scene;
      moments[name] = {
        shown: [...shown.light.now],
        cell: [...cell.light.now],
        answer: [...answer.light.now],
        wires: [...size.now],
        strong: Array.from({ length: wires.count }, (_, i) => wires.color.getX(i) > wires.color.getZ(i)), // orange, not blue
        names: scene.answerTags.map(tag),
      };
    }
    const spots = () => scene.spot.map((spot) => spot.toArray());
    const links = () => scene.spot.map((_, w) => [[scene.links.from, w], [scene.links.to, w]].map(([ends, i]) => {
      const far = scene.spot.map(({ x, y, z }) => Math.hypot(ends.getX(i) - x, ends.getY(i) - y, ends.getZ(i) - z));
      return far.indexOf(Math.min(...far));
    }));
    const maps = [0, 1].map((when) => {
      at(STEP.map);
      scene.showMap(when);
      for (let i = 0; i < 9; i += 1) scene.update(10, 0);
      return { spots: spots(), links: links(), seen: [...scene.linkFade.now].slice(0, scene.spot.length) };
    });
    return { moments, maps };
  },
  settings(view) {
    const { scene, at } = whole(SettingsScene, view);
    const { STEP } = setting;
    const lamps = () => scene.lamps.map(({ colors, light, ranks }) => colors.map((color, q) => ({ color: hex(color), light: light.now[q], rank: tag(ranks[q]) })));
    const raised = view.questions.map((_, q) => {
      at(STEP.ask);
      scene.choose(q);
      for (let i = 0; i < 3; i += 1) scene.update(10, 0);
      return scene.raised.map(({ paper, quoted }, t) => ({
        written: paper.userData.front.map.image.written.map(({ text: line }) => line),
        quoted: strokes(paper, quoted).map(([letters]) => letters),
        verdict: tag(scene.verdicts[t]),
      }));
    });
    at(STEP.exam);
    const exam = lamps();
    at(STEP.methods);
    const methods = lamps();
    at(STEP.read);
    return { raised, exam, methods, sheets: scene.stacks.map(({ paper }) => paper.count) };
  },
};
JOBS.picture = ({ scene, view }) => PICTURES[scene](view);

let drawn = null; // the stage that made the last picture
const { draw: drawStage } = Stage.prototype;
Stage.prototype.draw = function draw(dt) {
  drawn = this;
  drawStage.call(this, dt);
};

/** The page itself, as a reader uses it: `acts` are the names of what is done, with what it is done
 * to. The result is what there is to see after each of them, and `most`, the largest number of
 * scenes that stood on the stage together so far. `answers`: what the server says to every
 * address, for the first scene to every question. In the workspace an AI writes the answer: the act
 * "tell" is what comes in about it. */
async function visit({ acts, answers, workspace = false }, number) {
  const page = await import(new URL(`sim/sim.js?visit=${number}`, WEB));
  const root = new Element("main");
  const seen = () => [...root.within()];
  const every = (name) => seen().filter(({ classList }) => classList.contains(name));
  const first = (name) => every(name)[0];
  const words = (name) => first(name)?.textContent ?? null;
  const broken = [];
  let offline = false;
  let most = 0;
  globalThis.fetch = async (path, { body }) => {
    if (offline) throw new TypeError("no connection");
    const answer = body ? answers[path][JSON.parse(body).query ?? ""] : answers[path];
    return { ok: !answer.error, json: async () => answer };
  };
  const until = async (ready) => {
    for (let i = 0; i < 2000 && !ready(); i += 1) {
      await new Promise((resolve) => setTimeout(resolve));
      pass(0.05);
      most = Math.max(most, drawn.scene.children.filter(({ visible }) => visible).length);
    }
  };
  const ready = () => !first("sim-wait") && words("sim-question")?.includes(text.SEARCH.asking) !== true;
  const listening = new Set();
  const asked = [];
  let news = null;
  let gone = 0; // how often the reader went back to the answer
  const host = !workspace ? lab : {
    ...lab,
    lab: false,
    link: (scene) => `/ask/how/${scene}`,
    writing: () => ({
      get now() {
        return news;
      },
      listen: (run) => listening.add(run) && (() => listening.delete(run)),
    }),
    end: { text: "답으로", run: () => void (gone += 1) },
  };
  const act = {
    open(scene, query = null) {
      const about = { source: "example", revision: "1", broken: (file) => broken.push(file), asked: (one) => asked.push(one) };
      page.open(root, { host, scene, query, ...about });
    },
    tell(answer) {
      news = answer;
      for (const run of listening) run();
    },
    leave: () => page.leave(),
    /** Open it and leave as soon as something of it stands on the stage. */
    glance(scene, query) {
      act.open(scene, query);
      return until(() => first("sim-tags"));
    },
    /** Press the button with this text on it, or the first one that begins with it. */
    press(name) {
      const buttons = seen().filter(({ tag: kind }) => kind === "button");
      (buttons.find(({ textContent }) => textContent === name) ?? buttons.find(({ textContent }) => textContent.startsWith(name))).fire("click");
    },
    step: (n) => every("sim-dot")[n - 1].fire("click"),
    choose: (id, value) => Object.assign(seen().find((node) => node.id === id), { value: String(value) }).fire("change"),
    slide: (value) => Object.assign(first("sim-slider"), { value: String(value) }).fire("input"),
    ask(query) {
      seen().find(({ id }) => id === "sim-query").value = query;
      first("sim-question").fire("submit");
    },
    /** Press the picture, where nothing is but the desk. */
    tap() {
      for (const kind of ["pointerdown", "pointerup"]) first("sim-canvas").fire(kind, { pointerId: 1, clientX: 5, clientY: HIGH - 5, button: 0 });
    },
    lose: () => first("sim-canvas").fire("webglcontextlost"),
    connect: (on) => void (offline = !on),
    wait: (seconds) => pass(seconds),
  };
  const looks = [];
  for (const [name, ...given] of acts) {
    await act[name](...given);
    if (name !== "glance") await until(ready);
    pass(0.1);
    const hint = first("sim-hint");
    looks.push({
      count: words("sim-count"),
      lines: first("sim-lines")?.seen ?? [],
      panel: [...(first("sim-lead")?.seen ?? []), ...(first("sim-extra")?.seen ?? [])],
      trouble: words("sim-problem-line"),
      ways: first("sim-ways")?.seen ?? [],
      note: words("sim-note"),
      hint: hint && !hint.classList.contains("off") ? hint.textContent : null,
      pressed: seen().filter(({ attributes }) => attributes["aria-pressed"] === "true").map((node) => node.textContent),
      names: every("sim-tag").filter(({ classList }) => !classList.contains("off")).map((node) => ({
        text: node.textContent, button: node.classList.contains("pick"), across: parseFloat(node.style.transform.slice("translate(".length)) / WIDE,
      })),
      values: Object.fromEntries(seen().filter(({ id }) => id).map(({ id, value }) => [id, value])),
      focus: document.activeElement?.className ?? null,
      busy: seen().some(({ attributes }) => attributes["aria-busy"] === "true"),
      links: seen().filter(({ tag: kind }) => kind === "a").map(({ href }) => href),
      buttons: seen().filter(({ tag: kind }) => kind === "button").map((node) => node.textContent).filter(Boolean),
      broken: [...broken],
      asked: [...asked],
      gone,
      left: { nodes: root.children.length, listening: listening.size, pictures: pictures.size, keys: document.heard.keydown?.length ?? 0 },
      most,
    });
  }
  page.close();
  root.hidden = true;
  return looks;
}
let visits = 0;
let last = Promise.resolve();
JOBS.visit = (given) => (last = last.then(() => visit(given, (visits += 1)))); // there is only one clock

const results = await Promise.all((await json(stdin)).map(({ job, ...given }) => JOBS[job](given)));
stdout.write(JSON.stringify(results).replaceAll(JOINER, ""));
