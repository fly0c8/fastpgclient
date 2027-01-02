# FastPgClient

A PostgreSQL client in the style of pgAdmin 3 that runs in your browser: one Go program with the page built in, written
in plain JavaScript.

![](docs/table.png)
![](docs/data.png)

## Build and run

    go build -o fastpgclient .
    ./fastpgclient
    ./fastpgclient 'postgres://me@localhost/app' query.sql   # connect and open a file

This opens the page in your browser and prints its link. `-no-browser` only prints it, and `-addr` changes the address
(default `127.0.0.1:8432`, or any free port when that is taken). Building needs Go 1.27.

## What it does

- **Object browser**: databases, schemas, tables, views, materialized views, sequences, functions, types, columns,
  constraints, indexes, triggers, extensions, roles and tablespaces, with properties, statistics, dependencies and SQL.
- **Query tool**: highlighting, undo, F5 to run the selection or everything, F7 to explain, cancel, several results,
  messages with the error marked in the text, CSV export. Each tab has its own session.
- **Joins**: Ctrl+click or Shift+click tables in the object browser, then Join Tables (toolbar or right-click) opens a
  query that joins them along their foreign keys. Where none is declared, it matches column names to primary keys
  (`customer_id` to `customers.id`) and says so in a comment, or else leaves a `<condition>` to fill in.
- **View data**: filter, sort, edit cells, add and delete rows. Editing needs a primary key. A change that would not
  hit exactly one row is rolled back.
- **Object actions** (right-click): create from a template, drop, truncate, vacuum, reindex, count, scripts.

Press Help in the toolbar for the keys.

## Security

Whoever can use the page can use your databases, so the program only listens on this machine, and only answers a browser
that has opened its link. The link changes at every start. To use it from elsewhere, tunnel the port with `ssh -L`.

Servers are saved in `~/.config/fastpgclient/servers.json`, without passwords. Those come from `~/.pgpass` or a prompt.
Passwords you type are saved in the browser's localStorage, **unencrypted**: anyone who can read your browser profile, and
any other program that serves a page on the same address and port, can read them. The browser keeps them per address and
port, so use the same `-addr` to find them again. Removing a server, or leaving its password prompt blank, forgets its
password. To keep passwords out of the browser, use `~/.pgpass`.

## Limits

- Results are held in the browser's memory whole.
- Closing or reloading the page ends its sessions and rolls back open transactions.
- Chromium can save back to an opened file. Other browsers download a copy instead.
- `COPY FROM STDIN` and `COPY TO STDOUT` are not supported.
- Not in here from pgAdmin 3: property dialogs for each object, backup/restore, server status, the graphical query
  builder and graphical EXPLAIN.

## Development

`./test.sh` runs the tests; its comments say how to include the ones that need a database and a browser.

| | |
|---|---|
| `main.go`, `server.go` | startup, access control, the API and the WebSocket |
| `session.go`, `copy.go` | one PostgreSQL connection and streaming its results |
| `catalog.go`, `catalog_sql.go` | the catalog queries |
| `store.go` | saved servers |
| `web/app.js` | servers, actions, toolbar and keys |
| `web/tabs.js`, `web/browser.js` | the query tool, View Data, and the object browser's page |
| `web/tree.js`, `web/grid.js`, `web/editor.js` | the widgets |
| `web/passwords.js` | passwords saved in the browser |
| `web/sql.js` | everything about SQL text, without the page |

`legacy-blood/` holds the earlier desktop version, written in Blood.

© 2026 ZeroC8. Released under the [MIT License](LICENSE).
