#!/usr/bin/env node
'use strict';

/**
 * LAIN IDE — the IDE-first entry point. It is `lain --desktop` on every platform:
 * the native Windows host, or the native GTK/WebKit window on Linux. With an
 * explicit surface argument (`--browser`, `--serve`, `--open`, …) that argument
 * is respected and this launcher adds nothing.
 */
const argv = process.argv.slice(2);
const SURFACE = new Set(['--desktop', '--browser', '--serve', '--open', '--help', '-h', '--version', '-v']);
if (!argv.some((a) => SURFACE.has(a))) argv.unshift('--desktop');
require('../src/boot').start({ via: 'lain-ide', argv });
