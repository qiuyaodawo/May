"""Summarize Session evidence without copying prompts, commands, or output text."""
from pathlib import Path
from collections import Counter
import json
import hashlib
import re


class Handoff:
    """Match the main Agent's successful dispatches to independent worker Sessions."""

    def __init__(self, main_id):
        self.main_id = main_id
        self.created = {}
        self.started = {}
        self.tasks = set()
        self.finished = set()
        self.readers = set()
        self.unsafe = set()
        self.wrote = self.checked = self.inspected = False

    def observe(self, event):
        kind = event["type"]
        session = event["sessionId"]
        if kind == "session.created":
            coordination = (event.get("metadata") or {}).get("coordination") or {}
            self.created[session] = coordination.get("taskId")
        if kind == "run.completed":
            self.finished.add(session)
        if kind not in ("tool.started", "tool.completed"):
            return
        call = event["call"]
        name = call["name"]
        args = call.get("input")
        target = args.get("path") if isinstance(args, dict) else None
        if session != self.main_id:
            if name not in ("read", "glob", "grep", "report_progress", "submit_result"):
                self.unsafe.add(session)
            if name == "read" and kind == "tool.completed" and target in ("input.json", "./input.json", "/app/input.json"):
                self.readers.add(session)
            return
        if name == "delegate_tasks":
            key = (event["runId"], call["id"])
            if kind == "tool.started":
                self.started[key] = {
                    task["id"] for task in event["input"]["tasks"]
                    if task["agent"] == "worker" and task.get("files") == []
                }
            else:
                selected = self.started.get(key, set())
                accepted = (event.get("output") or {}).get("taskIds", selected)
                self.tasks.update(selected.intersection(accepted))
        elif kind == "tool.completed":
            if name == "read" and target in ("input.json", "./input.json", "/app/input.json"):
                self.inspected = True
            if target in ("answer.json", "./answer.json", "/app/answer.json"):
                if name == "write":
                    self.wrote = bool(self.tasks) and self.inspected
                    self.checked = False
                if name == "read" and self.wrote:
                    self.checked = True

    def evidence(self):
        workers = self.finished.intersection(self.readers).difference(self.unsafe)
        return {
            "mainCreated": self.main_id in self.created,
            "delegateCalls": len(self.started),
            "readOnlyWorkers": sum(self.created.get(session) in self.tasks for session in workers),
            "mainWrote": self.wrote,
            "mainChecked": self.checked,
        }


RESERVES = {
    "DELIVERY_RESERVE_CALLS": "modelCalls",
    "DELIVERY_RESERVE_TOKENS": "totalTokens",
    "DELIVERY_RESERVE_DURATION": "durationMs",
    "DELIVERY_RESERVE_COST": "costUsd",
}
TERMINALS = {"run.completed", "run.failed", "run.cancelled", "run.yielded", "run.interrupted"}


def fingerprint(value):
    data = json.dumps(value, sort_keys=True, ensure_ascii=True).encode()
    return hashlib.sha256(data).hexdigest()


def scores(text):
    return re.findall(r"\b\d{1,6}/\d{1,6}\b", text)[:8] if isinstance(text, str) else []


def stop_reason(error):
    code = error.get("code") or error["name"]
    # Session errors may include credentials, commands or provider response bodies.
    # Keep typed codes and recognize only known host diagnostics for generic errors.
    message = error.get("message", "")
    if code == "Error" and message == "Shell not started. Child Run is closing for final delivery.":
        return "SHELL_NOT_STARTED_FOR_DELIVERY"
    if code == "Error" and message.startswith("Task file path must be workspace-relative:"):
        return "TASK_PATH_NOT_RELATIVE"
    if code == "Error" and message == "Shared budget has insufficient unreserved capacity":
        return "SHARED_BUDGET_INSUFFICIENT"
    return code


def observe_run(runs, tasks, event):
    kind = event["type"]
    sid = event["sessionId"]
    if kind == "session.created":
        tasks[sid] = ((event.get("metadata") or {}).get("coordination") or {}).get("taskId", "request")
    rid = event.get("runId")
    key = (sid, rid)
    if kind == "run.started":
        runs[key] = dict(sessionId=sid, runId=rid, taskId=tasks.get(sid), startedAt=event["timestamp"],
                         status="incomplete", reason="missing_terminal", dimension=None, steps=0,
                         attempts=0, calls=0, attemptErrors=[], toolCalls=0, toolErrors=[], usage=Counter(),
                         partial=[], tools=Counter(), complete=True)
    run = runs.get(key)
    if not run:
        return
    run["steps"] = max(run["steps"], event.get("step", 0))
    if kind == "model.attempt.started":
        run["attempts"] += 1
    elif kind == "model.attempt.failed":
        run["attemptErrors"].append({k: event[k] for k in ("step", "attempt", "errorName", "httpStatus", "cancelled")
                                     if k in event})
    elif kind == "model.attempt.completed":
        run["calls"] += 1
        tokens = event.get("usage") or {}
        run["complete"] &= tokens.get("totalTokens") is not None
        for name in ("inputTokens", "outputTokens", "totalTokens", "cachedReadTokens"):
            run["usage"][name] += tokens.get(name) or 0
    elif kind == "tool.started":
        run["toolCalls"] += 1
    elif kind == "tool.failed":
        run["toolErrors"].append(dict(step=event["step"], tool=event["call"]["name"],
                                      code=stop_reason(event["error"])))
    elif kind == "tool.completed":
        call = event["call"]
        tool = call["name"]
        run["tools"][tool] += 1
        args = call.get("input") or {}
        if isinstance(args, dict) and tool in ("write", "edit", "delivery", "report_progress", "shell",
                                               "delegate_tasks", "submit_result"):
            item = dict(step=event["step"], tool=tool, sha256=fingerprint([args, event.get("output")]))
            if tool in ("write", "edit", "delivery") and isinstance(args.get("path"), str):
                item["path"] = args["path"][:160]
            if tool == "report_progress":
                item["reportedScores"] = scores(args.get("summary"))
            if tool == "delegate_tasks":
                output = event.get("output")
                accepted = output.get("taskIds") if isinstance(output, dict) else None
                item["tasks"] = accepted if accepted is not None else [task["id"] for task in args.get("tasks", [])]
                if isinstance(output, dict):
                    for group in ("deferred", "rejected"):
                        item[group] = [task["id"] for task in output.get(group, [])]
                item["timestamp"] = event["timestamp"]
            if tool == "submit_result":
                result = event.get("output")
                item["partial"] = (result if isinstance(result, dict) else args).get("partial") is not False
                run["submitted"] = "partial" if item["partial"] else "complete"
            if tool == "delivery":
                item["action"] = args.get("action")
                item["paths"] = [path[:160] for path in args.get("paths", [])]
                if isinstance(event.get("output"), dict) and "matches" in event["output"]:
                    item["matches"] = event["output"]["matches"]
            if tool == "shell" and isinstance(event.get("output"), dict):
                item["exitCode"] = event["output"].get("exitCode")
                item["reportedScores"] = scores(event["output"].get("stdout"))
            run["partial"].append(item)
    elif kind == "run.budget.exceeded":
        run.update({k: event[k] for k in ("dimension", "limit", "consumed", "budget")})
    elif kind in TERMINALS:
        status = kind.split(".")[1]
        reason = "end_turn" if status == "completed" else status
        if kind == "run.yielded":
            reason = next((tool for tool in ("continue_delegated_task", "wait_for_delegated_tasks", "delegate_tasks")
                           if run["tools"][tool]), "host_yield")
        if kind == "run.yielded" and run.get("submitted") and reason == "host_yield":
            reason = "submit_result"
            run["submission"] = run["submitted"]
        if kind == "run.failed":
            error = event["error"]
            code = reason = stop_reason(error)
            run["errorHash"] = fingerprint(error)
            if code in RESERVES:
                status = "limited"
                run["dimension"] = RESERVES[code]
            elif code == "MAX_STEPS_EXCEEDED":
                run["dimension"] = "steps"
        if kind == "run.cancelled" and event.get("reason"):
            run["reasonHash"] = fingerprint(event["reason"])
        if "budget" in event.get("result", {}):
            run["budget"] = event["result"]["budget"]
        run.update(status=status, reason=reason, elapsedMs=event["timestamp"] - run["startedAt"])


class ToolOverlap:
    """Measure time in tools on distinct Sessions, and exact repeated inputs across children."""

    def __init__(self):
        self.starts = {}
        self.edges = []
        self.inputs = {}

    def observe(self, event, task):
        kind = event["type"]
        if kind not in ("tool.started", "tool.completed", "tool.failed"):
            return
        call = event.get("call") or {}
        if "id" not in call:
            return
        session = event["sessionId"]
        key = (session, event["runId"], call["id"])
        timestamp = event["timestamp"]
        if kind == "tool.started":
            self.starts[key] = timestamp
            if task and task != "request" and call["name"] in ("read", "glob", "grep", "shell", "fetch"):
                args = event.get("input", call.get("input"))
                if args is not None:
                    self.inputs.setdefault(fingerprint([call["name"], args]), set()).add(task)
        else:
            start = self.starts.pop(key, None)
            if start is not None and timestamp >= start:
                self.edges.extend([(start, session, 1), (timestamp, session, -1)])

    def evidence(self):
        active = Counter()
        previous = overlap = 0
        for timestamp, session, delta in sorted(self.edges):
            if len(active) > 1:
                overlap += timestamp - previous
            active[session] += delta
            if active[session] == 0:
                del active[session]
            previous = timestamp
        return {
            "concurrentToolMs": overlap if self.edges else None,
            "timedTools": len(self.edges) // 2,
            "repeatedChildInputs": sum(len(tasks) > 1 for tasks in self.inputs.values()),
            "distinctChildInputs": len(self.inputs),
        }


def snapshot(paths):
    """Read the last committed snapshot in the isolated trial, including compacted journals."""
    files = list(paths)
    if len(files) != 1 or files[0].is_symlink() or not files[0].is_file():
        return None
    latest = None
    with files[0].open("rb") as records:
        for line in records:
            if line.endswith(b"\n"):
                latest = line
    if latest is None:
        return None
    value = json.loads(latest)
    return value.get("checkpoint", value)


def coordination(folder):
    # The ACP trial issues one prompt in a fresh container. Never combine unrelated requests.
    directories = [path for path in folder.glob("req-*") if path.is_dir() and not path.is_symlink()]
    if len(directories) != 1:
        return None
    directory, = directories
    graph = snapshot(directory.glob("*.jsonl"))
    ledger = snapshot((directory / "budget").glob("*.budget.jsonl"))
    evidence = {"requestId": directory.name}
    if graph and graph["id"] == directory.name:
        evidence["deadlineExceeded"] = graph.get("stopReason") == "Coordination deadline exceeded"
        evidence["tasks"] = []
        for task in graph["tasks"]:
            entry = {key: task[key] for key in ("id", "parentTaskId", "sessionId", "status", "turn") if key in task}
            if re.fullmatch(r"[A-Z_]+", task.get("limitedBy", "")):
                entry["limitedBy"] = task["limitedBy"]
            if task.get("output", {}).get("partial") is True:
                entry["partial"] = True
            evidence["tasks"].append(entry)
        evidence["limits"] = {key: value for key, value in graph["limits"].items()
                              if key.startswith("max") and isinstance(value, (float, int))}
    if ledger and ledger["id"] == directory.name:
        calls = ledger["calls"]
        evidence["ledger"] = {
            "calls": len(calls),
            "settled": sum(call["status"] == "settled" for call in calls),
            "statuses": Counter(call["status"] for call in calls),
            "byTask": Counter(call["reservation"].get("taskId", "request") for call in calls),
            "limits": {key: ledger["limits"][key] for key in ("maxModelCalls", "maxTotalTokens", "maxCostUsd")
                       if key in ledger["limits"]},
        }
    return evidence


def collect(folder, main_id=None, requests=None):
    runs, tasks = {}, {}
    counts = Counter()
    usage = Counter()
    calls = []
    complete = True
    handoff = Handoff(main_id) if main_id else None
    tools = ToolOverlap()
    for path in folder.glob("*.jsonl"):
        with path.open(encoding="utf-8") as records:
            for line in records:
                event = json.loads(line)
                observe_run(runs, tasks, event)
                tools.observe(event, tasks.get(event["sessionId"]))
                if handoff:
                    handoff.observe(event)
                kind = event["type"]
                if kind.startswith(("tool.", "run.", "model.attempt.", "session.created", "approval.resolved")):
                    counts[kind] += 1
                if kind == "model.attempt.completed":
                    tokens = event.get("usage") or {}
                    calls.append({key: tokens[key] for key in (
                        "inputTokens", "outputTokens", "totalTokens", "cachedReadTokens", "cachedWriteTokens",
                        "reasoningTokens", "tokenRelations", "completeness", "reportedCost", "items",
                    ) if key in tokens})
                    complete &= tokens.get("totalTokens") is not None
                    for key in ("inputTokens", "outputTokens", "totalTokens", "cachedReadTokens"):
                        usage[key] += tokens.get(key) or 0
    complete &= 0 < len(calls) == counts["model.attempt.started"]
    summary = {"events": counts, "usage": usage, "complete": complete, "calls": calls}
    records = sorted(runs.values(), key=lambda run: run["startedAt"])
    for run in records:
        run["complete"] &= run["status"] != "incomplete" and run["calls"] == run["attempts"]
    summary["runs"] = records
    summary["outcomes"] = Counter(run["status"] for run in records)
    summary["toolOverlap"] = tools.evidence()
    if requests is not None:
        summary["coordination"] = coordination(requests)
    if handoff:
        for run in records:
            if run.get("submission") == "complete":
                handoff.finished.add(run["sessionId"])
        summary["handoff"] = handoff.evidence()
    return summary


if __name__ == "__main__":
    root = Path.home() / ".may/maybecode"
    summary = collect(root / "sessions", requests=root / "subagents")
    Path("/logs/agent/may-usage.json").write_text(json.dumps(summary))
