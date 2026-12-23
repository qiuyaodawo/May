"""Build Linux agents from all locally packed workspaces. Never resolve May from npm."""

import json
import sys
import tarfile
from pathlib import Path

SCOPE = "node_modules/@sortedyuan/"


def packages(build):
    result = {}
    for path in sorted((build / "packs").glob("*.tgz")):
        with tarfile.open(path) as tf:
            data = json.load(tf.extractfile("package/package.json"))
            name = data["name"]
            if not name.startswith("@sortedyuan/") or name in result:
                raise ValueError(f"Unexpected package {name}")
            result[name] = (data, path)
    if "@sortedyuan/maybecode" not in result:
        raise ValueError("Missing MaybeCode archive")
    return result


def dependencies(data):
    return {k: data.get(k, {}) for k in ("dependencies", "optionalDependencies", "peerDependencies")}


def verify(build, sources):
    lock = json.loads((build / "linux/package-lock.json").read_text())["packages"]
    installed = {path: pkg for path, pkg in lock.items() if SCOPE in path}
    if set(installed) != {"node_modules/" + name for name in sources}:
        raise ValueError("Missing or nested May dependency")
    for name, (_, path) in sources.items():
        entry = installed["node_modules/" + name]
        if entry["resolved"] != "file:../packs/" + path.name:
            raise ValueError(f"{name} was not installed from local sources")


def assemble(build, sources, baseline):
    with tarfile.open(baseline, "r:") as old, tarfile.open(build / "runtime.tar", "w:") as new:
        found = set()
        for member in old:
            if SCOPE in member.name:
                if member.name.count("/") == 3 and member.name.endswith("/package.json"):
                    data = json.load(old.extractfile(member))
                    name = data["name"]
                    if name not in sources or dependencies(data) != dependencies(sources[name][0]):
                        return False
                    found.add(name)
                elif not member.name.startswith(SCOPE):
                    return False
                continue
            new.addfile(member, old.extractfile(member) if member.isfile() else None)
        if found != set(sources):
            return False
        for name, (_, path) in sources.items():
            with tarfile.open(path) as tf:
                for member in tf:
                    content = tf.extractfile(member) if member.isfile() else None
                    member.name = "node_modules/" + name + "/" + member.name.removeprefix("package/")
                    new.addfile(member, content)
    return True


if __name__ == "__main__":
    build = Path(sys.argv[1])
    sources = packages(build)
    if sys.argv[2] == "--verify":
        verify(build, sources)
    elif not assemble(build, sources, sys.argv[2]):
        sys.exit("Workspace dependency graph changed, installing into a fresh Linux consumer.")
