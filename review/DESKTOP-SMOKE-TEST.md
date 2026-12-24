# Owner-authorized desktop smoke test — merge gate

**Not executed.** Choose either a disposable machine or explicitly authorize temporary trusted-worker execution in your normal Orca profile. The agent has not installed or enabled this plugin there. This is a temporary development load, not a permanent install. It still grants real user-account machine access and reads that profile's projects, sessions, bot items and paired environments.

Reviewed application source: `Quevedin77/orca-turbo-wall`, commit **d969831c25ca8446996e05a29b1118a063899b55**. Orca 1.4.320 was used for automated checks; manifest minimum is 1.4.259. Desktop integration and older-host compatibility are not yet established.

## Prepare a separate checkout

Run in a new terminal, outside any existing clone:

```sh
git clone https://github.com/Quevedin77/orca-turbo-wall.git pit-wall-desktop-smoke
cd pit-wall-desktop-smoke
git checkout --detach d969831c25ca8446996e05a29b1118a063899b55
python3 - <<'PY'
import json
from pathlib import Path
p = Path('orca-plugin.json')
m = json.loads(p.read_text())
m['id'] = 'pit-wall-smoke'
m['name'] = 'Pit Wall Smoke Test'
p.write_text(json.dumps(m, indent=2) + '\n')
PY
orca plugin validate . --json
orca plugin dev load "$PWD" --json
```

Only the test manifest identity/name changes; application code remains pinned. The distinct key **local.pit-wall-smoke** avoids replacing an existing Pit Wall instance. If that key already exists, stop and choose another distinct test identity. No npm installation/build is required for loading.

The load should return `approval_required`. Read the fingerprint and exact command supplied by Orca, then rerun that exact command with `--approve <returned-fingerprint>` only after approving this temporary test. Grants: trusted-worker (full user-account machine access), workspace:read, agent:read, workspace:write (broader than the navigation used), storage:own. If plugin system is disabled, enabling it can start other approved plugins: assess that separately rather than blindly running system on.

```sh
orca plugin open local.pit-wall-smoke --panel pit-wall --json
orca plugin logs local.pit-wall-smoke --json
```

Do not edit files or write logs/screenshots inside the development folder during the test: its watcher can reload the worker. Save evidence elsewhere. Unset any PIT_WALL_ORCA_BIN override before launching the test host; the normal CLI must be used for actual integration.

## Minimal verification

1. Wait for populated Overview. Compare a known active session, worktree PR and bot home with Orca's sidebar. Confirm no worker-disconnected error and no unexplained empty dashboard. A paired server that cannot be read must show a warning, not silently vanish as healthy data.
2. Click a local session: the correct terminal opens. Click a headless session: its worktree opens. Only a successful click on an idle/done row should mark it seen. Permission/question rows remain actionable.
3. Click a Worktrees row and a PRs-tab row: the correct workspace opens. Activate a session's separate PR button: the displayed destination is correct and Orca's browser approval flow is respected.
4. Click a BOT row: its actual home and selected chat open. Repeat after leaving the panel idle and returning, to exercise worker restart. Capture plugin logs if a request fails.
5. Tab to a session or PR button. Wait at least 6 seconds: focus stays on that control. Enter activates it once. Verify both Sessions and Overview, narrow width, and light/dark appearance.
6. If a paired remote row is available, clicking it must neither navigate nor mark it seen. For an unavailable server, verify a named warning and age for retained data. Record this as untested if no server is available; do not alter credentials/connectivity just to simulate failure.
7. Refresh/return several times, inspect `orca plugin logs local.pit-wall-smoke --json`, and record actual results with Orca version and source SHA. Screenshots may contain private titles/messages: redact before sharing publicly.

## Stop and rollback

```sh
orca plugin dev unload "$PWD" --json
```

Confirm the test development folder/key is gone from Settings → Plugins. Close the test panel. This removes its development registration; it does not revert focus changes or necessarily erase plugin-owned seen storage. Remove only the distinct test plugin's storage via supported UI if desired; do not delete broad profile directories. Existing plugins were not replaced. Do not uninstall a different Pit Wall key. Leave the separate checkout for evidence or delete that checkout after unloading.

If loading fails, collect logs outside the watched folder and unload; do not repeatedly approve different fingerprints without understanding what changed. Send pass/fail results back before merging. Permanent installation is a separate choice after the gate passes: `orca plugin install Quevedin77/orca-turbo-wall --ref <verified-merge-SHA> --json`, review and approve its exact returned fingerprint, then `orca plugin open quevedin77.pit-wall --panel pit-wall --json` (confirm the returned key). Do not use an unqualified install while this PR is unmerged: version-tag selection may choose the older upstream release.
