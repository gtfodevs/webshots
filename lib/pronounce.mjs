// Pronunciation overrides for Kokoro, applied before Misaki G2P.
//
// Three layers, later wins:
//   pronunciation.json                  project dictionary
//   shots/<name>/pronunciation.json     shot dictionary
//   "pronounce" on a scene              that line only
//
// A value wrapped in slashes is a Misaki phoneme override and is written
// into the text as [word](/phonemes/), which Misaki already understands.
// Any other string is a spoken alias ("nginx" -> "engine x").
// An object can give a different override per accent:
//   { "us": "/ɡˈɪf/", "gb": "/dʒˈɪf/" }

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const G2P_STAMP = 'misaki-0.9.4-fba1236';

const LINK = /\[([^\]]+)\]\(([^)]*)\)/g;
const PHONEME_VALUE = /^\/[\s\S]+\/$/;
const STRESS_VALUE = /^[+-]?(?:\d+(?:\.\d+)?)$/;
const FLAG_VALUE = /^#[A-Za-z]+$/;

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function entriesFromObject(data, file = 'pronunciation.json') {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error(`${file} must be a JSON object of word -> pronunciation`);
  }
  const map = data.words && typeof data.words === 'object' && !Array.isArray(data.words)
    ? data.words
    : data;
  const entries = [];
  for (const [key, value] of Object.entries(map)) {
    if (!key || key === 'words' || key.startsWith('$') || key.startsWith('_')) continue;
    if (typeof value === 'string') {
      entries.push({ key, value });
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      entries.push({ key, value });
    }
  }
  return entries;
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Error(`could not read ${file}: ${err.message}`);
  }
}

/** Project dictionary, then the shot dictionary. Later entries override. */
export function loadLexicon(root, shot) {
  const files = [join(root, 'pronunciation.json')];
  if (shot) files.push(join(root, 'shots', shot, 'pronunciation.json'));
  const merged = new Map();
  for (const file of files) {
    if (!existsSync(file)) continue;
    for (const entry of entriesFromObject(readJson(file), file)) merged.set(entry.key, entry);
  }
  return [...merged.values()];
}

/** Dictionary for one narration line, including that scene's pronounce map. */
export function lexiconForUtterance(text, { root, shot } = {}) {
  const merged = new Map(loadLexicon(root, shot).map((entry) => [entry.key, entry]));
  if (!shot || !root) return [...merged.values()];
  const manifestPath = join(root, 'shots', shot, `${shot}.scenes.json`);
  if (!existsSync(manifestPath)) return [...merged.values()];
  const scenes = readJson(manifestPath);
  if (!Array.isArray(scenes)) return [...merged.values()];
  for (const scene of scenes) {
    if (!scene || scene.text !== text || !scene.pronounce) continue;
    for (const entry of entriesFromObject(scene.pronounce, `${shot}.scenes.json pronounce`)) {
      merged.set(entry.key, entry);
    }
  }
  return [...merged.values()];
}

function pickValue(value, british) {
  if (typeof value === 'string') return value;
  const accent = british
    ? value.gb ?? value.uk ?? value.british
    : value.us ?? value.american;
  if (typeof accent === 'string') return accent;
  if (typeof value.alias === 'string') return value.alias;
  return null;
}

function formatOverride(word, raw) {
  const value = String(raw).trim();
  if (!value) return null;
  if (PHONEME_VALUE.test(value) || STRESS_VALUE.test(value) || FLAG_VALUE.test(value)) {
    return `[${word}](${value})`;
  }
  return value;
}

/**
 * Apply a dictionary to narration text. Existing [word](/phonemes/) spans
 * are left alone, so an inline override beats the dictionary.
 */
export function applyLexicon(text, entries, { british = false } = {}) {
  if (!text || !entries?.length) return text;
  const masks = [];
  let masked = text.replace(LINK, (match) => {
    const token = `\u0000${masks.length}\u0000`;
    masks.push(match);
    return token;
  });
  const ordered = [...entries].sort((a, b) => b.key.length - a.key.length);
  for (const entry of ordered) {
    const raw = pickValue(entry.value, british);
    if (raw == null) continue;
    const replacement = formatOverride(entry.key, raw);
    if (replacement == null) continue;
    const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(entry.key)}(?![\\p{L}\\p{N}])`, 'gu');
    masked = masked.replace(pattern, () => replacement);
  }
  return masked.replace(/\u0000(\d+)\u0000/g, (_match, index) => masks[Number(index)]);
}

/** Turn [word](/phonemes/) back into word, for subtitles. */
export function stripPronunciationMarkup(text) {
  return text.replace(/\[([^\]]+)\]\((\/[^)]*\/|[+-]?\d+(?:\.\d+)?|#[A-Za-z]+)\)/g, '$1');
}

export function splitForG2P(text, maxChars = 450) {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) return [trimmed];
  const sentences = trimmed.match(/[^.!?]+[.!?]+['"”’)\]]*[\s]*/g) ?? [trimmed];
  const parts = [];
  let current = '';
  for (const sentence of sentences) {
    if (current && current.length + sentence.length > maxChars) {
      parts.push(current.trim());
      current = sentence;
    } else {
      current += sentence;
    }
  }
  if (current.trim()) parts.push(current.trim());
  return parts.length ? parts : [trimmed];
}

/** Kokoro's context window is 510 phoneme tokens. Stay under it. */
export function splitPhonemes(phonemes, maxLen = 400) {
  let rest = phonemes.trim();
  if (rest.length <= maxLen) return rest ? [rest] : [];
  const parts = [];
  while (rest.length > maxLen) {
    const window = rest.slice(0, maxLen);
    let cut = Math.max(
      window.lastIndexOf('. '),
      window.lastIndexOf('? '),
      window.lastIndexOf('! '),
      window.lastIndexOf(', '),
      window.lastIndexOf(' '),
    );
    if (cut < 20) cut = maxLen - 1;
    parts.push(rest.slice(0, cut + 1).trim());
    rest = rest.slice(cut + 1).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

export function pronunciationFingerprint(root, shot) {
  const hash = createHash('sha256');
  hash.update(G2P_STAMP);
  const files = [join(root, 'pronunciation.json')];
  if (shot) files.push(join(root, 'shots', shot, 'pronunciation.json'));
  for (const file of files) hash.update(existsSync(file) ? readFileSync(file) : '');
  if (shot) {
    const manifestPath = join(root, 'shots', shot, `${shot}.scenes.json`);
    if (existsSync(manifestPath)) {
      const scenes = JSON.parse(readFileSync(manifestPath, 'utf8'));
      if (Array.isArray(scenes)) {
        for (const scene of scenes) {
          if (scene?.pronounce) hash.update(JSON.stringify(scene.pronounce));
        }
      }
    }
  }
  return hash.digest('hex');
}

/**
 * Argo's clip cache is keyed by the narration text, not by the dictionary.
 * When pronunciation files change, drop the cached wavs so the next render
 * speaks the new phonemes.
 */
export function bustClipCache(root, shot) {
  const next = pronunciationFingerprint(root, shot);
  const stampPath = join(root, '.argo', shot, 'g2p-stamp');
  const prev = existsSync(stampPath) ? readFileSync(stampPath, 'utf8').trim() : '';
  const clips = join(root, '.argo', shot, 'clips');
  let cleared = false;
  if (prev !== next && existsSync(clips)) {
    rmSync(clips, { recursive: true, force: true });
    cleared = true;
  }
  if (prev !== next) {
    mkdirSync(dirname(stampPath), { recursive: true });
    writeFileSync(stampPath, `${next}\n`);
  }
  return cleared;
}
