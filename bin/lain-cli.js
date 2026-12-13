#!/usr/bin/env node
'use strict';

/**
 * LAIN CLI — the terminal-only entry point. The same Core as `lain`, split from the IDE: a run started
 * this way NEVER opens the Harness window, a dashboard window or the browser account page — including
 * from /api, /account and /model commands, which in CLI-only mode answer in the terminal instead.
 * Set LAIN_NO_DESKTOP=0 before launching to opt back into the full `lain` surfaces for that run.
 */
if (process.env.LAIN_NO_DESKTOP === undefined) process.env.LAIN_NO_DESKTOP = '1';
require('../src/boot').start({ via: 'lain-cli' });
