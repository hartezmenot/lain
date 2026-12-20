'use strict';

/** A QR CODE FOR A SHORT LINK, with no dependency — byte mode, error correction L, versions 1–5 (up to 106 bytes). */

const DATA = [0, 19, 34, 55, 80, 108];   // data codewords by version (L, one block each)
const ECC = [0, 7, 10, 15, 20, 26];
const QUIET = 4;

// ---- Reed–Solomon over GF(256), polynomial 0x11d ---------------------------------------
const EXP = new Uint8Array(512); const LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x11d; }
for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

function remainder(data, n) {
  let gen = [1];
  for (let i = 0; i < n; i++) {
    const next = new Array(gen.length + 1).fill(0);
    gen.forEach((g, j) => { next[j] ^= g; next[j + 1] ^= mul(g, EXP[i]); });
    gen = next;
  }
  const r = [...data, ...new Array(n).fill(0)];
  for (let i = 0; i < data.length; i++) { const f = r[i]; if (f) gen.forEach((g, j) => { r[i + j] ^= mul(g, f); }); }
  return r.slice(data.length);
}

function codewords(text) {
  const bytes = [...Buffer.from(String(text), 'utf8')];
  const version = DATA.findIndex((cap, v) => v && bytes.length + 2 <= cap);
  if (version < 1) throw new Error(`a QR code here holds up to ${DATA[5] - 2} bytes; this link is ${bytes.length}`);
  const bits = [];
  const put = (value, len) => { for (let i = len - 1; i >= 0; i--) bits.push((value >> i) & 1); };
  put(4, 4); put(bytes.length, 8); bytes.forEach((b) => put(b, 8)); put(0, 4);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let pad = 0xec; data.length < DATA[version]; pad ^= 0xec ^ 0x11) data.push(pad);
  return { version, all: [...data, ...remainder(data, ECC[version])] };
}

const MASKS = [
  (r, c) => (r + c) % 2 === 0, (r) => r % 2 === 0, (r, c) => c % 3 === 0, (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0, (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0, (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

/** How hard a pattern is to scan: long runs, 2×2 blocks, dark/light balance. Lower is better. */
function penalty(m) {
  const n = m.length; let score = 0; let dark = 0;
  for (let i = 0; i < n; i++) {
    for (const at of [(j) => m[i][j], (j) => m[j][i]]) {
      let run = 1;
      for (let j = 1; j <= n; j++) {
        if (j < n && at(j) === at(j - 1)) run += 1;
        else { if (run >= 5) score += run - 2; run = 1; }
      }
    }
    for (let j = 0; j < n; j++) {
      dark += m[i][j];
      if (i && j && m[i][j] === m[i - 1][j] && m[i][j] === m[i][j - 1] && m[i][j] === m[i - 1][j - 1]) score += 3;
    }
  }
  return score + Math.floor(Math.abs((dark * 20) / (n * n) - 10)) * 10;
}

/** The code as rows of 0/1 (1 = dark), without the quiet zone. */
function matrix(text) {
  const { version, all } = codewords(text);
  const n = 17 + 4 * version;
  const base = Array.from({ length: n }, () => new Array(n).fill(0));
  const fixed = Array.from({ length: n }, () => new Array(n).fill(false));
  const set = (r, c, v) => { if (r >= 0 && c >= 0 && r < n && c < n) { base[r][c] = v ? 1 : 0; fixed[r][c] = true; } };
  for (let i = 0; i < n; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  for (const [r0, c0] of [[3, 3], [3, n - 4], [n - 4, 3]]) {
    for (let r = -4; r <= 4; r++) for (let c = -4; c <= 4; c++) { const d = Math.max(Math.abs(r), Math.abs(c)); set(r0 + r, c0 + c, d !== 2 && d !== 4); }
  }
  if (version > 1) for (let r = -2; r <= 2; r++) for (let c = -2; c <= 2; c++) set(n - 7 + r, n - 7 + c, Math.max(Math.abs(r), Math.abs(c)) !== 1);
  const format = (put, mask) => {
    const value = (1 << 3) | mask;         // 01 = level L
    let rem = value; for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >> 9) * 0x537);
    const bits = ((value << 10) | rem) ^ 0x5412;
    const bit = (i) => (bits >> i) & 1;
    for (let i = 0; i <= 5; i++) put(i, 8, bit(i));
    put(7, 8, bit(6)); put(8, 8, bit(7)); put(8, 7, bit(8));
    for (let i = 9; i < 15; i++) put(8, 14 - i, bit(i));
    for (let i = 0; i < 8; i++) put(8, n - 1 - i, bit(i));
    for (let i = 8; i < 15; i++) put(n - 15 + i, 8, bit(i));
    put(n - 8, 8, 1);
  };
  format(set, 0);                           // reserve the format cells before the data goes in
  let k = 0;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let v = 0; v < n; v++) {
      for (const c of [right, right - 1]) {
        const r = ((right + 1) & 2) === 0 ? n - 1 - v : v;
        if (fixed[r][c]) continue;
        base[r][c] = k < all.length * 8 ? (all[k >> 3] >> (7 - (k & 7))) & 1 : 0;
        k += 1;
      }
    }
  }
  let best = null;
  MASKS.forEach((mask, id) => {
    const m = base.map((row, r) => row.map((v, c) => (fixed[r][c] ? v : v ^ (mask(r, c) ? 1 : 0))));
    format((r, c, v) => { m[r][c] = v; }, id);
    const score = penalty(m);
    if (!best || score < best.score) best = { m, score };
  });
  return best.m;
}

/** For a terminal: two rows per line. Colours are set outright, so it scans on a light theme too. */
function terminal(text, { color = true } = {}) {
  const m = matrix(text); const n = m.length;
  const dark = (r, c) => Boolean(m[r] && m[r][c]);
  const lines = [];
  for (let r = -QUIET; r < n + QUIET; r += 2) {
    let line = '';
    for (let c = -QUIET; c < n + QUIET; c++) { const a = dark(r, c); const b = dark(r + 1, c); line += a ? (b ? ' ' : '▄') : (b ? '▀' : '█'); }
    lines.push(color ? `\x1b[38;2;255;255;255;48;2;0;0;0m${line}\x1b[0m` : line);
  }
  return lines.join('\n');
}

module.exports = { matrix, terminal };
