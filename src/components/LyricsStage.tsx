import React, { useEffect, useRef } from 'react';
import { Disc3, Radio, Search, Sparkles } from 'lucide-react';
import { AudioPulseState, LyricLine, SongItem, VibeBlueprint } from '../types';
import { CanvasLyricMode, CosmosLyricsCanvas } from './CosmosLyricsCanvas';
import { AppleUiLyricsStage } from './AppleUiLyricsStage';
import { FisheyeLyricsStage } from './FisheyeLyricsStage';
import { ShapePicker, SignalSculpture, type SculptureForm } from './SignalSculpture';
import { getWordVisualIcon, type LyricPhase } from '../services/lyricSync';
import { getSpotlightCue, getStageCues } from '../engine/wordSpotlight';
import { StarMapCanvas } from './StarMapCanvas';
import { startCanvasFrames } from '../engine/canvasFrames';

interface LyricsStageProps {
  sculptureForm?: SculptureForm;
  onFormChange?: (form: SculptureForm) => void;
  controlsVisible?: boolean;
  song: SongItem;
  lyrics: LyricLine[];
  lyricsLoading: boolean;
  activeLineIdx: number;
  activeWordIdx: number;
  upcomingLineIdx: number;
  secondsUntilNext: number;
  phase: LyricPhase;
  blueprint: VibeBlueprint;
  isPlaying: boolean;
  visualIcons: boolean;
  audioPulseRef: React.MutableRefObject<AudioPulseState>;
  onJumpToTime?: (sec: number) => void;
  onOpenLyricsSearch?: () => void;
}

const CANVAS_WORLDS: readonly string[] = [
  'constellation',
  'branches',
  'web',
  'tunnel',
  'mirror',
  'glitch',
];

function fmtCountdown(sec: number): string {
  const s = Math.max(0, Math.ceil(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export const LyricsStage: React.FC<LyricsStageProps> = React.memo(({
  sculptureForm = 'Knot',
  onFormChange,
  controlsVisible = true,
  song,
  lyrics: sourceLyrics,
  lyricsLoading,
  activeLineIdx,
  activeWordIdx: wordIndex,
  upcomingLineIdx,
  secondsUntilNext,
  phase,
  blueprint,
  isPlaying,
  visualIcons,
  audioPulseRef,
  onJumpToTime,
  onOpenLyricsSearch,
}) => {
  const domPulseRef = useRef<HTMLDivElement | null>(null);
  const { primary, secondary, accent } = blueprint.palette;
  const style = blueprint.lyricStyle;
  const lyrics = getStageCues(sourceLyrics, song.source, style);
  const activeWordIdx = wordIndex >= 0 && lyrics[activeLineIdx]?.wordTiming === 'estimated' ? 0 : wordIndex;

  const isDomReactiveWorld =
    style === 'kinetic' || style === 'liquid' || style === 'editorial' || style === 'codestyle';
  const hasActiveDomLine = isDomReactiveWorld && Boolean(lyrics[activeLineIdx]);

  useEffect(() => {
    const target = domPulseRef.current;
    if (!target || !hasActiveDomLine || !isPlaying) return;
    let visible = true;
    let lastSc = -1;
    let lastTy = -999;
    const fps = window.matchMedia('(pointer: coarse)').matches ? 30 : 60;
    const frames = startCanvasFrames((_now, _delta, moving) => {
      if (!moving) { target.style.removeProperty('transform'); lastSc = -1; return; }
      const p = audioPulseRef.current;
      const voc = p.vocal ?? p.mid;
      const sc = Math.round((1 + p.beat * 0.02 + voc * 0.008) * 160) / 160;
      const ty = Math.round((-p.beat * 2.4) * 4) / 4;
      if (sc !== lastSc || ty !== lastTy) {
        lastSc = sc;
        lastTy = ty;
        target.style.transform = `translate3d(0, ${ty.toFixed(2)}px, 0) scale(${sc.toFixed(4)})`;
      }
    }, fps, () => visible);
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      frames.refresh();
    });
    observer.observe(target);
    return () => {
      observer.disconnect();
      frames.stop();
      target.style.removeProperty('transform');
    };
  }, [style, hasActiveDomLine, isPlaying, audioPulseRef]);

  const hasLyrics = lyrics.length > 0;
  const currentLine = hasLyrics && activeLineIdx >= 0 ? lyrics[activeLineIdx] : null;
  const prevLine = hasLyrics && activeLineIdx > 0 ? lyrics[activeLineIdx - 1] : null;
  const nextLine =
    hasLyrics && activeLineIdx >= 0 && activeLineIdx < lyrics.length - 1 ? lyrics[activeLineIdx + 1] : null;
  const nextLine2 =
    hasLyrics && activeLineIdx >= 0 && activeLineIdx < lyrics.length - 2 ? lyrics[activeLineIdx + 2] : null;

  const upcomingLine =
    hasLyrics && upcomingLineIdx >= 0 && upcomingLineIdx < lyrics.length
      ? lyrics[upcomingLineIdx]
      : null;
  const upcomingLine2 =
    hasLyrics && upcomingLineIdx >= 0 && upcomingLineIdx + 1 < lyrics.length
      ? lyrics[upcomingLineIdx + 1]
      : null;

  const isCanvasWorld = CANVAS_WORLDS.includes(style);
  const isLiveStream = song.source === 'live_tab' || song.source === 'live_mic';
  const showLiveOnlyCard = isLiveStream && !hasLyrics;

  if (style === 'star_map' && hasLyrics) {
    const cue = phase === 'active' ? getSpotlightCue(lyrics, song.id, activeLineIdx, activeWordIdx) : undefined;
    return <><StarMapCanvas cue={cue} songId={song.id} title={song.title} artist={song.artist}
      caption={currentLine?.text || upcomingLine?.text || song.title} playing={isPlaying}
      readTime={() => {
        if (!cue) return -1;
        const pulse = audioPulseRef.current;
        const progress = cue.unit === 'line' ? pulse.lineProgress : pulse.wordProgress;
        return cue.start + Math.min(1, Math.max(0, progress)) * (cue.end - cue.start);
      }} />{!sourceLyrics.length && <span className="stage-demo-cues">Demo cues</span>}</>;
  }

  if (style === 'sculpture') {
    const line = currentLine || upcomingLine;
    return (
      <section className="sculpture-stage" aria-label="Signal sculpture">
        <div className="stage-sculpture-art">
          <div className="stage-orbit" aria-hidden="true" />
          <SignalSculpture form={sculptureForm} palette={blueprint.palette} pulseRef={audioPulseRef} playing={isPlaying} />
        </div>
        <div className="sculpture-caption">
          <span className="sculpture-credit"><i style={{ backgroundColor: primary }} />{line ? song.title : song.artist}</span>
          {currentLine ? (
            <p key={currentLine.start} className="sculpture-line">{currentLine.words.map((word, i) => (
              <span key={i} style={{ color: i === activeWordIdx ? primary : undefined }} className={i > activeWordIdx ? 'unsung' : ''}>{word.text}{' '}</span>
            ))}</p>
          ) : <p className="sculpture-line">{upcomingLine?.text || song.title}</p>}
          {line && !currentLine && secondsUntilNext > 0 && <small>Vocals in {fmtCountdown(secondsUntilNext)}</small>}
          {!hasLyrics && !lyricsLoading && song.source !== 'demo' && onOpenLyricsSearch &&
            <button onClick={onOpenLyricsSearch} className="sculpture-find"><Search size={13} /> Find lyrics</button>}
        </div>
        {onFormChange && <div className="stage-shapes" style={{ visibility: controlsVisible ? 'visible' : 'hidden' }}>
          <ShapePicker form={sculptureForm} onChange={onFormChange} />
        </div>}
      </section>
    );
  }

  // Flagship Viral Reel Mode: Apple UI (iMessage + Apple Pay + Dynamic Island + Frosted Cards)
  if (hasLyrics && style === 'apple_ui') {
    return (
      <AppleUiLyricsStage
        song={song}
        lyrics={lyrics}
        activeLineIdx={activeLineIdx}
        activeWordIdx={activeWordIdx}
        upcomingLineIdx={upcomingLineIdx}
        secondsUntilNext={secondsUntilNext}
        phase={phase}
        blueprint={blueprint}
        isPlaying={isPlaying}
        visualIcons={visualIcons}
        audioPulseRef={audioPulseRef}
        onJumpToTime={onJumpToTime}
      />
    );
  }

  const lineProgPct =
    currentLine && currentLine.words.length && activeWordIdx >= 0
      ? ((activeWordIdx + 1) / currentLine.words.length) * 100
      : 0;

  const showCanvasBg = isCanvasWorld && !showLiveOnlyCard;

  return (
    <div data-line-cue={currentLine?.wordTiming === 'estimated' || undefined}
      className={`relative z-10 w-full h-full flex flex-col items-center justify-center select-none ${
        !hasLyrics ? 'px-6 text-center' : 'px-6 sm:px-12 pt-14 pb-28'
      }`}
    >
      {/* Keep the visual canvas mounted between lyric states. */}
      {showCanvasBg && (
        <CosmosLyricsCanvas
          mode={style as CanvasLyricMode}
          isPlaying={isPlaying}
          lyrics={lyrics}
          activeLineIdx={activeLineIdx}
          activeWordIdx={activeWordIdx}
          palette={blueprint.palette}
          audioPulseRef={audioPulseRef}
          particleMode={blueprint.particles}
        />
      )}

      {!hasLyrics && (
        <section className="stage-empty-lyrics" aria-label="Lyrics status">
          <div className="stage-empty-art">
            {song.artworkUrl || showCanvasBg ? (
              <>
                <Disc3 size={30} aria-hidden="true" />
                {song.artworkUrl && <img key={song.artworkUrl} src={song.artworkUrl} alt="" decoding="async"
                  onError={event => { event.currentTarget.hidden = true; }} />}
              </>
            ) : <SignalSculpture form={sculptureForm} palette={blueprint.palette} pulseRef={audioPulseRef} playing={isPlaying} />}
          </div>
          <div className="stage-empty-copy">
            <p className="stage-empty-status" role="status">
              {isLiveStream && <Radio size={13} aria-hidden="true" />}
              {lyricsLoading ? 'Syncing lyrics...' : isLiveStream ? 'Live input' :
                song.source === 'demo' ? 'Original instrumental' : 'Synced lyrics unavailable'}
            </p>
            <h2 dir="auto">{song.title}</h2>
            <p className="stage-empty-artist" dir="auto">{song.artist}</p>
            {!lyricsLoading && song.source !== 'demo' && onOpenLyricsSearch && (
              <button type="button" onClick={onOpenLyricsSearch}>
                <Search size={14} aria-hidden="true" />
                {isLiveStream ? 'Sync Lyrics to Live Audio' : 'Find / Sync Lyrics Manually'}
              </button>
            )}
          </div>
        </section>
      )}

      {/* OUTRO HOLD FOR NON-APPLE-UI, NON-CANVAS MODES */}
      {hasLyrics && !currentLine && !upcomingLine && !isCanvasWorld && (
        <div className="relative z-10 w-full max-w-xl flex flex-col items-center text-center space-y-3 animate-panel-in">
          <div className="text-[10px] font-mono-code uppercase tracking-[0.26em] text-white/40">
            Outro · {song.title}
          </div>
          <div
            className="font-display text-2xl sm:text-4xl font-bold text-white/80 leading-snug"
            style={{ textShadow: `0 0 28px ${primary}66` }}
          >
            {lyrics[lyrics.length - 1]?.text}
          </div>
        </div>
      )}

      {/* INTRO / INTERLUDE OVERLAY FOR NON-APPLE-UI MODES SO LYRICS ARE ALWAYS VISIBLE */}
      {hasLyrics && !currentLine && upcomingLine && (
        <div className="relative z-10 w-full max-w-2xl flex flex-col items-center text-center space-y-6 animate-panel-in">
          <div className="oled-surface rounded-3xl p-5 sm:p-6 flex items-center gap-4 border border-white/15 max-w-md w-full">
            <div
              className="w-16 h-16 rounded-2xl overflow-hidden bg-zinc-900 shrink-0 border border-white/15"
              style={{ boxShadow: `0 0 24px ${primary}44` }}
            >
              {song.artworkUrl ? (
                <img src={song.artworkUrl} alt={song.title} className="w-full h-full object-cover" />
              ) : (
                <Disc3 className="w-8 h-8 m-4 text-white/30 animate-vinyl-spin" />
              )}
            </div>
            <div className="flex-1 min-w-0 text-left">
              <div className="text-[10px] font-mono-code uppercase tracking-widest text-white/45 flex items-center gap-1.5">
                <Sparkles className="w-3 h-3" style={{ color: primary }} />
                <span>
                  {phase === 'intro' ? 'INTRO' : 'INTERLUDE'} · VOCALS IN {fmtCountdown(secondsUntilNext)}
                </span>
              </div>
              <div className="font-display text-lg font-bold text-white truncate mt-0.5">{song.title}</div>
              <div className="text-xs text-white/50 truncate">{song.artist}</div>
            </div>
            {song.isFullTrack && secondsUntilNext > 3.5 && onJumpToTime && (
              <button
                type="button"
                onClick={() => onJumpToTime(Math.max(0, upcomingLine.start - 0.8))}
                className="px-3 py-1.5 rounded-xl text-[11px] font-semibold text-black shrink-0 cursor-pointer hover:brightness-110"
                style={{ backgroundColor: primary }}
              >
                Skip Intro
              </button>
            )}
          </div>

          <div className="space-y-2.5 max-w-2xl">
            <div className="text-[10px] font-mono-code uppercase tracking-[0.24em] text-white/35">
              Incoming Lyric
            </div>
            <div
              className="font-display text-2xl sm:text-4xl font-bold text-white/88 leading-snug"
              style={{ textShadow: `0 0 28px ${primary}66` }}
            >
              {upcomingLine.text}
            </div>
            {upcomingLine2 && (
              <div className="font-grotesk text-sm sm:text-lg text-white/32">{upcomingLine2.text}</div>
            )}
          </div>
        </div>
      )}

      {/* VERCI OPTICAL FISHEYE LENS */}
      {currentLine && style === 'fisheye' && (
        <FisheyeLyricsStage
          currentLine={currentLine}
          prevLine={prevLine}
          nextLine={nextLine}
          activeLineIdx={activeLineIdx}
          activeWordIdx={activeWordIdx}
          blueprint={blueprint}
          visualIcons={visualIcons}
          isPlaying={isPlaying}
          audioPulseRef={audioPulseRef}
        />
      )}

      {/* KINETIC SLAM: Shockwave Halo + Spring Slam + Chromatic Echo + Watermark */}
      {currentLine && style === 'kinetic' && (
        <div ref={domPulseRef} className="relative z-10 w-full max-w-5xl flex flex-col items-center text-center space-y-6 will-change-transform">
          <div className="text-sm sm:text-lg font-grotesk uppercase tracking-[0.18em] text-white/25 min-h-[24px] transition-opacity duration-300">
            {prevLine?.text || ''}
          </div>

          {(() => {
            const word = currentLine.words[activeWordIdx]?.text;
            if (!word) return null;
            const icon = visualIcons ? getWordVisualIcon(word) : null;
            const impactKey = `${activeLineIdx}-${activeWordIdx}`;
            return (
              <div className="kinetic-hero relative flex items-center justify-center py-4">
                <span
                  aria-hidden
                  className="absolute font-display text-6xl sm:text-8xl md:text-9xl font-black uppercase tracking-tighter opacity-[0.045] scale-125 pointer-events-none select-none"
                  style={{ color: primary }}
                >
                  {word}
                </span>

                <div
                  key={`ring-${impactKey}`}
                  aria-hidden
                  className="absolute w-32 h-32 sm:w-44 sm:h-44 rounded-full border-2 pointer-events-none animate-aura-shock"
                  style={{
                    borderColor: primary,
                    boxShadow: `0 0 36px ${primary}, inset 0 0 24px ${secondary}88`,
                  }}
                />

                <span
                  aria-hidden
                  key={`echo-l-${impactKey}`}
                  className="absolute font-display text-5xl sm:text-7xl md:text-8xl font-extrabold uppercase tracking-tight opacity-50 -translate-x-1.5 translate-y-0.5 animate-aura-slam"
                  style={{ color: primary }}
                >
                  {word}
                </span>
                <span
                  aria-hidden
                  key={`echo-r-${impactKey}`}
                  className="absolute font-display text-5xl sm:text-7xl md:text-8xl font-extrabold uppercase tracking-tight opacity-50 translate-x-1.5 -translate-y-0.5 animate-aura-slam"
                  style={{ color: secondary }}
                >
                  {word}
                </span>

                <span
                  key={impactKey}
                  className="relative font-display text-5xl sm:text-7xl md:text-8xl font-extrabold uppercase tracking-tight animate-aura-slam inline-flex items-center gap-3"
                  style={{
                    color: accent,
                    textShadow: `0 0 36px ${primary}, 0 0 80px ${primary}77`,
                  }}
                >
                  <span>{word}</span>
                  {icon && <span className="text-4xl sm:text-6xl">{icon}</span>}
                </span>
              </div>
            );
          })()}

          <div className="flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1 max-w-3xl">
            {currentLine.words.map((wd, idx) => {
              const isAct = idx === activeWordIdx;
              const isPast = idx < activeWordIdx;
              return (
                <span
                  key={`${activeLineIdx}-sub-${idx}`}
                  className={`font-grotesk text-base sm:text-xl font-semibold transition-all duration-150 ${
                    isAct ? 'scale-110' : ''
                  }`}
                  style={{
                    color: isAct ? primary : isPast ? 'rgba(255,255,255,0.88)' : 'rgba(255,255,255,0.28)',
                    textShadow: isAct ? `0 0 18px ${primary}` : 'none',
                  }}
                >
                  {wd.text}
                </span>
              );
            })}
          </div>

          <div className="text-xs sm:text-sm font-grotesk uppercase tracking-[0.16em] text-white/18 min-h-[20px]">
            {nextLine?.text || ''}
          </div>
        </div>
      )}

      {/* LIQUID GLASS APPLE LYRICS + ZERO-BLUR GPU BIOLUMINESCENT AURORAS */}
      {currentLine && style === 'liquid' && (
        <>
          <div className="fixed inset-0 pointer-events-none z-0 overflow-hidden contain-strict">
            <div
              className="absolute top-[10%] left-[10%] w-[52vw] h-[52vw] max-w-[640px] max-h-[640px] rounded-full opacity-35 animate-aura-float will-change-transform"
              style={{
                background: `radial-gradient(circle, ${primary}66 0%, ${primary}24 34%, ${primary}08 58%, transparent 74%)`,
              }}
            />
            <div
              className="absolute bottom-[10%] right-[10%] w-[48vw] h-[48vw] max-w-[580px] max-h-[580px] rounded-full opacity-30 animate-aura-float will-change-transform"
              style={{
                background: `radial-gradient(circle, ${secondary}60 0%, ${secondary}20 34%, ${secondary}07 58%, transparent 74%)`,
                animationDelay: '-5.5s',
              }}
            />
          </div>

          <div ref={domPulseRef} className="relative z-10 w-full max-w-4xl flex flex-col items-center text-center space-y-7 will-change-transform">
            <div className="min-h-[30px] text-xl sm:text-2xl font-grotesk font-medium text-white/24 transition-opacity duration-300">
              {prevLine?.text || ''}
            </div>

            <div className="flex flex-wrap items-center justify-center gap-x-3.5 gap-y-2.5 leading-tight">
              {currentLine.words.map((wd, idx) => {
                const isActive = idx === activeWordIdx;
                const isSung = idx < activeWordIdx;
                const icon = visualIcons ? getWordVisualIcon(wd.text) : null;
                return (
                  <span
                    key={`${activeLineIdx}-${idx}`}
                    className={`relative inline-flex items-center gap-1.5 font-display text-3xl sm:text-5xl md:text-6xl font-bold transition-colors duration-200 ease-apple -mx-1.5 px-1.5 rounded-2xl ${
                      isActive ? 'animate-aura-word-bloom' : ''
                    }`}
                    style={{
                      color: isActive ? accent : isSung ? 'rgba(255,255,255,0.92)' : 'rgba(255,255,255,0.22)',
                      backgroundColor: isActive ? `${primary}1c` : 'transparent',
                      textShadow: isActive
                        ? `0 0 28px ${primary}, 0 0 64px ${primary}aa, 0 0 90px ${secondary}66`
                        : 'none',
                    }}
                  >
                    <span>{wd.text}</span>
                    {icon && isActive && <span className="text-2xl sm:text-3xl">{icon}</span>}
                  </span>
                );
              })}
            </div>

            <div className="space-y-3 pt-2">
              <div className="text-xl sm:text-2xl font-grotesk font-medium text-white/26 transition-opacity duration-300">
                {nextLine?.text || ''}
              </div>
              <div className="text-base sm:text-lg font-grotesk text-white/14 transition-opacity duration-300">
                {nextLine2?.text || ''}
              </div>
            </div>
          </div>
        </>
      )}

      {/* EDITORIAL POETIC SERIF + GOLDEN SPOTLIGHT & PROGRESS HAIRLINE */}
      {currentLine && style === 'editorial' && (
        <div ref={domPulseRef} className="relative z-10 w-full max-w-4xl flex flex-col items-center text-center space-y-7 will-change-transform">
          <div className="text-[10px] font-mono-code uppercase tracking-[0.28em] text-white/30">
            {song.title} · {song.artist}
          </div>

          <p className="font-serif-editorial italic text-xl sm:text-2xl text-white/22 min-h-[30px] transition-opacity duration-500">
            {prevLine?.text || ''}
          </p>

          <div className="relative flex flex-wrap items-center justify-center gap-x-3.5 gap-y-2 py-2">
            {currentLine.words.map((wd, idx) => {
              const isAct = idx === activeWordIdx;
              const isSung = idx < activeWordIdx;
              const icon = visualIcons ? getWordVisualIcon(wd.text) : null;
              return (
                <span
                  key={`${activeLineIdx}-${idx}`}
                  className={`inline-flex items-center gap-1.5 font-serif-editorial italic text-4xl sm:text-6xl font-semibold transition-all duration-200 ease-apple ${
                    isAct ? 'animate-aura-word-bloom' : ''
                  }`}
                  style={{
                    color: isAct ? accent : isSung ? 'rgba(255,250,240,0.9)' : 'rgba(255,255,255,0.24)',
                    textShadow: isAct ? `0 0 32px ${primary}, 0 0 64px ${primary}88` : 'none',
                  }}
                >
                  <span>{wd.text}</span>
                  {icon && isAct && <span className="text-2xl not-italic">{icon}</span>}
                </span>
              );
            })}
          </div>

          <div className="relative w-52 h-[1px] bg-white/12 overflow-hidden">
            <div
              className="h-full w-full origin-left transition-transform duration-200 ease-apple will-change-transform"
              style={{
                transform: `scaleX(${(lineProgPct / 100).toFixed(3)})`,
                background: `linear-gradient(90deg, transparent, ${primary}, ${accent})`,
              }}
            />
          </div>

          <p className="font-serif-editorial italic text-xl sm:text-2xl text-white/18 min-h-[30px] transition-opacity duration-500">
            {nextLine?.text || ''}
          </p>
        </div>
      )}

      {/* CODESTYLE PRO CYBER IDE STREAM */}
      {currentLine && style === 'codestyle' && (
        <div ref={domPulseRef} className="relative z-10 w-full max-w-3xl text-left font-mono-code rounded-2xl oled-surface p-5 sm:p-7 space-y-4 will-change-transform">
          <div className="flex items-center justify-between border-b border-white/[0.08] pb-3 text-[11px]">
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full bg-rose-500/80" />
              <span className="w-2.5 h-2.5 rounded-full bg-amber-400/80" />
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-400/80" />
              <span className="ml-2 uppercase tracking-widest opacity-65 truncate max-w-[260px]" style={{ color: primary }}>
                {`aura.stream("${song.title}")`}
              </span>
            </div>
            <span className="text-[9px] px-2 py-0.5 rounded bg-white/[0.06] text-emerald-400">
              LIVE // {blueprint.moodName}
            </span>
          </div>

          {prevLine && (
            <div className="text-sm sm:text-base text-white/25 truncate">
              <span className="text-white/15 mr-3">
                {String(Math.max(1, activeLineIdx)).padStart(2, '0')}
              </span>
              {prevLine.text}
            </div>
          )}

          <div className="text-xl sm:text-3xl leading-relaxed flex flex-wrap items-center gap-x-2.5 gap-y-1.5 py-2">
            <span style={{ color: secondary }} className="font-bold mr-1">
              $&gt;
            </span>
            {currentLine.words.map((wd, idx) => {
              const isActive = idx === activeWordIdx;
              const isSung = idx < activeWordIdx;
              if (idx > activeWordIdx + 2) return null;
              const icon = visualIcons ? getWordVisualIcon(wd.text) : null;
              return (
                <span
                  key={`${activeLineIdx}-${idx}`}
                  className={`inline-flex items-center gap-1 transition-all duration-150 ${isActive ? 'animate-aura-word-bloom' : ''}`}
                  style={{
                    color: isActive ? accent : isSung ? primary : 'rgba(255,255,255,0.28)',
                    textShadow: isActive ? `0 0 20px ${primary}, 0 0 40px ${primary}66` : 'none',
                    borderBottom: isActive ? `2px solid ${primary}` : '2px solid transparent',
                  }}
                >
                  <span>{wd.text}</span>
                  {icon && isActive && <span className="text-lg sm:text-2xl">{icon}</span>}
                </span>
              );
            })}
            <span
              className="inline-block w-2.5 h-6 sm:h-7 align-middle animate-cursor"
              style={{ backgroundColor: primary, boxShadow: `0 0 14px ${primary}` }}
            />
          </div>

          {nextLine && (
            <div className="text-sm text-white/18 pt-1 truncate">
              <span className="text-white/12 mr-3">
                {String(activeLineIdx + 2).padStart(2, '0')}
              </span>
              <span style={{ color: secondary }}>//</span> {nextLine.text}
            </div>
          )}
        </div>
      )}
    </div>
  );
});
