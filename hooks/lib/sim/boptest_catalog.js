'use strict';

const crypto = require('node:crypto');
const office = require('./sim_office.js');
const sim = require('./sim.js');
const { validateModel } = require('./boptest_model.js');

/** Build a sparse NF/Open-FDD catalog from the selected backend model and reviewed, explicit equipment/role map. */
function boptestCatalog(options) {
  const model = options && options.model;
  const map = options && options.map;
  const project = validateBoptestProject({ schema: 'nf-boptest-project/1', model, map });
  if (!project.ok) throw new Error(`BOPTEST project invalid: ${project.errors.join('; ')}`);

  const baseRecords = office.records();
  const baseCat = sim.catalog(baseRecords, { layout: 'office' });
  const baseEquipById = new Map((baseRecords.model || []).filter((r) => r.pointType === 'EQUIPMENT').map((r) => [r.attrs.id, r]));
  const basePointById = new Map((baseRecords.points || []).map((r) => [r.attrs.id, r]));
  const equipment = [];
  const points = [];
  const includedTargets = new Map();
  const includedPointIds = new Set();

  for (const e of model.equipment) {
    const targetId = map.equipment[e.id];
    if (typeof targetId !== 'string' || !targetId) throw new Error(`BOPTEST map has no explicit target for ${e.id}`);
    if (includedTargets.has(targetId)) throw new Error(`BOPTEST map reuses target equipment ${targetId} for ${includedTargets.get(targetId)} and ${e.id}`);
    includedTargets.set(targetId, e.id);
    let sourceEquip = baseEquipById.get(targetId);
    if (!sourceEquip) {
      const templateId = map.equipment_templates && map.equipment_templates[e.type];
      if (!templateId) throw new Error(`BOPTEST target ${targetId} has no declared ${e.type} equipment template`);
      const template = baseEquipById.get(templateId);
      if (!template) throw new Error(`BOPTEST ${e.type} template ${templateId} is absent from the office point catalog`);
      sourceEquip = { ...template, name: e.id.toUpperCase(), attrs: { ...template.attrs, id: targetId, dis: e.id.toUpperCase() } };
    }
    const equipmentAttrs = { ...sourceEquip.attrs, id: targetId, dis: e.id.toUpperCase() };
    for (const key of ['designFlow', 'designPressure', 'designHead', 'floor', 'zoneGroup', 'extra']) delete equipmentAttrs[key];
    if (e.type === 'vav') equipmentAttrs.airRef = map.equipment[map.served_by[e.id]];
    equipment.push({ ...sourceEquip, name: e.id.toUpperCase(), attrs: equipmentAttrs });
    if (e.type === 'ahu') {
      for (const suffix of ['sim-engine', 'sim-clock']) {
        const sourceId = `${targetId}.${suffix}`;
        const enginePoint = basePointById.get(sourceId) || basePointById.get(`rtu-1.${suffix}`);
        const dis = suffix === 'sim-engine' ? `${e.id} BOPTEST engine indicator` : `${e.id} simulation clock`;
        points.push({ ...enginePoint, name: sourceId, attrs: { ...enginePoint.attrs, id: sourceId, dis, equipRef: targetId, siteRef: 'office-site' }, latestValue: null });
      }
    }

    for (const [role, point] of Object.entries(e.points || {})) {
      const suffix = map.role_suffix[role];
      if (!suffix) continue;
      const sourceId = `${targetId}.${suffix}`;
      if (includedPointIds.has(sourceId)) throw new Error(`BOPTEST map duplicates point source ${sourceId}`);
      includedPointIds.add(sourceId);
      let templatePoint = basePointById.get(sourceId);
      const templateEquip = map.equipment_templates && map.equipment_templates[e.type];
      if (!templatePoint && templateEquip) templatePoint = basePointById.get(`${templateEquip}.${suffix}`);
      if (!templatePoint && map.point_templates && map.point_templates[suffix]) {
        const t = map.point_templates[suffix];
        templatePoint = { name: sourceId, pointType: 'POINT', attrs: {
          id: sourceId, dis: t.dis || sourceId, markers: t.markers, equipRef: targetId,
          siteRef: 'office-site', kind: t.kind || 'Number', ...(t.unit ? { unit: t.unit } : {}),
        }, latestValue: null };
      }
      if (!templatePoint) throw new Error(`BOPTEST role ${e.id}.${role} maps to missing reviewed point template ${sourceId}`);
      const attrs = { ...templatePoint.attrs, id: sourceId, equipRef: targetId, siteRef: 'office-site' };
      if (point.write) attrs.markers = addWritable(attrs.markers);
      else attrs.markers = removeWritable(attrs.markers);
      delete attrs.nfftSimOnly;
      points.push({ ...templatePoint, name: sourceId, attrs: { ...attrs, dis: `${e.id} ${role.replace(/_/g, ' ')}` }, latestValue: null });
    }
  }

  const site = baseRecords.model.find((r) => r.pointType === 'SITE');
  const record = {
    note: `BOPTEST ${model.model_id} sparse catalog`,
    model: [{ ...site, name: `BOPTEST ${model.testcase}`, attrs: { ...site.attrs, dis: `BOPTEST ${model.testcase}` } }, ...equipment], points,
  };
  const catalog = sim.catalog(record, { layout: 'office' });
  const baseInstance = new Map(baseCat.points.map((p, i) => [p.sourceId, i + 1]));
  let nextInstance = baseCat.points.length + 1;
  for (const p of catalog.points) {
    p.instance = baseInstance.get(p.sourceId) || nextInstance++;
    const binding = model.equipment.flatMap((e) => Object.entries(e.points || {}).map(([role, point]) => ({ e, role, point })))
      .find(({ e, role }) => `nfft-sim-${map.equipment[e.id]}` === p.equipRef && map.role_suffix[role] && `${map.equipment[e.id]}.${map.role_suffix[role]}` === p.sourceId);
    if (binding) {
      p.simSource = binding.point.derive ? 'derived' : binding.point.write && binding.point.read === binding.point.write ? 'model_input_echo' : 'boptest_model';
      p.simModelId = model.model_id;
      p.roleRef = binding.role;
      p.simOnly = false;
    }
  }
  catalog.equipment = catalog.equipment.map((e) => {
    const modelEquipId = includedTargets.get(e.id);
    const descriptor = model.equipment.find((item) => item.id === modelEquipId);
    if (descriptor && descriptor.type === 'vav' && map.served_by && map.served_by[modelEquipId]) e.airRef = `nfft-sim-${map.equipment[map.served_by[modelEquipId]]}`;
    return e;
  });
  catalog.simMetadata = {
    engine: 'boptest', model_id: model.model_id, testcase: model.testcase,
    backend_version: model.backend_version, step_seconds: model.step_seconds,
    physics_stack: model.physics_stack || { hvac: 'not declared in model binding', envelope: 'not declared in model binding' },
    // Fingerprint of this configured model + equipment map, not a verified FMU/model identity.
    binding_id: `sha256:${crypto.createHash('sha256').update(canonicalJson({ model, map })).digest('hex')}`,
    identity_status: 'configured_unverified',
  };
  return catalog;
}

/** Validate project options before the NF hook tags any simulator records. */
/** @param {any} project @returns {{ ok: true, model: any, map: any } | { ok: false, errors: string[] }} */
function validateBoptestProject(project) {
  const errors = [];
  if (!plainObject(project) || project.schema !== 'nf-boptest-project/1') return { ok: false, errors: ['schema must be nf-boptest-project/1'] };
  if (!exactKeys(project, ['schema', 'model', 'map']) || containsUnsafeKey(project)) errors.push('project has unknown or unsafe fields');
  if (!plainObject(project.model) || !plainObject(project.map)) return { ok: false, errors: ['model and map must be JSON objects'] };
  const validModel = validateModel(project.model);
  if (!validModel.ok) errors.push(...validModel.errors.map((e) => `model: ${e}`));
  const { model, map } = project;
  const modelEquipment = Array.isArray(model.equipment) ? model.equipment : [];
  const modelIds = new Set(modelEquipment.map((e) => e.id));
  if (!plainObject(map.equipment) || !plainObject(map.role_suffix)) errors.push('map requires equipment and role_suffix objects');
  if (map.schema !== 'nf-boptest-office-map/1') errors.push('map schema must be nf-boptest-office-map/1');
  if (plainObject(map.equipment)) {
    for (const id of modelIds) if (typeof map.equipment[id] !== 'string' || !map.equipment[id]) errors.push(`map has no explicit target for ${id}`);
    for (const id of Object.keys(map.equipment)) if (!modelIds.has(id)) errors.push(`map contains unknown equipment ${id}`);
    if (new Set(Object.values(map.equipment)).size !== Object.values(map.equipment).length) errors.push('map reuses an equipment target');
  }
  const roles = new Set(modelEquipment.flatMap((e) => Object.keys(e.points || {})));
  if (plainObject(map.role_suffix)) for (const [role, suffix] of Object.entries(map.role_suffix)) {
    if (!roles.has(role)) errors.push(`map contains unknown model role ${role}`);
    if (typeof suffix !== 'string' || !/^[a-z0-9-]+$/.test(suffix)) errors.push(`map role ${role} has an invalid point suffix`);
  }
  if (map.model_id !== model.model_id) errors.push(`map model_id ${map.model_id} does not match model ${model.model_id}`);
  const allowedMapKeys = ['schema', 'model_id', 'model_file', 'note', 'equipment', 'equipment_templates', 'served_by', 'role_suffix', 'writable_suffixes', 'point_templates'];
  if (Object.keys(map).some((key) => !allowedMapKeys.includes(key)) || containsUnsafeKey(map)) errors.push('map has unknown or unsafe fields');
  if (map.served_by && plainObject(map.served_by)) {
    for (const [vav, ahu] of Object.entries(map.served_by)) {
      if (!modelIds.has(vav) || !modelIds.has(ahu) || modelEquipment.find((e) => e.id === vav)?.type !== 'vav' || modelEquipment.find((e) => e.id === ahu)?.type !== 'ahu') errors.push(`served_by relation ${vav} -> ${ahu} is invalid`);
    }
  }
  if (modelEquipment.some((e) => e.type === 'vav')) {
    if (!plainObject(map.served_by)) errors.push('map requires an explicit served_by relation for every VAV');
    else for (const e of modelEquipment.filter((item) => item.type === 'vav')) if (!map.served_by[e.id]) errors.push(`map has no served_by relation for ${e.id}`);
  }
  const equipmentTemplates = plainObject(map.equipment_templates) ? map.equipment_templates : {};
  for (const [type, targetId] of Object.entries(equipmentTemplates)) {
    if (!['ahu', 'vav', 'plant'].includes(type) || !Object.values(map.equipment || {}).includes(targetId)) errors.push(`equipment template ${type} -> ${targetId} is invalid`);
  }
  const pointTemplates = plainObject(map.point_templates) ? map.point_templates : {};
  for (const [suffix, template] of Object.entries(pointTemplates)) {
    if (!/^[a-z0-9-]+$/.test(suffix) || !plainObject(template) || typeof template.markers !== 'string' || !template.markers.startsWith('point,his,')
      || Object.keys(template).some((key) => !['dis', 'markers', 'kind', 'unit'].includes(key))) errors.push(`point template ${suffix} is invalid`);
  }
  const writableSuffixes = Array.isArray(map.writable_suffixes) ? map.writable_suffixes : [];
  if (new Set(writableSuffixes).size !== writableSuffixes.length) errors.push('writable_suffixes contains duplicates');
  for (const suffix of writableSuffixes) {
    if (!modelEquipment.some((e) => Object.entries(e.points || {}).some(([role, p]) => map.role_suffix && map.role_suffix[role] === suffix && p.write))) errors.push(`writable suffix ${suffix} is not bound to a model input`);
  }
  for (const e of modelEquipment) for (const [role, point] of Object.entries(e.points || {})) {
    const suffix = map.role_suffix && map.role_suffix[role];
    if (point.write && suffix && !writableSuffixes.includes(suffix)) errors.push(`writable model role ${role} is missing from writable_suffixes`);
  }
  return errors.length ? { ok: false, errors } : { ok: true, model, map };
}

function plainObject(value) { return Boolean(value && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype); }
function exactKeys(object, keys) { return Object.keys(object).every((key) => keys.includes(key)); }
function containsUnsafeKey(value) {
  if (!value || typeof value !== 'object') return false;
  return Object.entries(value).some(([key, child]) => ['__proto__', 'prototype', 'constructor'].includes(key) || containsUnsafeKey(child));
}

function addWritable(markers) {
  const tags = String(markers || '').split(',').filter((tag) => tag && tag !== 'writable');
  tags.push('writable');
  return [...new Set(tags)].join(',');
}

function removeWritable(markers) { return String(markers || '').split(',').filter((tag) => tag && tag !== 'writable').join(','); }

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

module.exports = { boptestCatalog, validateBoptestProject };
