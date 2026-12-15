'use strict';

/** A fake `opencode` for account OAuth tests: version, device login, auth export/list, models, logout. */

const w = (s) => process.stdout.write(s);
const argv = process.argv.slice(2);

if (argv[0] === '--version') { w('opencode v9.0.0\n'); process.exit(0); }

if (argv[0] === 'auth' && argv[1] === 'login') {
  // A device flow: the code and address arrive on separate lines, like the real CLI's output.
  w('┌  Connect an integration\n');
  w('│\n');
  w('●  Enter code: TEST-CODE\n');
  w('│\n');
  w('●  https://opencode.ai/console/device?user_code=TEST-CODE\n');
  w('│\n');
  setTimeout(() => { w('└  Signed in\n'); process.exit(0); }, 40);
  return;
}

if (argv[0] === 'auth' && argv[1] === 'export') {
  w(JSON.stringify([{
    id: 'cred_test',
    integrationID: 'opencode',
    label: 'Default',
    active: true,
    value: {
      type: 'oauth',
      methodID: 'device',
      metadata: { server: 'https://opencode.ai/console', accountID: 'acc_test', email: process.env.FAKE_OPENCODE_EMAIL || 'person@example.com', orgID: 'wrk_test', orgName: 'Test Org' },
    },
  }]) + '\n');
  process.exit(0);
}

if (argv[0] === 'auth' && argv[1] === 'list') { w('OpenCode  Default                     stored\n'); process.exit(0); }
if (argv[0] === 'auth' && argv[1] === 'logout') process.exit(0);

if (argv[0] === 'models') {
  w(['opencode/big-pickle', 'opencode/deepseek-v4.1-flash-free', 'opencode-go/deepseek-v4-pro', 'opencode-go/deepseek-v4.1-flash'].join('\n') + '\n');
  process.exit(0);
}

process.exit(2);
