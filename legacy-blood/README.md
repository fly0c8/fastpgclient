# FastPgClient

A native PostgreSQL client in the style of pgAdmin 3, written in Blood and drawn on the GPU.

![](docs/table.png)
![](docs/data.png)

## Build and run (Linux)

    sudo tools/install-wgpu.sh     # once: the wgpu-native renderer, into /usr/local (--remove undoes it)
    ./build.sh
    ./fastpgclient
    ./fastpgclient 'postgres://me@localhost/app' query.sql   # connect and open a file

It also needs clang and lld from one LLVM version (19 to 21), and the Wayland or X11 development packages.

## What it does

- **Object browser**: databases, schemas, tables, views, materialized views, sequences, functions, types, columns,
  constraints, indexes, triggers, extensions, roles and tablespaces, with properties, statistics, dependencies and SQL.
- **Query tool**: highlighting, undo, F5 to run the selection or everything, F7 to explain, cancel, several results,
  messages with the error marked in the text, CSV export. Each tab has its own session, 12 at most.
- **View data**: filter, sort, edit cells, add and delete rows. Editing needs a primary key. A change that would not
  hit exactly one row is rolled back.
- **Object actions** (right-click): create from a template, drop, truncate, vacuum, reindex, count, scripts.

Press Help in the toolbar for the keys.

Servers are saved in `~/.config/fastpgclient/servers.json`, without passwords. Those come from `~/.pgpass` or a prompt.

## Limits

- **Security**: SCRAM and TLS come from Blood's `crypto` and `tls` packages, which their authors call unaudited.
  Prefer local or tunnelled connections. `require` also verifies the certificate, unlike libpq.
- IPv4 only, and no MD5 password authentication: use SCRAM.
- Results are held in memory whole. Opening and saving files asks for a path; there is no file dialog.
- Not in here from pgAdmin 3: property dialogs for each object, backup/restore, server status, the graphical query
  builder and graphical EXPLAIN.

## Development

    blood check
    ./test.sh                            # unit and UI tests
    FASTPG_TEST_PORT=55432 ./test.sh     # also against a live server, see below

The live tests want PostgreSQL on 127.0.0.1 with user `postgres`, password `testpw` and database `demo` loaded with
`tools/demo.sql`. They create and drop objects, so use a throwaway server:

    docker run -d --name fastpg-test -e POSTGRES_PASSWORD=testpw -e POSTGRES_DB=demo -p 127.0.0.1:55432:5432 postgres:17-alpine
    docker exec -i fastpg-test psql -U postgres demo < tools/demo.sql

`app.blood` holds the state and `update`, which does no I/O; `view.blood` draws it; `main.blood` runs effects and
the window; `db.blood` is the database worker; `catalog.blood` has the catalog queries. `./build.sh shots` builds a
tool that takes the screenshots.
