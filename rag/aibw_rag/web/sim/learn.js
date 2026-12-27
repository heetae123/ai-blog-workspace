// Scene 2: a small neural network learns to fill in a blank. Everything drawn is computed from
// the numbers the server recorded while the network really learned (rag/aibw_rag/sim/learn.py).
import * as THREE from "/assets/vendor/three/three.module.js";
import { clamp, dispose, ease, stillness } from "/assets/sim/stage.js";
import { Bulbs, floor, Glide, halo, HUES, Tags, Wires } from "/assets/sim/kit.js";
import { LEARN, percent } from "/assets/sim/text.js";

const ROW = 1.92; // from shelf to shelf
const SEAT = 1.36; // from bulb to bulb
const INNER = 3.7; // from the middle of the room to the first bulb of a wall
const BULB = 0.95;
const TOP = 3 * ROW;
const GROUND = -TOP - 1.0;
const SOCKET_END = -0.3 * BULB;
const STRONG = "#ff9a3c"; // wires that brighten the next bulb
const WEAK = "#4f9dff"; // wires that dim it
export const EXAGGERATED = 40; // times, for a single correction, which is too small to see
const TRAINING_SECONDS = 16;
const REACH = 0.68; // how far from a bulb a press still counts for it: half way to the next one
const MAP = 4.4; // how far apart the words are drawn on the map
const LOW = -MAP * 1.1;
const LOW_WINDOW = window.matchMedia("(max-height: 610px) and (min-width: 901px)"); // smaller names: sim.css
const WHOLE_NET = { width: 21.6, height: 17 };
const WHOLE_MAP = { width: 12, height: 11.6 };

export const STEP = { meet: 0, problem: 1, signal: 2, guess: 3, correct: 4, train: 5, ask: 6, map: 7, use: 8 };

/** The two formulas of the network: brightness of the middle bulbs, chance of every word. */
export function think({ a, b, out, c }, shown) {
  const cells = b.map((bias, k) => Math.tanh(shown.reduce((sum, w) => sum + a[w][k], 0) / shown.length + bias));
  const sums = out.map((row, w) => row.reduce((sum, weight, k) => sum + weight * cells[k], c[w]));
  const top = Math.max(...sums);
  const parts = sums.map((sum) => Math.exp(sum - top));
  const all = parts.reduce((sum, part) => sum + part, 0);
  return { cells, chances: parts.map((part) => part / all) };
}

export const ranked = (chances) => chances.map((chance, word) => ({ word, chance })).sort((x, y) => y.chance - x.chance);

/** How alike the wires of every two words are, from -1 to 1. */
export function likenesses(rows) {
  const length = rows.map((row) => Math.hypot(...row));
  return rows.map((row, i) => rows.map((other, j) => row.reduce((sum, value, k) => sum + value * other[k], 0) / (length[i] * length[j])));
}

/** The word that is most like word `w`. */
export function mostAlike(likeness, w) {
  const others = likeness[w].map((value, other) => (other === w ? -2 : value));
  return others.indexOf(Math.max(...others));
}

const mix = (from, to, part) => from + (to - from) * part;

export class LearnScene {
  constructor(stage, view, panel) {
    this.stage = stage;
    this.view = view;
    this.panel = panel; // { refresh() } redraws the text beside the stage
    this.last = view.history.length - 1;
    this.step = -1;
    this.clock = 0;
    this.trained = 0; // where the training animation is, 0 to 1
    this.held = false; // the reader holds the training slider
    this.pair = [...view.first.shown];
    this.flashed = 0;
    this.build();
  }

  get length() {
    return Object.keys(STEP).length;
  }

  /* ---------- building ---------- */

  build() {
    const { view, stage } = this;
    const { words, groups, cells } = view;
    this.root = new THREE.Group();
    stage.scene.add(this.root);
    this.net = new THREE.Group();
    this.map = new THREE.Group();
    this.root.add(this.net, this.map);

    // Two walls of shelves like an open book, the middle bulbs behind the opening.
    const seat = words.map(({ group }, w) => words.slice(0, w).filter((other) => other.group === group).length);
    const place = (side, group, out) => [side * (INNER + out * SEAT), ((groups.length - 1) / 2 - group) * ROW, 0.3 + out * SEAT * 0.6];
    this.shownAt = words.map(({ group }, w) => place(-1, group, 3 - seat[w]));
    this.answerAt = words.map(({ group }, w) => place(1, group, seat[w]));
    this.cellAt = Array.from({ length: cells }, (_, k) => [((k % 3) - 1) * 1.7, (1.5 - Math.floor(k / 3)) * 2.6, -3.6]);
    this.place = place;
    this.shown = new Bulbs(this.shownAt, BULB);
    this.cell = new Bulbs(this.cellAt, BULB * 1.1);
    this.answer = new Bulbs(this.answerAt, BULB);
    this.net.add(this.shown.group, this.cell.group, this.answer.group);
    this.#shelves();
    this.#wires();
    this.#tags();
    this.#mapThings();

    this.lamps = [0, 1, 2].map(() => {
      const lamp = new THREE.PointLight("#ffb860", 0, 14, 1.5);
      this.net.add(lamp);
      return lamp;
    });
    this.key = new THREE.DirectionalLight("#dfe8ff", 1.5);
    this.key.castShadow = true;
    this.key.shadow.mapSize.set(2048, 2048);
    this.key.shadow.bias = -0.0006;
    this.key.shadow.normalBias = 0.03;
    Object.assign(this.key.shadow.camera, { left: -13, right: 13, top: 13, bottom: -13, near: 1, far: 45 });
    this.root.add(this.key, new THREE.HemisphereLight("#8fa8d8", "#1b2338", 0.8));
    this.netShown = new Glide(1, 1);
    this.mapShown = new Glide(1, 0);
  }

  #shelves() {
    const metal = new THREE.MeshStandardMaterial({ color: "#8793ad", roughness: 0.34, metalness: 0.8, envMapIntensity: 1.5 });
    const wood = new THREE.MeshStandardMaterial({ color: "#7a5a3c", roughness: 0.55, metalness: 0.05, envMapIntensity: 1.2 });
    const add = (geometry, material, [x, y, z], turned = 0) => {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.set(x, y, z);
      mesh.rotation.y = turned;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.net.add(mesh);
    };
    /** Boards from one end to the other at every height, held by a post at each end. */
    const rack = ([x1, , z1], [x2, , z2], heights) => {
      const turned = -Math.atan2(z2 - z1, x2 - x1);
      const length = Math.hypot(x2 - x1, z2 - z1) + 1.3;
      const [dx, dz] = [Math.cos(turned) * (length / 2), -Math.sin(turned) * (length / 2)];
      const [x, z] = [(x1 + x2) / 2, (z1 + z2) / 2];
      const board = new THREE.BoxGeometry(length, 0.08, 0.66);
      for (const y of heights) add(board, wood, [x, y - 0.1, z], turned);
      const top = Math.max(...heights) + 1.3;
      const post = new THREE.CylinderGeometry(0.055, 0.055, top - GROUND, 14);
      const foot = new THREE.CylinderGeometry(0.2, 0.24, 0.1, 24);
      for (const side of [-1, 1]) {
        add(post, metal, [x + side * dx, (top + GROUND) / 2, z + side * dz]);
        add(foot, metal, [x + side * dx, GROUND + 0.05, z + side * dz]);
      }
    };
    const heights = this.view.groups.map((_, g) => this.place(1, g, 0)[1]);
    rack(this.place(-1, 0, 3), this.place(-1, 0, 0), heights);
    rack(this.place(1, 0, 0), this.place(1, 0, 3), heights);
    rack(this.cellAt[0], this.cellAt[2], [0, 3, 6, 9].map((k) => this.cellAt[k][1]));
    this.net.add(floor(44, GROUND));
  }

  #wires() {
    const { words, cells } = this.view;
    this.half = words.length * cells; // the first half goes in, the second comes out
    this.wires = new Wires(this.half * 2);
    this.size = new Glide(this.half * 2, 0);
    this.fade = new Glide(this.half * 2, 0);
    const under = ([x, y, z]) => [x, y + SOCKET_END, z];
    words.forEach((_, w) => {
      for (let k = 0; k < cells; k += 1) {
        this.wires.lay(this.wireIn(w, k), under(this.shownAt[w]), under(this.cellAt[k]), [0, -0.3, -0.4]);
        this.wires.lay(this.wireOut(w, k), under(this.cellAt[k]), under(this.answerAt[w]), [0, -0.3, -0.4]);
      }
    });
    this.net.add(this.wires.mesh);
  }

  wireIn(word, cell) {
    return word * this.view.cells + cell;
  }

  wireOut(word, cell) {
    return this.half + word * this.view.cells + cell;
  }

  #tags() {
    const { words } = this.view;
    this.tags = new Tags(this.stage);
    const below = ([x, y, z]) => [x, y - 0.4, z + 0.42];
    this.shownTags = words.map(({ text }, w) => {
      const tag = this.tags.add(text, "word", below(this.shownAt[w]), { tag: "button" });
      tag.node.addEventListener("click", () => this.pick(w));
      return tag;
    });
    this.answerTags = words.map(({ text }, w) => this.tags.add(text, "word", below(this.answerAt[w])));
    const middle = INNER + 1.5 * SEAT;
    this.captions = [
      this.tags.add(LEARN.captionShown, "caption", [-middle, TOP + 1.75, 1.5]),
      this.tags.add(LEARN.captionCells, "caption", [0, 1.5 * 2.6 + 1.75, -3.6]),
      this.tags.add(LEARN.captionAnswer, "caption", [middle, TOP + 1.75, 1.5]),
    ];
  }

  #mapThings() {
    const { words, history } = this.view;
    const count = words.length;
    this.ball = new THREE.InstancedMesh(
      new THREE.SphereGeometry(0.17, 28, 20),
      new THREE.MeshPhysicalMaterial({ roughness: 0.25, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.15 }),
      count,
    );
    const color = new THREE.Color();
    words.forEach(({ group }, w) => this.ball.setColorAt(w, color.set(HUES[group])));
    this.ballGlow = halo(words.map(() => [0, 0, 0]), 1.5);
    this.ball.castShadow = true;
    // Every word with the one that is most like it, and how much: before the training, after it.
    this.pairs = [history[0], history[this.last]].map(({ a }) => {
      const likeness = likenesses(a);
      return words.map((_, w) => [mostAlike(likeness, w), Math.max(...likeness[w].filter((_, other) => other !== w))]);
    });
    this.links = new Wires(count * 2 + 2, { segments: 8, sides: 6 }); // neighbours, plumb lines, the question
    this.linkFade = new Glide(count * 2 + 2, 0);
    const grid = new THREE.GridHelper(MAP * 2.4, 12, "#7f93bf", "#46587f");
    grid.position.y = LOW + 0.01;
    grid.material.transparent = true;
    grid.material.opacity = 0.45;
    this.map.add(this.ball, this.ballGlow, this.links.mesh, grid, floor(MAP * 6, LOW));
    this.mapTags = words.map(({ text }) => this.tags.add(text, "point", [0, 0, 0], { loose: true }));
    this.spot = words.map(() => new THREE.Vector3());
    this.mapAt = 1; // 0 before the training, 1 after it
    this.mapNow = 0;
    this.passage = 0;
  }

  /* ---------- the numbers ---------- */

  netAt(moment) {
    return this.view.history[clamp(moment, 0, this.last)];
  }

  /** Weight of wire `i` at a (fractional) moment of the training. */
  weight(i, moment) {
    const low = Math.floor(clamp(moment, 0, this.last));
    const high = Math.min(low + 1, this.last);
    const { cells } = this.view;
    const word = Math.floor((i % this.half) / cells);
    const cell = i % cells;
    const side = i < this.half ? "a" : "out";
    return mix(this.view.history[low][side][word][cell], this.view.history[high][side][word][cell], moment - low);
  }

  get moment() {
    return this.trained * this.last;
  }

  /** What the network says about the problem on the stage, at the moment the step is about. */
  get thought() {
    const { step } = this;
    if (step === STEP.train) return think(this.netAt(Math.floor(this.moment)), this.practised.slice(0, 2));
    if (step >= STEP.ask) return think(this.netAt(this.last), this.pair);
    return think(this.netAt(step === STEP.correct && this.corrected ? 1 : 0), this.view.first.shown);
  }

  isKnown(shown, word) {
    const wanted = [...shown, word].sort((x, y) => x - y).join();
    return this.view.known.some((one) => one.join() === wanted);
  }

  /* ---------- steps ---------- */

  /** Is the picture too small for the names of everything? */
  get small() {
    const unit = Math.min(this.stage.width / WHOLE_NET.width, this.stage.height / WHOLE_NET.height);
    return unit < (LOW_WINDOW.matches ? 28 : 32); // pixels
  }

  enter(step, snap) {
    const same = step === this.step;
    this.step = step;
    this.clock = 0;
    this.corrected = false;
    this.practised = this.view.problems[0];
    if (step === STEP.train && !same) [this.trained, this.held] = [0, false];
    if (step === STEP.map && !same) this.mapAt = 1;
    if (step === STEP.map && !same) this.mapNow = 0;
    if (step === STEP.use) this.passage = 0;
    if (step === STEP.use) this.mapAt = 1;
    if (!same && step !== STEP.ask) this.pair = [...this.view.first.shown];
    if (stillness.matches || snap) this.finish();
    this.netShown.aim(() => (step >= STEP.map ? 0 : 1));
    this.mapShown.aim(() => (step >= STEP.map ? 1 : 0));
    const whole = { target: [0, 0.1, 0], ...WHOLE_NET };
    const word = { target: [0, -0.5, 0], ...WHOLE_MAP };
    // On a phone there is only room for the wall a step is about.
    const wall = (x) => (this.stage.width < 520 ? { target: [x, 0.2, 0], width: 13, height: 15.4 } : whole);
    const views = {
      [STEP.meet]: { ...whole, azimuth: -13, elevation: 9 },
      [STEP.problem]: { ...wall(-3.7), azimuth: 14, elevation: 6 },
      [STEP.signal]: { ...whole, target: [0, 0, 0], height: 17.8, azimuth: -17, elevation: 12 },
      [STEP.guess]: { ...wall(2.2), azimuth: -14, elevation: 6 },
      [STEP.correct]: { ...whole, azimuth: 8, elevation: 12 },
      [STEP.train]: { ...whole, azimuth: 0, elevation: 10 },
      [STEP.ask]: { ...whole, azimuth: -8, elevation: 7 },
      [STEP.map]: { ...word, azimuth: 24, elevation: 16 },
      [STEP.use]: { ...word, azimuth: 40, elevation: 16 },
    };
    this.stage.look(views[step], snap);
    // Over the map the light comes straight from above: a shadow shows where a word stands.
    this.key.position.set(...(step >= STEP.map ? [0.5, 18, 0.5] : [5, 14, 10]));
    if (snap) this.update(10, this.stage.time);
  }

  /** Jump to how the step looks once everything has moved. */
  finish() {
    this.clock = 60;
    if (this.step === STEP.train) this.trained = 1;
    if (this.step === STEP.map) this.mapNow = this.mapAt;
  }

  hold(value) {
    this.held = true;
    this.trained = value;
    this.panel.refresh();
  }

  replay() {
    this.held = false;
    this.trained = 0;
    this.panel.refresh();
  }

  /** The reader makes a problem of two words. */
  pick(word) {
    if (this.step !== STEP.ask) return;
    if (this.pair.includes(word)) this.pair = this.pair.filter((other) => other !== word);
    else this.pair = [...this.pair, word].slice(-2);
    this.panel.refresh();
  }

  ask(pair) {
    this.pair = [...pair];
    this.panel.refresh();
  }

  tap(ray) {
    const word = this.#pointed(ray);
    if (word >= 0) this.pick(word);
  }

  over(ray) {
    return this.#pointed(ray) >= 0;
  }

  /** The word whose bulb on the left wall is nearest to where the reader points, or -1. */
  #pointed(ray) {
    if (this.step !== STEP.ask) return -1;
    const far = this.shownAt.map(([x, y, z]) => ray.ray.distanceToPoint(this.net.localToWorld(new THREE.Vector3(x, y + 0.5 * BULB, z))));
    const nearest = Math.min(...far);
    return nearest < REACH ? far.indexOf(nearest) : -1;
  }

  /** The words as they stood before (0) or after (1) the training. */
  showMap(at) {
    this.mapAt = at;
    this.stage.look({ ...this.stage.goal, target: this.stage.goal.target.toArray(), ...(at ? WHOLE_MAP : { width: 6.6, height: 6.2 }) });
    this.panel.refresh();
  }

  choosePassage(index) {
    this.passage = index;
    this.panel.refresh();
  }

  /** What the reader has picked in this step, and to pick it once more in a picture made anew. */
  get chosen() {
    const { pair, held, trained, mapAt, passage } = this;
    return { pair, trained: held ? trained : null, mapAt, passage };
  }

  restore({ pair, trained, mapAt, passage }) {
    if (this.step === STEP.ask) this.ask(pair);
    if (this.step === STEP.train && trained !== null) this.hold(trained);
    if (this.step === STEP.map && mapAt !== this.mapAt) this.showMap(mapAt);
    if (this.step === STEP.use) this.choosePassage(passage);
  }

  get settled() {
    if (this.step === STEP.signal) return this.clock > 4;
    if (this.step === STEP.correct) return this.corrected && this.clock > 6;
    if (this.step === STEP.train) return this.trained >= 1;
    if (this.step === STEP.map) return Math.abs(this.mapAt - this.mapNow) < 0.01;
    return this.clock > 1.5;
  }

  /* ---------- drawing ---------- */

  update(dt, time) {
    this.clock += dt;
    const { step } = this;
    this.netShown.step(4, dt);
    this.mapShown.step(4, dt);
    const net = this.netShown.now[0];
    const map = this.mapShown.now[0];
    this.net.visible = net > 0.01;
    this.map.visible = map > 0.01;
    this.net.position.y = (1 - net) * -16;
    this.map.scale.setScalar(Math.max(map, 0.001));
    // A slow sway shows that this is a room and not a picture.
    this.root.rotation.y = stillness.matches ? 0 : Math.sin(time * 0.22) * (step >= STEP.map ? 0.5 : 0.07);
    this.root.updateMatrixWorld();
    if (step === STEP.train) this.#train(dt);
    if (step === STEP.correct && !this.corrected && this.clock > 2.6) {
      this.corrected = true;
      this.panel.refresh();
    }
    if (this.net.visible) this.#drawNet(dt);
    if (this.map.visible) this.#drawMap(dt, map);
    this.#drawTags();
    this.tags.update(dt);
  }

  #train(dt) {
    if (!this.held && this.trained < 1) {
      this.trained = Math.min(1, this.trained + dt / TRAINING_SECONDS);
      this.panel.refresh();
    }
    this.flashed += dt;
    if (this.flashed > 0.55 && !stillness.matches) {
      this.flashed = 0;
      if (this.trained < 1) {
        const { problems } = this.view;
        this.practised = problems[(Math.floor(this.stage.time * 7919) + 1) % problems.length];
      }
    }
  }

  #drawNet(dt) {
    const { step, view, clock } = this;
    const asking = step === STEP.ask;
    const shown = step === STEP.meet ? [] : step === STEP.train ? this.practised.slice(0, 2) : asking ? this.pair : view.first.shown;
    const thought = shown.length ? this.thought : null;
    // When the signal has reached the middle and the answers (seconds into the step).
    const middle = step === STEP.signal ? clamp((clock - 1.5) / 0.5, 0, 1) : step >= STEP.guess ? 1 : 0;
    const end = step === STEP.signal ? clamp((clock - 3.3) / 0.6, 0, 1) : step >= STEP.guess ? 1 : 0;
    const idle = step === STEP.meet ? 0.16 : 0;
    this.shown.light.aim((w) => (shown.includes(w) ? 1 : idle));
    this.cell.light.aim((k) => (thought ? ((thought.cells[k] + 1) / 2) * middle * 0.9 : idle));
    this.answer.light.aim((w) => (thought ? Math.sqrt(thought.chances[w]) * end : idle)); // brighter than it is; the text says so
    const quick = step === STEP.train ? 11 : 7;
    for (const bulbs of [this.shown, this.cell, this.answer]) bulbs.update(dt, quick);

    const moment = step === STEP.train ? this.moment : step >= STEP.ask ? this.last : 0;
    const pushed = step === STEP.correct && this.corrected ? EXAGGERATED : 0;
    this.size.aim((i) => {
      const weight = this.weight(i, moment) + (pushed ? (this.weight(i, 1) - this.weight(i, 0)) * pushed : 0);
      this.wires.tint(i, weight >= 0 ? STRONG : WEAK);
      return 0.006 + Math.abs(weight) * 0.017;
    });
    this.fade.aim((i) => this.#opacity(i, shown, moment, pushed));
    this.size.step(6, dt);
    this.fade.step(6, dt);
    for (let i = 0; i < this.wires.count; i += 1) {
      this.wires.draw(i, this.size.now[i], this.fade.now[i]);
      this.#spark(i, shown, thought);
    }
    this.wires.commit();
    this.#lamps(shown, thought, end);
  }

  #opacity(i, shown, moment, pushed) {
    const { step } = this;
    const strength = Math.min(Math.abs(this.weight(i, moment)) / 1.6, 1);
    const word = Math.floor((i % this.half) / this.view.cells);
    const into = i < this.half;
    if (step === STEP.meet || step === STEP.train) return 0.05 + strength * 0.5;
    if (step === STEP.correct) {
      const change = Math.abs(this.weight(i, 1) - this.weight(i, 0));
      return change > 1e-4 ? 0.12 + Math.min(change * 32, 0.85) * (pushed ? 1 : 0.6) : 0.03;
    }
    if (into) return shown.includes(word) ? 0.35 + strength * 0.6 : 0.035;
    if (step === STEP.problem) return 0.035;
    if (step === STEP.signal) return this.clock > 1.7 ? 0.08 + strength * 0.4 : 0.035;
    const best = this.best ?? [];
    return best.includes(word) ? 0.25 + strength * 0.7 : 0.03 + strength * 0.05;
  }

  /** Light running along the wires: forwards for a signal, backwards for a correction. */
  #spark(i, shown, thought) {
    const { step, clock } = this;
    const { cells } = this.view;
    const word = Math.floor((i % this.half) / cells);
    const cell = i % cells;
    const into = i < this.half;
    let at = -1;
    let power = 0;
    if (step === STEP.signal && !stillness.matches) {
      const round = clock > 6 ? (clock - 6) % 5 : clock; // again now and then
      if (into && shown.includes(word)) {
        at = (round - 0.4) / 1.3;
        power = Math.min(Math.abs(this.weight(i, 0)) * 2.2, 1);
      } else if (!into) {
        at = (round - 2.1) / 1.3;
        power = Math.min(Math.abs(this.weight(i, 0) * thought.cells[cell]) * 5, 0.9);
      }
    } else if (step === STEP.correct && !stillness.matches && clock < 6) {
      const change = Math.abs(this.weight(i, 1) - this.weight(i, 0));
      at = into ? 1 - (clock - 1.9) / 1.2 : 1 - (clock - 0.5) / 1.2;
      power = Math.min(change * 45, 1);
    } else if (step === STEP.train && !stillness.matches && this.trained < 1) {
      const part = this.flashed / 0.5;
      if (into && shown.includes(word)) at = part * 2;
      else if (!into) at = part * 2 - 1;
      power = into ? 0.5 : Math.min(Math.abs(this.weight(i, this.moment) * thought.cells[cell]) * 0.7, 0.6);
    }
    this.wires.flash(i, at, at > -0.2 && at < 1.2 ? power : 0);
  }

  #lamps(shown, thought, end) {
    const spots = shown.map((w) => [this.shownAt[w], 1]);
    if (thought) {
      const [first] = ranked(thought.chances);
      spots.push([this.answerAt[first.word], end * first.chance]);
    }
    this.lamps.forEach((lamp, i) => {
      const [place, power] = spots[i] ?? [null, 0];
      if (place) lamp.position.set(place[0], place[1] + 0.45, place[2] + 0.5);
      lamp.intensity = power * 34;
    });
  }

  #drawMap(dt, grown) {
    const { view, step } = this;
    this.mapNow += (this.mapAt - this.mapNow) * ease(1.6, dt);
    const moment = this.mapNow * this.last;
    const low = Math.floor(moment);
    const before = view.history[low].places;
    const after = view.history[Math.min(low + 1, this.last)].places;
    const at = new THREE.Matrix4();
    const glow = this.ballGlow.geometry.getAttribute("position");
    const color = this.ballGlow.geometry.getAttribute("color");
    const paint = new THREE.Color();
    const { question, passages } = view.find;
    const passage = passages[this.passage];
    const lit = step === STEP.use ? new Set([...question, ...passage.words]) : null;
    this.spot.forEach((spot, w) => {
      spot.set(...before[w].map((value, axis) => mix(value, after[w][axis], moment - low) * MAP));
      const size = !lit || lit.has(w) ? 1 : 0.55;
      at.makeScale(size, size, size).setPosition(spot);
      this.ball.setMatrixAt(w, at);
      glow.setXYZ(w, spot.x, spot.y, spot.z);
      paint.set(HUES[view.words[w].group]).multiplyScalar(lit?.has(w) ? 0.9 : lit ? 0.05 : 0.35);
      color.setXYZ(w, paint.r, paint.g, paint.b);
      this.mapTags[w].position.copy(spot).multiplyScalar(grown).applyMatrix4(this.root.matrixWorld);
    });
    this.ball.instanceMatrix.needsUpdate = true;
    glow.needsUpdate = true;
    color.needsUpdate = true;

    const count = view.words.length;
    this.linkFade.aim((i) => {
      if (i < count) return step === STEP.map && Math.abs(this.mapAt - this.mapNow) < 0.1 ? 0.55 : 0;
      if (i < count * 2) return lit && !lit.has(i - count) ? 0.08 : 0.3;
      return step === STEP.use ? 0.95 : 0;
    });
    this.linkFade.step(5, dt);
    this.pairs[Math.round(this.mapNow)].forEach(([other, likeness], w) => {
      this.links.lay(w, this.spot[w].toArray(), this.spot[other].toArray());
      this.links.tint(w, "#c9d6ee");
      this.links.draw(w, 0.004 + Math.max(likeness, 0) * 0.03, this.linkFade.now[w]);
      this.links.lay(count + w, this.spot[w].toArray(), [this.spot[w].x, LOW, this.spot[w].z]);
      this.links.tint(count + w, "#5d7097");
      this.links.draw(count + w, 0.008, this.linkFade.now[count + w]);
    });
    question.forEach((word, n) => {
      const i = count * 2 + n;
      const pair = passage.pairs[n];
      this.links.lay(i, this.spot[word].toArray(), this.spot[pair.like].toArray(), [0, 0.22, 0]);
      this.links.tint(i, "#ffd27a");
      this.links.draw(i, 0.015 + Math.max(pair.likeness, 0) * 0.03, this.linkFade.now[i], 0.5);
    });
    this.links.commit();
  }

  #drawTags() {
    const { step, view, tags, small } = this;
    const inNet = step < STEP.map;
    const thought = inNet && step >= STEP.guess && (step !== STEP.ask || this.pair.length === 2) ? this.thought : null;
    const top = thought ? ranked(thought.chances) : [];
    this.best = top.slice(0, 3).map(({ word }) => word);
    const right = step === STEP.guess || step === STEP.correct ? view.first.answer : -1;
    const shown = step === STEP.problem || step === STEP.signal || step === STEP.guess || step === STEP.correct
      ? view.first.shown : step === STEP.train ? this.practised.slice(0, 2) : step === STEP.ask ? this.pair : [];
    this.shownTags.forEach((tag, w) => {
      const on = shown.includes(w);
      tags.show(tag, inNet && (!small || on)); // the bulbs can be pressed even without their names
      tag.node.classList.toggle("on", on);
      tag.node.classList.toggle("pick", step === STEP.ask);
      tag.node.disabled = step !== STEP.ask;
      if (step === STEP.ask) tag.node.setAttribute("aria-pressed", String(on));
      else tag.node.removeAttribute("aria-pressed");
    });
    const percents = step === STEP.guess || step === STEP.correct || step === STEP.ask;
    this.answerTags.forEach((tag, w) => {
      const told = w === this.best[0] || w === right; // the rest of the numbers stand beside the picture
      tags.write(tag, percents && told ? `${view.words[w].text}\n${percent(thought.chances[w])}` : view.words[w].text);
      tags.show(tag, inNet && (!small || told));
      tag.node.classList.toggle("on", thought !== null && w === this.best[0]);
      tag.node.classList.toggle("right", w === right);
    });
    for (const tag of this.captions) tags.show(tag, inNet && !small);
    const { question, passages } = view.find;
    const near = step === STEP.use ? new Set([...question, ...passages[this.passage].words]) : null;
    this.mapTags.forEach((tag, w) => {
      tags.show(tag, step >= STEP.map && (!small || !near || near.has(w)));
      tag.node.classList.toggle("on", Boolean(near) && question.includes(w));
      tag.node.classList.toggle("dim", Boolean(near) && !near.has(w));
    });
  }

  hide() {
    this.root.visible = false;
    this.tags.layer.hidden = true;
  }

  dispose() {
    this.tags.dispose();
    dispose(this.root);
  }
}

