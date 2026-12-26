// Scene 1: what happens between a question and its answer. The sheets carry the real texts and
// the blocks the real scores (rag/aibw_rag/sim/search.py).
import * as THREE from "../vendor/three/three.module.js";
import { clamp, dispose, stillness } from "./stage.js";
import { Bulbs, desk, FONT, Glide, HUES, Mover, OTHERS, print, sheet, Strokes, Tags, tint, Wires, woodPicture } from "./kit.js";
import { SEARCH } from "./text.js";

export const STEP = { read: 0, cut: 1, index: 2, words: 3, match: 4, score: 5, pick: 6, answer: 7 };
export const GREY = "#8a93a6"; // a word of the question that is nowhere in the texts
const PIECE = [2.2, 3];
const TEXT = [2.75, 3.75];
const PITCH = [2.65, 3.5]; // from piece to piece
const FLAT = [-90, 0, 0]; // lying on the desk, readable from the front
const TALLEST = 2.7; // of the towers of blocks
const STACKED = 2.6; // seconds until the last block has landed
const TOWER = [0.68, 0.98]; // where a tower stands on its piece
const BEST = 5;
const LETTER = [5.6, 4.6]; // what an AI writes on
const HEART = 0.9; // of the bulb that stands for the AI: how far its light is above its foot
const GOLD = "#ffd84d";

const bounce = (t) => 1 - (1 - t) ** 3 * Math.cos(t * 9);

export class SearchScene {
  /** `writing`: what is known of the answer an AI writes from the pieces (writing.js). Without it
   * the last step quotes the best sentence. */
  constructor(stage, view, panel, writing = null) {
    this.stage = stage;
    this.view = view;
    this.panel = panel;
    this.writing = writing;
    this.step = -1;
    this.clock = 0;
    this.held = -1; // the piece the reader looks at closely
    this.card = -1; // the entry of the index the reader looks at
    this.shownCard = -1; // or, until the reader picks one, the one whose turn it is
    this.colors = colorsOf(view.words);
    this.best = bestOf(view.pieces);
    this.build();
  }

  /** Without a question the show ends where the question would come. */
  get length() {
    return this.view.query ? Object.keys(STEP).length : STEP.words;
  }

  /* ---------- building ---------- */

  build() {
    const { view, stage } = this;
    this.root = new THREE.Group();
    stage.scene.add(this.root);
    const n = view.pieces.length;
    this.columns = clamp(Math.round(Math.sqrt(n)), 1, 5);
    this.rows = Math.ceil(n / this.columns);
    this.wide = Math.max(this.columns, 3) * PITCH[0];
    this.deep = this.rows * PITCH[1];
    this.across = view.texts.length < 4 ? view.texts.length : Math.ceil(view.texts.length / 2);
    this.back = -this.deep / 2 - 1.5; // where the rack with the cards stands
    this.root.add(desk(Math.max(this.wide, 5 * 3, this.across * 3.2) + 5, this.deep + 7.5));
    this.tags = new Tags(stage);
    this.moving = [];
    this.#papers();
    this.#rack();
    this.#threads();
    this.#answer();
    if (this.writing) this.#writer();
    this.shade = new Glide(n, 1);
    this.towers = new Glide(1, 0);
  }

  #mover(node) {
    const mover = new Mover(node);
    this.moving.push(mover);
    this.root.add(node);
    return mover;
  }

  /** Where text `t` lies before it is cut. */
  textPlace(t) {
    const rows = Math.ceil(this.view.texts.length / this.across);
    const row = Math.floor(t / this.across);
    const own = Math.min(this.across, this.view.texts.length - row * this.across);
    return [((t % this.across) - (own - 1) / 2) * 3.25, 0.03, (row - (rows - 1) / 2) * 4.5];
  }

  /** Where piece `i` lies on the desk. */
  place(i) {
    const column = i % this.columns;
    return [(column - (this.columns - 1) / 2) * PITCH[0], 0.03, (Math.floor(i / this.columns) - (this.rows - 1) / 2) * PITCH[1]];
  }

  #papers() {
    const { view } = this;
    this.texts = view.texts.map(({ name, opening }) => {
      const page = print(opening, { width: 640, height: Math.round((640 * TEXT[1]) / TEXT[0]), size: 30 });
      const mover = this.#mover(sheet(page, ...TEXT, { thick: 0.05 }));
      mover.tag = this.tags.add(nameOf(name, this.panel.lab), "name", [0, 0, 0]);
      return mover;
    });
    const highest = Math.max(...view.pieces.map(({ score }) => score), 1e-9);
    const block = new THREE.BoxGeometry(0.62, 0.62, 1);
    const plastic = this.colors.map((color) => new THREE.MeshPhysicalMaterial({ color, roughness: 0.32, clearcoat: 0.7, clearcoatRoughness: 0.2 }));
    this.pieces = view.pieces.map((piece, i) => {
      const page = print(piece.body, { width: 620, height: Math.round((620 * PIECE[1]) / PIECE[0]), size: 32 });
      const group = new THREE.Group();
      const paper = sheet(page, ...PIECE);
      paper.userData.piece = i;
      const strokes = (list) => {
        const one = new Strokes(list, page, ...PIECE, paper.userData.thick / 2 + 0.004);
        group.add(one.mesh);
        return one;
      };
      const marks = strokes(piece.marks.flatMap(([from, to, word]) =>
        page.boxes(from, to).map((box) => ({ box, color: tint(this.colors[word]) }))));
      const repeated = strokes(page.boxes(...piece.repeated).map((box) => ({ box, color: "#d9d3c4" })));
      const quoted = view.quote?.piece === i ? view.quote.parts.flatMap(([from, to]) => page.boxes(from, to)) : [];
      const quote = strokes(quoted.map((box, line) => ({ box, color: "#ffe066", from: line / quoted.length, till: (line + 1) / quoted.length })));
      const tower = new THREE.Group();
      tower.position.set(...TOWER, paper.userData.thick / 2);
      let height = 0;
      const blocks = piece.parts.flatMap((part, word) => {
        if (part <= 0) return [];
        const tall = (part / highest) * TALLEST;
        const mesh = new THREE.Mesh(block, plastic[word]);
        mesh.scale.z = Math.max(tall - 0.03, 0.01);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        tower.add(mesh);
        const rest = height + tall / 2;
        height += tall;
        return [{ mesh, rest, word }];
      });
      group.add(paper, tower);
      const mover = this.#mover(group);
      return Object.assign(mover, {
        paper, marks, repeated, quote, tower, blocks, height,
        score: this.tags.add("", "score", [0, 0, 0], { loose: "above" }),
        rank: this.tags.add("", "rank", [0, 0, 0]),
      });
    });
  }

  #rack() {
    const { view } = this;
    const wood = new THREE.MeshStandardMaterial({ map: woodPicture(1, [150, 104, 66]), roughness: 0.55 });
    this.rack = new THREE.Group();
    const board = (y, z, width) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, 0.14, 0.5), wood);
      mesh.position.set(0, y, z);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.rack.add(mesh);
    };
    this.perRow = Math.min(7, Math.ceil(view.cards.length / 2)) || 1;
    const width = Math.max(this.perRow * 1.62, view.words.length * 2.1, 6) + 0.6;
    board(0.75, this.back + 0.25, width);
    board(2.05, this.back - 0.35, width);
    for (const side of [-1, 1]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.16, 2.2, 1.2), wood);
      post.position.set(side * (width / 2), 1.1, this.back - 0.05);
      post.castShadow = true;
      this.rack.add(post);
    }
    this.root.add(this.rack);
    this.cards = view.cards.map((card, k) => {
      const mover = this.#mover(sheet(indexCard(card), 1.45, 1.05, { thick: 0.03 }));
      mover.node.userData.card = k;
      return mover;
    });
    const wordSize = Math.min(1, 4.6 / view.words.length);
    this.words = view.words.map((word, w) => {
      const mover = this.#mover(sheet(wordCard(word, this.colors[w]), 2.5, 1.7, { thick: 0.05 }));
      mover.size = wordSize;
      return mover;
    });
  }

  cardPlace(k) {
    const row = k < this.perRow ? 0 : 1;
    const own = row === 0 ? this.perRow : this.cards.length - this.perRow;
    const x = ((k - row * this.perRow) - (own - 1) / 2) * 1.62;
    return row === 0 ? [x, 1.36, this.back + 0.28] : [x, 2.66, this.back - 0.32];
  }

  wordPlace(w, spread) {
    const { length } = this.words;
    return (w - (length - 1) / 2) * 2.5 * this.words[w].size * spread;
  }

  #threads() {
    const { view } = this;
    this.lines = [
      ...view.cards.flatMap((card, k) => card.pieces.map((piece) => ({ card: k, word: -1, piece }))),
      ...view.words.flatMap((_, w) => view.pieces.flatMap(({ parts }, piece) => (parts[w] > 0 ? [{ card: -1, word: w, piece }] : []))),
    ];
    // One more leads to the answer, and as many as there are best pieces to the AI that reads them.
    this.wires = new Wires(this.lines.length + 1 + BEST, { segments: 20, sides: 6 });
    this.lineFade = new Glide(this.lines.length, 0);
    this.lines.forEach(({ card, word, piece }, i) => {
      const [x, , z] = this.place(piece);
      const from = card >= 0 ? this.cardPlace(card) : [this.wordPlace(word, 1.12), 1.75, this.back + 0.3];
      from[1] -= card >= 0 ? 0.5 : 0.84 * this.words[word].size;
      this.wires.lay(i, from, [x, 0.08, z], [0, 0.5 + Math.abs(x - from[0]) * 0.1, 0.9]);
      this.wires.tint(i, card >= 0 ? "#ffdca0" : this.colors[word]);
    });
    this.wires.mesh.renderOrder = 4;
    this.root.add(this.wires.mesh);
  }

  #answer() {
    const { answer } = this.view;
    this.reply = this.#mover(sheet(answerCard(answer), 5.4, 3.5, { thick: 0.08 }));
    this.doubt = this.tags.add(SEARCH.doubtful, "verdict bad", [3, 5.75, this.deep / 2 + 0.8]);
    // Words that are not in the texts come forward when there is no answer because of them.
    this.lost = (answer.abstained ? answer.missing_words.slice(0, 4) : []).map((text) =>
      this.#mover(sheet(wordCard({ text, cut: [], n_pieces: 0 }, GREY, SEARCH.notThere), 2.5, 1.7, { thick: 0.05 })));
  }

  /** An AI, drawn as one large bulb because it is a network of them, and the letter it writes. */
  #writer() {
    this.letter = this.#mover(sheet(letterCard(this.writing), ...LETTER, { thick: 0.08 }));
    this.mind = new Bulbs([[0, 0, 0]], HEART / 0.6);
    this.mindMover = this.#mover(this.mind.group);
    this.mindTag = this.tags.add(SEARCH.ai, "caption", [0, 0, 0]);
  }

  /** The AI has got on with its answer, or it turned out that there is none to write it. */
  wrote(writing) {
    const { writing: before, letter } = this;
    this.writing = writing;
    if (writing && letter) {
      const { map } = letter.node.userData.front;
      map.image = letterCard(writing).canvas;
      map.needsUpdate = true;
    }
    if (this.step !== STEP.answer || (writing && writing.elsewhere === before?.elsewhere)) return;
    this.clock = 0; // the picture is another one now
    this.stage.look(this.views[this.step]);
    this.#pose();
  }

  /** Whether the best pieces stand before the AI. */
  get reads() {
    return this.step === STEP.answer && this.writing !== null && !this.writing.elsewhere && this.best.length > 0;
  }

  /** Where the best piece number `spot` stands while the AI reads: in one or two rows. */
  readPlace(spot) {
    const n = this.best.length;
    const across = n < 3 ? n : Math.ceil(n / 2);
    const row = Math.floor(spot / across);
    const own = row === 0 ? across : n - across;
    return [-4.2 + ((spot % across) - (own - 1) / 2) * 1.75, n > across ? 4.95 - row * 2.6 : 3.6, this.deep / 2 + 0.4];
  }

  /* ---------- steps ---------- */

  get views() {
    const { wide, deep, back } = this;
    const textDeep = Math.ceil(this.texts.length / this.across) * 4.5;
    const whole = Math.max(wide, 11.5) + 1.6;
    return [
      { target: [0, 0.6, 0.7], width: Math.max(this.across * 3.25, 9) + 2.2, height: textDeep * 0.8 + 3.4, azimuth: 6, elevation: 48 }, // room below for the hint
      { target: [0, 0, 1], width: wide + 1.6, height: deep * 0.92 + 1.6, azimuth: 0, elevation: 57 },
      { target: [0, 0.4, back * 0.1], width: whole, height: deep * 0.72 + 5.2, azimuth: -10, elevation: 38 },
      { target: [0, 1.6, deep / 2 + 1.2], width: Math.max(this.words.length * 2.5 * (this.words[0]?.size ?? 1) * 1.16, 8) + 0.8, height: 6.4, azimuth: 0, elevation: 16 },
      { target: [0, 0.3, back * 0.06], width: whole, height: deep * 0.86 + 4, azimuth: 0, elevation: 50 },
      { target: [0, 0.8, 0], width: whole + 2.4, height: deep * 0.72 + 4.8, azimuth: 16, elevation: 38 },
      { target: [0, 0.9, deep / 2 - 2.2], width: 17.6, height: 11, azimuth: 0, elevation: 42 },
      { target: [0, 3.5, deep / 2], width: this.reads ? 15.2 : this.writing ? 11.4 : this.view.answer.abstained ? 9 : 12.8, height: 8, azimuth: 0, elevation: 7 },
    ];
  }

  enter(step, snap) {
    this.step = step;
    this.clock = 0;
    this.held = -1;
    this.card = -1;
    this.stage.look(this.views[step], snap);
    this.#pose();
    if (snap || stillness.matches) {
      for (const mover of this.moving) mover.finish();
      this.clock = 60;
      this.update(10, this.stage.time);
    }
  }

  /** Send everything to where it belongs in this step. */
  #pose() {
    const { step, view, deep, back, reads } = this;
    const writes = step === STEP.answer && this.writing !== null;
    this.texts.forEach((mover, t) => {
      mover.to(this.textPlace(t), { turn: [-90, 0, (t % 3) - 1], size: step === STEP.read ? 1 : 0, time: step === STEP.read ? 0.8 : 0.3 });
    });
    const quoted = step === STEP.answer && !writes ? view.quote?.piece ?? -1 : -1;
    this.pieces.forEach((mover, i) => {
      const [x, y, z] = this.place(i);
      const lean = ((i * 7) % 5) - 2; // laid down by hand, not by a machine
      const spot = this.best.indexOf(i);
      if (i === this.held) {
        const front = this.stage.facing(0.42);
        mover.to(front.at, { turn: front.turn, size: (front.height * 0.94) / PIECE[1], time: 0.7 });
      } else if (step === STEP.read) {
        const [tx, ty, tz] = this.textPlace(view.pieces[i].text);
        mover.to([tx, ty, tz], { turn: FLAT, size: 0, time: 0.3 });
      } else if (i === quoted) {
        mover.to([-3.1, 3.5, deep / 2 + 0.2], { turn: [-5, 14, 0], size: 2.15, time: 1.1 });
      } else if (reads && spot >= 0) {
        mover.to(this.readPlace(spot), { turn: [-5, 12, 0], size: 0.74, wait: spot * 0.14, time: 1, lift: 0.6 });
      } else if (step === STEP.pick || step === STEP.answer) {
        if (spot >= 0 && step === STEP.pick) {
          mover.to([(spot - (this.best.length - 1) / 2) * 3.1, 0.04, deep / 2 + 0.7], { turn: FLAT, size: 1.3, wait: spot * 0.16, time: 1, lift: 1.6 });
        } else {
          mover.to([x * 0.8, y, z * 0.74 - 1.6], { turn: [-90, 0, lean], size: 0.76, time: 0.9 });
        }
      } else {
        mover.to([x, y, z], { turn: [-90, 0, lean], size: 1, wait: step === STEP.cut ? 0.25 + i * 0.05 : 0, time: 0.9, lift: step === STEP.cut ? 0.7 : 0 });
      }
    });
    this.cards.forEach((mover, k) => {
      const shown = step === STEP.index;
      const [x, y, z] = this.cardPlace(k);
      mover.to([x, shown ? y : y - 0.6, z], { turn: [-14, 0, 0], size: shown ? 1 : 0, wait: shown ? k * 0.07 : 0, time: shown ? 0.6 : 0.3 });
    });
    this.words.forEach((mover, w) => {
      const { size } = mover;
      if (step === STEP.words) {
        mover.to([this.wordPlace(w, 1.12), 2, deep / 2 + 1.2], { turn: [-10, 0, 0], size, wait: 0.35, time: 1 });
      } else if (step === STEP.match || step === STEP.score) {
        mover.to([this.wordPlace(w, 1.12), 1.75, back + 0.3], { turn: [-14, 0, 0], size, wait: step === STEP.match ? this.turnOf(w, 0.1, 1.4) : 0, time: 0.9, lift: 1.2 });
      } else {
        // Before the question is cut, its words stand close together like one strip of paper.
        const before = step < STEP.words;
        mover.to([this.wordPlace(w, before ? 1 : 1.12), before ? 2 : 1.75, before ? deep / 2 + 1.2 : back + 0.3], { turn: [-10, 0, 0], size: 0, time: 0.4 });
      }
    });
    const shown = step === STEP.answer && !writes;
    this.lost.forEach((mover, l) => {
      const across = (l - (this.lost.length - 1) / 2) * 2.7;
      mover.to([across, 1.45, shown ? deep / 2 + 1.3 : back], { turn: [-6, 0, 0], size: shown ? Math.min(1, 3.3 / this.lost.length) : 0, wait: shown ? 0.5 + l * 0.15 : 0, time: 0.9 });
    });
    const [x, y, z] = quoted >= 0 ? [3.0, 3.6, deep / 2 + 0.8] : [0, this.lost.length ? 4.5 : 3.5, deep / 2 + 0.8];
    this.reply.to(shown ? [x, y, z] : quoted < 0 && view.quote ? [-3, 3.4, deep / 2 + 0.5] : [0, 3.4, deep / 2 + 0.5],
      { turn: [-5, quoted >= 0 ? -9 : 0, 0], size: shown ? 1 : 0, wait: shown && view.quote ? 1.9 : 0.4, time: 1 });
    if (!this.letter) return;
    this.mindMover.to([reads ? -0.6 : -3.9, 3.6 - HEART, deep / 2 + 0.8], { size: writes ? 1 : 0, wait: writes ? 0.7 : 0, time: writes ? 0.8 : 0.3 });
    this.letter.to([reads ? 3.5 : 1, 3.6, deep / 2 + 0.6], { turn: [-5, reads ? -8 : 0, 0], size: writes ? 1 : 0, wait: writes ? 1 : 0, time: writes ? 0.9 : 0.3 });
  }

  hold(i) {
    this.held = this.held === i ? -1 : i;
    this.stage.resetHand(); // a piece is held up to where the step looks from
    this.#pose();
    this.panel.refresh();
  }

  chooseCard(k) {
    this.card = this.card === k ? -1 : k;
    this.panel.refresh();
  }

  /** What the reader has picked in this step, and to pick it once more in a picture made anew. */
  get chosen() {
    return { card: this.card, held: this.held };
  }

  restore({ card, held }) {
    if (card >= 0) this.chooseCard(card);
    if (held >= 0) this.hold(held);
  }

  tap(ray) {
    if (this.held >= 0) {
      this.hold(this.held);
      return;
    }
    const hit = this.#hit(ray);
    if (hit?.card !== undefined) this.chooseCard(hit.card);
    else if (hit?.piece !== undefined) this.hold(hit.piece);
  }

  over(ray) {
    return this.held >= 0 || this.#hit(ray) !== null;
  }

  #hit(ray) {
    const things = this.pieces.filter(({ node }) => node.visible).map(({ paper }) => paper);
    if (this.step === STEP.index) things.push(...this.cards.map(({ node }) => node));
    return ray.intersectObjects(things, false)[0]?.object.userData ?? null;
  }

  /** When it is the turn of word `w`, in seconds: `each` after the one before, but all of them
   * within `all`, so that a long question takes no longer than a short one. */
  turnOf(w, each, all) {
    return w * Math.min(each, all / this.words.length);
  }

  get settled() {
    const long = { [STEP.index]: 2.6, [STEP.match]: 3.2, [STEP.score]: STACKED, [STEP.answer]: 3 }[this.step] ?? 1.4;
    const written = this.step !== STEP.answer || !this.writing || this.writing.state === "done";
    return written && this.clock > long && this.moving.every(({ t }) => t >= 1);
  }

  /* ---------- drawing ---------- */

  update(dt) {
    this.clock += dt;
    const { step, clock, view, reads, writing } = this;
    for (const mover of this.moving) mover.step(dt);
    this.root.updateMatrixWorld();
    // The cards take turns showing where they lead, until the reader picks one.
    const turn = stillness.matches || clock < 3.4 ? -1 : Math.floor((clock - 3.4) / 1.6) % view.cards.length;
    this.shownCard = step === STEP.index ? (this.card >= 0 ? this.card : turn) : -1;
    const chosen = this.shownCard >= 0 ? view.cards[this.shownCard].pieces : null;
    this.shade.aim((i) => {
      if (i === this.held) return 1;
      if (this.held >= 0) return 0.3;
      if (chosen) return chosen.includes(i) ? 1 : 0.35;
      if (step === STEP.match && clock > 1.6) return view.pieces[i].score > 0 ? 1 : 0.5;
      if (step === STEP.score) return view.pieces[i].score > 0 ? 1 : 0.5;
      if (step === STEP.pick) return this.best.includes(i) ? 1 : 0.35;
      if (reads) return this.best.includes(i) && (!writing.used.length || writing.used.includes(i)) ? 1 : 0.4;
      if (step === STEP.answer) return !writing && view.quote?.piece === i ? 1 : 0.35;
      return 1;
    });
    this.shade.step(5, dt);
    this.towers.aim(() => (step === STEP.score || step === STEP.pick ? 1 : 0));
    this.towers.step(step === STEP.score ? 30 : 7, dt);
    const drawn = step === STEP.match ? clamp((clock - 1.5) / 1.3, 0, 1) : step === STEP.score || step === STEP.pick ? 1 : 0;
    const copied = step === STEP.answer && !writing ? clamp((clock - 1) / 1.1, 0, 1) : 0;
    this.pieces.forEach((mover, i) => {
      mover.paper.userData.front.color.setScalar(this.shade.now[i]);
      mover.marks.draw(drawn);
      mover.repeated.draw(step === STEP.cut ? clamp((clock - 1.6) / 0.6, 0, 1) : 0);
      mover.quote.draw(copied);
      const standing = i === this.held ? 0 : this.towers.now[0];
      mover.tower.visible = standing > 0.01;
      mover.tower.scale.setScalar(Math.max(standing, 1e-3));
      for (const { mesh, rest, word } of mover.blocks) {
        const fallen = step === STEP.score ? clamp((clock - 0.4 - this.turnOf(word, 0.32, 1.25) - (i % 5) * 0.06) / 0.7, 0, 1) : 1;
        mesh.visible = fallen > 0;
        mesh.position.z = rest + (1 - bounce(fallen)) * 3.5 + (1 - fallen) * 0.5;
      }
    });
    this.rack.visible = step === STEP.index || step === STEP.match || step === STEP.score;
    if (this.mind) this.#think(dt);
    this.#drawThreads(dt);
    this.#drawTags();
    this.tags.update(dt);
  }

  #drawThreads(dt) {
    const { step, clock, shownCard: card } = this;
    this.lineFade.aim((i) => {
      const line = this.lines[i];
      if (this.held >= 0) return 0;
      if (step === STEP.index && line.card >= 0) return card < 0 ? 0.32 : line.card === card ? 1 : 0.05;
      return step === STEP.match && line.word >= 0 ? 0.85 : 0;
    });
    this.lineFade.step(6, dt);
    this.wires.mesh.visible = this.lineFade.now.some((fade) => fade > 0.005);
    this.lines.forEach((line, i) => {
      const wait = line.card >= 0 ? 0.6 + line.card * 0.07 : 0.7 + this.turnOf(line.word, 0.12, 1.6);
      const grown = clamp((clock - wait) / 0.9, 0, 1);
      const fade = this.lineFade.now[i];
      this.wires.draw(i, line.card === card && card >= 0 ? 0.034 : line.card >= 0 ? 0.013 : 0.024, fade, 0.35, grown);
      const at = (clock - wait) / 0.9;
      this.wires.flash(i, 0.98, !stillness.matches && fade > 0.1 && at > 0 && at < 1.15 ? 0.9 : 0);
    });
    this.#drawLink();
    this.wires.commit();
  }

  /** The bulb of the AI flickers while it reads and is bright while it writes. */
  #think(dt) {
    const state = this.step === STEP.answer ? this.writing?.state : undefined;
    const flicker = stillness.matches ? 0.8 : 0.65 + 0.35 * Math.sin(this.clock * 6);
    const level = { reading: flicker, searching: flicker, writing: 1, done: 0.7 }[state] ?? 0;
    this.mind.light.aim(() => (this.held < 0 && this.clock > 1.4 ? level : 0));
    this.mind.update(dt);
  }

  /** From the pieces to the AI that reads them, and from there to what it writes. */
  #drawReading() {
    const { step, clock, writing, best, wires, reads, held } = this;
    const last = this.lines.length;
    const on = step === STEP.answer && writing !== null && held < 0;
    const busy = on && !stillness.matches && writing.state !== "done";
    const heart = on ? this.mindMover.node.localToWorld(new THREE.Vector3(0, HEART, 0)).toArray() : null;
    for (let spot = 0; spot < BEST; spot += 1) {
      const i = last + 1 + spot;
      const grown = on && reads && spot < best.length ? clamp((clock - 1.5 - spot * 0.14) / 0.7, 0, 1) : 0;
      const used = !writing?.used.length || writing.used.includes(best[spot]);
      wires.draw(i, used ? 0.028 : 0.014, grown ? (used ? 0.85 : 0.14) : 0, 0.4, grown);
      wires.flash(i, (clock * 0.7 + spot * 0.21) % 1.15, busy && grown === 1 ? 0.9 : 0);
      if (!grown) continue;
      const from = this.pieces[best[spot]].node.localToWorld(new THREE.Vector3(PIECE[0] / 2, 0, 0.03));
      wires.lay(i, from.toArray(), heart, [0, 0.12, 0.25]);
      wires.tint(i, GOLD);
    }
    const writes = on && (writing.state === "writing" || writing.state === "done");
    const grown = writes ? clamp((clock - 2.1) / 0.6, 0, 1) : 0;
    wires.draw(last, 0.035, grown ? 0.95 : 0, 0.4, grown);
    wires.flash(last, (clock * 0.9) % 1.15, busy && grown === 1 ? 0.9 : 0);
    if (on) wires.mesh.visible = true;
    if (!grown) return;
    const to = this.letter.node.localToWorld(new THREE.Vector3(-LETTER[0] / 2, 0, 0.05));
    wires.lay(last, heart, to.toArray(), [0, 0.12, 0.25]);
    wires.tint(last, GOLD);
  }

  /** From the end of the quoted sentence to the answer that repeats it. */
  #drawLink() {
    if (this.writing) {
      this.#drawReading();
      return;
    }
    const { view, step, clock, lines } = this;
    const last = lines.length;
    const strokes = view.quote ? this.pieces[view.quote.piece].quote.strokes : [];
    const grown = step === STEP.answer && strokes.length ? clamp((clock - 2.6) / 0.7, 0, 1) : 0;
    this.wires.draw(last, 0.035, grown > 0 && this.held < 0 ? 0.95 : 0, 0.4, grown);
    if (!grown) return;
    this.wires.mesh.visible = true;
    const { x, y, wide } = strokes.at(-1);
    const from = this.pieces[view.quote.piece].node.localToWorld(new THREE.Vector3(x + wide, y, 0.03));
    const to = this.reply.node.localToWorld(new THREE.Vector3(-2.7, 0.2, 0.05));
    this.wires.lay(last, from.toArray(), to.toArray(), [0, 0.35, 0.3]);
    this.wires.tint(last, GOLD);
  }

  #drawTags() {
    const { step, view, tags, held, clock, reads, writing } = this;
    tags.show(this.doubt, held < 0 && step === STEP.answer && !writing && clock > 3 && !view.answer.abstained && view.answer.missing_words.length > 0);
    if (this.mindTag) {
      this.mindTag.position.set(0, HEART + 1.05, 0);
      this.mindMover.node.localToWorld(this.mindTag.position);
      tags.show(this.mindTag, held < 0 && step === STEP.answer && writing !== null && clock > 1.4);
    }
    this.texts.forEach(({ tag }, t) => {
      const own = view.pieces.map(({ text }, i) => (text === t ? i : -1)).filter((i) => i >= 0);
      const [x, , z] = step === STEP.read ? this.textPlace(t) : this.place(own[0]);
      const last = step === STEP.read ? x : this.place(own.filter((i) => Math.floor(i / this.columns) === Math.floor(own[0] / this.columns)).at(-1))[0];
      tag.position.set((x + last) / 2, 0.05, z + (step === STEP.read ? TEXT[1] / 2 + 0.28 : PIECE[1] / 2 + 0.24));
      tags.show(tag, held < 0 && (step === STEP.read || (step === STEP.cut && clock > 0.7)) && own.length > 0);
    });
    this.pieces.forEach((mover, i) => {
      const { score } = view.pieces[i];
      const spot = this.best.indexOf(i);
      const shown = held < 0 && score > 0 && ((step === STEP.score && clock > STACKED - 0.3) || (step === STEP.pick && spot >= 0 && clock > 0.9));
      tags.write(mover.score, SEARCH.points(score));
      mover.score.position.set(TOWER[0], TOWER[1], mover.height);
      mover.node.localToWorld(mover.score.position);
      tags.show(mover.score, shown);
      const ranked = held < 0 && (step === STEP.pick || reads) && spot >= 0 && clock > 0.9;
      if (ranked) {
        tags.write(mover.rank, reads ? SEARCH.numbered(spot + 1) : SEARCH.rank(spot + 1));
        mover.rank.position.set(-0.5, -PIECE[1] / 2 - 0.22, 0.1);
        mover.node.localToWorld(mover.rank.position);
      }
      tags.show(mover.rank, ranked);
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

/** What a text is called. In the lab it is a file: "여행 일정.txt" is shown as "여행 일정". The title of
 * a post is shown as it is ("Node.js 시작하기"). */
export const nameOf = (name, lab = true) => (lab ? name.replace(/\.[^.]+$/, "") : name);

/** The pieces that are taken out, best first. */
export function bestOf(pieces) {
  return pieces.map((piece, i) => [piece, i]).filter(([{ rank, score }]) => rank !== null && score > 0)
    .sort(([one], [other]) => one.rank - other.rank).slice(0, BEST).map(([, i]) => i);
}

/** Grey for a word of the question that is nowhere, a colour of its own for every other one. The
 * ninth and all after it share one more: a colour used twice would mix up two words. */
export function colorsOf(words) {
  let next = 0;
  return words.map(({ n_pieces: n }) => {
    if (!n) return GREY;
    next += 1;
    return HUES[next - 1] ?? OTHERS;
  });
}

/* ---------- pictures on the cards ---------- */

function blank(width, height, color) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ink = canvas.getContext("2d");
  ink.fillStyle = color;
  ink.fillRect(0, 0, width, height);
  ink.textAlign = "center";
  ink.textBaseline = "middle";
  return { canvas, ink, width, height };
}

function fitted(ink, text, x, y, width, size) {
  let now = size;
  do {
    ink.font = `700 ${now}px ${FONT}`;
    now -= 2;
  } while (now > 10 && ink.measureText(text).width > width);
  ink.fillText(text, x, y);
}

function indexCard({ text, n_pieces: n }) {
  const card = blank(348, 252, "#fdf8ea");
  const { ink } = card;
  ink.fillStyle = "#d8574a";
  ink.fillRect(0, 44, 348, 4);
  ink.fillStyle = "#b9cbe3";
  for (const y of [176, 208]) ink.fillRect(0, y, 348, 2);
  ink.fillStyle = "#241f18";
  fitted(ink, text, 174, 112, 300, 96);
  ink.fillStyle = "#3a342a";
  fitted(ink, SEARCH.inPieces(n), 174, 212, 320, 50);
  return card;
}

function wordCard({ text, cut, n_pieces: n }, color, nothing = SEARCH.nowhere) {
  const card = blank(500, 340, "#fffdf8");
  const { ink } = card;
  ink.fillStyle = color;
  ink.fillRect(0, 0, 500, 34);
  ink.fillStyle = "#1f1b16";
  fitted(ink, text, 250, 128, 440, 108);
  ink.fillStyle = n ? "#3a342a" : "#a02b22";
  fitted(ink, n ? cut.join(" · ") : nothing, 250, 262, 460, 54);
  return card;
}

/** `text` under a coloured bar with a title, 1000 pixels wide. */
function titled(title, text, bad, { height, size }) {
  const page = print(text, { width: 1000, height, size, least: 22, head: 108, margin: 56, paper: bad ? "#fff6f4" : "#f4f9ff", color: "#16202f" });
  const { ink } = page;
  ink.fillStyle = bad ? "#b3261e" : "#1f5fbf";
  ink.fillRect(0, 0, 1000, 112);
  ink.fillStyle = "#ffffff";
  ink.textAlign = "left";
  ink.font = `700 56px ${FONT}`;
  ink.fillText(title, 56, 60);
  return page;
}

const answerCard = ({ text, abstained }) =>
  titled(abstained ? SEARCH.notFound : SEARCH.answerTitle, abstained ? SEARCH.refusal : text, abstained, { height: 648, size: 64 });

/** The letters keep their size while the text grows, until there is no more room. */
function letterCard({ state, text, refused }) {
  const waits = { reading: SEARCH.aiReads, searching: SEARCH.aiSearches }[state];
  return titled(refused ? SEARCH.notFound : SEARCH.aiTitle, waits ?? (refused ? SEARCH.refusal : text), refused, { height: Math.round((1000 * LETTER[1]) / LETTER[0]), size: 46 });
}
