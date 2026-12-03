'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { boptestCatalog } = require('../../hooks/lib/sim/boptest_catalog.js');

function readJson(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }

function loadBoptestCatalog(options) {
  const modelPath = options && options.modelPath || path.join(__dirname, 'models/boptest_multizone_office_simple_air.json');
  const mapPath = options && options.mapPath || path.join(__dirname, 'office_map_simple_air.json');
  return boptestCatalog({ model: readJson(modelPath), map: readJson(mapPath) });
}

module.exports = { loadBoptestCatalog };
