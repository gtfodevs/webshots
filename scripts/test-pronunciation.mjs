#!/usr/bin/env node
// Pronunciation checks: dictionary handling, Misaki G2P, and Kokoro synthesis.
// The first Kokoro run downloads the voice model.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MisakiKokoroEngine, sanitizePhonemes } from '../lib/kokoro-misaki.mjs';
import { phonemize, shutdown } from '../lib/misaki-client.mjs';
import {
  applyLexicon,
  bustClipCache,
  entriesFromObject,
  lexiconForUtterance,
  splitPhonemes,
  stripPronunciationMarkup,
} from '../lib/pronounce.mjs';
import { createVoiceEngine } from '../lib/voice-engine.mjs';
import { readWavSamples, rms } from '../lib/wav.mjs';

let failed = 0;
async function check(name, fn) {
  try {
    await fn();
    console.log(`  ok  ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  FAIL  ${name}`);
    console.error(`        ${err.stack || err.message}`);
  }
}

function lexicon(entries, british = false) {
  return (text) => applyLexicon(text, entries, { british });
}

await check('phoneme override wraps a word in Misaki syntax', () => {
  const say = lexicon([{ key: 'Kokoro', value: '/kˈOkəɹO/' }]);
  assert.equal(say('Kokoro speaks.'), '[Kokoro](/kˈOkəɹO/) speaks.');
});

await check('an alias replaces the word, and a longer name wins', () => {
  const say = lexicon([
    { key: 'York', value: 'yawk' },
    { key: 'New York', value: 'new york city' },
    { key: 'nginx', value: 'engine x' },
  ]);
  assert.equal(say('nginx in New York.'), 'engine x in new york city.');
});

await check('inline overrides are left untouched', () => {
  const say = lexicon([{ key: 'Kokoro', value: '/kˈOkəɹO/' }]);
  const text = '[Kokoro](/kˈOkəɹO/) loves Kokoro';
  assert.equal(say(text), '[Kokoro](/kˈOkəɹO/) loves [Kokoro](/kˈOkəɹO/)');
});

await check('a word is not replaced inside a longer word', () => {
  const say = lexicon([{ key: 'API', value: '/ˌeɪpiˈaɪ/' }]);
  assert.equal(say('The API, not RAPID.'), 'The [API](/ˌeɪpiˈaɪ/), not RAPID.');
});

await check('accent-specific overrides stay on their accent', () => {
  const entries = [{ key: 'tomato', value: { us: '/təmˈeɪtoʊ/', gb: '/təmˈɑːtəʊ/' } }];
  assert.equal(applyLexicon('a tomato', entries, { british: false }), 'a [tomato](/təmˈeɪtoʊ/)');
  assert.equal(applyLexicon('a tomato', entries, { british: true }), 'a [tomato](/təmˈɑːtəʊ/)');
  const gbOnly = [{ key: 'tomato', value: { gb: '/təmˈɑːtəʊ/' } }];
  assert.equal(applyLexicon('a tomato', gbOnly, { british: false }), 'a tomato');
});

await check('stress and flag overrides use Misaki syntax', () => {
  const say = lexicon([{ key: 'present', value: '1' }, { key: '2020', value: '#a' }]);
  assert.equal(say('present in 2020'), '[present](1) in [2020](#a)');
});

await check('subtitles drop the phoneme markup and keep the word', () => {
  const raw = 'Meet [Kokoro](/kˈOkəɹO/) at 1.';
  assert.equal(stripPronunciationMarkup(raw), 'Meet Kokoro at 1.');
});

await check('comment keys in a dictionary are ignored', () => {
  const entries = entriesFromObject({ $comment: 'notes', words: { nginx: 'engine x' } });
  assert.deepEqual(entries, [{ key: 'nginx', value: 'engine x' }]);
});

await check('shot and scene dictionaries override the project', () => {
  const root = mkdtempSync(join(tmpdir(), 'webshot-lex-'));
  writeFileSync(join(root, 'pronunciation.json'), JSON.stringify({ Xylox: '/zˈIlɑks/', Brand: '/bɹˈænd/' }));
  mkdirSync(join(root, 'shots', 'demo'), { recursive: true });
  writeFileSync(join(root, 'shots', 'demo', 'pronunciation.json'), JSON.stringify({ Brand: '/bɹˈɛnd/' }));
  const text = 'Xylox from Brand.';
  writeFileSync(join(root, 'shots', 'demo', 'demo.scenes.json'), JSON.stringify([
    { scene: 'one', text, pronounce: { Xylox: '/zˈaɪlɑks/' } },
    { scene: 'two', text: 'Other line.', pronounce: { Xylox: '/nˈoʊ/' } },
  ]));
  const entries = lexiconForUtterance(text, { root, shot: 'demo' });
  const spoken = applyLexicon(text, entries, { british: false });
  assert.equal(spoken, '[Xylox](/zˈaɪlɑks/) from [Brand](/bɹˈɛnd/).');
});

await check('changing the dictionary clears cached voice clips', () => {
  const root = mkdtempSync(join(tmpdir(), 'webshot-cache-'));
  const shot = 'demo';
  mkdirSync(join(root, 'shots', shot), { recursive: true });
  mkdirSync(join(root, '.argo', shot, 'clips'), { recursive: true });
  writeFileSync(join(root, '.argo', shot, 'clips', 'old.wav'), 'stale');
  writeFileSync(join(root, 'shots', shot, `${shot}.scenes.json`), '[]');
  assert.equal(bustClipCache(root, shot), true);
  assert.equal(bustClipCache(root, shot), false);
  writeFileSync(join(root, 'pronunciation.json'), '{"A":"/eɪ/"}');
  mkdirSync(join(root, '.argo', shot, 'clips'), { recursive: true });
  writeFileSync(join(root, '.argo', shot, 'clips', 'old.wav'), 'stale');
  assert.equal(bustClipCache(root, shot), true);
});

await check('long phoneme strings split inside the Kokoro window', () => {
  const phonemes = Array.from({ length: 30 }, () => 'həˈloʊ.').join(' ');
  const parts = splitPhonemes(phonemes, 40);
  assert.ok(parts.length > 1);
  assert.ok(parts.every((part) => part.length <= 40));
});

await check('unknown phoneme characters are dropped', () => {
  const { text, dropped } = sanitizePhonemes('həlˈoʊ?', new Set(['h', 'ə', 'l', 'ˈ', 'o']));
  assert.equal(text, 'həlˈo');
  assert.deepEqual(dropped, ['ʊ', '?']);
});

await check('OpenAI and ElevenLabs stay on their own engines', () => {
  assert.equal(createVoiceEngine({ WEBSHOTS_TTS: 'openai', WEBSHOT: 'x' }).describe().engine, 'openai');
  assert.equal(createVoiceEngine({ WEBSHOTS_TTS: 'openai', WEBSHOTS_OPENAI_MODEL: 'tts-1' }).describe().model, 'tts-1');
  assert.equal(createVoiceEngine({ WEBSHOTS_TTS: 'elevenlabs' }).describe().engine, 'elevenlabs');
  assert.equal(createVoiceEngine({ WEBSHOT: 'demo' }).describe().g2p, 'misaki');
  assert.equal(createVoiceEngine({ WEBSHOTS_TTS: 'kokoro' }).describe().g2p, 'misaki');
  assert.throws(() => createVoiceEngine({ WEBSHOTS_TTS: 'nope' }), /kokoro, openai, or elevenlabs/);
});

const GOLDEN = '[Misaki](/misˈɑki/) is a G2P engine designed for [Kokoro](/kˈOkəɹO/) models.';

await check('Misaki honors inline phonemes and its own dictionary', async () => {
  const phonemes = await phonemize(GOLDEN, { british: false });
  assert.equal(phonemes, 'misˈɑki ɪz ɐ ʤˈitəpˈi ˈɛnʤən dəzˈInd fɔɹ kˈOkəɹO mˈɑdᵊlz.');
});

await check('heteronyms follow part of speech', async () => {
  const readPresent = await phonemize('Please read this note.');
  const readPast = await phonemize('The note was read aloud.');
  assert.ok(readPresent.includes('ɹˈid'), readPresent);
  assert.ok(readPast.includes('ɹˈɛd'), readPast);
  const windNoun = await phonemize('The wind is strong.');
  const windVerb = await phonemize('Wind the clock tonight.');
  assert.ok(windNoun.includes('wˈɪnd'), windNoun);
  assert.ok(windVerb.includes('wˈInd'), windVerb);
  const recordNoun = await phonemize('Play the record.');
  const recordVerb = await phonemize('Record the show.');
  assert.ok(recordNoun.includes('ɹˈɛkəɹd'), recordNoun);
  assert.ok(recordVerb.includes('ɹəkˈɔɹd'), recordVerb);
});

await check('numbers, money, abbreviations, and acronyms are expanded', async () => {
  assert.equal(await phonemize('The year is 2024.'), 'ðə jˈɪɹ ɪz twˈɛnti twˈɛnti fˈɔɹ.');
  assert.equal(await phonemize('It costs $2.50 today.'), 'ˌɪt kˈɔsts tˈu dˈɑləɹz ænd fˈɪfti sˈɛnts tədˈA.');
  const pi = await phonemize('Pi is 3.14.');
  assert.ok(pi.includes('pYnt'), pi);
  assert.ok(!(await phonemize('Dr. Smith lives on 5th street.')).match(/\d/));
  const api = await phonemize('The API returns JSON.');
  assert.ok(api.includes('ˌApˌiˈI'), api);
  assert.equal(await phonemize('NASA launched a rocket.'), 'nˈæsə lˈɔnʧt ɐ ɹˈɑkət.');
});

await check('punctuation is kept as a pause, and unknown words fall back to eSpeak', async () => {
  const paused = await phonemize('Wait. Then go!');
  assert.ok(paused.includes('.') && paused.includes('!'), paused);
  const ood = await phonemize('The quuxzorple bloomed overnight.');
  assert.match(ood, /kw/);
  assert.doesNotMatch(ood, /quuxzorple/i);
  assert.doesNotMatch(ood, /❓/);
});

await check('British and American phonemes differ', async () => {
  const us = await phonemize('I ate a tomato yesterday.', { british: false });
  const gb = await phonemize('I ate a tomato yesterday.', { british: true });
  assert.ok(us.includes('təmˈATO'), us);
  assert.ok(gb.includes('təmˈɑːtQ'), gb);
  assert.notEqual(us, gb);
});

await check('a project dictionary reaches Misaki', async () => {
  const text = applyLexicon('Use Xylox today.', [{ key: 'Xylox', value: '/zˈIlɑks/' }]);
  const phonemes = await phonemize(text);
  assert.ok(phonemes.includes('zˈIlɑks'), phonemes);
});

console.log('Synthesizing with Kokoro (the voice model downloads on first use)...');

await check('Kokoro speaks Misaki phonemes, including a custom override', async () => {
  const engine = new MisakiKokoroEngine();
  const plain = await engine.generate('Please read this note aloud.', { voice: 'am_michael', speed: 1 });
  const overridden = await engine.generate('[Xylox](/zˈIlɑks/) is ready.', { voice: 'am_michael', speed: 1 });
  for (const wav of [plain, overridden]) {
    const { samples, sampleRate, durationMs } = readWavSamples(wav);
    let peak = 0;
    for (const sample of samples) {
      assert.ok(Number.isFinite(sample));
      peak = Math.max(peak, Math.abs(sample));
    }
    assert.equal(sampleRate, 24000);
    assert.ok(durationMs > 400 && durationMs < 12_000, `duration ${durationMs}`);
    assert.ok(rms(samples) > 0.01 && rms(samples) < 0.5, `rms ${rms(samples)}`);
    assert.ok(peak > 0.05 && peak < 2, `peak ${peak}`);
  }
  const hash = (buf) => createHash('sha256').update(buf).digest('hex');
  assert.notEqual(hash(plain), hash(overridden));
  const slower = await engine.generate('Please read this note aloud.', { voice: 'am_michael', speed: 0.8 });
  assert.ok(readWavSamples(slower).durationMs > readWavSamples(plain).durationMs);
});

await check('a British voice gets British phonemes through the engine', async () => {
  const engine = new MisakiKokoroEngine();
  const phonemes = await engine.phonemesFor('I ate a tomato yesterday.', true);
  assert.ok(phonemes.join(' ').includes('təmˈɑːtQ'), phonemes.join(' '));
  const wav = await engine.generate('I ate a tomato yesterday.', { voice: 'bm_george' });
  const { durationMs, samples } = readWavSamples(wav);
  assert.ok(durationMs > 400, `duration ${durationMs}`);
  assert.ok(rms(samples) > 0.01);
});

await check('the engine applies a shot dictionary before synthesis', async () => {
  const root = mkdtempSync(join(tmpdir(), 'webshot-engine-'));
  const shot = 'demo';
  mkdirSync(join(root, 'shots', shot), { recursive: true });
  const text = 'Xylox ships today.';
  writeFileSync(join(root, 'shots', shot, 'pronunciation.json'), JSON.stringify({ Xylox: '/kˈOkəɹO/' }));
  writeFileSync(join(root, 'shots', shot, `${shot}.scenes.json`), JSON.stringify([{ scene: 'one', text }]));
  const engine = new MisakiKokoroEngine({ root, shot });
  const withDict = await engine.phonemesFor(text, false);
  const bare = new MisakiKokoroEngine({ root: mkdtempSync(join(tmpdir(), 'webshot-bare-')), shot: null });
  const without = await bare.phonemesFor(text, false);
  assert.ok(withDict.join(' ').includes('kˈOkəɹO'), withDict.join(' '));
  assert.ok(!without.join(' ').includes('kˈOkəɹO'), without.join(' '));
});

await shutdown();

if (failed) {
  console.error(`\n${failed} pronunciation check(s) failed.`);
  process.exit(1);
}
console.log('\nPronunciation checks passed.');
