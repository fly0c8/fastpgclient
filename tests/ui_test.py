"""Drives the real program in a browser against the throwaway server that test.sh describes.

Needs Playwright for Python. Set FASTPG_CHROMIUM to use a browser other than Playwright's own,
and FASTPG_SHOTS to a folder to take the pictures in docs/.
"""
import json, os, re, subprocess, sys, tempfile, time
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parent.parent
PORT = os.environ["FASTPG_TEST_PORT"]
URL = f"postgres://postgres:testpw@127.0.0.1:{PORT}/demo"
SHOTS = os.environ.get("FASTPG_SHOTS")


def psql(sql):
    r = subprocess.run(["psql", "-qAtX", "-v", "ON_ERROR_STOP=1", URL, "-c", sql], capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    return r.stdout.strip()


class Client:
    def __init__(self, page):
        self.p = page
        self.grid = page.locator(".page:visible .grid:visible")
        self.editor = page.locator(".page:visible .editor textarea")
        self.dialog = page.locator("dialog")
        self.status = page.locator("#message")

    def node(self, text, kind=""):
        return self.p.locator(f"#tree .row{kind}").filter(has=self.p.get_by_text(text, exact=True))

    def open(self, text, kind=""):
        row = self.node(text, kind)
        if row.get_attribute("aria-expanded") != "true":
            row.locator(".twist").click()
        expect(row).to_have_attribute("aria-expanded", "true")

    def folder(self, name):
        row = self.p.locator("#tree .row.folder").filter(has_text=re.compile(rf"{name} \(\d+\)"))
        row.locator(".twist").click()
        expect(row).to_have_attribute("aria-expanded", "true")

    def menu(self, node, item):
        node.click(button="right")
        self.p.get_by_role("menuitem", name=item, exact=True).click()

    def cell(self, row, col):
        """The text of a cell on screen, found by its position."""
        return self.grid.evaluate("""(g, [row, col]) => {
            const name = [...g.querySelectorAll('.title')].find((t) => t.title === col);
            const y = [...g.querySelectorAll('.gutter div')].find((d) => d.textContent === String(row)).getBoundingClientRect().top;
            const c = [...g.querySelectorAll('.cell')].find((c) => c.style.left === name.style.left && Math.abs(c.getBoundingClientRect().top - y) < 3);
            const r = c.getBoundingClientRect();
            return {text: c.textContent, x: r.x + 10, y: r.y + r.height / 2};
        }""", [row, col])

    def text(self, row, col):
        return self.cell(row, col)["text"]

    def edit(self, row, col, value, key="Enter"):
        at = self.cell(row, col)
        self.p.mouse.dblclick(at["x"], at["y"])
        box = self.grid.locator("input")
        expect(box).to_be_focused()
        box.fill(value)
        box.press(key)

    def loaded(self):
        """Waits for a data tab; the status line won't do, as the tree writes there too."""
        expect(self.p.locator(".page:visible").get_by_role("button", name="Reload (F5)")).to_be_enabled()
        expect(self.grid).to_be_visible()

    def run(self, sql):
        expect(self.p.get_by_role("button", name="Execute (F5)")).to_be_enabled()
        self.editor.fill(sql)
        self.editor.press("F5")
        expect(self.p.get_by_role("button", name="Execute (F5)")).to_be_enabled()

    def close_tab(self):
        self.p.keyboard.press("Alt+w")

    def shot(self, name):
        if SHOTS:
            self.p.screenshot(path=f"{SHOTS}/{name}.png")


def browse(c):
    expect(c.p.locator("#server")).to_contain_text("PostgreSQL")
    c.folder("Databases")
    c.open("demo", ".database")
    c.folder("Schemas")
    c.open("shop", ".schema")
    c.folder("Tables")
    c.open("orders", ".table")
    c.node("orders", ".table").click()
    expect(c.p.locator(".pairs")).to_contain_text("Rows (estimated)")
    expect(c.p.locator(".page:visible .editor .code")).to_contain_text("CREATE TABLE shop.orders")
    c.shot("table")
    c.p.get_by_role("tab", name="Statistics").click()
    expect(c.grid.locator(".cell").first).to_have_text("Table size")
    c.p.get_by_role("tab", name="Dependencies").click()
    expect(c.p.locator(".pairs")).to_contain_text("used by")
    c.p.get_by_role("tab", name="Properties").click()


def query(c):
    c.p.keyboard.press("Control+e")
    expect(c.editor).to_be_focused()
    c.p.keyboard.type("select 1;")
    c.p.keyboard.press("Enter")
    c.p.keyboard.type("  select 'x' as a, null as b")
    c.p.keyboard.press("Enter")
    c.p.keyboard.type("-- end")
    assert c.editor.input_value() == "select 1;\n  select 'x' as a, null as b\n  -- end"
    c.p.keyboard.press("Control+Enter")
    expect(c.p.get_by_role("tab", name="Result 2")).to_have_class("on")
    assert (c.text(1, "a"), c.text(1, "b")) == ("x", "NULL")
    c.p.get_by_role("tab", name="Messages").click()
    expect(c.p.locator("pre.pane.text")).to_contain_text("returned successfully")

    # Editing commands are single undo steps.
    c.editor.fill("a\nb")
    c.editor.press("Control+a")
    c.editor.press("Control+/")
    assert c.editor.input_value() == "-- a\n-- b"
    c.editor.press("Tab")
    assert c.editor.input_value() == "    -- a\n    -- b"
    c.editor.press("Shift+Tab")
    c.editor.press("Control+/")
    assert c.editor.input_value() == "a\nb"
    c.editor.press("Control+z")
    assert c.editor.input_value() == "-- a\n-- b"

    # The coloured copy lies exactly under the text.
    c.editor.fill("select 'é😀' -- \u4f60\u597d")
    a, b = c.editor.bounding_box(), c.p.locator(".page:visible .editor .code").bounding_box()
    assert abs(a["x"] + 6 - b["x"]) < 1 and abs(a["y"] - b["y"]) < 1

    # Errors are marked in the text, also when explaining a selection.
    c.run("select '😀';\nselect nope from shop.orders")
    expect(c.p.locator(".wrong")).to_have_text("nope")
    expect(c.p.locator("pre.pane.text")).to_contain_text("42703")
    expect(c.p.locator("#caret")).to_have_text("Ln 2, Col 8")
    c.editor.evaluate("(a) => a.setSelectionRange(13, a.value.length)")
    c.editor.press("F7")
    expect(c.p.locator(".wrong")).to_have_text("nope")

    c.run("begin")
    expect(c.p.locator(".wrong")).to_have_count(0)
    expect(c.p.locator("#tx")).to_have_text("Transaction open")
    c.run("rollback")
    expect(c.p.locator("#tx")).to_have_text("")

    # A running statement can be cancelled while others work.
    c.editor.fill("select pg_sleep(30)")
    c.editor.press("F5")
    c.p.wait_for_timeout(300)
    c.p.locator(".page:visible").get_by_role("button", name="Cancel").click()
    expect(c.p.locator("pre.pane.text")).to_contain_text("57014")
    c.run("copy shop.no_key from stdin")
    expect(c.p.locator("pre.pane.text")).to_contain_text("not supported here")

    with c.p.expect_download() as d:
        c.run("select 1 as \"a,b\", '' as c, null as d")
        c.p.evaluate("window.showSaveFilePicker = undefined")
        c.p.get_by_role("button", name="Export CSV").click()
    assert Path(d.value.path()).read_bytes() == b'"a,b",c,d\r\n1,"",\r\n'


def big_result(c):
    c.run("select i, repeat('x', i % 50) as x, i * 2 as twice from generate_series(1, 1000000) i")
    expect(c.status).to_have_text("1000000 rows", timeout=60_000)
    c.grid.focus()
    c.p.keyboard.press("Control+End")
    assert c.text(1000000, "twice") == "2000000"
    c.p.keyboard.press("PageUp")
    c.p.keyboard.press("Control+Home")
    assert c.text(1, "i") == "1"
    # Select a block with the mouse and copy it.
    a, b = c.cell(2, "i"), c.cell(3, "x")
    c.p.mouse.move(a["x"], a["y"]); c.p.mouse.down(); c.p.mouse.move(b["x"], b["y"], steps=4); c.p.mouse.up()
    c.p.keyboard.press("Control+c")
    assert c.p.evaluate("navigator.clipboard.readText()") == "2\txx\n3\txxx"
    # Drag a column's edge.
    title = c.grid.locator(".title").nth(1)
    before = title.bounding_box()
    c.p.mouse.move(before["x"] + before["width"] - 3, before["y"] + 9)
    c.p.mouse.down(); c.p.mouse.move(before["x"] + before["width"] + 57, before["y"] + 9, steps=5); c.p.mouse.up()
    after = c.grid.locator(".title").nth(1).bounding_box()["width"] - before["width"]
    assert 50 < after < 70, after
    assert abs(c.grid.locator(".title").nth(2).bounding_box()["x"] - c.cell(1, "twice")["x"] + 10) < 1
    # Unsaved SQL asks before closing.
    c.close_tab()
    expect(c.dialog).to_contain_text("Close this tab?")
    c.p.keyboard.press("Escape")
    c.close_tab()
    c.dialog.get_by_role("button", name="Close").click()
    expect(c.p.locator(".tab")).to_have_count(1)


def edit_data(c):
    psql('''DROP TABLE IF EXISTS shop."Edit Me"; CREATE TABLE shop."Edit Me" (a int, "B b" text, c text DEFAULT 'dflt', PRIMARY KEY (a, "B b"));
            INSERT INTO shop."Edit Me" VALUES (1, 'it''s', 'x'), (2, 'two', NULL), (4, 'four', E'two\nlines')''')
    c.menu(c.p.locator("#tree .row.folder.table"), "Refresh")
    node = c.node("Edit Me", ".table")
    node.dblclick()
    c.loaded()
    c.edit(1, "c", "né'w\\")
    c.loaded()
    assert c.text(1, "c") == "né'w\\" and psql('SELECT c FROM shop."Edit Me" WHERE a = 1') == "né'w\\"
    c.edit(1, "c", "nope", key="Escape")
    c.edit(1, "c", "")
    c.loaded()
    assert c.text(1, "c") == "NULL"
    c.edit(1, "c", "''")
    c.loaded()
    assert psql('SELECT c IS NOT NULL FROM shop."Edit Me" WHERE a = 1') == "t"

    # Line breaks survive an edit.
    at = c.cell(3, "c")
    c.p.mouse.dblclick(at["x"], at["y"])
    c.dialog.locator("textarea").fill("three\nmore\nlines")
    c.dialog.get_by_role("button", name="Save").click()
    c.loaded()
    assert psql('SELECT c FROM shop."Edit Me" WHERE a = 4') == "three\nmore\nlines"

    c.p.get_by_role("button", name="Add Row").click()
    c.edit("new", "a", "3")
    c.edit("new", "B b", "three")
    c.p.get_by_role("button", name="Save Row").click()
    c.loaded()
    assert c.text(3, "c") == "dflt"

    # Someone else deletes a row first: the edit is refused, not silently lost.
    psql('DELETE FROM shop."Edit Me" WHERE a = 2')
    c.edit(2, "c", "late")
    expect(c.dialog).to_contain_text("Row not changed")
    c.p.keyboard.press("Enter")

    at = c.cell(1, "a")
    c.p.mouse.click(at["x"], at["y"])
    c.p.get_by_role("button", name="Delete Row").click()
    expect(c.dialog).to_contain_text("a = '1'")
    c.dialog.get_by_role("button", name="Delete").click()
    c.loaded()
    assert psql('SELECT string_agg(a::text, \',\' ORDER BY a) FROM shop."Edit Me"') == "3,4"

    c.p.get_by_label("Filter").fill("a > 3 -- comment")
    c.p.keyboard.press("Enter")
    c.loaded()
    expect(c.grid.locator(".gutter div")).to_have_count(1)
    c.close_tab()

    c.node("orders", ".table").dblclick()
    c.loaded()
    c.grid.locator(".title", has_text="total").click()
    c.grid.locator(".title", has_text="total ▴").click()
    expect(c.grid.locator(".title", has_text="total ▾")).to_be_visible()
    c.loaded()
    assert c.text(1, "total") == psql("SELECT max(total) FROM shop.orders")
    # Columns grow for what the new order brings up.
    assert c.grid.evaluate("(g) => [...g.querySelectorAll('.cell.right')].every((e) => e.scrollWidth <= e.clientWidth)")
    c.shot("data")
    c.close_tab()

    # Drop it from the tree; its neighbours stay open.
    node.click()
    c.p.keyboard.press("Delete")
    expect(c.dialog).to_contain_text('DROP TABLE shop."Edit Me";')
    c.dialog.get_by_role("button", name="Run It").click()
    expect(node).to_have_count(0)
    expect(c.node("orders", ".table")).to_have_attribute("aria-expanded", "true")


def unsortable(c):
    psql("DROP TABLE IF EXISTS shop.docs; CREATE TABLE shop.docs (id int PRIMARY KEY, j json); INSERT INTO shop.docs VALUES (1, '{}')")
    c.menu(c.p.locator("#tree .row.folder.table"), "Refresh")
    c.node("docs", ".table").dblclick()
    c.loaded()
    c.grid.locator(".title", has_text="j").click()
    expect(c.dialog).to_contain_text("ordering operator")
    c.p.keyboard.press("Enter")
    c.edit(1, "j", "[1]")
    c.loaded()
    assert c.text(1, "j") == "[1]"
    c.close_tab()
    psql("DROP TABLE shop.docs")


def hostile_names(c):
    name = "<img src=x onerror=alert(1)>"
    psql(f'CREATE TABLE IF NOT EXISTS shop."{name}" ("{name}" text PRIMARY KEY); INSERT INTO shop."{name}" VALUES (\'{name}\') ON CONFLICT DO NOTHING')
    c.menu(c.p.locator("#tree .row.folder.table"), "Refresh")
    c.node(name, ".table").dblclick()
    c.loaded()
    assert c.text(1, name) == name
    assert c.p.locator("img").count() == 0
    c.close_tab()
    psql(f'DROP TABLE shop."{name}"')


def join(c):
    button = c.p.get_by_role("button", name="Join Tables")
    picked = c.p.locator("#tree .row[aria-selected=true]")
    c.node("orders", ".table").click()
    expect(button).to_be_disabled()
    c.node("customers", ".table").click(modifiers=["Control"])
    expect(picked).to_have_count(2)
    expect(c.p.get_by_role("button", name="Drop")).to_be_disabled()
    c.p.keyboard.press("Delete")
    expect(c.dialog).to_have_count(0)
    button.click()
    expect(c.editor).to_have_value("SELECT o.*, c.*\nFROM shop.orders o\nJOIN shop.customers c ON o.customer_id = c.id;\n")
    c.p.keyboard.press("F5")
    expect(c.status).to_have_text("50000 rows")
    c.close_tab()
    # Ctrl+click takes a table out again, and Shift+click adds all up to it.
    c.node("customers", ".table").click(modifiers=["Control"])
    expect(picked).to_have_count(1)
    expect(button).to_be_disabled()
    c.node("no_key", ".table").click()
    c.node("orders", ".table").click(modifiers=["Shift"])
    expect(picked).to_have_count(2)
    c.menu(c.node("no_key", ".table"), "Join in Query Tool")
    expect(c.editor).to_have_value("SELECT nk.*, o.*\nFROM shop.no_key nk\nJOIN shop.orders o ON <condition>;\n")
    c.close_tab()
    # Undeclared keys are matched by name.
    psql("DROP TABLE IF EXISTS shop.refunds; CREATE TABLE shop.refunds (id int PRIMARY KEY, order_id int)")
    c.menu(c.p.locator("#tree .row.folder.table"), "Refresh")
    c.node("refunds", ".table").click()
    c.node("orders", ".table").click(modifiers=["Control"])
    button.click()
    expect(c.editor).to_have_value("SELECT r.*, o.*\nFROM shop.refunds r\n-- no foreign key, matched by column name:\nJOIN shop.orders o ON r.order_id = o.id;\n")
    c.p.keyboard.press("F5")
    expect(c.status).to_have_text("0 rows")
    c.close_tab()
    psql("DROP TABLE shop.refunds")
    # A plain click goes back to one.
    c.node("orders", ".table").click()
    expect(picked).to_have_count(1)


def servers(c, config):
    c.p.get_by_role("button", name="Add Server").click()
    c.p.get_by_label("Name").fill("Second")
    c.p.get_by_label("Host").fill("127.0.0.1")
    c.p.get_by_label("Port").fill("0")
    c.p.get_by_label("Password").fill("wrong")
    c.p.get_by_role("button", name="Save & Connect").click()
    expect(c.dialog).to_contain_text("between 1 and 65535")
    c.p.get_by_label("Port").fill(PORT)
    c.p.get_by_role("button", name="Save & Connect").click()
    expect(c.dialog).to_contain_text("Password for postgres@127.0.0.1")
    c.p.get_by_label("Password").fill("testpw")
    c.p.keyboard.press("Enter")
    expect(c.p.locator("#server")).to_contain_text("PostgreSQL")
    c.p.get_by_role("button", name="Dark").click()
    expect(c.p.locator("html")).to_have_attribute("data-theme", "dark")
    c.p.wait_for_timeout(200)
    saved = config.read_text()
    assert "testpw" not in saved and "wrong" not in saved
    assert json.loads(saved) == {"light": False, "servers": [{"name": "Second", "host": "127.0.0.1", "port": int(PORT), "user": "postgres", "database": "postgres", "sslmode": "prefer"}]}
    c.p.get_by_role("button", name="Light").click()
    # The password is saved in the browser, and handed to a program that has none.
    stored = "() => Object.entries(localStorage)"
    assert c.p.evaluate(stored) == [[f'password:["127.0.0.1",{PORT},"postgres"]', "testpw"]]
    c.p.evaluate("""async () => {
        const { servers } = await (await fetch('/api/state')).json();
        const { id } = servers.find((s) => s.name === 'Second');
        await fetch(`/api/servers/${id}/password`, { method: 'PUT', body: '""' });
    }""")
    c.p.reload()
    c.node("Second", ".server").click()
    expect(c.p.locator("#server")).to_be_empty()
    c.node("Second", ".server").locator(".twist").click()
    expect(c.p.locator("#server")).to_contain_text("PostgreSQL")
    c.menu(c.node("Second", ".server"), "Disconnect")
    expect(c.p.locator(".hint")).to_contain_text("Not connected")
    c.menu(c.node("Second", ".server"), "Remove Server...")
    c.dialog.get_by_role("button", name="Remove").click()
    expect(c.node("Second", ".server")).to_have_count(0)
    assert c.p.evaluate(stored) == [[f'password:["127.0.0.1",{PORT},"postgres"]', "testpw"]]  # the first server shares it


def main():
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
        sql = Path(tmp) / "hello.sql"
        sql.write_text("-- from the command line\nselect 42 as answer;\n")
        program = subprocess.Popen([ROOT / "fastpgclient", "-no-browser", "-addr", "127.0.0.1:0", URL, sql], env={**os.environ, "XDG_CONFIG_HOME": tmp}, stdout=subprocess.PIPE, text=True)
        try:
            link = re.search(r"http://\S+", program.stdout.readline())[0]
            chrome = pw.chromium.launch(executable_path=os.environ.get("FASTPG_CHROMIUM") or None)
            context = chrome.new_context(viewport={"width": 1280, "height": 800}, permissions=["clipboard-read", "clipboard-write"])
            page = context.new_page()
            page.set_default_timeout(10_000)
            trouble = []
            page.on("pageerror", lambda e: trouble.append(str(e)))
            page.on("console", lambda m: trouble.append(m.text) if m.type == "error" and "400 (Bad Request)" not in m.text else None)  # servers() sends a bad port
            page.goto(link)
            assert "key=" not in page.url
            c = Client(page)
            expect(c.editor).to_have_value(sql.read_text())
            c.p.keyboard.press("F5")
            expect(c.grid.locator(".cell")).to_have_text("42")
            c.close_tab()
            for step in [lambda: browse(c), lambda: query(c), lambda: big_result(c), lambda: edit_data(c), lambda: unsortable(c), lambda: hostile_names(c), lambda: join(c), lambda: servers(c, Path(tmp) / "fastpgclient/servers.json")]:
                step()
                assert not trouble, trouble
            c.p.keyboard.press("Control+e")
            page.set_viewport_size({"width": 420, "height": 260})
            page.wait_for_timeout(100)
            assert not trouble, trouble
            # Stopping the program is reported, not left hanging.
            program.terminate()
            expect(c.status).to_contain_text("was lost")
            assert program.wait(5) == 0
            chrome.close()
        except BaseException:
            if "page" in locals():
                page.screenshot(path=os.path.join(tempfile.gettempdir(), "fastpgclient-failure.png"))
            raise
        finally:
            program.kill()
    print("ui: ok")


if __name__ == "__main__":
    main()
