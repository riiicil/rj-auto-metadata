/**
 * Lightweight offline Web Audio API completion chime (zero external audio files).
 * Safely no-ops in headless environments or when AudioContext is unavailable.
 */

let sharedAudioCtx = null;

function getAudioContext() {
  const AudioCtx = globalThis.window?.AudioContext || globalThis.window?.webkitAudioContext || globalThis.AudioContext;
  if (typeof AudioCtx !== 'function') {
    return null;
  }
  if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
    sharedAudioCtx = new AudioCtx();
  }
  return sharedAudioCtx;
}

function scheduleTone(ctx, { freq, startOffset, duration, peakGain, type = 'sine' }) {
  const now = ctx.currentTime + startOffset;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);

  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.exponentialRampToValueAtTime(peakGain, now + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + duration + 0.02);
}

/**
 * Play a subtle completion chime ('success' = warm 2-note ascending; 'neutral' = soft gentle tone).
 */
export function playCompletionSound(tone = 'success') {
  try {
    const ctx = getAudioContext();
    if (!ctx) {
      return false;
    }
    if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
      void ctx.resume().catch(() => {});
    }
    if (tone === 'success') {
      // Warm 2-note ascending chime (C5 -> E5)
      scheduleTone(ctx, { freq: 523.25, startOffset: 0, duration: 0.18, peakGain: 0.075, type: 'sine' });
      scheduleTone(ctx, { freq: 659.25, startOffset: 0.11, duration: 0.28, peakGain: 0.085, type: 'triangle' });
    } else {
      // Softer neutral tone for partial_failed / failed / stopped
      scheduleTone(ctx, { freq: 440.0, startOffset: 0, duration: 0.16, peakGain: 0.055, type: 'sine' });
      scheduleTone(ctx, { freq: 392.0, startOffset: 0.12, duration: 0.22, peakGain: 0.05, type: 'sine' });
    }
    return true;
  } catch {
    return false;
  }
}
