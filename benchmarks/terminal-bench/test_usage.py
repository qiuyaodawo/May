"""Offline tests for Session evidence. No provider or model responses are used."""

import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock
from io import StringIO

from usage import Handoff, collect, coordination


class HandoffTest(unittest.TestCase):
    def evidence(self, *, files=(), child_task="west", worker_tool="read", dispatch=True, write=True):
        audit = Handoff("root")

        def event(session, kind, **fields):
            audit.observe({"sessionId": session, "type": kind, "runId": "run", **fields})

        def tool(session, name, **args):
            call = {"id": name, "name": name, "input": args}
            event(session, "tool.started", call=call, input=args)
            if name != "delegate_tasks" or dispatch:
                event(session, "tool.completed", call=call)

        # Session files can be iterated in either order.
        event("child", "session.created", metadata={"coordination": {"taskId": child_task}})
        tool("child", worker_tool, path="input.json")
        event("child", "run.completed")
        event("root", "session.created")
        tool("root", "delegate_tasks", tasks=[{"agent": "worker", "id": "west", "files": list(files)}])
        tool("root", "read", path="input.json")
        if write:
            tool("root", "write", path="answer.json")
        tool("root", "read", path="answer.json")
        return audit.evidence()

    def test_matches_completed_read_only_worker_to_dispatch(self):
        self.assertEqual(self.evidence(), {
            "mainCreated": True, "delegateCalls": 1, "readOnlyWorkers": 1,
            "mainWrote": True, "mainChecked": True,
        })
        for changes in ({"files": ["answer.json"]}, {"child_task": "other"}, {"dispatch": False},
                        {"worker_tool": "shell"}):
            with self.subTest(changes=changes):
                self.assertEqual(self.evidence(**changes)["readOnlyWorkers"], 0)

    def test_reading_an_existing_answer_does_not_count_as_writing_it(self):
        evidence = self.evidence(write=False)
        self.assertFalse(evidence["mainWrote"])
        self.assertFalse(evidence["mainChecked"])


class RunEvidenceTest(unittest.TestCase):
    def collect_events(self, *events):
        folder, path = Mock(), Mock()
        folder.glob.return_value = [path]
        path.open.return_value = StringIO("".join(
            json.dumps(dict({"sessionId": "child", "runId": "r", "timestamp": i}, **event)) + "\n"
            for i, event in enumerate(events)
        ))
        return collect(folder)

    def test_partial_evidence_and_reserves(self):
        for code, dimension in (("DELIVERY_RESERVE_DURATION", "durationMs"),
                                ("DELIVERY_RESERVE_CALLS", "modelCalls"),
                                ("DELIVERY_RESERVE_TOKENS", "totalTokens")):
            evidence = self.collect_events(
                dict(type="session.created", metadata={"coordination": {"taskId": "west"}}),
                dict(type="run.started"), dict(type="model.attempt.started", step=1),
                dict(type="model.attempt.completed", step=1, usage={"totalTokens": 31}),
                dict(type="tool.started", step=1),
                dict(type="tool.completed", step=1, call={"name": "report_progress",
                                                          "input": {"summary": "private 42/100"}}),
                dict(type="tool.failed", step=1, call={"name": "shell"},
                     error={"code": "CODING_TOOL_COMMAND_TIMEOUT", "message": "private"}),
                dict(type="run.failed", error={"code": code, "message": "private"}),
            )
            self.assertEqual(evidence["outcomes"], {"limited": 1})
            self.assertEqual(evidence["events"]["run.failed"], 1)
            run, = evidence["runs"]
            self.assertEqual((run["taskId"], run["reason"], run["dimension"]), ("west", code, dimension))
            self.assertEqual(run["usage"]["totalTokens"], 31)
            self.assertEqual(run["partial"][0]["reportedScores"], ["42/100"])
            self.assertEqual(run["toolErrors"][0]["code"], "CODING_TOOL_COMMAND_TIMEOUT")
            self.assertNotIn("private", json.dumps(evidence))

    def test_resume_and_unfinished_runs(self):
        events = [dict(type="session.created"), dict(type="run.started"),
                  dict(type="tool.completed", step=1, call={"name": "delegate_tasks",
                                                           "input": {"tasks": [{"id": "worker"}]}}),
                  dict(type="run.yielded")]
        events.extend([dict(type="run.started", runId="r2"),
                       dict(type="run.budget.exceeded", runId="r2", dimension="steps",
                            limit=2, consumed=3, budget={"steps": 2}),
                       dict(type="run.failed", runId="r2", error={"code": "RUN_BUDGET_EXCEEDED"}),
                       dict(type="run.started", runId="r3"),
                       dict(type="model.attempt.started", runId="r3", step=1)])
        result = self.collect_events(*events)
        self.assertEqual(result["outcomes"], {"yielded": 1, "failed": 1, "incomplete": 1})
        first, second, third = result["runs"]
        self.assertEqual(first["reason"], "delegate_tasks")
        self.assertEqual((second["taskId"], second["dimension"], second["limit"]), ("request", "steps", 2))
        self.assertFalse(third["complete"])
        self.assertIsNone(third["dimension"])

    def test_tool_rejection_does_not_end_a_run(self):
        result = self.collect_events(
            dict(type="run.started"),
            dict(type="tool.failed", step=1, call={"name": "delegate_tasks"},
                 error={"name": "Error", "message": "Task file path must be workspace-relative: /private"}),
            dict(type="tool.completed", step=2, call={"name": "delivery",
                 "input": {"action": "verify", "paths": ["out.json"]}}, output={"matches": True}),
            dict(type="run.completed", result={"budget": {"steps": 3}}),
        )
        run, = result["runs"]
        self.assertEqual(run["toolErrors"][0]["code"], "TASK_PATH_NOT_RELATIVE")
        self.assertEqual(run["status"], "completed")
        self.assertTrue(run["partial"][0]["matches"])
        self.assertNotIn("/private", json.dumps(result))

    def test_hook_error_is_never_inferred_from_tool_failure_or_free_text(self):
        result = self.collect_events(dict(type="run.started"),
                                     dict(type="run.failed", error={"code": "HOOK_EXECUTION_FAILED",
                                                                    "message": "DELIVERY_RESERVE_CALLS"}))
        self.assertEqual(result["outcomes"], {"failed": 1})
        self.assertEqual(result["runs"][0]["reason"], "HOOK_EXECUTION_FAILED")

    def test_submit_result_records_only_safe_yield_and_defaults_to_partial(self):
        for explicit, expected in (({}, "partial"), ({"partial": False}, "complete"), ({"partial": True}, "partial")):
            with self.subTest(explicit=explicit):
                result = self.collect_events(
                    dict(type="session.created", metadata={"coordination": {"taskId": "west"}}),
                    dict(type="run.started"),
                    dict(type="tool.completed", step=1, call={"name": "submit_result", "input": {"summary": "private"}},
                         output={"summary": "private", **explicit}),
                    dict(type="run.yielded"),
                )
                run, = result["runs"]
                self.assertEqual(run["reason"], "submit_result")
                self.assertEqual(run["submission"], expected)
                self.assertNotIn("private", json.dumps(result))
        result = self.collect_events(
            dict(type="run.started"),
            dict(type="tool.completed", step=1, call={"name": "submit_result", "input": {"partial": False}}),
            dict(type="run.failed", error={"code": "HOOK_EXECUTION_FAILED"}),
        )
        self.assertNotIn("submission", result["runs"][0])

    def test_admission_records_only_accepted_ids_and_redacts_reasons(self):
        result = self.collect_events(
            dict(type="session.created"), dict(type="run.started"),
            dict(type="tool.completed", step=1, call={"name": "delegate_tasks",
                 "input": {"tasks": [{"id": "a"}, {"id": "b"}, {"id": "c"}]}},
                 output={"taskIds": ["b"], "deferred": [{"id": "c", "reason": "private"}],
                         "rejected": [{"id": "a", "reason": "private"}]}),
            dict(type="run.yielded"),
        )
        entry = result["runs"][0]["partial"][0]
        self.assertEqual((entry["tasks"], entry["deferred"], entry["rejected"]), (["b"], ["c"], ["a"]))
        self.assertEqual(entry["timestamp"], 2)
        self.assertNotIn("private", json.dumps(result))

    def test_tool_overlap_counts_distinct_sessions_and_exact_inputs(self):
        events = []
        for task, start, end in (("a", 100, 110), ("b", 104, 115), ("c", 106, 108)):
            call = {"name": "shell", "id": "same-id", "input": {"command": "private"}}
            events.extend([
                dict(type="session.created", sessionId=task, metadata={"coordination": {"taskId": task}}),
                dict(type="run.started", sessionId=task),
                dict(type="tool.started", sessionId=task, timestamp=start, call=call, step=1),
                dict(type="tool.completed", sessionId=task, timestamp=end, call=call, step=1),
                dict(type="run.completed", sessionId=task, timestamp=end),
            ])
        result = self.collect_events(*events)
        self.assertEqual(result["toolOverlap"], {
            "concurrentToolMs": 6, "timedTools": 3, "repeatedChildInputs": 1, "distinctChildInputs": 1,
        })
        self.assertNotIn("private", json.dumps(result))

    def test_parent_yield_reason_uses_the_successful_control_tool(self):
        for name in ("wait_for_delegated_tasks", "continue_delegated_task"):
            with self.subTest(name=name):
                result = self.collect_events(
                    dict(type="session.created"), dict(type="run.started"),
                    dict(type="tool.completed", step=1, call={"name": name}),
                    dict(type="run.yielded"),
                )
                self.assertEqual(result["runs"][0]["reason"], name)

    def test_graph_receipts_and_budget_are_redacted_and_consistent_after_checkpoint(self):
        output = Path(__file__).resolve().parents[2] / ".test-output"
        output.mkdir(exist_ok=True)
        with tempfile.TemporaryDirectory(dir=output) as folder:
            root = Path(folder)
            request = root / "req-a"
            budget = request / "budget"
            budget.mkdir(parents=True)
            graph = {
                "id": request.name,
                "tasks": [
                    {"id": "request", "status": "completed", "input": "private"},
                    {"id": "a", "status": "completed", "output": {"text": "private", "partial": True}},
                    {"id": "b", "status": "failed", "detail": "private", "limitedBy": "DELEGATION_NO_TIME"},
                ],
                "limits": {"maxDurationMs": 123},
                "stopReason": "Coordination deadline exceeded",
            }
            (request / "state.jsonl").write_text(json.dumps({"checkpoint": graph}) + "\n")
            ledger = {"id": request.name, "limits": {"maxModelCalls": None}, "calls": [
                {"status": "settled", "reservation": {}},
                {"status": "unknown", "reservation": {"taskId": "a"}},
            ]}
            (budget / "state.budget.jsonl").write_text("{}\n" + json.dumps(ledger) + "\n{")
            evidence = coordination(root)
            self.assertNotIn("private", json.dumps(evidence))
            self.assertTrue(evidence["tasks"][1]["partial"])
            self.assertEqual(evidence["tasks"][2]["limitedBy"], "DELEGATION_NO_TIME")
            self.assertTrue(evidence["deadlineExceeded"])
            self.assertEqual(evidence["ledger"]["byTask"], {"request": 1, "a": 1})
            self.assertEqual(evidence["ledger"]["settled"], 1)
            self.assertEqual(evidence["ledger"]["calls"], 2)
            (root / "req-b").mkdir()
            self.assertIsNone(coordination(root))


if __name__ == "__main__":
    unittest.main()
