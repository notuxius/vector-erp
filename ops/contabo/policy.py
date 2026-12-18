"""Trust only the approved GitHub release run. Never accept commands, paths or URLs from it."""
import json
import re
import urllib.request

REPO = "notuxius/vector-erp"
OWNER = 2657014
ENVIRONMENT = "contabo-production"
VERSION = r"(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)"
REQUEST = re.compile(rf"promote ([1-9][0-9]{{0,15}}) ([1-9][0-9]{{0,4}}) v({VERSION}) ([0-9a-f]{{40}})")


def require(ok, message):
    if not ok:
        raise ValueError(message)


def parse(line):
    match = REQUEST.fullmatch(line)
    require(match, "Expected a release run, attempt, stable version and commit")
    run, attempt, version, sha = match.groups()
    require(len(version) <= 40, "Invalid version")
    return run, int(attempt), version, sha


def github(path):
    req = urllib.request.Request("https://api.github.com/repos/" + REPO + "/" + path,
                                 headers={"Accept": "application/vnd.github+json", "User-Agent": "vector-release"})
    with urllib.request.urlopen(req, timeout=20) as response:
        return json.load(response)


def authorize(request, get=github):
    run_id, attempt, version, sha = request
    tag = "v" + version
    prefix = "actions/runs/" + run_id
    run = get(prefix)
    require(run["path"] == ".github/workflows/release.yml" and run["event"] == "release"
            and run["head_branch"] == tag and run["head_sha"] == sha
            and run["status"] == "in_progress" and run["run_attempt"] == attempt, "Incorrect or inactive run")
    release = get("releases/latest")
    require(release["tag_name"] == tag and not release["draft"] and not release["prerelease"]
            and get("commits/" + tag)["sha"] == sha, "Superseded release or moved tag")
    require(get("compare/" + sha + "...master")["merge_base_commit"]["sha"] == sha,
            "Commit is not on master")
    approvals = get(prefix + "/approvals")
    require(any(a["state"] == "approved" and a["user"]["id"] == OWNER and
                any(e["name"] == ENVIRONMENT for e in a["environments"]) for a in approvals),
            "Owner approval missing")
    jobs = get(prefix + "/jobs?filter=latest&per_page=100")
    require(len(jobs["jobs"]) == jobs["total_count"], "Incomplete jobs")
    checks = set()
    for job in jobs["jobs"]:
        require(job["head_sha"] == sha, "Job for wrong commit")
        name = job["name"]
        if name == "Deploy and verify":
            require(job["status"] == "in_progress", "Not deploying")
        else:
            require(job["conclusion"] == "success" and all(step.get("conclusion") == "success"
                    for step in job["steps"]), "Unsuccessful or skipped job or step")
        checks.add(name)
    require({"Offline / scripts", "Offline / services", "ERPNext / demo", "Check release",
             "Deploy and verify"} <= checks, "Required release job missing")
