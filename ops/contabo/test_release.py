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
