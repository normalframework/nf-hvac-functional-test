# Put the twin viewer on an edge device that runs Normal Framework

[Lesson 10](README.md) | [Twin viewer](https://github.com/bbartling/open-building-twin/blob/main/energyplus-twin/viewer/README.md) | [Operating the twin service](https://github.com/bbartling/open-building-twin/blob/main/energyplus-twin/OPERATIONS.md)

**Nothing has been deployed with this runbook.** It was written from the code and rehearsed on one computer against a disposable test double on `127.0.0.1`. No device, no Normal Framework server and no BACnet network was contacted.

Only the static app `energyplus-twin` (viewer and `eplus-twin` hook) goes to the device. EnergyPlus and the twin server stay on their own host and do not depend on Normal Framework. Commands below run on your PC, in `demystifying-modelica-boptest-cdl/labs/tutorial10`, unless they say "on the device". Replace `<edge-host>`, `<twin-host>` and `<kept>`.

## What the rehearsal proves, and what it does not

~~~bash
cd ../../../energyplus-twin/viewer && npm run build && cd -     # the rehearsal does not run npm itself
python rehearse_deploy.py rehearse
~~~

It proves, for `deploy_nf.py` as it is in this checkout:

- The package holds no token, private key, private address or path of the build computer that the scan knows, and packaging twice gives the same bytes. The one address let through is the made-up hint `192.168.1.50` in the viewer and the hook.
- An install beside another app leaves that app unchanged. Every file arrives with the right SHA-256, and the page and what it names are served.
- A file damaged on the server at the same size is found and sent again. One that stays damaged stops the deploy.
- After an install that stopped halfway, the next usual install removes the stale files of the app and no others.
- The package leaves out `embed/`, the viewer as a library for other pages, and no packaged page file names it.
- After a lost connection, a full disk or a damaged file, the retained earlier package restores files, file list and hooks byte for byte. A wrong token changes nothing.
- A second install of the same package changes no file. It still stops the hook's simulation and restarts the app.

It does **not** prove anything about Normal Framework. The test double answers only the calls that `deploy_nf.py` makes, as that script expects them. It does not run the hook, draw the page, use the device's memory or disk, or enforce real permissions.

Limits of the deployer:

- It can not read hooks back, so it does not compare them. It trusts its own list for them.
- If Normal Framework does not hand out a page file (HTTP 403, 405 or 501 on reading it), only its size is compared. The deployer says so, and lists the files in `checked_by_size_only`. Then a damaged file of the right size passes.
- It writes files in place, one by one. An install that stops halfway leaves a mix of two versions. Roll back, or finish the install; do not leave it.
- If your own page loads `embed/house-viewer.js` from this app, it will no longer be there.

## The short way

[`edge_release.py`](edge_release.py) does the steps below and refuses when one is missing. It sends the reviewed folder byte for byte and refuses a package whose edge hook could switch a real output. On an existing app the deployer requests a simulator session stop before uploading. The stop can publish virtual point samples, including a final sample from an active simulator. It does not issue a physical relay command. A stop without confirmed success prevents package uploads. Obtain explicit approval for this stop and its virtual point effects.

| Step | Command | Writes to the device |
| --- | --- | --- |
| Look | `python edge_release.py look --out <kept>/before --package <kept>/<old-version>` | no |
| Preflight | `python rehearse_deploy.py preflight facts.json` | no |
| Approve | a person writes `approval.json`, see below | no |
| Install | `python edge_release.py install --package <kept>/<new-version> --before <kept>/before --facts facts.json --approval approval.json --memory-command "..."` | yes |
| Check | `python edge_release.py check --package <kept>/<new-version> --before <kept>/before` | no |
| Go back | `python edge_release.py back --package <kept>/<old-version> --before <kept>/before --replaces <kept>/<new-version> --approval approval.json` | yes |

~~~json
{"by": "<name>", "device": "http://<edge-host>:8090", "package": "<what edge_release.py number --package <kept>/<new-version> prints>", "physical_outputs": false, "session_stop": true, "valid_until": "<date and time with zone>"}
~~~

Build the new package with the settings that the device has now, or add `"settings_change": true`. The look holds for one hour. The check compares every page file by content, the other apps with the look, and the settings of the edge service. It can not read hook files back.

The approval hash includes `app.json`. Install reopens the retained folder and compares its files with the original installed inventory for this device. Go back requires the same approval for the replacement package and verifies the original folder again. The new package must have both intended hooks and the output gate switched off. A retained legacy package may contain only the approved viewer hook. An incomplete or changed replacement inventory is refused by this command. If an upload was interrupted, preserve both folders and the device inventory for an operator-led recovery. Do not bypass the identity checks.

The twin server keeps its models and runs on its own computer. This procedure does not touch them; back them up as in [OPERATIONS.md](https://github.com/bbartling/open-building-twin/blob/main/energyplus-twin/OPERATIONS.md) when that server changes too.

## Approvals before you start

Get each in writing from the person who owns it:

| Approval | From |
| --- | --- |
| Add or change one app on this device, and restart that app | device or site owner |
| A token for the Normal Framework API, set only in your shell (`NF_TOKEN`, or `NF_USER` and `NF_PASS`) | Normal Framework administrator |
| Traffic from the device and from browsers to the twin server, and its origin in `TWIN_CORS` | network owner and twin server operator |
| A time window, and who decides to roll back | building operator |

This procedure commands no equipment. Do not give `--heat-relay` or `--cool-relay`, and do not press **Arm relays**. A redeploy keeps the saved settings, so read `twin_config.json` first: if it names relay points, stop and ask.

When the twin server changes too, first run the [paired rehearsal](https://github.com/bbartling/open-building-twin/blob/main/energyplus-twin/OPERATIONS.md#upgrade-from-020-together-with-the-page-on-an-edge-device).

## Preflight

Collect these on the device. Write them into `facts.json` on your PC. Leave a value `null` when you could not read it: an unknown fact stops the install.

| Fact | On the device |
| --- | --- |
| `architecture` | `uname -m` |
| `disk_free_mb` | `df -Pm <folder where Normal Framework keeps its data>` |
| `mem_available_mb`, `swap_total_mb`, `swap_used_mb` | `free -m` (the column **available**, and the swap row) |
| `raspberry_pi`, `throttled` | `cat /proc/device-tree/model`, `vcgencmd get_throttled` |
| `temperature_c` | `vcgencmd measure_temp` |
| `clock_synchronised` | `timedatectl show -p NTPSynchronized` |
| `listening` | `sudo ss -ltnp`. Write `normalframework` for port 8090 only after you have seen that the process or container is Normal Framework |
| `twin` | `curl http://<twin-host>:5010/health`, from the device |
| `app` | see [Backup](#backup) |

~~~json
{
  "architecture": null,
  "disk_free_mb": null,
  "mem_available_mb": null,
  "swap_total_mb": null,
  "swap_used_mb": null,
  "raspberry_pi": null,
  "throttled": null,
  "temperature_c": null,
  "clock_synchronised": null,
  "app": {"installed": null, "version": null, "backup_version": null},
  "listening": {"8090": null},
  "twin": {"reachable": null, "ok": null, "version": null},
  "expected_twin_version": null
}
~~~

~~~bash
python rehearse_deploy.py preflight facts.json
~~~

`expected_twin_version` is the `version` of the twin server release that you mean to use.

| Check | Warn | Stop |
| --- | --- | --- |
| Architecture | 32-bit ARM | anything that is not ARM or x86-64 |
| Free disk | below 500 MB | below 200 MB |
| Available memory | below 180 MB | below 120 MB |
| Swap | none, or more than half used | more than 90 % used |
| Raspberry Pi `get_throttled` | a flag since boot (bits 16 to 19) | a flag now (bits 0 to 3), or a bit not listed here |
| Temperature | 70 °C | 80 °C |
| Clock | | not synchronised |
| Application | | installed without a backup of exactly that version |
| Port 8090 | | nothing, or another program |
| Twin server | | not reachable, not healthy, or another version |

The throttle bits, from the [Raspberry Pi documentation](https://www.raspberrypi.com/documentation/computers/os.html): 0 undervoltage, 1 ARM frequency capped, 2 throttled, 3 soft temperature limit; bits 16 to 19 say that the same has happened since boot. The firmware [throttles from 80 °C](https://www.raspberrypi.com/documentation/computers/raspberry-pi.html). The other limits are choices for a small device, not vendor figures. The memory figures come from one [1 GB bench](README.md#split-host-architecture-at-a-glance).

## Backup

A backup is **the package folder of the installed version, kept on your PC**. The deployer builds `results/nf_app` anew each time and keeps the one before as `results/nf_app.before-001` and so on (tests and the BOPTEST teaching package use other folders), so copy it to `<kept>/<version>` after every install.

1. Fetch the list of the installed version (skip this when the app is not installed). `NF_AUTH` holds the header for a token as well as for a user and a password, and is used again after the install:

   ~~~bash
   export NF_AUTH="$(python -c "import base64,os; e=os.environ; print('Bearer '+e['NF_TOKEN'] if e.get('NF_TOKEN') else 'Basic '+base64.b64encode((e['NF_USER']+':'+e['NF_PASS']).encode()).decode())")"
   curl -fsS -H "Authorization: $NF_AUTH" -o live.json http://<edge-host>:8090/api/v1/apps/static/energyplus-twin/deployed_files.json
   python -c "import json,pathlib,sys,rehearse_deploy as r; print(json.loads(pathlib.Path(sys.argv[1]).read_bytes()) == r.hashes(pathlib.Path(sys.argv[2])))" live.json <kept>/<version>
   ~~~

2. `True` means the kept folder is that version: write the same label in `app.version` and `app.backup_version`.
3. `False`, or no kept folder: stop. Check out the commit that was installed, run `deploy_nf.py --package-only` with the same settings, and compare again. If it still differs, a person must export the app from the device first.

Also note the names of the other installed apps and that each one works.

## Install

1. Build and check the package without touching the device:

   ~~~bash
   python deploy_nf.py --package-only --twin http://<twin-host>:5010
   python rehearse_deploy.py scan results/nf_app
   python rehearse_deploy.py hashes results/nf_app
   ~~~

   With a private twin address, the scan reports `static/twin_config.json: private address`. That is your setting. Any other finding stops the install. Do not share the folder.

2. Install. `deploy_nf.py` packages again, and builds the viewer with `npm ci` when its build is older than its sources.

   ~~~bash
   NF_URL=http://<edge-host>:8090 python deploy_nf.py --twin http://<twin-host>:5010 --memory-command "ssh <edge-host> \"free -m | awk '/^Mem:/ {print \\$7}'\""
   ~~~

   The memory command runs on your PC and only reads. It is asked before the first change, at most every 5 s during the upload and after the restart. Below 120 MB, or without an answer, the install stops; then roll back.

3. Copy `results/nf_app` to `<kept>/<new-version>` at once, also when the install failed.

## Checks after the install

1. Hash check. Fetch `live.json` again and run the comparison of [Backup](#backup) against `<kept>/<new-version>`. It must print `True`. Then compare the served bytes, not only the list:

   ~~~bash
   python -c "import hashlib,os,pathlib,sys,urllib.request as u,rehearse_deploy as r
   for rel,h in r.hashes(pathlib.Path(sys.argv[2])).items():
       if rel.startswith('static/'):
           q=u.Request(sys.argv[1]+rel[7:],headers={'Authorization':os.environ['NF_AUTH']})
           print('ok  ' if hashlib.sha256(u.urlopen(q).read()).hexdigest()==h else 'BAD ',rel)" http://<edge-host>:8090/api/v1/apps/static/energyplus-twin/ <kept>/<new-version>
   ~~~

2. Open `http://<edge-host>:8090/api/v1/apps/static/energyplus-twin/index.html` in a browser. Normal Framework lets browsers keep files for 5 minutes, so reload without cache.
3. The page reaches the twin server. A **Fast 24 h** run finishes. This is a simulation only.
4. Every other app still works, as noted before.
5. Read memory, swap, `get_throttled` and temperature again, with the page open. Watch for at least 15 minutes.

## When to stop

Stop and roll back when any of these happens:

- The deployer ends with `FAIL` or an error, or says that it compared files by size only and you can not do the hash check.
- A hash differs, or the page or an asset does not load.
- Another app stops working, or restarts on its own.
- Available memory stays below 120 MB, a throttle flag appears now, or the temperature reaches 80 °C.
- A relay or BACnet point is named anywhere you did not expect.

## Rollback

~~~bash
NF_URL=http://<edge-host>:8090 python edge_release.py back --package <kept>/<old-version> --before <kept>/before --replaces <kept>/<new-version> --approval approval.json
~~~

With `--memory-command` a rollback only warns when memory is low, and goes on: half a package is worse. An install stops.

Use the newer deployer for this: it also removes the scheduled hook `edge-twin`, which an earlier version does not know. It sends every file of the old package again, registers its hooks, removes the files that only the new one has, and restarts the app. It takes no new settings. Then do the checks above against `<old-version>`. If the failure was a full disk, free space first: the rollback must write too.

After a **first** install there is no old version. A person removes the app in the Normal Framework console. That step was not rehearsed.

## What a person must still do on real hardware

None of this can be settled on a desk:

- Run every preflight command and confirm the architecture and data folder of Normal Framework.
- Confirm that this Normal Framework release answers the API calls as the deployer expects: create, upload, delete, hooks, restart, and the error codes.
- Find out whether it can export an app, hook file included. The static address serves only the page files.
- Confirm that the hook starts, keeps within its memory limit and writes its points.
- Open the page in the browsers that will be used; check 3D drawing and speed.
- Watch memory, swap, heat and power while the page loads and runs, and after a reboot.
- Check `TWIN_CORS`, tokens and TLS. The hook does not send a twin token: see [Who may do what](https://github.com/bbartling/open-building-twin/blob/main/energyplus-twin/OPERATIONS.md#who-may-do-what).
- Rehearse the rollback once on a spare device before relying on it.
