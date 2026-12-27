// What stands beside the stage while settings are compared.
import { element } from "/assets/sim/kit.js";
import { bars, legend, pressable, table } from "/assets/sim/panel.js";
import { SETTINGS } from "/assets/sim/text.js";
import { SIZES, spotsOf, STEP } from "/assets/sim/settings.js";

export class SettingsStory {
  constructor(view, scene, picture) {
    this.view = view;
    this.scene = scene;
    this.picture = picture;
    this.renew = () => {};
    const facts = ({ right, in_five: inFive, read }) => ({ right, inFive, read });
    this.facts = {
      picture,
      texts: view.texts.length,
      questions: view.questions.length,
      pieces: SIZES.map((size) => view.pieces[size].length),
      sizes: scene.bySize.map(facts),
      methods: scene.byMethod.map(facts),
    };
  }

  describe(step) {
    const { title, lines } = SETTINGS.steps[step]({ ...this.facts, ...this.#asked() });
    return { title, lines: lines.filter(Boolean) };
  }

  /** What the question on the stage shows: who found the answer, and the word that a small piece
   * lost if that explains why it did not. */
  #asked() {
    const { scene, view } = this;
    const { text, quotes } = view.questions[scene.question];
    const ranks = scene.bySize.map(({ results }) => results[scene.question].rank);
    const holding = (size) => view.pieces[size].filter(({ body }) => spotsOf(body, quotes).length).map(({ body }) => body);
    let lost = "";
    if (ranks[0] !== 1 && ranks[1] === 1) {
      const [small, medium] = [holding("small"), holding("medium")];
      for (const word of text.replace(/[^\p{L}\p{N}\s]/gu, "").split(/\s+/)) {
        for (let n = word.length; n > Math.max(1, lost.length); n -= 1) {
          const start = word.slice(0, n);
          if (medium.some((body) => body.includes(start)) && !small.some((body) => body.includes(start))) lost = start;
        }
      }
    }
    return { question: text, ranks, lost, opening: scene.question === scene.opening };
  }

  extra(step) {
    this.renew = () => {};
    const { sizes, methods, questions } = this.facts;
    const most = Math.max(...sizes.map(({ read }) => read));
    const right = (list, names) => bars(list.map((one, t) => ({ name: names[t], part: one.right / questions, value: SETTINGS.items(one.right) })), "sim-bars wide");
    const sizeNames = SIZES.map((size) => SETTINGS.sizes[size]);
    const parts = {
      [STEP.cut]: () => table([SETTINGS.columnSize, SETTINGS.columnPieces], sizeNames.map((name, t) => [name, SETTINGS.pieces(this.facts.pieces[t])])),
      [STEP.ask]: () => this.#ask(),
      [STEP.exam]: () => this.#with(element("p", "sim-note", SETTINGS.columnRight), right(sizes, sizeNames), this.#lamp()),
      [STEP.read]: () => this.#with(element("p", "sim-note", SETTINGS.columnRead),
        bars(sizes.map(({ read }, t) => ({ name: sizeNames[t], part: read / most, value: SETTINGS.letters(read) })), "sim-bars wide")),
      [STEP.methods]: () => this.#with(element("p", "sim-note", SETTINGS.columnRight), right(methods, Object.values(SETTINGS.methods)), this.#lamp()),
      [STEP.choose]: () => table([SETTINGS.columnSize, SETTINGS.columnRight, SETTINGS.columnRead],
        sizes.map((one, t) => [sizeNames[t], SETTINGS.items(one.right), SETTINGS.letters(one.read)]), 1),
    };
    return parts[step]();
  }

  #with(...nodes) {
    const box = element("div");
    box.append(...nodes);
    return box;
  }

  #ask() {
    const { scene, view } = this;
    const box = element("div");
    const [label, select] = this.#questions(SETTINGS.choose);
    const list = element("ul", "sim-results");
    const rows = SIZES.map((size, t) => {
      const item = element("li");
      const one = pressable("", "", () => (this.picture ? scene.hold(t) : read(shown === t ? -1 : t)));
      const found = element("span", "found");
      one.append(element("span", "name", SETTINGS.sizes[size]), found);
      item.append(one);
      list.append(item);
      return [one, found];
    });
    const answer = element("p", "sim-note");
    // Without the picture the pieces are read here.
    const text = element("p", "sim-reading");
    let shown = -1;
    const read = (t) => {
      shown = t;
      text.hidden = t < 0;
      if (t >= 0) text.replaceChildren(...this.#quoted(scene.bySize[t]));
      this.renew();
    };
    text.hidden = true;
    box.append(label, select, list, text, answer, element("p", "sim-note", this.picture ? SETTINGS.press : SETTINGS.pressPlain));
    let asked = scene.question;
    this.renew = () => {
      if (asked !== scene.question) {
        asked = scene.question;
        shown = -1;
        text.hidden = true;
      }
      select.value = String(scene.question);
      answer.textContent = SETTINGS.answer(view.questions[scene.question].answer);
      const { ranks } = this.#asked();
      rows.forEach(([one, found], t) => {
        found.textContent = SETTINGS.found(ranks[t]);
        found.className = `found ${ranks[t] === 1 ? "good" : ranks[t] ? "late" : "none"}`;
        one.setAttribute("aria-pressed", String((this.picture ? scene.held : shown) === t));
      });
    };
    this.renew();
    return box;
  }

  /** A list to choose a question from, with its label. */
  #questions(text, first = "") {
    const label = element("label", "sim-note", text);
    const select = element("select", "sim-select");
    select.id = "sim-question";
    label.htmlFor = select.id;
    const option = (name, value) => {
      const one = element("option", "", name);
      one.value = String(value);
      return one;
    };
    if (first) select.append(option(first, -1));
    select.append(...this.view.questions.map((question, q) => option(`${q + 1}. ${question.text}`, q)));
    select.addEventListener("change", () => this.scene.choose(Number(select.value)));
    return [label, select];
  }

  /** The piece a setting puts first, with the sentences that hold an answer marked. */
  #quoted({ size, results }) {
    const { first } = results[this.scene.question];
    const { quotes } = this.view.questions[this.scene.question];
    const body = this.view.pieces[size][first]?.body ?? SETTINGS.nothing;
    const parts = [];
    let done = 0;
    for (const [from, to] of spotsOf(body, quotes)) {
      parts.push(body.slice(done, from), element("mark", "", body.slice(from, to)));
      done = to;
    }
    return [...parts, body.slice(done)];
  }

  /** What the lamps mean, and which question a lamp is: not everybody can press the picture. */
  #lamp() {
    const { scene } = this;
    if (!this.picture) return "";
    const [label, select] = this.#questions(SETTINGS.pressLamp, SETTINGS.noLamp);
    const ranks = element("p", "sim-picked");
    ranks.setAttribute("aria-live", "polite");
    this.renew = () => {
      const { question: q, picked, compared, step } = scene;
      select.value = String(picked ? q : -1);
      const names = compared.map(({ size, method }) => (step === STEP.methods ? SETTINGS.methods[method] : SETTINGS.sizes[size]));
      const places = picked ? compared.map(({ results }, t) => `${names[t]} ${SETTINGS.rank(results[q].rank)}`).join(", ") : "";
      if (places === ranks.textContent) return;
      ranks.textContent = places;
      ranks.scrollIntoView({ block: "nearest" }); // on a small laptop it is below the edge
    };
    this.renew();
    return this.#with(legend([["lamp first", SETTINGS.lampFirst], ["lamp five", SETTINGS.lampFive], ["lamp none", SETTINGS.lampNone]]), label, select, ranks);
  }
}
