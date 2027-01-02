// Ties the page together: servers, the tree, tabs, the toolbar and the keyboard.
import { Browser } from "./browser.js";
import { ask, h, menu, notice, onDrag } from "./dom.js";
import { api, closeSession, request, whenLost } from "./link.js";
import { forget, recall, remember } from "./passwords.js";
import { KINDS, createTemplate, databaseOf, dropSql, faultText, isRelation, joinSql, qualified, relationOf, script, showMs } from "./sql.js";
import { DataTab, QueryTab } from "./tabs.js";
import { Tree } from "./tree.js";

const $ = (id) => document.getElementById(id);
const servers = new Map(); // id -> server from the API, plus `node` and `version`
let tabs = [];
let active = null; // a tab, or null for the object browser

const status = (text) => { $("message").textContent = text; $("message").title = text; };
const serverOf = (node) => servers.get(node.server);
const connected = (node) => !!serverOf(node)?.version;

const tree = new Tree($("tree"), {
  load, menu: (node, x, y) => menu(x, y, actionsFor(node).map((id) => ({ ...ACTIONS[id], run: () => act(id) }))),
  select: () => { show(null); browse(); },
  pick: () => { browse(); status(tree.picked.length > 1 ? `${tree.picked.length} tables selected` : ""); },
  open: (node) => (isRelation(node.kind) && !node.folder ? act("view100") : tree.toggle(node)),
  drop: () => { if (actionsFor(tree.selected).includes("drop")) act("drop"); },
  isOff: (node) => node.kind === "server" && !node.folder && !connected(node),
});
const browser = new Browser({ connected, addServer: () => act("addServer") });
$("pages").append(browser.el);

function browse() {
  browser.show(tree.selected, tree.root.kids.length === 0);
  drawTools();
  drawStatus();
}

// ---- the object browser's requests -----------------------------------------------------------

async function load(node) {
  if (node.folder || node.load === "busy" || !KINDS[node.kind].folders.length) return;
  node.load = "busy";
  tree.draw();
  status(`Loading ${node.name}...`);
  const server = serverOf(node);
  const a = await request({ op: "children", session: `browse${node.server}`, server: node.server, database: databaseOf(node), kind: node.kind, oid: node.oid });
  if (node.load !== "busy") return; // disconnected meanwhile
  if (a.fault) {
    node.load = "no";
    tree.draw();
    status(a.fault.message);
    if (node.kind === "server" && ["28P01", "28000"].includes(a.fault.code)) askPassword(server, a.fault.message);
    else notice(`Could not load ${node.name}`, faultText(a.fault));
    return;
  }
  server.version = a.version;
  const before = tree.selected;
  tree.fill(node, a.tables);
  status(`Loaded ${node.name} in ${showMs(a.ms)}`);
  if (tree.selected !== before || tree.selected === node) browse();
}

/** Reloads the object that owns the node's branch. */
function refresh(node) {
  while (node.parent && (node.folder || !KINDS[node.kind].folders.length)) node = node.parent;
  if (!node.parent) return;
  load(node);
  if (tree.selected !== node) browse(); // load shows the node itself
}

/** Runs a statement for `node` after the user agreed to it, then reloads `parent`. */
async function change(node, sql, parent) {
  status("Running...");
  // Dropping a database needs a session outside it.
  const a = await request({ op: "run", session: `browse${node.server}`, server: node.server, database: node.kind === "database" ? "" : databaseOf(node), sql });
  if (a.fault) {
    status("Failed");
    notice("The server refused", faultText(a.fault));
    return;
  }
  status(`Done in ${showMs(a.ms)}`);
  refresh(parent);
}

async function askPassword(server, why) {
  const input = h("input", { type: "password", autocomplete: "off", "aria-label": "Password" });
  input.style.width = "100%";
  const ok = await ask({
    title: `Password for ${server.user}@${server.host}`, ok: "Connect",
    body: [h("p", { class: "failed", textContent: why }), input],
    check: async () => {
      await api("PUT", `servers/${server.id}/password`, input.value);
      remember(server, input.value);
      return "";
    },
  });
  if (ok) load(server.node);
}

// ---- servers ---------------------------------------------------------------------------------

function addServer(s) {
  s.version = "";
  s.node = tree.add(tree.root, { kind: "server", name: s.name, server: s.id });
  servers.set(s.id, s);
  tree.layout();
  return s;
}

function disconnect(server) {
  for (const t of tabs.filter((t) => t.server === server)) closeTab(t);
  closeSession(`browse${server.id}`);
  server.version = "";
  tree.unload(server.node);
  tree.layout();
  browse();
}

/** Asks before closing tabs that hold unsaved work. */
async function mayClose(list, title) {
  return !list.some((t) => t.wouldLoseWork)
    || ask({ title, body: [h("p", { textContent: "Unsaved SQL or rows are lost, and an open transaction is rolled back." })], ok: "Close", danger: true });
}

const mayDisconnect = (server) => mayClose(tabs.filter((t) => t.server === server), `Close the tabs of ${server.name}?`);

async function editServer(server) {
  const p = server ?? { name: "New server", host: "localhost", port: 5432, user: "postgres", database: "postgres", sslmode: "prefer" };
  const f = {
    name: h("input", { value: p.name }), host: h("input", { value: p.host }), port: h("input", { value: p.port, inputMode: "numeric" }), user: h("input", { value: p.user }),
    password: h("input", { type: "password", autocomplete: "off", placeholder: p.hasPassword ? "Unchanged" : "Saved in this browser" }),
    database: h("input", { value: p.database }),
    sslmode: h("select", {}, ...["prefer", "disable", "require", "verify-full"].map((m) => h("option", { textContent: m, selected: m === p.sslmode }))),
  };
  const row = (label, input) => h("label", {}, h("span", { textContent: label }), input);
  let saved;
  const ok = await ask({
    title: server ? "Edit Server" : "Add Server", ok: server ? "Save" : "Save & Connect",
    body: [row("Name", f.name), row("Host", f.host), row("Port", f.port), row("User", f.user), row("Password", f.password), row("Maintenance DB", f.database), row("SSL", f.sslmode)],
    check: async () => {
      if (!/^\s*\d+\s*$/.test(f.port.value)) return "The port must be between 1 and 65535";
      if (server && !(await mayDisconnect(server))) return "Not saved: its tabs are still open.";
      saved = await api("PUT", `servers/${server?.id ?? 0}`, { name: f.name.value, host: f.host.value, port: +f.port.value, user: f.user.value, password: f.password.value, database: f.database.value, sslmode: f.sslmode.value });
      return "";
    },
  });
  if (!ok) return;
  // A blank password means unchanged, so the saved one moves along to a new host, port or user.
  const password = f.password.value || (server ? recall(server) : "");
  if (password) remember(saved, password);
  if (server) {
    disconnect(server);
    const old = { ...server };
    Object.assign(server, saved);
    forget(old, [...servers.values()]);
    server.node.name = saved.name;
    tree.layout();
  } else {
    tree.selected = addServer(saved).node;
    show(null);
    browse();
    load(tree.selected);
  }
}

async function removeServer(server) {
  if (!(await ask({ title: `Remove ${server.name}?`, ok: "Remove", danger: true, body: [h("p", { textContent: "This only forgets the connection. Nothing on the server changes. Its open tabs are closed, and unsaved SQL in them is lost." })] }))) return;
  disconnect(server);
  servers.delete(server.id);
  forget(server, [...servers.values()]);
  tree.root.kids = tree.root.kids.filter((n) => n !== server.node);
  tree.selected = tree.root;
  tree.layout();
  browse();
  await api("DELETE", `servers/${server.id}`);
}

// ---- actions ---------------------------------------------------------------------------------

const ACTIONS = {
  refresh: { label: "Refresh" }, queryTool: { label: "Query Tool" }, view100: { label: "View First 100 Rows" }, viewAll: { label: "View All Rows" },
  count: { label: "Count Rows" }, create: { label: "New Object..." }, drop: { label: "Delete/Drop...", danger: true }, dropCascade: { label: "Drop Cascaded...", danger: true },
  truncate: { label: "Truncate...", danger: true }, maintain: { label: "Vacuum & Analyze" }, reindex: { label: "Reindex" }, refreshView: { label: "Refresh Data" },
  select: { label: "SELECT Script" }, insert: { label: "INSERT Script" }, update: { label: "UPDATE Script" }, copyName: { label: "Copy Name" },
  join: { label: "Join in Query Tool" },
  addServer: { label: "Add Server..." }, editServer: { label: "Edit Server..." }, removeServer: { label: "Remove Server...", danger: true }, disconnect: { label: "Disconnect" },
};

/** What the context menu and toolbar offer for a node. */
function actionsFor(node) {
  if (tree.picked.length > 1) return ["join", "queryTool"]; // the others are for one object
  if (!node.parent) return ["addServer"];
  if (node.folder) return node.kind === "server" ? ["addServer"] : ["refresh", "create", "queryTool"];
  switch (node.kind) {
    case "server": return ["refresh", "queryTool", "editServer", "disconnect", "removeServer"];
    case "table": return ["view100", "viewAll", "count", "select", "insert", "update", "maintain", "reindex", "truncate", "refresh", "queryTool", "copyName", "drop", "dropCascade"];
    case "view": return ["view100", "viewAll", "count", "select", "refresh", "queryTool", "copyName", "drop", "dropCascade"];
    case "matview": return ["view100", "viewAll", "count", "select", "refreshView", "maintain", "refresh", "queryTool", "copyName", "drop", "dropCascade"];
    case "database": return ["refresh", "queryTool", "create", "maintain", "copyName", "drop"];
    case "index": return ["reindex", "refresh", "queryTool", "copyName", "drop", "dropCascade"];
    case "column": return relationOf(node).kind === "table" ? ["refresh", "queryTool", "copyName", "drop", "dropCascade"] : ["refresh", "queryTool", "copyName"];
    case "role": case "tablespace": return ["refresh", "queryTool", "copyName", "drop"];
    default: return ["refresh", "queryTool", "copyName", "drop", "dropCascade"];
  }
}

function queryTab(node, title, text = "", run = false) {
  if (!node.parent) { notice("No server selected", "Select a server or database in the object browser first."); return null; }
  const t = addTab(new QueryTab(app, serverOf(node), databaseOf(node), title, text));
  if (run) t.run();
  return t;
}

/** Opens a query that joins the picked relations. */
async function joinTab(nodes) {
  const node = nodes[0];
  status("Looking for foreign keys...");
  const a = await request({ op: "links", session: `browse${node.server}`, server: node.server, database: databaseOf(node), oids: nodes.map((n) => n.oid) });
  if (a.fault) {
    status(a.fault.message);
    notice("Could not look up the foreign keys", faultText(a.fault));
    return;
  }
  const sql = joinSql(nodes, a.tables[0].rows, a.tables[1].rows);
  queryTab(node, `Join - ${nodes.map((n) => n.name).join(", ")}`, sql);
  status(sql.includes("ON <condition>") ? "Found no matching columns for some tables: fill in <condition>"
    : sql.includes("-- no foreign key, matched") ? "Some tables have no foreign key and were matched by column name: check them" : "Joined by foreign keys");
}

function dataTab(node, limit) {
  addTab(new DataTab(app, serverOf(node), databaseOf(node), node.name, { name: qualified(node), oid: node.oid, updatable: node.kind === "table" }, limit)).run();
}

async function act(id) {
  const node = tree.selected;
  const { kind, name } = node;
  const noun = KINDS[kind].noun;
  switch (id) {
    case "addServer": return editServer(null);
    case "editServer": return editServer(serverOf(node));
    case "removeServer": return removeServer(serverOf(node));
    case "disconnect": if (await mayDisconnect(serverOf(node))) { disconnect(serverOf(node)); status(`Disconnected from ${name}`); } return;
    case "refresh": return refresh(node);
    case "queryTool": return queryTab(node, `Query - ${databaseOf(node) || name}`);
    case "join": return joinTab([...tree.picked]);
    case "view100": return dataTab(node, 100);
    case "viewAll": return dataTab(node, 0);
    case "count": return queryTab(node, `Count - ${name}`, `SELECT count(*) FROM ${qualified(node)};\n`, true);
    case "create": return queryTab(node, "New object", createTemplate(node));
    case "maintain": return queryTab(node, `Vacuum - ${name}`, `VACUUM (VERBOSE, ANALYZE)${kind === "database" ? "" : ` ${qualified(node)}`};\n`, true);
    case "reindex": return queryTab(node, `Reindex - ${name}`, `REINDEX ${noun} ${qualified(node)};\n`, true);
    case "refreshView": return queryTab(node, `Refresh - ${name}`, `REFRESH MATERIALIZED VIEW ${qualified(node)};\n`, true);
    case "select": case "insert": case "update": return queryTab(node, `Script - ${name}`, script(id, node));
    case "copyName": await navigator.clipboard.writeText(qualified(node)); return status("Copied");
    case "drop": case "dropCascade": {
      const cascade = id === "dropCascade";
      const sql = dropSql(node, cascade);
      const why = cascade ? "This also drops everything that depends on it. It can't be undone." : "This can't be undone. The statement is:";
      if (await ask({ title: `Drop ${noun.toLowerCase()} ${name}?`, body: [h("p", { textContent: why }), h("pre", { textContent: sql })], ok: "Run It", danger: true })) change(node, sql, node.parent);
      return;
    }
    case "truncate": {
      const sql = `TRUNCATE TABLE ${qualified(node)};`;
      if (await ask({ title: `Delete every row in ${name}?`, body: [h("p", { textContent: "This can't be undone. The statement is:" }), h("pre", { textContent: sql })], ok: "Run It", danger: true })) change(node, sql, node);
    }
  }
}

// ---- tabs ------------------------------------------------------------------------------------

const app = {
  status,
  changed: (tab) => { drawTabs(); if (tab === active) drawStatus(); },
};

function addTab(tab) {
  tabs.push(tab);
  $("pages").append(tab.el);
  show(tab);
  return tab;
}

function show(tab) {
  active = tab;
  browser.el.hidden = tab !== null;
  for (const t of tabs) t.el.hidden = t !== tab;
  drawTabs();
  drawStatus();
  tab?.focus();
}

function closeTab(tab) {
  const i = tabs.indexOf(tab);
  if (i < 0) return;
  tabs.splice(i, 1);
  tab.close();
  if (active === tab) show(tabs[Math.min(i, tabs.length - 1)] ?? null);
  else drawTabs();
}

async function askCloseTab(tab) { if (await mayClose([tab], "Close this tab?")) closeTab(tab); }

function drawTabs() {
  const chip = (tab, title) => h("div", { class: `tab ${tab === active ? "on" : ""} ${tab?.busy ? "busy" : ""}`, onauxclick: (e) => { if (e.button === 1 && tab) askCloseTab(tab); } },
    h("button", { role: "tab", "aria-selected": tab === active, textContent: title, title, onclick: () => show(tab) }),
    tab ? h("button", { class: "close", textContent: "×", "aria-label": `Close ${title}`, onclick: () => askCloseTab(tab) }) : null);
  const next = [chip(null, "Object Browser"), ...tabs.map((t) => chip(t, t.title + t.mark))];
  // This runs on every keystroke; leave the page alone unless something shows differently.
  const now = [...$("tabs").children];
  if (now.length !== next.length || now.some((el, i) => el.outerHTML !== next[i].outerHTML) || drawTabs.for !== tabs.map((t) => t.id).join()) {
    $("tabs").replaceChildren(...next);
    drawTabs.for = tabs.map((t) => t.id).join();
  }
}

function drawStatus() {
  const server = active ? active.server : serverOf(tree.selected);
  $("tx").textContent = active?.inTx ? "Transaction open" : "";
  $("caret").textContent = active?.editor ? `Ln ${active.editor.caret[0]}, Col ${active.editor.caret[1]}` : "";
  $("time").textContent = active?.busy ? showMs(performance.now() - active.began) : active?.ms ? showMs(active.ms) : "";
  $("server").textContent = server?.version ? `${server.user}@${server.host}:${server.port} - PostgreSQL ${server.version}` : "";
}
setInterval(() => { if (active?.busy) drawStatus(); }, 100);

// ---- toolbar, keyboard and start -------------------------------------------------------------

const tool = (label, run) => h("button", { textContent: label, onclick: run });
const tools = {
  refresh: tool("Refresh", () => act("refresh")), queryTool: tool("Query Tool", () => act("queryTool")), view100: tool("View Data", () => act("view100")),
  join: tool("Join Tables", () => act("join")),
  create: tool("New Object", () => act("create")), drop: tool("Drop", () => act("drop")), maintain: tool("Maintenance", () => act("maintain")),
};
const theme = tool("Dark", () => {
  const light = document.documentElement.dataset.theme !== "light";
  setTheme(light);
  api("PUT", "light", light).catch((e) => notice("The setting was not saved", e.message));
});
$("tools").append(tool("Add Server", () => act("addServer")), tools.refresh, h("span", { class: "rule" }), tools.queryTool, tools.view100, tools.join, h("span", { class: "rule" }),
  tools.create, tools.drop, tools.maintain, h("span", { class: "gap" }), theme, tool("Help", help));

tools.join.title = "Ctrl+click or Shift+click tables in the object browser to select several";

function drawTools() {
  const can = actionsFor(tree.selected);
  for (const [id, b] of Object.entries(tools)) b.disabled = !can.includes(id);
}

function setTheme(light) {
  document.documentElement.dataset.theme = light ? "light" : "dark";
  theme.textContent = light ? "Dark" : "Light";
}

function help() {
  const keys = [["F5", "Execute the selection or everything, reload rows, or refresh the browser"], ["Ctrl+Enter", "Execute"], ["F7 / Shift+F7", "Explain / explain analyze"],
    ["Ctrl+E", "New query tab"], ["Alt+W", "Close tab"], ["Ctrl+O / Ctrl+S", "Open / save SQL"], ["Ctrl+/", "Comment lines"], ["Tab / Shift+Tab", "Indent / outdent; Esc leaves the editor"], ["Ctrl+C", "Copy the selected cells or text"],
    ["Ctrl/Shift+click", "Select several tables in the object browser, for Join Tables"]];
  ask({
    title: "FastPgClient", cancel: false,
    body: [h("dl", {}, ...keys.flatMap(([k, what]) => [h("dt", { textContent: k }), h("dd", { textContent: what })])),
      h("p", { textContent: "In data tabs, double-click a cell or press Enter to edit it. Leaving it empty stores NULL; type '' for an empty string. Click a header to sort; drag its right edge to resize." })],
  });
}

addEventListener("keydown", (e) => {
  if (document.querySelector("dialog[open], .menu")) {
    if (e.key === "F5") e.preventDefault(); // a reload would lose everything
    return;
  }
  const ctrl = (e.ctrlKey || e.metaKey) && !e.altKey;
  const query = active instanceof QueryTab ? active : null;
  const key = e.key.toLowerCase();
  if (key === "f5" && !ctrl) { if (active) active.run(); else act("refresh"); }
  else if (key === "enter" && ctrl && query) query.run();
  else if (key === "f7") query?.run(e.shiftKey ? "EXPLAIN (ANALYZE, BUFFERS) " : "EXPLAIN ");
  else if (key === "e" && ctrl) act("queryTool");
  else if (key === "w" && e.altKey && active) askCloseTab(active);
  else if (key === "o" && ctrl && query) query.open();
  else if (key === "s" && ctrl) query?.save();
  else return;
  e.preventDefault();
});

addEventListener("beforeunload", (e) => { if (tabs.some((t) => t.wouldLoseWork)) e.preventDefault(); });
onDrag($("tree-split"), (e) => { $("tree").style.width = `${Math.max(160, Math.min(e.clientX, innerWidth - 300))}px`; });
whenLost(() => {
  for (const t of tabs) { t.inTx = false; t.refresh(); }
  status("The connection to FastPgClient was lost");
});

try {
  const state = await api("GET", "state");
  setTheme(state.light);
  state.servers.forEach(addServer);
  // The program forgets passwords when it stops, so hand it the ones saved here.
  await Promise.all(state.servers.filter((s) => !s.hasPassword && recall(s)).map(async (s) => {
    await api("PUT", `servers/${s.id}/password`, recall(s));
    s.hasPassword = true;
  }));
  status("Ready");
  browse();
  drawTabs();
  if (state.warning) notice("Saved servers", state.warning);
  if (state.startup) {
    const { node } = servers.get(state.startup.server);
    tree.select(node);
    load(node);
    if (state.startup.file) queryTab(node, state.startup.file, state.startup.text);
  }
} catch (e) {
  notice("FastPgClient did not start", e.message);
}
