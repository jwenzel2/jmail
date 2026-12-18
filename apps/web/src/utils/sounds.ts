import type { BuiltinSound } from '@jmail/shared';
import { soundUrl } from '../api/sounds';

/**
 * Notification sounds. Built-ins are synthesized with the Web Audio API (no
 * audio assets to ship or license); uploaded sounds are fetched once from the
 * API and cached as object URLs.
 *
 * Browsers only allow audio after the user has interacted with the page, and
 * an AudioContext created before that starts suspended. unlockAudio() runs on
 * the first click or key press so the context is running by the time mail
 * arrives, including when the tab is in the background. A blocked play() is
 * ignored rather than surfaced.
 */

export const BUILTIN_SOUND_LABELS: Record<BuiltinSound, string> = {
  chime: 'Chime',
  ding: 'Ding',
  pop: 'Pop',
  bell: 'Bell',
};

let context: AudioContext | null = null;
function audioContext(): AudioContext | null {
  if (typeof window === 'undefined' || !('AudioContext' in window)) return null;
  context ??= new AudioContext();
  return context;
}

/** Creates and starts the audio context; call from a user gesture. */
export function unlockAudio(): void {
  const ctx = audioContext();
  if (ctx && ctx.state !== 'running') void ctx.resume().catch(() => undefined);
}

/** Resolves true once the context is running, or false if it can't start now. */
async function ensureRunning(ctx: AudioContext): Promise<boolean> {
  if (ctx.state === 'running') return true;
  // resume() stays pending (rather than rejecting) until a user gesture, so
  // give up quickly: a chime that plays later, on the next click, is wrong.
  await Promise.race([
    ctx.resume().catch(() => undefined),
    new Promise((resolve) => setTimeout(resolve, 500)),
  ]);
  return (ctx.state as AudioContextState) === 'running';
}

/** One decaying sine partial. */
function tone(
  ctx: AudioContext,
  out: AudioNode,
  {
    freq,
    start,
    duration,
    gain,
    endFreq,
  }: {
    freq: number;
    start: number;
    duration: number;
    gain: number;
    endFreq?: number;
  },
) {
  const osc = ctx.createOscillator();
  const amp = ctx.createGain();
  const t0 = ctx.currentTime + start;
  osc.type = 'sine';
  osc.frequency.setValueAtTime(freq, t0);
  if (endFreq) osc.frequency.exponentialRampToValueAtTime(endFreq, t0 + duration);
  amp.gain.setValueAtTime(0.0001, t0);
  amp.gain.exponentialRampToValueAtTime(gain, t0 + 0.01);
  amp.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
  osc.connect(amp).connect(out);
  osc.start(t0);
  osc.stop(t0 + duration + 0.05);
}

const BUILTINS: Record<BuiltinSound, (ctx: AudioContext, out: AudioNode) => void> = {
  chime: (ctx, out) => {
    tone(ctx, out, { freq: 1318.5, start: 0, duration: 0.5, gain: 0.5 });
    tone(ctx, out, { freq: 1975.5, start: 0.12, duration: 0.7, gain: 0.4 });
  },
  ding: (ctx, out) => {
    tone(ctx, out, { freq: 1046.5, start: 0, duration: 0.9, gain: 0.55 });
    tone(ctx, out, { freq: 2093, start: 0, duration: 0.5, gain: 0.15 });
  },
  pop: (ctx, out) => {
    tone(ctx, out, { freq: 700, endFreq: 180, start: 0, duration: 0.12, gain: 0.7 });
  },
  bell: (ctx, out) => {
    for (const [ratio, gain, duration] of [
      [1, 0.45, 1.6],
      [2.76, 0.2, 1.0],
      [5.4, 0.1, 0.6],
    ] as const) {
      tone(ctx, out, { freq: 523.25 * ratio, start: 0, duration, gain });
    }
    tone(ctx, out, { freq: 659.25, start: 0.35, duration: 1.4, gain: 0.35 });
  },
};

async function playBuiltin(name: string, volume: number): Promise<void> {
  const make = BUILTINS[name as BuiltinSound];
  const ctx = audioContext();
  if (!make || !ctx || !(await ensureRunning(ctx))) return;
  const master = ctx.createGain();
  master.gain.value = Math.max(0, Math.min(1, volume));
  master.connect(ctx.destination);
  make(ctx, master);
}

const uploadedUrls = new Map<string, Promise<string>>();

function uploadedUrl(id: string): Promise<string> {
  let url = uploadedUrls.get(id);
  if (!url) {
    url = fetch(soundUrl(id), { credentials: 'include' }).then(async (res) => {
      if (!res.ok) throw new Error(`sound ${id}: ${res.status}`);
      return URL.createObjectURL(await res.blob());
    });
    url.catch(() => uploadedUrls.delete(id));
    uploadedUrls.set(id, url);
  }
  return url;
}

/** Drops a cached uploaded sound (after it is deleted). */
export function forgetSound(id: string): void {
  const url = uploadedUrls.get(id);
  uploadedUrls.delete(id);
  void url?.then(URL.revokeObjectURL, () => undefined);
}

/** Plays `builtin:<name>` or an uploaded sound id at `volume` (0–1). Never throws. */
export async function playSound(soundId: string, volume: number): Promise<void> {
  try {
    if (soundId.startsWith('builtin:')) {
      await playBuiltin(soundId.slice('builtin:'.length), volume);
      return;
    }
    const audio = new Audio(await uploadedUrl(soundId));
    audio.volume = Math.max(0, Math.min(1, volume));
    await audio.play();
  } catch {
    /* autoplay blocked, sound deleted, or decode failure: stay silent */
  }
}
