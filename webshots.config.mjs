import { defineConfig } from '@argo-video/cli';
import { createVoiceEngine } from './lib/voice-engine.mjs';

// Rendering settings for every shot. `npm run render -- <name>` sets WEBSHOT.
const shot = process.env.WEBSHOT;
if (!shot) throw new Error('WEBSHOT is not set. Render with: npm run render -- <name>');

// Voice engine: local Kokoro by default, with Misaki doing the pronunciation.
// Set WEBSHOTS_TTS=openai (needs OPENAI_API_KEY) or WEBSHOTS_TTS=elevenlabs
// (needs ELEVENLABS_API_KEY) for a cloud voice, and WEBSHOTS_VOICE to pick the voice.
const tts = (process.env.WEBSHOTS_TTS || '').trim().toLowerCase();
const defaultVoice = process.env.WEBSHOTS_VOICE || (tts === 'openai' ? 'alloy' : 'am_michael');

export default defineConfig({
  baseURL: 'http://webshot.local',
  demosDir: `shots/${shot}`,
  outputDir: 'out/.argo',
  tts: { defaultVoice, defaultSpeed: 1.0, engine: createVoiceEngine() },
  video: {
    width: 1280,
    height: 720,
    fps: 30,
    browser: 'chromium',
    captureMode: 'jpeg-stitch',
    deviceScaleFactor: 2,
  },
  export: { encoder: 'cpu', preset: 'slow', crf: 18, audio: { loudnorm: true } },
});
