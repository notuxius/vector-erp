# Vector ERP production releases

The current GitHub Actions workflow runs the offline and ERPNext suites on tag pushes and again on a published release. Only the published release can deploy. A draft, prerelease, ordinary branch push, pull request or manual workflow run cannot start a production change.

## Release process

1. Check the locally verified version with `python scripts/local_release.py --candidate`. The laptop demo and Docker Desktop need to be running. The version in the candidate must match the stable Git tag without the leading `v`. Build a new local candidate if the release inputs change.
2. Publish the matching stable GitHub release from a commit on `master`, using a tag such as `v0.5.17`. The background laptop helper sees the tag, verifies the exported sources against the tag and stages the exact tested images. It transfers only changed image data when the prior archive is available. Staging does not change running containers.
3. Open the [release workflow](https://github.com/notuxius/vector-erp/actions/workflows/release.yml). Check the release tag and commit in the run summary. When both suites pass, choose **Review deployments**, select **contabo-production**, and choose **Approve and deploy**. Only `notuxius` can approve. The owner can approve a run they initiated. Administrator bypass is disabled.
4. Wait for **Deploy and verify**. A green test job alone does not establish that production was updated. The job checks public HTTPS after the server verifies the application. The separate Telegram Worker has its own release process.

The laptop helper starts at Windows sign-in. Leave the laptop online through staging. Check `.artifacts/local-release/stage.log` and the per-version `staged-*.json` receipts. After staging, deployment can finish with the laptop offline. If the package is late, the approved job waits for it within the job timeout. If a package is absent or incorrect, no switch takes place.

## Enforcement and recovery

- The two test workflows are reusable. The release job depends on both. Missing private test input or skipped Python or Node tests fail tagged runs. Untagged runs explicitly report the unavailable private site check. Manual runs exercise the test path without requesting approval.
- The production job uses an environment-scoped SSH credential with a pinned host key. There is no checkout of release code in that job. The dedicated account can only submit the constrained promotion request. No shell, port forwarding, general Docker access or unrestricted sudo is granted.
- The installed server policy verifies the exact workflow, active run and attempt, latest published stable release, commit, successful jobs, and the owner's recorded environment approval through GitHub's API. It repeats those checks after rehearsal, immediately before the live switch. Jobs serialize on both GitHub and Contabo. A detached server process keeps a switch in progress from being interrupted by a lost SSH session.
- Contabo verifies the package digest, detects conflicting server edits, backs up the old images, site, configuration and persistent ledgers, then rehearses migration and rollback-only tests on a restored copy with disposable, isolated database and cache services. It drains workers, checks for active requests, takes another backup, migrates under maintenance, and verifies business record identifiers, assigned roles, translations, ledger entries, alert thresholds and the existing delivery receipt. Live Telegram tests remain disabled.
- Post-deployment checks cover image digests, services, workers, Flow, administrator login, the dashboard, version, reports, realtime origin checks, guest restrictions, public assets and HTTPS. No site credentials, private files, production database or application logs are sent to GitHub.
- Check the private server status under `/var/lib/vector-releases/RUN-ATTEMPT/` and `/var/backups/vector-erp/VERSION/automation.log` for details. Before maintenance, failures leave the live site unchanged. During draining or image replacement the recovery handler attempts to restart the old services. After migration starts, a failure requires operator inspection of the database and backups before retrying. An automatic restore could overwrite new transactions. The workflow refuses to downgrade or blindly repeat a started switch.

## Email sign-in and proxy checks

Set `ADMIN_LOGIN_EMAIL` in the private server `.env` to an unused address. The private HTTP check must sign in with that setting when enabled and still check that the authenticated session belongs to `Administrator`. Leave the existing password unchanged. To restore the default login, clear the setting and recreate the backend. Test that signing in with the email works and the old login is rejected.

For the Frappe 16.67 upgrade, install the matching `read-only.py` before the first deployment. The new frontend rejects mismatched origins with HTTP 403 at the handshake. Keep the frontend bound to loopback and set `TRUST_UPSTREAM_FORWARDED_PROTO=on` only behind the trusted HTTPS proxy. Check an authenticated Socket.IO connection on the public site after deployment.

## Installed components

The Windows helper is installed with `ops/contabo/install-laptop.ps1 -Project "PATH_TO_CONFIGURED_DEMO"`. It uses the existing local release watcher, Git and the laptop's existing SSH host alias. Code is installed under the current user's local application data folder in `Vector ERP/Release`. Its Startup shortcut is **Vector ERP stage release**. Installing an update while the helper is running takes effect at the next sign-in.

On Contabo the trusted tools in `/usr/local/lib/vector-deploy` are root-owned and installed separately from application source. The server retains its private authenticated HTTP check. The forced SSH command invokes only the no-argument `deploy.py` entry point. The root worker receives only validated numeric run and attempt identifiers, version and commit. Review and install changes to these tools separately. The GitHub environment stores only the restricted release key, host and pinned host key. Do not use an administrator's SSH key.

To test the setup without a production change, run `python -m unittest discover -s ops/contabo -v`, then `python ops/contabo/laptop.py --project "PATH_TO_CONFIGURED_DEMO" --verify-only` and manually dispatch **Release checks and Contabo deployment** on `master`. The deployment job must be skipped.
