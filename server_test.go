package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestOnlyDigitsReachSQLAsAnOid(t *testing.T) {
	for id, want := range map[string]string{"123.4": "123/4", "1;drop": "1/0", "": "0/0"} {
		if got := withOid("{o}/{a}", id); got != want {
			t.Errorf("%q gave %s, want %s", id, got, want)
		}
	}
}

func TestOnlyDigitsReachTheLinksQuery(t *testing.T) {
	if got := linksQuery([]string{"12", "3) OR (1=1"}); strings.Count(got, "IN (0,12,311)") != 3 {
		t.Error(got)
	}
	linksQuery(nil)
}

func TestEveryKindDescribesItself(t *testing.T) {
	for kind := range propertiesSQL {
		if ddlSQL[kind] == "" {
			t.Errorf("no SQL for %s", kind)
		}
	}
	if len(propertiesSQL) != 16 || len(ddlSQL) != 16 {
		t.Errorf("%d and %d kinds", len(propertiesSQL), len(ddlSQL))
	}
}

func TestServersSurviveASaveWithoutPasswords(t *testing.T) {
	path := filepath.Join(t.TempDir(), "x", "servers.json")
	st := openStore(path)
	p := Profile{Name: `a "b"`, Host: "h", Port: 6000, User: "u", Database: "d", SSLMode: "prefer"}
	if _, err := st.put(0, p, "sesame"); err != nil {
		t.Fatal(err)
	}
	st.add(Profile{Name: "from the command line"}, "", true)
	if err := st.setLight(false); err != nil {
		t.Fatal(err)
	}
	text, _ := os.ReadFile(path)
	if strings.Contains(string(text), "sesame") || strings.Contains(string(text), "command line") {
		t.Errorf("saved too much: %s", text)
	}
	again, light := openStore(path).list()
	if light || len(again) != 1 || again[0].Profile != p {
		t.Errorf("got %+v, light %v", again, light)
	}
}

func TestABrokenServerFileIsLeftAlone(t *testing.T) {
	path := filepath.Join(t.TempDir(), "servers.json")
	os.WriteFile(path, []byte("{oops"), 0o600)
	if err := openStore(path).setLight(false); err == nil {
		t.Error("the broken file was replaced")
	}
	if text, _ := os.ReadFile(path); string(text) != "{oops" {
		t.Errorf("file now holds %s", text)
	}
}

func TestConnStringValuesCannotAddSettings(t *testing.T) {
	s := Target{Host: "h", Port: 1, User: `x' host='evil`, Password: `a\b'c`, Database: "d", SSLMode: "disable"}.connString()
	if !strings.Contains(s, `user='x\' host=\'evil'`) || !strings.Contains(s, `password='a\\b\'c'`) {
		t.Error(s)
	}
}

func TestURLs(t *testing.T) {
	p, password, err := serverFromURL("postgres://me:p%40ss@db:6543/app?sslmode=require")
	if err != nil || password != "p@ss" || p != (Profile{Name: "db:6543", Host: "db", Port: 6543, User: "me", Database: "app", SSLMode: "require"}) {
		t.Errorf("%+v %q %v", p, password, err)
	}
}

func TestOnlyTheKeyHolderOnThisMachineGetsIn(t *testing.T) {
	app := newApp(openStore(filepath.Join(t.TempDir(), "s.json")), 8432, nil)
	h := app.handler()
	try := func(method, path, host string, edit func(*http.Request)) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, strings.NewReader("true"))
		r.Host = host
		if edit != nil {
			edit(r)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	cookie := func(r *http.Request) { r.AddCookie(&http.Cookie{Name: app.cookie, Value: app.key}) }
	want := func(what string, w *httptest.ResponseRecorder, code int) {
		t.Helper()
		if w.Code != code {
			t.Errorf("%s: got %d, want %d", what, w.Code, code)
		}
	}
	want("no key", try("GET", "/api/state", "127.0.0.1:8432", nil), 401)
	want("wrong key", try("GET", "/?key=nope", "127.0.0.1:8432", nil), 401)
	want("another host name", try("GET", "/api/state", "evil.example", cookie), 403)
	want("the cookie", try("GET", "/api/state", "localhost:8432", cookie), 200)
	want("another site", try("PUT", "/api/light", "127.0.0.1:8432", func(r *http.Request) {
		cookie(r)
		r.Header.Set("Origin", "http://127.0.0.1:9999")
	}), 403)
	once := app.once
	w := try("GET", "/?key="+once, "127.0.0.1:8432", nil)
	want("the launch key", w, 303)
	if c := w.Result().Cookies(); len(c) != 1 || !c[0].HttpOnly || c[0].SameSite != http.SameSiteStrictMode {
		t.Errorf("cookie %v", c)
	}
	want("the launch key again", try("GET", "/?key="+once, "127.0.0.1:8432", nil), 401)
	want("the printed key", try("GET", "/?key="+app.key, "127.0.0.1:8432", nil), 303)
}
