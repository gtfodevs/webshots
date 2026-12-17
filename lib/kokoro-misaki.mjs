// Kokoro synthesis with Misaki English G2P.
//
// kokoro-js speaks from phoneme ids. Its built-in phonemizer is eSpeak and
// does not understand Misaki's [word](/phonemes/) overrides. Misaki is the
// G2P Kokoro was trained with, so this engine asks Misaki for phonemes and
// only then runs the Kokoro ONNX model.

import { phonemize } from './misaki-client.mjs';
import {
  applyLexicon,
  lexiconForUtterance,
  splitForG2P,
  splitPhonemes,
} from './pronounce.mjs';
import { ROOT } from './serve.mjs';
import { concatSamples, createWavBuffer } from './wav.mjs';

const MODEL_ID = 'onnx-community/Kokoro-82M-v1.0-ONNX';

function alphabetOf(tokenizer) {
  const vocab = tokenizer?.model?.vocab;
  if (!Array.isArray(vocab)) return null;
  return new Set(vocab.filter((token) => typeof token === 'string' && token.length > 0 && token !== '$'));
}

function takeSamples(audio) {
  const samples = audio?.audio ?? audio?.data;
  if (!(samples instanceof Float32Array) || samples.length === 0) {
    throw new Error('kokoro-js returned unexpected audio');
  }
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const value = samples[i];
    if (!Number.isFinite(value)) throw new Error('Kokoro returned non-finite audio');
    const abs = Math.abs(value);
    if (abs > peak) peak = abs;
  }
  if (peak > 4) throw new Error(`Kokoro audio peaked at ${peak.toFixed(2)}, which is not usable`);
  return { samples: new Float32Array(samples), sampleRate: audio.sampling_rate || 24000 };
}

export function sanitizePhonemes(phonemes, alphabet) {
  if (!alphabet) return { text: phonemes, dropped: [] };
  const dropped = [];
  let text = '';
  for (const ch of phonemes) {
    if (alphabet.has(ch)) text += ch;
    else dropped.push(ch);
  }
  return { text: text.replace(/ +/g, ' ').trim(), dropped };
}

export class MisakiKokoroEngine {
  constructor(options = {}) {
    this.modelId = options.modelId || MODEL_ID;
    // The q8 ONNX weights are not stable: the same phonemes come back at a
    // different level each call, sometimes as spikes or NaNs. fp32 is repeatable.
    this.dtype = options.dtype || 'fp32';
    this.device = options.device ?? null;
    this.root = options.root || ROOT;
    this.shot = options.shot ?? null;
    this.tts = null;
    this.initPromise = null;
  }

  describe() {
    return { engine: 'kokoro', g2p: 'misaki', model: this.modelId, dtype: this.dtype };
  }

  async getTTS() {
    if (this.tts) return this.tts;
    if (!this.initPromise) {
      this.initPromise = (async () => {
        let KokoroTTS;
        try {
          ({ KokoroTTS } = await import('kokoro-js'));
        } catch (err) {
          this.initPromise = null;
          throw new Error(`Kokoro is not installed (${err.message}). Run npm run setup.`);
        }
        console.log(`Loading Kokoro voice model (${this.modelId})...`);
        try {
          this.tts = await KokoroTTS.from_pretrained(this.modelId, {
            dtype: this.dtype,
            device: this.device,
          });
        } catch (err) {
          this.initPromise = null;
          throw new Error(
            `Failed to initialize Kokoro (model ${this.modelId}). ` +
            `The first run downloads the voice model. ${err.message}`,
          );
        }
        return this.tts;
      })();
    }
    return this.initPromise;
  }

  async phonemesFor(text, british) {
    const shot = this.shot ?? process.env.WEBSHOT ?? null;
    const lexicon = lexiconForUtterance(text, { root: this.root, shot });
    const prepared = applyLexicon(text, lexicon, { british });
    const parts = [];
    for (const piece of splitForG2P(prepared)) {
      const phonemes = await phonemize(piece, { british });
      if (!phonemes.trim()) throw new Error('Misaki returned empty phonemes');
      parts.push(...splitPhonemes(phonemes));
    }
    if (!parts.length) throw new Error('Misaki returned empty phonemes');
    return parts;
  }

  async synthesizePhonemes(tts, phonemeChunks, voice, speed) {
    const alphabet = alphabetOf(tts.tokenizer);
    const audios = [];
    let sampleRate = 24000;
    for (const phonemes of phonemeChunks) {
      const { text, dropped } = sanitizePhonemes(phonemes, alphabet);
      if (dropped.length) {
        const shown = [...new Set(dropped)].map((ch) => `U+${ch.codePointAt(0).toString(16).toUpperCase()}`).join(' ');
        console.warn(`webshots: dropped phoneme characters Kokoro cannot speak: ${shown}`);
      }
      if (!text) throw new Error('phonemes were empty after filtering to the Kokoro alphabet');
      const { input_ids } = tts.tokenizer(text, { truncation: true });
      const audio = await tts.generate_from_ids(input_ids, { voice, speed });
      const taken = takeSamples(audio);
      sampleRate = taken.sampleRate || sampleRate;
      audios.push(taken.samples);
    }
    return createWavBuffer(concatSamples(audios, sampleRate, 160), sampleRate);
  }

  async synthesizeText(tts, text, voice, speed) {
    const chunks = splitForG2P(text, 500);
    const audios = [];
    let sampleRate = 24000;
    for (const chunk of chunks) {
      const audio = await tts.generate(chunk, { voice, speed });
      const taken = takeSamples(audio);
      sampleRate = taken.sampleRate || sampleRate;
      audios.push(taken.samples);
    }
    return createWavBuffer(concatSamples(audios, sampleRate, 160), sampleRate);
  }

  async generate(text, options = {}) {
    const spoken = text?.trim();
    if (!spoken) throw new Error('TTS text must not be empty');
    const voice = options.voice || 'am_michael';
    const speed = options.speed ?? 1;
    const british = voice.startsWith('b') || options.lang === 'en-gb' || options.lang === 'b';
    const tts = await this.getTTS();
    tts._validate_voice(voice);
    let phonemeChunks;
    try {
      phonemeChunks = await this.phonemesFor(spoken, british);
    } catch (err) {
      if (/must be a JSON object|could not read /.test(err.message)) throw err;
      console.warn(`webshots: Misaki G2P failed (${err.message}). Using Kokoro's built-in phonemizer for this line.`);
      return this.synthesizeText(tts, spoken, voice, speed);
    }
    return this.synthesizePhonemes(tts, phonemeChunks, voice, speed);
  }
}
