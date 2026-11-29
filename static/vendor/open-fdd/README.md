# Open-FDD shared page modules (vendored, unmodified)

Copied byte for byte from the Open-FDD NF app (`nf-app/static/`). MIT, see LICENSE.

| File | Source | sha256 | Used for |
|---|---|---|---|
| units.js | v5.0.22 (634b2dc648f1fecfb53aeff19567e8eb0a146a76) | b501e9568f36b843ee47dbef33a384b7cc1a855bd0b8be885395d705a34ccef3 | `ofddUnits`: the unit table and SI/imperial factors. The hooks load the same file from `vendor/open-fdd/units.js` |
| theme.js | v5.0.22 (634b2dc648f1fecfb53aeff19567e8eb0a146a76) | 8d71367deb5424e88ed21424ec10d43259da64c051e0252e2a0b74b400bcdb75 | Light/dark toggle, `onThemeChange`, the `ofdd-light` / `ofdd-dark` ECharts themes |
| model.js | release/5.0.22 (0cea0bc363191c9b12165f5001d0de487e41f330) | 862d6b9ff3af5166dd005c4e8df68e90a216f2e6f2a7e323391e2b24c9f3c188 | `toPoint`, `modelToTurtle`, `rdfBaseOf`: NF tags to the same Haystack Turtle Open-FDD builds |
| paging.js | release/5.0.22 (same file at v5.0.22) | a9f6d3ad3dd1500b1bdf577222342b832d5a6c2edb97d396722edb94c61e34dc | `OfddPaging.pageAll`: the NF point/query pager Open-FDD uses |

Also from v5.0.22, outside this folder: `static/base.css`, `static/theme-init.js`,
`static/echarts-global.js` and `static/vendor/echarts.esm.min.js` (ECharts 5.5.1 ESM).

`model.js` stays on the release-branch copy: the v5.0.22 file changes the Turtle output, and
moving to it needs its own change to the graphic and model-source tests.

Do not edit. To update, copy the files from a newer Open-FDD release and update the pins in
`tests/openfdd-sync.test.mjs` and `tests/model-source.test.mjs`.
