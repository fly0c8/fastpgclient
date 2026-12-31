// The Object Browser page: properties, statistics, dependencies and SQL of the selected object.
import { h, onDrag } from "./dom.js";
import { Editor } from "./editor.js";
import { Grid } from "./grid.js";
import { request } from "./link.js";
import { databaseOf, faultText } from "./sql.js";

const PANES = [["properties", "Properties"], ["statistics", "Statistics"], ["dependencies", "Dependencies"], ["sql", "SQL Only"]];

function pairs(a, b, rows) {
  return h("table", { class: "pairs" }, h("thead", {}, h("tr", {}, h("th", { textContent: a }), h("th", { textContent: b }))),
    h("tbody", {}, ...rows.map(([x, y]) => h("tr", {}, h("td", { textContent: x }), h("td", { textContent: y ?? "" })))));
}

export class Browser {
  #pane = "properties";
  #node = null;
  #details = null; // the four tables, once loaded
  #error = "";
  #busy = false;
  #wanted = null;

  /** `connected(node)` says whether the node's server has been reached. */
  constructor({ connected, addServer }) {
    this.connected = connected;
    this.tabs = h("div", { class: "subtabs", role: "tablist" }, ...PANES.map(([id, label]) => h("button", { role: "tab", textContent: label, onclick: () => { this.#pane = id; this.#draw(); } })));
    this.top = h("div", { class: "pane" });
    this.grid = new Grid({ label: "Statistics" });
    this.ddl = new Editor({ readOnly: true, label: "SQL of the selected object" });
    this.split = h("div", { class: "split horizontal" });
    this.main = h("div", { class: "page" }, this.tabs, this.top, this.grid.el, this.split, this.ddl.el);
    this.welcome = h("div", { class: "welcome" }, h("h1", { textContent: "Connect to a PostgreSQL server" }),
      h("p", { textContent: "Saved servers appear in the tree on the left. Passwords in ~/.pgpass are used automatically." }),
      h("button", { class: "solid primary", textContent: "Add Server", onclick: addServer }));
    this.el = h("div", { class: "page" }, this.main, this.welcome);
    this.#share(0.5);
    onDrag(this.split, (e) => {
      const r = this.top.hidden ? this.grid.el.getBoundingClientRect() : this.top.getBoundingClientRect();
      const end = this.ddl.el.getBoundingClientRect().bottom;
      this.#share(Math.max(0.1, Math.min((e.clientY - r.top) / (end - r.top), 0.9)));
    });
  }

  #share(part) {
    this.top.style.flex = this.grid.el.style.flex = `${part} 1 0`;
    this.ddl.el.style.flex = `${1 - part} 1 0`;
  }

  /** Shows `node`, asking for its details. While one request runs only the latest node is remembered. */
  async show(node, none) {
    this.welcome.hidden = !none;
    this.main.hidden = none;
    this.#node = node;
    this.#details = null;
    this.#error = "";
    this.ddl.text = "";
    this.#wanted = node.folder || !this.connected(node) ? null : node;
    this.#draw();
    if (this.#busy) return;
    while (this.#wanted) {
      const n = this.#wanted;
      this.#wanted = null;
      this.#busy = true;
      this.#draw();
      // A database describes itself without a session of its own.
      const a = await request({ op: "details", session: `browse${n.server}`, server: n.server, database: n.kind === "database" ? "" : databaseOf(n), kind: n.kind, oid: n.oid });
      this.#busy = false;
      if (n !== this.#node || this.#wanted) continue;
      if (a.fault) this.#error = faultText(a.fault);
      else {
        this.#details = a.tables;
        this.ddl.text = a.tables[1].rows[0]?.[0] ?? "";
      }
      this.#draw();
    }
  }

  #draw() {
    const n = this.#node;
    if (!n) return;
    [...this.tabs.children].forEach((b, i) => {
      b.classList.toggle("on", PANES[i][0] === this.#pane);
      b.setAttribute("aria-selected", PANES[i][0] === this.#pane);
    });
    this.tabs.children[1].textContent = n.kind === "server" ? "Activity" : "Statistics";
    const d = this.#details;
    const stats = this.#pane === "statistics" && d?.[2].rows.length > 0;
    this.grid.el.hidden = !stats;
    this.top.hidden = stats || this.#pane === "sql";
    this.split.hidden = this.#pane === "sql";
    if (stats) { this.grid.show(d[2]); return; }
    const hint = (text, bad) => h("div", { class: `hint ${bad ? "failed" : ""}`, textContent: text });
    let body;
    if (this.#error) body = hint(this.#error, true);
    else if (n.folder) body = pairs("Name", "Detail", n.kids.map((k) => [k.name, k.detail]));
    else if (!d) body = hint(this.#busy ? "Loading..." : this.connected(n) ? "" : "Not connected. Double-click the server to connect.");
    else if (this.#pane === "statistics") body = hint("No statistics for this kind of object.");
    else if (this.#pane === "dependencies") body = pairs("Direction", "Object", d[3].rows.map(([way, object, how]) => [`${way}  (${how})`, object]));
    else body = pairs("Property", "Value", d[0].rows);
    this.top.replaceChildren(body);
    this.top.scrollTop = 0;
  }
}
