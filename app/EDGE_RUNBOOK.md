# Put the twin viewer on an edge device that runs Normal Framework

[Lesson 10](README.md) | [Twin viewer](https://github.com/bbartling/open-building-twin/blob/main/energyplus-twin/viewer/README.md) | [Operating the twin service](https://github.com/bbartling/open-building-twin/blob/main/energyplus-twin/OPERATIONS.md)

**Nothing has been deployed with this runbook.** It was written from the code and rehearsed on one computer: against a disposable test double on `127.0.0.1`, and against an isolated Normal Framework 3.10 without a way out of its network. No device and no BACnet network was contacted.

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

It does **not** prove anything about Normal Framework. The test double answers only the calls that these scripts make, in the shape that the API definitions of Normal Framework 3.10 give. It does not run the hook, draw the page, use the device's memory or disk, or enforce real permissions.

Limits of the deployer:

- It does not compare hooks. It trusts its own list for them. `edge_release.py` reads hook files and registered hooks back and compares both.
- If Normal Framework does not hand out a page file (HTTP 403, 405 or 501 on reading it), only its size is compared. The deployer says so, and lists the files in `checked_by_size_only`. Then a damaged file of the right size passes.
- It writes files in place, one by one. An install that stops halfway leaves a mix of two versions. Roll back, or finish the install; do not leave it.
- If your own page loads `embed/house-viewer.js` from this app, it will no longer be there.

## The short way

[`edge_release.py`](edge_release.py) does the steps below and refuses when one is missing. It sends the reviewed folder byte for byte and takes only [a package that only watches](#a-package-that-only-watches). On an existing app the deployer requests a simulator session stop before uploading. The stop can publish virtual point samples, including a final sample from an active simulator. It does not issue a physical relay command. A stop without confirmed success prevents package uploads. Obtain explicit approval for this stop and its virtual point effects.

| Step | Command | Writes to the device |
| --- | --- | --- |
| Look | `python edge_release.py look --out <kept>/before --package <kept>/<old-version>` | no |
| Preflight | `python rehearse_deploy.py preflight facts.json` | no |
| Plan | `python edge_release.py plan --package <kept>/<new-version> --before <kept>/before` | no |
| Approve | a person writes `approval.json`, see below | no |
| Install | `python edge_release.py install --package <kept>/<new-version> --before <kept>/before --facts facts.json --approval approval.json --memory-command "..."` | yes |
| Check | `python edge_release.py check --package <kept>/<new-version> --before <kept>/before` | no |
| Watch | `python edge_release.py check ... --watch-minutes 60` | no |
| Go back | `python edge_release.py back --package <kept>/<old-version> --before <kept>/before --replaces <kept>/<new-version> --approval approval.json` | yes |

~~~json
{"by": "<name>", "device": "http://<edge-host>:8090", "package": "<what edge_release.py number --package <kept>/<new-version> prints>",
 "look": "<printed by look>", "recovery": "<printed by look>", "removes": ["<printed by plan>"],
 "physical_outputs": false, "session_stop": true, "valid_until": "<date and time with zone>"}
~~~

`look` prints the last lines for the approval. `look` stands for everything that was found on the device: every file of the app by content, also those of nobody, the list of an earlier release, registered hooks, settings, keys and other apps. `recovery` is the package of the way back. For an imported old installation it also prints `legacy`, see below; copy it whole.

Build the new package with the settings that the device has now, or add `"settings_change": true`. `plan` prints the files that the install deletes, for `removes`. These are only files of the kept package with its bytes that the new package does not have. A name in a list on the device or an old name of a release never deletes a file. The plan also names the files that stay because they are of nobody we know: they are compared again after the install and after the way back. The install is refused when the list of an earlier release (`static/owned_files.json`) names a file that is not of the kept package, or when the new package would replace such a file. Then a person finds out whose file it is. To keep it, remove only that list in the console, and look again.

The look holds for one hour, and the edge service must be in shadow mode. Install reads everything again right before the first change and refuses when anything differs.

The check compares every file by content, hook files too, the registered hooks with the manifest, the other apps, and the settings of the edge service. It does not know whether the schedule works: `--watch-minutes 60` follows the stored status of the service until it saw 60 completed minutes one after the other. The first may take 3 minutes. Each has to be of now, in shadow mode, from a package that only watches, with `refused` 0 and with a zone temperature that could be used; the platform may list no command of this app; and the service may count no missed and no second decision. The clock of your computer has to be right, because the times are compared with it. The watch says what it did not compare: whether the platform would deny a command, and the receipts of the twin server. When the twin server takes readings, compare point and time of each with its receipts by themselves. The watch fails when live predictions are on without a measured outdoor temperature and equipment state. For a package without a schedule it reports any minute that is still worked.

### A package that only watches

~~~bash
python deploy_nf.py --package-only --shadow-only --out <kept>/<new-version> --twin http://<twin-host>:5010 --bindings reviewed.json
~~~

~~~json
{"bindings": [{"id": "zone_temp", "real_point": "<name>", "real_unit": "F",
  "pin": {"uuid": "<uuid on this platform>", "object": "ai.301", "device": {"id": "<device instance>", "mac": "<address>"}, "unit": "<unit as the platform writes it>"}}]}
~~~

Settings alone do not make a package safe: the page of an ordinary package can arm outputs that its settings or its address name, and that path does not look at `FIELD_OUTPUTS`. `--shadow-only` leaves the code out:

- The page is built without the relay controller. Its address and older settings can name no output and no other sensor.
- The hook has no `nf_outputs.js`. It reads the platform, writes only its own records under `energyplus-twin/edge/`, and counts what it refused (`refused` in its status, which has to stay 0). Mode and points come from the package. A stored configuration keeps its setpoints and its schedule; `enable`, other modes and other points are refused.
- It also gives nothing back. A command that another version left is shown, and the platform ends it with its lease.
- A temperature is converted once, for the decision and for the twin server, by the rule of the core (`edge/units.js`) that the page uses too. `unit` is what the platform shows, for example `DEGREES_FAHRENHEIT`, and `real_unit` has to say the same. When the platform shows `UNITS_UNKNOWN` or `NO_UNITS`, `real_unit` is needed. Two units, none or an unknown one stop the build, and on the device they stop the reading. So does a value that a sensor can not measure. `left_out` in the status of the twin says what was not sent and why.
- Every point needs its whole `pin`, and the device in it needs its number and its address. Another UUID, object, device or unit gives no decision, and neither does a reading that is missing, older than 5 minutes or marked by the platform as stale, dead or broken.
- Outdoor temperature, humidity, sun and wind come from reviewed sensors, or from Open-Meteo over HTTPS where none is linked. That is the one address outside of the building. `--web-weather off` leaves it out. Then EnergyPlus gets no sun, 50 % humidity and a light wind, and the pages say that these are assumed.
- In the status of the twin, `sent` is what was delivered and `accepted` what the live link took. `ok` is false when nothing of it counts, also when readings that were refused before come again, `sender` is the name of this service at the twin server, and `unknown_points` names points that the link does not have.

Without an outdoor temperature and without a measured state of the equipment, the status says **Comparison: not possible** and what is missing. The calls are then only what the thermostat would ask for. Do not switch on live predictions of the twin server before both are there.

`install` searches every script of the package again and refuses one that can do more. `tests/js/edge_watch_only.test.js` runs the packaged hook for two hours of made time, `check-watch-only.mjs` runs the packaged page in a browser. Both count every try to change something on a made platform. This does not show what the real platform permits.

#### Rights on Normal Framework

The package can not command an output. The platform should not permit it either, so give the application and the people who look at it no more than this:

| Who | Needs | Does not need |
| --- | --- | --- |
| Hook `edge-twin` | read `/api/v1/point/points`, `/point/data`, `/point/configkeys`; write `/point/configkeys` | `/api/v2/command` other than reading the list, any BACnet write |
| Hook `eplus-twin` (simulated house) | write samples of its own `ept_` points with `/api/v1/point/data` | the same |
| Browser of an operator | read the files of the app, points, values, keys, and the list `/api/v2/command`; start the hook `eplus-twin` | the same |
| Who installs | change this one application | points, commands, BACnet |

Normal Framework 3.10 has no read-only scope that also writes keys, and its [documentation](https://docs.normal.dev/howto/auth/) says that scopes in a token are not checked when access is given. So before the first install the administrator has to find out what applies here, only by reading: `GET /api/v1/auth/scopes`, the rights of the application in `GET /api/v1/apps`, and `GET /api/v2/command/guardrails`. When the platform can not deny commands to this application, that is an open risk and a person has to accept it by name. Do not try a command to see whether it is refused.

### When an install breaks off

Nothing has to be known by heart. `install` writes `<kept>/before/operation.jsonl`: first both packages, the device, the look and the approval, then every step before it is taken. Keep that folder. Run the same `back` command, on any computer that has the folders. It goes on only when everything on the device is explained by these two packages: each file is the old one, the new one or not there (only a file that was being sent may be half), each hook is registered as in one of them, and other apps and stored settings are as before. The runtime and the shown rights of the app have to be as before. Anything else is listed and nothing is sent. Then a person has to look.

Normal Framework keeps a file `hooks-update/<hook>.json` for each registered hook. It comes and goes with the hook and is in no package. Only the file of a hook of these packages, that is registered, and that says exactly what the manifest says, counts as one of the platform. Any other file in that folder is a file of nobody.

#### When the hook can not confirm its stop

A finished install can have a hook that does not work. Then `back` ends with *session stop was not confirmed* and sends no file, because a restart would leave a simulation on the twin server. The message ends with the number of this release.

1. Look at the twin server: its list of runs, or its own page. When a run of `eplus-twin` still works, stop it there. This is a run of the simulator, no equipment.
2. A second person reviews what was seen. Write `statement.json`:

   ~~~json
   {"by": "<name>", "seen": "<what the twin server shows>", "run_is_over": true, "release": "<number from the message>", "device": "http://<edge-host>:8090", "at": "<now, with time zone>"}
   ~~~

3. Run the same `back` with `--statement statement.json` within an hour. It still asks the hook to stop, and goes on without its answer. Every other check stays. The statement is written into `operation.jsonl`.

`back` can break off too. Run it again. A second `install` is refused until the way back is complete. An approval that ran out meanwhile does not stop `back`: it was checked when the release began.

What stays behind after a way back: the edge service stored its status and readings under `energyplus-twin/edge/` in the keys of the platform. Nothing reads them without the hook.

### An old installation without a kept package

An app from before this tool has no kept package. Its files can be copied from the device, but not everything about its hooks is in the files. Never write such an entry by hand, and do not take a package that has other bytes.

~~~bash
python edge_release.py look --out <kept>/before          # ends with 2: there is no way back yet
python legacy_import.py --capture <kept>/raw.tar --sha256 <number of raw.tar> --before <kept>/before --core <checkout of open-building-twin with its history> --commit <full commit> --out <kept>/legacy
python edge_release.py look --out <kept>/before-2 --package <kept>/legacy
~~~

`raw.tar` is the folder of the app as the platform keeps it: `app.json`, `app/app.json` and `app/` with the hook and the page. The import works without the device. It takes the manifest from the given commit, and only when the hook built from the same commit is the installed one byte for byte. It refuses links, unsafe or repeated paths, extra or missing files, other settings, and hooks that the device registered in another way. `raw.tar` stays as it is.

The import ends with the fields that the device does not show. A reviewer has to accept these by name in `legacy`. Neither the upgrade nor the way back sends the runtime and the rights of the app. Both send the fields of the hook, so a value that somebody changed in the console, and that the device does not show, would be replaced by the one from the history.

Install, nine interruptions and the way back were rehearsed on an isolated Normal Framework 3.10 with a made app and one made point, on a PC. The imported package itself, a Pi, field devices and a loss of power were not part of it. This version does not show `auth` in its list of apps, so the comparison of rights covers the runtime only and an administrator has to look at the rest.

The twin server keeps its models and runs on its own computer. This procedure does not touch them; back them up as in [OPERATIONS.md](https://github.com/bbartling/open-building-twin/blob/main/energyplus-twin/OPERATIONS.md) when that server changes too.

## Approvals before you start

Get each in writing from the person who owns it:

| Approval | From |
| --- | --- |
| Add or change one app on this device, and restart that app | device or site owner |
| A token for the Normal Framework API, set only in your shell (`NF_TOKEN`, or `NF_USER` and `NF_PASS`) | Normal Framework administrator |
| Traffic from the device and from browsers to the twin server, and its origin in `TWIN_CORS` | network owner and twin server operator |
| A time window, and who decides to roll back | building operator |

This procedure commands no equipment. A package that only watches takes no `--heat-relay` or `--cool-relay` and has no **Arm relays**. When the installed page has one, do not press it. When the installed `twin_config.json` names relay points, tell the owner that they go away with this package.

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
   python deploy_nf.py --package-only --shadow-only --out <kept>/<new-version> --twin http://<twin-host>:5010 --bindings reviewed.json
   python rehearse_deploy.py scan <kept>/<new-version>
   python rehearse_deploy.py hashes <kept>/<new-version>
   ~~~

   The packager writes the address of your twin server into `static/twin_config.json`, `static/site/site.json` and the settings line of `hooks/edge_twin.js`. The scan lets exactly that address through in exactly those places, and says so when it is private. Do not share such a folder. Any finding stops the install.

2. Install with `edge_release.py install` as in [the short way](#the-short-way). `deploy_nf.py` by itself only installs where the app is not there yet, and refuses to replace it. The exception is a test instance that nobody needs, on this computer and without a single point of BACnet, Modbus or another field driver: say `--disposable-instance`. That has none of the checks above, writes no record, and is never an edge device, also not through a tunnel. It packages again, and builds the viewer with `npm ci` when its build is older than its sources.

   ~~~bash
   NF_URL=http://127.0.0.1:8080 python deploy_nf.py --twin http://127.0.0.1:<port> --disposable-instance
   ~~~

   The memory command of `install`, for example `ssh <edge-host> "free -m | awk '/^Mem:/ {print \$7}'"`, runs on your PC and only reads. It is asked before the first change, at most every 5 s during the upload and after the restart. Below 120 MB, or without an answer, the install stops; then roll back.

3. Keep `<kept>/<new-version>` and `<kept>/before`, also when the install failed.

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

Use the newer version of the tool for this: it also removes the scheduled hook `edge-twin`, which an earlier version does not know. It sends every file of the old package again, registers its hooks, removes the files that only the new one has, and restarts the app. It takes no new settings. Then do the checks above against `<old-version>`. If the failure was a full disk, free space first: the rollback must write too.

After a **first** install there is no old version. A person removes the app in the Normal Framework console. That step was not rehearsed.

## What a person must still do on real hardware

None of this can be settled on a desk:

- Run every preflight command and confirm the architecture and data folder of Normal Framework.
- Confirm that this Normal Framework release answers the API calls as the deployer expects: create, upload, delete, hooks, restart, and the error codes.
- Confirm that `GET /api/v1/apps` shows the hooks with their mode and entry point, and that `GET /api/v1/apps/energyplus-twin/files/hooks/eplus_twin.js` hands out the hook file. Without both, `edge_release.py` refuses.
- Confirm that the hook starts, keeps within its memory limit and writes its points.
- Open the page in the browsers that will be used; check 3D drawing and speed.
- Watch memory, swap, heat and power while the page loads and runs, and after a reboot.
- Check `TWIN_CORS`, tokens and TLS. The hook does not send a twin token: see [Who may do what](https://github.com/bbartling/open-building-twin/blob/main/energyplus-twin/OPERATIONS.md#who-may-do-what).
- Rehearse the rollback, also after a broken install, once on a spare device or a licensed separate instance before relying on it.
