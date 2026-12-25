// What the simulation screens say and calculate, for tests/test_screen.py. Node runs the very
// modules the browser loads, with a stand-in for the page and without the pictures.
//   node screen.mjs <address of aibw_rag/web/>   stdin: [job, ...]   stdout: [result, ...]
import { register } from "node:module";
import { argv, stdin, stdout } from "node:process";
import { json } from "node:stream/consumers";

const WEB = argv[2];
register(`data:text/javascript,${encodeURIComponent(`
  const WEB = ${JSON.stringify(WEB)};
  export const resolve = (name, context, next) =>
    next(name.startsWith("/assets/") ? WEB + name.slice("/assets/".length) : name, context);
  export const load = (url, context, next) =>
    next(url, url.startsWith(WEB) ? { ...context, format: "module" } : context);
`)}`);

/** As much of an HTML element as the panels use. */
class Element {
  constructor(tag) {
    Object.assign(this, { tag, className: "", hidden: false, children: [], attributes: {}, style: {}, dataset: {}, pressed: {} });
    this.classList = { add() {}, remove() {}, toggle() {} };
  }

  set textContent(text) {
    this.children = [String(text)];
  }

  get textContent() {
    return this.children.map((child) => (typeof child === "string" ? child : child.textContent)).join("");
  }

  append(...nodes) {
    this.children.push(...nodes);
  }

  replaceChildren(...nodes) {
    this.children = nodes;
  }

  setAttribute(name, value) {
    this.attributes[name] = value;
  }

  removeAttribute(name) {
    delete this.attributes[name];
  }

  addEventListener(kind, run) {
    this.pressed[kind] = run;
  }

  /** The texts a reader sees, one for every element that has any. */
  get seen() {
    if (this.hidden) return [];
    return this.children.flatMap((child) => (typeof child === "string" ? [child] : child.seen)).filter(Boolean);
  }
}

globalThis.window = { matchMedia: () => ({ matches: false, addEventListener() {} }) };
globalThis.document = { createElement: (tag) => new Element(tag), activeElement: null };

const load = (name) => import(new URL(`sim/${name}.js`, WEB));
const text = await load("text");
const [{ SearchScene }, { SearchStory }] = [await load("search"), await load("search-story")];
const learn = await load("learn");
const { LearnStory } = await load("learn-story");
const [{ SettingsScene }, { SettingsStory }] = [await load("settings"), await load("settings-story")];

/** The scene itself, only that nothing is built to be drawn. */
const bare = (Scene, view) => new (class extends Scene { build() {} })(null, view, { refresh() {} });

const told = (story, length) => Array.from({ length }, (_, step) => {
  const panel = story.extra(step);
  return { ...story.describe(step), panel: panel ? panel.seen : [] };
});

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
  search({ view, picture = true }) {
    const scene = bare(SearchScene, view);
    return { steps: told(new SearchStory(view, view.source, scene, picture), scene.length), best: scene.best, colors: scene.colors };
  },
  learn({ view, picture = true, map = 1, pairs = [] }) {
    const scene = Object.assign(bare(learn.LearnScene, view), { step: 0, clock: 0, corrected: false, passage: 0, mapAt: map });
    const story = new LearnStory(view, scene, picture);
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
  settings({ view, picture = true, question }) {
    const scene = bare(SettingsScene, view);
    const { opening } = scene;
    scene.question = question ?? opening;
    return { steps: told(new SettingsStory(view, scene, picture), scene.length), opening };
  },
};

const results = (await json(stdin)).map(({ job, ...given }) => JOBS[job](given));
stdout.write(JSON.stringify(results).replaceAll(JOINER, ""));
