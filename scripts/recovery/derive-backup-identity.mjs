#!/usr/bin/env node
// Offline tool for disaster recovery: derives the owner's age identity from the owner passphrase and
// the parameters in the recovery kit (the JSON the panel lets you download), so a backup can be
// decrypted on any machine with the standard `age` tool, with nothing from the lost server.
//
//   node derive-backup-identity.mjs betazen-recovery-kit-<host>.json > key.txt
//   age -d -i key.txt bk-20261210T023000Z-a1b2c3.tar.age | tar -x
//
// Requires Node.js 20+, no dependencies. The passphrase is read from the terminal without echo.
// The identity is printed to stdout only; warnings go to stderr. Delete key.txt after use.
import { createPrivateKey, createPublicKey, scrypt } from 'node:crypto';
import { readFileSync } from 'node:fs';

const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];

function polymod(values) {
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= GEN[i];
  }
  return chk >>> 0;
}
const hrpExpand = (hrp) => [...[...hrp].map((c) => c.charCodeAt(0) >>> 5), 0, ...[...hrp].map((c) => c.charCodeAt(0) & 31)];
function toWords(bytes) {
  let acc = 0;
  let bits = 0;
  const out = [];
  for (const b of bytes) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out.push((acc >> bits) & 31);
    }
    acc &= (1 << bits) - 1;
  }
  if (bits > 0) out.push((acc << (5 - bits)) & 31);
  return out;
}
function bech32(hrp, bytes) {
  const words = toWords(bytes);
  const mod = polymod([...hrpExpand(hrp), ...words, 0, 0, 0, 0, 0, 0]) ^ 1;
  const check = [0, 1, 2, 3, 4, 5].map((i) => (mod >>> (5 * (5 - i))) & 31);
  return `${hrp}1${[...words, ...check].map((w) => CHARSET[w]).join('')}`;
}
function recipientOf(priv) {
  const key = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b656e04220420', 'hex'), priv]), format: 'der', type: 'pkcs8' });
  const spki = createPublicKey(key).export({ type: 'spki', format: 'der' });
  return bech32('age', spki.subarray(spki.length - 32));
}

function readPassphrase(prompt) {
  return new Promise((resolve, reject) => {
    if (!process.stdin.isTTY) return reject(new Error('the passphrase is read from the terminal; run this tool interactively'));
    process.stderr.write(prompt);
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.setEncoding('utf8');
    let pw = '';
    const onData = (ch) => {
      for (const c of ch) {
        if (c === '\r' || c === '\n' || c === '\u0004') {
          process.stdin.setRawMode(false);
          process.stdin.pause();
          process.stdin.off('data', onData);
          process.stderr.write('\n');
          return resolve(pw);
        }
        if (c === '\u0003') {
          process.stdin.setRawMode(false);
          return reject(new Error('cancelled'));
        }
        if (c === '\u007f' || c === '\b') pw = pw.slice(0, -1);
        else pw += c;
      }
    };
    process.stdin.on('data', onData);
  });
}

const file = process.argv[2];
if (!file) {
  process.stderr.write('usage: node derive-backup-identity.mjs <recovery-kit.json>\n');
  process.exit(64);
}
const kit = JSON.parse(readFileSync(file, 'utf8'));
const o = kit.owner;
if (!o || o.type !== 'passphrase' || !o.salt || !o.N || !o.r || !o.p) {
  process.stderr.write('this recovery kit has no passphrase-derived owner key (an owner-supplied age key needs no derivation: use its own private key)\n');
  process.exit(65);
}
const pass = await readPassphrase('Owner backup passphrase: ');
const salt = Buffer.concat([Buffer.from(o.salt, 'base64'), Buffer.from('betazen-backup-owner-v1')]);
const priv = await new Promise((resolve, reject) =>
  scrypt(Buffer.from(pass.normalize('NFKC'), 'utf8'), salt, 32, { N: o.N, r: o.r, p: o.p, maxmem: 256 * 1024 * 1024 }, (e, k) => (e ? reject(e) : resolve(k))),
);
const recipient = recipientOf(priv);
if (o.recipient && recipient !== o.recipient) {
  process.stderr.write('WRONG PASSPHRASE: the derived key does not match the recipient recorded in the recovery kit\n');
  process.exit(1);
}
process.stderr.write(`Derived identity for ${recipient}. Keep this output secret and delete it after the restore.\n`);
process.stdout.write(`${bech32('age-secret-key-', priv).toUpperCase()}\n`);
