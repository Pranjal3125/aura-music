import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { SpotlightCue } from '../types';
import { connectorAt, isContinuousCue } from '../engine/wordSpotlight';

interface Props {
  cue?: SpotlightCue;
  songId: string;
  title: string;
  artist: string;
  caption: string;
  playing: boolean;
  readTime: () => number;
}

const typeface = 'Inter, system-ui, "Nirmala UI", sans-serif';
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
interface Label { rows: string[]; size: number; width: number; rtl: boolean }

function measure(ctx: CanvasRenderingContext2D, text: string, baseSize: number, width: number): Label {
  let size = baseSize;
  let rows: string[] = [];
  let longest = 0;
  while (true) {
    ctx.font = '650 ' + size + 'px ' + typeface;
    rows = [];
    let row = '';
    for (const word of text.split(/\s+/u)) {
      const combined = row ? row + ' ' + word : word;
      if (row && ctx.measureText(combined).width > width) { rows.push(row); row = word; }
      else row = combined;
    }
    if (row) rows.push(row);
    longest = Math.max(0, ...rows.map(value => ctx.measureText(value).width));
    if ((rows.length <= 3 && longest <= width) || size <= 16) break;
    size = Math.max(16, Math.floor(size * 0.84));
  }
  const rtl = /[\u0590-\u08ff\ufb1d-\ufefc]/u.test(text.match(/\p{L}/u)?.[0] || '');
  return { rows, size, width: Math.min(width, longest), rtl };
}

export const StarMapCanvas = memo(function StarMapCanvas(props: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const latest = useRef(props);
  latest.current = props;
  const redraw = useRef<() => void>(undefined);
  const [fallback, setFallback] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) { setFallback(true); return; }
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
    const labelCache = new Map<string, Label>();
    let width = 0, height = 0, frame = 0, visible = true, mounted = true;
    let previousSong = '', previousTime = -1, previousWall = 0, wasPlaying = false;
    let previousCue: SpotlightCue | undefined;
    let outgoing: SpotlightCue | undefined;

    function draw(now: number) {
      if (!ctx || !width || !height) return;
      const { cue, title, artist, playing, songId, readTime } = latest.current;
      const clock = readTime();
      const changed = cue?.index !== previousCue?.index || songId !== previousSong;
      const elapsed = clock - previousTime;
      const wallDelta = Math.max(0, now - previousWall) / 1000;
      if (changed) {
        outgoing = playing && wasPlaying && !calm.matches && songId === previousSong &&
          isContinuousCue(previousCue, cue, elapsed, wallDelta) ? previousCue : undefined;
      }
      if (!playing || calm.matches || elapsed < -0.035 || elapsed > wallDelta + 0.16) outgoing = undefined;
      previousSong = songId; previousCue = cue; previousTime = clock; previousWall = now; wasPlaying = playing;
      ctx.clearRect(0, 0, width, height);
      const margin = Math.min(34, width * 0.04);
      const maxWidth = Math.max(20, width - 2 * margin);
      const base = Math.round(clamp(Math.min(width * 0.113, height * 0.176), 24, 88));
      function anchor(text: string, x: number, y: number, isLine: boolean) {
        const key = (isLine ? 'line:' : 'word:') + text;
        let label = labelCache.get(key);
        if (!label) {
          const wrapWidth = isLine ? Math.min(maxWidth, width * 0.77) : maxWidth;
          label = measure(ctx!, text, isLine ? Math.round(base * 0.74) : base, wrapWidth);
          if (labelCache.size > 48) labelCache.clear();
          labelCache.set(key, label);
        }
        const labelHeight = Math.min(height - 18, label.size * 1.06 * label.rows.length);
        const padX = margin + label.width / 2;
        return {
          label, labelHeight,
          x: padX + Math.max(0, width - 2 * padX) * x,
          y: margin + labelHeight + 7 + Math.max(0, height - margin * 2 - labelHeight - 14) * y,
        };
      }
      function print(point: ReturnType<typeof anchor>, color: string, alpha = 1, scale = 1) {
        const { label, labelHeight, x, y } = point;
        ctx!.save();
        ctx!.translate(x, y - 9);
        ctx!.scale(scale, scale);
        ctx!.fillStyle = color; ctx!.globalAlpha = alpha;
        ctx!.font = '650 ' + label.size + 'px ' + typeface;
        ctx!.textAlign = 'center'; ctx!.textBaseline = 'top'; ctx!.direction = label.rtl ? 'rtl' : 'ltr';
        const lineHeight = labelHeight / Math.max(label.rows.length, 1);
        label.rows.forEach((row, n) => ctx!.fillText(row, 0, n * lineHeight - labelHeight, maxWidth));
        ctx!.restore();
      }
      if (!cue) {
        const center = anchor(title, 0.5, 0.5, true);
        print(center, '#f3d4a5');
        ctx.textAlign = 'center'; ctx.textBaseline = 'top'; ctx.fillStyle = '#b9ac9d';
        ctx.font = '500 ' + Math.max(12, Math.round(base * 0.24)) + 'px ' + typeface;
        ctx.fillText(artist, width / 2, center.y + 3, maxWidth);
        return;
      }
      const pos = (value: number) => calm.matches ? 0.5 : value;
      const current = anchor(cue.text, pos(cue.x), pos(cue.y), cue.unit === 'line');
      const age = Math.max(0, (clock - cue.start) * 1000);
      const duration = Math.max(0, (cue.end - cue.start) * 1000);
      const link = outgoing && connectorAt(age, duration);
      if (link && outgoing) {
        const from = anchor(outgoing.text, outgoing.x, outgoing.y, outgoing.unit === 'line');
        ctx.save(); ctx.globalAlpha = link.alpha; ctx.lineWidth = width < 600 ? 1 : 1.3;
        ctx.strokeStyle = '#dc9160'; ctx.beginPath(); ctx.moveTo(from.x, from.y);
        ctx.lineTo(from.x + (current.x - from.x) * link.extent, from.y + (current.y - from.y) * link.extent);
        ctx.stroke(); ctx.restore();
        print(from, '#c89e7b', link.alpha * 0.55, 0.66 + 0.14 * link.alpha);
      }
      const attack = playing && !calm.matches ? 1 - clamp(age / 150, 0, 1) : 0;
      print(current, attack > 0.5 ? '#fff1c9' : '#edc78e', 1, 1 - attack * 0.035);
      const radius = (width < 520 ? 4.3 : 5.5) * (1 + attack * 0.6);
      ctx.fillStyle = '#fa6048'; ctx.beginPath();
      ctx.moveTo(current.x, current.y - radius);
      ctx.quadraticCurveTo(current.x + radius * 0.08, current.y - radius * 0.1, current.x + radius, current.y);
      ctx.quadraticCurveTo(current.x + radius * 0.1, current.y + radius * 0.08, current.x, current.y + radius);
      ctx.quadraticCurveTo(current.x - radius * 0.08, current.y + radius * 0.1, current.x - radius, current.y);
      ctx.quadraticCurveTo(current.x - radius * 0.1, current.y - radius * 0.08, current.x, current.y - radius);
      ctx.fill();
      ctx.fillStyle = '#ffecc3'; ctx.fillRect(current.x - 1, current.y - 1, 2, 2);
      // The composition is static once the short connector and highlight have settled.
      if (playing && !calm.matches && age < Math.max(150, Math.min(280, duration * 0.5)) &&
          now - transitionStart < 480) frame = requestAnimationFrame(draw);
    }
    let transitionStart = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      if (!mounted || document.hidden || !visible) return;
      transitionStart = performance.now();
      draw(transitionStart);
    };
    const refresh = () => { previousCue = outgoing = undefined; wasPlaying = false; schedule(); };
    const resize = () => {
      width = canvas.clientWidth; height = canvas.clientHeight;
      const dpr = Math.min(window.devicePixelRatio || 1, 1.65);
      canvas.width = Math.max(1, Math.round(width * dpr)); canvas.height = Math.max(1, Math.round(height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0); labelCache.clear(); refresh();
    };
    const sizeObserver = new ResizeObserver(resize);
    const visibility = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; refresh(); });
    sizeObserver.observe(canvas); visibility.observe(canvas);
    document.addEventListener('visibilitychange', refresh); calm.addEventListener('change', refresh);
    void document.fonts?.ready.then(() => { if (mounted) { labelCache.clear(); refresh(); } });
    redraw.current = schedule; resize();
    return () => {
      mounted = false; cancelAnimationFrame(frame); sizeObserver.disconnect(); visibility.disconnect();
      document.removeEventListener('visibilitychange', refresh); calm.removeEventListener('change', refresh);
      redraw.current = undefined;
    };
  }, []);
  useLayoutEffect(() => { redraw.current?.(); }, [props.cue, props.playing, props.songId, props.title, props.artist]);

  return (
    <div className="scattered-stage" data-aura-star-map="true">
      <canvas ref={canvasRef} data-aura-stage-canvas="true" aria-hidden="true" />
      <p dir="auto" aria-live="polite" aria-atomic="true" className={fallback ? 'scattered-caption' : 'sr-only'}>
        {fallback ? props.cue?.text || props.title : props.caption || props.title}
      </p>
    </div>
  );
});
