// Everything that the service needs from Normal Framework, in one place. Each file does one job; `http` is sdk.http, an axios client.
//
// Used from the API definitions of Normal Framework 3.10: config keys (kept in its Redis, no expiry), commands (the name of an active
// command is unique, writes go back when it ends or expires, one point can be cleared), point lists by page, and BACnet property reads.
'use strict';

module.exports = {
  ...require('./nf_store.js'), // records that outlive a restart
  ...require('./nf_points.js'), // find and check BACnet points
  ...require('./nf_inputs.js'), // what is measured
  ...require('./nf_relays.js'), // what the relays show
  ...require('./nf_watch_only.js'), // a package without outputs
  ...require('./twin_link.js'), // the EnergyPlus server
};
