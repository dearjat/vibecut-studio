import React from 'react';
import { AbsoluteFill, interpolate, useVideoConfig } from 'remotion';
import { THEME } from '../data/storyData';

export type TransitionType =
  | 'none'
  | 'zoom-push'
  | 'shutter-left'
  | 'shutter-down'
  | 'split-curtain'
  | 'light-sweep'
  | 'iris-bloom'
  | 'film-slide';

export const TRANSITION_FRAMES = 10;

function easeOutQuart(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - c, 4);
}

interface SceneTransitionProps {
  type: TransitionType;
  localFrame: number;
  children: React.ReactNode;
}

export const SceneTransition: React.FC<SceneTransitionProps> = ({
  type,
  localFrame,
  children,
}) => {
  const { width, height } = useVideoConfig();

  if (type === 'none' || localFrame >= TRANSITION_FRAMES) {
    return <AbsoluteFill>{children}</AbsoluteFill>;
  }

  const rawP = Math.max(0, Math.min(1, localFrame / TRANSITION_FRAMES));
  const p = easeOutQuart(rawP);
  const edgeAlpha = interpolate(rawP, [0, 0.25, 1], [0.95, 0.78, 0]);
  const glowColor = THEME.amberBright;

  if (type === 'zoom-push') {
    const scale = interpolate(p, [0, 1], [1.12, 1]);
    return (
      <AbsoluteFill style={{ opacity: Math.min(1, p * 1.15), transform: `scale(${scale.toFixed(4)})` }}>
        {children}
      </AbsoluteFill>
    );
  }

  if (type === 'shutter-left') {
    const rightInset = (1 - p) * 100;
    const edgeX = p * width;
    return (
      <AbsoluteFill>
        <AbsoluteFill style={{ clipPath: `inset(0 ${rightInset.toFixed(2)}% 0 0)` }}>
          {children}
        </AbsoluteFill>
        <div
          style={{
            position: 'absolute',
            top: 0,
            bottom: 0,
            left: edgeX - 18,
            width: 36,
            opacity: edgeAlpha,
            background: `linear-gradient(90deg, transparent, ${glowColor}, transparent)`,
            pointerEvents: 'none',
          }}
        />
      </AbsoluteFill>
    );
  }

  if (type === 'shutter-down') {
    const bottomInset = (1 - p) * 100;
    const edgeY = p * height;
    return (
      <AbsoluteFill>
        <AbsoluteFill style={{ clipPath: `inset(0 0 ${bottomInset.toFixed(2)}% 0)` }}>
          {children}
        </AbsoluteFill>
        <div
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            top: edgeY - 14,
            height: 28,
            opacity: edgeAlpha,
            background: `linear-gradient(180deg, transparent, ${glowColor}, transparent)`,
            pointerEvents: 'none',
          }}
        />
      </AbsoluteFill>
    );
  }

  if (type === 'split-curtain') {
    const insetX = (1 - p) * 50;
    const leftEdge = (insetX / 100) * width;
    const rightEdge = ((100 - insetX) / 100) * width;
    return (
      <AbsoluteFill>
        <AbsoluteFill style={{ clipPath: `inset(0 ${insetX.toFixed(2)}% 0 ${insetX.toFixed(2)}%)` }}>
          {children}
        </AbsoluteFill>
        <div
          style={{
            position: 'absolute',
            top: 0,
            bottom: 0,
            left: leftEdge - 8,
            width: 16,
            opacity: edgeAlpha,
            backgroundColor: glowColor,
            pointerEvents: 'none',
          }}
        />
        <div
          style={{
            position: 'absolute',
            top: 0,
            bottom: 0,
            left: rightEdge - 8,
            width: 16,
            opacity: edgeAlpha,
            backgroundColor: glowColor,
            pointerEvents: 'none',
          }}
        />
      </AbsoluteFill>
    );
  }

  if (type === 'iris-bloom') {
    const radiusPct = p * 85;
    return (
      <AbsoluteFill style={{ clipPath: `circle(${radiusPct.toFixed(2)}% at 50% 50%)` }}>
        {children}
      </AbsoluteFill>
    );
  }

  if (type === 'film-slide') {
    const tx = interpolate(p, [0, 1], [width, 0]);
    return (
      <AbsoluteFill style={{ transform: `translateX(${tx.toFixed(1)}px)` }}>
        {children}
      </AbsoluteFill>
    );
  }

  const sweepX = interpolate(p, [0, 1], [-420, width + 320]);
  return (
    <AbsoluteFill>
      <AbsoluteFill style={{ opacity: p }}>{children}</AbsoluteFill>
      <div
        style={{
          position: 'absolute',
          top: -120,
          bottom: -120,
          left: sweepX,
          width: 440,
          opacity: edgeAlpha,
          transform: 'skewX(-18deg)',
          background: `linear-gradient(90deg, transparent, ${glowColor}99, transparent)`,
          pointerEvents: 'none',
        }}
      />
    </AbsoluteFill>
  );
};
