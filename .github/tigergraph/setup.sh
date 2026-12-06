#!/usr/bin/env bash
# Starts the services in the TigerGraph container named "tigergraph" (tigergraph/community, port
# 14240), then creates the test graph, data, queries and users for server/tests/tigergraph_real.rs.
# Used by .github/workflows/tigergraph-nightly.yml; run on a fresh container only.
#
# Users (passwords only for this throwaway instance):
#   tigergraph / tigergraph        the image's superuser, used only here to set things up
#   kalzit_leser / leser-Passwort1 queryreader on the graph social
#   kalzit_schreiber / schreiber-Passwort1 querywriter on the graph social
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
base=http://127.0.0.1:14240
admin=tigergraph:tigergraph

tg() {
  docker exec tigergraph bash -lc "export PATH=\$PATH:/home/tigergraph/tigergraph/app/cmd; $1"
}

echo "== gadmin start all"
for i in $(seq 1 3); do
  if tg "gadmin start all"; then break; fi
  echo "gadmin start all failed (attempt $i), retrying" >&2
  sleep 20
done

echo "== REST++ authentication on (the Community Edition starts without it)"
tg "gadmin config set RESTPP.Factory.EnableAuth true && gadmin config apply -y && gadmin restart restpp -y"

echo "== waiting for the GSQL server and REST++"
for i in $(seq 1 180); do
  if curl -fs -u "$admin" "$base/gsql/v1/schema/graphs" > /dev/null 2>&1 \
       && curl -fs "$base/restpp/echo" > /dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 5
done
if [ -z "${ready:-}" ]; then
  echo "TigerGraph did not become ready" >&2
  tg "gadmin status -v" || true
  exit 1
fi
tg "gadmin version" || true

gsql_file() {
  docker cp "$1" tigergraph:/tmp/kalzit.gsql
  tg "gsql /tmp/kalzit.gsql"
}

echo "== schema"
gsql_file "$here/schema.gsql"

echo "== data"
token=$(curl -fsS -u "$admin" -H 'Content-Type: application/json' \
  -d '{"graph": "social", "lifetime": "3600"}' "$base/gsql/v1/tokens" | jq -r '.token // .results.token')
echo "::add-mask::$token"
auth=$(mktemp)
printf 'Authorization: Bearer %s\n' "$token" > "$auth"
curl -fsS -H @"$auth" -H 'Content-Type: application/json' \
  -d @"$here/data.json" "$base/restpp/graph/social"
echo

echo "== queries (installing takes a few minutes)"
gsql_file "$here/queries.gsql"

echo "== users"
# Prints the answer; fails on an HTTP error or {"error": true}.
call() {
  local body code
  body=$(curl -sS -o - -w '\n%{http_code}' "$@")
  code=$(tail -n 1 <<< "$body")
  body=$(sed '$d' <<< "$body")
  echo "$body [HTTP $code]"
  [ "${code:0:1}" = 2 ] && ! grep -q '"error": *true' <<< "$body"
}
# Creates a user; 4.2.5 takes {"username", "password"}, older versions other forms.
create_user() {
  local name=$1 password=$2
  call -u "$admin" -H 'Content-Type: application/json'        -d "{\"username\": \"$name\", \"password\": \"$password\"}" "$base/gsql/v1/users"     || call -u "$admin" -H 'Content-Type: application/json'          -d "{\"name\": \"$name\", \"password\": \"$password\"}" "$base/gsql/v1/users"     || call -u "$admin" -H 'Content-Type: application/json'          -d "[{\"name\": \"$name\", \"password\": \"$password\"}]" "$base/gsql/v1/users"     || call -u "$admin" -H 'Content-Type: text/plain'          --data-binary "CREATE USER $name WITH PASSWORD \"$password\"" "$base/gsql/v1/statements"
}
# Runs one GSQL statement. The statements endpoint answers HTTP 200 also when the statement
# failed, so its text decides.
gsql() {
  local out
  out=$(call -u "$admin" -H 'Content-Type: text/plain' --data-binary "$1" "$base/gsql/v1/statements") || {
    echo "$out"
    return 1
  }
  echo "$out"
  ! grep -qiE 'fail|error|does not exist|Encountered|disabled|not supported' <<< "$out"
}
for u in kalzit_leser:leser-Passwort1:queryreader kalzit_schreiber:schreiber-Passwort1:querywriter; do
  IFS=: read -r name password role <<< "$u"
  create_user "$name" "$password"
  gsql "GRANT ROLE $role ON GRAPH social TO $name"
done
echo "== install access: only query privileges (docs/guide/data-sources.md)"
# Not fatal: when TigerGraph takes none of these, the install test says so and the others run.
# Enterprise: a role holding only the query privileges. The Community Edition has no own roles
# ("Create role is disabled in community edition"); there the privileges go to the user itself.
create_user kalzit_einbau einbau-Passwort1 || echo "creating kalzit_einbau failed" >&2
privileges="READ_SCHEMA, READ_QUERY, CREATE_QUERY, DROP_QUERY, INSTALL_QUERY"
if gsql "CREATE ROLE kalzit_installer"; then
  gsql "GRANT PRIVILEGE $privileges ON GRAPH social TO kalzit_installer"     || gsql "GRANT $privileges ON GRAPH social TO kalzit_installer"     || echo "GRANT of the query privileges to the role failed" >&2
  gsql "GRANT ROLE kalzit_installer ON GRAPH social TO kalzit_einbau" || echo "GRANT ROLE kalzit_installer failed" >&2
else
  gsql "GRANT PRIVILEGE $privileges ON GRAPH social TO kalzit_einbau"     || gsql "GRANT $privileges ON GRAPH social TO kalzit_einbau"     || gsql "GRANT CREATE_QUERY ON GRAPH social TO kalzit_einbau"     || echo "GRANT of the query privileges to the user failed" >&2
  gsql "GRANT DEFAULT READ_QUERY, DROP_QUERY, INSTALL_QUERY ON ALL QUERIES IN GRAPH social TO kalzit_einbau"     || echo "GRANT DEFAULT of the query privileges failed" >&2
fi
echo "== the install access as Kalzit reads it"
call -u "$admin" "$base/gsql/v1/users/kalzit_einbau" || true
call -u kalzit_einbau:einbau-Passwort1 "$base/gsql/v1/users/kalzit_einbau" || true
gsql "SHOW PRIVILEGE ON USER kalzit_einbau" || true
echo "== done"
