import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ChevronDown } from 'lucide-react';

interface DisclosureProps {
  label: string;
  icon: ReactNode;
  text?: string;
  group: string;
  children: ReactNode;
  className?: string;
  disabled?: boolean;
}

export function StageDisclosure({ label, icon, text, group, children, className = '', disabled }: DisclosureProps) {
  const id = useId();
  const root = useRef<HTMLDetailsElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const details = root.current;
    if (!open || !details) return;
    if (disabled) { details.open = false; return; }
    function dismiss(event: PointerEvent | FocusEvent) {
      if (event.target instanceof Node && !details!.contains(event.target)) details!.open = false;
    }
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
    };
  }, [open, disabled]);
  const close = () => {
    if (!root.current) return;
    root.current.open = false;
    root.current.querySelector('summary')?.focus({ preventScroll: true });
  };
  return (
    <details className={'stage-disclosure ' + className} name="aura-stage-disclosures" ref={root}
      onToggle={e => setOpen(e.currentTarget.open)}
      onKeyDown={e => { if (e.key === 'Escape' && root.current?.open) { e.stopPropagation(); close(); } }}>
      <summary role="button" aria-label={label} title={label} aria-controls={id} aria-expanded={open}>
        {icon}{text && <span>{text}</span>}{text && <ChevronDown className="stage-chevron" size={13} />}
      </summary>
      <div id={id} className="stage-disclosure-panel" role="group" aria-label={group}
        onClick={e => {
          const button = e.target instanceof Element && e.target.closest('button');
          if (button && !button.hasAttribute('data-keep-open')) close();
        }}>
        {children}
      </div>
    </details>
  );
}

interface SeekProps {
  duration: number;
  disabled: boolean;
  fillRef: RefObject<HTMLDivElement | null>;
  rangeRef: RefObject<HTMLInputElement | null>;
  timeRef: RefObject<HTMLSpanElement | null>;
  onSeek: (sec: number) => void;
  format: (sec: number) => string;
}

export function StageSeekBar({ duration, disabled, fillRef, rangeRef, timeRef, onSeek, format }: SeekProps) {
  const tooltip = useRef<HTMLSpanElement>(null);
  return (
    <div className="stage-timeline">
      <span ref={timeRef}>0:00</span>
      <div className="stage-scrubber" data-aura-seekbar="true"
        onClick={e => {
          if (disabled || e.target === rangeRef.current) return;
          const rect = e.currentTarget.getBoundingClientRect();
          const fraction = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
          onSeek(duration * fraction);
        }}
        onPointerMove={e => {
          if (disabled || e.pointerType !== 'mouse' || !tooltip.current) return;
          const rect = e.currentTarget.getBoundingClientRect();
          const fraction = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
          tooltip.current.textContent = format(duration * fraction);
          tooltip.current.style.left = (fraction * 100) + '%';
          tooltip.current.hidden = false;
        }}
        onPointerLeave={() => { if (tooltip.current) tooltip.current.hidden = true; }}>
        <div className="stage-rail"><div ref={fillRef} className="stage-level" /></div>
        <input ref={rangeRef} type="range" aria-label="Seek playback" min={0} max={duration || 1}
          step={0.1} defaultValue={0} disabled={disabled}
          onChange={e => onSeek(Number(e.currentTarget.value))} className="seek-control" />
        <span ref={tooltip} className="stage-seek-value" hidden />
      </div>
      <span>{format(duration)}</span>
    </div>
  );
}
