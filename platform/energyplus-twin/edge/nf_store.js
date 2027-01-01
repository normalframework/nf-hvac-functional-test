// The memory of the service: the key store of Normal Framework, which keeps its records over a restart.
'use strict';

const encode = (value) => Buffer.from(JSON.stringify(value), 'utf8').toString('base64');
const decode = (raw) => JSON.parse(Buffer.from(raw, 'base64').toString('utf8'));

function createStore(http) {
  return {
    async get(key) {
      const { data } = await http.get('/api/v1/point/configkeys', { params: { keys: key } });
      const raw = data && data.values && data.values[key];
      return raw ? decode(raw) : null;
    },
    async set(key, value) { await http.post('/api/v1/point/configkeys', { key, value: encode(value) }); },
  };
}

module.exports = { createStore };
