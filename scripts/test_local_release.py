import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import local_release as release


class LocalReleaseTests(unittest.TestCase):
    def test_only_deployable_changes_trigger_a_build(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(release, "ROOT", Path(tmp)):
            root = release.ROOT
            subprocess.run(["git", "init", "-q"], cwd=root, check=True)
            app = root / "apps/warehouse_core"
            app.mkdir(parents=True)
            source = app / "sample.py"
            source.write_text("v1")
            subprocess.run(["git", "add", "."], cwd=root, check=True)
            before = release.fingerprint()
            (root / ".gitignore").write_text("*.pyc\n")
            (app / "sample.pyc").write_bytes(b"cache")
            (root / "README.md").write_text("docs")
            self.assertEqual(before, release.fingerprint())
            scripts = root / "scripts"
            scripts.mkdir()
            release_script = scripts / "local_release.py"
            release_script.write_text("release update")
            self.assertNotEqual(before, release.fingerprint())
            release_script.unlink()
            new = app / "new.py"
            new.touch()
            self.assertNotEqual(before, release.fingerprint())
            new.unlink()
            source.write_text("v2")
            self.assertNotEqual(before, release.fingerprint())
            source.unlink()
            self.assertNotEqual(before, release.fingerprint())

    def test_pack_refuses_changed_sources_or_another_release_before_export(self):
        record = {"version": "0.1.1", "source": "accepted", "images": {}}
        with tempfile.TemporaryDirectory() as tmp, patch.object(release, "READY", Path(tmp) / "ready.json"):
            release.READY.write_text(json.dumps(record))
            for approved, current in [(release.release_id(record), "edited"), ("other", "accepted")]:
                with patch.object(release, "fingerprint", return_value=current), self.assertRaises(RuntimeError):
                    release.pack(approved)

    def test_pack_checks_digest_of_semantic_image_tag(self):
        record = {"version": "0.1.1", "source": "accepted", "images": {"vector-erp": "sha256:tested"}}
        with tempfile.TemporaryDirectory() as tmp, patch.object(release, "READY", Path(tmp) / "ready.json"), \
                patch.object(release, "fingerprint", return_value="accepted"), \
                patch.object(release, "check_running"), \
                patch.object(release, "platform_digest", return_value="sha256:changed") as digest:
            release.READY.write_text(json.dumps(record))
            with self.assertRaisesRegex(RuntimeError, "Tested image changed"):
                release.pack("0.1.1")
            digest.assert_called_once_with("vector-erp:tested-0.1.1")

    def test_semantic_versions_and_image_tags(self):
        self.assertEqual(release.release_id({"version": "0.1.1"}), "0.1.1")
        self.assertEqual(release.tested_tag("vector-erp", "0.1.1"), "vector-erp:tested-0.1.1")
        for value in ["abcdef0123456789", "01.2.3", "1.2", "../1.2.3"]:
            with self.assertRaises(RuntimeError):
                release.release_id({"version": value})
        with self.assertRaises(RuntimeError):
            release.release_id({"source": "legacy"})

    def test_failed_deployments_never_reuse_versions(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(release, "STATE", Path(tmp)), \
                patch.object(release, "READY", Path(tmp) / "ready.json"), \
                patch.object(release, "fingerprint", return_value="updated"), \
                patch.object(release, "deploy", side_effect=RuntimeError("build failed")) as deploy:
            for version in ["0.1.1", "0.1.2"]:
                with self.assertRaisesRegex(RuntimeError, "build failed"):
                    release.once()
                deploy.assert_called_with("updated", version)
                self.assertFalse(release.READY.exists())

    def test_unchanged_release_keeps_version_and_legacy_release_is_upgraded(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(release, "STATE", Path(tmp)), \
                patch.object(release, "READY", Path(tmp) / "ready.json"), \
                patch.object(release, "fingerprint", return_value="same"), \
                patch.object(release, "check_running"), patch.object(release, "deploy") as deploy:
            record = {"version": "0.1.1", "source": "same", "images": {}}
            release.READY.write_text(json.dumps(record))
            release.once()
            deploy.assert_not_called()
            del record["version"]
            release.READY.write_text(json.dumps(record))
            release.once()
            deploy.assert_called_once_with("same", "0.1.1")

    def test_patch_rollover_and_invalid_counter(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(release, "STATE", Path(tmp)):
            counter = release.STATE / "version.json"
            counter.write_text('{"version": "1.2.9"}')
            self.assertEqual(release.reserve_version(), "1.2.10")
            counter.write_text('{"version": "broken"}')
            with self.assertRaises(RuntimeError):
                release.reserve_version()

    def test_explicit_minor_release_replaces_ready_patch_and_advances_counter(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(release, "STATE", Path(tmp)), \
                patch.object(release, "READY", Path(tmp) / "ready.json"), \
                patch.object(release, "fingerprint", return_value="same"), patch.object(release, "deploy") as deploy:
            record = {"version": "0.1.111", "source": "same", "images": {}}
            release.READY.write_text(json.dumps(record))
            (release.STATE / "version.json").write_text(json.dumps({"version": record["version"]}))
            release.once("0.2.0")
            deploy.assert_called_once_with("same", "0.2.0")
            with self.assertRaisesRegex(RuntimeError, "must be newer"):
                release.reserve_version("0.2.0")
            self.assertEqual(release.reserve_version(), "0.2.1")


if __name__ == "__main__":
    unittest.main()
