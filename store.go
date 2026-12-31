package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
)

// Profile is a saved server. It never holds the password.
type Profile struct {
	Name     string `json:"name"`
	Host     string `json:"host"`
	Port     int    `json:"port"`
	User     string `json:"user"`
	Database string `json:"database"`
	SSLMode  string `json:"sslmode"`
}

func (p *Profile) check() error {
	for _, s := range []*string{&p.Name, &p.Host, &p.User, &p.Database} {
		*s = strings.TrimSpace(*s)
	}
	switch {
	case p.Name == "":
		return errors.New("Give the server a name")
	case p.Host == "":
		return errors.New("Enter a host")
	case p.User == "":
		return errors.New("Enter a user")
	case p.Port < 1 || p.Port > 65535:
		return errors.New("The port must be between 1 and 65535")
	case !slices.Contains([]string{"prefer", "disable", "require", "verify-full"}, p.SSLMode):
		return fmt.Errorf("Unknown SSL mode %q", p.SSLMode)
	}
	if p.Database == "" {
		p.Database = "postgres"
	}
	return nil
}

// Server is a profile in use.
type Server struct {
	ID int `json:"id"`
	Profile
	HasPassword bool `json:"hasPassword"`
	// Temporary servers come from the command line and are not saved.
	Temporary bool `json:"temporary"`

	password string
}

type savedFile struct {
	Servers []Profile `json:"servers"`
	Light   bool      `json:"light"`
}

// Store holds the servers and settings, and mirrors them to servers.json.
type Store struct {
	mu      sync.Mutex
	path    string
	broken  error // why the file could not be read; it is then never written
	light   bool
	servers []Server
	nextID  int
}

func openStore(path string) *Store {
	st := &Store{path: path, light: true, nextID: 1}
	text, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return st
	}
	saved := savedFile{Light: true}
	if err == nil {
		err = json.Unmarshal(text, &saved)
	}
	if err != nil {
		st.broken = fmt.Errorf("%s could not be read, so it is left alone and changes are not saved: %w", path, err)
		return st
	}
	st.light = saved.Light
	for _, p := range saved.Servers {
		st.add(p, "", false)
	}
	return st
}

func (st *Store) add(p Profile, password string, temporary bool) Server {
	s := Server{ID: st.nextID, Profile: p, password: password, HasPassword: password != "", Temporary: temporary}
	st.nextID++
	st.servers = append(st.servers, s)
	return s
}

func (st *Store) find(id int) (*Server, error) {
	for i := range st.servers {
		if st.servers[i].ID == id {
			return &st.servers[i], nil
		}
	}
	return nil, errors.New("That server was removed. Reload the page.")
}

// save writes servers.json, replacing it in one step. Call it with mu held.
func (st *Store) save() error {
	if st.broken != nil {
		return st.broken
	}
	out := savedFile{Servers: []Profile{}, Light: st.light}
	for _, s := range st.servers {
		if !s.Temporary {
			out.Servers = append(out.Servers, s.Profile)
		}
	}
	text, err := json.MarshalIndent(out, "", "  ")
	if err != nil {
		return err
	}
	dir := filepath.Dir(st.path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".servers-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	_, err = tmp.Write(append(text, '\n'))
	if err = errors.Join(err, tmp.Close()); err != nil {
		return err
	}
	return os.Rename(tmp.Name(), st.path)
}

func (st *Store) list() ([]Server, bool) {
	st.mu.Lock()
	defer st.mu.Unlock()
	return append([]Server{}, st.servers...), st.light
}

// put adds a server (id 0) or changes one. An empty password keeps the current one.
func (st *Store) put(id int, p Profile, password string) (Server, error) {
	st.mu.Lock()
	defer st.mu.Unlock()
	if err := p.check(); err != nil {
		return Server{}, err
	}
	if id == 0 {
		return st.add(p, password, false), st.save()
	}
	s, err := st.find(id)
	if err != nil {
		return Server{}, err
	}
	s.Profile = p
	if password != "" {
		s.password, s.HasPassword = password, true
	}
	return *s, st.save()
}

func (st *Store) setPassword(id int, password string) error {
	st.mu.Lock()
	defer st.mu.Unlock()
	s, err := st.find(id)
	if err == nil {
		s.password, s.HasPassword = password, password != ""
	}
	return err
}

func (st *Store) remove(id int) error {
	st.mu.Lock()
	defer st.mu.Unlock()
	st.servers = slices.DeleteFunc(st.servers, func(s Server) bool { return s.ID == id })
	return st.save()
}

func (st *Store) setLight(light bool) error {
	st.mu.Lock()
	defer st.mu.Unlock()
	st.light = light
	return st.save()
}

// target says how to reach database (or the server's default one) as the saved user.
func (st *Store) target(id int, database string) (Target, error) {
	st.mu.Lock()
	defer st.mu.Unlock()
	s, err := st.find(id)
	if err != nil {
		return Target{}, err
	}
	if database == "" {
		database = s.Database
	}
	return Target{Host: s.Host, Port: s.Port, User: s.User, Password: s.password, Database: database, SSLMode: s.SSLMode}, nil
}
