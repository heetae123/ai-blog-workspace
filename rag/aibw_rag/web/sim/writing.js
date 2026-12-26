// In the workspace an AI reads the pieces and writes the answer. This turns what is known of that
// answer into what the picture shows of it.

const STATES = { SEARCHING: "searching", WRITING: "writing", DONE: "done" };

/** `answer`: what the workspace said last (docs/contracts/schemas/AskAnswer.json), null before it
 * said anything. `best`: the pieces that were taken out, best first. The result is null when the
 * AI does not write after all; the best sentence is quoted then.
 *   state   reading, searching (once more, with other words), writing or done
 *   used    the pieces the finished answer names
 *   again   it is made from pieces that other words led to; the picture does not have these */
export function writingOf(answer, pieces, best) {
  if (!answer) return { state: "reading", text: "", refused: false, again: false, used: [] };
  if (answer.trouble) return null;
  const { sources, text } = answer;
  const again = sources.some(({ n, text: own }) => !pieces[best[n - 1]]?.body.includes(own));
  const state = STATES[answer.state] ?? (again ? "searching" : "reading");
  return {
    state,
    text,
    refused: answer.result === "NOT_IN_POSTS",
    again,
    used: again ? [] : sources.filter(({ cited }) => cited).map(({ n }) => best[n - 1]),
  };
}
