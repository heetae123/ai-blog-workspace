// Scene 3: the same questions under different settings. The cards carry the real pieces and every
// lamp stands for one question of a real exam (rag/aibw_rag/sim/compare.py).
import * as THREE from "../vendor/three/three.module.js";
import { clamp, dispose, stillness } from "./stage.js";
import { Bulbs, desk, Glide, Mover, pictureOf, print, sheet, Strokes, Tags, woodPicture } from "./kit.js";
import { SETTINGS } from "./text.js";

export const STEP = { cut: 0, ask: 1, exam: 2, read: 3, methods: 4, choose: 5 };
export const SIZES = ["small", "medium", "whole"];
const METHODS = ["keyword", "meaning", "both"];
const CHOSEN = 1; // the setting of this lab: medium pieces
const TRAY = [5.3, 4.6];
const APART = 6.4;
const RAISED = [4.9, 6.5];
const RACK = -4.3;
const LAMPS_IN_ROW = 5;
const SHEET_LETTERS = 13; // letters that one sheet of a stack stands for
const FIRST = "#0aac23";
const IN_FIVE = "#fbb315";

/** Rows and columns for `n` cards in a tray, so that the cards are nearly square. */
function layout(n) {
  let best = null;
  for (let columns = 1; columns <= n; columns += 1) {
    const rows = Math.ceil(n / columns);
    const [w, h] = [TRAY[0] / columns, TRAY[1] / rows];
    const cost = Math.abs(Math.log(w / h / 0.85)) + (2 * (columns * rows - n)) / n;
    if (!best || cost < best.cost) best = { columns, rows, w, h, cost };
  }
  return best;
}

/** Where the right sentences stand in a piece: [from, to] of every one that is in it. */
export const spotsOf = (body, quotes) => quotes.flatMap((quote) => {
  const at = body.indexOf(quote);
  return at < 0 ? [] : [[at, at + quote.length]];
}).sort(([one], [other]) => one - other);

export class SettingsScene {
  constructor(stage, view, panel) {
    this.stage = stage;
    this.view = view;
    this.panel = panel;
    const setting = (size, method) => view.settings.find((one) => one.size === size && one.method === method);
    this.bySize = SIZES.map((size) => setting(size, "keyword"));
    this.byMethod = METHODS.map((method) => setting("medium", method));
    this.step = -1;
    this.clock = 0;
    this.held = -1;
    this.opening = this.#telling();
    this.question = this.opening;
    this.picked = false; // whether the reader pressed a lamp in this step
    this.build();
  }

  get length() {
    return Object.keys(STEP).length;
  }

  /** The question that shows best what small pieces lose. */
  #telling() {
    const [small, medium, whole] = this.bySize.map(({ results }) => results.map(({ rank }) => rank ?? 9));
    const lost = small.map((rank, q) => rank - medium[q] - whole[q]);
    return lost.indexOf(Math.max(...lost));
  }

  /** The settings the three trays stand for in the current step. */
  get compared() {
    return this.step === STEP.methods ? this.byMethod : this.bySize;
  }

  trayX(t) {
    return (t - 1) * APART;
  }

  /* ---------- building ---------- */

  build() {
    const { stage, view } = this;
    this.root = new THREE.Group();
    stage.scene.add(this.root);
    this.root.add(desk(3 * APART + 3.6, 15));
    this.tags = new Tags(stage);
    this.moving = [];
    this.wood = new THREE.MeshStandardMaterial({ map: woodPicture(1, [150, 104, 66]), roughness: 0.55 });
    this.backing = new THREE.MeshStandardMaterial({ color: "#141b2c", roughness: 0.9, envMapIntensity: 0.3 });
    this.shade = new Glide(3, 1);
    this.atlas = Object.fromEntries(SIZES.map((size) => [size, this.#printAll(view.pieces[size])]));
    this.paper = SIZES.map(() => ({}));
    this.cards = SIZES.map((size, t) => this.#deal(t, size));
    this.same = SIZES.map((_, t) => (t === 1 ? [] : this.#deal(t, "medium")));
    SIZES.forEach((_, t) => this.#tray(t));
    this.lamps = SIZES.map((_, t) => this.#rack(t));
    this.stacks = SIZES.map((_, t) => this.#stack(t));
    this.pins = SIZES.map(() => [this.#pin(), this.#pin(), this.#pin()]);
    this.raised = [];
    this.#raise();
    const tag = (kind) => SIZES.map(() => this.tags.add("", kind, [0, 0, 0]));
    this.names = tag("tray");
    this.verdicts = tag("verdict");
    this.scores = tag("points");
    this.lengths = tag("points");
    this.choice = this.tags.add(this.panel.lab === false ? SETTINGS.chosenHere : SETTINGS.chosen, "rank", [this.trayX(CHOSEN), this.lamps[CHOSEN].top + 1.3, RACK]);
  }

  #solid(geometry, material, [x, y, z]) {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.root.add(mesh);
    return mesh;
  }

  #tray(t) {
    const [w, d] = [TRAY[0] + 0.3, TRAY[1] + 0.3];
    const x = this.trayX(t);
    this.#solid(new THREE.BoxGeometry(w, 0.08, d), this.wood, [x, 0.04, 0]);
    for (const side of [-1, 1]) {
      this.#solid(new THREE.BoxGeometry(0.12, 0.4, d + 0.12), this.wood, [x + (side * w) / 2, 0.2, 0]);
      this.#solid(new THREE.BoxGeometry(w, 0.4, 0.12), this.wood, [x, 0.2, (side * d) / 2]);
    }
  }

  /** All pieces of one size on one picture, so that a tray needs only one. */
  #printAll(pieces) {
    const { columns, rows, w, h } = layout(pieces.length);
    const canvas = document.createElement("canvas");
    canvas.width = 2048;
    canvas.height = Math.round((2048 * TRAY[1]) / TRAY[0]);
    const ink = canvas.getContext("2d");
    const [cw, ch] = [canvas.width / columns, canvas.height / rows];
    pieces.forEach(({ body }, i) => {
      const page = print(body, { width: Math.floor(cw), height: Math.floor(ch), size: 40, least: 10 });
      ink.drawImage(page.canvas, (i % columns) * cw, Math.floor(i / columns) * ch);
    });
    return { picture: pictureOf(canvas), columns, rows, w, h };
  }

  #deal(t, size) {
    const { picture, columns, rows, w, h } = this.atlas[size];
    const paper = (this.paper[t][size] ??= new THREE.MeshStandardMaterial({ map: picture, roughness: 0.85, envMapIntensity: 0.6 }));
    return this.view.pieces[size].map((_, i) => {
      const [column, row] = [i % columns, Math.floor(i / columns)];
      const face = new THREE.PlaneGeometry(w * 0.92, h * 0.92);
      const uv = face.getAttribute("uv");
      for (let k = 0; k < uv.count; k += 1) uv.setXY(k, (column + uv.getX(k)) / columns, 1 - (row + 1 - uv.getY(k)) / rows);
      const mesh = new THREE.Mesh(face, paper);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.root.add(mesh);
      const mover = new Mover(mesh);
      mover.home = [this.trayX(t) + (column - (columns - 1) / 2) * w, 0.12, (row - (rows - 1) / 2) * h];
      mover.lean = ((i * 7) % 5) - 2;
      this.moving.push(mover);
      return mover;
    });
  }

  #rack(t) {
    const x = this.trayX(t);
    const n = this.view.questions.length;
    const rows = Math.ceil(n / LAMPS_IN_ROW);
    const height = (row) => 0.75 + (rows - 1 - row) * 1.12;
    for (let row = 0; row < rows; row += 1) this.#solid(new THREE.BoxGeometry(5.2, 0.09, 0.6), this.wood, [x, height(row) - 0.07, RACK]);
    for (const side of [-1, 1]) this.#solid(new THREE.BoxGeometry(0.12, height(0) + 0.9, 0.6), this.wood, [x + side * 2.6, (height(0) + 0.9) / 2, RACK]);
    // Dark behind the lamps, or the wood would change their colours.
    this.#solid(new THREE.BoxGeometry(5.2, height(0) + 0.9, 0.06), this.backing, [x, (height(0) + 0.9) / 2, RACK - 0.3]);
    const bulbs = new Bulbs(this.view.questions.map((_, q) =>
      [x + ((q % LAMPS_IN_ROW) - (LAMPS_IN_ROW - 1) / 2) * 0.98, height(Math.floor(q / LAMPS_IN_ROW)) + 0.12, RACK + 0.05]), 0.66);
    this.root.add(bulbs.group);
    bulbs.top = height(0) + 1.2;
    // The rank is written on the lamps that are not first: colours alone do not tell everybody.
    bulbs.ring = this.#solid(new THREE.TorusGeometry(0.45, 0.035, 10, 40), new THREE.MeshBasicMaterial({ color: "#ffffff" }), [x, 0, RACK + 0.1]);
    bulbs.ring.castShadow = false;
    bulbs.ranks = bulbs.places.map(([bx, by, bz]) => this.tags.add("", "lamp", [bx, by - 0.16, bz + 0.3]));
    return bulbs;
  }

  #stack(t) {
    const { read } = this.bySize[t];
    const count = Math.max(1, Math.round(read / SHEET_LETTERS));
    const paper = new THREE.InstancedMesh(new THREE.BoxGeometry(1.7, 0.05, 1.25), new THREE.MeshStandardMaterial({ color: "#f3ecdc", roughness: 0.9 }), count);
    paper.castShadow = true;
    paper.receiveShadow = true;
    const at = new THREE.Object3D();
    for (let i = 0; i < count; i += 1) {
      at.position.set(this.trayX(t) + Math.sin(i * 5.1) * 0.04, 0.03 + i * 0.058, TRAY[1] / 2 + 1.9 + Math.cos(i * 3.7) * 0.04);
      at.rotation.y = Math.sin(i * 2.3) * 0.05;
      at.updateMatrix();
      paper.setMatrixAt(i, at.matrix);
    }
    paper.frustumCulled = false;
    this.root.add(paper);
    return { paper, count, high: count * 0.058 };
  }

  #pin() {
    const pin = new THREE.Group();
    const needle = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.6, 8), new THREE.MeshStandardMaterial({ color: "#d9dde5", metalness: 0.9, roughness: 0.3 }));
    needle.position.y = 0.3;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.15, 20, 14), new THREE.MeshStandardMaterial({ color: "#17b53a", roughness: 0.3 }));
    head.position.y = 0.68;
    head.castShadow = true;
    pin.add(needle, head);
    this.root.add(pin);
    const mover = new Mover(pin);
    this.moving.push(mover);
    return mover;
  }

  /** The piece every setting puts first for the current question, large enough to read. */
  #raise() {
    for (const one of this.raised) {
      this.moving.splice(this.moving.indexOf(one), 1);
      dispose(one.node);
    }
    const { quotes } = this.view.questions[this.question];
    this.raised = this.bySize.map(({ size, results }, t) => {
      const { first } = results[this.question];
      const body = this.view.pieces[size][first]?.body ?? SETTINGS.nothing;
      const page = print(body, { width: 760, height: Math.round((760 * RAISED[1]) / RAISED[0]), size: 58, least: 14 });
      const group = new THREE.Group();
      const paper = sheet(page, ...RAISED);
      paper.userData.raised = t;
      const boxes = spotsOf(body, quotes).flatMap(([from, to]) => page.boxes(from, to));
      const quoted = new Strokes(boxes.map((box, line) => ({ box, color: "#ffe066", from: line / boxes.length, till: (line + 1) / boxes.length })), page, ...RAISED, 0.016);
      group.add(paper, quoted.mesh);
      this.root.add(group);
      const mover = Object.assign(new Mover(group), { paper, quoted, first, home: this.cards[t][first]?.home ?? [this.trayX(t), 0.1, 0] });
      mover.to(mover.home, { turn: [-90, 0, 0], size: 0 });
      mover.finish();
      this.moving.push(mover);
      return mover;
    });
  }

  /* ---------- steps ---------- */

  enter(step, snap) {
    this.step = step;
    this.clock = 0;
    this.held = -1;
    this.picked = false;
    const all = 3 * APART + 0.4;
    const near = all + 1.8; // with the trays in front, which look wider
    this.stage.look([
      { target: [0, 0.2, -0.4], width: near, height: 9, elevation: 50 },
      { target: [0, 3.9, 0], width: all, height: 11, elevation: 13 },
      { target: [0, 2, RACK], width: all + 1.2, height: 7.6, elevation: 12 },
      { target: [0, 1.4, 1.4], width: near, height: 8, elevation: 24 },
      { target: [0, 1.6, -1], width: near, height: 9, elevation: 28 },
      { target: [0, 1.5, 0], width: near, height: 10, elevation: 27 },
    ][step], snap);
    SIZES.forEach((_, t) => this.#light(t));
    this.#pose();
    if (snap || stillness.matches) {
      for (const mover of this.moving) mover.finish();
      this.clock = 60;
      this.update(10);
    }
  }

  /** Colours of the lamps of tray `t`: how the setting did on every question. */
  #light(t) {
    this.compared[t].results.forEach(({ rank }, q) => this.lamps[t].colors[q].set(rank === 1 ? FIRST : IN_FIVE));
  }

  #pose() {
    const { step, view } = this;
    const { quotes } = view.questions[this.question];
    SIZES.forEach((size, t) => {
      const same = step === STEP.methods && t !== 1;
      const out = step === STEP.ask ? this.raised[t].first : -1;
      this.cards[t].forEach((mover, i) => {
        const shown = !same && i !== out;
        mover.to(mover.home, { turn: [-90, 0, mover.lean], size: shown ? 1 : 0, wait: step === STEP.cut ? 0.2 + (i / this.cards[t].length) * 1.4 : 0, time: 0.5, lift: step === STEP.cut ? 1.4 : 0 });
      });
      this.same[t].forEach((mover, i) => {
        mover.to(mover.home, { turn: [-90, 0, mover.lean], size: same ? 1 : 0, wait: same ? 0.3 + i * 0.04 : 0, time: 0.5, lift: same ? 1 : 0 });
      });
      const right = step === STEP.ask ? view.pieces[size].flatMap(({ body }, i) => (spotsOf(body, quotes).length && i !== out ? [i] : [])) : [];
      this.pins[t].forEach((pin, k) => {
        const spot = right[k] === undefined ? [this.trayX(t), 0.1, 0] : this.cards[t][right[k]].home;
        pin.to(spot, { size: right[k] === undefined ? 0 : 1, wait: right[k] === undefined ? 0 : 1, time: 0.5 });
      });
      const raised = this.raised[t];
      if (t === this.held) {
        const front = this.stage.facing(0.45);
        raised.to(front.at, { turn: front.turn, size: (front.height * 0.94) / RAISED[1], time: 0.7 });
      } else if (step === STEP.ask) {
        raised.to([this.trayX(t), 4.75, 0.4], { turn: [-5, 0, 0], size: 1, wait: 0.35 + t * 0.2, time: 1 });
      } else {
        raised.to(raised.home, { turn: [-90, 0, 0], size: 0, time: 0.5 });
      }
    });
  }

  /** -1: the reader wants to look at no question any more. */
  choose(question) {
    this.picked = this.pressable && question >= 0;
    if (question < 0 || question === this.question) {
      this.panel.refresh();
      return;
    }
    this.question = question;
    this.held = -1;
    this.#raise();
    if (this.step === STEP.ask) this.clock = 0;
    this.#pose();
    this.panel.refresh();
  }

  /** What the reader has picked, and to pick it once more in a picture made anew. */
  get chosen() {
    return { question: this.question, picked: this.picked, held: this.held };
  }

  restore({ question, picked, held }) {
    this.choose(question);
    if (!picked) this.choose(-1);
    if (held >= 0) this.hold(held);
  }

  hold(t) {
    this.held = this.held === t ? -1 : t;
    this.stage.resetHand(); // a piece is held up to where the step looks from
    this.#pose();
    this.panel.refresh();
  }

  tap(ray) {
    if (this.held >= 0) {
      this.hold(this.held);
      return;
    }
    const hit = this.#hit(ray);
    if (hit?.raised !== undefined) this.hold(hit.raised);
    else if (hit?.question !== undefined) this.choose(hit.question);
  }

  over(ray) {
    return this.held >= 0 || this.#hit(ray) !== null;
  }

  #hit(ray) {
    if (this.step === STEP.ask) {
      const [hit] = ray.intersectObjects(this.raised.map(({ paper }) => paper), false);
      return hit ? { raised: hit.object.userData.raised } : null;
    }
    if (!this.pressable) return null;
    const [hit] = ray.intersectObjects(this.lamps.map(({ glass }) => glass), false);
    return hit ? { question: hit.instanceId } : null;
  }

  /** Whether the lamps show results in this step. */
  get lit() {
    return this.step >= STEP.exam;
  }

  /** Whether a lamp can be pressed: the text of the step then says which question it is. */
  get pressable() {
    return this.step === STEP.exam || this.step === STEP.methods;
  }

  /** When lamp `q` goes on, in seconds into the step: one by one while an exam is taken. */
  #due(q) {
    return this.pressable ? 0.5 + q * 0.1 : 0;
  }

  get settled() {
    const long = { [STEP.cut]: 2.4, [STEP.ask]: 2.4, [STEP.exam]: 3, [STEP.methods]: 3 }[this.step] ?? 2;
    return this.clock > long && this.moving.every(({ t }) => t >= 1);
  }

  /* ---------- drawing ---------- */

  update(dt) {
    this.clock += dt;
    const { step, clock } = this;
    for (const mover of this.moving) mover.step(dt);
    this.shade.aim((t) => {
      if (this.held >= 0) return 0.35;
      return step === STEP.choose && t !== CHOSEN ? 0.4 : 1;
    });
    this.shade.step(5, dt);
    SIZES.forEach((_, t) => {
      for (const paper of Object.values(this.paper[t])) paper.color.setScalar(this.shade.now[t]);
      const { results } = this.compared[t];
      const strength = step === STEP.read || (step === STEP.choose && t !== CHOSEN) ? 0.35 : 0.8;
      this.lamps[t].light.aim((q) => (this.lit && results[q].rank !== null && clock >= this.#due(q) ? strength : 0));
      this.lamps[t].update(dt, 9);
      const [bx, by] = this.lamps[t].places[this.question];
      this.lamps[t].ring.visible = this.pressable && this.picked;
      this.lamps[t].ring.position.set(bx, by + 0.36, RACK + 0.1);
      const { paper, count } = this.stacks[t];
      const piled = step === STEP.read ? clamp((clock - 0.3) / 1.6, 0, 1) : step === STEP.choose ? 1 : 0;
      paper.visible = piled > 0;
      paper.count = Math.max(1, Math.round(count * piled));
      const raised = this.raised[t];
      raised.quoted.draw(step === STEP.ask ? clamp((clock - 1.5 - t * 0.2) / 0.8, 0, 1) : 0);
      raised.paper.userData.front.color.setScalar(this.held >= 0 && this.held !== t ? 0.35 : 1);
    });
    this.root.updateMatrixWorld();
    this.#drawTags();
    this.tags.update(dt);
  }

  #drawTags() {
    const { step, clock, tags, held } = this;
    const total = this.view.questions.length;
    const free = held < 0;
    SIZES.forEach((_, t) => {
      const x = this.trayX(t);
      const setting = this.compared[t];
      tags.write(this.names[t], step === STEP.methods ? SETTINGS.methods[setting.method] : SETTINGS.sizes[setting.size]);
      this.names[t].position.set(x, 0.3, TRAY[1] / 2 + (step === STEP.read || step === STEP.choose ? 3.1 : 0.6));
      tags.show(this.names[t], free);
      const { rank } = this.bySize[t].results[this.question];
      tags.write(this.verdicts[t], rank === 1 ? SETTINGS.has : SETTINGS.hasNot);
      this.verdicts[t].node.classList.toggle("bad", rank !== 1);
      this.verdicts[t].position.set(x, 8.35, 0.4);
      tags.show(this.verdicts[t], free && step === STEP.ask && clock > 1.6);
      tags.write(this.scores[t], SETTINGS.score(setting.right, total));
      this.scores[t].position.set(x, this.lamps[t].top + 0.25, RACK);
      tags.show(this.scores[t], free && this.lit && clock >= this.#due(total));
      tags.write(this.lengths[t], SETTINGS.letters(this.bySize[t].read));
      this.lengths[t].position.set(x, this.stacks[t].high + 0.45, TRAY[1] / 2 + 1.9);
      tags.show(this.lengths[t], free && ((step === STEP.read && clock > 1.7) || step === STEP.choose));
    });
    SIZES.forEach((_, t) => this.compared[t].results.forEach(({ rank }, q) => {
      const tag = this.lamps[t].ranks[q];
      if (rank !== 1) tags.write(tag, SETTINGS.rank(rank));
      tags.show(tag, free && this.lit && rank !== 1 && clock >= this.#due(q));
    }));
    tags.show(this.choice, free && step === STEP.choose && clock > 0.6);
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
