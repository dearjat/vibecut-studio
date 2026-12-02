import { interpolate } from 'remotion';
import { getAudioFrame, KICK_FRAMES, SWELL_FRAMES } from '../data/audioEnvelope';

export interface SceneProps {
  localFrame: number;
  globalFrame: number;
}

export function getBeatPulse(frame: number, decayFrames = 14): number {
  let peakImpulse = 0;

  for (let i = 0; i < KICK_FRAMES.length; i++) {
    const dt = frame - KICK_FRAMES[i];
    if (dt >= 0 && dt <= decayFrames) {
      const attack = Math.min(1, (dt + 1) / 3);
      const val = attack * Math.exp((-dt / decayFrames) * 3.2);
      if (val > peakImpulse) peakImpulse = val;
    }
  }

  for (let i = 0; i < SWELL_FRAMES.length; i++) {
    const dt = frame - SWELL_FRAMES[i];
    if (dt >= 0 && dt <= decayFrames * 2) {
      const attack = Math.min(1, (dt + 1) / 4);
      const val = 0.65 * attack * Math.exp((-dt / (decayFrames * 2)) * 2.6);
      if (val > peakImpulse) peakImpulse = val;
    }
  }

  return Math.min(1, peakImpulse);
}

export function getFlashAlpha(
  frame: number,
  hitFrames: number[],
  durationFrames = 12,
  maxAlpha = 0.35
): number {
  let alpha = 0;
  for (let i = 0; i < hitFrames.length; i++) {
    const dt = frame - hitFrames[i];
    if (dt >= 0 && dt < durationFrames) {
      const a = interpolate(dt, [0, durationFrames], [maxAlpha, 0], {
        extrapolateLeft: 'clamp',
        extrapolateRight: 'clamp',
      });
      if (a > alpha) alpha = a;
    }
  }
  return alpha;
}

export function getShockwaveProgress(
  frame: number,
  hitFrames: number[],
  durationFrames = 30
): number {
  let best = -1;
  for (let i = 0; i < hitFrames.length; i++) {
    const dt = frame - hitFrames[i];
    if (dt >= 0 && dt <= durationFrames) {
      best = dt / durationFrames;
    }
  }
  return best;
}

export function progressBetween(frame: number, start: number, end: number): number {
  if (end <= start) return frame >= start ? 1 : 0;
  return interpolate(frame, [start, end], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
}

export function easeOutCubic(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - c, 3);
}

export function easeOutBack(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(c - 1, 3) + c1 * Math.pow(c - 1, 2);
}

export function beatProgress(
  globalFrame: number,
  triggerFrame: number,
  durationFrames = 14
): number {
  if (globalFrame < triggerFrame) return 0;
  return Math.min(1, (globalFrame - triggerFrame) / Math.max(1, durationFrames));
}

export function getHitAccent(
  globalFrame: number,
  hitFrames: number[],
  decayFrames = 14
): number {
  let peak = 0;
  for (let i = 0; i < hitFrames.length; i++) {
    const dt = globalFrame - hitFrames[i];
    if (dt >= 0 && dt <= decayFrames) {
      const val = Math.exp((-dt / decayFrames) * 3.4);
      if (val > peak) peak = val;
    }
  }
  return peak;
}

export function getKickStep(frame: number, startFrame = 0, endFrame = Infinity): {
  count: number;
  framesSinceLast: number;
  beatFrac: number;
} {
  let count = 0;
  let last = startFrame;
  let next = endFrame;
  for (let i = 0; i < KICK_FRAMES.length; i++) {
    const kf = KICK_FRAMES[i];
    if (kf >= startFrame && kf <= endFrame) {
      if (kf <= frame) {
        count++;
        last = kf;
      } else {
        next = kf;
        break;
      }
    }
  }
  const framesSinceLast = Math.max(0, frame - last);
  const span = Math.max(12, next - last);
  return {
    count,
    framesSinceLast,
    beatFrac: Math.min(1, framesSinceLast / span),
  };
}

export function getEnergyLevel(frame: number): number {
  const f = getAudioFrame(frame);
  return Math.min(1, Math.max(0, (f.rms || 0.3) * 0.7 + (f.kick || 0) * 0.5));
}
