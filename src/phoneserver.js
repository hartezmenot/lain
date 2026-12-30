'use strict';

/** THE PHONE PAGE AS ITS OWN PROCESS — `node phoneserver.js <port> <host>`, started by phone.js `open`, ended by its `stop`. */

const phone = require('./phone');
try { require('grem.guard'); } catch { /* GREM is not on this PC (src/boot.js) */ }

const WATCH_MS = 2000;

async function main() {
  const [port, host] = process.argv.slice(2);
  const r = await phone.start({ host, port: Number(port), background: { build: phone.build(), stop: () => process.exit(0) } });
  if (!r.ok) { process.exitCode = 1; return; }   // another one got the port first: that is the page
  // ITS HOME DELETED (a test run's), it has nothing to show and nobody to let in: it frees the port.
  setInterval(() => { if (phone.homeGone()) process.exit(0); }, WATCH_MS);
}

main();
