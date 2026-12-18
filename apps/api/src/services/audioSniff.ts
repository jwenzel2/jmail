import type { SoundMimeType } from '@jmail/shared';

const ascii = (bytes: Uint8Array, offset: number, text: string): boolean =>
  bytes.length >= offset + text.length &&
  [...text].every((ch, i) => bytes[offset + i] === ch.charCodeAt(0));

/**
 * Identifies an audio file from its leading bytes. The browser-declared type
 * of an upload is never trusted: this decides what is stored and served, so a
 * renamed HTML or script file is rejected rather than served as audio.
 */
export function sniffAudio(bytes: Uint8Array): SoundMimeType | null {
  if (ascii(bytes, 0, 'ID3')) return 'audio/mpeg';
  // MPEG audio frame sync: 11 set bits.
  if (bytes.length >= 2 && bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0) {
    return 'audio/mpeg';
  }
  if (ascii(bytes, 0, 'OggS')) return 'audio/ogg';
  if (ascii(bytes, 0, 'RIFF') && ascii(bytes, 8, 'WAVE')) return 'audio/wav';
  if (ascii(bytes, 0, 'fLaC')) return 'audio/flac';
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x1a &&
    bytes[1] === 0x45 &&
    bytes[2] === 0xdf &&
    bytes[3] === 0xa3
  ) {
    return 'audio/webm';
  }
  // ISO base media (M4A/MP4/AAC): "ftyp" box at offset 4.
  if (ascii(bytes, 4, 'ftyp')) return 'audio/mp4';
  return null;
}
