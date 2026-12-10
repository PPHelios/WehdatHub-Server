-- One row per day per scheduler job ('job') and per web route ('route'): runs, errors, time and latency buckets for p95.
-- Replaces the per-run rows of scheduler jobs in operation_logs (that table keeps AI and request-path calls).
CREATE TABLE IF NOT EXISTS ops_daily (
  day date NOT NULL,
  kind text NOT NULL CHECK (kind IN ('job', 'route')),
  name text NOT NULL,
  runs integer NOT NULL DEFAULT 0,
  errors integer NOT NULL DEFAULT 0,
  sum_ms bigint NOT NULL DEFAULT 0,
  max_ms integer NOT NULL DEFAULT 0,
  b0 integer NOT NULL DEFAULT 0,
  b1 integer NOT NULL DEFAULT 0,
  b2 integer NOT NULL DEFAULT 0,
  b3 integer NOT NULL DEFAULT 0,
  b4 integer NOT NULL DEFAULT 0,
  b5 integer NOT NULL DEFAULT 0,
  b6 integer NOT NULL DEFAULT 0,
  b7 integer NOT NULL DEFAULT 0,
  PRIMARY KEY (day, kind, name)
);
ALTER TABLE ops_daily ENABLE ROW LEVEL SECURITY;
