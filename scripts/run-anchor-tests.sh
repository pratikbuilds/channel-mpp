#!/bin/sh

set -eu

RPC_URL="${ANCHOR_PROVIDER_URL:-http://127.0.0.1:8899}"
WS_URL="${ANCHOR_PROVIDER_WS_URL:-ws://127.0.0.1:8900}"
WALLET_PATH="${ANCHOR_WALLET:-$HOME/.config/solana/id.json}"
SURFPOOL_LOG="${SURFPOOL_LOG_PATH:-/tmp/channel-mpp-surfpool.log}"
SKIP_BUILD=0

if [ "${1:-}" = "--skip-build" ]; then
  SKIP_BUILD=1
fi

cleanup() {
  if [ -n "${SURFPOOL_PID:-}" ] && kill -0 "$SURFPOOL_PID" 2>/dev/null; then
    kill "$SURFPOOL_PID" 2>/dev/null || true
    wait "$SURFPOOL_PID" 2>/dev/null || true
  fi
}

trap cleanup EXIT INT TERM

NO_DNA=1 surfpool start --ci --legacy-anchor-compatibility --no-tui >"$SURFPOOL_LOG" 2>&1 &
SURFPOOL_PID=$!

i=0
while [ "$i" -lt 60 ]; do
  if curl -sf \
    -H "content-type: application/json" \
    -d '{"jsonrpc":"2.0","id":1,"method":"getLatestBlockhash","params":[]}' \
    "$RPC_URL" >/dev/null 2>&1; then
    break
  fi

  if ! kill -0 "$SURFPOOL_PID" 2>/dev/null; then
    echo "Surfpool exited before the RPC endpoint became ready. Log: $SURFPOOL_LOG" >&2
    cat "$SURFPOOL_LOG" >&2
    exit 1
  fi

  i=$((i + 1))
  sleep 1
done

if [ "$i" -eq 60 ]; then
  echo "Timed out waiting for Surfpool RPC at $RPC_URL. Log: $SURFPOOL_LOG" >&2
  cat "$SURFPOOL_LOG" >&2
  exit 1
fi

export ANCHOR_PROVIDER_URL="$RPC_URL"
export ANCHOR_PROVIDER_WS_URL="$WS_URL"
export ANCHOR_WALLET="$WALLET_PATH"

if [ "$SKIP_BUILD" -eq 1 ]; then
  ts-mocha -p ./tsconfig.json -t 1000000 "tests/**/*.ts"
else
  anchor test --skip-local-validator
fi
