package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
)

// These need the throwaway server that test.sh describes.
func liveTarget(t *testing.T) Target {
	port, err := strconv.Atoi(os.Getenv("FASTPG_TEST_PORT"))
	if err != nil {
		t.Skip("FASTPG_TEST_PORT is not set")
	}
	return Target{Host: "127.0.0.1", Port: port, User: "postgres", Password: "testpw", Database: "demo", SSLMode: "prefer"}
}

type result struct {
	cols []Column
	rows [][]*string
	tag  string
}

type outcome struct {
	tables []result
	done   Reply
}

func (o *outcome) take(m Reply) {
	switch m.Kind {
	case "table":
		o.tables = append(o.tables, result{cols: m.Cols})
	case "rows", "end":
		r := &o.tables[len(o.tables)-1]
		r.rows = append(r.rows, m.Rows...)
		r.tag = m.Tag
	case "done":
		o.done = m
	}
}

func runOn(s *Session, target Target, sql string) outcome {
	var o outcome
	s.run(1, target, sql, func(m Reply) error { o.take(m); return nil })
	return o
}

// ask is runOn for SQL that must work.
func ask(t *testing.T, s *Session, target Target, sql string) []result {
	t.Helper()
	o := runOn(s, target, sql)
	if o.done.Fault != nil {
		t.Fatalf("%+v\n%s", *o.done.Fault, sql)
	}
	return o.tables
}

func liveSession(t *testing.T) (*Session, Target) {
	target := liveTarget(t)
	s := newSession(context.Background())
	t.Cleanup(s.close)
	return s, target
}

func TestLiveEveryObjectDescribesItself(t *testing.T) {
	s, target := liveSession(t)
	seen := map[string]bool{}
	var crawl func(kind, id, name string)
	crawl = func(kind, id, name string) {
		seen[kind] = true
		sql, err := detailsQuery(kind, id)
		if err != nil {
			t.Fatal(err)
		}
		d := ask(t, s, target, sql)
		if len(d) != 4 || len(d[0].rows) == 0 || len(d[1].rows) != 1 || d[1].rows[0][0] == nil {
			t.Errorf("%s %s has no properties or SQL", kind, name)
		}
		// The system schemas hold thousands of functions of the same few kinds.
		if childrenSQL[kind] == "" || kind == "schema" && name != "shop" {
			return
		}
		sql, _ = childrenQuery(kind, id)
		for _, r := range ask(t, s, target, sql) {
			for _, row := range r.rows {
				crawl(*row[0], *row[1], *row[2])
			}
		}
	}
	crawl("server", "0", "live")
	if len(seen) != 16 {
		t.Errorf("only met %v", seen)
	}
}

func TestLiveTableSQLRecreatesAnEqualTable(t *testing.T) {
	s, target := liveSession(t)
	ddl := func(name string) string {
		id := *ask(t, s, target, "SELECT '"+name+"'::regclass::oid")[0].rows[0][0]
		return *ask(t, s, target, withOid(ddlSQL["table"], id))[0].rows[0][0]
	}
	ask(t, s, target, "BEGIN")
	defer ask(t, s, target, "ROLLBACK")
	names := []string{"shop.orders", `shop."Odd Table"`, "shop.events"}
	var before []string
	for _, n := range names {
		before = append(before, ddl(n))
	}
	ask(t, s, target, `DROP TABLE shop.orders CASCADE; DROP TABLE shop."Odd Table", shop.events`)
	for _, sql := range before {
		ask(t, s, target, sql)
	}
	for i, n := range names {
		if ddl(n) != before[i] {
			t.Errorf("%s changed:\n%s\n%s", n, before[i], ddl(n))
		}
	}
	if !strings.Contains(before[0], "CREATE INDEX orders_open_idx") || !strings.Contains(before[0], "CREATE TRIGGER orders_touch") {
		t.Error(before[0])
	}
}

func TestLiveKeysComeInKeyOrder(t *testing.T) {
	s, target := liveSession(t)
	id := *ask(t, s, target, `SELECT 'shop."Odd Table"'::regclass::oid`)[0].rows[0][0]
	r := ask(t, s, target, keysQuery(id))[0].rows
	if len(r) != 2 || *r[0][0] != "Key A" || *r[1][0] != "key'b" {
		t.Errorf("%v", r)
	}
}

func TestLiveLinksPairColumnsInKeyOrder(t *testing.T) {
	s, target := liveSession(t)
	ask(t, s, target, "BEGIN")
	defer ask(t, s, target, "ROLLBACK")
	ask(t, s, target, `CREATE TABLE shop.odd_child (b text, a int, up int, CHECK (a > 0), FOREIGN KEY (a, b) REFERENCES shop."Odd Table");
ALTER TABLE shop.odd_child ADD PRIMARY KEY (a), ADD FOREIGN KEY (up) REFERENCES shop.odd_child`)
	var ids []string
	for _, n := range []string{`shop."Odd Table"`, "shop.odd_child", "shop.orders"} {
		ids = append(ids, *ask(t, s, target, "SELECT '"+n+"'::regclass::oid")[0].rows[0][0])
	}
	tables := ask(t, s, target, linksQuery(ids))
	r := tables[0].rows
	if len(r) != 2 || *r[0][1] != ids[1] || *r[0][2] != ids[0] || *r[0][3] != "a" || *r[0][4] != "Key A" || *r[1][3] != "b" || *r[1][4] != "key'b" {
		t.Errorf("%v", r)
	}
	var keys []string
	for _, c := range tables[1].rows {
		if *c[3] == "true" {
			keys = append(keys, *c[1]+" "+*c[2])
		}
	}
	slices.Sort(keys)
	if !slices.Equal(keys, []string{"Key A N", "a N", "id N", "key'b S"}) {
		t.Errorf("%v", keys)
	}
}

func TestLiveResultsAndFaults(t *testing.T) {
	s, target := liveSession(t)
	o := runOn(s, target, "SELECT NULL AS a, '' AS b; SELECT i FROM generate_series(1, 5000) i; DO $$BEGIN RAISE NOTICE 'hey'; END$$")
	if o.done.Fault != nil || len(o.tables) != 3 || len(o.tables[1].rows) != 5000 || o.tables[2].tag != "DO" {
		t.Fatalf("%+v, %d tables", o.done, len(o.tables))
	}
	if r := o.tables[0].rows[0]; r[0] != nil || *r[1] != "" {
		t.Error("NULL and empty were mixed up")
	}
	if !slices.Equal(o.done.Notices, []string{"NOTICE: hey"}) {
		t.Errorf("notices %v", o.done.Notices)
	}
	if o := runOn(s, target, "SELECT 'é', nope"); o.done.Fault == nil || o.done.Fault.Code != "42703" || o.done.Fault.Position != 13 {
		t.Errorf("%+v", o.done.Fault)
	}
	if o := runOn(s, target, "BEGIN"); !o.done.InTx {
		t.Error("the open transaction is not reported")
	}
	// COPY over the connection has nowhere to go. It must say so and not wedge the session.
	if o := runOn(s, target, "COPY (SELECT 1) TO STDOUT"); o.done.Fault != nil || len(o.done.Notices) != 1 {
		t.Errorf("%+v", o.done)
	}
	over := make(chan outcome, 1)
	go func() { over <- runOn(s, target, "COPY shop.no_key FROM STDIN") }()
	select {
	case o := <-over:
		if o.done.Fault == nil || o.done.Fault.Code != "57014" {
			t.Errorf("%+v", o.done.Fault)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("COPY FROM STDIN hangs")
	}
	ask(t, s, target, "ROLLBACK")
	target.Password = "wrong"
	if o := runOn(s, target, "SELECT 1"); o.done.Fault == nil || o.done.Fault.Code != "28P01" {
		t.Errorf("%+v", o.done.Fault)
	}
}

// openPage connects to a running App the way a browser does.
func openPage(t *testing.T, target Target) (*websocket.Conn, int) {
	store := openStore(filepath.Join(t.TempDir(), "s.json"))
	server := store.add(Profile{Name: "live", Host: target.Host, Port: target.Port, User: target.User, Database: target.Database, SSLMode: target.SSLMode}, target.Password, true)
	app := newApp(store, 1, nil)
	srv := httptest.NewServer(app.handler())
	t.Cleanup(srv.Close)
	ws, _, err := websocket.Dial(t.Context(), srv.URL+"/api/link", &websocket.DialOptions{HTTPHeader: http.Header{"Cookie": {app.cookie + "=" + app.key}}})
	if err != nil {
		t.Fatal(err)
	}
	ws.SetReadLimit(-1)
	t.Cleanup(func() { ws.CloseNow() })
	return ws, server.ID
}

func TestLiveCancelLeavesOtherSessionsAlone(t *testing.T) {
	ws, server := openPage(t, liveTarget(t))
	tell := func(q Request) {
		q.Server = server
		if err := wsjson.Write(t.Context(), ws, q); err != nil {
			t.Fatal(err)
		}
	}
	tell(Request{ID: 1, Op: "run", Session: "a", SQL: "SELECT pg_sleep(30)"})
	var order []string
	for len(order) < 2 {
		var m Reply
		if err := wsjson.Read(t.Context(), ws, &m); err != nil {
			t.Fatal(err)
		}
		if m.Kind == "started" && m.ID == 1 {
			tell(Request{ID: 2, Op: "run", Session: "b", SQL: "SELECT 1"})
		}
		if m.Kind == "done" {
			code := "ok"
			if m.Fault != nil {
				code = m.Fault.Code
			}
			order = append(order, strconv.Itoa(m.ID)+" "+code)
			if m.ID == 2 {
				tell(Request{Op: "cancel", Session: "a", Target: 1})
			}
		}
	}
	if !slices.Equal(order, []string{"2 ok", "1 57014"}) {
		t.Error(order)
	}
}

func TestLiveClosingThePageStopsItsWork(t *testing.T) {
	s, target := liveSession(t)
	ws, server := openPage(t, target)
	wsjson.Write(t.Context(), ws, Request{ID: 1, Op: "run", Session: "a", Server: server, SQL: "BEGIN; LOCK TABLE shop.no_key; SELECT pg_sleep(30) /* left behind */"})
	var m Reply
	wsjson.Read(t.Context(), ws, &m)
	time.Sleep(200 * time.Millisecond)
	ws.CloseNow()
	for range 50 {
		time.Sleep(100 * time.Millisecond)
		n := *ask(t, s, target, "SELECT count(*) FROM pg_stat_activity WHERE query LIKE '%left behind%' AND pid <> pg_backend_pid()")[0].rows[0][0]
		if n == "0" {
			return
		}
	}
	t.Error("the statement is still running")
}
