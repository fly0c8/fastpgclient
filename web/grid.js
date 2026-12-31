// The result grid. Only the cells on screen exist in the page, so size hardly matters.
import { h, onDrag } from "./dom.js";
import { toTsv } from "./sql.js";

const ROW = 22;
const PAD = 17; // cell padding and a border
const MAX_HEIGHT = 8e6; // browsers misplace things in much taller elements
const NUMERIC = new Set([20, 21, 23, 26, 700, 701, 1700]);

const clamp = (n, lo, hi) => Math.max(lo, Math.min(n, hi));
const oneLine = (s) => (s.length > 400 ? s.slice(0, 400) : s).replace(/[\x00-\x1f]/g, " ");

let charWidth = 0;
function measure(el) {
  if (charWidth) return charWidth;
  const probe = h("span", { textContent: "0".repeat(100) });
  probe.style.cssText = "position:absolute;visibility:hidden";
  el.append(probe);
  charWidth = probe.getBoundingClientRect().width / 100;
  probe.remove();
  return charWidth;
}

export class Grid {
  table = { cols: [], rows: [] };
  /** Typed texts of the row being added, or null. */
  draft = null;
  sort = "";
  desc = false;
  row = 0;
  col = 0;
  #anchor = [0, 0];
  #x = [0]; // left edge of each column, and the right edge of the last

  #sized = new Set(); // columns resized by hand

  /** `onHeader(col)` runs on a header click, `onEdit(row, col)` on double-click, Enter and F2. */
  constructor({ onHeader, onEdit = () => {}, label = "Rows" } = {}) {
    this.onHeader = onHeader;
    this.titles = h("div", { class: "slide" });
    this.head = h("div", { class: "head" }, this.titles);
    this.gutter = h("div", { class: "gutter" });
    this.view = h("div");
    this.sizer = h("div");
    this.cells = h("div", { class: "cells" }, this.sizer, this.view);
    this.el = h("div", { class: "grid", tabIndex: 0, role: "grid", "aria-label": label }, h("div", { class: "corner" }), this.head, this.gutter, this.cells);
    this.cells.addEventListener("scroll", () => this.draw());
    this.cells.addEventListener("pointerdown", (e) => this.#press(e));
    this.cells.addEventListener("dblclick", (e) => { if (e.target !== this.input && this.#onCells(e)) onEdit(this.row, this.col); });
    this.el.addEventListener("keydown", (e) => this.#key(e, onEdit));
    new ResizeObserver(() => this.draw()).observe(this.cells);
  }

  get count() { return this.table.rows.length + (this.draft ? 1 : 0); }

  /** Shows `table`. `keep` holds on to widths, scrolling and selection if the columns match. */
  show(table, keep = false) {
    const same = keep && table.cols.length === this.table.cols.length && table.cols.every((c, i) => c.name === this.table.cols[i].name);
    this.table = table;
    const old = this.#x;
    this.#fit();
    if (same) {
      // Hold on to widths set by hand; let the others grow for longer values but not jump back.
      const fitted = this.#x;
      this.#x = [0];
      table.cols.forEach((_, i) => {
        const before = old[i + 1] - old[i];
        this.#x.push(this.#x[i] + (this.#sized.has(i) ? before : Math.max(before, fitted[i + 1] - fitted[i])));
      });
    } else {
      this.#sized.clear();
      this.cells.scrollTo(0, 0);
      this.row = this.col = 0;
    }
    this.select(this.row, this.col);
  }

  /** Sizes columns from their first rows; numbers from every row, as a cut-off number reads as another one. */
  #fit() {
    const cw = this.el.isConnected ? measure(this.el) : 8;
    this.#x = [0];
    const max = this.table.cols.length === 1 ? 200 : 48; // room for EXPLAIN
    this.table.cols.forEach((c, i) => {
      let w = Math.max(c.name.length + 2, 4);
      const n = NUMERIC.has(c.oid) ? this.table.rows.length : Math.min(this.table.rows.length, 200);
      for (let r = 0; r < n; r++) w = Math.max(w, this.table.rows[r][i]?.length ?? 4);
      this.#x.push(this.#x[i] + Math.ceil(Math.min(w, max) * cw) + PAD);
    });
  }

  // Past MAX_HEIGHT the scroll bar covers more than one pixel of rows per pixel.
  get #height() { return this.count * ROW; }
  get #top() {
    const { scrollTop, clientHeight } = this.cells;
    const real = this.#height;
    return real <= MAX_HEIGHT ? scrollTop : (scrollTop / (MAX_HEIGHT - clientHeight)) * (real - clientHeight);
  }
  set #top(y) {
    const { clientHeight } = this.cells;
    const real = this.#height;
    this.cells.scrollTop = real <= MAX_HEIGHT ? y : (y / (real - clientHeight)) * (MAX_HEIGHT - clientHeight);
  }

  #colAt(x) {
    let lo = 0, hi = this.table.cols.length;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (this.#x[mid] <= x) lo = mid; else hi = mid; }
    return lo;
  }

  draw() {
    const { cols, rows } = this.table;
    const { scrollTop, scrollLeft, clientWidth, clientHeight } = this.cells;
    const width = this.#x.at(-1);
    this.sizer.style.width = `${width}px`;
    this.sizer.style.height = `${Math.min(this.#height, MAX_HEIGHT)}px`;
    const top = this.#top;
    const shift = scrollTop - top; // from a row's place in the table to its place in the page
    const r0 = Math.max(0, Math.floor(top / ROW) - 4);
    const r1 = Math.min(this.count, Math.ceil((top + clientHeight) / ROW) + 4);
    const c0 = this.#colAt(scrollLeft);
    const c1 = cols.length ? this.#colAt(scrollLeft + clientWidth) + 1 : 0;
    const [ra, rb] = [Math.min(this.row, this.#anchor[0]), Math.max(this.row, this.#anchor[0])];
    const [ca, cb] = [Math.min(this.col, this.#anchor[1]), Math.max(this.col, this.#anchor[1])];
    const cells = [], numbers = [], titles = [];
    for (let r = r0; r < r1; r++) {
      const isNew = r === rows.length;
      const y = `${r * ROW + shift}px`;
      const number = h("div", { textContent: isNew ? "new" : r + 1 });
      number.style.top = `${r * ROW - top}px`;
      numbers.push(number);
      if (r % 2) {
        const stripe = h("div", { class: "stripe" });
        stripe.style.top = y;
        stripe.style.width = `${Math.max(width, clientWidth)}px`;
        cells.push(stripe);
      }
      for (let c = c0; c < c1; c++) {
        const v = isNew ? this.draft[c] : rows[r][c];
        let cls = "cell";
        if (v === null) cls += " null"; else if (NUMERIC.has(cols[c].oid) && !isNew) cls += " right";
        if (r >= ra && r <= rb && c >= ca && c <= cb) cls += " on";
        if (r === this.row && c === this.col) cls += " at";
        const cell = h("div", { class: cls, textContent: v === null ? (isNew ? "default" : "NULL") : oneLine(v) });
        cell.style.cssText = `top:${y};left:${this.#x[c]}px;width:${this.#x[c + 1] - this.#x[c]}px`;
        cells.push(cell);
      }
    }
    for (let c = c0; c < c1; c++) {
      const edge = h("i");
      const arrow = this.sort === cols[c].name ? (this.desc ? " ▾" : " ▴") : "";
      const title = h("div", { class: "title", title: cols[c].name, textContent: cols[c].name + arrow });
      title.append(edge);
      title.style.left = `${this.#x[c]}px`;
      title.style.width = `${this.#x[c + 1] - this.#x[c]}px`;
      title.onclick = (e) => { if (e.target !== edge) this.onHeader?.(c); };
      titles.push(title);
    }
    this.view.replaceChildren(...cells);
    this.gutter.replaceChildren(...numbers);
    if (!this.sizing) this.titles.replaceChildren(...titles);
    this.titles.style.transform = `translateX(${-scrollLeft}px)`;
    if (!this.sizing) titles.forEach((t, i) => onDrag(t.lastChild, (e) => this.#resize(c0 + i, e, t)));
    if (this.input) this.#place();
  }

  #resize(col, e, title) {
    const x = e.clientX - this.cells.getBoundingClientRect().left + this.cells.scrollLeft;
    const by = Math.max(x, this.#x[col] + 24) - this.#x[col + 1];
    for (let i = col + 1; i < this.#x.length; i++) this.#x[i] += by;
    this.#sized.add(col);
    title.style.width = `${this.#x[col + 1] - this.#x[col]}px`;
    // The title being dragged must stay in the page, so the others are only moved.
    const first = col - [...this.titles.children].indexOf(title);
    [...this.titles.children].forEach((t, i) => { t.style.left = `${this.#x[first + i]}px`; });
    this.sizing = true;
    this.draw();
    this.sizing = false;
    title.lastChild.onlostpointercapture = () => this.draw();
  }

  select(row, col, extend = false) {
    this.row = clamp(row, 0, Math.max(0, this.count - 1));
    this.col = clamp(col, 0, Math.max(0, this.table.cols.length - 1));
    if (!extend) this.#anchor = [this.row, this.col];
    this.draw();
  }

  /** Scrolls just enough to show the current cell. */
  reveal() {
    const { clientWidth, clientHeight, scrollLeft } = this.cells;
    const y = this.row * ROW, top = this.#top;
    if (y < top) this.#top = y;
    else if (y + ROW > top + clientHeight) this.#top = y + ROW - clientHeight;
    const [a, b] = [this.#x[this.col], this.#x[this.col + 1] ?? 0];
    if (a < scrollLeft) this.cells.scrollLeft = a;
    else if (b > scrollLeft + clientWidth) this.cells.scrollLeft = Math.min(a, b - clientWidth);
    this.draw();
  }

  #at(e) {
    const r = this.cells.getBoundingClientRect();
    return [Math.floor((e.clientY - r.top + this.#top) / ROW), this.#colAt(e.clientX - r.left + this.cells.scrollLeft)];
  }

  /** Whether a pointer event is on a row, not on a scroll bar or the empty space around. */
  #onCells(e) {
    const r = this.cells.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    return x < this.cells.clientWidth && y < this.cells.clientHeight && this.#at(e)[0] < this.count && x + this.cells.scrollLeft < this.#x.at(-1);
  }

  #press(e) {
    if (e.button !== 0 || e.target === this.input || !this.#onCells(e)) return;
    e.preventDefault();
    this.el.focus({ preventScroll: true });
    this.select(...this.#at(e), e.shiftKey);
    this.cells.setPointerCapture(e.pointerId);
    this.cells.onpointermove = (m) => {
      const [row, col] = this.#at(m);
      if (row === this.row && col === this.col) return;
      this.select(row, col, true);
      this.reveal();
    };
    this.cells.onpointerup = this.cells.onpointercancel = () => { this.cells.onpointermove = null; };
  }

  #key(e, onEdit) {
    if (e.target === this.input || e.altKey) return;
    const ctrl = e.ctrlKey || e.metaKey;
    const page = Math.max(1, Math.floor(this.cells.clientHeight / ROW) - 1);
    const far = Infinity;
    const step = {
      ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1], PageUp: [-page, 0], PageDown: [page, 0],
      Home: [ctrl ? -far : 0, -far], End: [ctrl ? far : 0, far],
    }[e.key];
    if (step) { this.select(this.row + step[0], this.col + step[1], e.shiftKey); this.reveal(); }
    else if ((e.key === "Enter" && !ctrl) || e.key === "F2") onEdit(this.row, this.col);
    else if (ctrl && e.key === "c") navigator.clipboard.writeText(this.selectionText());
    else if (ctrl && e.key === "a") { this.select(0, 0); this.select(far, far, true); }
    else return;
    e.preventDefault();
  }

  selectionText() {
    const [r, c] = this.#anchor;
    const [ca, cb] = [Math.min(this.col, c), Math.max(this.col, c)];
    return toTsv(this.table.rows.slice(Math.min(this.row, r), Math.max(this.row, r) + 1).map((x) => x.slice(ca, cb + 1)));
  }

  /** Opens a box over the current cell. `done(text)` gets what was typed, or null if abandoned. */
  edit(text, done) {
    this.input = h("input", { value: text, "aria-label": `Value of ${this.table.cols[this.col].name}`, spellcheck: false });
    const finish = (value, focus) => {
      const box = this.input;
      if (!box) return;
      this.input = null; // removing it fires blur, which must find nothing to do
      box.remove();
      if (focus) this.el.focus({ preventScroll: true });
      done(value);
    };
    this.finishEdit = () => finish(this.input?.value, false);
    this.input.onblur = () => finish(this.input?.value, false);
    this.input.onkeydown = (e) => {
      if (e.key === "Enter" && !e.isComposing) finish(this.input.value, true);
      else if (e.key === "Escape") finish(null, true);
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    this.reveal();
    this.cells.append(this.input);
    this.#place();
    this.input.focus({ preventScroll: true });
    this.input.select();
  }

  #place() {
    const wide = Math.max(this.#x[this.col + 1] - this.#x[this.col], 160);
    this.input.style.cssText = `width:${wide}px;left:${Math.max(0, Math.min(this.#x[this.col], Math.max(this.#x.at(-1), this.cells.clientWidth) - wide))}px;top:${Math.max(0, this.row * ROW + this.cells.scrollTop - this.#top - 3)}px`;
  }
}
