# Normal Framework HVAC functional testing

Run a thermostat sequence, inspect the chain from sensor to command and feedback, and compare an HVAC system with an EnergyPlus simulation. The browser displays the operator view. A scheduled hook keeps working when the browser closes. The default demonstration uses simulated outputs.

```mermaid
flowchart LR
  UI[Operator browser] <--> NF[Normal Framework hook and point adapter]
  NF <--> D[Simulated points or reviewed device bindings]
  NF <-->|REST| T[Open Building Twin]
  T --> E[EnergyPlus]
  T --> H[Forecast and residual history]
```

## Build and test without a device

Use Python 3.12 or 3.14, Git and Node 22. Run these commands from this repository in a fresh Python environment. Choose a new workspace directory outside the checkout.

```sh
python workspace.py ../nf-work
python -m pip install -r ../nf-work/requirements.txt
cd ../nf-work/energyplus-twin/viewer
npm ci
npm test
npm run build
cd ../../demystifying-modelica-boptest-cdl/labs/tutorial10
python deploy_nf.py --engine energyplus --package-only --out ../../../package
```

For the full automated check after installing dependencies, run `python workspace.py ../nf-check --check` from this repository. It prepares another disposable directory, runs the shared viewer tests, builds the package, and exercises the platform adapter, mock server, commissioning, release and recovery tests. No platform credentials are needed. Delete disposable workspaces after retaining any package or evidence you need.

- [Local demonstration with real EnergyPlus and simulated I/O](app/EDGE_DEMO.md)
- [Release, verification and recovery](app/EDGE_RUNBOOK.md)
- [Lesson 10, functional testing and the legacy BOPTEST example](app/README.md)
- [Platform adapter](platform/energyplus-twin/edge/nf_ports.js), its [output commands](platform/energyplus-twin/edge/nf_outputs.js), which a package that only watches leaves out, and [hooks](app/nf_app/hooks)
- [Open Building Twin](https://github.com/bbartling/open-building-twin) owns the physics server, shared React viewer, portable control logic and engineering tools.

## How the two repositories fit

The full Git revision in [core.lock](core.lock) pins the shared sources. The build places tracked files from `app/`, `platform/` and `tests/` into their expected paths in a clean checkout. It refuses to reuse an existing destination. The historical Lesson 10 paths in the guides refer to that workspace. Make edits in the source repositories. For a local build, pass `--core /path/to/open-building-twin` containing the pinned commit.

A passing package test proves neither physical feedback nor device capacity. Keep real commands disabled during demonstrations. Before installation verify the device inventory, retained rollback package, available memory, active simulation and explicit approval. Stopping a session can publish virtual point samples.

The previous implementation remains in Git history at `bc1168d`. See [LICENSE](LICENSE) and the [MIT license for imported Open Building Twin sources](LICENSE-MIT).
