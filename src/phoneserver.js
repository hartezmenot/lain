'use strict';

/** THE PHONE PAGE AS ITS OWN PROCESS — `node phoneserver.js <port> <host>`, started by phone.js `open`, ended by its `stop`. */

const phone = require('./phone');

async function main() {
  const [port, host] = process.argv.slice(2);
  const r = await phone.start({ host, port: Number(port), background: { build: phone.build(), stop: () => process.exit(0) } });
  if (!r.ok) process.exitCode = 1;   // another one got the port first: that is the page
}

main();
