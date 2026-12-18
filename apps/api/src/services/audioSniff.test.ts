import { describe, expect, it } from 'vitest';
import { sniffAudio } from './audioSniff.js';

const bytes = (...parts: (string | number[])[]) =>
  Uint8Array.from(
    parts.flatMap((p) => (typeof p === 'string' ? [...p].map((c) => c.charCodeAt(0)) : p)),
  );

describe('sniffAudio', () => {
  it('recognizes common audio containers', () => {
    expect(sniffAudio(bytes('ID3', [3, 0]))).toBe('audio/mpeg');
    expect(sniffAudio(bytes([0xff, 0xfb, 0x90]))).toBe('audio/mpeg');
    expect(sniffAudio(bytes('OggS', [0]))).toBe('audio/ogg');
    expect(sniffAudio(bytes('RIFF', [0, 0, 0, 0], 'WAVE'))).toBe('audio/wav');
    expect(sniffAudio(bytes('fLaC'))).toBe('audio/flac');
    expect(sniffAudio(bytes([0x1a, 0x45, 0xdf, 0xa3]))).toBe('audio/webm');
    expect(sniffAudio(bytes([0, 0, 0, 0x20], 'ftypM4A '))).toBe('audio/mp4');
  });

  it('rejects non-audio content', () => {
    expect(sniffAudio(bytes('<html><script>'))).toBeNull();
    expect(sniffAudio(bytes('RIFF', [0, 0, 0, 0], 'AVI '))).toBeNull();
    expect(sniffAudio(bytes('plain text'))).toBeNull();
    expect(sniffAudio(new Uint8Array())).toBeNull();
  });
});
