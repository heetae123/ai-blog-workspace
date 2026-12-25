import { element } from "/assets/sim/kit.js";
import { SearchScene } from "/assets/sim/search.js";
import { SearchStory } from "/assets/sim/search-story.js";
import { SEARCH } from "/assets/sim/text.js";

const FIRST = "도서관은 몇 시에 닫아?"; // when nobody has asked anything yet
const LONGEST = 200; // letters of a question; the server accepts no more

export async function create({ stage, api, refresh, options, request, restart }) {
  const look = (query) => api("POST", "/studio/simulate/search", { query });
  const asked = options.query || FIRST;
  const view = request.view ?? (await look(asked.slice(0, LONGEST)));
  const scene = new SearchScene(stage, view, { refresh });
  const story = new SearchStory(view, view.source, scene, stage.renderer !== null);
  return {
    length: scene.length,
    tools: questionBar(view, look, (next) => restart({ view: next }), !request.view && asked.length > LONGEST),
    describe: (step) => story.describe(step),
    extra: (step) => story.extra(step),
    renew: () => story.renew(),
    enter: (step, snap) => scene.enter(step, snap),
    update: (dt, time) => scene.update(dt, time),
    tap: (ray) => scene.tap(ray),
    over: (ray) => scene.over(ray),
    get settled() {
      return scene.settled;
    },
    dispose: () => scene.dispose(),
  };
}

/** The question on the stage; another one can be typed. A failure is told here and the stage
 * keeps what it shows. */
function questionBar(view, look, show, shortened) {
  const form = element("form", "sim-question");
  const label = element("label", "", SEARCH.asked);
  const input = element("input");
  input.type = "text";
  input.maxLength = LONGEST;
  input.value = view.query;
  input.autocomplete = "off";
  input.id = "sim-query";
  label.htmlFor = input.id;
  const button = element("button", "button primary", SEARCH.ask);
  const note = element("p", "sim-note", [view.source === "mine" ? SEARCH.usesMine : SEARCH.usesExample, shortened ? SEARCH.shortened(LONGEST) : ""].join(" "));
  note.setAttribute("role", "status");
  label.className = "sim-unseen";
  form.append(label, input, button, note);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const query = input.value.trim();
    note.classList.remove("problem");
    if (!query) {
      note.textContent = SEARCH.empty;
      note.classList.add("problem");
      input.focus();
      return;
    }
    button.disabled = true;
    button.textContent = SEARCH.asking;
    try {
      show(await look(query));
    } catch (error) {
      note.textContent = error.said;
      note.classList.add("problem");
    } finally {
      button.disabled = false;
      button.textContent = SEARCH.ask;
    }
  });
  return form;
}
