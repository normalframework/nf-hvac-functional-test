# Build identity — Phase 1 start (2026-12-01)

## NF checkout

| Item | Value |
|---|---|
| Path | `C:\Users\ben\Documents\nf-hvac-functional-test` |
| Branch | `feat/sim-backend-closed-loop-pilot` |
| HEAD | `d73be0f5eee2938960028e854d7580c3f0344c35` |
| OBC manifest commit | `240dc7398d17189f56680299044202a4a2be054e` |

Dirty/untracked SHA-256 at Phase 1 start:

| Path | SHA-256 |
|---|---|
| AGENTS.md | `9bcc83bdccb4cd2c4f2bea432a89f967643ccd66189f71c67af992e242da27e3` |
| docs/DECISIONS.md | `ded7eb318ee4463d50c3adfd519374043c3e026bd5e16f9082956a3bef532f3e` |
| hooks/lib/apps/airside-g36/engines.js | `73973652de8b9b5aab6d1a34480738da7911751aa7235a9637b249e7710360ab` |
| hooks/lib/apps/airside-g36/supervisor.js | `e880888da6688932bc2790d874b826cc964965a2f76c7e81d69bc6357440c6e9` |
| scripts/airside-closed-loop.mjs | `49cd13649dc6e6d35204b4e9a43aa7ad15150abef6f870dca0c1a7f20c5ea386` |
| tests/airside-supervisor.test.mjs | `40863f7326e3e4f730c06e554e76c63240ca6b53d6b8b1a5ad9e2212025c2f56` |
| docs/SIM_BACKENDS.md | `e2be3640617c728127b6aaaac14b9c1cee6008132e83f477948a57e5788e996d` |
| schema/sim-backend-model.schema.json | `944859c59c0150692a0a51cd8981f24813a0bdfe7de4032dca5c716a423f476a` |
| scripts/boptest-closed-loop.mjs | `65ae9bb66f253a941ecbbabb013a6c61b935f640bed6f6ad97a272b5e8670842` |
| scripts/cdl-reference-check.mjs | `a5ed6cba1d2acd3138245dc4493f7e0620b78a279f3d9d32042fa26d5c453bd6` |
| sim-device/boptest/boptest_backend.js | `b77e7db07b317c5000e1246b65b49797c797a9d58bbb799d1b5839612871dc3d` |
| tests/boptest-backend.test.mjs | `05be81de8cb497a751dc0f3de4b2367919331d26b3d06fc346945662353bc6af` |
| generated/obc/MANIFEST.json | `6afb440aa260e4d61d0f659b938df19bf881dc6ad2e26938c3660eff6ddf8586` |

## BOPTEST SDK (durable copy)

| Item | Value |
|---|---|
| Temp candidate | `%TEMP%\gb76\boptest-sdk` @ `226542272154e8e41e72f7aa6cf803dec8fd82d6` (`feat/boptest-0.9.0-bridge-fixes`) |
| Durable copy | `C:\Users\ben\Documents\nf-boptest-sdk` (robocopy + `sdk-worktree.bundle` + `DURABLE_COPY.txt`) |
| Prior evidence ZIP | `Codex/2026-11-28/does/outputs/BOPTEST_COMPILER_SETUP_2026-12-01.zip` |

## Images

| Image | ID |
|---|---|
| `nf-boptest/compiler:jmodelica-9b1610b` | `sha256:c871208c1150cef1e81d76864a0632575a2c25ec981ce803af9460440d6e091c` |
| `nf-boptest/worker:0.9.0-9b1610b` | `sha256:b8eeba7986217660efa7f7575b16b24831942533bdd1269e5e6b541d28a09a8a` |
| `nf-boptest/web:0.9.0-9b1610b` | `sha256:242541a04405d4556a6bb2f66e48b66f1c80801135fe18594e6259059060ecda` |

## Bounded Buildings/Spawn compile

**Result: UNSUPPORTED / not attempted beyond prior SimpleRC proof.**

The pinned JModelica image compiles IBPSA SimpleRC and a first-order smoke FMU only. The complex-office BOPTEST case ships as a prebuilt FMU (Dymola + Buildings 9.1.1). No Buildings/Spawn sources are mounted in the compiler image for a site RTU/VAV export. Continue Phase 1 on the prebuilt `multizone_office_complex_air` / `simple_air` cases; custom ACME BOPTEST remains BLOCKED.

## Independent CDL reference for 62/83

Pinned fixture (OpenModelica = OCE at 83/83):  
`C:\Users\ben\source\repos\obc-oce-parity\test\fixtures\oce-xcheck\trim_and_respond_omc_compare.csv`  
OBC checkout for translator fixes: `C:\Users\ben\source\repos\obc-oce-parity` @ `2b5f660e2be845cf59ba1e88e3873001b991a9ac` (`feat/oce-parity`).
