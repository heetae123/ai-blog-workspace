// Pieces of the panel that several stories use.
import { element } from "./kit.js";
import { SHELL } from "./text.js";

/** What went wrong, in the words of the page around the simulation. Some of these name the button
 * that tries it again: `press`. */
export const said = (error, press) => (typeof error.said === "function" ? error.said(press) : error.said) || SHELL.failed;

/** Rows of a name, a bar (`part` of the whole, 0 to 1) and a value. */
export function bars(rows, className = "sim-bars") {
  const list = element("ul", className);
  list.append(...rows.map(({ name, part, value, mark, on }) => {
    const row = element("li", on ? "on" : "");
    row.append(element("span", "name", name), bar(part), element("span", "value", value));
    if (mark) row.append(element("span", "right", mark));
    return row;
  }));
  return list;
}

export function bar(part) {
  const track = element("span", "sim-track");
  const fill = element("span", "sim-fill");
  fill.style.width = `${Math.min(Math.max(part, 0), 1) * 100}%`;
  track.append(fill);
  return track;
}

/** Rows of a sign and what it means. */
export function legend(rows) {
  const list = element("ul", "sim-legend");
  list.append(...rows.map(([kind, text]) => {
    const row = element("li");
    row.append(element("span", `key ${kind}`), element("span", "", text));
    return row;
  }));
  return list;
}

export function pressable(className, text, onClick) {
  const node = element("button", className, text);
  node.type = "button";
  node.addEventListener("click", onClick);
  return node;
}

/** The first cell of every row names it; row `marked` stands out. */
export function table(columns, rows, marked = -1) {
  const node = element("table", "sim-table");
  const head = element("tr");
  head.append(...columns.map((text) => {
    const cell = element("th", "", text);
    cell.scope = "col";
    return cell;
  }));
  const thead = element("thead");
  thead.append(head);
  const body = element("tbody");
  body.append(...rows.map(([name, ...values], i) => {
    const row = element("tr", i === marked ? "on" : "");
    const title = element("th", "", name);
    title.scope = "row";
    row.append(title, ...values.map((value) => element("td", "", value)));
    return row;
  }));
  node.append(thead, body);
  return node;
}
