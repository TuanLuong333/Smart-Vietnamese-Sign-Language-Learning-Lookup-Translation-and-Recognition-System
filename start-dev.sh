#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")"

if [[ -z "${VSL_CATALOG_MANIFEST:-}" && -r demo-data/vsl/catalog.json ]]; then
  export VSL_CATALOG_MANIFEST="$PWD/demo-data/vsl/catalog.json"
fi

if command -v pnpm >/dev/null 2>&1; then
  pnpm_command=(pnpm)
elif command -v corepack >/dev/null 2>&1; then
  pnpm_command=(corepack pnpm)
else
  pnpm_command=(npm exec --yes --package=pnpm@10.14.0 -- pnpm)
fi

"${pnpm_command[@]}" install --frozen-lockfile

python=.venv/bin/python
if [[ ! -x "$python" ]]; then
  python3 -m venv .venv
fi
if [[ ! -f .venv/requirements-installed.txt ]] ||
   ! cmp -s ai-model/requirements.txt .venv/requirements-installed.txt; then
  "$python" -m pip install -r ai-model/requirements.txt
  cp ai-model/requirements.txt .venv/requirements-installed.txt
fi

inference_pid=
web_pid=
stop_servers() {
  if [[ -n "$web_pid" ]]; then
    kill "$web_pid" 2>/dev/null || true
    wait "$web_pid" 2>/dev/null || true
  fi
  if [[ -n "$inference_pid" ]]; then
    kill "$inference_pid" 2>/dev/null || true
    wait "$inference_pid" 2>/dev/null || true
  fi
}
trap stop_servers EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

"$python" -m uvicorn inference.main:app --app-dir ai-model --host 127.0.0.1 --port 8000 &
inference_pid=$!
VITE_API_URL="${VITE_API_URL:-http://localhost:8000}" ./node_modules/.bin/vite --host localhost --strictPort &
web_pid=$!

printf 'Web: http://localhost:8080\nInference: http://localhost:8000/health\n'
wait -n "$inference_pid" "$web_pid"
