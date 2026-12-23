"""Admit only local, unchanged Terminal-Bench tasks compatible with the ACP runner."""
import hashlib
import json
import math
import os
from pathlib import Path
import re
import subprocess
import sys
import tomllib


REVISION = "4070d6cef56a7d20cb5dc98d5e10ada88a6b9440"


def local_directory(checkout, name):
    if not re.fullmatch(r"[a-z0-9]+(?:[-_][a-z0-9]+)*", name):
        raise ValueError("Expected a single task directory name")
    directory = checkout / "tasks" / name
    if not directory.is_dir() or directory.resolve() != directory.absolute():
        raise ValueError(f"Missing or linked local task: {name}")
    return directory


def verify_checkout(checkout, name):
    directory = local_directory(checkout, name)

    def git(*args):
        # A partial clone must never fetch missing objects during selection.
        return subprocess.check_output(
            ["git", "--no-replace-objects", "-C", str(checkout), *args],
            env={**os.environ, "GIT_ALLOW_PROTOCOL": "", "GIT_NO_LAZY_FETCH": "1"},
        )

    if git("rev-parse", "HEAD").decode().strip() != REVISION:
        raise ValueError("Expected Terminal-Bench v4.1.0")
    expected = {}
    for entry in git("ls-tree", "-rz", f"{REVISION}:tasks/{name}").split(b"\0"):
        if not entry:
            continue
        metadata, filename = entry.decode().split("\t", 1)
        mode, kind, digest = metadata.split()
        if kind != "blob" or mode not in {"100644", "100755"}:
            raise ValueError(f"Unsupported task entry in {name}")
        expected[filename] = digest
    for path in directory.rglob("*"):
        if path.is_symlink() or not (path.is_dir() or path.is_file()):
            raise ValueError(f"Linked or special file in {name}")
        if path.is_dir():
            continue
        # Check raw Git blob IDs, including files ignored by the local worktree.
        digest = hashlib.sha1(f"blob {path.stat().st_size}\0".encode(), usedforsecurity=False)
        with path.open("rb") as source:
            for chunk in iter(lambda: source.read(1024 * 1024), b""):
                digest.update(chunk)
        if expected.pop(path.relative_to(directory).as_posix(), None) != digest.hexdigest():
            raise ValueError(f"Modified or extra file in {name}")
    if expected:
        raise ValueError(f"Incomplete checkout of {name}")
    return directory


def describe(directory):
    name = directory.name
    with (directory / "task.toml").open("rb") as source:
        config = tomllib.load(source)
    task, env = config["task"], config["environment"]
    verifier, agent = config["verifier"], config["agent"]
    if task["name"] != f"terminal-bench/{name}" or not re.fullmatch(r"\d+\.\d+\.\d+", task["version"]):
        raise ValueError(f"Unexpected task identity for {name}")
    if (config.get("steps") or env.get("os", "linux") != "linux" or env.get("gpus") or env.get("tpu")
            or env.get("docker_image") or env.get("mcp_servers") or env.get("env") or verifier.get("env")
            or env.get("allow_internet") is False or env.get("network_mode", "public") != "public"
            or agent.get("network_mode", "public") != "public" or verifier.get("environment")
            or verifier.get("environment_mode") != "separate" or verifier.get("collect")):
        raise ValueError(f"Expected a single Linux CPU task with separate verification: {name}")
    context = directory / "environment"
    dockerfile = (context / "Dockerfile").read_text()
    images = re.findall(r"^FROM\s+(\S+)", dockerfile, re.IGNORECASE | re.MULTILINE)
    if (len(images) != 1 or not re.fullmatch(r"python:3\.12(?:\.\d+)?(?:-slim)?(?:-bookworm)?@sha256:[a-f0-9]{64}", images[0])
            or any(context.glob("*compose.y*ml"))):
        raise ValueError(f"Expected a single pinned Python 3.12 Debian image for {name}")
    artifacts = []
    for entry in config.get("artifacts", []):
        if isinstance(entry, dict) and entry.keys() == {"source"}:
            entry = entry["source"]
        if (not isinstance(entry, str) or not re.fullmatch(r"/app/(?:[A-Za-z0-9_-]+/)*[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+", entry)
                or entry in artifacts):
            raise ValueError(f"Expected distinct explicit /app file artifacts for {name}")
        artifacts.append(entry)
    if not artifacts:
        raise ValueError(f"No explicit file artifacts for {name}")
    seconds = agent["timeout_sec"]
    if type(seconds) not in (float, int) or not math.isfinite(seconds) or seconds <= 0:
        raise ValueError(f"Invalid Agent timeout for {name}")
    return {
        "taskVersion": task["version"],
        "taskRevision": REVISION,
        "taskArtifacts": artifacts,
        "officialAgentTimeoutSeconds": seconds,
        "verifierTimeoutSeconds": verifier.get("timeout_sec"),
    }


def checksum(directory):
    from harbor.models.task.task import Task
    return Task(directory).checksum


def multiplier(task, seconds):
    official = task["officialAgentTimeoutSeconds"]
    if not math.isfinite(seconds) or not 0 < seconds <= official:
        raise ValueError("Expected a positive timeout within the official task limit")
    return seconds / official


def inspect(checkout, names):
    from importlib.metadata import version
    if version("harbor") != "0.30.0":
        raise ValueError("Expected Harbor 0.30.0")
    result = {}
    for name in names:
        directory = verify_checkout(checkout, name)
        result[name] = describe(directory)
        result[name]["taskChecksum"] = checksum(directory)
    return result


if __name__ == "__main__":
    checkout = Path(sys.argv[1])
    if sys.argv[2] == "--multiplier":
        directory = local_directory(checkout, sys.argv[3])
        if checksum(directory) != sys.argv[4]:
            raise ValueError("Task changed after validation")
        print(multiplier(describe(directory), float(sys.argv[5])))
    else:
        print(json.dumps(inspect(checkout, sys.argv[2:])))
