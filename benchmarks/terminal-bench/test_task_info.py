"""Offline task selection and compatibility checks."""
from pathlib import Path
import tempfile
import unittest

from task_info import describe, local_directory, multiplier


class TaskInfoTests(unittest.TestCase):
    def setUp(self):
        output = Path(__file__).resolve().parents[2] / ".test-output"
        output.mkdir(exist_ok=True)
        tmp = tempfile.TemporaryDirectory(dir=output)
        self.addCleanup(tmp.cleanup)
        self.checkout = Path(tmp.name)
        self.directory = self.checkout / "tasks" / "local-task"
        self.context = self.directory / "environment"
        self.context.mkdir(parents=True)
        (self.context / "Dockerfile").write_text("FROM python:3.12-slim@sha256:" + "a" * 64)

    def task(self, *, timeout=60, gpu=0, mode="separate", artifacts='["/app/test.json", "/app/out/second.txt"]'):
        (self.directory / "task.toml").write_text(f"""
artifacts = {artifacts}
[task]
name = "terminal-bench/local-task"
version = "2.3.4"
[environment]
gpus = {gpu}
[agent]
timeout_sec = {timeout}
[verifier]
environment_mode = "{mode}"
""")
        return describe(self.directory)

    def test_explicit_files_version_and_timeout_cap(self):
        task = self.task()
        self.assertEqual(task["taskVersion"], "2.3.4")
        self.assertEqual(task["taskArtifacts"], ["/app/test.json", "/app/out/second.txt"])
        self.assertEqual(task["officialAgentTimeoutSeconds"], 60)
        task = self.task(timeout=28800)
        self.assertEqual(task["officialAgentTimeoutSeconds"], 28800)
        self.assertEqual(multiplier(task, 28800), 1)
        self.assertEqual(multiplier(task, 1800), 1 / 16)
        for invalid in (0, -1, float("nan"), float("inf"), 28801):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                multiplier(task, invalid)

    def test_unsupported_configs(self):
        for case in ({"timeout": 0}, {"timeout": "inf"}, {"gpu": 1}, {"mode": "shared"},
                     {"artifacts": "[]"}, {"artifacts": '["/app/dir/"]'}, {"artifacts": '["/app/*.txt"]'},
                     {"artifacts": '["/app/../secret.txt"]'}, {"artifacts": '["/tmp/output.txt"]'}):
            with self.subTest(case=case), self.assertRaises(ValueError):
                self.task(**case)
        (self.context / "Dockerfile").write_text("FROM alpine:latest")
        with self.assertRaises(ValueError):
            self.task()

    def test_only_direct_local_directories(self):
        self.assertEqual(local_directory(self.checkout, "local-task"), self.directory)
        for name in ("../local-task", "local-task/..", "/tmp", "--option", "missing"):
            with self.subTest(name=name), self.assertRaises(ValueError):
                local_directory(self.checkout, name)


if __name__ == "__main__":
    unittest.main()
