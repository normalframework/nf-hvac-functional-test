# Unified migration execution ledger

December 2, 2026. In progress under supervised Luna implementation. This is not a retirement approval.

Architecture correction: upstream BOPTEST-Service is the preferred production runtime. The user clarified their
expectation of minimal custom infrastructure; new coordinator/client code is an optional unqualified prototype,
not a required second server. Preserve it for review but do not expand or deploy it as the default. The native
port research is also unqualified. Continue the tested direct BOPTEST adapter, standard coupled FMU model work,
NF quality fixes and qualification. See the implementation handoff's opening clarification.

## Completed local work

- Restored `Documents/nf-boptest-sdk` as an independent Git checkout while preserving candidate sources and the original bundle. Parent HEAD initially `226542272154e8e41e72f7aa6cf803dec8fd82d6`; upstream BOPTEST submodule is v0.9.0 / `9b1610bf7a108826bb3d22c72bffd2d71d7bb0a9`.
- Added graph validation and identity hashing in SDK `unified_sim/graph.py`, separating physical flow cycles from containment and requiring explicit command bounds and parameter provenance.
- Fixed NF BOPTEST missing-value propagation, rejected-command release, cadence metadata and checkpoint identity. Persisted advance intent now prevents blind retry after a process crash or ambiguous network failure. Ownership-lock recovery is being reviewed conservatively.
- Added physical scorer gates for actual coverage, excitation, tracking and release. Empty runs no longer pass by vacuous echo equality.
- Corrected BACnet sensor publishing: missing/invalid readings and failed steps set communication-failure reliability, with recovery only after a valid observation. Last numeric values remain available but faulted. An unregistered in-memory BACpypes object confirmed status fault bit behavior; no BACnet network write was made.
- Added an optional unified-service NF client and explicit release-probe experiment. Client uses initial snapshots, leases, declared units and effective input ranges. Full HTTP qualification is pending.
- Promoted coupled single-zone sources into SDK `examples/single-zone-spawn/`, with standard heat/cool activation ports, exclusive internal/external ownership and retained diagnostic limits. Initial command-seam proof passed through actual BOPTEST TestCase; retained evidence is being collected.

## Fresh tests and experiments

- NF unit suite before the new client: 494 passed, 2 skipped. Subsequent focused regression tests passed; final full check is pending and must replace these preliminary counts.
- Graph validator: seven isolated tests passed.
- Fresh read-only local NF inventory/isolation probe passed. This is not authority to modify an existing station or substitute for a dedicated disposable integration instance.
- Separate Docker project `nf-unified-qualification`, BOPTEST HTTP bound to local port 18081, was provisioned for new physics runs, separate from the existing NF simulator session.
- Direct BOPTEST complex-office generated-CDL loop, 120 one-minute steps: new scorer PASS, including tracking, excitation, acknowledgements and non-coincident release evidence.
- Direct simple-office loop, 120 steps: FAIL (temperature tracking and release evidence). At 720 steps, tracking passed but release remained inconclusive because the held and native setpoints were equal. A deliberately excited release probe is now implemented; do not relabel those earlier runs passing.

Raw current logs and reports are in the user's Codex workspace `work/luna-unified-migration/`. They are local execution evidence; do not publish raw NF inventory, lease tokens, environment files or workstation details blindly.

## Remaining gates

The new HTTP service/client must still be qualified together with actual physics; container startup and exact pins must be tested from clean sources. Independent controller-reference gaps, actual isolated NF transport/30-minute timing, rendered dashboards, native capability/model migration, warning investigation, clean-checkout/merged acceptance and archive restoration remain open. No repository has been archived, no standalone alfalfa service has been stopped, and no migration is declared complete. Stages 6/7 of the implementation handoff remain mandatory.
