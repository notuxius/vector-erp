"""Stage a verified Windows demo when its matching tag appears. Never activate it."""
import argparse
import io
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time
import zipfile

from assemble import digest, prepare
from policy import REPO, VERSION, require

SSH = ["-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", "ConnectTimeout=15",
       "-o", "ServerAliveInterval=25"]
HOST = "vector-erp-vps6"
STATE = Path(".artifacts/local-release")
ORIGIN = "https://github.com/" + REPO + ".git"


def run(args, timeout=180):
    return subprocess.run(args, check=True, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.PIPE, timeout=timeout,
                          creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)).stdout


def remote(command):
    return run(["ssh", *SSH, HOST, command]).decode().strip()


def resolve(tag):
    refs = run(["git", "ls-remote", ORIGIN, tag, tag + "^{}"]).decode().splitlines()
    matches = {ref: sha for sha, ref in (item.split() for item in refs)}
    sha = matches.get(tag + "^{}", matches.get(tag))
    if sha:
        require(re.fullmatch("[a-f0-9]{40}", sha), "Invalid tag target")
    return sha


def check_source(archive, exported):
    import tarfile
    with tarfile.open(archive) as package, zipfile.ZipFile(io.BytesIO(exported)) as source:
        names = {entry.filename for entry in source.infolist() if not entry.is_dir()}
        for m in package:
            require(m.isfile() and m.name in names, "Unexpected file in promotion bundle")
            require(package.extractfile(m).read().replace(b"\r\n", b"\n") ==
                    source.read(m.name).replace(b"\r\n", b"\n"), "Local changes differ from tag: " + m.name)
            names.remove(m.name)
        require(not names, "Tagged files absent from the tested laptop package")


def stage(verify=False):
    if not (STATE / "ready.json").is_file():
        return "No verified candidate yet"
    version = json.loads((STATE / "ready.json").read_text())["version"]
    require(re.fullmatch(VERSION, version), "Invalid version")
    receipt = STATE / ("staged-" + version + ".json")
    if not verify and receipt.exists():
        return "Package handled for " + version
    tag = "refs/tags/v" + version
    sha = resolve(tag)
    if not sha:
        return "Waiting for " + tag
    current = remote("docker exec vector-erp-backend-1 printenv VECTOR_ERP_RELEASE")
    require(re.fullmatch(VERSION, current), "Unknown server version")
    if not verify and tuple(map(int, current.split("."))) >= tuple(map(int, version.split("."))):
        receipt.write_text(json.dumps({"running": current, "sha": sha}))
        return "Current or older than production: " + version
    run(["git", "fetch", "--no-recurse-submodules", "--no-tags", "--no-write-fetch-head", ORIGIN, tag])
    require(resolve(tag) == sha, "Tag moved while fetching")
    # The installed local release script defines which inputs are actually packaged.
    inputs = json.loads(run([sys.executable, "-c",
        "import scripts.local_release as x,json; print(json.dumps(x.INPUTS))"]))
    exported = run(["git", "archive", "--format=zip", sha, "--", *inputs])
    run([sys.executable, "scripts/local_release.py", "--pack", version], timeout=1200)
    folder = STATE / version
    check_source(folder / "source.tar.gz", exported)
    if verify:
        return "Verified package for v" + version + " at " + sha
    dest = folder / "transfer"
    dest.mkdir(exist_ok=True)
    previous = STATE / current / "images.tar"
    prepare(folder / "images.tar", previous, dest)
    for name in ["release.json", "source.tar.gz"]:
        shutil.copyfile(folder / name, dest / name)
    files = {name: digest(dest / name) for name in ["source.tar.gz", "release.json", "literal.bin", "plan.json"]}
    manifest = {"base": current, "sha": sha, "files": files}
    (dest / "ready.json").write_text(json.dumps(manifest))
    target = "/var/lib/vector-releases/" + version + "-" + sha
    pending = target + ".upload"
    existing = remote("test -f " + target + "/ready.json && cat " + target + "/ready.json || true")
    if existing:
        require(json.loads(existing) == manifest, "Another package already staged for this tag")
    else:
        remote("umask 077; mkdir -p " + pending)
        paths = [str(dest / name) for name in [*files, "ready.json"]]
        run(["scp", "-q", *SSH, *paths, HOST + ":" + pending + "/"], timeout=3600)
        require(resolve(tag) == sha, "Tag moved before staging")
        remote("test ! -e " + target + " && mv -T " + pending + " " + target)
    receipt.write_text(json.dumps(manifest))
    (dest / "literal.bin").unlink()
    return "Staged v" + version + " at " + sha


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--project", required=True)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--watch", action="store_true")
    mode.add_argument("--verify-only", action="store_true")
    args = parser.parse_args()
    os.chdir(args.project)
    if not args.watch:
        result = stage(args.verify_only)
        if args.verify_only and not result.startswith("Verified package for"):
            raise SystemExit(result)
        print(result)
    else:
        import msvcrt
        with (STATE / "stage.lock").open("a+b") as lock:
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
            while True:
                try:
                    result = stage()
                except subprocess.CalledProcessError as e:
                    result = f"{e.cmd[0]} failed with exit {e.returncode}. Retrying."
                except Exception as e:
                    result = str(e)[:200]
                (STATE / "stage.log").write_text(time.strftime("%Y-%m-%d %H:%M:%S ") + result + "\n", encoding="utf8")
                time.sleep(90)
