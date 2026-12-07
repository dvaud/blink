// End-of-break chimes: three custom-synthesised acoustic chimes bundled as small MP3s (kalimba,
// marimba, felt piano) plus Blink's original two-note Web Audio sine chime ("classic"). They mark
// the end of a break, when the user's eyes are (hopefully) not on the screen.

import type { BreakChime } from "../lib/api";
import feltPianoUrl from "./chimes/felt-piano.mp3";
import kalimbaUrl from "./chimes/kalimba.mp3";
import marimbaUrl from "./chimes/marimba.mp3";

/** The chimes the user can pick, in the order shown in Settings (default first). */
export const CHIME_OPTIONS: readonly { value: BreakChime; label: string }[] = [
  { value: "kalimba", label: "Kalimba" },
  { value: "marimba", label: "Marimba" },
  { value: "feltPiano", label: "Felt piano" },
  { value: "classic", label: "Classic" },
];

type SampleChime = Exclude<BreakChime, "classic">;

const SAMPLE_URLS: Record<SampleChime, string> = {
  kalimba: kalimbaUrl,
  marimba: marimbaUrl,
  feltPiano: feltPianoUrl,
};

/** Gain applied to the bundled MP3s so their perceived loudness matches the soft classic chime. */
const SAMPLE_GAIN = 0.55;
/** Fade-out when a new preview interrupts one still ringing, in seconds. */
const INTERRUPT_FADE_S = 0.015;

/** Classic chime: frequency in Hz and start time in seconds (E5, then A5). */
const CLASSIC_NOTES: [number, number][] = [
  [659.25, 0],
  [880, 0.18],
];
const CLASSIC_PEAK = 0.12;
const SILENT = 0.0001;

let context: AudioContext | null = null;
const buffers = new Map<SampleChime, Promise<AudioBuffer>>();
let playToken = 0;
let stopCurrent: (() => void) | null = null;

function audioContext(): AudioContext {
  context ??= new AudioContext();
  // Webviews may start the context suspended; never await resume (it can stall without an audio device).
  if (context.state === "suspended") void context.resume().catch(() => {});
  return context;
}

function loadBuffer(audio: AudioContext, kind: SampleChime): Promise<AudioBuffer> {
  const cached = buffers.get(kind);
  if (cached) return cached;
  const pending = fetch(SAMPLE_URLS[kind])
    .then((response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status} loading ${kind} chime`);
      return response.arrayBuffer();
    })
    .then((bytes) => audio.decodeAudioData(bytes))
    .catch((err) => {
      buffers.delete(kind);
      throw err;
    });
  buffers.set(kind, pending);
  return pending;
}

function stopActive(): void {
  const stop = stopCurrent;
  stopCurrent = null;
  stop?.();
}

function playClassic(audio: AudioContext): void {
  const start = audio.currentTime + 0.03;
  const master = audio.createGain();
  master.gain.setValueAtTime(1, start);
  master.connect(audio.destination);

  const oscillators: OscillatorNode[] = [];
  for (const [frequency, at] of CLASSIC_NOTES) {
    const oscillator = audio.createOscillator();
    const gain = audio.createGain();
    oscillator.type = "sine";
    oscillator.frequency.value = frequency;
    // A quick, click-free attack and a long, bell-like decay.
    gain.gain.setValueAtTime(SILENT, start + at);
    gain.gain.exponentialRampToValueAtTime(CLASSIC_PEAK, start + at + 0.02);
    gain.gain.exponentialRampToValueAtTime(SILENT, start + at + 1.2);
    oscillator.connect(gain).connect(master);
    oscillator.start(start + at);
    oscillator.stop(start + at + 1.25);
    oscillators.push(oscillator);
  }

  stopCurrent = () => {
    const now = audio.currentTime;
    master.gain.cancelScheduledValues(now);
    master.gain.setValueAtTime(master.gain.value, now);
    master.gain.linearRampToValueAtTime(0, now + INTERRUPT_FADE_S);
    for (const osc of oscillators) {
      try {
        osc.stop(now + INTERRUPT_FADE_S + 0.01);
      } catch {
        // Already stopped.
      }
    }
  };
}

function playSample(audio: AudioContext, buffer: AudioBuffer): void {
  const start = audio.currentTime + 0.02;
  const source = audio.createBufferSource();
  const gain = audio.createGain();
  source.buffer = buffer;
  gain.gain.setValueAtTime(SAMPLE_GAIN, start);
  source.connect(gain).connect(audio.destination);
  source.start(start);

  let stopped = false;
  const cleanup = () => {
    if (stopped) return;
    stopped = true;
    const now = audio.currentTime;
    gain.gain.cancelScheduledValues(now);
    gain.gain.setValueAtTime(gain.gain.value, now);
    gain.gain.linearRampToValueAtTime(0, now + INTERRUPT_FADE_S);
    try {
      source.stop(now + INTERRUPT_FADE_S + 0.01);
    } catch {
      // Already stopped.
    }
  };
  source.onended = () => {
    stopped = true;
    if (stopCurrent === cleanup) stopCurrent = null;
  };
  stopCurrent = cleanup;
}

/** Warms the decoded audio buffer ahead of time so the break-end chime starts with zero latency. */
export function preloadChime(kind: BreakChime): void {
  if (kind === "classic") return;
  try {
    void loadBuffer(audioContext(), kind).catch(() => {});
  } catch {
    // Webview has no AudioContext; `chime()` will report it if called.
  }
}

/** Plays the chosen chime, fading out any earlier chime still ringing. Rejects without audio. */
export async function chime(kind: BreakChime = "kalimba"): Promise<void> {
  const my = ++playToken;
  stopActive();
  const audio = audioContext();
  if (kind === "classic") {
    playClassic(audio);
    return;
  }
  const buffer = await loadBuffer(audio, kind);
  // A newer preview or chime was requested while this sample was loading.
  if (my !== playToken) return;
  playSample(audio, buffer);
}

/** Test helper: resets cached audio context and decoded buffers between test cases. */
export function resetChimeForTests(): void {
  stopActive();
  playToken = 0;
  context = null;
  buffers.clear();
}
