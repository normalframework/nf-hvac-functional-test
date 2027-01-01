# Maintainer guide

Read README.md and the pinned core's energyplus-twin/AGENTS.md. Source edits belong in app, tests or platform here. Update core.lock only to a reviewed full SHA and run workspace.py with --check in a fresh directory. Stage new files before preparing the workspace. Build on a workstation. Never commit generated packages, site inventories, credentials or customer models.

Build with --outputs only when the owner of the equipment asked for it and named the relays. CI exercises doubles. Do not install, arm outputs, change points or run a hardware test as part of package verification. Physical feedback must be independently observed. Treat simulated commands, requested commands and actual device state as separate evidence.
