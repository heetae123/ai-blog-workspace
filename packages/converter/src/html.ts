/**
 * Document -> sanitized HTML fragment (MODULE_CONTRACTS.md 9.4). The only HTML source is this
 * function: it emits allow-listed tags and attributes from the Document tree and escapes all values.
 */
import { MARK_ORDER, isAllowedHref, isAllowedImageSrc } from "./catalog.js";
import { ConverterError } from "./errors.js";
import type { Document, Mark, Node } from "./types.js";

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => {
    switch (c) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
}

function assetUrl(id: string): string {
  return `/api/v1/assets/${id.toLowerCase()}/download`;
}

function inlineHtml(nodes: Node[]): string {
  let out = "";
  for (const n of nodes) {
    if (n.type === "text") {
      let html = escapeHtml(n.text as string);
      const marks = new Map<string, Mark>((n.marks ?? []).map((m) => [m.type, m]));
      // innermost first
      for (const type of [...MARK_ORDER].reverse()) {
        const m = marks.get(type);
        if (!m) continue;
        switch (type) {
          case "code":
            html = `<code>${html}</code>`;
            break;
          case "underline":
            html = `<u>${html}</u>`;
            break;
          case "strike":
            html = `<s>${html}</s>`;
            break;
          case "italic":
            html = `<em>${html}</em>`;
            break;
          case "bold":
            html = `<strong>${html}</strong>`;
            break;
          case "link": {
            const a = (m.attrs ?? {}) as Record<string, unknown>;
            if (!isAllowedHref(a.href)) throw new ConverterError("A04_DOCUMENT_INVALID", "link href is not allowed");
            const title = typeof a.title === "string" ? ` title="${escapeHtml(a.title)}"` : "";
            html = `<a href="${escapeHtml(a.href)}"${title} rel="noopener noreferrer nofollow" target="_blank">${html}</a>`;
            break;
          }
        }
      }
      out += html;
    } else if (n.type === "hardBreak") {
      out += "<br>";
    } else if (n.type === "mathInline") {
      const latex = escapeHtml(String(n.attrs?.latex));
      out += `<span class="aibw-math" data-latex="${latex}">${latex}</span>`;
    }
  }
  return out;
}

function children(node: Node): string {
  return (node.content ?? []).map(blockHtml).join("\n");
}

function blockHtml(n: Node): string {
  const a = (n.attrs ?? {}) as Record<string, unknown>;
  switch (n.type) {
    case "paragraph":
      return `<p>${inlineHtml(n.content ?? [])}</p>`;
    case "heading": {
      const level = Number(a.level);
      return `<h${level}>${inlineHtml(n.content ?? [])}</h${level}>`;
    }
    case "bulletList":
      return `<ul>\n${children(n)}\n</ul>`;
    case "orderedList": {
      const start = typeof a.start === "number" && a.start !== 1 ? ` start="${a.start}"` : "";
      return `<ol${start}>\n${children(n)}\n</ol>`;
    }
    case "listItem":
      return `<li>${children(n)}</li>`;
    case "taskList":
      return `<ul class="aibw-task-list">\n${children(n)}\n</ul>`;
    case "taskItem": {
      const checked = a.checked === true;
      return `<li data-checked="${checked}"><input type="checkbox" disabled${checked ? " checked" : ""}>${children(n)}</li>`;
    }
    case "blockquote":
      return `<blockquote>\n${children(n)}\n</blockquote>`;
    case "callout": {
      const kind = String(a.kind).toLowerCase();
      return `<div class="aibw-callout aibw-callout-${kind}">\n${children(n)}\n</div>`;
    }
    case "codeBlock": {
      const code = escapeHtml((n.content ?? []).map((c) => c.text ?? "").join(""));
      const cls = typeof a.language === "string" ? ` class="language-${escapeHtml(a.language)}"` : "";
      return `<pre><code${cls}>${code}</code></pre>`;
    }
    case "horizontalRule":
      return "<hr>";
    case "image": {
      let src: string;
      let asset = "";
      if (typeof a.asset_id === "string") {
        src = assetUrl(a.asset_id);
        asset = ` data-asset-id="${escapeHtml(a.asset_id.toLowerCase())}"`;
      } else if (isAllowedImageSrc(a.src)) src = a.src;
      else throw new ConverterError("A04_DOCUMENT_INVALID", "image src is not allowed");
      const title = typeof a.title === "string" ? ` title="${escapeHtml(a.title)}"` : "";
      return `<img src="${escapeHtml(src)}" alt="${escapeHtml(String(a.alt ?? ""))}"${title}${asset}>`;
    }
    case "attachment":
      return `<a class="aibw-attachment" href="${escapeHtml(assetUrl(String(a.asset_id)))}">${escapeHtml(String(a.name))}</a>`;
    case "table": {
      const rows = n.content ?? [];
      const row = (r: Node, tag: "th" | "td"): string =>
        `<tr>${(r.content ?? [])
          .map((c) => {
            const align = c.attrs?.align;
            const cls = typeof align === "string" ? ` class="aibw-align-${align}"` : "";
            return `<${tag}${cls}>${children(c)}</${tag}>`;
          })
          .join("")}</tr>`;
      const head = rows[0] ? `<thead>\n${row(rows[0], "th")}\n</thead>` : "";
      const body = rows.length > 1 ? `\n<tbody>\n${rows.slice(1).map((r) => row(r, "td")).join("\n")}\n</tbody>` : "";
      return `<table>\n${head}${body}\n</table>`;
    }
    case "mathBlock": {
      const latex = escapeHtml(String(a.latex));
      return `<div class="aibw-math-block" data-latex="${latex}">${latex}</div>`;
    }
    case "mermaid":
      return `<pre class="aibw-mermaid">${escapeHtml(String(a.code))}</pre>`;
    case "unsupportedBlock":
      return `<pre class="aibw-unsupported">${escapeHtml(String(a.raw))}</pre>`;
    default:
      throw new ConverterError("A04_DOCUMENT_INVALID", `unexpected node ${n.type}`);
  }
}

export function documentToHtml(document: Document): string {
  return children(document.doc);
}
