// What the simulation needs of the lab around it: where its scenes, its numbers and its links come
// from. The workspace shows the same scenes and hands in its own (frontend/src/modules/a13/simHost.ts).
import { glued, SHELL } from "./text.js";

const PLAYS = { learn: "play-learn.js", search: "play-search.js", settings: "play-settings.js" };
const FILE_TROUBLE = ["PREPARE_FAILED", "NO_FILES"]; // only other files help against these
let failures = 0;

async function api(method, path, body) {
  let response;
  try {
    response = await fetch(path, {
      method,
      cache: "no-store",
      ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }),
    });
  } catch (error) {
    throw Object.assign(new Error("offline"), { said: SHELL.offline });
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || data === null) {
    const { message, code, file } = data?.error ?? {};
    const way = FILE_TROUBLE.includes(code) ? { text: SHELL.toFiles, href: "#/source" } : null;
    throw Object.assign(new Error("refused"), { said: message && glued(message), file, way });
  }
  return data;
}

export const host = {
  lab: true,

  /** The browser remembers a module it could not fetch, so another try needs another address. */
  async load(scene) {
    try {
      return await import(`./${PLAYS[scene]}${failures ? `?r=${failures}` : ""}`);
    } catch (error) {
      failures += 1;
      await api("GET", "/studio/state"); // if the program is off, this says so
      throw error;
    }
  },

  link: (scene) => `#/sim/${scene}`,
  search: (query) => api("POST", "/studio/simulate/search", { query }),
  learning: () => api("GET", "/studio/simulate/learning"),
  settings: () => api("GET", "/studio/simulate/settings"),
};
