import { element } from "./kit.js";
import { said } from "./panel.js";
import { bestOf, SearchScene, STEP } from "./search.js";
import { SearchStory } from "./search-story.js";
import { SEARCH } from "./text.js";
import { writingOf } from "./writing.js";

const FIRST = "도서관은 몇 시에 닫아?"; // about the example texts, when nobody has asked anything yet
const LONGEST = 200; // letters of a question; the server accepts no more

/** `view` is given when the question was asked on this page: the server has answered it already.
 * Which texts it is about is what the server says: they may have been changed in another window.
 *
 * Where an AI writes the answer (in the workspace), host.writing(question) has what is known of
 * it in `now` and calls what listen() was given whenever that changes. */
export async function create({ stage, refresh, options, view: answered, restart }) {
  const { host } = options;
  const look = (query) => host.search(query);
  const asked = [...(options.query || "")]; // letters, so that no emoji is cut in two
  let view = answered ?? (await look(asked.slice(0, LONGEST).join("") || null));
  // Nobody can guess a question that fits the reader's own texts: they are shown without one.
  if (!view.query && view.source === "example") view = await look(FIRST);
  const live = view.query && view.source === "mine" ? host.writing?.(view.query) : undefined;
  const best = bestOf(view.pieces);
  const writing = () => (live ? writingOf(live.now, view.pieces, best) : null);
  const scene = new SearchScene(stage, view, { refresh, lab: host.lab }, writing());
  const story = new SearchStory(view, view.source, scene, stage.renderer !== null, host.lab);
  const stop = live?.listen(() => {
    scene.wrote(writing());
    refresh();
  });

  const notes = [view.source === "mine" ? SEARCH.usesMine : view.chosen === "mine" ? SEARCH.noneOfMine : SEARCH.usesExample];
  if (!view.query) notes.push(SEARCH.askOwn);
  if (view.method !== "keyword") notes.push(SEARCH.onlyKeyword);
  if (!answered && asked.length > LONGEST) notes.push(SEARCH.shortened(LONGEST));
  const tools = questionBar(view.query, look, restart, notes.join(" "), options.broken);
  return {
    length: scene.length,
    start: answered ? STEP.words : 0, // the texts are read already: a new question begins here
    // The question may be another one than that with which the page was opened.
    end: view.query ? host.end && { text: host.end.text, run: () => host.end.run(view.query) }
      : { text: SEARCH.write, run: () => tools.querySelector("input").focus() },
    tools,
    describe: (step) => story.describe(step),
    extra: (step) => story.extra(step),
    leads: (step) => step === STEP.answer,
    renew: () => story.renew(),
    enter: (step, snap) => scene.enter(step, snap),
    update: (dt, time) => scene.update(dt, time),
    tap: (ray) => scene.tap(ray),
    over: (ray) => scene.over(ray),
    get settled() {
      return scene.settled;
    },
    get busy() {
      return scene.held >= 0;
    },
    get chosen() {
      return scene.chosen;
    },
    restore: (chosen) => scene.restore(chosen),
    hide: () => scene.hide(),
    dispose: () => {
      stop?.();
      scene.dispose();
    },
  };
}

/** The question on the stage; another one can be typed. A failure is told here and the stage
 * keeps what it shows; a text that cannot be read is told to `broken` as well. */
function questionBar(question, look, show, about, broken) {
  const form = element("form", "sim-question");
  const label = element("label", "sim-unseen", SEARCH.asked);
  const input = element("input");
  input.type = "text";
  input.maxLength = LONGEST;
  input.value = question;
  input.autocomplete = "off";
  input.id = "sim-query";
  label.htmlFor = input.id;
  const button = element("button", "button primary", SEARCH.ask);
  const note = element("p", "sim-note", about);
  note.setAttribute("role", "status");
  form.append(label, input, button, note);
  const say = (text, problem = false) => {
    if (note.textContent !== text) note.textContent = text; // or it is read out with every letter
    note.classList.toggle("problem", problem);
  };
  let waiting = false;
  // What was pasted may have been cut without a word.
  input.addEventListener("input", () => {
    if (!waiting) say(input.value.length < LONGEST ? about : SEARCH.full(LONGEST));
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (waiting) return;
    const query = input.value.trim();
    if (!query) {
      say(SEARCH.empty, true);
      input.focus();
      return;
    }
    waiting = true;
    say(about);
    button.setAttribute("aria-disabled", "true"); // `disabled` would throw the focus away
    button.textContent = SEARCH.asking;
    try {
      show(query, await look(query));
    } catch (error) {
      if (error.file) broken?.(error.file);
      say(said(error, SEARCH.ask), true);
    }
    waiting = false;
    button.removeAttribute("aria-disabled");
    button.textContent = SEARCH.ask;
  });
  return form;
}
