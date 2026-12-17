#!/usr/bin/env node
// Install the Python side of Kokoro pronunciation: a virtualenv with Misaki,
// a CPU build of PyTorch, and spaCy's small English model.
// Idempotent. `npm run setup` calls this.

import { spawnSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pythonBin } from '../lib/misaki-client.mjs';
import { ROOT } from '../lib/serve.mjs';

const SCRIPT = join(ROOT, 'scripts', 'misaki_g2p.py');
const VENV = join(ROOT, '.venv');
const VENV_PYTHON = join(VENV, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const REQUIREMENTS = join(ROOT, 'requirements-misaki.txt');

function run(cmd, args, extra = {}) {
  const result = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit', ...extra });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

function pythonOk(bin) {
  const result = spawnSync(bin, [SCRIPT, '--check'], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 180_000,
  });
  if (result.status === 0) return true;
  if (result.stdout?.trim()) console.error(result.stdout.trim());
  if (result.stderr?.trim()) console.error(result.stderr.trim());
  return false;
}

function systemPython() {
  const bin = process.platform === 'win32' ? 'python' : 'python3';
  const result = spawnSync(bin, ['-c', 'import sys; print(f"{sys.version_info[0]}.{sys.version_info[1]}")'], {
    encoding: 'utf8',
  });
  if (result.status !== 0) return null;
  const [major, minor] = result.stdout.trim().split('.').map(Number);
  return { bin, major, minor };
}

function ensureVenv(bin) {
  if (existsSync(VENV_PYTHON)) return;
  const status = run(bin, ['-m', 'venv', VENV]);
  if (status === 0 && existsSync(VENV_PYTHON)) return;
  if (process.platform === 'linux') {
    console.log('Installing python3-venv so Misaki can have its own environment...');
    run('sudo', ['apt-get', 'update', '-qq']);
    const apt = run('sudo', ['apt-get', 'install', '-y', 'python3-venv', 'python3-pip']);
    if (apt !== 0) throw new Error('could not install python3-venv');
    rmSync(VENV, { recursive: true, force: true });
    if (run(bin, ['-m', 'venv', VENV]) === 0 && existsSync(VENV_PYTHON)) return;
  }
  throw new Error('could not create .venv. Install Python 3.8–3.13 and the venv module, then rerun npm run setup.');
}

function pipInstall() {
  console.log('Installing Misaki (English G2P), PyTorch, and spaCy. This downloads a few hundred MB...');
  if (run(VENV_PYTHON, ['-m', 'pip', 'install', '-U', 'pip']) !== 0) {
    throw new Error('pip could not be upgraded inside .venv');
  }
  if (run(VENV_PYTHON, ['-m', 'pip', 'install', 'torch', '--index-url', 'https://download.pytorch.org/whl/cpu']) !== 0) {
    throw new Error('could not install the CPU build of PyTorch');
  }
  if (run(VENV_PYTHON, ['-m', 'pip', 'install', '-r', REQUIREMENTS]) !== 0) {
    throw new Error('could not install Misaki. See the log above.');
  }
  const cuda = spawnSync(VENV_PYTHON, ['-c', 'import torch; print(torch.version.cuda or "")'], { encoding: 'utf8' });
  if ((cuda.stdout || '').trim()) {
    console.log('Misaki pulled a CUDA build of PyTorch. Reinstalling the CPU build...');
    if (run(VENV_PYTHON, ['-m', 'pip', 'install', '--force-reinstall', 'torch', '--index-url', 'https://download.pytorch.org/whl/cpu']) !== 0) {
      throw new Error('could not switch PyTorch back to the CPU build');
    }
  }
  const version = spawnSync(VENV_PYTHON, ['-c', 'import spacy; print(spacy.__version__)'], { encoding: 'utf8' });
  if (version.status !== 0) throw new Error('spaCy did not import after installing Misaki');
  const [major, minor] = version.stdout.trim().split('.');
  const model = `en_core_web_sm-${major}.${minor}.0`;
  const wheel = `https://github.com/explosion/spacy-models/releases/download/${model}/${model}-py3-none-any.whl`;
  console.log(`Installing spaCy model ${model}...`);
  if (run(VENV_PYTHON, ['-m', 'pip', 'install', wheel]) !== 0) {
    throw new Error(`could not install the spaCy model ${model}`);
  }
}

const found = systemPython();
if (!found || found.major !== 3 || found.minor < 8 || found.minor >= 14) {
  console.error('Misaki needs Python 3.8 through 3.13.');
  console.error(found ? `Found Python ${found.major}.${found.minor}.` : 'Python 3 was not found.');
  process.exit(1);
}

if (existsSync(VENV_PYTHON) && pythonOk(pythonBin())) {
  console.log('Misaki G2P is already installed.');
  process.exit(0);
}

ensureVenv(found.bin);
pipInstall();
if (!pythonOk(VENV_PYTHON)) {
  console.error('Misaki installed, but the pronunciation check failed. See the log above.');
  process.exit(1);
}
console.log('Misaki G2P is ready.');
