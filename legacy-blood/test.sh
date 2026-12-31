#!/bin/sh
# Runs the tests. With FASTPG_TEST_PORT set, the live tests also run against a disposable server:
#   docker run -d --name fastpg-test -e POSTGRES_PASSWORD=testpw -e POSTGRES_DB=demo \
#       -p 127.0.0.1:55432:5432 postgres:17-alpine
#   docker exec -i fastpg-test psql -U postgres demo < tools/demo.sql
#   FASTPG_TEST_PORT=55432 ./test.sh
set -eu
cd "$(dirname "$0")"
. ./tools/env.sh
exec blood test "$@"
