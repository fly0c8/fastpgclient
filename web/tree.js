// The object browser's tree. Branches are asked for when they are first opened.
import { h } from "./dom.js";
import { KINDS } from "./sql.js";

const ROW = 22;
const INDENT = 15;

export const makeNode = (props) => ({ folder: false, name: "", detail: "", oid: "0", server: 0, parent: null, kids: [], open: false, load: "no", ...props });

const hasKids = (n) => (n.folder ? n.kids.length > 0 : KINDS[n.kind].folders.length > 0 && (n.load !== "done" || n.kids.length > 0));

export class Tree {
  root = makeNode({ kind: "server", folder: true, open: true, load: "done" });
  selected = this.root;
  rows = []; // visible [node, depth], top to bottom
  first = 0; // the first of them that is in the page

  /** `on` has load(node), select(node), open(node), menu(node, x, y), drop() and isOff(node). */
  constructor(el, on) {
    this.el = el;
    this.on = on;
    this.sizer = el.querySelector(".sizer");
    el.addEventListener("scroll", () => this.draw());
    el.addEventListener("click", (e) => {
      const [n, twisty] = this.#at(e);
      if (!n) return;
      if (twisty) this.toggle(n);
      else this.select(n);
    });
    el.addEventListener("dblclick", (e) => { const [n, twisty] = this.#at(e); if (n && !twisty) on.open(n); });
    el.addEventListener("contextmenu", (e) => {
      const [n] = this.#at(e);
      if (!n) return;
      e.preventDefault();
      this.select(n);
      on.menu(n, e.clientX, e.clientY);
    });
    el.addEventListener("keydown", (e) => this.#key(e));
    new ResizeObserver(() => this.draw()).observe(el);
    this.layout();
  }

  /**
   * The [node, whether on its twisty] under the pointer. This goes by position because rows are
   * replaced whenever the tree is drawn, which may be in the middle of a click.
   */
  #at(e) {
    const r = this.el.getBoundingClientRect();
    const [n, depth] = this.rows[Math.floor((e.clientY - r.top + this.el.scrollTop) / ROW)] ?? [];
    const x = e.clientX - r.left + this.el.scrollLeft - INDENT * (depth ?? 0);
    return [n, x >= 0 && x < 20];
  }

  add(parent, props) {
    const n = makeNode({ ...props, parent });
    parent.kids.push(n);
    return n;
  }

  layout() {
    this.rows = [];
    const walk = (n, depth) => {
      this.rows.push([n, depth]);
      if (n.open) for (const k of n.kids) walk(k, depth + 1);
    };
    walk(this.root, 0);
    this.draw();
  }

  draw() {
    const { scrollTop, clientHeight } = this.el;
    const first = Math.max(0, Math.floor(scrollTop / ROW) - 5);
    this.first = first;
    const out = this.rows.slice(first, first + Math.ceil(clientHeight / ROW) + 10).map(([n, depth], i) => {
      const k = KINDS[n.kind];
      const mark = n.load === "busy" ? "…" : !hasKids(n) ? "" : n.open ? "▾" : "▸";
      const row = h("div", { class: `row ${n.kind} ${n.folder ? "folder" : ""} ${this.on.isOff(n) ? "off" : ""}`, role: "treeitem", "aria-selected": n === this.selected, "aria-level": depth + 1 },
        h("span", { class: "twist", textContent: mark }), h("span", { class: "badge", textContent: k.badge, "aria-hidden": "true" }),
        h("span", { textContent: n.folder ? `${k.plural} (${n.kids.length})` : n.name }),
        n.detail ? h("span", { class: "detail", textContent: n.detail }) : null);
      if (hasKids(n)) row.setAttribute("aria-expanded", n.open);
      row.style.top = `${(first + i) * ROW}px`;
      row.style.paddingLeft = `${4 + depth * INDENT}px`;
      return row;
    });
    this.sizer.style.height = `${this.rows.length * ROW}px`;
    this.sizer.replaceChildren(...out);
  }

  select(n) {
    this.selected = n;
    // Not a full draw: a double-click only counts if its first click leaves the row in place.
    [...this.sizer.children].forEach((row, i) => row.setAttribute("aria-selected", this.rows[this.first + i][0] === n));
    this.on.select(n);
  }

  toggle(n, open = !n.open) {
    if (open && !n.folder && n.load === "no") { this.on.load(n); return; }
    n.open = open;
    if (!open) this.#keepSelection();
    this.layout();
  }

  /**
   * Puts the rows of a "children" request under `n`. Objects that were there before keep their
   * place in the page: open ones are loaded again and closed ones forget what they held.
   */
  fill(n, tables) {
    const rows = tables.flatMap((t) => t.rows);
    const again = [];
    n.kids = KINDS[n.kind].folders.map((kind) => {
      const folder = n.kids.find((k) => k.kind === kind) ?? makeNode({ kind, folder: true, server: n.server, parent: n, load: "done" });
      const old = new Map(folder.kids.map((k) => [k.oid, k]));
      folder.kids = rows.filter((r) => r[0] === kind).map(([, oid, name, detail]) => {
        const kid = old.get(oid) ?? makeNode({ kind, oid, server: n.server, parent: folder });
        Object.assign(kid, { name, detail: detail ?? "" });
        if (kid.load === "done" && kid.open) again.push(kid);
        else if (kid.load === "done") this.unload(kid);
        return kid;
      });
      return folder;
    });
    n.load = "done";
    n.open = true;
    this.#keepSelection();
    this.layout();
    for (const k of again) { k.load = "no"; this.on.load(k); }
  }

  /** Forgets what is under `n`, so that opening it asks the server again. */
  unload(n) {
    Object.assign(n, { kids: [], load: "no", open: false });
    this.#keepSelection();
  }

  /** Moves the selection up to the nearest object that is still shown. */
  #keepSelection() {
    let best = this.selected;
    for (let n = this.selected; n.parent; n = n.parent) if (!n.parent.open || !n.parent.kids.includes(n)) best = n.parent;
    this.selected = best;
  }

  #key(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const n = this.selected;
    const i = this.rows.findIndex((r) => r[0] === n);
    const page = Math.floor(this.el.clientHeight / ROW) - 1;
    const to = { ArrowUp: i - 1, ArrowDown: i + 1, PageUp: i - page, PageDown: i + page, Home: 0, End: this.rows.length - 1 }[e.key];
    if (to !== undefined) this.#go(Math.max(0, Math.min(to, this.rows.length - 1)));
    else if (e.key === "ArrowRight") { if (!n.open && hasKids(n)) this.toggle(n, true); else if (n.open && n.kids.length) this.#go(i + 1); }
    else if (e.key === "ArrowLeft") { if (n.open && hasKids(n)) this.toggle(n, false); else if (n.parent) this.#go(this.rows.findIndex((r) => r[0] === n.parent)); }
    else if (e.key === "Enter") this.on.open(n);
    else if (e.key === "Delete") this.on.drop();
    else if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
      const r = this.el.getBoundingClientRect();
      this.on.menu(n, r.left + 60, r.top + (i + 1) * ROW - this.el.scrollTop);
    } else return;
    e.preventDefault();
  }

  #go(i) {
    const y = i * ROW;
    if (y < this.el.scrollTop) this.el.scrollTop = y;
    else if (y + ROW > this.el.scrollTop + this.el.clientHeight) this.el.scrollTop = y + ROW - this.el.clientHeight;
    this.select(this.rows[i][0]);
  }
}
