// WAV helpers matching what Argo expects from a TTS engine:
// mono, 32-bit IEEE float, 24 kHz.

export function createWavBuffer(samples, sampleRate = 24000) {
  const numChannels = 1;
  const bitsPerSample = 32;
  const bytesPerSample = bitsPerSample / 8;
  const dataSize = samples.length * bytesPerSample;
  const headerSize = 44;
  const buf = Buffer.alloc(headerSize + dataSize);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(headerSize + dataSize - 8, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(3, 20);
  buf.writeUInt16LE(numChannels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * numChannels * bytesPerSample, 28);
  buf.writeUInt16LE(numChannels * bytesPerSample, 32);
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < samples.length; i++) buf.writeFloatLE(samples[i], headerSize + i * bytesPerSample);
  return buf;
}

export function readWavSamples(wav) {
  if (wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('not a WAV file');
  }
  const audioFormat = wav.readUInt16LE(20);
  const numChannels = wav.readUInt16LE(22);
  const sampleRate = wav.readUInt32LE(24);
  const bitsPerSample = wav.readUInt16LE(34);
  let offset = 12;
  let dataOffset = 0;
  let dataSize = 0;
  while (offset < wav.length - 8) {
    const id = wav.toString('ascii', offset, offset + 4);
    const size = wav.readUInt32LE(offset + 4);
    if (id === 'data') {
      dataOffset = offset + 8;
      dataSize = size === 0xFFFFFFFF || size > wav.length - dataOffset ? wav.length - (offset + 8) : size;
      break;
    }
    offset += 8 + size;
  }
  if (!dataOffset) throw new Error('WAV has no data chunk');
  const bytesPerSample = bitsPerSample / 8;
  const count = Math.floor(dataSize / bytesPerSample / numChannels);
  const samples = new Float32Array(count);
  if (audioFormat === 3 && bitsPerSample === 32) {
    for (let i = 0; i < count; i++) samples[i] = wav.readFloatLE(dataOffset + i * bytesPerSample);
  } else {
    throw new Error(`unexpected WAV format ${audioFormat}/${bitsPerSample}`);
  }
  return { samples, sampleRate, durationMs: (count / sampleRate) * 1000 };
}

export function concatSamples(chunks, sampleRate, gapMs = 0) {
  if (chunks.length === 0) return new Float32Array(0);
  if (chunks.length === 1) return chunks[0];
  const gap = Math.round((gapMs / 1000) * sampleRate);
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0) + gap * (chunks.length - 1);
  const out = new Float32Array(total);
  let offset = 0;
  for (let i = 0; i < chunks.length; i++) {
    out.set(chunks[i], offset);
    offset += chunks[i].length;
    if (i < chunks.length - 1) offset += gap;
  }
  return out;
}

export function rms(samples) {
  if (!samples.length) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / samples.length);
}
