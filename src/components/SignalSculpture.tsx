import { memo, useEffect, useRef, useState, type RefObject } from 'react';
import type { AudioPulseState, SculptureForm, VibePalette } from '../types';
import { createSculptureRenderer, type SculptureFrame } from '../engine/sculptureRenderer';

export const FORMS = ['Knot', 'Ribbon', 'Bloom'] as const;
export type { SculptureForm } from '../types';
export const SIGNAL_PALETTE: VibePalette = { primary: '#b8a3ff', secondary: '#738df6', accent: '#eeeaff' };

interface SculptureProps {
  form: SculptureForm;
  palette?: VibePalette;
  pulseRef?: RefObject<AudioPulseState>;
  playing?: boolean;
}

export function ShapePicker({ form, onChange }: { form: SculptureForm; onChange: (form: SculptureForm) => void }) {
  return (
    <div className="form-switch" role="group" aria-label="Sculpture shape">
      {FORMS.map(shape => (
        <button type="button" key={shape} aria-pressed={shape === form} onClick={() => onChange(shape)}>{shape}</button>
      ))}
    </div>
  );
}

const stills = {
  Knot: new URL('../assets/sculptures/knot.webp', import.meta.url).href,
  Ribbon: new URL('../assets/sculptures/ribbon.webp', import.meta.url).href,
  Bloom: new URL('../assets/sculptures/bloom.webp', import.meta.url).href,
};

export const SignalSculpture = memo(function SignalSculpture({ form, palette = SIGNAL_PALETTE, pulseRef, playing = true }: SculptureProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [backend, setBackend] = useState<'webgl' | 'still'>('webgl');
  const live = useRef({ form, palette, playing, pulseRef });
  const invalidate = useRef<(() => void) | null>(null);
  const { primary, secondary, accent } = palette;

  useEffect(() => {
    live.current = { form, palette: { primary, secondary, accent }, playing, pulseRef };
    invalidate.current?.();
  }, [form, primary, secondary, accent, playing, pulseRef]);

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const canvas = el;
    let renderer: ReturnType<typeof createSculptureRenderer> = null;
    if (backend === 'webgl') {
      try { renderer = createSculptureRenderer(canvas); } catch { /* GPU unavailable here. */ }
      if (!renderer) { setBackend('still'); return; }
    }
    const ctx = backend === 'still' ? canvas.getContext('2d', { alpha: true }) : null;
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const coarse = window.matchMedia('(pointer: coarse)').matches;
    const lowPower = (navigator.hardwareConcurrency || 8) <= 4;
    const pointer = { yaw: 0, pitch: 0, hoverX: 0, hoverY: 0, id: -1, x: 0, y: 0 };
    let width = 0, height = 0, raf = 0, lastTick = 0, lastDraw = 0, phase = 0;
    let softX = 0, softY = 0, visible = true, active = true, invalid = true;
    let pressure = 0, quality = lowPower ? 1.05 : coarse ? 1.35 : 1.70;
    let poster: HTMLImageElement | undefined;
    let posterForm: SculptureForm | undefined;

    function changePoster(nextForm: SculptureForm) {
      poster?.removeEventListener('load', requestDraw);
      posterForm = nextForm;
      poster = new Image();
      poster.addEventListener('load', requestDraw);
      poster.src = stills[nextForm];
    }

    function draw() {
      if (!width || !height) return;
      const { form, palette, pulseRef } = live.current;
      if (renderer) {
        const frame: SculptureFrame = {
          form, palette, elapsed: phase,
          yaw: -0.15 + Math.sin(phase * 0.20) * 0.52 + softX,
          pitch: 0.13 + Math.cos(phase * 0.14) * 0.13 + softY,
          roll: -0.32 + Math.sin(phase * 0.16) * 0.075,
          pulse: motion.matches ? undefined : pulseRef?.current,
        };
        renderer.draw(frame);
      } else if (ctx) {
        if (posterForm !== form) changePoster(form);
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        if (poster?.complete && poster.naturalWidth) {
          const pulse = motion.matches ? 0 : (pulseRef?.current.bass ?? 0) * 0.035;
          const edge = Math.min(canvas.width, canvas.height) * (1 + pulse);
          ctx.save();
          ctx.translate(canvas.width * 0.5, canvas.height * 0.5);
          ctx.rotate(Math.sin(softX) * 0.12);
          ctx.scale(1 - Math.abs(Math.sin(softX)) * 0.10, 1 - Math.abs(Math.sin(softY)) * 0.10);
          ctx.drawImage(poster, -edge / 2, -edge / 2, edge, edge);
          ctx.restore();
        }
      }
    }

    function resize() {
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      if (!width || !height) return;
      const pixelBudget = lowPower || coarse ? 380_000 : 720_000;
      const dpr = Math.min(window.devicePixelRatio || 1, quality, Math.sqrt(pixelBudget / (width * height)));
      const w = Math.max(1, Math.round(width * dpr)), h = Math.max(1, Math.round(height * dpr));
      if (w !== canvas.width || h !== canvas.height) {
        canvas.width = w;
        canvas.height = h;
      }
      renderer?.resize(w, h);
      requestDraw();
    }

    function tick(now: number) {
      raf = 0;
      if (!visible || document.hidden || !active) return;
      const dt = lastTick ? now - lastTick : 16;
      lastTick = now;
      const moving = live.current.playing && !motion.matches && (!!renderer || !!live.current.pulseRef);
      const wantedX = pointer.yaw + pointer.hoverX, wantedY = pointer.pitch + pointer.hoverY;
      const settling = Math.abs(wantedX - softX) + Math.abs(wantedY - softY) > 0.002;
      const rate = lowPower || coarse || quality < 1.05 ? 30 : 60;
      if (invalid || now - lastDraw >= 1000 / rate - 1) {
        const frameDt = Math.min(0.05, Math.max(0, now - (lastDraw || now)) / 1000);
        if (moving) phase += frameDt;
        const response = motion.matches ? 1 : 1 - Math.exp(-Math.max(frameDt, 1 / 60) * 13);
        softX += (wantedX - softX) * response;
        softY += (wantedY - softY) * response;
        lastDraw = now;
        invalid = false;
        draw();
      }
      if (moving && renderer && quality > 0.8) {
        pressure = dt > 36 ? pressure + 1 : Math.max(0, pressure - 0.2);
        if (pressure > 10) {
          quality = Math.max(0.8, quality * 0.76);
          pressure = 0;
          resize();
        }
      }
      if ((moving || settling || invalid) && !raf) raf = requestAnimationFrame(tick);
    }

    function requestDraw() {
      invalid = true;
      if (active && visible && !document.hidden && !raf) raf = requestAnimationFrame(tick);
    }
    function visibility() {
      cancelAnimationFrame(raf);
      raf = 0;
      lastTick = lastDraw = 0;
      requestDraw();
    }
    function loseContext(event: Event) {
      event.preventDefault();
      setBackend('still');
    }
    function down(e: PointerEvent) {
      if (pointer.id >= 0 || e.button !== 0) return;
      pointer.id = e.pointerId;
      pointer.x = e.clientX;
      pointer.y = e.clientY;
      pointer.hoverX = pointer.hoverY = 0;
      if (canvas.isConnected) {
        try { canvas.setPointerCapture(e.pointerId); } catch { /* The pointer can already have been cancelled. */ }
      }
      canvas.style.cursor = 'grabbing';
    }
    function move(e: PointerEvent) {
      if (pointer.id === e.pointerId) {
        const span = Math.max(140, Math.min(width, height));
        pointer.yaw += (e.clientX - pointer.x) * 5 / span;
        pointer.pitch = Math.max(-1.28, Math.min(1.28, pointer.pitch + (e.clientY - pointer.y) * 3 / span));
        pointer.x = e.clientX;
        pointer.y = e.clientY;
      } else if (e.pointerType === 'mouse' && !motion.matches && pointer.id === -1) {
        const box = canvas.getBoundingClientRect();
        pointer.hoverX = ((e.clientX - box.left) / (box.width || 1) - 0.5) * 0.36;
        pointer.hoverY = ((e.clientY - box.top) / (box.height || 1) - 0.5) * 0.22;
      } else return;
      if (!raf) requestDraw();
    }
    function release(e: PointerEvent) {
      if (pointer.id !== e.pointerId) return;
      pointer.id = -1;
      if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
      canvas.style.cursor = 'grab';
    }
    function leave() {
      pointer.hoverX = pointer.hoverY = 0;
      requestDraw();
    }
    function key(e: KeyboardEvent) {
      switch (e.key) {
        case 'ArrowLeft': pointer.yaw -= 0.24; break;
        case 'ArrowRight': pointer.yaw += 0.24; break;
        case 'ArrowUp': pointer.pitch = Math.max(-1.28, pointer.pitch - 0.2); break;
        case 'ArrowDown': pointer.pitch = Math.min(1.28, pointer.pitch + 0.2); break;
        case 'Home': pointer.yaw = pointer.pitch = pointer.hoverX = pointer.hoverY = phase = 0; break;
        default: return;
      }
      e.preventDefault();
      e.stopPropagation();
      requestDraw();
    }
    invalidate.current = requestDraw;
    const sizing = new ResizeObserver(resize);
    const intersection = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      visibility();
    });
    sizing.observe(canvas);
    intersection.observe(canvas);
    resize();
    canvas.addEventListener('pointerdown', down);
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', release);
    canvas.addEventListener('pointercancel', release);
    canvas.addEventListener('lostpointercapture', release);
    canvas.addEventListener('pointerleave', leave);
    canvas.addEventListener('keydown', key);
    canvas.addEventListener('webglcontextlost', loseContext);
    document.addEventListener('visibilitychange', visibility);
    motion.addEventListener('change', visibility);
    return () => {
      active = false;
      invalidate.current = null;
      cancelAnimationFrame(raf);
      sizing.disconnect();
      intersection.disconnect();
      poster?.removeEventListener('load', requestDraw);
      canvas.removeEventListener('pointerdown', down);
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', release);
      canvas.removeEventListener('pointercancel', release);
      canvas.removeEventListener('lostpointercapture', release);
      canvas.removeEventListener('pointerleave', leave);
      canvas.removeEventListener('keydown', key);
      canvas.removeEventListener('webglcontextlost', loseContext);
      document.removeEventListener('visibilitychange', visibility);
      motion.removeEventListener('change', visibility);
      renderer?.dispose();
    };
  }, [backend]);

  return <canvas
    key={backend} ref={canvasRef} data-aura-sculpture={form} data-sculpture-renderer={backend}
    className="signal-canvas" role="img" tabIndex={0}
    aria-label={`${form} sculpture. Drag or use the arrow keys to rotate.`}
    style={{ cursor: 'grab', touchAction: 'pan-y' }}
  />;
});
