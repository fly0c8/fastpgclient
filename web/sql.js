// Everything about SQL text and object kinds that needs no page, so tests can run it in Node.

export const KINDS = {
  server: { plural: "Servers", noun: "SERVER", badge: "S", folders: ["database", "role", "tablespace"] },
  database: { plural: "Databases", noun: "DATABASE", badge: "D", folders: ["extension", "schema"] },
  schema: { plural: "Schemas", noun: "SCHEMA", badge: "N", folders: ["function", "matview", "sequence", "table", "type", "view"] },
  table: { plural: "Tables", noun: "TABLE", badge: "T", folders: ["column", "constraint", "index", "trigger"] },
  view: { plural: "Views", noun: "VIEW", badge: "V", folders: ["column", "index", "trigger"] },
  matview: { plural: "Materialized Views", noun: "MATERIALIZED VIEW", badge: "M", folders: ["column", "index", "trigger"] },
  sequence: { plural: "Sequences", noun: "SEQUENCE", badge: "#", folders: [] },
  function: { plural: "Functions", noun: "FUNCTION", badge: "F", folders: [] },
  type: { plural: "Types", noun: "TYPE", badge: "Y", folders: [] },
  column: { plural: "Columns", noun: "COLUMN", badge: "C", folders: [] },
  constraint: { plural: "Constraints", noun: "CONSTRAINT", badge: "K", folders: [] },
  index: { plural: "Indexes", noun: "INDEX", badge: "I", folders: [] },
  trigger: { plural: "Triggers", noun: "TRIGGER", badge: "!", folders: [] },
  extension: { plural: "Extensions", noun: "EXTENSION", badge: "E", folders: [] },
  role: { plural: "Login/Group Roles", noun: "ROLE", badge: "R", folders: [] },
  tablespace: { plural: "Tablespaces", noun: "TABLESPACE", badge: "P", folders: [] },
};

export const isRelation = (kind) => kind === "table" || kind === "view" || kind === "matview";

// ---- names and values ------------------------------------------------------------------------

/** PostgreSQL's reserved words: these always need quotes as names. */
const RESERVED = new Set("all analyse analyze and any array as asc asymmetric authorization between bigint binary both case cast check collate collation column concurrently constraint create cross current_catalog current_date current_role current_schema current_time current_timestamp current_user default deferrable desc distinct do else end except false fetch for foreign freeze from full grant group having ilike in initially inner intersect into is isnull join lateral leading left like limit localtime localtimestamp natural not notnull null offset on only or order outer overlaps placing primary references returning right select session_user similar some symmetric table tablesample then to trailing true union unique user using variadic verbose when where window with".split(" "));

/** `name` as an SQL identifier, quoted only when it needs to be. */
export const ident = (name) => (/^[a-z_][a-z_0-9]*$/.test(name) && !RESERVED.has(name) ? name : `"${name.replaceAll('"', '""')}"`);

/** `value` as a string literal that is safe whatever `standard_conforming_strings` says. */
export function literal(value) {
  const quoted = value.replaceAll("\\", "\\\\").replaceAll("'", "''");
  return value.includes("\\") ? `E'${quoted}'` : `'${quoted}'`;
}

/** What typing `text` into a cell means: empty is NULL and '' is the empty string, as in pgAdmin 3. */
const typedValue = (text) => (text === "" ? "NULL" : text === "''" ? "''" : literal(text));

/** The text that typing would need to produce `value`. */
export const editText = (value) => (value === null ? "" : value === "" ? "''" : value);

// ---- viewing and editing rows ----------------------------------------------------------------

/** The SELECT behind a data tab: {name, keys, limit, filter, sort, desc}. */
export function dataSql(d) {
  let s = `SELECT * FROM ${d.name}`;
  // The line break ends a trailing -- comment.
  if (d.filter.trim()) s += `\nWHERE (${d.filter}\n)`;
  if (d.sort) s += `\nORDER BY ${ident(d.sort)}${d.desc ? " DESC" : ""}`;
  else if (d.keys.length) s += `\nORDER BY ${d.keys.map(ident).join(", ")}`;
  return d.limit ? `${s}\nLIMIT ${d.limit}` : s;
}

/** The condition that picks one row, or null when the table lacks a key column. */
export function rowFilter(keys, table, row) {
  const at = keys.map((k) => table.cols.findIndex((c) => c.name === k));
  if (!keys.length || at.includes(-1) || !table.rows[row]) return null;
  return keys.map((k, i) => `${ident(k)} = ${literal(table.rows[row][at[i]])}`).join(" AND ");
}

export const updateSql = (d, table, row, col, text) =>
  `UPDATE ${d.name} SET ${ident(table.cols[col].name)} = ${typedValue(text)} WHERE ${rowFilter(d.keys, table, row)}`;

/** `draft` has the typed text per column, or null where the default applies. */
export function insertSql(d, table, draft) {
  const set = draft.map((text, i) => [table.cols[i].name, text]).filter(([, text]) => text !== null);
  if (!set.length) return `INSERT INTO ${d.name} DEFAULT VALUES`;
  return `INSERT INTO ${d.name} (${set.map(([n]) => ident(n)).join(", ")}) VALUES (${set.map(([, t]) => typedValue(t)).join(", ")})`;
}

/** Wraps a change so that touching anything but exactly one row fails (22012) and rolls back. */
export const exactlyOne = (change) =>
  `WITH changed AS (${change} RETURNING 1) SELECT 1 / (CASE WHEN count(*) = 1 THEN 1 ELSE 0 END) FROM changed;\n`;

// ---- tree nodes ------------------------------------------------------------------------------
// A node is {kind, folder, name, detail, oid, server, parent, kids}; the root has no parent.

/** The nearest enclosing object of `kind`; the node itself counts. */
export function up(node, ...kinds) {
  for (let n = node; n?.parent; n = n.parent) if (!n.folder && kinds.includes(n.kind)) return n;
  return null;
}

export const relationOf = (node) => up(node, "table", "view", "matview");
export const databaseOf = (node) => up(node, "database")?.name ?? "";

export function qualified(node) {
  const inSchema = ["table", "view", "matview", "sequence", "function", "type", "index"].includes(node.kind);
  return (inSchema ? `${ident(up(node, "schema")?.name ?? "")}.` : "") + ident(node.name);
}

export function dropSql(node, cascade) {
  const tail = cascade ? " CASCADE;" : ";";
  const noun = KINDS[node.kind].noun;
  if (node.kind === "column" || node.kind === "constraint") return `ALTER TABLE ${qualified(relationOf(node))} DROP ${noun} ${ident(node.name)}${tail}`;
  if (node.kind === "trigger") return `DROP TRIGGER ${ident(node.name)} ON ${qualified(relationOf(node))}${tail}`;
  if (node.kind === "function") return `DROP ROUTINE ${qualified(node)}${node.detail}${tail}`;
  return `DROP ${noun} ${qualified(node)}${tail}`;
}

/** A statement naming the relation's columns when the tree has loaded them. */
export function script(verb, node) {
  const rel = qualified(node);
  const cols = (node.kids.find((k) => k.kind === "column")?.kids ?? []).map((c) => ident(c.name));
  if (verb === "insert") return cols.length ? `INSERT INTO ${rel} (${cols.join(", ")})\nVALUES (${cols.map(() => "?").join(", ")});\n` : `INSERT INTO ${rel}\nVALUES (?);\n`;
  if (verb === "update") return `UPDATE ${rel}\nSET ${(cols.length ? cols : ["column"]).map((c) => `${c} = ?`).join(",\n    ")}\nWHERE <condition>;\n`;
  return `SELECT ${cols.join(", ") || "*"}\nFROM ${rel};\n`;
}

/** A short name for each relation: the initials of its words, numbered where that is taken or reserved. */
function aliases(names) {
  const used = new Set();
  return names.map((name) => {
    const words = name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").match(/[A-Za-z][A-Za-z0-9]*/g) ?? ["t"];
    const short = words.map((w) => w[0].toLowerCase()).join("");
    let alias = short;
    for (let n = 2; used.has(alias) || RESERVED.has(alias); n++) alias = short + n;
    used.add(alias);
    return alias;
  });
}

const snake = (name) => name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "_");

/** Names that say nothing about their table, so that two columns called so are not related. */
const GENERIC = new Set(["id", "uuid", "guid", "key", "pk", "code", "name", "no", "nr", "number", "type"]);

/**
 * Pairs [column of `from`, key column of `to`] that look like an undeclared foreign key, such as
 * customer_id and customers.id, or null unless the whole key is matched. Columns are {name, type, key}.
 */
function guessKey(from, to) {
  const table = snake(to.name);
  const singular = [table, table.replace(/s$/, ""), table.replace(/es$/, ""), table.replace(/ies$/, "y")];
  const declared = to.cols.filter((c) => c.key);
  const key = declared.length ? declared : to.cols.filter((c) => snake(c.name) === "id"); // views have no keys
  const pairs = key.map((k) => {
    const own = snake(k.name);
    const wanted = [...(GENERIC.has(own) ? [] : [own]), ...singular.map((s) => `${s}_${own}`)];
    const cols = from.cols.filter((c) => c.type === k.type); // others would not compare
    const squash = (s) => s.replaceAll("_", "");
    const match = cols.find((c) => wanted.some((w) => squash(w) === squash(snake(c.name))))
      ?? cols.find((c) => wanted.some((w) => snake(c.name).endsWith(`_${w}`))); // billing_address_id
    return match && [match.name, k.name];
  });
  return pairs.length && pairs.every(Boolean) ? pairs : null;
}

/**
 * A SELECT that joins `nodes` along their foreign keys, starting from the first. `links` and
 * `columns` have the rows of a "links" request. Tables that no foreign key connects are joined where
 * a column is named after another's primary key, with a comment to say so. Each table joins by one key; any others are only mentioned, since two
 * keys to one table (say, billing and shipping address) rarely hold at once.
 */
export function joinSql(nodes, links, columns) {
  const names = aliases(nodes.map((n) => n.name));
  const alias = new Map(nodes.map((n, i) => [n.oid, names[i]]));
  const keys = new Map(); // constraint -> {from, to, on}
  for (const [id, from, to, a, b] of links) {
    if (!keys.has(id)) keys.set(id, { from, to, on: [] });
    keys.get(id).on.push(`${alias.get(from)}.${ident(a)} = ${alias.get(to)}.${ident(b)}`);
  }
  const placed = new Set([nodes[0].oid]);
  const linksOf = (n) => [...keys.values()].filter((k) => (k.from === n.oid && placed.has(k.to)) || (k.to === n.oid && placed.has(k.from)));
  const tables = new Map(nodes.map((n) => [n.oid, { name: n.name, cols: [] }]));
  for (const [oid, name, type, key] of columns) tables.get(oid).cols.push({ name, type, key: key === "true" });
  const guess = (n) => {
    for (const p of nodes) {
      if (!placed.has(p.oid)) continue;
      for (const [from, to] of [[n.oid, p.oid], [p.oid, n.oid]]) {
        const pairs = guessKey(tables.get(from), tables.get(to));
        if (pairs) return pairs.map(([a, b]) => `${alias.get(from)}.${ident(a)} = ${alias.get(to)}.${ident(b)}`).join(" AND ");
      }
    }
    return null;
  };
  const source = (n) => `${qualified(n)} ${alias.get(n.oid)}`;
  const lines = [`FROM ${source(nodes[0])}`];
  for (let rest = nodes.slice(1); rest.length; ) {
    const next = rest.find((n) => linksOf(n).length) ?? rest.find(guess) ?? rest[0];
    const [key, ...others] = linksOf(next).map((k) => k.on.join(" AND "));
    const guessed = key ? null : guess(next);
    if (guessed) lines.push("-- no foreign key, matched by column name:");
    lines.push(`JOIN ${source(next)} ON ${key ?? guessed ?? "<condition>"}`);
    // A name may hold a line break, which would end the comment.
    for (const o of others) lines.push(`    -- another foreign key: ${o.replace(/[\r\n]+/g, " ")}`);
    placed.add(next.oid);
    rest = rest.filter((n) => n !== next);
  }
  return `SELECT ${names.map((a) => `${a}.*`).join(", ")}\n${lines.join("\n")}${lines.at(-1).includes("-- ") ? "\n" : ""};\n`;
}

/** A starting point for a new object beside or below `node`. */
export function createTemplate(node) {
  const kind = node.folder ? node.kind : "schema";
  const q = ident(up(node, "schema")?.name ?? "public");
  const rel = relationOf(node);
  const t = rel ? qualified(rel) : `${q}.table_name`;
  return {
    database: "CREATE DATABASE new_database\n    ENCODING = 'UTF8';\n",
    schema: "CREATE SCHEMA new_schema;\n",
    table: `CREATE TABLE ${q}.new_table (\n    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,\n    name text NOT NULL,\n    created_at timestamptz NOT NULL DEFAULT now()\n);\n`,
    view: `CREATE OR REPLACE VIEW ${q}.new_view AS\nSELECT 1 AS example;\n`,
    matview: `CREATE MATERIALIZED VIEW ${q}.new_view AS\nSELECT 1 AS example;\n`,
    sequence: `CREATE SEQUENCE ${q}.new_sequence;\n`,
    function: `CREATE OR REPLACE FUNCTION ${q}.new_function(a integer)\nRETURNS integer\nLANGUAGE sql\nIMMUTABLE\nAS $$\n    SELECT a + 1;\n$$;\n`,
    type: `CREATE TYPE ${q}.new_type AS ENUM ('one', 'two');\n`,
    column: `ALTER TABLE ${t}\n    ADD COLUMN new_column text;\n`,
    constraint: `ALTER TABLE ${t}\n    ADD CONSTRAINT new_check CHECK (true);\n`,
    index: `CREATE INDEX new_index\n    ON ${t} (id);\n`,
    trigger: `CREATE TRIGGER new_trigger\n    BEFORE UPDATE ON ${t}\n    FOR EACH ROW EXECUTE FUNCTION ${q}.new_function();\n`,
    extension: "CREATE EXTENSION IF NOT EXISTS pg_trgm;\n",
    role: "CREATE ROLE new_role WITH LOGIN;\n",
    tablespace: "CREATE TABLESPACE new_space LOCATION '/path/to/directory';\n",
  }[kind];
}

// ---- output ----------------------------------------------------------------------------------

const quote = (s) => `"${s.replaceAll('"', '""')}"`;

/** RFC 4180 CSV with a header. NULL is an empty field and an empty string is "", as COPY does. */
export function toCsv(table) {
  const field = (v) => (v === null ? "" : v === "" || /[",\r\n]/.test(v) ? quote(v) : v);
  return [table.cols.map((c) => field(c.name)), ...table.rows.map((r) => r.map(field))].map((r) => `${r.join(",")}\r\n`).join("");
}

/** A block of cells as tab-separated text for a spreadsheet; a single cell is copied as it is. */
export function toTsv(rows) {
  if (rows.length === 1 && rows[0].length === 1) return rows[0][0] ?? "";
  return rows.map((r) => r.map((v) => (v === null ? "" : /[\t\n\r]/.test(v) ? quote(v) : v)).join("\t")).join("\n");
}

export const showMs = (ms) => (ms < 1 ? `${Math.round(ms * 1000)} us` : ms < 1000 ? `${ms.toFixed(1)} ms` : `${(ms / 1000).toFixed(2)} s`);

/** A fault the way pgAdmin's Messages pane shows it. */
export const faultText = (f) =>
  [f.message, f.code && `SQL state: ${f.code}`, f.detail && `Detail: ${f.detail}`, f.hint && `Hint: ${f.hint}`, f.position && `Character: ${f.position}`].filter(Boolean).join("\n");

// ---- highlighting ----------------------------------------------------------------------------

const KEYWORDS = new Set([...RESERVED, ..."abort add after aggregate alter always analyze before begin boolean by cascade char character checkpoint close cluster comment commit copy cost cube cycle database date decimal declare delete domain double drop each enum event exclude execute exists explain extension extract filter first float following force function generated if immutable increment index inherits insert instead int int2 int4 int8 integer interval json jsonb key language last listen lock logged login match materialized merge minvalue maxvalue move next no nothing notify nulls numeric of off option ordinality over owner owned partition policy preceding precision prepare privileges procedure publication range real recursive refresh reindex release rename replace reset restart restrict return returns revoke role rollback rollup row rows rule savepoint schema security sequence serial bigserial server set sets setof share show smallint stable start statement storage stored strict subscription superuser temp temporary text time timestamp timestamptz transaction trigger truncate type unbounded unlisten unlogged update uuid vacuum valid values varchar view volatile within without zone elsif loop while perform raise exception notice foreach exit continue found record".split(" ")]);

/** Colours for `text` as a flat list of start, end, class; plain text is left out. */
export function tokens(text) {
  const out = [];
  const lex = (from, to) => {
    const re = /(--[^\n]*)|(\/\*)|([eE]'(?:[^'\\]|\\[^]|'')*'?|'(?:[^']|'')*'?)|("(?:[^"]|"")*"?)|(\$(?:[A-Za-z_\x80-\uffff][\w\x80-\uffff]*)?\$)|([A-Za-z_\x80-\uffff][\w$\x80-\uffff]*)|(\d[\w.]*)/g;
    const part = to === text.length ? text : text.slice(0, to);
    re.lastIndex = from;
    for (let m; (m = re.exec(part)); ) {
      const at = m.index;
      if (m[1]) out.push(at, re.lastIndex, "comment");
      else if (m[2]) {
        const edge = /\/\*|\*\//g; // comments nest
        edge.lastIndex = re.lastIndex;
        let depth = 1;
        for (let e; depth && (e = edge.exec(part)); ) depth += e[0] === "/*" ? 1 : -1;
        re.lastIndex = depth ? to : edge.lastIndex;
        out.push(at, re.lastIndex, "comment");
      } else if (m[3]) out.push(at, re.lastIndex, "string");
      else if (m[5]) {
        // Function bodies are usually code too, so colour what is inside.
        const open = re.lastIndex;
        const end = part.indexOf(m[5], open);
        out.push(at, open, "string");
        if (end < 0) continue;
        lex(open, end);
        re.lastIndex = end + m[5].length;
        out.push(end, re.lastIndex, "string");
      } else if (m[6] && KEYWORDS.has(m[6].toLowerCase())) out.push(at, re.lastIndex, "keyword");
      else if (m[7]) out.push(at, re.lastIndex, "number");
    }
  };
  lex(0, text.length);
  return out;
}

/** Where the 1-based character `position` of `sql` is as a string index. PostgreSQL counts code points. */
export function indexOfCharacter(sql, position) {
  let i = 0;
  for (let n = 1; n < position && i < sql.length; n++) i += sql.codePointAt(i) > 0xffff ? 2 : 1;
  return i;
}

/** Adds or removes "-- " on every line. */
export function toggleComment(lines) {
  const filled = lines.filter((l) => l.trim());
  const all = filled.length > 0 && filled.every((l) => l.trimStart().startsWith("--"));
  return lines.map((l) => (!l.trim() ? l : all ? l.replace(/-- ?/, "") : `-- ${l}`));
}
