"""Offline tests. No SSH, real GitHub calls or live site changes."""
import io
import json
import tarfile
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import zipfile

import assemble
import deploy
import laptop
import policy


class Approval(unittest.TestCase):
    def setUp(self):
        self.sha = "1" * 40
        self.line = f"promote 111 2 v1.2.3 {self.sha}"
        self.request = policy.parse(self.line)
        self.run = dict(event="release", path=".github/workflows/release.yml", head_sha=self.sha,
                        head_branch="v1.2.3", run_attempt=2, status="in_progress")
        self.release = dict(tag_name="v1.2.3", draft=False, prerelease=False)
        self.review = dict(user=dict(id=2657014), state="approved",
                           environments=[dict(name="contabo-production")])
        self.jobs = [dict(name=name, head_sha=self.sha, conclusion="success", steps=[dict(conclusion="success")])
                     for name in ["Offline / scripts", "Offline / services", "ERPNext / demo", "Check release"]]
        self.jobs.append(dict(name="Deploy and verify", status="in_progress", head_sha=self.sha))
        self.api = {"actions/runs/111": self.run, "releases/latest": self.release,
                    "commits/v1.2.3": dict(sha=self.sha),
                    f"compare/{self.sha}...master": dict(merge_base_commit=dict(sha=self.sha)),
                    "actions/runs/111/approvals": [self.review],
                    "actions/runs/111/jobs?filter=latest&per_page=100": dict(total_count=5, jobs=self.jobs)}

    def check(self):
        policy.authorize(self.request, self.api.__getitem__)

    def test_exact_release(self):
        self.check()

    def test_wrong_event_attempt_or_commit(self):
        for key, value in [("event", "workflow_dispatch"), ("head_sha", "e"*40),
                           ("status", "cancelled"), ("run_attempt", 3), ("path", "other.yml")]:
            with self.subTest(key=key), patch.dict(self.run, {key: value}), self.assertRaises(ValueError):
                self.check()

    def test_wrong_reviewer_or_environment(self):
        for key, value in [("user", {"id": 1}), ("state", "rejected"), ("environments", [])]:
            with self.subTest(key=key), patch.dict(self.review, {key: value}), self.assertRaises(ValueError):
                self.check()
        with patch.dict(self.api, {"actions/runs/111/approvals": []}), self.assertRaises(ValueError):
            self.check()

    def test_moved_tag_old_or_unpublished_release(self):
        with patch.dict(self.api["commits/v1.2.3"], sha="2"*40), self.assertRaises(ValueError):
            self.check()
        for key, value in [("tag_name", "v1.2.4"), ("prerelease", True), ("draft", True)]:
            with self.subTest(key=key), patch.dict(self.release, {key: value}), self.assertRaises(ValueError):
                self.check()

    def test_failed_skipped_pending_or_missing_tests(self):
        for conclusion in ("failure", "skipped", "cancelled", None):
            with patch.dict(self.jobs[1], conclusion=conclusion), self.assertRaises(ValueError):
                self.check()
        with patch.dict(self.jobs[0]["steps"][0], conclusion="skipped"), self.assertRaises(ValueError):
            self.check()
        with patch.dict(self.jobs[2], name="Another suite"), self.assertRaises(ValueError):
            self.check()

    def test_other_commands_and_invalid_versions(self):
        for cmd in ("bash", self.line + "; exit", self.line + "\n", self.line.replace("v1.", "v01."),
                    self.line.replace("1.2.3", "1.2.3-rc"), self.line.replace("111", "../tmp")):
            with self.subTest(cmd=cmd), self.assertRaises(ValueError):
                policy.parse(cmd)
        self.assertGreater(deploy.version_key("1.10.0"), deploy.version_key("1.9.9"))

    def test_denied_run_cannot_start_service(self):
        with tempfile.TemporaryDirectory() as d, patch.object(deploy, "INBOX", Path(d)), \
             patch.object(deploy, "authorize", side_effect=ValueError), patch("subprocess.run") as runner:
            package = Path(d, "1.2.3-" + self.sha)
            package.mkdir()
            (package / "ready.json").touch()
            with self.assertRaises(ValueError):
                deploy.trigger(self.line)
            runner.assert_not_called()


class Promotion(unittest.TestCase):
    """Exercise the real state machine without touching Docker or GitHub."""

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        self.inbox, self.backups = root / "inbox", root / "backups"
        self.request = policy.parse("promote 222 1 v1.2.3 " + "a" * 40)
        self.target = self.backups / "1.2.3"
        self.state = self.inbox / "222-1"
        self.state.mkdir(parents=True)
        self.backups.mkdir()
        package = self.inbox / ("1.2.3-" + "a" * 40)
        package.mkdir()
        (package / "release.json").write_text(json.dumps({"version": "1.2.3"}))
        for name in ("literal.bin", "plan.json", "source.tar.gz"):
            (package / name).touch()
        hashes = {f.name: assemble.digest(f) for f in package.iterdir()}
        (package / "ready.json").write_text(json.dumps(
            {"base": "1.2.2", "files": hashes, "sha": "a" * 40}))
        self.events = []
        for name, value in (("INBOX", self.inbox), ("BACKUPS", self.backups)):
            self.enterContext(patch.object(deploy, name, value))
        self.live = self.enterContext(patch.object(deploy, "running", return_value="1.2.2"))
        self.check = self.enterContext(patch.object(deploy, "authorize"))
        self.check.side_effect = lambda request: self.events.append("approval")
        disk = self.enterContext(patch("shutil.disk_usage"))
        disk.return_value.free = 50 * 1024 ** 3
        self.runner = self.enterContext(patch("subprocess.run"))
        self.runner.side_effect = self.step

    def step(self, command, **kw):
        self.assertTrue(kw["check"])
        self.assertEqual(kw["cwd"], self.target)
        self.assertEqual(kw["env"]["VERSION"], "1.2.3")
        self.events.append(Path(command[1]).name if command[0] in ("python3", "bash") else command[0])

    def test_order_and_success_marker(self):
        deploy.promote(self.request, self.state)
        self.assertEqual(self.events, ["approval", "sha256sum", "assemble.py", "stage.sh", "docker",
                                       "rehearse.sh", "approval", "cutover.sh", "postchecks.sh"])
        self.assertEqual((self.target / "verified").read_text().strip(), self.request[3])

    def test_cancelled_during_rehearsal(self):
        self.check.side_effect = [None, ValueError("cancelled")]
        with self.assertRaisesRegex(ValueError, "cancelled"):
            deploy.promote(self.request, self.state)
        self.assertIn("rehearse.sh", self.events)
        self.assertNotIn("cutover.sh", self.events)
        self.assertFalse((self.target / "switch-started").exists())

    def test_failed_rehearsal_never_switches(self):
        def fail(command, **kw):
            self.step(command, **kw)
            if self.events[-1] == "rehearse.sh":
                raise RuntimeError("rehearsal failed")
        self.runner.side_effect = fail
        with self.assertRaisesRegex(RuntimeError, "rehearsal failed"):
            deploy.promote(self.request, self.state)
        self.assertFalse((self.target / "verified").exists())
        self.assertFalse((self.target / "switch-started").exists())

    def test_failed_live_checks_do_not_mark_verified(self):
        def fail(command, **kw):
            self.step(command, **kw)
            if self.events[-1] == "postchecks.sh":
                raise RuntimeError("live checks failed")
        self.runner.side_effect = fail
        with self.assertRaisesRegex(RuntimeError, "live checks failed"):
            deploy.promote(self.request, self.state)
        self.assertTrue((self.target / "switch-started").exists())
        self.assertFalse((self.target / "verified").exists())
        with self.assertRaisesRegex(ValueError, "Inspect prior deployment"):
            deploy.promote(self.request, self.state)
        self.assertEqual(self.events.count("cutover.sh"), 1)

    def test_conflicting_live_release_blocks_switch(self):
        self.live.side_effect = ["1.2.2", "1.3.0"]
        with self.assertRaisesRegex(ValueError, "Live version changed"):
            deploy.promote(self.request, self.state)
        self.assertNotIn("cutover.sh", self.events)

    def test_retry_of_live_checks_cannot_repeat_migration(self):
        self.target.mkdir()
        (self.target / "production-ok").touch()
        (self.target / "automation-sha").write_text(self.request[3])
        self.live.return_value = "1.2.3"
        code = deploy.trigger("promote 222 2 v1.2.3 " + self.request[3])
        self.assertEqual(code, 0)
        self.assertEqual(self.events, ["approval", "postchecks.sh"])

    def test_downgrade_is_rejected(self):
        self.live.return_value = "1.2.10"
        with self.assertRaisesRegex(ValueError, "downgrade"):
            deploy.promote(self.request, self.state)
        self.runner.assert_not_called()


class Transport(unittest.TestCase):
    def archive(self, path, value):
        with tarfile.open(path, "w") as archive:
            for name, content in [("blobs/sha256/first", b"A" * 8192), ("new", value)]:
                info = tarfile.TarInfo(name)
                info.size = len(content)
                archive.addfile(info, io.BytesIO(content))

    def test_exact_archive_and_corruption(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            old, new = root / "old.tar", root / "new.tar"
            self.archive(old, b"old")
            self.archive(new, b"new")
            assemble.prepare(new, old, root)
            self.assertLess((root / "literal.bin").stat().st_size, new.stat().st_size)
            assemble.assemble(root, old)
            self.assertEqual(assemble.digest(root / "verified-images.tar"), assemble.digest(new))
            (root / "literal.bin").write_bytes(b"bad")
            with self.assertRaises(EOFError):
                assemble.assemble(root, old)

    def test_source_must_match_tag(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d, "source.tar.gz")
            self.archive(path, b"test\r\n")
            for value in [b"test\n", b"wrong"]:
                buf = io.BytesIO()
                with zipfile.ZipFile(buf, "w") as archive:
                    archive.writestr("blobs/sha256/first", b"A" * 8192)
                    archive.writestr("new", value)
                if value == b"wrong":
                    with self.assertRaises(ValueError):
                        laptop.check_source(path, buf.getvalue())
                else:
                    laptop.check_source(path, buf.getvalue())

    def test_modified_package_is_refused(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d)
            (p / "release.json").write_text(json.dumps({"version": "1.0.0"}))
            for name in ("literal.bin", "plan.json", "source.tar.gz"):
                (p / name).touch()
            files = {f.name: assemble.digest(f) for f in p.iterdir()}
            (p / "ready.json").write_text(json.dumps({"sha": "1"*40, "files": files}))
            args = ("123", 1, "1.0.0", "1"*40)
            deploy.verify_metadata(p, args)
            (p / "literal.bin").write_bytes(b"changed")
            with self.assertRaises(ValueError):
                deploy.verify_metadata(p, args)


if __name__ == "__main__":
    unittest.main()
