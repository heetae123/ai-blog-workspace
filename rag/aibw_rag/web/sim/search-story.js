// What stands beside the stage while an answer is looked for.
import { element, tint } from "/assets/sim/kit.js";
import { pressable } from "/assets/sim/panel.js";
import { SEARCH } from "/assets/sim/text.js";
import { STEP } from "/assets/sim/search.js";

const plain = (name) => name.replace(/\.[^.]+$/, "");
const brief = (name) => (name.length > 24 ? `${name.slice(0, 23).trim()}…` : name); // inside a sentence
const LETTER = /[\p{L}\p{N}]/u;
const HANGUL = /^[가-힣]+$/;

export class SearchStory {
  constructor(view, source, scene, picture) {
    this.view = view;
    this.scene = scene;
    this.picture = picture; // false: this computer draws nothing, so the texts stand here
    this.renew = () => {};
    const { words, pieces, answer } = view;
    const best = scene.best.map((i) => ({ i, name: this.name(i), number: pieces[i].number, score: pieces[i].score }));
    const matched = pieces.filter(({ score }) => score > 0).length;
    this.facts = {
      mine: source === "mine",
      texts: view.n_texts,
      drawnTexts: view.texts.length,
      pieces: view.n_pieces,
      drawnPieces: pieces.length,
      repeats: pieces.some(({ repeated }) => repeated > 0),
      entries: view.n_entries,
      cards: view.cards.length,
      sample: words.find(({ cut }) => cut.length > 2) ?? { text: "도서관은", cut: ["도", "도서", "서관", "관은"] },
      words,
      nowhere: words.filter(({ n_pieces: n }) => n === 0).map(({ text }) => text),
      matched: view.n_matched,
      drawnMatched: matched,
      stray: this.#stray(),
      best,
      abstained: answer.abstained,
      missing: answer.missing_words,
    };
  }

  name(i) {
    return plain(this.view.texts[this.view.pieces[i].text].name);
  }

  describe(step) {
    const { best } = this.facts;
    const { title, lines } = SEARCH.steps[step]({ ...this.facts, best: best.map((one) => ({ ...one, name: brief(one.name) })) });
    return { title, lines: lines.filter(Boolean) };
  }

  extra(step) {
    this.renew = () => {};
    const parts = {
      [STEP.read]: () => this.#names(),
      [STEP.cut]: () => this.#note(SEARCH.press),
      [STEP.index]: () => this.#cards(),
      [STEP.words]: () => this.#words(true),
      [STEP.match]: () => this.#words(false),
      [STEP.score]: () => this.#ranking(),
      [STEP.pick]: () => this.#ranking(),
      [STEP.answer]: () => this.#answer(),
    };
    return parts[step]();
  }

  /** A word of a text that got a stroke of the highlighter although it is another word: it only
   * begins with the same letter. The longer the word of the question, the clearer the example. */
  #stray() {
    const { words, pieces } = this.view;
    let best = null;
    for (const { body, marks } of pieces) {
      for (const [from, to, w] of marks) {
        const word = words[w].text;
        if (to - from > 1 || word.length < 3 || (from > 0 && LETTER.test(body[from - 1]))) continue;
        let end = to;
        while (end < body.length && LETTER.test(body[end])) end += 1;
        const other = body.slice(from, end);
        if (HANGUL.test(other) && other.length > 1 && (!best || word.length > best.word.length)) best = { word, other };
      }
    }
    return best;
  }

  #note(text) {
    return element("p", "sim-note", this.picture ? text : "");
  }

  #names() {
    const { texts, n_texts: all } = this.view;
    const list = element("ul", "sim-names");
    list.append(...texts.map(({ name }) => {
      const row = element("li");
      row.append(element("span", "", plain(name)));
      return row;
    }));
    if (all > texts.length) list.append(element("li", "", SEARCH.more(all - texts.length)));
    return list;
  }

  #cards() {
    const { scene, view } = this;
    const box = element("div");
    const chips = element("div", "sim-chips small");
    const buttons = view.cards.map(({ text }, k) => pressable("button secondary", text, () => scene.chooseCard(k)));
    chips.append(...buttons);
    const where = element("p", "sim-note");
    where.setAttribute("aria-live", "polite");
    box.append(element("p", "sim-note", SEARCH.pressCard), chips, where);
    this.renew = () => {
      buttons.forEach((chip, k) => chip.setAttribute("aria-pressed", String(scene.card === k)));
      const card = view.cards[scene.card];
      where.textContent = card ? `‘${card.text}’: ${SEARCH.inPieces(card.n_pieces)}` : "";
    };
    this.renew();
    return box;
  }

  #dot(w) {
    const dot = element("span", "key dot");
    dot.style.background = this.scene.colors[w];
    return dot;
  }

  #words(cut) {
    const list = element("ul", "sim-words");
    list.append(...this.view.words.map((word, w) => {
      const row = element("li");
      const text = element("span", "name");
      text.append(element("strong", "", word.text));
      if (cut && word.n_pieces) text.append(element("small", "", word.cut.join(" · ")));
      row.append(this.#dot(w), text, element("span", "value", word.n_pieces ? SEARCH.inPieces(word.n_pieces) : SEARCH.nowhere));
      return row;
    }));
    const box = element("div");
    box.append(list, this.#note(cut ? "" : SEARCH.press));
    return box;
  }

  #ranking() {
    const { view, scene } = this;
    const { best } = this.facts;
    const top = best[0]?.score ?? 1;
    const box = element("div");
    const list = element("ol", "sim-ranking");
    const text = element("div", "sim-reading");
    text.hidden = true;
    const buttons = best.map(({ i, name, number, score }, spot) => {
      const row = element("li");
      const one = pressable("", "", () => {
        if (this.picture) {
          scene.hold(i);
        } else {
          text.hidden = false;
          text.replaceChildren(...this.#marked(i));
        }
      });
      const bar = element("span", "stack");
      view.pieces[i].parts.forEach((part, w) => {
        if (part <= 0) return;
        const piece = element("span");
        piece.style.width = `${(part / top) * 100}%`;
        piece.style.background = scene.colors[w];
        piece.title = `${view.words[w].text} ${SEARCH.points(part)}`;
        bar.append(piece);
      });
      one.append(element("span", "rank", SEARCH.rank(spot + 1)), this.#place(name, number),
        element("span", "value", SEARCH.points(score)), bar);
      row.append(one);
      list.append(row);
      return [one, i];
    });
    const legend = element("ul", "sim-legend dots");
    legend.append(...view.words.flatMap((word, w) => {
      if (!word.n_pieces) return [];
      const row = element("li");
      row.append(this.#dot(w), element("span", "", word.text));
      return [row];
    }));
    box.append(legend, list, element("p", "sim-note", best.length ? SEARCH.pressRow : ""), text);
    this.renew = () => {
      for (const [one, i] of buttons) one.setAttribute("aria-pressed", String(scene.held === i));
    };
    this.renew();
    return box;
  }

  /** Name and number of a piece in one line; only a long name is cut short. */
  #place(name, number) {
    const place = element("span", "name");
    place.append(element("span", "file", name), element("span", "", SEARCH.part("", number)));
    return place;
  }

  /** The text of a piece with the strokes of the highlighter. */
  #marked(i) {
    const { body, marks } = this.view.pieces[i];
    const parts = [];
    let at = 0;
    for (const [from, to, w] of marks) {
      const stroke = element("mark", "", body.slice(from, to));
      stroke.style.background = tint(this.scene.colors[w]);
      parts.push(body.slice(at, from), stroke);
      at = to;
    }
    return [...parts, body.slice(at)];
  }

  #answer() {
    const { answer, quote } = this.view;
    const box = element("div", answer.abstained ? "sim-answer refused" : "sim-answer");
    box.append(element("strong", "", answer.abstained ? SEARCH.notFound : SEARCH.answerTitle), element("p", "", answer.abstained ? SEARCH.refusal : answer.text));
    if (quote) box.append(element("small", "", SEARCH.part(brief(this.name(quote.piece)), this.view.pieces[quote.piece].number)));
    return box;
  }
}
