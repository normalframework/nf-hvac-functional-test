# PsychroLib (vendored)

`psychrolib.js` and `LICENSE.txt` are copied byte for byte from the official repository
https://github.com/psychrometrics/psychrolib, tag `2.5.0` (commit `fca789d70d61aa4a4b5b6594d3e7299a7f4c86db`),
files `src/js/psychrolib.js` and `LICENSE.txt`. MIT License, copyright the PsychroLib Contributors; equations and
coefficients from the 2017 ASHRAE Handbook Fundamentals, chapter 1.

The page loads it as a classic script (browser global `psychrolib`); `static/psychro-model.js` requires it in Node.
It is set to SI once at load. `psychrolib.d.ts` is this repository's own type stub so `tsc` does not check the
vendored file (it assigns a few implicit globals). Do not edit `psychrolib.js` or `LICENSE.txt`; `tests/psychro.test.mjs` pins their SHA-256:

| File | SHA-256 |
|---|---|
| `psychrolib.js` | `c1622038dfd28fbbf5ad1a197fc30eac43f6bf94f4f85e946913a0ad239f7b59` |
| `LICENSE.txt` | `3372ab6db04ab898605cd8a4c47eee35e668d14ca05481f00107239be0e3b46e` |

Why this library: it is the reference implementation of the ASHRAE psychrometric equations, maintained with matching
JavaScript, Python, C, Fortran and VBA ports, so the page and a later Python service (for example an EnergyPlus
worker that reports psychrometric state) can share one set of equations. The npm package `psychrolib` is a
third-party copy and is not used. Chart drawing stays on the vendored ECharts.
