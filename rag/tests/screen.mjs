// What the simulation screens say, calculate and draw, for tests/test_screen.py. Node runs the very
// modules the browser loads, with a stand-in for the page. The scenes are built as in the browser,
// down to every block, wire and letter; only nothing turns them into a picture.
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
    Object.assign(this, { clientWidth: 0, clientHeight: 0, offsetWidth: 40, offsetHeight: 20 });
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

  getContext() {
    return this.pen;
  }
}
const wide = (text) => [...text].reduce((sum, letter) => sum + (/[가-힣]/.test(letter) ? 1 : 0.5), 0);

globalThis.window = { matchMedia: () => ({ matches: false, addEventListener() {} }) };
globalThis.document = { createElement: (tag) => (tag === "canvas" ? new Canvas() : new Element(tag)), activeElement: null };

const load = (name) => import(new URL(`sim/${name}.js`, WEB));
const text = await load("text");
const { tint } = await load("kit");
const { Stage } = await load("stage");
const searching = await load("search");
const { SearchScene } = searching;
const { SearchStory } = await load("search-story");
const { create: playSearch } = await load("play-search");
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
  Object.assign(stage, { width: 900, height: 640 });
  stage.camera.aspect = 900 / 640;
  stage.camera.updateProjectionMatrix();
  return stage;
}

/** The scene as it is in the browser; `at(step)` goes there and lets everything arrive. */
function whole(Scene, view) {
  const scene = new Scene(newStage(), view, { refresh() {} });
  const at = (step) => {
    scene.enter(step, true);
    for (let i = 0; i < 3; i += 1) scene.update(10, 0);
    return scene;
  };
  return { scene, at };
}

const told = (story, length) => Array.from({ length }, (_, step) => {
  const panel = story.extra(step);
  return { ...story.describe(step), panel: panel ? panel.seen : [], bars: panel ? panel.bars : [] };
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
  search({ view, picture = true }) {
    const scene = bare(SearchScene, view);
    const { colors, best } = scene;
    return { steps: told(new SearchStory(view, view.source, scene, picture), scene.length), best, colors, tints: colors.map((color) => tint(color)) };
  },
  /** How the page opens the first scene: what it asks the server for, and what it says about that. */
  async play({ views, query = "" }) {
    const asked = [];
    const api = async (method, path, body) => views[asked.push(body.query) - 1];
    const play = await playSearch({ stage: newStage(), api, refresh() {}, options: { query } });
    return { asked, note: play.tools.children.at(-1).textContent, steps: play.length, first: play.describe(0).lines };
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

const results = await Promise.all((await json(stdin)).map(({ job, ...given }) => JOBS[job](given)));
stdout.write(JSON.stringify(results).replaceAll(JOINER, ""));
