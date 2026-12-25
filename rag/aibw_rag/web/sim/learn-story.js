// What stands beside the stage while the network learns: the text of each step and its numbers.
import { element, HUES } from "/assets/sim/kit.js";
import { bar, bars, legend, pressable, table } from "/assets/sim/panel.js";
import { likenesses, mostAlike, ranked, STEP, think } from "/assets/sim/learn.js";
import { count, LEARN, percent } from "/assets/sim/text.js";

export class LearnStory {
  constructor(view, scene, picture) {
    this.view = view;
    this.scene = scene;
    this.picture = picture;
    this.renew = () => {};
    const { first, history, words, cells, problems, find } = view;
    const name = (w) => words[w].text;
    const [start, once, end] = [history[0], history[1], history.at(-1)].map((net) => think(net, first.shown).chances);
    const [guess] = ranked(start);
    const best = find.passages[0];
    const alike = words.map((word, w) => [word, words[mostAlike(view.likeness, w)]]);
    const wrong = alike.find(([word, other]) => word.group !== other.group);
    this.facts = {
      picture,
      words: words.length,
      cells,
      wires: count(words.length * cells * 2),
      problem: first.parts.map((part, i) => (i === first.blank ? "(\u2003\u2003)" : part)).join(" "),
      shown: first.shown.map(name),
      guess: name(guess.word),
      guessPart: percent(guess.chance),
      answer: name(first.answer),
      answerPart: percent(start[first.answer]),
      answerOnce: percent(once[first.answer]),
      answerEnd: percent(end[first.answer]),
      problems: problems.length,
      rightBefore: history[0].right,
      sentences: view.sentences.length,
      rounds: view.rounds,
      exaggerated: 40,
      fresh: view.new,
      rightFresh: history.at(-1).right_new,
      alikeRight: alike.filter(([word, other]) => word.group === other.group).length,
      alikeWrong: wrong?.map(({ text }) => text),
      question: find.question.map(name).join(" "),
      found: best.text,
      like: name(best.pairs.at(-1).like),
    };
  }

  describe(step) {
    const { title, lines } = LEARN.steps[step](this.facts);
    return { title, lines: lines.filter(Boolean) };
  }

  extra(step) {
    this.renew = () => {};
    const parts = {
      [STEP.meet]: () => this.#wireLegend(),
      [STEP.problem]: () => element("p", "sim-problem", this.facts.problem),
      [STEP.signal]: () => this.#wireLegend(),
      [STEP.guess]: () => this.#noted(this.#guesses(0), LEARN.brighter),
      [STEP.correct]: () => this.#correction(),
      [STEP.train]: () => this.#training(),
      [STEP.ask]: () => this.#asking(),
      [STEP.map]: () => this.#map(),
      [STEP.use]: () => this.#passages(),
    };
    return parts[step]();
  }

  #wireLegend() {
    if (!this.picture) return null;
    return legend([["strong", LEARN.legendStrong], ["weak", LEARN.legendWeak], ["thick", LEARN.legendThick]]);
  }

  #rows(chances, amount, answer = -1) {
    const order = ranked(chances);
    const rows = order.slice(0, amount);
    if (answer >= 0 && !rows.some(({ word }) => word === answer)) rows.push(order.find(({ word }) => word === answer));
    return bars(rows.map(({ word, chance }, i) => ({
      name: this.view.words[word].text, part: chance, value: percent(chance), on: i === 0, mark: word === answer ? LEARN.rightAnswer : "",
    })));
  }

  /** `node` with what it does not say itself; about the picture only where there is one. */
  #noted(node, text) {
    const box = element("div");
    box.append(node);
    if (this.picture) box.append(element("p", "sim-note", text));
    return box;
  }

  #guesses(moment) {
    const { history, first } = this.view;
    return this.#rows(think(history[moment], first.shown).chances, 4, first.answer);
  }

  #correction() {
    const box = element("div");
    this.renew = () => {
      const moment = this.scene.corrected ? 1 : 0;
      if (box.dataset.moment === String(moment)) return;
      box.dataset.moment = String(moment);
      box.replaceChildren(element("p", "sim-note", moment ? LEARN.afterOnce : LEARN.beforeOnce), this.#guesses(moment));
    };
    this.renew();
    return box;
  }

  #training() {
    const { history, problems } = this.view;
    const { scene } = this;
    const box = element("div", "sim-training");
    const solved = element("strong");
    const right = element("strong");
    const figures = element("div", "sim-figures");
    const figure = (name, value) => {
      const one = element("p");
      one.append(element("span", "", name), value);
      return one;
    };
    figures.append(figure(LEARN.solved, solved), figure(LEARN.right, right));
    const graph = new Columns(history.map((one) => one.right), problems.length);
    const slider = element("input", "sim-slider");
    slider.type = "range";
    slider.min = "0";
    slider.max = String(history.length - 1);
    slider.step = "1";
    slider.setAttribute("aria-label", LEARN.slider);
    slider.addEventListener("input", () => scene.hold(Number(slider.value) / (history.length - 1)));
    const again = pressable("button secondary", LEARN.replay, () => scene.replay());
    box.append(figures, element("p", "sim-note", LEARN.counted), graph.node, slider, again);
    this.renew = () => {
      const moment = Math.floor(scene.moment + 1e-6);
      const now = history[moment];
      solved.textContent = count(now.solved);
      right.textContent = LEARN.outOf(now.right, problems.length);
      slider.setAttribute("aria-valuetext", `${LEARN.solved} ${solved.textContent}, ${LEARN.right} ${right.textContent}`);
      if (document.activeElement !== slider || !scene.held) slider.value = String(moment);
      graph.point(moment);
    };
    this.renew();
    return box;
  }

  #asking() {
    const { words, history, problems } = this.view;
    const { scene } = this;
    const box = element("div");
    const answer = element("div");
    const samples = element("div", "sim-chips");
    const wanted = [["버스", "달린다"], ["고양이", "잔다"], ["강아지", "간식"], ["토끼", "달린다"]];
    const index = (text) => words.findIndex((word) => word.text === text);
    samples.append(...wanted.map((pair) => pressable("button secondary", pair.join(" + "), () => scene.ask(pair.map(index)))));
    box.append(answer, element("p", "sim-note", this.picture ? LEARN.pickHint : LEARN.pickHintPlain), samples);
    let drawn = "";
    this.renew = () => {
      const { pair } = scene;
      if (drawn === pair.join()) return;
      drawn = pair.join();
      const names = pair.map((w) => words[w].text).join(" + ");
      const parts = [element("p", "sim-problem", names ? `${names} → ?` : "?")];
      if (pair.length === 2) {
        const { chances } = think(history.at(-1), pair);
        parts.push(this.#rows(chances, 3));
        const same = (shown) => [...shown].sort().join() === [...pair].sort().join();
        const practised = problems.some((problem) => same(problem.slice(0, 2)));
        const possible = words.some((_, w) => scene.isKnown(pair, w));
        parts.push(element("p", "sim-note", practised ? LEARN.practised : possible ? LEARN.fresh : LEARN.nonsense));
      } else {
        parts.push(element("p", "sim-note", LEARN.pickOne));
      }
      answer.replaceChildren(...parts);
    };
    this.renew();
    return box;
  }

  #map() {
    const { scene } = this;
    if (!this.picture) return this.#alikeTable();
    const box = element("div");
    const choice = element("div", "sim-switch");
    const buttons = [[LEARN.before, 0], [LEARN.after, 1]].map(([text, at]) => [pressable("button secondary", text, () => scene.showMap(at)), at]);
    choice.append(...buttons.map(([one]) => one));
    const groups = element("ul", "sim-legend dots");
    groups.append(...this.view.groups.map((name, g) => {
      const row = element("li");
      const dot = element("span", "key dot");
      dot.style.background = HUES[g];
      row.append(dot, element("span", "", name));
      return row;
    }));
    const closer = element("p", "sim-note", LEARN.closer);
    box.append(choice, closer, groups, legend([["alike", LEARN.legendAlike]]), element("p", "sim-note", LEARN.flattened(this.view.cells, this.view.places_share)));
    this.renew = () => {
      closer.hidden = scene.mapAt !== 0;
      for (const [one, at] of buttons) one.setAttribute("aria-pressed", String(scene.mapAt === at));
    };
    this.renew();
    return box;
  }

  /** Instead of the picture: the word that is most like each word. */
  #alikeTable() {
    const { words, history } = this.view;
    const [before, after] = [history[0], history.at(-1)].map(({ a }) => {
      const likeness = likenesses(a);
      return words.map((_, w) => words[mostAlike(likeness, w)].text);
    });
    return table([LEARN.word, `${LEARN.nearest} (${LEARN.before})`, `${LEARN.nearest} (${LEARN.after})`], words.map(({ text }, w) => [text, before[w], after[w]]));
  }

  #passages() {
    const { find } = this.view;
    const { scene } = this;
    const box = element("div");
    const list = element("ul", "sim-passages");
    const rows = find.passages.map((passage, i) => {
      const item = element("li");
      const one = pressable("", "", () => scene.choosePassage(i));
      one.append(element("span", "name", passage.text), bar(passage.score), element("span", "value", percent(Math.max(passage.score, 0))));
      item.append(one);
      list.append(item);
      return one;
    });
    box.append(element("p", "sim-problem", `${LEARN.question}: ${this.facts.question}`), element("p", "sim-note", LEARN.likeness), list);
    this.renew = () => rows.forEach((one, i) => one.setAttribute("aria-pressed", String(scene.passage === i)));
    this.renew();
    return box;
  }
}

/** A column for every recorded moment of the training; those behind the current one are filled. */
class Columns {
  constructor(values, top) {
    this.node = element("div", "sim-columns");
    this.node.setAttribute("role", "img");
    this.node.setAttribute("aria-label", LEARN.graphLabel);
    this.columns = values.map((value) => {
      const column = element("span");
      column.style.height = `${Math.max((value / top) * 100, 1)}%`;
      return column;
    });
    this.node.append(...this.columns);
  }

  point(now) {
    this.columns.forEach((column, i) => {
      column.classList.toggle("done", i <= now);
      column.classList.toggle("now", i === now);
    });
  }
}
