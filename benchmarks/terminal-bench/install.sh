#!/usr/bin/env bash
set -euo pipefail
work="$PWD/.test-output/terminal-bench"
build="$work/builds/$1"
export TMPDIR="$work/tmp" UV_CACHE_DIR="$work/uv-cache" npm_config_cache="$work/npm-cache"
mkdir -p "$TMPDIR"
base="$work"
previous=""
for ref in current baseline; do
  if [[ -s "$work/$ref" ]]; then
    id="$(tr -d '\r\n' < "$work/$ref")"
    [[ "$id" =~ ^[0-9a-f]{32}$ ]]
    previous="$work/builds/$id/runtime.tar"
    tools="$(tr -d '\r\n' < "$work/builds/$id/base")"
    [[ "$tools" =~ ^[a-zA-Z0-9_-]+$ ]]
    base="$PWD/.test-output/$tools"
    break
  fi
done
if [[ ! -f "$base/venv/bin/harbor" || ! -f "$base/runner.tar" || ! -d "$base/official/.git" ]]; then
  base="$work"
  uv venv --allow-existing --python 3.12 "$work/venv"
  uv pip install --python "$work/venv/bin/python" harbor==0.30.0
  uv pip install --python "$work/venv/bin/python" --target "$build/runner" agent-client-protocol==0.12.1
  tar -cf "$work/runner.tar" -C "$build/runner" .
  if [[ ! -d "$work/official/.git" ]]; then
    git clone --depth=1 --branch v4.1.0 --sparse --filter=blob:none https://github.com/harbor-framework/terminal-bench.git "$work/official"
    git -C "$work/official" sparse-checkout set tasks/sound-change-cascade
  fi
fi
export PYTHONDONTWRITEBYTECODE=1
python="$base/venv/bin/python"
"$python" -c 'from importlib.metadata import version; assert version("harbor") == "0.30.0"'
[[ "$(git -C "$base/official" rev-parse HEAD)" == 4070d6cef56a7d20cb5dc98d5e10ada88a6b9440 ]]
[[ -z "$(git -C "$base/official" status --porcelain -- tasks/sound-change-cascade)" ]]
basename "$base" > "$build/base"
if [[ -f "$previous" ]] && "$python" benchmarks/terminal-bench/runtime.py "$build" "$previous"; then
  echo 'Reused verified external Linux dependencies and replaced every workspace package.'
else
  mkdir -p "$build/linux/bin"
  node -e 'if (process.platform !== "linux" || process.arch !== "x64" || +process.versions.node.split(".")[0] < 22) process.exit(1)'
  cp "$(command -v node)" "$build/linux/bin/node"
  npm install --prefix "$build/linux" --ignore-scripts --no-audit --no-fund "$build"/packs/*.tgz
  tar -cf "$build/runtime.tar" -C "$build/linux" bin node_modules
  "$python" benchmarks/terminal-bench/runtime.py "$build" --verify
fi
