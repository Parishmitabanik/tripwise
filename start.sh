#!/usr/bin/env bash
# Starts the Python model (internal) and the website (public). If either stops, the container
# stops too, so the hosting service restarts it instead of serving a half-working site.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"

cd "$ROOT/TripWise-Data-Preparation/recommendation_model"
python -m uvicorn api:app --host 127.0.0.1 --port 8000 &
PYTHON_PID=$!

cd "$ROOT/TripWise-Website"
node server.js &
NODE_PID=$!

trap 'kill -TERM "$PYTHON_PID" "$NODE_PID" 2>/dev/null || true' TERM INT

STATUS=0
wait -n "$PYTHON_PID" "$NODE_PID" || STATUS=$?
echo "A TripWise process stopped (exit code $STATUS); shutting down."
kill -TERM "$PYTHON_PID" "$NODE_PID" 2>/dev/null || true
exit "$STATUS"
