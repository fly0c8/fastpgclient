// FastPgClient is a PostgreSQL client that runs in the browser. This program serves the page to
// this machine only and holds the database connections.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
)

const defaultAddr = "127.0.0.1:8432"

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "fastpgclient:", err)
		os.Exit(1)
	}
}

// serverFromURL reads a postgres:// URL the way libpq does.
func serverFromURL(text string) (Profile, string, error) {
	cfg, err := pgconn.ParseConfig(text)
	if err != nil {
		return Profile{}, "", errors.New("not a valid connection URL")
	}
	u, err := url.Parse(text)
	if err != nil {
		return Profile{}, "", errors.New("not a valid connection URL")
	}
	p := Profile{Name: fmt.Sprintf("%s:%d", cfg.Host, cfg.Port), Host: cfg.Host, Port: int(cfg.Port), User: cfg.User, Database: cfg.Database}
	switch mode := u.Query().Get("sslmode"); mode {
	case "", "allow":
		p.SSLMode = "prefer"
	case "verify-ca":
		p.SSLMode = "verify-full"
	default:
		p.SSLMode = mode
	}
	return p, cfg.Password, p.check()
}

func startupFrom(args []string, store *Store) (*Startup, error) {
	if len(args) == 0 {
		return nil, nil
	}
	if !strings.HasPrefix(args[0], "postgres://") && !strings.HasPrefix(args[0], "postgresql://") {
		return nil, errors.New("give a connection URL before the file")
	}
	p, password, err := serverFromURL(args[0])
	if err != nil {
		return nil, err
	}
	start := &Startup{Server: store.add(p, password, true).ID}
	if len(args) > 2 {
		return nil, errors.New("only one file can be opened")
	}
	if len(args) == 2 {
		text, err := os.ReadFile(args[1])
		if err != nil {
			return nil, err
		}
		start.File, start.Text = filepath.Base(args[1]), string(text)
	}
	return start, nil
}

func openBrowser(link string) {
	name, args := "xdg-open", []string{link}
	switch runtime.GOOS {
	case "darwin":
		name = "open"
	case "windows":
		name, args = "rundll32", []string{"url.dll,FileProtocolHandler", link}
	}
	if cmd := exec.Command(name, args...); cmd.Start() == nil {
		go cmd.Wait()
	}
}

func run() error {
	addr := flag.String("addr", defaultAddr, "loopback `address` to serve on; use an SSH tunnel to reach it from elsewhere")
	quiet := flag.Bool("no-browser", false, "print the link without opening a browser")
	flag.Usage = func() {
		fmt.Fprintln(os.Stderr, "usage: fastpgclient [flags] [postgres://user:password@host:port/database [file.sql]]")
		flag.PrintDefaults()
	}
	flag.Parse()
	if !loopback(*addr) {
		return fmt.Errorf("%s is not a loopback address; the page is unencrypted, so it is only served to this machine", *addr)
	}
	dir, err := os.UserConfigDir()
	if err != nil {
		return err
	}
	store := openStore(filepath.Join(dir, "fastpgclient", "servers.json"))
	startup, err := startupFrom(flag.Args(), store)
	if err != nil {
		return err
	}
	ln, err := net.Listen("tcp", *addr)
	if errors.Is(err, syscall.EADDRINUSE) && *addr == defaultAddr {
		ln, err = net.Listen("tcp", "127.0.0.1:0")
	}
	if err != nil {
		return err
	}
	app := newApp(store, ln.Addr().(*net.TCPAddr).Port, startup)
	link := "http://" + ln.Addr().String() + "/?key="
	fmt.Printf("FastPgClient is running. Open %s%s\nPress Ctrl+C to stop.\n", link, app.key)
	if !*quiet {
		openBrowser(link + app.once)
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	srv := &http.Server{Handler: app.handler(), ReadHeaderTimeout: 10 * time.Second, BaseContext: func(net.Listener) context.Context { return ctx }}
	failed := make(chan error, 1)
	go func() { failed <- srv.Serve(ln) }()
	select {
	case err := <-failed:
		return err
	case <-ctx.Done():
	}
	// Give the pages a moment to cancel what they were running.
	srv.Close()
	closed := make(chan struct{})
	go func() { app.pages.Wait(); close(closed) }()
	select {
	case <-closed:
	case <-time.After(5 * time.Second):
	}
	return nil
}
