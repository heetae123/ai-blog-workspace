// What stands beside the stage while an answer is looked for.
import { element, OTHERS, tint } from "./kit.js";
import { pressable } from "./panel.js";
import { SEARCH } from "./text.js";
import { nameOf, STEP } from "./search.js";

const brief = (name) => ([...name].length > 24 ? `${[...name].slice(0, 23).join("").trim()}…` : name); // inside a sentence
const LETTER = /[\p{L}\p{N}]/u;
const HANGUL = /^[가-힣]+$/;
// What can follow a noun: 밥까지 and 밥을 are the same word.
const ENDING = /^(은|는|이|가|을|를|에|의|도|만|과|와|로|으로|에서|에게|한테|까지|부터|처럼|보다|마다|나|이나|랑|이랑|하고|야|이야|요|이요)$/;

export class SearchStory {
  constructor(view, source, scene, picture, lab = true) {
    this.view = view;
    this.scene = scene;
    this.lab = lab;
    this.picture = picture; // false: this computer draws nothing, so the texts stand here
    this.renew = () => {};
    const { words, pieces, answer } = view;
    const best = scene.best.map((i) => ({ i, name: this.name(i), number: pieces[i].number, score: pieces[i].score }));
    const matched = pieces.filter(({ score }) => score > 0).length;
    const plainWords = scene.colors.filter((color) => color === OTHERS).length;
    this.facts = {
      lab,
      picture,
      waiting: !view.query,
      mine: source === "mine",
      texts: view.n_texts,
      drawnTexts: view.texts.length,
      pieces: view.n_pieces,
      drawnPieces: pieces.length,
      titled: pieces.some(({ above }) => above === "title"),
      paged: pieces.some(({ above }) => above === "page"),
      repeats: pieces.some(({ repeated: [from, to] }) => to > from),
      entries: view.n_entries,
      cards: view.cards.length,
      sample: words.find(({ text, cut }) => HANGUL.test(text) && cut.length > 2) ?? { text: "도서관은", cut: ["도", "도서", "서관", "관은"] },
      words,
      colored: words.filter(({ n_pieces: n }) => n).length - plainWords,
      plainWords,
      nowhere: words.filter(({ n_pieces: n }) => n === 0).map(({ text }) => text),
      hidden: this.#hidden(),
      matched: view.n_matched,
      drawnMatched: matched,
      stray: this.#stray(),
      best,
      abstained: answer.abstained,
      missing: answer.missing_words,
      overlap: this.#overlap(answer.missing_words),
      quotedRank: view.quote && pieces[view.quote.piece].rank,
    };
  }

  name(i) {
    return nameOf(this.view.texts[this.view.pieces[i].text].name, this.lab);
  }

  describe(step) {
    const { best } = this.facts;
    const { title, lines } = SEARCH.steps[step]({ ...this.facts, ai: this.scene.writing, best: best.map((one) => ({ ...one, name: brief(one.name) })) });
    return { title, lines: lines.filter(Boolean) };
  }

  extra(step) {
    this.renew = () => {};
    const parts = {
      [STEP.read]: () => this.#names(),
      [STEP.cut]: () => this.#picker(),
      [STEP.index]: () => this.#cards(),
      [STEP.words]: () => this.#words(true),
      [STEP.match]: () => this.#words(false),
      [STEP.score]: () => this.#ranking(),
      [STEP.pick]: () => this.#ranking(),
      [STEP.answer]: () => this.#answer(),
    };
    return parts[step]();
  }

  /** A word of one letter finds only words that begin with it: 밥 does not lead to 아침밥. If the
   * reader asked for nothing else and the texts have such a word, this has to be said. In a longer
   * question it would only confuse: who asks "소풍은 언제 가?" does not look for 멀미가. */
  #hidden() {
    const { words, pieces } = this.view;
    if (words.length !== 1 || words[0].text.length > 1 || !HANGUL.test(words[0].text)) return null;
    const [{ text }] = words;
    for (const { body } of pieces) {
      const other = body.match(/[가-힣]+/g)?.find((word) => word.indexOf(text) > 0);
      if (other) return { word: text, other };
    }
    return null;
  }

  /** A word of a text that got a stroke of the highlighter only because it begins with the same
   * letter. Nobody can tell whether it means the same (받나요, 받습니다) or not (어디서, 어묵); the
   * same noun with another particle is no example, nor is a word that was asked for as well. The
   * longer the word of the question, the clearer. */
  #stray() {
    const { words, pieces } = this.view;
    let best = null;
    for (const { body, marks } of pieces) {
      for (const [from, to, w] of marks) {
        const word = words[w].text;
        // 9시에 is cut into 9 and 시에, so the letter of the stroke need not be its first one.
        if (to - from > 1 || word.length < 3 || body[from] !== word[0] || (from > 0 && LETTER.test(body[from - 1]))) continue;
        if (marks.some(([next]) => next === to)) continue; // the rest of it has the colour of another word
        let end = to;
        while (end < body.length && LETTER.test(body[end])) end += 1;
        const other = body.slice(from, end);
        if (ENDING.test(word.slice(1)) || ENDING.test(other.slice(1))) continue;
        if (HANGUL.test(other) && other.length > 1 && (!best || word.length > best.word.length)) best = { word, other };
      }
    }
    return best;
  }

  /** Letters that got a stroke of the highlighter for a word that no text has: 우 for 우주선. Of
   * several such words the one in the most pieces, which needs an explanation most. The number of
   * a page is no word of the text either, but all of it is marked where it stands over a piece. */
  #overlap(missing) {
    const { words, pieces } = this.view;
    const pages = pieces.flatMap(({ above, body }) => (above === "page" ? [body.split("\n", 1)[0]] : []));
    const found = missing.flatMap((word) => {
      if (pages.includes(word.toLowerCase())) return [];
      const w = words.findIndex(({ text, n_pieces: n }) => n && text.startsWith(word));
      const strokes = pieces.flatMap(({ body, marks }) => marks.filter((mark) => mark[2] === w).map(([from, to]) => body.slice(from, to)));
      const [letters] = strokes.sort((one, other) => other.length - one.length);
      return letters && !letters.includes(word) ? [{ word, letters, n: words[w].n_pieces }] : [];
    });
    return found.sort((one, other) => other.n - one.n)[0] ?? null;
  }

  /** The pieces by name, to look at one closely: not everybody can press the picture. */
  #picker() {
    const { scene, view, picture } = this;
    const box = element("div");
    const label = element("label", "sim-note", picture ? SEARCH.press : SEARCH.pressPlain);
    const select = element("select", "sim-select");
    select.id = "sim-piece";
    label.htmlFor = select.id;
    const option = (text, value) => {
      const one = element("option", "", text);
      one.value = String(value);
      return one;
    };
    select.append(option(picture ? SEARCH.allPieces : SEARCH.noPiece, -1),
      ...view.pieces.map(({ number }, i) => option(SEARCH.part(brief(this.name(i)), number), i)));
    const text = element("div", "sim-reading");
    text.hidden = true;
    select.addEventListener("change", () => {
      const i = Number(select.value);
      if (picture) {
        scene.hold(i < 0 ? scene.held : i);
        return;
      }
      text.hidden = i < 0;
      text.replaceChildren(...(i < 0 ? [] : this.#marked(i, scene.step === STEP.match)));
    });
    box.append(label, select, text);
    if (picture) {
      this.renew = () => {
        select.value = String(scene.held);
      };
      this.renew();
    }
    return box;
  }

  #names() {
    const { texts, n_texts: all } = this.view;
    const list = element("ul", "sim-names");
    list.append(...texts.map(({ name }) => {
      const row = element("li");
      row.append(element("span", "", nameOf(name, this.lab)));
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
    if (!buttons.length) return box;
    box.append(element("p", "sim-note", this.picture ? SEARCH.pressCard : SEARCH.pressCardPlain), chips, where);
    this.renew = () => {
      buttons.forEach((chip, k) => chip.setAttribute("aria-pressed", String(scene.card === k)));
      const card = view.cards[scene.card];
      where.textContent = card ? `${SEARCH.card(card.text)}: ${SEARCH.inPieces(card.n_pieces)}` : "";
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
      row.append(this.#dot(w), text, element("span", "value", word.n_pieces ? SEARCH.shared(word.n_pieces) : SEARCH.nowhere));
      return row;
    }));
    const box = element("div");
    if (this.view.words.length) box.append(element("p", "sim-note", SEARCH.sharing));
    box.append(list);
    if (!cut && this.view.words.length) box.append(this.#picker());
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
      const bar = element("span", "sim-stack");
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

  /** The text of a piece, with the strokes of the highlighter if it got them already. */
  #marked(i, drawn = true) {
    const { body } = this.view.pieces[i];
    const marks = drawn ? this.view.pieces[i].marks : [];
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

  /** The answer, which grows as long as an AI writes it. */
  #answer() {
    const { scene } = this;
    const box = element("div");
    let drawn;
    let buttons = [];
    this.renew = () => {
      if (drawn !== scene.writing) {
        drawn = scene.writing;
        buttons = [];
        box.replaceChildren(...(drawn ? this.#written(drawn, buttons) : [this.#quoted()]));
        box.setAttribute("aria-busy", String(Boolean(drawn) && drawn.state !== "done")); // read out once, not letter by letter
      }
      for (const [one, i] of buttons) one.setAttribute("aria-pressed", String(scene.held === i));
    };
    this.renew();
    return box;
  }

  #quoted() {
    const { answer, quote } = this.view;
    const box = element("div", answer.abstained ? "sim-answer refused" : "sim-answer");
    box.append(element("strong", "", answer.abstained ? SEARCH.notFound : SEARCH.answerTitle), element("p", "", answer.abstained ? SEARCH.refusal : answer.text));
    if (quote) box.append(element("small", "", SEARCH.part(brief(this.name(quote.piece)), this.view.pieces[quote.piece].number)));
    return box;
  }

  /** What the AI has written, and the pieces it names, to be looked at closely. */
  #written({ state, text, refused, used }, buttons) {
    const { scene, view, picture } = this;
    const waits = { reading: SEARCH.aiReads, searching: SEARCH.aiSearches }[state];
    const box = element("div", refused ? "sim-answer refused" : "sim-answer");
    box.append(element("strong", "", refused ? SEARCH.notFound : SEARCH.aiTitle), element("p", "", waits ?? (refused ? SEARCH.refusal : text)));
    if (!used.length) return [box];
    const list = element("ul", "sim-results");
    const reading = element("div", "sim-reading");
    reading.hidden = true;
    list.append(...used.map((i) => {
      const row = element("li");
      const one = pressable("", SEARCH.usedPiece(scene.best.indexOf(i) + 1, brief(this.name(i)), view.pieces[i].number), () => {
        if (picture) {
          scene.hold(i);
        } else {
          reading.hidden = false;
          reading.replaceChildren(...this.#marked(i, false));
        }
      });
      buttons.push([one, i]);
      row.append(one);
      return row;
    }));
    return [box, list, element("p", "sim-note", SEARCH.pressRow), reading];
  }
}
