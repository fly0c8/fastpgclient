package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgproto3"
)

// Target is everything needed to open a connection. Never log it: it holds the password.
type Target struct {
	Host, User, Password, Database, SSLMode string
	Port                                    int
}

// connString quotes every value, so none of them can add settings of its own.
func (t Target) connString() string {
	quote := strings.NewReplacer(`\`, `\\`, `'`, `\'`)
	var b strings.Builder
	set := func(k, v string) { fmt.Fprintf(&b, "%s='%s' ", k, quote.Replace(v)) }
	set("host", t.Host)
	set("port", fmt.Sprint(t.Port))
	set("user", t.User)
	set("database", t.Database)
	set("sslmode", t.SSLMode)
	set("connect_timeout", "15")
	if t.Password != "" { // otherwise pgconn looks in ~/.pgpass
		set("password", t.Password)
	}
	return b.String()
}

type Column struct {
	Name string `json:"name"`
	Oid  uint32 `json:"oid"`
}

type Fault struct {
	Message string `json:"message"`
	Code    string `json:"code,omitempty"`
	Detail  string `json:"detail,omitempty"`
	Hint    string `json:"hint,omitempty"`
	// Position is the 1-based character in the submitted SQL, or 0.
	Position int32 `json:"position,omitempty"`
}

func faultOf(err error) *Fault {
	if pe, ok := errors.AsType[*pgconn.PgError](err); ok {
		return &Fault{Message: pe.Severity + ": " + pe.Message, Code: pe.Code, Detail: pe.Detail, Hint: pe.Hint, Position: pe.Position}
	}
	if errors.Is(err, context.Canceled) {
		return &Fault{Message: "Cancelled"}
	}
	return &Fault{Message: err.Error()}
}

// Reply is one message to the browser about request ID. A run sends "started", then for each
// result set "table", any number of "rows" and "end", and finally "done".
type Reply struct {
	ID      int         `json:"id"`
	Kind    string      `json:"kind"`
	Cols    []Column    `json:"cols,omitempty"`
	Rows    [][]*string `json:"rows,omitempty"`
	Tag     string      `json:"tag,omitempty"`
	Fault   *Fault      `json:"fault,omitempty"`
	Notices []string    `json:"notices,omitempty"`
	Ms      float64     `json:"ms,omitempty"`
	InTx    bool        `json:"inTx,omitempty"`
	Version string      `json:"version,omitempty"`
}

// Session is one PostgreSQL connection, opened on first use, that runs one request at a time.
type Session struct {
	ctx  context.Context
	stop context.CancelFunc

	running sync.Mutex // held while a request uses the fields below
	conn    *pgconn.PgConn
	target  Target
	notices []string

	mu      sync.Mutex // guards what cancel needs while a request runs
	current int
	abort   func()
}

func newSession(ctx context.Context) *Session {
	s := &Session{}
	s.ctx, s.stop = context.WithCancel(ctx)
	return s
}

func (s *Session) setCurrent(id int, abort func()) {
	s.mu.Lock()
	s.current, s.abort = id, abort
	s.mu.Unlock()
}

// cancel interrupts request id if it is still running; 0 means whatever is running.
func (s *Session) cancel(id int) {
	s.mu.Lock()
	abort := s.abort
	if id != 0 && id != s.current {
		abort = nil
	}
	s.mu.Unlock()
	if abort != nil {
		abort()
	}
}

// close ends the session, interrupting what it is doing. An open transaction is rolled back.
func (s *Session) close() {
	s.cancel(0)
	s.stop()
	s.running.Lock()
	defer s.running.Unlock()
	s.hangUp()
}

func (s *Session) hangUp() {
	if s.conn != nil {
		ctx, done := context.WithTimeout(context.Background(), 2*time.Second)
		defer done()
		s.conn.Close(ctx)
		s.conn = nil
	}
}

func (s *Session) connect(id int, t Target) error {
	if s.conn != nil && !s.conn.IsClosed() && s.target == t {
		return nil
	}
	s.hangUp()
	cfg, err := pgconn.ParseConfig(t.connString())
	if err != nil {
		return err
	}
	cfg.RuntimeParams["application_name"] = "FastPgClient"
	cfg.RuntimeParams["client_encoding"] = "UTF8"
	cfg.OnNotice = func(_ *pgconn.PgConn, n *pgconn.Notice) {
		s.notices = append(s.notices, n.Severity+": "+n.Message)
	}
	cfg.BuildFrontend = func(r io.Reader, w io.Writer) *pgproto3.Frontend {
		return pgproto3.NewFrontend(&copyWatch{r: r, w: w, onOut: func() {
			s.notices = append(s.notices, "The output of COPY TO STDOUT is not shown. Run the query itself and use Export CSV.")
		}}, w)
	}
	ctx, done := context.WithCancel(s.ctx)
	defer done()
	s.setCurrent(id, done)
	s.conn, err = pgconn.ConnectConfig(ctx, cfg)
	if err != nil {
		s.conn = nil
		return err
	}
	s.target = t
	return nil
}

// run executes sql, which may be several statements, and reports through send.
func (s *Session) run(id int, t Target, sql string, send func(Reply) error) {
	s.running.Lock()
	defer s.running.Unlock()
	defer s.setCurrent(0, nil)
	s.notices = nil
	done := Reply{ID: id, Kind: "done"}
	began := time.Now()
	err := s.connect(id, t)
	if err == nil {
		conn := s.conn
		s.setCurrent(id, func() {
			ctx, stop := context.WithTimeout(context.Background(), 5*time.Second)
			defer stop()
			conn.CancelRequest(ctx) // best effort: if it fails, the statement runs on
		})
		send(Reply{ID: id, Kind: "started"})
		began = time.Now()
		err = s.execute(id, sql, send)
		done.InTx = !conn.IsClosed() && conn.TxStatus() != 'I'
		done.Version = conn.ParameterStatus("server_version")
	}
	if err != nil {
		done.Fault = faultOf(err)
	}
	done.Ms = float64(time.Since(began).Microseconds()) / 1000
	done.Notices = s.notices
	send(done)
}

// Rows go out in batches of about this size, so a large result neither waits for its end nor
// needs to fit in this process.
const (
	batchRows  = 2000
	batchBytes = 256 << 10
)

func (s *Session) execute(id int, sql string, send func(Reply) error) error {
	results := s.conn.Exec(s.ctx, sql)
	for results.NextResult() {
		r := results.ResultReader()
		cols := []Column{}
		for _, f := range r.FieldDescriptions() {
			cols = append(cols, Column{Name: f.Name, Oid: f.DataTypeOID})
		}
		if err := send(Reply{ID: id, Kind: "table", Cols: cols}); err != nil {
			return errors.Join(err, results.Close())
		}
		var rows [][]*string
		size := 0
		for r.NextRow() {
			row := make([]*string, len(cols))
			for i, v := range r.Values() {
				if v != nil {
					text := string(v)
					row[i] = &text
					size += len(text)
				}
			}
			rows = append(rows, row)
			if len(rows) >= batchRows || size >= batchBytes {
				if err := send(Reply{ID: id, Kind: "rows", Rows: rows}); err != nil {
					s.stop() // the page is gone
					break
				}
				rows, size = nil, 0
			}
		}
		tag, err := r.Close()
		if err != nil {
			break // results.Close reports it
		}
		if err := send(Reply{ID: id, Kind: "end", Rows: rows, Tag: tag.String()}); err != nil {
			break
		}
	}
	return results.Close()
}
