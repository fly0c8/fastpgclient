package main

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"embed"
	"encoding/json"
	"errors"
	"io/fs"
	"net"
	"net/http"
	"net/netip"
	"strconv"
	"sync"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
)

//go:embed web
var webFiles embed.FS

// Startup is what the command line asked the first page to do.
type Startup struct {
	Server int    `json:"server"`
	File   string `json:"file,omitempty"`
	Text   string `json:"text,omitempty"`
}

// App serves the page and its API. Anyone who can use the API can use the saved servers, so
// every request needs the key made at startup, which the link printed in the terminal carries.
type App struct {
	store  *Store
	key    string
	cookie string

	mu      sync.Mutex
	once    string // a key for the browser we launch; it shows up in `ps`, so it works one time
	startup *Startup

	pages sync.WaitGroup
}

func newApp(store *Store, port int, startup *Startup) *App {
	// Cookies are shared between ports, so the name keeps two copies of the program apart.
	return &App{store: store, key: rand.Text(), once: rand.Text(), cookie: "fastpg-" + strconv.Itoa(port), startup: startup}
}

func (a *App) handler() http.Handler {
	web, err := fs.Sub(webFiles, "web")
	if err != nil {
		panic(err)
	}
	mux := http.NewServeMux()
	mux.Handle("GET /", http.FileServerFS(web))
	mux.HandleFunc("GET /api/state", a.getState)
	mux.HandleFunc("GET /api/link", a.link)
	mux.HandleFunc("PUT /api/servers/{id}", a.putServer)
	mux.HandleFunc("DELETE /api/servers/{id}", a.deleteServer)
	mux.HandleFunc("PUT /api/servers/{id}/password", a.putPassword)
	mux.HandleFunc("PUT /api/light", a.putLight)
	return a.guard(http.NewCrossOriginProtection().Handler(mux))
}

func same(a, b string) bool { return b != "" && subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1 }

// loopback reports whether a Host header or address names this machine. Refusing other names
// stops a web site from reaching us by pointing its own domain at 127.0.0.1.
func loopback(hostport string) bool {
	host, _, err := net.SplitHostPort(hostport)
	if err != nil {
		host = hostport
	}
	if host == "localhost" {
		return true
	}
	ip, err := netip.ParseAddr(host)
	return err == nil && ip.IsLoopback()
}

func (a *App) admit(key string) bool {
	if same(key, a.key) {
		return true
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	if same(key, a.once) {
		a.once = ""
		return true
	}
	return false
}

func (a *App) guard(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("Cache-Control", "no-store")
		if !loopback(r.Host) {
			http.Error(w, "Use 127.0.0.1 or localhost.", http.StatusForbidden)
			return
		}
		if key := r.URL.Query().Get("key"); key != "" && r.URL.Path == "/" && a.admit(key) {
			http.SetCookie(w, &http.Cookie{Name: a.cookie, Value: a.key, Path: "/", HttpOnly: true, SameSite: http.SameSiteStrictMode})
			http.Redirect(w, r, "/", http.StatusSeeOther)
			return
		}
		if c, err := r.Cookie(a.cookie); err != nil || !same(c.Value, a.key) {
			http.Error(w, "Open the link that fastpgclient printed in the terminal. It changes each time the program starts.", http.StatusUnauthorized)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func answer(w http.ResponseWriter, v any, err error) {
	w.Header().Set("Content-Type", "application/json")
	if err != nil {
		w.WriteHeader(http.StatusBadRequest)
		v = map[string]string{"error": err.Error()}
	}
	json.NewEncoder(w).Encode(v)
}

func body(w http.ResponseWriter, r *http.Request, v any) error {
	return json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(v)
}

func (a *App) getState(w http.ResponseWriter, r *http.Request) {
	servers, light := a.store.list()
	a.mu.Lock()
	startup := a.startup
	a.startup = nil
	a.mu.Unlock()
	warning := ""
	if a.store.broken != nil {
		warning = a.store.broken.Error()
	}
	answer(w, map[string]any{"servers": servers, "light": light, "startup": startup, "warning": warning}, nil)
}

func (a *App) putServer(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Profile
		Password string `json:"password"`
	}
	id, err := strconv.Atoi(r.PathValue("id"))
	if err = errors.Join(err, body(w, r, &in)); err != nil {
		answer(w, nil, err)
		return
	}
	s, err := a.store.put(id, in.Profile, in.Password)
	answer(w, s, err)
}

func (a *App) deleteServer(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.Atoi(r.PathValue("id"))
	if err == nil {
		err = a.store.remove(id)
	}
	answer(w, true, err)
}

func (a *App) putPassword(w http.ResponseWriter, r *http.Request) {
	var password string
	id, err := strconv.Atoi(r.PathValue("id"))
	if err = errors.Join(err, body(w, r, &password)); err == nil {
		err = a.store.setPassword(id, password)
	}
	answer(w, true, err)
}

func (a *App) putLight(w http.ResponseWriter, r *http.Request) {
	var light bool
	err := body(w, r, &light)
	if err == nil {
		err = a.store.setLight(light)
	}
	answer(w, true, err)
}

// Request is one message from the browser.
type Request struct {
	ID int `json:"id"`
	// Op is run, children, details, keys, links, cancel or close.
	Op       string `json:"op"`
	Session  string `json:"session"`
	Server   int    `json:"server"`
	Database string `json:"database"`
	SQL      string `json:"sql"`
	Kind     string `json:"kind"`
	Oid      string `json:"oid"`
	// Oids are the tables to find links between.
	Oids []string `json:"oids"`
	// Target is the request to cancel.
	Target int `json:"target"`
}

func (q Request) query() (string, error) {
	switch q.Op {
	case "run":
		return q.SQL, nil
	case "children":
		return childrenQuery(q.Kind, q.Oid)
	case "details":
		return detailsQuery(q.Kind, q.Oid)
	case "keys":
		return keysQuery(q.Oid), nil
	case "links":
		return linksQuery(q.Oids), nil
	}
	return "", errors.New("unknown request " + strconv.Quote(q.Op))
}

// link serves one page over a WebSocket. A page's sessions live as long as its socket, so
// closing the browser tab rolls back and frees everything it had open.
func (a *App) link(w http.ResponseWriter, r *http.Request) {
	ws, err := websocket.Accept(w, r, nil) // also refuses other origins
	if err != nil {
		return
	}
	defer ws.CloseNow()
	ws.SetReadLimit(64 << 20)
	a.pages.Add(1)
	defer a.pages.Done()
	ctx, stop := context.WithCancel(r.Context())
	defer stop()

	var work sync.WaitGroup
	sessions := map[string]*Session{}
	defer func() {
		for _, s := range sessions {
			work.Go(s.close)
		}
		work.Wait()
	}()
	send := func(m Reply) error { return wsjson.Write(ctx, ws, m) }
	go func() { // notices a peer that vanished without closing
		for ctx.Err() == nil {
			time.Sleep(30 * time.Second)
			limit, done := context.WithTimeout(ctx, 30*time.Second)
			if ws.Ping(limit) != nil {
				stop()
			}
			done()
		}
	}()
	for {
		var q Request
		if wsjson.Read(ctx, ws, &q) != nil {
			return
		}
		s := sessions[q.Session]
		switch q.Op {
		case "cancel":
			if s != nil {
				work.Go(func() { s.cancel(q.Target) })
			}
			continue
		case "close":
			if s != nil {
				delete(sessions, q.Session)
				work.Go(s.close)
			}
			continue
		}
		sql, err := q.query()
		var t Target
		if err == nil {
			t, err = a.store.target(q.Server, q.Database)
		}
		if err != nil {
			send(Reply{ID: q.ID, Kind: "done", Fault: faultOf(err)})
			continue
		}
		if s == nil {
			// Not tied to ctx: close cancels the statement on the server before hanging up.
			s = newSession(context.Background())
			sessions[q.Session] = s
		}
		work.Go(func() { s.run(q.ID, t, sql, send) })
	}
}
