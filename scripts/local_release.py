"""Deploy changed ERP sources to the running Windows demo. Never contacts the VPS."""
import hashlib
import json
import msvcrt
import os
from pathlib import Path
import re
import subprocess as sp
import sys
import tarfile
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
STATE = ROOT / ".artifacts/local-release"
READY = STATE / "ready.json"
DOCKER = ["docker", "--host", "npipe:////./pipe/dockerDesktopLinuxEngine"]
COMPOSE = DOCKER + ["compose", "-p", "vector-erp", "--env-file", ".env", "-f", "compose.yaml"]
BRIDGE = ["-f", "compose.ai-telegram.yaml"]
INPUTS = [".dockerignore", "compose.yaml", "compose.ai-telegram.yaml", "infra",
          "apps/warehouse_core", "services/ai_gateway", "services/telegram_ai_bridge",
          "services/telegram_worker", "services/telegram_bot/content.json", "scripts/local_release.py",
          "scripts/test_commerce_inputs.py", "scripts/check_automation_ui.cjs",
          "scripts/check_new_page_translations.cjs", "scripts/check_local.py", "scripts/local_demo.cjs"]
ERP = ["backend", "frontend", "websocket", "scheduler", "queue-long", "queue-short"]
IMAGES = ["vector-erp", "vector-erp-ai-gateway", "vector-erp-telegram-ai-bridge"]


def output(args):
    return sp.check_output(args, cwd=ROOT).decode("utf-8").strip()


def sources():
    paths = sp.check_output(["git", "ls-files", "-co", "--exclude-standard", "-z", "--", *INPUTS],
                            cwd=ROOT, creationflags=sp.CREATE_NO_WINDOW)
    return [os.fsdecode(p) for p in sorted(set(paths.split(b"\0")) - {b""}) if (ROOT / os.fsdecode(p)).is_file()]


def fingerprint():
    digest = hashlib.sha256()
    for name in sources():
        digest.update(os.fsencode(name) + b"\0" + hashlib.sha256((ROOT / name).read_bytes()).digest())
    return digest.hexdigest()


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def local_guard():
    status = json.loads(output(COMPOSE + ["exec", "-T", "ai-gateway", "python", "-c",
        "import urllib.request; print(urllib.request.urlopen('http://127.0.0.1:8091/status',timeout=5).read().decode())"]))
    alerts = status["notifications"]
    require((not status["enabled"] or status.get("flow_enabled")) and status["allowance_usd"] > 0
            and status["cutoff_percent"] == 95
            and status["alert_thresholds"] == alerts["thresholds"] == [75, 95]
            and alerts["enabled"] and alerts["configured"] and not alerts["tests_enabled"]
            and alerts["delivered"] > 0 and not alerts["worker_error"], "Local spending guard failed acceptance")


def deploy(source, version):
    def run(args, env=None):
        sp.run(args, cwd=ROOT, check=True, env=env)

    bench = COMPOSE + ["exec", "-T", "backend", "bench", "--site", "frontend"]
    running = output(COMPOSE + ["ps", "--status", "running", "--services"]).splitlines()
    require("backend" in running and "telegram-ai-bridge" not in running and "telegram-bot" not in running,
            "Expected the running local ERP without a live Telegram relay or poller")
    local_guard()
    run([sys.executable, "-m", "unittest", "discover", "-s", "services/ai_gateway"])
    run([sys.executable, "-m", "unittest", "discover", "-s", "services/telegram_ai_bridge"])
    worker = ROOT / "services/telegram_worker"
    env = os.environ.copy()
    env["PATH"] = str(ROOT / ".venv/Scripts") + os.pathsep + env["PATH"]
    sp.run(["node", "--test", *sorted((worker / "test").glob("*.test.mjs"))], cwd=worker, env=env, check=True)
    release_env = {**os.environ, "VECTOR_ERP_RELEASE": version}
    run(COMPOSE + BRIDGE + ["build", "backend", "ai-gateway", "telegram-ai-bridge"], env=release_env)
    require(fingerprint() == source, "Sources changed during build; test the next build")
    run(bench + ["backup", "--with-files"])
    run(COMPOSE + ["exec", "-T", "ai-gateway", "python", "-c",
        "import sqlite3; sqlite3.connect('file:/data/ledger.sqlite3?mode=ro', uri=True)"
        ".backup(sqlite3.connect('/data/before-local-release.sqlite3'))"])
    run(COMPOSE + ["up", "-d", "--no-build", "--pull", "never"])
    run(COMPOSE + ["wait", "create-site"])
    migration = output(COMPOSE + ["ps", "-aq", "create-site"])
    require(output(DOCKER + ["inspect", "-f", "{{.State.ExitCode}}", migration]) == "0", "Site migration failed")
    require("warehouse_core" in output(bench + ["list-apps"]), "Warehouse Core is missing")
    run(bench + ["execute", "warehouse_core.localization.verify_upgrade"])
    run(bench + ["execute", "warehouse_core.verify.run"])
    run(bench + ["execute", "warehouse_core.verify_client.run"])
    run(bench + ["execute", "warehouse_core.verify_sales_completion.run"])
    run(bench + ["execute", "warehouse_core.verify_nova_poshta.run"])
    run(bench + ["execute", "warehouse_core.verify_modules.run"])
    run(bench + ["execute", "warehouse_core.verify_field_rules.run"])
    run(bench + ["execute", "warehouse_core.verify_availability.run"])
    run(bench + ["execute", "warehouse_core.verify_automation.run"])
    run(bench + ["execute", "warehouse_core.verify_production_issues.run"])
    run(bench + ["execute", "warehouse_core.verify_completion_estimate.run"])
    run(bench + ["execute", "warehouse_core.verify_customs.run"])
    run(bench + ["execute", "warehouse_core.verify_purchasing.run"])
    run(bench + ["execute", "warehouse_core.verify_purchase_mail.run"])
    run(bench + ["execute", "warehouse_core.verify_packing.run"])
    run(bench + ["execute", "warehouse_core.verify_cod_reconciliation.run"])
    run(bench + ["execute", "warehouse_core.verify_returns.run"])
    run(bench + ["execute", "warehouse_core.verify_loyalty.run"])
    run([sys.executable, "scripts/test_commerce_inputs.py"])
    bundled_node = Path.home() / ".cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules"
    browser_env = {**release_env, "NODE_PATH": str(bundled_node)}
    # The existing full-ERP checks exercise optional pages. Restore the exact
    # original preference, including an account that never chose any modules.
    original = json.loads(output(bench + ["execute", "warehouse_core.verify_modules.snapshot"]))["value"]
    try:
        run(["node", "apps/warehouse_core/tests/check_modules_ui.cjs"], env=browser_env)
        run(bench + ["execute", "warehouse_core.verify_modules.enable_all"])
        run([sys.executable, "scripts/check_local.py"], env=release_env)
        run(["node", "scripts/check_automation_ui.cjs"], env=browser_env)
        run(["node", "scripts/check_new_page_translations.cjs"], env=browser_env)
        for check in sorted((ROOT / "apps/warehouse_core/tests").glob("check_*.cjs")):
            if check.name != "check_modules_ui.cjs":
                run(["node", check], env=browser_env)
    finally:
        run(bench + ["execute", "frappe.defaults.set_user_default", "--args",
                     repr(["vector_erp_modules", original, "Administrator"])])
    local_guard()
    images = {name: platform_digest(name + ":0.1.0") for name in IMAGES}
    check_running(images)
    require(fingerprint() == source, "Sources changed during verification; test the next build")
    for name, digest in images.items():
        tag = tested_tag(name, version)
        run(DOCKER + ["tag", name + ":0.1.0", tag])
        require(platform_digest(tag) == digest, "Image changed while tagging")
    record = {"version": version, "source": source, "images": images}
    READY.with_suffix(".tmp").write_text(json.dumps(record, indent=2), encoding="utf-8")
    READY.with_suffix(".tmp").replace(READY)
    print("Ready for local testing:", release_id(record), flush=True)


def platform_digest(tag):
    # Build attestations can change the index ID without changing the running Linux image.
    return output(DOCKER + ["image", "inspect", "--platform", "linux/amd64", "-f", "{{.Id}}", tag])


def check_running(images):
    configured = output(COMPOSE + ["config", "--services"]).splitlines()
    erp = ERP + (["flow-server"] if "flow-server" in configured else [])
    services = erp + ["ai-gateway"]
    rows = output(DOCKER + ["inspect", "-f", "{{.ImageManifestDescriptor.Digest}} {{.State.Running}}",
                            *(f"vector-erp-{service}-1" for service in services)]).splitlines()
    expected = [images[IMAGES[0]] + " true"] * len(erp) + [images[IMAGES[1]] + " true"]
    require(rows == expected, "Running containers do not match the tested local release")
    if "flow-server" in configured:
        flow_status = output(COMPOSE + ["exec", "-T", "backend", "bench", "flow-server", "status"])
        require(flow_status.startswith("flow server running on "), "The local Flow server is not reachable from Desk")


def tested_tag(name, version):
    return name + ":tested-" + version


def release_id(record):
    version = record.get("version", "")
    require(re.fullmatch(r"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)", version),
            "No semantic release version; run python scripts/local_release.py")
    return version


def reserve_version(requested=None):
    # Persist before building so a failed deployment never reuses an image tag.
    counter = STATE / "version.json"
    previous = json.loads(counter.read_text()) if counter.exists() else {"version": "0.1.0"}
    major, minor, patch = map(int, release_id(previous).split("."))
    version = release_id({"version": requested}) if requested is not None else f"{major}.{minor}.{patch + 1}"
    require(tuple(map(int, version.split("."))) > (major, minor, patch),
            "Release version must be newer than the last reserved version")
    counter.with_suffix(".tmp").write_text(json.dumps({"version": version}), encoding="utf-8")
    counter.with_suffix(".tmp").replace(counter)
    return version


def pack(approved):
    record = json.loads(READY.read_text())
    require(approved == release_id(record) and record["source"] == fingerprint(),
            "This is not the approved local release")
    check_running(record["images"])
    tags = []
    for name, digest in record["images"].items():
        tag = tested_tag(name, release_id(record))
        require(platform_digest(tag) == digest, "Tested image changed")
        tags.append(tag)
    folder = STATE / approved
    if not folder.exists():
        with tempfile.TemporaryDirectory(dir=STATE) as temp:
            bundle = Path(temp) / approved
            bundle.mkdir()
            with tarfile.open(bundle / "source.tar.gz", "w:gz") as archive:
                for name in sources():
                    archive.add(ROOT / name, arcname=name, recursive=False)
            sp.run(DOCKER + ["image", "save", "--platform", "linux/amd64", "-o", str(bundle / "images.tar"), *tags], check=True)
            require(record["source"] == fingerprint() and record == json.loads(READY.read_text()), "Release changed during export")
            (bundle / "release.json").write_text(json.dumps(record, indent=2), encoding="utf-8")
            bundle.rename(folder)
    require(json.loads((folder / "release.json").read_text()) == record, "Unexpected existing release bundle")
    print("Local promotion bundle:", folder)


def once(requested=None):
    with (STATE / "deploy.lock").open("a+b") as lock:
        lock.seek(0)
        deadline = time.monotonic() + 900
        while True:
            try:
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
                break
            except PermissionError:
                require(time.monotonic() < deadline, "Another local deployment is still running")
                time.sleep(2)
        source = fingerprint()
        if READY.exists():
            record = json.loads(READY.read_text())
            if record["source"] == source and record.get("version") and requested in (None, record["version"]):
                try:
                    check_running(record["images"])
                except (RuntimeError, sp.CalledProcessError):
                    pass  # Reconcile a local stack that was replaced outside the watcher.
                else:
                    print("Already deployed:", release_id(record))
                    return
        version = reserve_version(requested)
        READY.unlink(missing_ok=True)
        deploy(source, version)


def watch():
    previous = failed = None
    while True:
        try:
            source = fingerprint()
            ready = json.loads(READY.read_text())["source"] if READY.exists() else None
            if source == previous and source not in (ready, failed):
                # A stopped Docker Desktop or sandbox stays stopped; retry after it starts.
                live = sp.run(COMPOSE + ["ps", "-q", "backend"], cwd=ROOT, capture_output=True,
                              creationflags=sp.CREATE_NO_WINDOW)
                if live.returncode == 0 and live.stdout.strip():
                    with (STATE / "deploy.log").open("wb") as log:
                        result = sp.run([sys.executable.replace("pythonw.exe", "python.exe"), "-u", __file__],
                                        cwd=ROOT, stdout=log, stderr=sp.STDOUT,
                                        creationflags=sp.CREATE_NO_WINDOW)
                    failed = source if result.returncode else None
            if previous != source:
                failed = None
            previous = source
        except (OSError, ValueError, sp.SubprocessError) as error:
            (STATE / "watch-error.txt").write_text(str(error), encoding="utf-8")
        time.sleep(20)


if __name__ == "__main__":
    os.chdir(ROOT)
    STATE.mkdir(parents=True, exist_ok=True)
    if sys.argv[1:] == ["--watch"]:
        with (STATE / "watch.lock").open("a+b") as lock:
            lock.seek(0)
            try:
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
            except OSError:
                raise SystemExit("Local watcher is already running")
            watch()
    elif sys.argv[1:] == ["--candidate"]:
        if not READY.exists():
            raise SystemExit("No verified local release yet. Check .artifacts/local-release/deploy.log.")
        record = json.loads(READY.read_text())
        require(record["source"] == fingerprint(), "Local changes have not passed verification")
        check_running(record["images"])
        print(release_id(record))
    elif len(sys.argv) == 3 and sys.argv[1] == "--pack":
        pack(sys.argv[2])
    elif len(sys.argv) == 3 and sys.argv[1] == "--version":
        once(sys.argv[2])
    elif not sys.argv[1:]:
        once()
    else:
        raise SystemExit("usage: local_release.py [--watch | --candidate | --version RELEASE_ID | --pack RELEASE_ID]")
