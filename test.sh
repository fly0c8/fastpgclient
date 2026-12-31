#!/bin/sh
# Runs the tests. With FASTPG_TEST_PORT set, the live and browser tests run too. They want
# PostgreSQL on 127.0.0.1 with user postgres, password testpw and database demo, and they create
# and drop objects, so use a throwaway server:
#   docker run -d --name fastpg-test -e POSTGRES_PASSWORD=testpw -e POSTGRES_DB=demo \
#       -p 127.0.0.1:55432:5432 postgres:17-alpine
#   docker exec -i fastpg-test psql -U postgres demo < tools/demo.sql
#   FASTPG_TEST_PORT=55432 ./test.sh
set -eu
cd "$(dirname "$0")"
go vet ./...
go test -race ./...
node --test 'tests/*.test.js'
if [ -z "${FASTPG_TEST_PORT:-}" ]; then
    echo "FASTPG_TEST_PORT is not set: skipped the live and browser tests"
elif ! python3 -c 'import playwright' 2>/dev/null; then
    echo "Playwright for Python is missing: skipped the browser tests"
else
    go build -o fastpgclient .
    python3 tests/ui_test.py
fi
