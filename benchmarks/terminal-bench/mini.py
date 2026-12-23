"""Run one isolated protocol case and return only bounded JSON to the host."""
import json
import os
from pathlib import Path
import subprocess
import sys

from usage import collect


def bounded(path, limit):
    if not path.is_file() or path.is_symlink() or path.stat().st_size > limit:
        return None
    with path.open("rb") as source:
        return source.read(limit).decode("utf8", errors="replace")


def run():
    spec = json.load(sys.stdin)
    config = Path("/opt/may/config.json")
    config.write_text(json.dumps(spec["connection"]))
    os.chmod(config, 0o600)
    Path("input.json").write_text(json.dumps(spec["input"]))
    logs = Path("/logs/agent")
    agent = subprocess.run([
        sys.executable, "/opt/may/acp_runner.py",
        "--instruction=" + spec["instruction"],
        "--logs-dir=" + str(logs),
        "--launcher=/opt/may/launch-agent.sh",
    ], stdin=subprocess.DEVNULL, stdout=sys.stderr, timeout=300)
    summary = json.loads(bounded(logs / "acp-summary.json", 100_000) or "{}")
    main_id = (summary.get("session") or {}).get("sessionId") if spec.get("handoff") else None
    print(json.dumps({
        "usage": collect(Path.home() / ".may/maybecode/sessions", main_id, Path.home() / ".may/maybecode/subagents"),
        "code": agent.returncode,
        "summary": summary,
        "events": bounded(logs / "acp-events.jsonl", 4_194_304),
        "answer": bounded(Path("answer.json"), 65_536),
    }))


if __name__ == "__main__":
    run()
