#!/usr/bin/python3 -I
"""Restricted SSH entry point and durable, server-local promotion worker."""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import traceback

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from policy import VERSION, authorize, parse, require

BACKUPS = Path("/var/backups/vector-erp")
INBOX = Path("/var/lib/vector-releases")


def running():
    current = subprocess.check_output(
        ["docker", "exec", "vector-erp-backend-1", "printenv", "VECTOR_ERP_RELEASE"], text=True).strip()
    require(re.fullmatch(VERSION, current), "Cannot identify running version")
    return current


def version_key(version):
    return tuple(map(int, version.split(".")))


def write(path, value):
    temp = path.with_suffix(".tmp")
    temp.write_text(value + "\n")
    temp.replace(path)


def verify_metadata(bundle, request):
    meta = json.loads((bundle / "ready.json").read_text())
    release = json.loads((bundle / "release.json").read_text())
    require(meta["sha"] == request[3] and release["version"] == request[2], "Wrong laptop candidate")
    require(set(meta["files"]) == {"release.json", "source.tar.gz", "plan.json", "literal.bin"},
            "Incomplete package")
    for name, expected in meta["files"].items():
        with (bundle / name).open("rb") as f:
            require(hashlib.file_digest(f, "sha256").hexdigest() == expected, "Package mismatch")
    return meta


def promote(request, state):
    _, _, version, sha = request
    bundle = INBOX / (version + "-" + sha)
    target = BACKUPS / version
    previous = running()
    require(version_key(version) > version_key(previous), "Refusing a downgrade or repeat switch")
    authorize(request)
    meta = verify_metadata(bundle, request)
    require(meta["base"] == previous, "Restage against current image archive")
    require(shutil.disk_usage(BACKUPS).free > 12 * 1024**3, "Insufficient backup space")
    if target.exists():
        # Only retry pre-maintenance failures. Keep all evidence for recovery.
        require((target / "automation-sha").read_text().strip() == sha and
                not (target / "switch-started").exists(), "Inspect prior deployment first")
        target.rename(BACKUPS / f"{version}.preflight-{request[0]}-{request[1]}")
    target.mkdir(mode=0o700)
    write(target / "automation-sha", sha)
    for name in meta["files"]:
        shutil.copyfile(bundle / name, target / name)
    write(target / "transport.sha256", "\n".join(digest + "  " + name for name, digest in meta["files"].items()))
    env = dict(os.environ, VERSION=version, PREVIOUS=previous, TOOLS=str(HERE), PYTHONUNBUFFERED="1")
    with (target / "automation.log").open("a") as log:
        def step(label, *cmd):
            write(state / "status", label)
            subprocess.run(cmd, env=env, cwd=target, stdout=log, stderr=subprocess.STDOUT, check=True)

        step("Checking package", "sha256sum", "--check", "transport.sha256")
        step("Rebuilding verified image archive", "python3", HERE / "assemble.py")
        step("Backing up production", "bash", HERE / "stage.sh")
        step("Loading tested images", "docker", "image", "load", "-i", "verified-images.tar")
        step("Rehearsing migration and transactions on an isolated copy", "bash", HERE / "rehearse.sh")
        # Cancellation, a moved tag or a newer release must stop here.
        write(state / "status", "Rechecking approval before maintenance")
        require(running() == previous, "Live version changed")
        authorize(request)
        write(target / "switch-started", sha)
        step("Switching production and checking data integrity", "bash", HERE / "cutover.sh")
        step("Checking live login, services, reports and assets", "bash", HERE / "postchecks.sh")
    write(target / "verified", sha)


def worker(line):
    import fcntl
    request = parse(line)
    state = INBOX / (request[0] + "-" + str(request[1]))
    with (INBOX / "promotion.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        try:
            promote(request, state)
        except Exception:
            with (state / "failure.log").open("w") as log:
                traceback.print_exc(file=log)
            write(state / "status", "FAILED: " + (state / "status").read_text().strip())
            raise
        write(state / "status", "VERIFIED")


def trigger(line):
    request = parse(line)
    run, attempt, version, sha = request
    ticket = run + "-" + str(attempt)
    state = INBOX / ticket
    target = BACKUPS / version
    if not state.exists():
        if not (INBOX / (version + "-" + sha) / "ready.json").is_file():
            print("Waiting for the matching verified laptop package")
            return 75
        authorize(request)
        if (target / "production-ok").exists() and running() == version:
            # A retry of a failed health check must never repeat the database migration.
            require((target / "automation-sha").read_text().strip() == sha, "Wrong live commit")
            subprocess.run(["bash", HERE / "postchecks.sh"], cwd=target, check=True,
                           env=dict(os.environ, VERSION=version, TOOLS=str(HERE)),
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            write(target / "verified", sha)
            print("Already deployed. Live checks passed.")
            return 0
        state.mkdir(mode=0o700)
        write(state / "request", line)
        write(state / "status", "Starting promotion")
        subprocess.run(["systemd-run", "--quiet", "--collect", "--unit=vector-release-" + ticket,
                        str(HERE / "deploy.py"), "worker", line], check=True)
    require((state / "request").read_text().strip() == line, "Ticket mismatch")
    status = (state / "status").read_text().strip()
    print(status)
    if status == "VERIFIED":
        return 0
    if status.startswith("FAILED"):
        return 1
    if subprocess.run(["systemctl", "is-active", "--quiet", "vector-release-" + ticket]).returncode:
        if (state / "status").read_text().strip() == "VERIFIED":
            return 0
        print("Server worker stopped. Inspect deployment logs on Contabo.")
        return 1
    return 75


if __name__ == "__main__":
    os.umask(0o077)
    if sys.argv[1:2] == ["worker"]:
        worker(sys.argv[2])
    elif len(sys.argv) == 1:
        try:
            sys.exit(trigger(sys.stdin.readline(210).rstrip("\n")))
        except Exception as error:
            print("Promotion refused:", str(error) if isinstance(error, ValueError) else type(error).__name__)
            sys.exit(1)
    else:
        sys.exit(1)
