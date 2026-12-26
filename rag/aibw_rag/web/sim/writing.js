// In the workspace an AI reads the pieces and writes the answer. This turns what is known of that
// answer into what the picture shows of it.

const STATES = { SEARCHING: "searching", WRITING: "writing", DONE: "done" };

/** `answer`: what the workspace said last (docs/contracts/schemas/AskAnswer.json), null before it
 * said anything. `best`: the pieces that were taken out, best first. The result is null when the
 * AI does not write after all; the best sentence is quoted then.
 *   state      reading, searching (once more, with other words), writing or done
 *   text       as it is read: " [1]" is the number of a piece
 *   used       the pieces the finished answer names
 *   elsewhere  why the picture does not have the pieces it is made from: "words" (other words led
 *              to them) or "changed" (the posts did, since it was written); "" if it has them */
export function writingOf(answer, pieces, best) {
  if (!answer) return { state: "reading", text: "", refused: false, elsewhere: "", used: [] };
  if (answer.trouble) return null;
  const { sources, text, other_words: words } = answer;
  const shown = sources.every(({ n, text: own }) => pieces[best[n - 1]]?.body.includes(own));
  const elsewhere = words ? "words" : shown ? "" : "changed";
  return {
    state: STATES[answer.state] ?? (words ? "searching" : "reading"),
    // Brackets that belong to the text come as \[1]. Next to these the numbers would read like code.
    text: text.replace(/(?<=[^\\\s])(?:\[\d\])+/g, " $&").replace(/\\(?=\[\d\])/g, ""),
    refused: answer.result === "NOT_IN_POSTS",
    elsewhere,
    used: elsewhere ? [] : sources.filter(({ cited }) => cited).map(({ n }) => best[n - 1]),
  };
}
