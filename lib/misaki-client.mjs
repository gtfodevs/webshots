// Long-lived Misaki process. Loading spaCy takes a few seconds, so the
// render keeps one interpreter open and sends a line at a time.

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './serve.mjs';

const SCRIPT = join(ROOT, 'scripts', 'misaki_g2p.py');

export function pythonBin() {
  if (process.env.WEBSHOTS_PYTHON) return process.env.WEBSHOTS_PYTHON;
  const win = process.platform === 'win32';
  const venv = join(ROOT, '.venv', win ? 'Scripts/python.exe' : 'bin/python');
  if (existsSync(venv)) return venv;
  return win ? 'python' : 'python3';
}

let session = null;
let starting = null;

function start() {
  if (session) return Promise.resolve(session);
  if (starting) return starting;
  starting = new Promise((resolve, reject) => {
    const child = spawn(pythonBin(), [SCRIPT], {
      cwd: ROOT,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONUNBUFFERED: '1', TOKENIZERS_PARALLELISM: 'false' },
    });
    const pending = new Map();
    let buffer = '';
    let settled = false;
    const fail = (err) => {
      if (!settled) {
        settled = true;
        starting = null;
        reject(err);
      }
      for (const waiter of pending.values()) {
        clearTimeout(waiter.timer);
        waiter.reject(err);
      }
      pending.clear();
      if (session?.child === child) session = null;
    };
    child.on('error', (err) => fail(new Error(`could not start Misaki (${pythonBin()}): ${err.message}`)));
    child.on('exit', (code) => fail(new Error(`Misaki G2P exited (${code ?? 'signal'})`)));
    child.stderr.on('data', (chunk) => {
      const text = String(chunk).trim();
      if (text) console.error(text);
    });
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      let nl;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line.startsWith('{')) {
          if (line) console.error(line);
          continue;
        }
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        if (!settled && (msg.ready === true || msg.ready === false)) {
          settled = true;
          starting = null;
          if (msg.ready) {
            session = { child, pending, version: msg.version };
            resolve(session);
          } else {
            reject(new Error(msg.error || 'Misaki failed to start'));
          }
          continue;
        }
        const waiter = pending.get(msg.id);
        if (!waiter) continue;
        pending.delete(msg.id);
        clearTimeout(waiter.timer);
        if (msg.ok) waiter.resolve(msg);
        else waiter.reject(new Error(msg.error || 'Misaki G2P failed'));
      }
    });
  });
  return starting;
}

function request(cmd, fields, timeoutMs) {
  return start().then((current) => new Promise((resolve, reject) => {
    const id = (current.nextId = (current.nextId || 0) + 1);
    const timer = setTimeout(() => {
      current.pending.delete(id);
      reject(new Error('Misaki G2P timed out'));
    }, timeoutMs);
    current.pending.set(id, { resolve, reject, timer });
    current.child.stdin.write(JSON.stringify({ id, cmd, ...fields }) + '\n');
  }));
}

export async function phonemize(text, { british = false } = {}) {
  const msg = await request('phonemize', { text, british: !!british }, 120_000);
  return msg.phonemes ?? '';
}

export async function misakiStatus() {
  return request('status', {}, 120_000);
}

export async function shutdown() {
  const current = session;
  session = null;
  starting = null;
  if (!current) return;
  current.child.stdin.end();
  current.child.kill();
}

process.on('exit', () => {
  if (session?.child && !session.child.killed) session.child.kill();
});
