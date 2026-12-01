// A soft two-note chime, synthesised with Web Audio so the app ships no sound files. It marks
// the end of a break, when the user's eyes are (hopefully) not on the screen.

/** Frequency in Hz and start time in seconds: E5, then A5. */
const NOTES: [number, number][] = [
  [659.25, 0],
  [880, 0.18],
];
const PEAK = 0.12;
const SILENT = 0.0001;

let context: AudioContext | null = null;

/** Plays the chime. Throws when the webview has no audio. */
export function chime(): void {
  context ??= new AudioContext();
  const audio = context;
  // Webviews may start the context suspended; the notes below wait for it.
  if (audio.state === "suspended") void audio.resume().catch(() => {});

  const start = audio.currentTime + 0.03;
  for (const [frequency, at] of NOTES) {
    const oscillator = audio.createOscillator();
    const gain = audio.createGain();
    oscillator.type = "sine";
    oscillator.frequency.value = frequency;
    // A quick, click-free attack and a long, bell-like decay.
    gain.gain.setValueAtTime(SILENT, start + at);
    gain.gain.exponentialRampToValueAtTime(PEAK, start + at + 0.02);
    gain.gain.exponentialRampToValueAtTime(SILENT, start + at + 1.2);
    oscillator.connect(gain).connect(audio.destination);
    oscillator.start(start + at);
    oscillator.stop(start + at + 1.25);
  }
}
