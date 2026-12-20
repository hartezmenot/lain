'use strict';

/** `/phone` — the phone page's link, QR code and 8-digit code, without a second terminal. The page it starts stays up on its own. */
function register({ define, C }) {
  define('/phone', {
    surface: true,
    args: '[stop|reset]',
    desc: 'Link, QR code and 8-digit code for LAIN on your phone; reset = new code, and every device must unlock again; stop = end the page',
    async run(app, { args } = {}) {
      const arg = String((args && args[0]) || '').toLowerCase();
      const say = (t) => app.render.write(t);
      if (arg && arg !== 'reset' && arg !== 'stop') return say('  /phone shows the link and code · /phone reset makes a new code · /phone stop ends the page\n');
      const phone = require('./phone'); const access = require('./phoneaccess');
      if (arg === 'stop') { const s = await phone.stop(); return say(s.ok ? '  The phone page is stopped. /phone starts it again.\n' : `  ${s.why}\n`); }
      if (arg === 'reset') access.reset();
      const r = await phone.open();
      if (!r.ok) return say(`  ${r.why}\n`);
      if (arg === 'reset') say('  New code made. Every phone and browser has to unlock again.\n');
      // THE WORDS FIRST: a short terminal cuts the panel at the bottom, and the code alone is enough.
      if (r.hint) say(C.dim(r.hint));
      say(C.dim(`  ${phone.stays(r)}\n`));
      say(phone.invitation(r.url, { wordsFirst: true }));
    },
  });
}

module.exports = { register };
