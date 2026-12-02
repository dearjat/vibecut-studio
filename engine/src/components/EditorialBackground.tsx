import React, { useMemo } from 'react';
import { AbsoluteFill, useCurrentFrame } from 'remotion';
import { getAudioFrame } from '../data/audioEnvelope';
import { HEIGHT, MoodMode, STYLE_PRESET, THEME, WIDTH } from '../data/storyData';
import { getBeatPulse } from '../utils/beatSync';

interface Particle {
  x: number;
  y: number;
  r: number;
  vx: number;
  vy: number;
  opacity: number;
  warm: boolean;
  soft: boolean;
}

export const EditorialBackground: React.FC<{ mood: MoodMode; globalFrame?: number }> = ({
  mood,
  globalFrame,
}) => {
  const localHook = useCurrentFrame();
  const frame = globalFrame ?? localHook;
  const env = getAudioFrame(frame);
  const pulse = getBeatPulse(frame, 14);
  const isLight = Boolean(THEME.isLight);

  const bgGradient = useMemo(() => {
    const preset: string = STYLE_PRESET;
    if (isLight) {
      return 'linear-gradient(168deg, #f4ebd9 0%, #eadcc3 55%, #deccb0 100%)';
    }
    if (preset === 'cyber_tech') {
      if (mood === 'crisis') return 'linear-gradient(168deg, #160916 0%, #0d162a 55%, #040911 100%)';
      return 'linear-gradient(168deg, #061321 0%, #091d33 55%, #040911 100%)';
    }
    if (preset === 'warm_story') {
      if (mood === 'crisis') return 'linear-gradient(168deg, #1a090a 0%, #1d100d 55%, #0c0706 100%)';
      return 'linear-gradient(168deg, #1b100b 0%, #2a1810 55%, #0e0806 100%)';
    }
    if (mood === 'crisis') return 'linear-gradient(168deg, #14080d 0%, #1b0e16 54%, #090b10 100%)';
    if (mood === 'euphoria' || mood === 'finale') return 'linear-gradient(168deg, #0c131d 0%, #17202d 54%, #21180e 100%)';
    return 'linear-gradient(168deg, #070b12 0%, #0e1724 54%, #080d16 100%)';
  }, [isLight, mood]);

  const glowColor =
    mood === 'crisis'
      ? 'rgba(224, 79, 79, 0.24)'
      : mood === 'euphoria' || mood === 'finale'
        ? `${THEME.gold}44`
        : `${THEME.amber}33`;

  const particles = useMemo<Particle[]>(() => {
    let s = 20261201;
    const rnd = () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
    return Array.from({ length: 38 }, () => ({
      x: rnd() * WIDTH,
      y: rnd() * HEIGHT,
      r: 1.8 + rnd() * 4.2,
      vx: (rnd() - 0.5) * 0.4,
      vy: 0.22 + rnd() * 0.55,
      opacity: 0.14 + rnd() * 0.42,
      warm: rnd() > 0.32,
      soft: rnd() > 0.72,
    }));
  }, []);

  const glowScale = 1 + pulse * 0.07;
  const gridOffset = (frame * 0.28) % 80;
  const cols = Math.ceil(WIDTH / 80) + 2;
  const rows = Math.ceil(HEIGHT / 80) + 1;

  return (
    <AbsoluteFill style={{ pointerEvents: 'none', overflow: 'hidden' }}>
      <div style={{ position: 'absolute', inset: 0, background: bgGradient }} />

      <div
        style={{
          position: 'absolute',
          left: '50%',
          top: '48%',
          width: Math.round(WIDTH * 0.85),
          height: Math.round(HEIGHT * 0.72),
          transform: `translate(-50%, -50%) scale(${glowScale.toFixed(3)})`,
          background: `radial-gradient(ellipse at center, ${glowColor} 0%, transparent 70%)`,
        }}
      />

      <svg
        width={WIDTH}
        height={HEIGHT}
        style={{ position: 'absolute', inset: 0, opacity: (isLight ? 0.09 : 0.055) + pulse * 0.025 }}
      >
        {Array.from({ length: cols }, (_, i) => {
          const x = i * 80 - gridOffset;
          return <line key={`vx-${i}`} x1={x} y1={0} x2={x} y2={HEIGHT} stroke={THEME.inkMuted} strokeWidth={1} />;
        })}
        {Array.from({ length: rows }, (_, i) => {
          const y = i * 80;
          return <line key={`hy-${i}`} x1={0} y1={y} x2={WIDTH} y2={y} stroke={THEME.inkMuted} strokeWidth={1} />;
        })}
      </svg>

      <svg width={WIDTH} height={HEIGHT} style={{ position: 'absolute', inset: 0 }}>
        {particles.map((p, idx) => {
          const px = ((p.x + frame * p.vx + Math.sin(frame * 0.015 + idx) * 14) % WIDTH + WIDTH) % WIDTH;
          const py = ((p.y + frame * p.vy) % HEIGHT + HEIGHT) % HEIGHT;
          const alpha = Math.min(0.85, p.opacity * (0.75 + (env.rms || 0.3) * 0.45));
          const col = p.warm ? THEME.amberBright : THEME.inkMuted;
          return p.soft ? (
            <g key={idx}>
              <circle cx={px} cy={py} r={p.r * 2.2} fill={col} opacity={alpha * 0.16} />
              <circle cx={px} cy={py} r={p.r} fill={col} opacity={alpha * 0.7} />
            </g>
          ) : (
            <circle key={idx} cx={px} cy={py} r={p.r * (1 + pulse * 0.16)} fill={col} opacity={alpha} />
          );
        })}
      </svg>

      <div
        style={{
          position: 'absolute',
          inset: 0,
          background: isLight
            ? 'radial-gradient(ellipse at center, rgba(0,0,0,0) 60%, rgba(120,80,35,0.22) 100%)'
            : 'radial-gradient(ellipse at center, rgba(0,0,0,0) 54%, rgba(3,5,9,0.72) 100%)',
        }}
      />
    </AbsoluteFill>
  );
};
