// Picks the voice engine for a render.
// Kokoro (local, the default) goes through Misaki G2P.
// OpenAI and ElevenLabs are unchanged and do not use Misaki.

import { engines } from '@argo-video/cli';
import { MisakiKokoroEngine } from './kokoro-misaki.mjs';

export function createVoiceEngine(env = process.env) {
  const tts = (env.WEBSHOTS_TTS || '').trim().toLowerCase();
  if (tts === 'openai') {
    return engines.openai({ model: env.WEBSHOTS_OPENAI_MODEL || 'gpt-4o-mini-tts' });
  }
  if (tts === 'elevenlabs') return engines.elevenlabs();
  if (tts && tts !== 'kokoro') {
    throw new Error(`WEBSHOTS_TTS must be kokoro, openai, or elevenlabs (got "${env.WEBSHOTS_TTS}")`);
  }
  return new MisakiKokoroEngine({ shot: env.WEBSHOT || null });
}
