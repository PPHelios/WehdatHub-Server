#!/usr/bin/env bash
# tests/load/run.sh — Load test only (GitHub Actions, ARM runner). Runs a copy of the server and Postgres held to 2 cores and 12 GB
# together, like the free OCI server, fills it with test agencies and drives it with k6 on the other cores. Never touches production.
#   tests/load/run.sh steps  "100 250 500"   step-up (10 min each, stops at the first step that misses a target), then a spike
#   tests/load/run.sh soak   <brokers> <min> steady load for <min> minutes, with a database backup half way
#   tests/load/run.sh smoke                  a tiny set (10 agencies) for 2 minutes, to prove the test itself works
# Env: SCALE (data size, 1 = 250 agencies), STEP_MIN (minutes per step, default 10), OUT (results folder).
set -uo pipefail
MODE=${1:?mode}
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
OUT=${OUT:-$ROOT/load-out}
mkdir -p "$OUT" && chmod 777 "$OUT"   # the app image runs as a non-root user that writes users.json here
SLICE=loadtest.slice
TG_SECRET=load-test-webhook-secret-123
PG_URL=postgres://postgres:loadtest@pg:5432/wehdathub
SUMMARY=${GITHUB_STEP_SUMMARY:-/dev/null}

fail() { echo "::error::$*"; exit 1; }

limits() {
  # App and Postgres share one cgroup capped at 12 GB, both pinned to cores 0-1; k6 runs on cores 2-3.
  if [ "$(docker info -f '{{.CgroupDriver}}')" = "systemd" ]; then
    printf '[Slice]\nMemoryMax=12G\nMemorySwapMax=0\n' | sudo tee /etc/systemd/system/$SLICE >/dev/null
    sudo systemctl daemon-reload && sudo systemctl start $SLICE
    PARENT=$SLICE; CG=/sys/fs/cgroup/$SLICE
  else
    sudo mkdir -p /sys/fs/cgroup/loadtest
    echo "+cpu +memory +cpuset" | sudo tee /sys/fs/cgroup/cgroup.subtree_control >/dev/null || true
    echo $((12 * 1024 * 1024 * 1024)) | sudo tee /sys/fs/cgroup/loadtest/memory.max >/dev/null
    echo 0 | sudo tee /sys/fs/cgroup/loadtest/memory.swap.max >/dev/null || true
    PARENT=/loadtest; CG=/sys/fs/cgroup/loadtest
  fi
}

start_db() {
  docker network create lt >/dev/null 2>&1 || true
  docker run -d --name pg --network lt --cgroup-parent "$PARENT" --cpuset-cpus 0,1 \
    -e POSTGRES_PASSWORD=loadtest -e POSTGRES_DB=wehdathub postgres:18 \
    -c shared_preload_libraries=pg_stat_statements -c max_connections=100 >/dev/null || fail "Postgres did not start"
  for _ in $(seq 60); do docker exec pg pg_isready -U postgres -d wehdathub >/dev/null 2>&1 && return; sleep 2; done
  fail "Postgres not ready"
}

build_and_seed() {
  docker build -q -t wehdathub-load "$ROOT" >/dev/null || fail "image build failed"
  docker run --rm --network lt -v "$ROOT/tests/load:/load:ro" -v "$OUT:/out" -e DATABASE_URL=$PG_URL -e DATABASE_SSL=false \
    -e SCALE="${SCALE:-1}" -e OUT=/out/users.json -e NODE_ENV=loadtest wehdathub-load node /load/seed.js 2>&1 | grep -E '^\[seed\]|Error' || true
  [ -s "$OUT/users.json" ] || fail "seed failed (no users.json)"
}

start_app() {
  docker run -d --name app --network lt --cgroup-parent "$PARENT" --cpuset-cpus 0,1 -p 3000:3000 -v "$ROOT/tests/load:/load:ro" \
    -e NODE_ENV=loadtest -e PORT=3000 -e DATABASE_URL=$PG_URL -e DATABASE_SSL=false -e PUBLIC_BASE_URL=http://127.0.0.1:3000 \
    -e WHATSAPP_ENABLED=false -e GEMINI_API_KEY=fake-key -e LEAD_HASH_KEY=load-test-key \
    -e TELEGRAM_BOT_TOKEN=123456:load-test-token -e TELEGRAM_WEBHOOK_SECRET=$TG_SECRET -e TELEGRAM_BOT_USERNAME=load_test_bot \
    -e R2_ACCOUNT_ID=loadtest -e R2_ACCESS_KEY_ID=fake -e R2_SECRET_ACCESS_KEY=fake -e R2_BUCKET=photos -e R2_PUBLIC_URL=https://photos.load.test \
    --restart on-failure wehdathub-load node -r /load/preload.js server.js >/dev/null || fail "app did not start"
  for _ in $(seq 90); do curl -sf http://127.0.0.1:3000/health >/dev/null && return; sleep 2; done
  docker logs app 2>&1 | tail -n 40
  fail "app not healthy"
}

# CPU (usec) and memory (anon + shared, so Postgres' page cache is not counted) of app plus Postgres, and of the app alone, every 5 s.
sample() {
  local file=$1 appcg
  appcg=$(find "$CG" -maxdepth 1 -type d -name "*$(docker inspect -f '{{.Id}}' app)*" | head -n 1)
  echo "unix_s,cpu_usec,mem_bytes,app_mem_bytes" >"$file"
  while true; do
    local cpu mem app
    cpu=$(awk '/^usage_usec/ {print $2}' "$CG/cpu.stat")
    mem=$(awk '/^(anon|shmem) / {s += $2} END {print s}' "$CG/memory.stat")
    app=$(awk '/^anon / {print $2}' "$appcg/memory.stat" 2>/dev/null || echo 0)
    echo "$(date +%s),$cpu,$mem,${app:-0}" >>"$file"
    sleep 5
  done
}

# What Postgres connections are doing, every 5 s: busy on CPU, waiting on a lock or on I/O, idle, or idle inside a transaction.
waits() {
  while true; do
    docker exec pg psql -U postgres -d wehdathub -At -F ' ' -c "SELECT state, coalesce(wait_event_type || ':' || wait_event, 'running'), count(*) FROM pg_stat_activity WHERE datname = 'wehdathub' AND pid <> pg_backend_pid() AND backend_type = 'client backend' GROUP BY 1, 2" 2>/dev/null >>"$1"
    sleep 5
  done
}

# Where a search's time goes during one run: reading the request, the database, and the whole search before the page is drawn.
diagnose() { # label start_unix
  echo "--- diagnosis: $1"
  docker exec pg psql -U postgres -d wehdathub -At -F ' | ' -c "SELECT 'searches ' || count(*), 'parse p50/p95 ' || percentile_cont(0.5) WITHIN GROUP (ORDER BY parse_ms)::int || '/' || percentile_cont(0.95) WITHIN GROUP (ORDER BY parse_ms)::int, 'db p50/p95 ' || percentile_cont(0.5) WITHIN GROUP (ORDER BY db_ms)::int || '/' || percentile_cont(0.95) WITHIN GROUP (ORDER BY db_ms)::int, 'total p50/p95 ' || percentile_cont(0.5) WITHIN GROUP (ORDER BY total_ms)::int || '/' || percentile_cont(0.95) WITHIN GROUP (ORDER BY total_ms)::int, 'sources ' || string_agg(DISTINCT source, ',') FROM search_log WHERE created_at > to_timestamp($2)" 2>&1
  echo "connections (state, wait, samples x count):"
  awk '{k = $1 " " $2; n[k] += $3; c[k]++} END {for (k in n) printf "  %s avg %.1f\n", k, n[k] / c[k]}' "$OUT/waits-$1.txt" | sort -k4 -nr | head -n 8
  echo "top queries by total time this run:"
  docker exec pg psql -U postgres -d wehdathub -At -F ' | ' -c "SELECT round(total_exec_time)::int || ' ms total', calls, round(mean_exec_time)::int || ' ms avg', left(regexp_replace(query, '\s+', ' ', 'g'), 120) FROM pg_stat_statements ORDER BY total_exec_time DESC LIMIT 8" 2>&1
  docker exec pg psql -U postgres -d wehdathub -Atq -c "SELECT pg_stat_statements_reset()" >/dev/null 2>&1
  grep -o 'server error: .*' "$OUT/k6-$1.log" | sort | uniq -c | sort -nr | head -n 5
  echo "--- end diagnosis"
}

k6run() { # label vus duration
  local label=$1 vus=$2 dur=$3 pid wpid start
  start=$(date +%s)
  waits "$OUT/waits-$label.txt" & wpid=$!
  sample "$OUT/res-$label.csv" & pid=$!
  taskset -c 2,3 k6 run -q --no-color -e BASE=http://127.0.0.1:3000 -e USERS="$OUT/users.json" -e OUT_DIR="$OUT" \
    -e TG_SECRET=$TG_SECRET -e SMOKE="${SMOKE:-0}" -e VUS="$vus" -e DURATION="$dur" -e LABEL="$label" "$ROOT/tests/load/k6/traffic.js" >"$OUT/k6-$label.log" 2>&1
  kill $pid $wpid 2>/dev/null; wait $pid $wpid 2>/dev/null
  diagnose "$label" "$start"
  [ -s "$OUT/k6-$label.json" ] || { tail -n 20 "$OUT/k6-$label.log"; fail "k6 run $label produced no summary"; }
}

health_after() { # restarts and out-of-memory kills of the app or Postgres
  for c in app pg; do
    local r o
    r=$(docker inspect -f '{{.RestartCount}}' $c); o=$(docker inspect -f '{{.State.OOMKilled}}' $c)
    [ "$r" = "0" ] && [ "$o" = "false" ] || { echo "$c restarted $r times (out of memory: $o)"; return 1; }
  done
  curl -sf http://127.0.0.1:3000/health >/dev/null || { echo "app not healthy"; return 1; }
}

slow_queries() {
  {
    echo; echo "**10 slowest database queries (average, called 20+ times):**"; echo '```'
    docker exec pg psql -U postgres -d wehdathub -At -F ' | ' -c "SELECT round(mean_exec_time)::int || ' ms', calls, left(regexp_replace(query, '\s+', ' ', 'g'), 140) FROM pg_stat_statements WHERE calls >= 20 ORDER BY mean_exec_time DESC LIMIT 10" 2>&1
    echo '```'
    echo "**Errors in the app log:** $(docker logs app 2>&1 | grep -ciE 'error|unhandled') lines (first 5 below)"; echo '```'
    docker logs app 2>&1 | grep -iE 'error|unhandled' | grep -v 'load test: outside address refused' | head -n 5
    echo '```'
  } >>"$SUMMARY"
}

db_size() { docker exec pg psql -U postgres -d wehdathub -At -c "SELECT pg_size_pretty(pg_database_size('wehdathub'))"; }

limits; start_db; build_and_seed; start_app
echo "### WehdatHub load test: $MODE" >>"$SUMMARY"
echo "Data: $(grep -c '"sid"' <(tr '{' '\n' <"$OUT/users.json")) brokers signed in, database $(db_size)." >>"$SUMMARY"

case $MODE in
  smoke)
    SMOKE=1 k6run smoke 20 3m
    node "$ROOT/tests/load/judge.js" smoke "$OUT/k6-smoke.json" "$OUT/res-smoke.csv" --head --report
    health_after || fail "the server restarted or went down"
    slow_queries
    # The smoke run proves the test works: any server error or missing request kind fails it (speed is not judged here).
    node -e '
      const m = require(process.argv[1]).metrics;
      const kinds = ["page", "search", "write", "ai", "telegram", "import"].filter((k) => !(m[`http_req_duration{kind:${k}}`]?.values?.count > 0));
      if (kinds.length) { console.log("::error::no requests of kind: " + kinds.join(", ")); process.exit(1); }
      if ((m.server_errors?.values?.rate || 0) > 0) { console.log("::error::server errors: " + (m.server_errors.values.rate * 100).toFixed(1) + "%"); process.exit(1); }
      if ((m.flow_failed?.values?.rate || 0) > 0) { console.log("::error::saves or imports that did not finish: " + (m.flow_failed.values.rate * 100).toFixed(1) + "%"); process.exit(1); }
      const bad = (m.checks?.values?.fails || 0); console.log("checks failed: " + bad);' "$OUT/k6-smoke.json" || { grep -oE '(server error|flow failed): .*' "$OUT/k6-smoke.log" | head -n 20; docker logs app 2>&1 | grep -iE 'error|500' | head -n 20; exit 1; }
    ;;
  steps)
    last=0; head=--head
    for n in ${2:-100 250 500 1000 1500 2000}; do
      k6run "step-$n" "$n" "${STEP_MIN:-10}m"
      if node "$ROOT/tests/load/judge.js" "$n brokers online" "$OUT/k6-step-$n.json" "$OUT/res-step-$n.csv" $head && health_after; then last=$n; head=""
      else echo "First failing step: $n online brokers" >>"$SUMMARY"; break; fi
    done
    echo "$last" >"$OUT/last_pass"
    if [ "$last" -gt 0 ]; then
      k6run spike $((last * 2)) 2m
      node "$ROOT/tests/load/judge.js" "spike, $((last * 2)) brokers for 2 min" "$OUT/k6-spike.json" "$OUT/res-spike.csv" || true
      sleep 60
      if health_after; then echo "Spike: the server recovered with no restart." >>"$SUMMARY"; else echo "Spike: ❌ the server did not recover cleanly." >>"$SUMMARY"; fi
      echo "**Largest passing step: $last online brokers**, about $((last * 10 / 3)) brokers or $((last * 10 / 3 * 250 / 1450)) agencies at 30% online in a busy hour (±20%: the runner's chip is not OCI's)." >>"$SUMMARY"
    else echo "**No step passed.**" >>"$SUMMARY"; fi
    node "$ROOT/tests/load/judge.js" "report" "$OUT/k6-step-$( [ "$last" -gt 0 ] && echo "$last" || echo "${2%% *}").json" /dev/null --report --no-line >/dev/null || true
    slow_queries
    ;;
  soak)
    vus=${2:?brokers}; min=${3:-240}; before=$(db_size)
    ( sleep $((min * 30)); docker exec pg pg_dump -U postgres -Fc wehdathub >/dev/null && echo "backup ok" >"$OUT/backup" ) &
    k6run soak "$vus" "${min}m"
    node "$ROOT/tests/load/judge.js" "soak, $vus brokers for $min min" "$OUT/k6-soak.json" "$OUT/res-soak.csv" --head --report; ok=$?
    health_after || ok=1
    echo "Database: $before before, $(db_size) after. Backup half way: $(cat "$OUT/backup" 2>/dev/null || echo 'did not finish')." >>"$SUMMARY"
    slow_queries
    exit $ok
    ;;
  *) fail "unknown mode $MODE" ;;
esac
