// The SQL editor: a real <textarea>, so typing, selection, undo and input methods are the
// browser's own, with the same text drawn in colour behind it. Only visible lines are drawn.
import { h } from "./dom.js";
import { tokens, toggleComment } from "./sql.js";

const LINE = 20;

export class Editor {
  #tokens = [];
  #starts = [0];
  #error = null; // [from, to]

  /** `onChange` runs after edits, `onCaret` after the caret moves. */
  constructor({ text = "", readOnly = false, label = "SQL", onChange = () => {}, onCaret = () => {} } = {}) {
    this.area = h("textarea", { readOnly, spellcheck: false, autocapitalize: "off", autocomplete: "off", wrap: "off", "aria-label": label });
    this.here = h("div", { class: "here", hidden: readOnly });
    this.code = h("pre", { class: "code" });
    this.numbers = h("pre");
    this.el = h("div", { class: "editor" }, h("div", { class: "gutter", "aria-hidden": "true" }, this.numbers),
      h("div", { class: "layer", "aria-hidden": "true" }, this.here, this.code), this.area);
    this.area.addEventListener("input", () => { this.#error = null; this.#index(); onChange(); });
    this.area.addEventListener("scroll", () => this.draw());
    this.area.addEventListener("selectionchange", () => { this.draw(); onCaret(); });
    if (!readOnly) this.area.addEventListener("keydown", (e) => this.#key(e));
    new ResizeObserver(() => this.draw()).observe(this.el);
    this.text = text;
  }

  get text() { return this.area.value; }
  /** Replaces the document and forgets its undo history. */
  set text(value) {
    this.area.value = value;
    this.area.setSelectionRange(0, 0);
    this.#error = null;
    this.#index();
  }

  #index() {
    const text = this.text;
    this.#tokens = tokens(text);
    this.#starts = [0];
    for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) this.#starts.push(i + 1);
    this.draw();
  }

  lineAt(at) {
    let lo = 0, hi = this.#starts.length;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (this.#starts[mid] <= at) lo = mid; else hi = mid;
    }
    return lo;
  }

  /** 1-based line and column of the caret. */
  get caret() {
    const a = this.area;
    const at = a.selectionDirection === "backward" ? a.selectionStart : a.selectionEnd;
    const line = this.lineAt(at);
    return [line + 1, [...this.text.slice(this.#starts[line], at)].length + 1];
  }

  /** What Execute sends and where it starts: the selection, or everything. */
  get toRun() {
    const { selectionStart: a, selectionEnd: b } = this.area;
    return a === b ? { sql: this.text, base: 0 } : { sql: this.text.slice(a, b), base: a };
  }

  /** Puts the caret at an error and underlines the word there. */
  markError(at) {
    const word = /^\w+|^[^]/.exec(this.text.slice(at));
    this.#error = [at, at + (word?.[0].length ?? 0)];
    this.area.setSelectionRange(at, at);
    const y = this.lineAt(at) * LINE;
    if (y < this.area.scrollTop || y + LINE > this.area.scrollTop + this.area.clientHeight) this.area.scrollTop = y - this.area.clientHeight / 2;
    this.draw();
  }

  clearError() { this.#error = null; this.draw(); }

  draw() {
    const { scrollTop, scrollLeft, clientHeight } = this.area;
    const count = this.#starts.length;
    const first = Math.min(Math.floor(scrollTop / LINE), count - 1);
    const last = Math.min(first + Math.ceil(clientHeight / LINE) + 1, count);
    const from = this.#starts[first];
    const to = last < count ? this.#starts[last] : this.text.length;
    this.code.replaceChildren(...this.#pieces(from, to));
    this.code.style.transform = `translate(${-scrollLeft}px, ${first * LINE - scrollTop}px)`;
    this.numbers.textContent = Array.from({ length: last - first }, (_, i) => first + i + 1).join("\n");
    this.numbers.style.top = `${first * LINE - scrollTop}px`;
    this.here.style.top = `${(this.caret[0] - 1) * LINE - scrollTop}px`;
  }

  #pieces(from, to) {
    const text = this.text, t = this.#tokens, out = [];
    const [bad, badEnd] = this.#error ?? [-1, -1];
    const push = (a, b, kind) => {
      if (a >= b) return;
      for (const cut of [bad, badEnd]) if (cut > a && cut < b) { push(a, cut, kind); push(cut, b, kind); return; }
      const wrong = a >= bad && a < badEnd;
      const s = text.slice(a, b);
      out.push(kind || wrong ? h("span", { class: `${kind} ${wrong ? "wrong" : ""}`, textContent: s }) : s);
    };
    let lo = 0, hi = t.length / 3; // first token ending after `from`
    while (lo < hi) { const mid = (lo + hi) >> 1; if (t[mid * 3 + 1] <= from) lo = mid + 1; else hi = mid; }
    let at = from;
    for (let i = lo * 3; i < t.length && t[i] < to; i += 3) {
      push(at, Math.max(at, t[i]), "");
      push(Math.max(at, t[i]), Math.min(to, t[i + 1]), t[i + 2]);
      at = Math.min(to, t[i + 1]);
    }
    push(at, to, "");
    return out;
  }

  /** Replaces a range as if typed, so that undo works. execCommand is the only way to do that. */
  #replace(from, to, text) {
    this.area.setSelectionRange(from, to);
    if (text) document.execCommand("insertText", false, text);
    else if (from !== to) document.execCommand("delete");
  }

  #mapLines(f) {
    const { selectionStart: a, selectionEnd: b } = this.area;
    const first = this.lineAt(a);
    let last = this.lineAt(b);
    if (last > first && b === this.#starts[last]) last--; // ends before that line's text
    const from = this.#starts[first];
    const to = last + 1 < this.#starts.length ? this.#starts[last + 1] - 1 : this.text.length;
    const old = this.text.slice(from, to);
    const next = f(old.split("\n")).join("\n");
    if (next === old) return;
    this.#replace(from, to, next);
    if (a === b) {
      const at = Math.max(from, a + next.length - old.length);
      this.area.setSelectionRange(at, at);
    } else this.area.setSelectionRange(from, from + next.length);
  }

  #key(e) {
    const a = this.area;
    const ctrl = e.ctrlKey || e.metaKey;
    if (e.isComposing || e.altKey) return;
    if (e.key === "Tab" && !ctrl) {
      if (e.shiftKey) this.#mapLines((lines) => lines.map((l) => l.replace(/^( {1,4}|\t)/, "")));
      else if (this.lineAt(a.selectionStart) !== this.lineAt(a.selectionEnd)) this.#mapLines((lines) => lines.map((l) => (l ? `    ${l}` : l)));
      else {
        const col = a.selectionStart - this.#starts[this.lineAt(a.selectionStart)];
        this.#replace(a.selectionStart, a.selectionEnd, " ".repeat(4 - (col % 4)));
      }
    } else if (e.key === "Enter" && !ctrl) {
      const start = this.#starts[this.lineAt(a.selectionStart)];
      const indent = /^[ \t]*/.exec(this.text.slice(start, a.selectionStart))[0];
      this.#replace(a.selectionStart, a.selectionEnd, `\n${indent}`);
    } else if (e.key === "/" && ctrl) this.#mapLines(toggleComment);
    else if (e.key === "Escape") a.blur(); // Tab indents, so this is the keyboard's way out
    else return;
    e.preventDefault();
  }
}
