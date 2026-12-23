#!/usr/bin/env bash
set -euo pipefail
# The Docker Desktop daemon resolves host paths differently from WSL.
# Use only a mount namespace local to this process and its children.
repo="$PWD"
[[ "$repo" =~ ^/mnt/[a-z]/ ]]
[[ "$1" =~ ^[a-zA-Z0-9_-]+$ && "$2" =~ ^[a-f0-9-]{36}$ ]]
[[ "$5" =~ ^[a-z0-9]+([-_][a-z0-9]+)*$ && "$3" =~ ^[A-L]-$5-[1-9][0-9]?$ ]]
[[ "$4" =~ ^terminal-bench/builds/[a-f0-9]{32}/runtime\.tar$ ]]
[[ "$6" =~ ^[a-f0-9]{64}$ ]]
local_base="$repo/.test-output/$1"
multiplier="$("$local_base/venv/bin/python" -B "$repo/benchmarks/terminal-bench/task_info.py" \
  "$local_base/official" --multiplier "$5" "$6" "$7")"
export DOCKER_HOST=unix:///mnt/wsl/docker-desktop/shared-sockets/guest-services/docker.proxy.sock
mount -t tmpfs tmpfs /run
host="/run/desktop/mnt/host/${repo#/mnt/}/.test-output"
mkdir -p "$host"
mount --bind "$repo/.test-output" "$host"
base="$host/$1"
run="$host/terminal-bench/runs/$2/$3"
cd "$run"
mkdir -p tmp
export MAY_TB_RUNTIME="$host/$4" MAY_TB_RUNNER="$base/runner.tar"
export TMPDIR="$run/tmp" PYTHONPATH="$repo/benchmarks/terminal-bench" LITELLM_LOCAL_MODEL_COST_MAP=True HARBOR_TELEMETRY=0
export PATH="$base/venv/bin:$PATH" PYTHONDONTWRITEBYTECODE=1
docker version --format '{{.Server.Version}}'
exec "$base/venv/bin/python" "$base/venv/bin/harbor" run -p "$base/official/tasks/$5" \
  -a may_agent:MaybeCode --ak registry_entry_path="$run/agent.json" -k 1 -n 1 --max-retries 0 \
  --agent-timeout-multiplier "$multiplier" -o "$run/jobs" --quiet
