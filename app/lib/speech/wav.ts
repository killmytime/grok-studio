import type { WavFormat } from '../wav-stream-player';

/** Omit `dataLength` for a stream whose size is not known yet. */
export function wavHeader(format: Pick<WavFormat, 'channels' | 'sampleRate' | 'bitsPerSample'>, dataLength?: number): Buffer {
  const h = Buffer.alloc(44);
  const block = format.channels * (format.bitsPerSample / 8);
  h.write('RIFF', 0, 'latin1');
  h.writeUInt32LE(dataLength == null ? 0xffffffff : dataLength + 36, 4);
  h.write('WAVEfmt ', 8, 'latin1');
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(format.channels, 22);
  h.writeUInt32LE(format.sampleRate, 24);
  h.writeUInt32LE(format.sampleRate * block, 28);
  h.writeUInt16LE(block, 32);
  h.writeUInt16LE(format.bitsPerSample, 34);
  h.write('data', 36, 'latin1');
  h.writeUInt32LE(dataLength ?? 0xffffffff, 40);
  return h;
}

export function silence(format: Pick<WavFormat, 'channels' | 'sampleRate' | 'bitsPerSample'>, seconds: number): Buffer {
  const frames = Math.round(Math.max(0, Math.min(seconds, 5)) * format.sampleRate);
  return Buffer.alloc(frames * format.channels * (format.bitsPerSample / 8));
}

export function pcmSeconds(format: Pick<WavFormat, 'channels' | 'sampleRate' | 'bitsPerSample'>, bytes: number): number {
  return bytes / (format.sampleRate * format.channels * (format.bitsPerSample / 8));
}
