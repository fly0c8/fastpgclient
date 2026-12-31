// The two kinds of tab with a session of their own: the query tool and View Data.
import { ask, h, notice, onDrag } from "./dom.js";
import { Editor } from "./editor.js";
import { Grid } from "./grid.js";
import { cancel, closeSession, request } from "./link.js";
import { dataSql, editText, exactlyOne, faultText, indexOfCharacter, insertSql, rowFilter, showMs, toCsv, updateSql } from "./sql.js";
import { openFile, saveFile } from "./files.js";

let nextTab = 1;
const button = (label, onclick, title = "") => h("button", { textContent: label, onclick, title });
const rule = () => h("span", { class: "rule" });

class Tab {
  id = nextTab++;
  busy = 0; // id of the request being waited for
  began = 0;
  ms = 0;
  inTx = false;
  canCancel = false;

  /** `app` has changed(tab) to redraw what surrounds the page, and status(text). */
  constructor(app, server, database, title) {
    Object.assign(this, { app, server, database, title });
    this.el = h("div", { class: "page" });
  }

  async ask(message) {
    this.busy = -1;
    this.began = performance.now();
    this.canCancel = false;
    const waiting = request({ session: `tab${this.id}`, server: this.server.id, database: this.database, ...message }, () => { this.canCancel = true; this.refresh(); });
    this.busy = waiting.id;
    this.refresh();
    const a = await waiting;
    this.busy = 0;
    this.ms = a.ms;
    this.inTx = a.inTx;
    return a;
  }

  refresh() {
    this.draw();
    this.app.changed(this);
  }

  stop() {
    if (!this.busy) return;
    this.app.status("Cancelling...");
    cancel(`tab${this.id}`, this.busy);
  }

  get wouldLoseWork() { return this.inTx; }
  get mark() { return ""; }
  close() { closeSession(`tab${this.id}`); this.el.remove(); }
}

export class QueryTab extends Tab {
  tables = [];
  shown = -1; // index into tables, or -1 for messages
  file = null; // where Save writes, if the browser gave us a handle
  #saved = "";

  constructor(app, server, database, title, text = "") {
    super(app, server, database, title);
    this.editor = new Editor({ text, onChange: () => app.changed(this), onCaret: () => app.changed(this) });
    this.editor.area.setSelectionRange(text.length, text.length);
    this.#saved = text;
    this.buttons = {
      run: button("Execute (F5)", () => this.run(), "The selection, or everything"),
      explain: button("Explain (F7)", () => this.run("EXPLAIN ")),
      analyze: button("Analyze", () => this.run("EXPLAIN (ANALYZE, BUFFERS) "), "Shift+F7. This executes the statement."),
      stop: button("Cancel", () => this.stop()),
      csv: button("Export CSV", () => this.export()),
    };
    const b = this.buttons;
    this.split = h("div", { class: "split horizontal" });
    this.outTabs = h("div", { class: "subtabs", role: "tablist" });
    this.grid = new Grid({ label: "Query result" });
    this.messages = h("pre", { class: "pane text", tabIndex: 0 });
    this.el.append(h("div", { class: "bar light" }, b.run, b.explain, b.analyze, b.stop, rule(), button("Open", () => this.open()), button("Save", () => this.save()), b.csv,
      h("span", { class: "gap" }), h("span", { class: "where", textContent: `${database || server.database} on ${server.name}` })),
      this.editor.el, this.split, this.outTabs, this.grid.el, this.messages);
    this.#share(0.45);
    onDrag(this.split, (e) => {
      const top = this.editor.el.getBoundingClientRect().top;
      this.#share(Math.max(0.08, Math.min((e.clientY - top) / (this.el.getBoundingClientRect().bottom - top - 33), 0.9)));
    });
    this.draw();
  }

  #share(part) {
    this.editor.el.style.flex = `${part} 1 0`;
    this.grid.el.style.flex = this.messages.style.flex = `${1 - part} 1 0`;
  }

  get dirty() { return this.editor.text !== this.#saved; }
  get wouldLoseWork() { return this.inTx || (this.dirty && this.editor.text.trim() !== ""); }
  get mark() { return this.dirty ? "*" : ""; }
  focus() { this.editor.area.focus(); }

  draw() {
    const b = this.buttons, busy = this.busy !== 0;
    b.run.disabled = b.explain.disabled = b.analyze.disabled = busy;
    b.stop.disabled = !busy;
    b.csv.disabled = !this.tables.length;
    const tab = (label, i) => h("button", { role: "tab", class: this.shown === i ? "on" : "", "aria-selected": this.shown === i, textContent: label, onclick: () => this.#show(i) });
    this.outTabs.replaceChildren(...this.tables.map((_, i) => tab(this.tables.length === 1 ? "Data Output" : `Result ${i + 1}`, i)), tab("Messages", -1));
    this.grid.el.hidden = this.shown < 0;
    this.messages.hidden = this.shown >= 0;
  }

  #show(i) {
    this.shown = i;
    this.draw();
    if (i >= 0) this.grid.show(this.tables[i]);
  }

  async run(prefix = "") {
    if (this.busy) return;
    const { sql, base } = this.editor.toRun;
    if (!sql.trim()) { this.app.status("Nothing to execute"); return; }
    this.app.status("Running...");
    this.messages.classList.remove("failed");
    this.messages.textContent = "Running...";
    this.editor.clearError();
    const before = this.editor.text;
    const a = await this.ask({ op: "run", sql: prefix + sql });
    const text = a.notices.map((n) => `${n}\n`).join("");
    this.messages.classList.toggle("failed", !!a.fault);
    if (a.fault) {
      this.messages.textContent = text + faultText(a.fault);
      if (a.fault.position && this.editor.text === before) this.editor.markError(base + Math.max(0, indexOfCharacter(prefix + sql, a.fault.position) - prefix.length));
      this.app.status(a.fault.message);
      this.#show(-1);
    } else {
      this.messages.textContent = `${text}${a.tables.map((t) => `${t.tag}\n`).join("")}\nQuery returned successfully in ${showMs(a.ms)}.`;
      this.tables = a.tables.filter((t) => t.cols.length);
      this.#show(this.tables.length - 1);
      this.app.status(this.tables.length ? `${this.tables.at(-1).rows.length} rows` : "OK");
    }
    this.app.changed(this);
  }

  async open() {
    if (this.dirty && this.editor.text.trim() && !(await ask({ title: "Replace this SQL?", body: [h("p", { textContent: "The SQL in this tab has not been saved." })], ok: "Replace", danger: true }))) return;
    const f = await openFile();
    if (!f) return;
    this.editor.text = this.#saved = f.text;
    // The browser may normalize line ends, which is not a change to save.
    this.#saved = this.editor.text;
    this.file = f.handle;
    this.title = f.name;
    this.refresh();
    this.focus();
  }

  async save() {
    const text = this.editor.text;
    const f = await saveFile(this.file, this.title.endsWith(".sql") ? this.title : "query.sql", text, "application/sql");
    if (!f) return;
    this.#saved = text;
    this.file = f.handle;
    this.title = f.name;
    this.app.status(f.handle ? `Saved ${f.name}` : `Downloaded ${f.name}`);
    this.refresh();
  }

  export() { return saveFile(null, "result.csv", toCsv(this.tables[Math.max(0, this.shown)]), "text/csv"); }
}

export class DataTab extends Tab {
  table = null;

  /** `relation` is {name, oid, updatable}, with `name` qualified and quoted. */
  constructor(app, server, database, title, relation, limit) {
    super(app, server, database, title);
    this.relation = relation;
    // `keys` stays null until fetched. Rows are ordered by them, so they stay put when edited.
    this.d = { name: relation.name, keys: null, limit, filter: "", sort: "", desc: false };
    this.grid = new Grid({ label: `Rows of ${title}`, onHeader: (c) => this.#sort(c), onEdit: () => this.edit() });
    this.filter = h("input", { placeholder: "Filter, for example: id > 10", "aria-label": "Filter", spellcheck: false, onkeydown: (e) => { if (e.key === "Enter") this.run(); } });
    this.filter.style.flex = "1";
    this.limits = [100, 1000, 0].map((n) => button(n ? `${n} rows` : "All rows", () => { this.d.limit = n; this.run(); }));
    this.buttons = {
      reload: button("Reload (F5)", () => this.run()),
      stop: button("Cancel", () => this.stop()),
      add: button("Add Row", () => this.addRow()),
      del: button("Delete Row", () => this.deleteRow()),
      save: button("Save Row", () => this.saveRow()),
      discard: button("Discard Row", () => { this.grid.draft = null; this.grid.select(this.grid.row, this.grid.col); this.refresh(); }),
      csv: button("Export CSV", () => saveFile(null, `${title.replace(/[/\\]/g, "_")}.csv`, toCsv(this.table), "text/csv")),
    };
    const b = this.buttons;
    this.hint = h("div", { class: "hint" });
    this.el.append(h("div", { class: "bar light" }, b.reload, b.stop, rule(), b.add, b.del, b.save, b.discard, rule(), ...this.limits, b.csv, h("span", { class: "where", textContent: "WHERE " }), this.filter), this.hint, this.grid.el);
    this.draw();
  }

  get wouldLoseWork() { return this.grid.draft?.some((v) => v !== null) ?? false; }
  get mark() { return this.grid.draft ? "*" : ""; }
  get editable() { return this.relation.updatable && this.d.keys?.length > 0; }
  focus() { this.grid.el.focus(); }

  draw() {
    const b = this.buttons, busy = this.busy !== 0, drafting = this.grid.draft !== null;
    b.reload.disabled = busy;
    b.stop.disabled = !busy;
    b.add.hidden = b.del.hidden = drafting;
    b.save.hidden = b.discard.hidden = !drafting;
    b.add.disabled = !this.relation.updatable || busy || !this.table;
    b.del.disabled = !this.editable || busy || !this.table?.rows.length;
    b.save.disabled = b.discard.disabled = busy;
    b.csv.disabled = !this.table;
    this.limits.forEach((l, i) => { l.classList.toggle("on", this.d.limit === [100, 1000, 0][i]); l.disabled = busy; });
    this.hint.hidden = this.table !== null;
    this.grid.el.hidden = this.table === null;
    this.hint.textContent = busy ? "Loading..." : "Nothing loaded. Press F5 to try again.";
  }

  /** Reloads the rows, running `change` first in the same transaction. Resolves to whether it worked. */
  async run(change = "") {
    if (this.grid.input && !change) { this.grid.finishEdit(); }
    if (this.busy) return false;
    this.app.status("Loading data...");
    if (!this.d.keys) {
      const k = await this.ask({ op: "keys", oid: this.relation.oid });
      if (k.fault) return this.#refused(k.fault);
      this.d.keys = k.tables[0].rows.map((r) => r[0]);
    }
    this.d.filter = this.filter.value;
    const a = await this.ask({ op: "run", sql: change + dataSql(this.d) });
    if (a.fault) return this.#refused(a.fault);
    this.table = a.tables.at(-1);
    this.grid.sort = this.d.sort;
    this.grid.desc = this.d.desc;
    if (change) this.grid.draft = null;
    this.refresh(); // the grid must be visible to measure text
    this.grid.show(this.table, true);
    this.app.status(`${this.table.rows.length} rows in ${showMs(a.ms)}`);
    return true;
  }

  #refused(f) {
    this.refresh();
    this.app.status(f.message);
    // Only exactlyOne divides.
    if (f.code === "22012") notice("Row not changed", "The row was changed or deleted by someone else. Reload and try again.");
    else notice("The server refused", faultText(f));
    return false;
  }

  async #sort(c) {
    if (this.busy) return;
    const { sort, desc } = this.d;
    const name = this.table.cols[c].name;
    this.d.desc = sort === name && !desc;
    this.d.sort = name;
    // Some types, such as json, have no order. Left in place, that would fail every later reload.
    if (!(await this.run())) Object.assign(this.d, { sort, desc });
  }

  edit() {
    const { row, col, draft } = this.grid;
    if (this.busy || !this.table || !this.table.cols.length) return;
    if (draft && row === this.table.rows.length) {
      this.grid.edit(draft[col] ?? "", (text) => {
        if (text !== null) draft[col] = text === "" ? null : text;
        this.grid.draw();
      });
      return;
    }
    if (row >= this.table.rows.length) return;
    if (draft) { this.app.status("Save or discard the new row first"); return; }
    if (!this.editable) { this.app.status(this.relation.updatable ? "Read-only: this table has no primary key" : "Read-only: not a table"); return; }
    const table = this.table;
    const old = editText(table.rows[row][col]);
    // An <input> drops line breaks, so editing such a value there would damage it.
    if (/[\r\n]/.test(old)) { this.#editLong(table, row, col, old); return; }
    this.grid.edit(old, (text) => { if (text !== null && text !== old) this.run(exactlyOne(updateSql(this.d, table, row, col, text))); });
  }

  async #editLong(table, row, col, old) {
    const area = h("textarea", { value: old, rows: 14, spellcheck: false, "aria-label": table.cols[col].name });
    area.style.cssText = "width:100%;font:13px/1.5 var(--mono)";
    const start = area.value; // line ends as the box reports them
    if (await ask({ title: `Edit ${table.cols[col].name}`, body: [area], ok: "Save" }) && area.value !== start) {
      this.run(exactlyOne(updateSql(this.d, table, row, col, area.value)));
    }
  }

  addRow() {
    this.grid.draft = this.table.cols.map(() => null);
    this.grid.select(Infinity, 0);
    this.grid.reveal();
    this.refresh();
    this.focus();
    this.app.status("New row: double-click cells to fill them in, then Save Row");
  }

  saveRow() { return this.run(`${insertSql(this.d, this.table, this.grid.draft)};\n`); }

  async deleteRow() {
    const where = this.table && this.relation.updatable ? rowFilter(this.d.keys, this.table, this.grid.row) : null;
    if (!where) { this.app.status("Select a row of a table that has a primary key"); return; }
    const sql = `DELETE FROM ${this.d.name} WHERE ${where}`;
    if (await ask({ title: "Delete this row?", body: [h("pre", { textContent: sql })], ok: "Delete", danger: true })) await this.run(exactlyOne(sql));
  }
}
