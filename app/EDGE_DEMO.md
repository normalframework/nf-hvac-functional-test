# Local demonstration of the edge application

[Lesson 10](README.md) | [Edge service](https://github.com/bbartling/open-building-twin/blob/main/energyplus-twin/edge/README.md) | [Install on a device](EDGE_RUNBOOK.md)

Everything runs on one computer. The page and the edge service are the packaged ones, EnergyPlus is real, the platform and all points are doubles. No device is contacted.

~~~bash
python deploy_nf.py --package-only --out <new folder>         # or with --shadow-only: see EDGE_RUNBOOK.md. The points are then those of tests/made_points.json
node demo_local.js <new folder>                  # the zone sensor is made, the service only watches
node demo_local.js <new folder> --mode bench     # a simulated house and simulated relays
node demo_local.js <new folder> --check          # goes through the main events by itself, seven minutes, PASS or FAIL
~~~

### Which twin server it uses

| Command | Server | Proves |
| --- | --- | --- |
| `node demo_local.js <folder>` | a new process with the EnergyPlus of this computer (set `ENERGYPLUS_DIR`) | everything |
| `node demo_local.js <folder> --docker <image>` | a new container of an image that is already here: name and label of its own, a free port on `127.0.0.1`, nothing mounted, removed at the end | everything |
| `node demo_local.js <folder> --twin http://127.0.0.1:<port> --disposable --port <port of the page>` | one that you started only for this, with `TWIN_CORS=http://127.0.0.1:<port of the page>` | all but one: that the server itself comes back after a stop. `--check` says `SKIP` for it |

The third kind is used and never stopped, started again or reset. Live predictions that were started there stay on, and the program says so at the end: the server has no stop that holds for one session only. `simulator off` then cuts only the connection to it. Before anything starts the program reads what the server is and has. It refuses port 5010, another computer, a server without the needed calls, one that answers with a web page, and one that has any run or any live prediction: that one belongs to somebody.

Never run the demonstration against the server that people use.

Open the address it prints. Type a word to make an event, and `stop` at the end. The service works once a minute, so wait for the next line.

| # | Do | Expect |
| --- | --- | --- |
| 1 | Open the page, tab **Commissioning** | `Shadow · now`. Platform, simulator and controller have an age of seconds |
| 2 | Look at step 2 | Each point with its name, its object and whether a person reviewed it. A missing separate measurement says so |
| 3 | `cold` | Decision: heating. Requested command: stopped, because shadow mode only watches. Priority array empty |
| 4 | Close the browser for two minutes, open it again | The number of minutes worked went on |
| 5 | `simulator off` | Simulation host: marked. Controller: still in order, and it still decides |
| 6 | `simulator on` | The readings of the gap arrive with their own times |
| 7 | `sensor off`, wait 11 minutes | No call. The first stop is the old reading, and nothing takes its place |
| 8 | `sensor on` | It decides again |
| 9 | `network off`, then `network on` | The minute fails, missed minutes are counted, then it goes on |
| 10 | `restart` | The new process waits until the one before is surely gone, then goes on |
| 11 | Step 4 of the page: test heating and cooling, then with each fault | The first link that does not follow is marked, with what it means and what to look at. Nothing is sent |
| 12 | Step 5 of the page | The button can not be pressed. `Outputs in this version` is marked: switched off in the code |
| 13 | Again with `--mode bench` | `Simulated Bench · now`. Simulated relays switch in slot 12, and the owner is the edge service |

Not shown by this: a real priority array, a real relay contact, the speed of a Raspberry Pi, and how the installed Normal Framework schedules hooks. Those need the device and a separate approval.
