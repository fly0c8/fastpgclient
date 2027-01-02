import assert from "node:assert/strict";
import test from "node:test";
import * as sql from "../web/sql.js";

const table = { cols: ["id", "name", "note"].map((name) => ({ name, oid: 25 })), rows: [["7", "Ada", null]] };
const d = { name: "public.t", keys: ["id"], limit: 100, filter: "", sort: "", desc: false };

test("identifiers are quoted only when they need it", () => {
  const cases = { orders: "orders", "Order Items": '"Order Items"', 'a"b': '"a""b"', user: '"user"', "1st": '"1st"', "": '""', "a\n": '"a\n"' };
  for (const [name, want] of Object.entries(cases)) assert.equal(sql.ident(name), want);
});

test("literals cannot be broken out of", () => {
  assert.equal(sql.literal("it's"), "'it''s'");
  assert.equal(sql.literal("a\\'b"), "E'a\\\\''b'");
});

test("a data tab orders by its key until sorted, and a filter's comment can't swallow the rest", () => {
  assert.equal(sql.dataSql(d), "SELECT * FROM public.t\nORDER BY id\nLIMIT 100");
  assert.equal(sql.dataSql({ ...d, filter: "id > 1 -- x", sort: "Name", desc: true, limit: 0 }), 'SELECT * FROM public.t\nWHERE (id > 1 -- x\n)\nORDER BY "Name" DESC');
});

test("typed values: empty is NULL, '' is empty, and quotes are escaped", () => {
  assert.equal(sql.insertSql(d, table, [null, "O'Neil", "''"]), "INSERT INTO public.t (name, note) VALUES ('O''Neil', '')");
  assert.equal(sql.insertSql(d, table, [null, null, null]), "INSERT INTO public.t DEFAULT VALUES");
  assert.equal(sql.updateSql(d, table, 0, 1, ""), "UPDATE public.t SET name = NULL WHERE id = '7'");
  assert.equal(sql.rowFilter([], table, 0), null);
  assert.equal(sql.rowFilter(["gone"], table, 0), null);
  assert.equal(sql.rowFilter(["id"], table, 1), null);
});

test("drops name the right object", () => {
  const root = { folder: true, kind: "server", kids: [] };
  const node = (parent, kind, name, detail = "") => ({ parent, kind, name, detail, folder: false, kids: [] });
  const schema = node(node(root, "server", "s"), "schema", "Shop");
  const t = node(schema, "table", "orders");
  assert.equal(sql.dropSql(t, true), 'DROP TABLE "Shop".orders CASCADE;');
  assert.equal(sql.dropSql(node(t, "column", "id"), false), 'ALTER TABLE "Shop".orders DROP COLUMN id;');
  assert.equal(sql.dropSql(node(t, "trigger", "x"), false), 'DROP TRIGGER x ON "Shop".orders;');
  assert.equal(sql.dropSql(node(schema, "function", "f", "(a integer)"), false), 'DROP ROUTINE "Shop".f(a integer);');
  assert.equal(sql.relationOf(schema), null);
  assert.match(sql.createTemplate({ ...node(schema, "function", ""), folder: true }), /AS \$\$\n/);
});

test("joins follow foreign keys, whatever order the tables were picked in", () => {
  const schema = { parent: { folder: true, kind: "schema" }, kind: "schema", name: "shop", folder: false };
  const t = (oid, name) => ({ parent: schema, kind: "table", oid, name, folder: false, kids: [] });
  const [orders, items, products, addresses] = [t("1", "orders"), t("2", "order_items"), t("3", "Products"), t("4", "addresses")];
  const links = [["10", "2", "1", "order_id", "id"], ["11", "2", "3", "product_id", "id"]];
  assert.equal(sql.joinSql([orders, products, items], links, []),
    'SELECT o.*, p.*, oi.*\nFROM shop.orders o\nJOIN shop.order_items oi ON oi.order_id = o.id\nJOIN shop."Products" p ON oi.product_id = p.id;\n');
  // No key: nothing is guessed.
  assert.equal(sql.joinSql([orders, addresses], [], []), "SELECT o.*, a.*\nFROM shop.orders o\nJOIN shop.addresses a ON <condition>;\n");
  // A key of two columns is one condition, and a second key is only mentioned.
  assert.equal(sql.joinSql([orders, addresses], [["5", "1", "4", "bill", "id"], ["5", "1", "4", "Zone", "zone"], ["6", "1", "4", "ship\nto", "id"]], []),
    'SELECT o.*, a.*\nFROM shop.orders o\nJOIN shop.addresses a ON o.bill = a.id AND o."Zone" = a.zone\n    -- another foreign key: o."ship to" = a.id\n;\n');
  // Aliases stay apart and off the reserved words.
  assert.match(sql.joinSql([t("1", "a_s"), t("2", "orders"), t("3", "old"), t("4", "日本")], [], []), /^SELECT as2\.\*, o\.\*, o2\.\*, t\.\*\n/);
});

test("without foreign keys, joins match columns named after a primary key", () => {
  const schema = { parent: { folder: true, kind: "schema" }, kind: "schema", name: "s", folder: false };
  // Columns are "name type", with a * on those of the primary key.
  const from = (tables) => {
    const nodes = Object.keys(tables).map((name, i) => ({ parent: schema, kind: "table", oid: String(i), name, folder: false, kids: [] }));
    const cols = Object.values(tables).flatMap((list, i) => list.map((c) => [String(i), ...c.replace("*", "").split(" "), String(c.includes("*"))]));
    return sql.joinSql(nodes, [], cols).split("\n").filter((l) => l.startsWith("JOIN")).map((l) => l.replace(/;$/, "").split(" ON ")[1]);
  };
  assert.deepEqual(from({ orders: ["*id N", "customer_id N"], customers: ["*id N"] }), ["o.customer_id = c.id"]);
  assert.deepEqual(from({ categories: ["*id N"], products: ["*id N", "categoryId N"] }), ['p."categoryId" = c.id']);
  assert.deepEqual(from({ orders: ["*id N", "billing_address_id N"], addresses: ["*id N"] }), ["o.billing_address_id = a.id"]);
  assert.deepEqual(from({ film: ["*film_id N"], inventory: ["*inventory_id N", "film_id N"] }), ["i.film_id = f.film_id"]);
  assert.deepEqual(from({ orders: ["*id N"], products: ["*id N"], order_items: ["*order_id N", "*product_id N"] }), ["oi.order_id = o.id", "oi.product_id = p.id"]);
  assert.deepEqual(from({ orders: ["*tenant_id N", "*id N"], items: ["*id N", "tenant_id N", "order_id N"] }), ["i.tenant_id = o.tenant_id AND i.order_id = o.id"]);
  // Two ids, half a key, or types that don't compare are no match.
  assert.deepEqual(from({ a: ["*id N"], b: ["*id N"] }), ["<condition>"]);
  assert.deepEqual(from({ orders: ["*tenant_id N", "*id N"], items: ["*id N", "order_id N"] }), ["<condition>"]);
  assert.deepEqual(from({ orders: ["*id N", "customer_id S"], customers: ["*id N"] }), ["<condition>"]);
});

test("csv quotes specials and keeps NULL apart from empty", () => {
  const t = { cols: [{ name: "id" }, { name: "a,b" }], rows: [["1", 'say "hi"\tnow'], [null, ""]] };
  assert.equal(sql.toCsv(t), 'id,"a,b"\r\n1,"say ""hi""\tnow"\r\n,""\r\n');
  assert.equal(sql.toTsv([[t.rows[0][1]]]), 'say "hi"\tnow');
  assert.equal(sql.toTsv(t.rows), '1\t"say ""hi""\tnow"\n\t');
});

test("highlighting follows nested comments, strings and function bodies", () => {
  const show = (text) => {
    const t = sql.tokens(text);
    return Array.from({ length: t.length / 3 }, (_, i) => `${t[i * 3 + 2]}:${text.slice(t[i * 3], t[i * 3 + 1])}`);
  };
  assert.deepEqual(show("SELECT 'a''b', x1 -- c"), ["keyword:SELECT", "string:'a''b'", "comment:-- c"]);
  assert.deepEqual(show("/* a /* b */ c */ 12"), ["comment:/* a /* b */ c */", "number:12"]);
  assert.deepEqual(show("$x$ don't $x$ null"), ["string:$x$", "string:'t ", "string:$x$", "keyword:null"]);
  assert.deepEqual(show(String.raw`E'a\'b' 'c\' d`), [String.raw`string:E'a\'b'`, String.raw`string:'c\'`]);
  assert.deepEqual(show("'open"), ["string:'open"]);
});

test("error positions count code points", () => {
  assert.equal(sql.indexOfCharacter("é😀 x", 4), 4);
  assert.equal(sql.indexOfCharacter("ab", 99), 2);
});

test("commenting twice changes nothing", () => {
  const lines = ["select 1", "", "  from t"];
  const once = sql.toggleComment(lines);
  assert.deepEqual(once, ["-- select 1", "", "--   from t"]);
  assert.deepEqual(sql.toggleComment(once), lines);
});
