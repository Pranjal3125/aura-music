import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Sparkles,
  Maximize2,
  Minimize2,
  MonitorSmartphone,
  Volume2,
  VolumeX,
  Loader2,
  Music2,
  Upload,
  EyeOff,
  ListMusic,
  Sliders,
  Video,
  Minus,
  Plus,
  Infinity as InfinityIcon,
  Repeat1,
  Shuffle,
  ChevronLeft,
  Ellipsis,
  Layers3,
  Check,
} from 'lucide-react';
import type {
  AmbientParticleId,
  AudioPulseState,
  CompanionClearMessage,
  CompanionCommandMessage,
  CompanionSyncMessage,
  EdgeStyleId,
  EqPresetId,
  LyricLine,
  LyricMatchSource,
  LyricStyleId,
  SongItem,
  VibeBlueprint,
} from './types';
import { EQ_PRESETS, VIBE_PRESETS } from './data/presets';
import {
  estimateTrackBpm,
  extractPaletteFromArtwork,
  fetchInfiniteRadioSongs,
  fetchSyncedLyricsDetailed,
  fullTrackSources,
  getCustomSaavnBaseUrl,
  launchRadioStation,
  loadFeaturedSongs,
  makeSongKey,
  parseLrc,
  parseLocalFileName,
  setCustomSaavnBaseUrl,
  type LyricsFetchResult,
} from './services/musicApi';
import { loadUserSettings, saveUserSettings, type EqBands } from './services/settingsStorage';
import { computeLyricCursor, type LyricPhase } from './services/lyricSync';
import { getSpotlightCue, getStageCues } from './engine/wordSpotlight';
import { LightAudioEngine, YoutubePlayerClosed } from './engine/lightAudioEngine';
import { directSongAutonomously, directSongWithGemini, presetToBlueprint } from './engine/vibeBrain';
import { ListeningRoom } from './components/ListeningRoom';
import { SIGNAL_PALETTE, type SculptureForm } from './components/SignalSculpture';
import { SearchBar } from './components/SearchBar';
import { StageDisclosure, StageSeekBar } from './components/StageControls';
import './components/player-stage.css';
import { AmbientParticles } from './components/AmbientParticles';
import { COMPANION_SNAPSHOT_KEY, CompanionScreen } from './components/CompanionScreen';
import { LyricsTimelineDrawer } from './components/LyricsTimelineDrawer';
import { SpectrumHorizon } from './components/SpectrumHorizon';
import { ClickPulseOverlay } from './components/ClickPulseOverlay';
import { LumnEdgeCanvas, type LumnCanvasElement } from './components/LumnEdgeCanvas';
import { LYRIC_STYLES, StudioPopover } from './components/StudioPopover';

const LyricsStage = React.lazy(() => import('./components/LyricsStage').then(module => ({ default: module.LyricsStage })));

function fmtTime(sec: number): string {
  if (!isFinite(sec) || sec < 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

function hexToRgb(hex: string): [number, number, number] {
  const c = hex.replace('#', '');
  const f = c.length === 3 ? c.split('').map((x) => x + x).join('') : c;
  const n = parseInt(f, 16);
  if (isNaN(n)) return [168, 85, 247];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function rgbToHex(rgb: [number, number, number]): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return '#' + [clamp(rgb[0]), clamp(rgb[1]), clamp(rgb[2])].map((x) => x.toString(16).padStart(2, '0')).join('');
}

function loadSavedOffset(songId: string, isFullTrack: boolean): number | null {
  try {
    const map = JSON.parse(localStorage.getItem('aura_lyric_offsets_v2') || '{}') as Record<string, number>;
    const key = `${isFullTrack ? 'full' : 'prev'}:${songId}`;
    return typeof map[key] === 'number' ? map[key] : null;
  } catch {
    return null;
  }
}

function saveOffset(songId: string, isFullTrack: boolean, offset: number): void {
  try {
    const map = JSON.parse(localStorage.getItem('aura_lyric_offsets_v2') || '{}') as Record<string, number>;
    map[`${isFullTrack ? 'full' : 'prev'}:${songId}`] = offset;
    localStorage.setItem('aura_lyric_offsets_v2', JSON.stringify(map));
  } catch {
    // ignore
  }
}

function buildInitialBlueprint(prefs: ReturnType<typeof loadUserSettings>): VibeBlueprint {
  const preset = VIBE_PRESETS.find((p) => p.id === prefs.presetId) ?? VIBE_PRESETS[0];
  const base = presetToBlueprint(preset);
  return {
    ...base,
    lyricStyle: prefs.lyricStyle ?? base.lyricStyle,
    edgeStyle: prefs.edgeStyle ?? base.edgeStyle,
    particles: prefs.particles ?? base.particles,
    showSpectrum: prefs.showSpectrum ?? base.showSpectrum,
  };
}

const DEMO_TRACK: SongItem = {
  id: 'aura-phase-shift', title: 'Phase Shift', artist: 'AURA', album: 'AURA Originals',
  source: 'demo', audioUrl: './phase-shift.mp3', artworkUrl: '', isFullTrack: true, duration: 32 * 60 / 112,
};
const NIGHT_SIGNAL: SongItem = {
  id: 'aura-night-signal', title: 'Night Signal', artist: 'AURA', album: 'AURA Originals',
  source: 'original', audioUrl: './originals/night-signal.mp3', timedLyricsUrl: './originals/night-signal.lrc',
  artworkUrl: '', isFullTrack: true, duration: 160,
};
const SCULPTURE_LOOK: VibeBlueprint = {
  moodName: 'Signal Sculpture', archetype: 'Electronic', directorNote: 'The sculpture follows the frequency spectrum.',
  source: 'preset', palette: SIGNAL_PALETTE, lyricStyle: 'sculpture', edgeStyle: 'breathing_aura',
  particles: 'none', showSpectrum: false,
};

export function App() {
  const isCompanion = useMemo(
    () => typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('mode') === 'companion',
    []
  );
  if (isCompanion) return <CompanionScreen />;
  return <AuraStage />;
}

const AuraStage: React.FC = () => {
  const [initialPrefs] = useState(() => loadUserSettings());
  const [featured, setFeatured] = useState<SongItem[]>([]);
  const [featuredLoading, setFeaturedLoading] = useState(true);
  const [externalSearchQuery, setExternalSearchQuery] = useState<{ query: string; nonce: number } | undefined>(
    undefined
  );
  const searchChipNonceRef = useRef(0);

  const [queue, setQueue] = useState<SongItem[]>([]);
  const [activeSong, setActiveSong] = useState<SongItem | null>(null);
  const [infiniteRadio, setInfiniteRadio] = useState<boolean>(() => initialPrefs.infiniteRadio ?? true);
  const [repeatOne, setRepeatOne] = useState<boolean>(() => initialPrefs.repeatOne ?? false);
  const [shuffle, setShuffle] = useState<boolean>(() => initialPrefs.shuffle ?? false);
  const [radioLoading, setRadioLoading] = useState(false);
  const playedKeysRef = useRef<Set<string>>(new Set());
  const pendingRadioRef = useRef<{ request: number; task: Promise<SongItem[]> } | null>(null);
  const activeSongIdRef = useRef<string | null>(null);
  const trackRequestRef = useRef(0);
  const selectionIntentRef = useRef(0);
  const lyricRequestRef = useRef(0);
  const importedLyricsRef = useRef(new Map<string, LyricsFetchResult>());
  const sessionVisualPrefsRef = useRef<{
    lyricStyle?: LyricStyleId;
    edgeStyle?: EdgeStyleId;
    particles?: AmbientParticleId;
    showSpectrum?: boolean;
  }>({
    lyricStyle: initialPrefs.lyricStyle,
    edgeStyle: initialPrefs.edgeStyle,
    particles: initialPrefs.particles,
    showSpectrum: initialPrefs.showSpectrum,
  });

  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackStatus, setPlaybackStatus] = useState<'loading' | 'needs-player' | 'ready' | 'unavailable'>('ready');
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState<number>(() => initialPrefs.volume ?? 0.85);
  const [muted, setMuted] = useState<boolean>(() => initialPrefs.muted ?? false);
  const [eqPreset, setEqPreset] = useState<EqPresetId | 'custom'>(() => initialPrefs.eqPreset ?? 'flat');
  const [eqBands, setEqBands] = useState<EqBands>(() => initialPrefs.eqBands ?? { bass: 0, mid: 0, treble: 0 });

  const [lyrics, setLyrics] = useState<LyricLine[]>([]);
  const [plainLyrics, setPlainLyrics] = useState('');
  const [lyricsLoading, setLyricsLoading] = useState(false);
  const [lyricMatchSource, setLyricMatchSource] = useState<LyricMatchSource>('none');
  const [matchedTrackInfo, setMatchedTrackInfo] = useState<string | undefined>(undefined);
  const [activeLineIdx, setActiveLineIdx] = useState(-1);
  const [activeWordIdx, setActiveWordIdx] = useState(-1);
  const [upcomingLineIdx, setUpcomingLineIdx] = useState(-1);
  const [secondsUntilNext, setSecondsUntilNext] = useState(0);
  const [lyricPhase, setLyricPhase] = useState<LyricPhase>('none');
  const [lyricOffset, setLyricOffset] = useState(0);
  const [isSyncLocked, setIsSyncLocked] = useState(false);

  const [musicBlueprint, setMusicBlueprint] = useState<VibeBlueprint>(() => buildInitialBlueprint(initialPrefs));
  const [originalBlueprint, setOriginalBlueprint] = useState(SCULPTURE_LOOK);
  const [sculptureForm, setSculptureForm] = useState<SculptureForm>('Knot');
  const [sculpturePalette, setSculpturePalette] = useState(() =>
    VIBE_PRESETS.find(p => p.id === initialPrefs.presetId)?.palette ?? SIGNAL_PALETTE
  );
  const originalActive = activeSong?.source === 'original' || activeSong?.source === 'demo';
  const blueprint = originalActive ? originalBlueprint : musicBlueprint;
  const setBlueprint = originalActive ? setOriginalBlueprint : setMusicBlueprint;
  const [activePresetId, setActivePresetId] = useState<string>(() => initialPrefs.presetId ?? 'verci-lumn');
  const [visualIcons, setVisualIcons] = useState<boolean>(() => initialPrefs.visualIcons ?? true);
  const [lockPreset, setLockPreset] = useState<boolean>(() => initialPrefs.lockPreset ?? false);

  const [geminiKey, setGeminiKey] = useState(() => {
    try { return localStorage.getItem('aura_gemini_key') || ''; } catch { return ''; }
  });
  const [keyDraft, setKeyDraft] = useState(geminiKey);
  const [keySaved, setKeySaved] = useState(false);
  const [saavnUrlDraft, setSaavnUrlDraft] = useState(() => getCustomSaavnBaseUrl() || '');
  const [saavnUrlSaved, setSaavnUrlSaved] = useState(false);
  const [isDirecting, setIsDirecting] = useState(false);
  const [vibePanelOpen, setVibePanelOpen] = useState(false);
  const [lyricsDrawerOpen, setLyricsDrawerOpen] = useState(false);
  const [promptInput, setPromptInput] = useState('');
  const [toast, setToast] = useState<string | null>(null);

  const [focusRemaining, setFocusRemaining] = useState<number | null>(null);
  const [recordingSec, setRecordingSec] = useState<number | null>(null);

  const [isFullscreen, setIsFullscreen] = useState(false);
  const [chromeVisible, setChromeVisible] = useState(true);
  const [pureCinema, setPureCinema] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [isDragging, setIsDragging] = useState(false);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const edgeRimRef = useRef<HTMLDivElement | null>(null);
  const edgeBeatRef = useRef<HTMLDivElement | null>(null);
  const edgeBloomRef = useRef<HTMLDivElement | null>(null);
  const seekFillRef = useRef<HTMLDivElement | null>(null);
  const seekInputRef = useRef<HTMLInputElement | null>(null);
  const timeLabelRef = useRef<HTMLSpanElement | null>(null);
  const lastWakeMsRef = useRef(0);
  const chromeVisibleRef = useRef(true);
  chromeVisibleRef.current = chromeVisible;
  const companionLastSeenRef = useRef(0);
  const audioRef = useRef<LightAudioEngine | null>(null);
  const audioPulseRef = useRef<AudioPulseState>({
    bass: 0.1,
    subBass: 0.08,
    beat: 0,
    mid: 0.1,
    vocal: 0.08,
    treble: 0.06,
    energy: 0.08,
    beatPhase: 0,
    lineProgress: 0,
    wordProgress: 0,
    isLiveFft: false,
    spectrum: new Float32Array(32),
  });
  const channelRef = useRef<BroadcastChannel | null>(null);
  const wakeStageClock = useRef<(() => void) | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const rafStateRef = useRef({
    lyrics,
    activeLineIdx,
    activeWordIdx,
    upcomingLineIdx,
    lyricPhase,
    lyricOffset,
    activeSong,
    sculptureForm,
    blueprint,
    isPlaying,
    queue,
    featured,
    infiniteRadio,
    repeatOne,
    shuffle,
  });
  rafStateRef.current = {
    lyrics,
    activeLineIdx,
    activeWordIdx,
    upcomingLineIdx,
    lyricPhase,
    lyricOffset,
    activeSong,
    sculptureForm,
    blueprint,
    isPlaying,
    queue,
    featured,
    infiniteRadio,
    repeatOne,
    shuffle,
  };

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 3400);
  }, []);

  useEffect(() => {
    let alive = true;
    void loadFeaturedSongs().then((songs) => {
      if (!alive) return;
      setFeatured(songs);
      setFeaturedLoading(false);
    });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (focusRemaining === null) return;
    const id = window.setInterval(() => {
      setFocusRemaining((prev) => {
        if (prev === null) return null;
        if (prev <= 1) {
          showToast('25-minute Focus Session Complete!');
          return null;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(id);
  }, [focusRemaining !== null, showToast]);

  const updateVolume = useCallback((nextVol: number) => {
    const clamped = Math.round(Math.min(1, Math.max(0, nextVol)) * 100) / 100;
    setVolume(clamped);
    setMuted(clamped === 0);
    audioRef.current?.setVolume(clamped);
    saveUserSettings({ volume: clamped, muted: clamped === 0 });
  }, []);

  const toggleMute = useCallback(() => {
    const next = !muted;
    setMuted(next);
    if (!next && volume === 0) {
      setVolume(0.5);
      audioRef.current?.setVolume(0.5);
      saveUserSettings({ muted: false, volume: 0.5 });
      return;
    }
    audioRef.current?.setVolume(next ? 0 : volume);
    saveUserSettings({ muted: next });
  }, [muted, volume]);

  const updateVisualSetting = useCallback(
    (patch: Partial<Pick<VibeBlueprint, 'lyricStyle' | 'edgeStyle' | 'particles' | 'showSpectrum'>>) => {
      sessionVisualPrefsRef.current = { ...sessionVisualPrefsRef.current, ...patch };
      setMusicBlueprint((b) => ({ ...b, ...patch }));
      if (originalActive) setOriginalBlueprint((b) => ({ ...b, ...patch }));
      saveUserSettings(patch);
    },
    [originalActive]
  );

  const applyPreset = useCallback(
    (presetId: string) => {
      const preset = VIBE_PRESETS.find((p) => p.id === presetId);
      if (!preset) return;
      sessionVisualPrefsRef.current = {
        lyricStyle: preset.lyricStyle,
        edgeStyle: preset.edgeStyle,
        particles: preset.particles,
        showSpectrum: preset.showSpectrum,
      };
      setActivePresetId(preset.id);
      setSculpturePalette(preset.palette);
      setMusicBlueprint(presetToBlueprint(preset));
      if (originalActive) setOriginalBlueprint(presetToBlueprint(preset));
      saveUserSettings({
        presetId: preset.id,
        lyricStyle: preset.lyricStyle,
        edgeStyle: preset.edgeStyle,
        particles: preset.particles,
        showSpectrum: preset.showSpectrum,
      });
      showToast(`Preset: ${preset.name}`);
    },
    [showToast, originalActive]
  );

  const replenishRadio = useCallback(
    async (seed: SongItem, baseQueue: SongItem[]): Promise<SongItem[]> => {
      const request = trackRequestRef.current;
      if (pendingRadioRef.current?.request === request) return pendingRadioRef.current.task;
      setRadioLoading(true);
      const task = (async () => {
        try {
          const exclude = new Set<string>(playedKeysRef.current);
          baseQueue.forEach((s) => {
            exclude.add(s.id);
            exclude.add(makeSongKey(s.title, s.artist));
          });
          const fresh = await fetchInfiniteRadioSongs(seed, exclude);
          if (request !== trackRequestRef.current || !rafStateRef.current.infiniteRadio) return [];
          if (fresh.length > 0) {
            setQueue((prev) => {
              const seen = new Set(prev.map((x) => makeSongKey(x.title, x.artist)));
              const uniqueNew = fresh.filter((f) => !seen.has(makeSongKey(f.title, f.artist)));
              return [...prev.slice(-30), ...uniqueNew];
            });
          }
          return fresh;
        } finally {
          if (pendingRadioRef.current?.request === request) {
            pendingRadioRef.current = null;
            setRadioLoading(false);
          }
        }
      })();
      pendingRadioRef.current = { request, task };
      return task;
    },
    []
  );

  const applyLyrics = useCallback((song: SongItem, result: LyricsFetchResult) => {
    setLyrics(result.lines);
    setPlainLyrics(result.plainText || '');
    setLyricMatchSource(result.matchSource);
    setMatchedTrackInfo([result.matchedTrack, result.matchedArtist].filter(Boolean).join(' · ') || undefined);
    setLyricsLoading(false);
    const live = song.source === 'live_tab' || song.source === 'live_mic';
    const offset = live ? 0 : loadSavedOffset(song.id, true) ?? 0;
    setLyricOffset(offset);
    setIsSyncLocked(!live && result.lines.length > 0);
    audioRef.current?.setTrackBpm(estimateTrackBpm(song, result.lines));
    const stageCues = getStageCues(result.lines, song.source, rafStateRef.current.blueprint.lyricStyle);
    const cursor = computeLyricCursor(stageCues, audioRef.current?.getCurrentTime() || 0, offset);
    setActiveLineIdx(cursor.activeLineIdx);
    setActiveWordIdx(cursor.activeWordIdx);
    setUpcomingLineIdx(cursor.upcomingLineIdx);
    setSecondsUntilNext(cursor.secondsUntilNext);
    setLyricPhase(cursor.phase);
  }, []);

  const handleGoHome = useCallback(() => {
    ++selectionIntentRef.current;
    ++trackRequestRef.current;
    ++lyricRequestRef.current;
    activeSongIdRef.current = null;
    audioRef.current?.stop();
    audioRef.current?.closeYoutubeWindow();
    setActiveSong(null);
    setLyricsLoading(false);
    setIsDirecting(false);
    setVibePanelOpen(false);
    setLyricsDrawerOpen(false);
    setSearchOpen(false);
    setExternalSearchQuery(undefined);
    setPlaybackStatus('ready');
    setPureCinema(false);
    try {
      channelRef.current?.postMessage({ type: 'STATE_CLEAR', blueprint: rafStateRef.current.blueprint } satisfies CompanionClearMessage);
      localStorage.removeItem(COMPANION_SNAPSHOT_KEY);
    } catch { /* private browsing can disable local storage */ }
  }, []);

  const playSong = useCallback(
    async (song: SongItem, newQueue?: SongItem[]) => {
      const engine = audioRef.current;
      if (!engine) return;
      ++selectionIntentRef.current;
      const request = ++trackRequestRef.current;
      const lyricRequest = ++lyricRequestRef.current;
      const current = () => request === trackRequestRef.current && activeSongIdRef.current === song.id;
      activeSongIdRef.current = song.id;
      engine.onStreamError = undefined;
      engine.stop();
      setPlaybackStatus('loading');
      setExternalSearchQuery(undefined);
      setSearchOpen(false);
      setIsDirecting(false);
      playedKeysRef.current.add(song.id);
      playedKeysRef.current.add(makeSongKey(song.title, song.artist));
      if (playedKeysRef.current.size > 180) {
        playedKeysRef.current.clear();
        playedKeysRef.current.add(song.id);
      }
      const activeQueue = newQueue?.length ? newQueue : rafStateRef.current.queue.length ? rafStateRef.current.queue : [song];
      setQueue(activeQueue);
      setActiveSong(song);
      setDuration(song.fullDuration || (song.isFullTrack ? song.duration : 0));
      setLyrics([]);
      setPlainLyrics('');
      setLyricMatchSource('none');
      setMatchedTrackInfo(undefined);
      setActiveLineIdx(-1);
      setActiveWordIdx(-1);
      setUpcomingLineIdx(-1);
      setSecondsUntilNext(0);
      setLyricPhase('none');
      setLyricsLoading(song.source !== 'demo');
      setLyricOffset(0);
      setIsSyncLocked(false);

      if (song.source === 'original' || song.source === 'demo') {
        const prefs = sessionVisualPrefsRef.current;
        setOriginalBlueprint({
          ...SCULPTURE_LOOK, palette: sculpturePalette,
          lyricStyle: prefs.lyricStyle ?? SCULPTURE_LOOK.lyricStyle,
          edgeStyle: prefs.edgeStyle ?? SCULPTURE_LOOK.edgeStyle,
          particles: prefs.particles ?? SCULPTURE_LOOK.particles,
          showSpectrum: prefs.showSpectrum ?? SCULPTURE_LOOK.showSpectrum,
        });
      }
      const originalScore = song.source === 'original' ? fetchSyncedLyricsDetailed(song)
        .catch((): LyricsFetchResult => ({ lines: [], matchSource: 'none' })) : null;
      const sources = fullTrackSources(song);
      const nextSource = async (resumeAt = 0, resumePlaying = true, retry?: SongItem): Promise<SongItem | null> => {
        engine.onStreamError = undefined;
        setPlaybackStatus('loading');
        while (current()) {
          const candidate: SongItem | undefined = retry ?? (await sources.next()).value;
          retry = undefined;
          if (!candidate || !current()) break;
          try {
            const remote = candidate.source !== 'local' && candidate.source !== 'demo';
            const originalLength = song.fullDuration || (song.isFullTrack ? song.duration : 0);
            await engine.loadAndPlay(candidate.audioUrl, remote ? originalLength || candidate.duration : undefined);
          } catch (error) {
            if (!current()) return null;
            if (error instanceof YoutubePlayerClosed) { retry = candidate; continue; }
            if (!(error instanceof DOMException && error.name === 'NotAllowedError')) {
              engine.stop();
              continue;
            }
            showToast('Press Play to start this track.');
          }
          if (!current()) return null;
          if (candidate.source !== 'youtube') engine.closeYoutubeWindow();
          engine.onStreamError = (url, elapsed, reason) => {
            if (!current() || url !== candidate.audioUrl) return;
            const previouslyPlaying = rafStateRef.current.isPlaying;
            engine.stop();
            void nextSource(elapsed, previouslyPlaying, reason === 'player-closed' ? candidate : undefined);
          };
          if (resumeAt > 0) engine.seek(resumeAt);
          if (!resumePlaying) engine.pause();
          const measured = engine.getDuration();
          const resolved = measured > 0 ? { ...candidate, duration: measured, fullDuration: measured } : candidate;
          setActiveSong(resolved);
          setDuration(resolved.duration);
          setQueue(list => list.map(item => item.id === song.id ? resolved : item));
          setPlaybackStatus('ready');
          return resolved;
        }
        if (current()) {
          engine.stop();
          engine.closeYoutubeWindow();
          setPlaybackStatus('unavailable');
          setLyricsLoading(false);
        }
        return null;
      };
      const effectiveSong = await nextSource();
      if (!effectiveSong || !current()) return;
      if (song.source === 'original' || song.source === 'demo') {
        const result = importedLyricsRef.current.get(song.id) ?? await originalScore;
        if (!current()) return;
        if (result && lyricRequest === lyricRequestRef.current) applyLyrics(effectiveSong, result);
        engine.setTrackBpm(song.source === 'original' ? 96 : 112);
        return;
      }

      const palettePromise = extractPaletteFromArtwork(effectiveSong.artworkUrl);
      if (rafStateRef.current.infiniteRadio && song.source !== 'local') {
        const idx = activeQueue.findIndex(item => item.id === song.id);
        if (activeQueue.length - idx <= 3) void replenishRadio(effectiveSong, activeQueue);
      }
      const result = importedLyricsRef.current.get(song.id) ||
        await fetchSyncedLyricsDetailed(effectiveSong).catch((): LyricsFetchResult => ({ lines: [], matchSource: 'none' }));
      if (!current()) return;
      const fetchedLyrics = result.lines;
      if (lyricRequest === lyricRequestRef.current) applyLyrics(effectiveSong, result);
      const artworkPalette = await palettePromise;
      if (!current()) return;

      const applyLatestVisualPrefs = (bp: VibeBlueprint): VibeBlueprint => {
        const latestPrefs = loadUserSettings();
        const sessionOverride = sessionVisualPrefsRef.current;
        return {
          ...bp,
          lyricStyle: sessionOverride.lyricStyle ?? latestPrefs.lyricStyle ?? bp.lyricStyle,
          edgeStyle: sessionOverride.edgeStyle ?? latestPrefs.edgeStyle ?? bp.edgeStyle,
          particles: sessionOverride.particles ?? latestPrefs.particles ?? bp.particles,
          showSpectrum: sessionOverride.showSpectrum ?? latestPrefs.showSpectrum ?? bp.showSpectrum,
        };
      };

      if (!loadUserSettings().lockPreset) {
        setActivePresetId('');
        const autoBp = directSongAutonomously({
          song,
          lyrics: fetchedLyrics,
          artworkPalette,
        });
        setMusicBlueprint(applyLatestVisualPrefs(autoBp));

        const key = geminiKey.trim();
        if (key) {
          setIsDirecting(true);
          try {
            const gemBp = await directSongWithGemini({
              apiKey: key,
              song,
              lyrics: fetchedLyrics,
            });
            if (current() && !loadUserSettings().lockPreset) {
              setMusicBlueprint(applyLatestVisualPrefs(gemBp));
            }
          } catch {
            // keep seamless auto AI
          } finally {
            if (current()) setIsDirecting(false);
          }
        }
      }
    },
    [geminiKey, showToast, replenishRadio, sculpturePalette, applyLyrics]
  );

  const handleManualSearchLyrics = useCallback(async (query: string) => {
    if (!activeSong) return;
    const request = ++lyricRequestRef.current;
    setLyricsLoading(true);
    const result = await fetchSyncedLyricsDetailed(activeSong, query).catch((): LyricsFetchResult => ({ lines: [], matchSource: 'none' }));
    if (request !== lyricRequestRef.current || activeSongIdRef.current !== activeSong.id) return;
    if (!result.lines.length && !result.plainText) {
      setLyricsLoading(false);
      showToast('No lyrics matched that search.');
      return;
    }
    if (activeSong.source === 'live_tab' || activeSong.source === 'live_mic') audioRef.current?.resetLiveClock();
    importedLyricsRef.current.delete(activeSong.id);
    applyLyrics(activeSong, result);
    showToast(result.lines.length ? 'Timed lyrics loaded.' : 'Untimed lyrics are in the lyrics panel.');
  }, [activeSong, applyLyrics, showToast]);

  const handleImportLrc = useCallback(async (file: File) => {
    if (!activeSong) return;
    const song = activeSong;
    const request = ++lyricRequestRef.current;
    const current = () => request === lyricRequestRef.current && activeSongIdRef.current === song.id;
    setLyricsLoading(true);
    try {
      if (file.size > 1024 * 1024) throw new Error('Choose an LRC lyrics file smaller than 1 MB.');
      const raw = await file.text();
      if (!current()) return;
      const length = audioRef.current?.getDuration() || song.fullDuration || song.duration;
      const lines = parseLrc(raw, length || 220);
      if (!lines.length) throw new Error('This file needs LRC timestamps such as [00:12.50].');
      if (length > 0 && lines.at(-1)!.start > length + 2) throw new Error('These timestamps extend beyond this recording.');
      const result: LyricsFetchResult = { lines, matchSource: 'imported_lrc', matchedTrack: file.name };
      importedLyricsRef.current.set(song.id, result);
      if (song.source === 'live_tab' || song.source === 'live_mic') audioRef.current?.resetLiveClock();
      applyLyrics(song, result);
      showToast('Timed lyrics imported.');
    } catch (error) {
      if (current()) {
        setLyricsLoading(false);
        showToast(error instanceof Error ? error.message : 'Could not read this lyrics file.');
      }
    }
  }, [activeSong, applyLyrics, showToast]);

  const handleTogglePlayback = useCallback(() => {
    if (!activeSong || playbackStatus === 'loading') return;
    if (playbackStatus === 'needs-player') {
      if (audioRef.current?.openYoutubeWindow()) setPlaybackStatus('loading');
      else showToast('Allow pop-ups for AURA, then open the player again.');
    } else if (playbackStatus === 'unavailable') void playSong(activeSong, rafStateRef.current.queue);
    else if (activeSong.source === 'live_mic' || activeSong.source === 'live_tab') {
      // Stopping capture releases the device and returns to source selection.
      handleGoHome();
    } else audioRef.current?.togglePlay();
  }, [activeSong, playbackStatus, playSong, handleGoHome, showToast]);
  const togglePlaybackRef = useRef(handleTogglePlayback);
  togglePlaybackRef.current = handleTogglePlayback;

  const playAdjacent = useCallback(
    async (dir: 1 | -1) => {
      const list = queue.length > 0 ? queue : featured;
      if (list.length === 0 || !activeSong) return;
      const intent = ++selectionIntentRef.current;
      const idx = list.findIndex((s) => s.id === activeSong.id);

      if (dir === 1 && shuffle && list.length > 2) {
        const candidates = list.filter((s) => s.id !== activeSong.id);
        const picked = candidates[Math.floor(Math.random() * candidates.length)];
        if (picked) {
          void playSong(picked, list);
          return;
        }
      }

      if (dir === 1 && idx === list.length - 1 && infiniteRadio && activeSong.source !== 'demo') {
        const fresh = await replenishRadio(activeSong, list);
        if (intent !== selectionIntentRef.current) return;
        if (fresh.length > 0) {
          const seenKeys = new Set(list.map((x) => makeSongKey(x.title, x.artist)));
          const uniqueFresh = fresh.filter((f) => !seenKeys.has(makeSongKey(f.title, f.artist)));
          const nextQueue = [...list.slice(-30), ...uniqueFresh];
          void playSong(uniqueFresh[0] || fresh[0], nextQueue.length > 0 ? nextQueue : fresh);
          return;
        }
      }

      const nextIdx = idx < 0 ? 0 : (idx + dir + list.length) % list.length;
      void playSong(list[nextIdx], list);
    },
    [queue, featured, activeSong, shuffle, infiniteRadio, replenishRadio, playSong]
  );

  const playAdjacentRef = useRef(playAdjacent);
  playAdjacentRef.current = playAdjacent;

  const handleLaunchStation = useCallback(
    async (stationTitle: string, query: string) => {
      const intent = ++selectionIntentRef.current;
      showToast(`Tuning ${stationTitle}...`);
      const songs = await launchRadioStation(query);
      if (intent !== selectionIntentRef.current) return;
      if (songs.length === 0) {
        showToast('Could not load radio tracks right now.');
        return;
      }
      setInfiniteRadio(true);
      saveUserSettings({ infiniteRadio: true });
      void playSong(songs[0], songs);
    },
    [playSong, showToast]
  );

  const localFilesRef = useRef(new Map<string, string>());
  useEffect(() => {
    const retained = new Set(queue.map(song => song.id));
    if (activeSong) retained.add(activeSong.id);
    for (const [id, url] of localFilesRef.current) {
      if (!retained.has(id)) {
        URL.revokeObjectURL(url);
        localFilesRef.current.delete(id);
        importedLyricsRef.current.delete(id);
      }
    }
  }, [queue, activeSong]);
  useEffect(() => () => {
    for (const url of localFilesRef.current.values()) URL.revokeObjectURL(url);
    localFilesRef.current.clear();
    ++selectionIntentRef.current;
    ++trackRequestRef.current;
    ++lyricRequestRef.current;
  }, []);

  const handleLocalFile = useCallback((file: File) => {
    const url = URL.createObjectURL(file);
    const parsed = parseLocalFileName(file.name);
    const song: SongItem = {
      id: url, title: parsed.title, artist: parsed.artist, album: 'Local Audio', duration: 0,
      artworkUrl: '', audioUrl: url, source: 'local', isFullTrack: true,
    };
    localFilesRef.current.set(song.id, url);
    void playSong(song, [song, ...rafStateRef.current.queue]);
  }, [playSong]);

  const handleStartLiveAudio = useCallback(
    async (kind: 'tab' | 'mic') => {
      const engine = audioRef.current;
      if (!engine) return;
      const intent = ++selectionIntentRef.current;
      const current = () => intent === selectionIntentRef.current;
      try {
        await engine.startCapture(kind, current);
        if (!current()) return;
        ++trackRequestRef.current;
        ++lyricRequestRef.current;

        const liveItem: SongItem = {
          id: `live-${kind}-${Date.now()}`,
          title: kind === 'tab' ? 'Live Tab Audio' : 'Room Microphone',
          artist: kind === 'tab' ? 'Spotify / YouTube Stream' : 'Ambient Audio Capture',
          album: 'Real-Time DSP',
          duration: 0,
          artworkUrl: '',
          audioUrl: '',
          source: kind === 'tab' ? 'live_tab' : 'live_mic',
          isFullTrack: true,
        };
        activeSongIdRef.current = liveItem.id;
        setExternalSearchQuery(undefined);
        setSearchOpen(false);
        setActiveSong(liveItem);
        setPlaybackStatus('ready');
        setDuration(0);
        setLyrics([]);
        setPlainLyrics('');
        setMatchedTrackInfo(undefined);
        setLyricMatchSource('none');
        setLyricOffset(0);
        setIsSyncLocked(false);
        setLyricsLoading(false);
        setIsPlaying(true);
        setMusicBlueprint((b) => ({ ...b, showSpectrum: true }));
        showToast(kind === 'tab' ? 'Live Tab Audio connected!' : 'Room Mic active!');
      } catch (err) {
        if (current()) showToast(err instanceof Error ? err.message : 'Capture cancelled.');
      }
    },
    [showToast]
  );

  // Unified 120fps rAF loop + Leaf-Ref GPU Lumn Edge Lighting + Smart Companion Sync
  useEffect(() => {
    const bootPrefs = loadUserSettings();
    const startupVol = bootPrefs.muted ? 0 : (bootPrefs.volume ?? 0.85);
    const engine = new LightAudioEngine({
      volume: startupVol,
      eq: bootPrefs.eqBands,
    });
    audioRef.current = engine;
    engine.onYoutubeWindowNeeded = () => setPlaybackStatus('needs-player');
    window.addEventListener('pagehide', engine.closeYoutubeWindow);
    engine.onPlayStateChange = (playing) => setIsPlaying(playing);
    engine.onCaptureEnded = handleGoHome;
    engine.onDurationChange = (dur) => setDuration(dur);
    engine.onEnded = () => {
      const st = rafStateRef.current;
      if (!st.activeSong) return;
      if (st.repeatOne) {
        engine.seek(0);
        engine.play();
        return;
      }
      if ((st.infiniteRadio && st.activeSong.source !== 'demo') || st.queue.length > 1) {
        void playAdjacentRef.current(1);
      }
    };

    let lastDiscreteSyncKey = '';

    let channel: BroadcastChannel | null = null;
    try {
      if (typeof BroadcastChannel === 'function') channel = new BroadcastChannel('aura-vibe-sync');
    } catch { /* Playback also works when the browser restricts cross-tab messaging. */ }
    channelRef.current = channel;
    if (channel) channel.onmessage = (ev: MessageEvent<CompanionCommandMessage>) => {
      if (ev.data?.type === 'COMPANION_HELLO') {
        companionLastSeenRef.current = performance.now();
        lastDiscreteSyncKey = '';
        wakeStageClock.current?.();
        if (!rafStateRef.current.activeSong) {
          try {
            channel?.postMessage({
              type: 'STATE_CLEAR',
              blueprint: rafStateRef.current.blueprint,
            } satisfies CompanionClearMessage);
          } catch {
            // ignore
          }
        }
        return;
      }
      if (ev.data?.type !== 'CMD') return;
      companionLastSeenRef.current = performance.now();
      if (ev.data.action === 'toggle_play') togglePlaybackRef.current();
      else if (ev.data.action === 'prev') void playAdjacentRef.current(-1);
      else if (ev.data.action === 'next') void playAdjacentRef.current(1);
    };

    const bootBp = buildInitialBlueprint(bootPrefs);
    const curP: [number, number, number] = hexToRgb(bootBp.palette.primary);
    const curS: [number, number, number] = hexToRgb(bootBp.palette.secondary);
    let lastAppliedPrimary = bootBp.palette.primary;
    let lastAppliedSecondary = bootBp.palette.secondary;
    let lastAppliedAccent = bootBp.palette.accent;
    if (rootRef.current) {
      rootRef.current.style.setProperty('--aura-primary', lastAppliedPrimary);
      rootRef.current.style.setProperty('--aura-secondary', lastAppliedSecondary);
      rootRef.current.style.setProperty('--aura-accent', lastAppliedAccent);
    }

    let smoothGlowAlpha = 0.42;
    let smoothBloomAlpha = 0.22;
    let smoothBeatFlash = 0;

    let lastRimOp = '';
    let lastBeatOp = '';
    let lastBloomOp = '';
    let lastRimDomMs = 0;
    let lastSeekScale = -1;
    let lastTimeStr = '';
    let lastCountdownInt = -1;

    let prevNow = performance.now();
    let lastCompanionMs = 0;
    let lastSnapshotMs = 0;
    let lastCssColorMs = 0;
    let rafId = 0;
    let clockTimer = 0;
    let lastCompanionCheck = -Infinity;
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');

    function scheduleClock() {
      if (rafId || clockTimer || !rafStateRef.current.activeSong) return;
      if (document.hidden) {
        if (performance.now() - companionLastSeenRef.current < 8500) {
          clockTimer = window.setTimeout(() => { clockTimer = 0; tick(performance.now()); }, 500);
        }
      } else if (engine.isPlaying()) {
        rafId = requestAnimationFrame(tick);
      } else {
        clockTimer = window.setTimeout(() => { clockTimer = 0; rafId = requestAnimationFrame(tick); }, 140);
      }
    }

    const tick = (now: number) => {
      rafId = 0;
      const s = rafStateRef.current;
      if (!s.activeSong) return;
      scheduleClock();
      if (now - prevNow < (motion.matches ? 32 : 15)) return;
      const dt = Math.min(0.05, Math.max(0.001, (now - prevNow) * 0.001));
      prevNow = now;

      const rawPulse = engine.samplePulse(dt);

      const atk = 1 - Math.exp(-22 * dt);
      const rel = 1 - Math.exp(-6.2 * dt);
      const ap = audioPulseRef.current;
      ap.bass += (rawPulse.bass - ap.bass) * (rawPulse.bass > ap.bass ? atk : rel);
      ap.subBass += (rawPulse.subBass - ap.subBass) * (rawPulse.subBass > ap.subBass ? atk : rel);
      ap.beat += (rawPulse.beat - ap.beat) * (rawPulse.beat > ap.beat ? atk : rel);
      ap.mid += (rawPulse.mid - ap.mid) * (rawPulse.mid > ap.mid ? atk : rel);
      ap.vocal += (rawPulse.vocal - ap.vocal) * (rawPulse.vocal > ap.vocal ? atk : rel);
      ap.treble += (rawPulse.treble - ap.treble) * (rawPulse.treble > ap.treble ? atk : rel);
      ap.energy += (rawPulse.energy - ap.energy) * (rawPulse.energy > ap.energy ? atk : rel);
      ap.beatPhase = rawPulse.beatPhase;
      ap.isLiveFft = rawPulse.isLiveFft;
      ap.spectrum = rawPulse.spectrum;

      // Liquid Lumn perimeter waves render at full native 120fps on GPU LumnEdgeCanvas (0 DOM writes).
      // Lightweight DOM bezel filament hooks update only on quantized steps (~10Hz ceiling) -> near-zero RecalcStyle!
      const targetGlow = Math.min(1, 0.34 + ap.subBass * 0.44 + ap.beat * 0.34 + ap.vocal * 0.14);
      const targetBloom = Math.min(0.92, 0.15 + ap.bass * 0.44 + ap.beat * 0.42);
      const targetBeatFlash = Math.min(0.85, ap.beat * 0.72);

      smoothGlowAlpha += (targetGlow - smoothGlowAlpha) * (1 - Math.exp(-12 * dt));
      smoothBloomAlpha += (targetBloom - smoothBloomAlpha) * (1 - Math.exp(-14 * dt));
      smoothBeatFlash += (targetBeatFlash - smoothBeatFlash) * (targetBeatFlash > smoothBeatFlash ? 1 - Math.exp(-28 * dt) : 1 - Math.exp(-10 * dt));

      if (lastRimDomMs === 0 || now - lastRimDomMs > 105) {
        lastRimDomMs = now;
        const rimOp = (Math.round((0.5 + smoothGlowAlpha * 0.45) * 12) / 12).toFixed(2);
        const beatOp = (Math.round(smoothBeatFlash * 10) / 10).toFixed(2);
        const bloomOp = (Math.round(smoothBloomAlpha * 10) / 10).toFixed(2);

        if (rimOp !== lastRimOp) {
          lastRimOp = rimOp;
          if (edgeRimRef.current) edgeRimRef.current.style.opacity = rimOp;
        }
        if (beatOp !== lastBeatOp) {
          lastBeatOp = beatOp;
          if (edgeBeatRef.current) edgeBeatRef.current.style.opacity = beatOp;
        }
        if (bloomOp !== lastBloomOp) {
          lastBloomOp = bloomOp;
          if (edgeBloomRef.current) edgeBloomRef.current.style.opacity = bloomOp;
        }
      }

      // Smoothly transition root CSS palette ONLY while changing, then stop touching rootRef!
      const root = rootRef.current;
      if (
        root &&
        (lastAppliedPrimary !== s.blueprint.palette.primary ||
          lastAppliedSecondary !== s.blueprint.palette.secondary ||
          lastAppliedAccent !== s.blueprint.palette.accent) &&
        now - lastCssColorMs > 40
      ) {
        lastCssColorMs = now;
        const tP = hexToRgb(s.blueprint.palette.primary);
        const tS = hexToRgb(s.blueprint.palette.secondary);
        const cStep = 1 - Math.exp(-8.5 * 0.04);
        let settledP = true;
        let settledS = true;
        for (let c = 0; c < 3; c++) {
          const dP = tP[c] - curP[c];
          const dS = tS[c] - curS[c];
          if (Math.abs(dP) > 1.2) {
            curP[c] += dP * cStep;
            settledP = false;
          } else {
            curP[c] = tP[c];
          }
          if (Math.abs(dS) > 1.2) {
            curS[c] += dS * cStep;
            settledS = false;
          } else {
            curS[c] = tS[c];
          }
        }
        const nextP = settledP ? s.blueprint.palette.primary : rgbToHex(curP);
        const nextS = settledS ? s.blueprint.palette.secondary : rgbToHex(curS);
        const nextA = s.blueprint.palette.accent;
        if (nextP !== lastAppliedPrimary) {
          lastAppliedPrimary = nextP;
          root.style.setProperty('--aura-primary', nextP);
        }
        if (nextS !== lastAppliedSecondary) {
          lastAppliedSecondary = nextS;
          root.style.setProperty('--aura-secondary', nextS);
        }
        if (nextA !== lastAppliedAccent) {
          lastAppliedAccent = nextA;
          root.style.setProperty('--aura-accent', nextA);
        }
      }

      const curSec = engine.getCurrentTime();
      const durSec = engine.getDuration() || s.activeSong?.duration || 0;

      if (seekFillRef.current && durSec > 0) {
        const ratio = Math.round(Math.min(1, Math.max(0, curSec / durSec)) * 200) / 200;
        if (ratio !== lastSeekScale) {
          lastSeekScale = ratio;
          seekFillRef.current.style.transform = `scaleX(${ratio.toFixed(4)})`;
        }
      }
      if (timeLabelRef.current) {
        const formatted = fmtTime(curSec);
        if (formatted !== lastTimeStr) {
          lastTimeStr = formatted;
          timeLabelRef.current.textContent = formatted;
          if (seekInputRef.current) {
            seekInputRef.current.value = String(curSec);
            seekInputRef.current.setAttribute('aria-valuetext', formatted);
          }
        }
      }

      let curLineIdx = s.activeLineIdx;
      let curUpIdx = s.upcomingLineIdx;

      const stageCues = getStageCues(s.lyrics, s.activeSong?.source, s.blueprint.lyricStyle);
      if (stageCues.length > 0) {
        const cursor = computeLyricCursor(stageCues, curSec, s.lyricOffset);
        ap.lineProgress = cursor.lineProgress;
        ap.wordProgress = cursor.wordProgress;

        const lineChanged = cursor.activeLineIdx !== s.activeLineIdx;
        const wordChanged = cursor.activeWordIdx !== s.activeWordIdx;
        if ((lineChanged || wordChanged) && cursor.activeWordIdx >= 0 && engine.isPlaying()) {
          engine.notifyVocalImpulse(lineChanged ? 0.95 : 0.65, lineChanged);
        }

        if (lineChanged) {
          curLineIdx = cursor.activeLineIdx;
          rafStateRef.current.activeLineIdx = cursor.activeLineIdx;
          setActiveLineIdx(cursor.activeLineIdx);
        }
        if (wordChanged) {
          rafStateRef.current.activeWordIdx = cursor.activeWordIdx;
          setActiveWordIdx(cursor.activeWordIdx);
        }
        if (cursor.upcomingLineIdx !== s.upcomingLineIdx) {
          curUpIdx = cursor.upcomingLineIdx;
          rafStateRef.current.upcomingLineIdx = cursor.upcomingLineIdx;
          setUpcomingLineIdx(cursor.upcomingLineIdx);
        }
        if (cursor.phase !== s.lyricPhase) {
          rafStateRef.current.lyricPhase = cursor.phase;
          setLyricPhase(cursor.phase);
        }
        if (cursor.phase === 'intro' || cursor.phase === 'interlude') {
          const ceilSec = Math.max(0, Math.ceil(cursor.secondsUntilNext));
          if (ceilSec !== lastCountdownInt) {
            lastCountdownInt = ceilSec;
            setSecondsUntilNext(ceilSec);
          }
        } else if (lastCountdownInt !== 0) {
          lastCountdownInt = 0;
          setSecondsUntilNext(0);
        }
      } else {
        ap.lineProgress = 0;
        ap.wordProgress = 0;
      }

      const companionActive = companionLastSeenRef.current > 0 && now - companionLastSeenRef.current < 8500;
      if (now - lastCompanionCheck >= (companionActive ? 50 : 200) || !lastDiscreteSyncKey) {
        lastCompanionCheck = now;
        const playingNow = engine.isPlaying();
        const curText =
          curLineIdx >= 0
            ? stageCues[curLineIdx]?.text || ''
            : curUpIdx >= 0
              ? stageCues[curUpIdx]?.text || ''
              : '';
        const nextText =
          curLineIdx >= 0 && curLineIdx + 1 < stageCues.length
            ? stageCues[curLineIdx + 1]?.text
            : undefined;
        const discreteKey = `${s.activeSong.id}|${Math.round(durSec)}|${s.activeSong.artworkUrl}|${playingNow ? 1 : 0}|${curText}|${nextText || ''}|${s.blueprint.moodName}|${s.blueprint.lyricStyle}|${s.sculptureForm}|${s.blueprint.edgeStyle}|${s.blueprint.palette.primary}|${s.blueprint.palette.secondary}|${s.blueprint.palette.accent}`;
        const discreteChanged = discreteKey !== lastDiscreteSyncKey;
        const shouldBroadcast = discreteChanged || (companionActive && now - lastCompanionMs > 55);
        const shouldSnapshot = discreteChanged || (now - lastSnapshotMs > 2500 && playingNow);

        if (shouldBroadcast || shouldSnapshot) {
          const msg: CompanionSyncMessage = {
            type: 'STATE_SYNC',
            song: {
              id: s.activeSong.id,
              title: s.activeSong.title,
              artist: s.activeSong.artist,
              album: s.activeSong.album,
              artworkUrl: s.activeSong.artworkUrl,
              duration: durSec,
              isFullTrack: s.activeSong.isFullTrack,
              source: s.activeSong.source,
            },
            blueprint: s.blueprint,
            sculptureForm: s.sculptureForm,
            currentTime: curSec,
            demoCues: s.activeSong.source === 'demo' && !s.lyrics.length && s.blueprint.lyricStyle === 'star_map',
            spotlightCue: s.blueprint.lyricStyle === 'star_map' && s.lyricPhase === 'active'
              ? getSpotlightCue(stageCues, s.activeSong.id, curLineIdx, s.activeWordIdx) : undefined,
            lyricOffset: s.lyricOffset,
            isPlaying: playingNow,
            currentLineText: curText,
            nextLineText: nextText,
            bass: ap.bass,
            beat: ap.beat,
            vocal: ap.vocal,
            energy: ap.energy,
            timestamp: Date.now(),
          };
          if (shouldBroadcast) {
            lastCompanionMs = now;
            channel?.postMessage(msg);
          }
          if (shouldSnapshot) {
            lastDiscreteSyncKey = discreteKey;
            lastSnapshotMs = now;
            try {
              localStorage.setItem(COMPANION_SNAPSHOT_KEY, JSON.stringify(msg));
            } catch {
              // ignore
            }
          }
        }
      }
    };

    function wakeClock() {
      cancelAnimationFrame(rafId);
      window.clearTimeout(clockTimer);
      rafId = 0;
      clockTimer = 0;
      if (!rafStateRef.current.activeSong) {
        lastDiscreteSyncKey = '';
        lastTimeStr = '';
        lastSeekScale = -1;
        return;
      }
      if (document.hidden) scheduleClock();
      else rafId = requestAnimationFrame(tick);
    }
    wakeStageClock.current = wakeClock;
    document.addEventListener('visibilitychange', wakeClock);
    wakeClock();
    return () => {
      cancelAnimationFrame(rafId);
      window.clearTimeout(clockTimer);
      document.removeEventListener('visibilitychange', wakeClock);
      wakeStageClock.current = null;
      channel?.close();
      channelRef.current = null;
      window.removeEventListener('pagehide', engine.closeYoutubeWindow);
      engine.dispose();
    };
  }, []);

  useEffect(() => {
    wakeStageClock.current?.();
  }, [activeSong, isPlaying, lyricOffset, lyrics, blueprint, sculptureForm]);

  const handleRecordClip = useCallback(() => {
    if (recordingSec !== null) return;
    if (typeof MediaRecorder === 'undefined') {
      showToast('Video export is not supported in this browser.');
      return;
    }

    const w = Math.min(1280, window.innerWidth);
    const h = Math.min(720, window.innerHeight);
    const comp = document.createElement('canvas');
    comp.width = w;
    comp.height = h;
    const ctx = comp.getContext('2d');
    if (!ctx) return;

    const stream = comp.captureStream(30);
    const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp9') ? 'video/webm;codecs=vp9' : 'video/webm';
    const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 5_500_000 });
    const chunks: BlobPart[] = [];
    rec.ondataavailable = (ev) => {
      if (ev.data.size > 0) chunks.push(ev.data);
    };

    let active = true;
    const pump = () => {
      if (!active) return;
      const snap = rafStateRef.current;
      const p = snap.blueprint.palette.primary;
      const secCol = snap.blueprint.palette.secondary;
      const bass = audioPulseRef.current.bass;

      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, w, h);

      // Subtle OLED ambient radial wash
      const rad = ctx.createRadialGradient(w * 0.5, h * 0.45, 0, w * 0.5, h * 0.45, Math.max(w, h) * 0.58);
      rad.addColorStop(0, `${p}26`);
      rad.addColorStop(0.55, `${secCol}10`);
      rad.addColorStop(1, 'transparent');
      ctx.fillStyle = rad;
      ctx.fillRect(0, 0, w, h);

      const sculpture = document.querySelector<HTMLCanvasElement>('canvas[data-aura-sculpture]');
      if (sculpture && sculpture.width && sculpture.height) {
        const bounds = sculpture.getBoundingClientRect();
        const sx = w / window.innerWidth, sy = h / window.innerHeight;
        ctx.drawImage(sculpture, bounds.left * sx, bounds.top * sy, bounds.width * sx, bounds.height * sy);
      }
      const stageCanvas = document.querySelector('canvas[data-aura-stage-canvas="true"]') as HTMLCanvasElement | null;
      if (stageCanvas) {
        const rect = stageCanvas.getBoundingClientRect();
        const sx = w / window.innerWidth, sy = h / window.innerHeight;
        ctx.drawImage(stageCanvas, rect.left * sx, rect.top * sy, rect.width * sx, rect.height * sy);
      } else if (snap.activeSong) {
        // Composite live DOM visual world (Apple UI, Fisheye, Kinetic, Liquid, Serif, Code) cleanly into video!
        const line = snap.activeLineIdx >= 0 ? snap.lyrics[snap.activeLineIdx] : null;
        const nextL = snap.upcomingLineIdx >= 0 ? snap.lyrics[snap.upcomingLineIdx] : null;

        ctx.save();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';

        ctx.font = '600 14px "JetBrains Mono", monospace';
        ctx.fillStyle = 'rgba(255,255,255,0.55)';
        ctx.fillText(`${snap.activeSong.title} · ${snap.activeSong.artist}`, w * 0.5, h * (sculpture ? 0.76 : 0.24));

        if (line) {
          const text = line.text;
          const fontPx = Math.min(44, Math.max(24, Math.floor((w * 0.78) / Math.max(8, text.length * 0.52))));
          ctx.font = `700 ${fontPx}px "Space Grotesk", sans-serif`;
          ctx.shadowColor = p;
          ctx.shadowBlur = 24 + bass * 20;
          ctx.fillStyle = '#ffffff';
          ctx.fillText(text, w * 0.5, h * (sculpture ? 0.84 : 0.5), w * 0.84);
        } else if (nextL) {
          ctx.font = '600 28px "Space Grotesk", sans-serif';
          ctx.fillStyle = 'rgba(255,255,255,0.75)';
          ctx.fillText(nextL.text, w * 0.5, h * (sculpture ? 0.84 : 0.5), w * 0.84);
        }
        ctx.restore();
      }

      const specCanvas = document.querySelector('canvas[data-aura-spectrum-canvas="true"]') as HTMLCanvasElement | null;
      if (specCanvas) {
        const sw = Math.min(w * 0.9, 900);
        ctx.drawImage(specCanvas, (w - sw) * 0.5, h - 88, sw, 84);
      }

      if (snap.blueprint.edgeStyle !== 'off') {
        const lumnCanvas = document.querySelector(
          'canvas[data-aura-lumn-canvas="true"]'
        ) as LumnCanvasElement | null;
        if (lumnCanvas && lumnCanvas.width > 0 && lumnCanvas.height > 0) {
          // Force synchronous draw before drawImage so WebGL2 preserveDrawingBuffer:false never exports a blank frame
          lumnCanvas.__auraRedraw?.();
          ctx.drawImage(lumnCanvas, 0, 0, w, h);
        } else {
          const gAlpha = Math.min(0.9, 0.35 + bass * 0.55);
          ctx.save();
          ctx.strokeStyle = p;
          ctx.globalAlpha = gAlpha;
          ctx.lineWidth = 6;
          ctx.shadowColor = p;
          ctx.shadowBlur = 32;
          ctx.strokeRect(2, 2, w - 4, h - 4);
          ctx.restore();
        }
      }

      requestAnimationFrame(pump);
    };
    pump();

    rec.onstop = () => {
      active = false;
      const blob = new Blob(chunks, { type: mime });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `aura-${(activeSong?.title || 'clip').toLowerCase().replace(/[^a-z0-9]+/g, '-')}.webm`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      setRecordingSec(null);
      showToast('Saved 10s Reel Clip (.webm)!');
    };

    rec.start();
    setRecordingSec(10);
    let left = 10;
    const iv = window.setInterval(() => {
      left--;
      if (left <= 0) {
        window.clearInterval(iv);
        if (rec.state !== 'inactive') rec.stop();
      } else {
        setRecordingSec(left);
      }
    }, 1000);
  }, [recordingSec, activeSong?.title, showToast]);

  const handlePromptSteer = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = promptInput.trim();
    if (!text || !activeSong) return;
    setPromptInput('');
    setActivePresetId('');

    const instant = directSongAutonomously({
      song: activeSong,
      lyrics,
      artworkPalette: null,
      userPrompt: text,
    });
    setBlueprint(instant);

    if (geminiKey.trim()) {
      setIsDirecting(true);
      try {
        const gem = await directSongWithGemini({
          apiKey: geminiKey.trim(),
          song: activeSong,
          lyrics,
          userPrompt: text,
        });
        setBlueprint(gem);
        showToast(`Gemini 4 → "${gem.moodName}"`);
      } catch (err) {
        showToast(err instanceof Error ? err.message.slice(0, 100) : 'Gemini error');
      } finally {
        setIsDirecting(false);
      }
    } else {
      showToast(`Vibe → "${instant.moodName}"`);
    }
  };

  const wakeChrome = useCallback(() => {
    if (pureCinema) return;
    const now = performance.now();
    if (chromeVisibleRef.current && now - lastWakeMsRef.current < 260) return;
    lastWakeMsRef.current = now;
    if (!chromeVisibleRef.current) setChromeVisible(true);
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    if (activeSong && isPlaying && !vibePanelOpen && !lyricsDrawerOpen && !searchOpen) {
      hideTimerRef.current = window.setTimeout(() => {
        setChromeVisible(false);
      }, 2400);
    }
  }, [activeSong, isPlaying, vibePanelOpen, lyricsDrawerOpen, searchOpen, pureCinema]);

  useEffect(() => {
    if (pureCinema) {
      setChromeVisible(false);
      return;
    }
    if (!activeSong || !isPlaying || vibePanelOpen || lyricsDrawerOpen || searchOpen) {
      setChromeVisible(true);
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    } else {
      lastWakeMsRef.current = 0;
      wakeChrome();
    }
  }, [activeSong, isPlaying, vibePanelOpen, lyricsDrawerOpen, searchOpen, pureCinema, wakeChrome]);

  const toggleFullscreen = useCallback(() => {
    if (!document.fullscreenElement) void document.documentElement.requestFullscreen?.();
    else void document.exitFullscreen?.();
  }, []);

  const openCompanion = useCallback(() => {
    companionLastSeenRef.current = performance.now();
    window.open(
      `${window.location.origin}${window.location.pathname}?mode=companion`,
      'aura_companion',
      'width=760,height=640'
    );
  }, []);

  const applySyncedOffset = useCallback(
    (nextOffset: number, toastMsg?: string, markLocked = true) => {
      const rounded = Math.round(nextOffset * 20) / 20;
      rafStateRef.current.lyricOffset = rounded;
      setLyricOffset(rounded);
      if (markLocked) setIsSyncLocked(true);
      const song = rafStateRef.current.activeSong;
      if (song) saveOffset(song.id, song.isFullTrack, rounded);
      const curLyrics = getStageCues(rafStateRef.current.lyrics, song?.source, rafStateRef.current.blueprint.lyricStyle);
      if (curLyrics.length > 0) {
        const cur = computeLyricCursor(curLyrics, audioRef.current?.getCurrentTime() || 0, rounded);
        rafStateRef.current.activeLineIdx = cur.activeLineIdx;
        rafStateRef.current.activeWordIdx = cur.activeWordIdx;
        rafStateRef.current.upcomingLineIdx = cur.upcomingLineIdx;
        rafStateRef.current.lyricPhase = cur.phase;
        setActiveLineIdx(cur.activeLineIdx);
        setActiveWordIdx(cur.activeWordIdx);
        setUpcomingLineIdx(cur.upcomingLineIdx);
        setSecondsUntilNext(Math.ceil(cur.secondsUntilNext));
        setLyricPhase(cur.phase);
      }
      if (toastMsg) showToast(toastMsg);
    },
    [showToast]
  );

  const handleCloseLyricsDrawer = useCallback(() => setLyricsDrawerOpen(false), []);
  const handleOpenLyricsSearch = useCallback(() => setLyricsDrawerOpen(true), []);
  const handleJumpToTime = useCallback((sec: number) => audioRef.current?.seek(sec), []);
  const handleToggleInfiniteRadio = useCallback(() => {
    setInfiniteRadio((prev) => {
      const next = !prev;
      saveUserSettings({ infiniteRadio: next });
      showToast(next ? 'Infinite Radio Autoplay ON' : 'Loop Queue Mode');
      return next;
    });
  }, [showToast]);
  const handleSeekToLine = useCallback(
    (sec: number) => {
      audioRef.current?.seek(sec - rafStateRef.current.lyricOffset);
    },
    []
  );
  const handleSyncLineHere = useCallback(
    (lineStartSec: number) => {
      const cur = audioRef.current?.getCurrentTime() || 0;
      const next = Math.round((lineStartSec - cur) * 20) / 20;
      applySyncedOffset(next, `Locked sync (${next >= 0 ? `+${next.toFixed(1)}s` : `${next.toFixed(1)}s`})!`, true);
    },
    [applySyncedOffset]
  );
  const handleAdjustOffset = useCallback(
    (delta: number) => {
      const next = Math.round((rafStateRef.current.lyricOffset + delta) * 20) / 20;
      applySyncedOffset(next, undefined, true);
    },
    [applySyncedOffset]
  );
  const handleSetExactOffset = useCallback(
    (offsetSec: number) => {
      applySyncedOffset(offsetSec, `Jumped sync to ${fmtTime(offsetSec)}`, true);
    },
    [applySyncedOffset]
  );
  const handleResetOffset = useCallback(() => {
    applySyncedOffset(0, 'Sync offset reset to 0.0s', false);
  }, [applySyncedOffset]);
  const handleReplayTrack = useCallback(() => {
    audioRef.current?.seek(0);
    audioRef.current?.play();
    showToast('Replaying track with locked sync');
  }, [showToast]);
  const handlePlayFromQueue = useCallback(
    (s: SongItem) => {
      void playSong(s, rafStateRef.current.queue);
    },
    [playSong]
  );
  const handleRemoveFromQueue = useCallback((id: string) => {
    setQueue((prev) => prev.filter((item) => item.id !== id));
  }, []);
  const handleManualLyricsSearch = useCallback(
    (q: string) => {
      void handleManualSearchLyrics(q);
    },
    [handleManualSearchLyrics]
  );
  const handleCloseStudio = useCallback(() => setVibePanelOpen(false), []);
  const handleSelectSearchSong = useCallback(
    (song: SongItem, list: SongItem[]) => {
      void playSong(song, list);
    },
    [playSong]
  );
  const handleAddSearchSongToQueue = useCallback(
    (song: SongItem) => {
      setQueue((q) => [...q, song]);
      showToast(`Queued "${song.title}"`);
    },
    [showToast]
  );
  const handleToggleVisualIcons = useCallback(() => {
    setVisualIcons((prev) => {
      const next = !prev;
      saveUserSettings({ visualIcons: next });
      showToast(next ? 'Smart Lyric Icons ON' : 'Smart Lyric Icons OFF');
      return next;
    });
  }, [showToast]);
  const handleToggleLockPreset = useCallback(() => {
    setLockPreset((prev) => {
      const next = !prev;
      saveUserSettings({ lockPreset: next });
      showToast(next ? 'Palette Locked across songs' : 'Auto-Adapting palette per song');
      return next;
    });
  }, [showToast]);
  const handleSelectEqPreset = useCallback(
    (id: EqPresetId) => {
      setEqPreset(id);
      const eq = EQ_PRESETS[id];
      const nextBands = { bass: eq.bass, mid: eq.mid, treble: eq.treble };
      setEqBands(nextBands);
      audioRef.current?.setEq(eq.bass, eq.mid, eq.treble);
      saveUserSettings({ eqPreset: id, eqBands: nextBands });
      showToast(`Audio EQ: ${eq.label}`);
    },
    [showToast]
  );
  const handleChangeEqBand = useCallback((band: keyof EqBands, val: number) => {
    setEqBands((prev) => {
      const next = { ...prev, [band]: val };
      setEqPreset('custom');
      audioRef.current?.setEq(next.bass, next.mid, next.treble);
      saveUserSettings({ eqPreset: 'custom', eqBands: next });
      return next;
    });
  }, []);
  const handleToggleFocus = useCallback(() => {
    setFocusRemaining((r) => (r === null ? 25 * 60 : null));
  }, []);
  const handleStartLiveTab = useCallback(() => {
    void handleStartLiveAudio('tab');
  }, [handleStartLiveAudio]);
  const handleSaveGeminiKey = useCallback(() => {
    const clean = keyDraft.trim();
    setGeminiKey(clean);
    try {
      if (clean) localStorage.setItem('aura_gemini_key', clean);
      else localStorage.removeItem('aura_gemini_key');
    } catch {
      showToast(clean ? 'API key is available for this session.' : 'API key cleared for this session.');
      return;
    }
    setKeySaved(true);
    setTimeout(() => setKeySaved(false), 1500);
  }, [keyDraft, showToast]);
  const handleSaveSaavnUrl = useCallback(() => {
    const savedUrl = setCustomSaavnBaseUrl(saavnUrlDraft);
    setSaavnUrlDraft(savedUrl || '');
    setSaavnUrlSaved(true);
    window.setTimeout(() => setSaavnUrlSaved(false), 1600);
    showToast(savedUrl ? 'Full-Track API saved! Search or reload for 320kbps full tracks.' : 'Cleared custom Full-Track API.');
  }, [saavnUrlDraft, showToast]);

  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (e.code === 'Space' && tag === 'BUTTON') return;
      if (e.code === 'Space' && activeSong) {
        e.preventDefault();
        togglePlaybackRef.current();
      } else if (e.key === 'f' || e.key === 'F') {
        toggleFullscreen();
      } else if (e.key === 'c' || e.key === 'C') {
        openCompanion();
      } else if (e.key === 'h' || e.key === 'H') {
        setPureCinema((v) => !v);
      } else if (e.key === 'l' || e.key === 'L') {
        setLyricsDrawerOpen((v) => !v);
      } else if ((e.key === '[' || e.key === '{') && activeSong) {
        const delta = e.shiftKey ? -5 : -0.5;
        const next = Math.round((rafStateRef.current.lyricOffset + delta) * 20) / 20;
        applySyncedOffset(next, `Sync: ${next >= 0 ? `+${next.toFixed(1)}s` : `${next.toFixed(1)}s`}`, true);
      } else if ((e.key === ']' || e.key === '}') && activeSong) {
        const delta = e.shiftKey ? 5 : 0.5;
        const next = Math.round((rafStateRef.current.lyricOffset + delta) * 20) / 20;
        applySyncedOffset(next, `Sync: ${next >= 0 ? `+${next.toFixed(1)}s` : `${next.toFixed(1)}s`}`, true);
      } else if (e.key === 'Escape') {
        setPureCinema(false);
        setVibePanelOpen(false);
        setLyricsDrawerOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeSong, toggleFullscreen, openCompanion, pureCinema, applySyncedOffset]);

  const primary = blueprint.palette.primary;
  const usesCanvasWorld =
    activeSong &&
    activeSong.source !== 'live_tab' &&
    activeSong.source !== 'live_mic' &&
    (blueprint.lyricStyle === 'star_map' || blueprint.lyricStyle === 'constellation' ||
      blueprint.lyricStyle === 'branches' ||
      blueprint.lyricStyle === 'web' ||
      blueprint.lyricStyle === 'tunnel' ||
      blueprint.lyricStyle === 'mirror' ||
      blueprint.lyricStyle === 'glitch');

  const focusPct = focusRemaining !== null ? ((1500 - focusRemaining) / 1500) * 100 : 0;

  return (
    <div
      ref={rootRef}
      className="relative w-full h-full bg-black text-white overflow-hidden"
      onMouseMove={activeSong ? wakeChrome : undefined}
      onTouchStart={activeSong ? wakeChrome : undefined}
      onFocusCapture={activeSong ? wakeChrome : undefined}
      onClick={() => {
        if (pureCinema) setPureCinema(false);
      }}
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragging(true);
      }}
      onDragLeave={() => setIsDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setIsDragging(false);
        const f = Array.from(e.dataTransfer.files).find(
          (file) => file.type.startsWith('audio/') || /\.(mp3|wav|ogg|m4a|flac)$/i.test(file.name)
        );
        if (f) handleLocalFile(f);
      }}
    >
      {/* Pure OLED Center Ambient Wash + Global 120fps Click Pulse */}
      <div className="aura-oled-backdrop" />
      {activeSong && <ClickPulseOverlay />}

      {focusRemaining !== null && (
        <div className="fixed top-0 left-0 right-0 h-[2px] z-40 bg-white/10">
          <div
            className="h-full transition-all duration-1000"
            style={{ width: `${focusPct}%`, backgroundColor: primary, boxShadow: `0 0 12px ${primary}` }}
          />
        </div>
      )}

      {activeSong && !usesCanvasWorld && (
        <AmbientParticles
          mode={blueprint.particles === 'cosmos' ? 'stars' : blueprint.particles}
          color={blueprint.palette.primary}
          accent={blueprint.palette.accent}
        />
      )}

      {/* 120fps GPU WebGL2 Lumn Liquid Perimeter Lighting (zero blur, zero CSS box-shadow) */}
      {activeSong && blueprint.edgeStyle !== 'off' && (
        <div
          className="aura-edge-frame"
          style={{ opacity: blueprint.edgeStyle === 'breathing_aura' ? 0.72 : 1 }}
        >
          <LumnEdgeCanvas
            edgeStyle={blueprint.edgeStyle}
            animated={isPlaying}
            palette={blueprint.palette}
            audioPulseRef={audioPulseRef}
          />
          <div ref={edgeRimRef} className="aura-edge-rim" />
          <div ref={edgeBeatRef} className="aura-edge-beat-flash" />
          <div ref={edgeBloomRef} className="aura-edge-bloom" />
        </div>
      )}

      {isDragging && (
        <div
          className="fixed inset-5 z-[95] rounded-3xl border-2 border-dashed bg-black/88 flex flex-col items-center justify-center"
          style={{ borderColor: primary }}
        >
          <Upload className="w-10 h-10 mb-3" style={{ color: primary }} />
          <p className="font-display text-xl font-bold">Drop Your Audio File</p>
          <p className="text-xs text-white/55 mt-1">Auto-syncs lyrics &amp; AI edge lighting</p>
        </div>
      )}

      {toast && !pureCinema && (
        <div
          className={`fixed z-[85] oled-pill px-4 py-1.5 rounded-full text-xs text-white/90 flex items-center gap-2 pointer-events-none animate-panel-in ${
            activeSong
              ? vibePanelOpen
                ? 'top-[74px] left-5'
                : 'top-[74px] right-5'
              : vibePanelOpen
                ? 'bottom-5 left-5'
                : 'bottom-5 right-5'
          }`}
        >
          <Sparkles className="w-3.5 h-3.5 shrink-0" style={{ color: primary }} />
          <span>{toast}</span>
        </div>
      )}

      {!activeSong && (
        <ListeningRoom
          featured={featured}
          loading={featuredLoading}
          activePreset={activePresetId}
          studioOpen={vibePanelOpen}
          savedVolume={Math.round((muted ? 0 : volume) * 100)}
          form={sculptureForm}
          palette={sculpturePalette}
          onForm={setSculptureForm}
          onOriginal={() => void playSong(NIGHT_SIGNAL, [NIGHT_SIGNAL, ...featured])}
          originalDuration={fmtTime(NIGHT_SIGNAL.duration)}
          onDemo={() => void playSong(DEMO_TRACK, [DEMO_TRACK, ...featured])}
          onPlay={song => void playSong(song, featured)}
          onRetry={() => {
            setFeaturedLoading(true);
            void loadFeaturedSongs().then(songs => { setFeatured(songs); setFeaturedLoading(false); });
          }}
          onSuggest={query => setExternalSearchQuery({ query, nonce: ++searchChipNonceRef.current })}
          onPreset={applyPreset}
          onStation={handleLaunchStation}
          onStudio={() => setVibePanelOpen(v => !v)}
          onCompanion={openCompanion}
          onCapture={handleStartLiveAudio}
          search={{
            accentColor: primary, externalQuery: externalSearchQuery, onSelectSong: handleSelectSearchSong,
            onAddToQueue: handleAddSearchSongToQueue, onUploadLocalFile: handleLocalFile, onDropdownToggle: setSearchOpen,
          }}
        />
      )}

      {/* ====================================================================
          PLAYING STAGE — 120FPS VISUAL WORLDS + APPLE UI + STUDIO EQ
          ==================================================================== */}
      {activeSong && (
        <>
          <header className="stage-head" data-chrome={chromeVisible && !pureCinema}
            data-search-open={searchOpen} data-cinema={pureCinema} inert={pureCinema}>
            <button type="button" className="stage-home" onClick={handleGoHome}
              title="Back to Home" aria-label="Back to Home">
              <ChevronLeft size={17} strokeWidth={2} /><span>AURA</span>
            </button>
            <SearchBar compact accentColor="#bea9ff" onSelectSong={handleSelectSearchSong}
              onAddToQueue={handleAddSearchSongToQueue} onUploadLocalFile={handleLocalFile}
              onDropdownToggle={setSearchOpen} />
            <div className="stage-head-actions">
              <StageDisclosure label="Choose visual world" group="Visual world" className="stage-worlds"
                icon={<Layers3 size={17} />} disabled={pureCinema}
                text={LYRIC_STYLES.find(option => option.id === blueprint.lyricStyle)?.label}>
                {LYRIC_STYLES.map(option => (
                  <button type="button" key={option.id} aria-pressed={blueprint.lyricStyle === option.id}
                    onClick={() => updateVisualSetting({ lyricStyle: option.id })}>
                    {option.label}{blueprint.lyricStyle === option.id && <Check size={14} />}
                  </button>
                ))}
              </StageDisclosure>
              <button type="button" className="stage-studio-button" title="Open AURA Studio"
                aria-label="Open AURA Studio" aria-expanded={vibePanelOpen}
                onClick={() => { setLyricsDrawerOpen(false); setVibePanelOpen(value => !value); }}>
                {isDirecting ? <Loader2 size={16} className="animate-spin" /> : <Sliders size={16} />}
                <span>Studio</span>
              </button>
            </div>
          </header>

          {/* Left Interactive Lyrics Timeline + Manual Match + Tap-to-Sync + Queue Drawer */}
          <LyricsTimelineDrawer
            open={lyricsDrawerOpen && !pureCinema}
            onClose={handleCloseLyricsDrawer}
            song={activeSong}
            lyrics={lyrics}
            lyricsLoading={lyricsLoading}
            lyricMatchSource={lyricMatchSource}
            plainLyrics={plainLyrics}
            onImportLrc={handleImportLrc}
            matchedTrackInfo={matchedTrackInfo}
            activeLineIdx={activeLineIdx}
            lyricOffset={lyricOffset}
            accentColor={primary}
            queue={queue}
            infiniteRadio={infiniteRadio}
            radioLoading={radioLoading}
            isSyncLocked={isSyncLocked}
            onToggleInfiniteRadio={handleToggleInfiniteRadio}
            onSeekToLine={handleSeekToLine}
            onSyncLineHere={handleSyncLineHere}
            onAdjustOffset={handleAdjustOffset}
            onSetExactOffset={handleSetExactOffset}
            onResetOffset={handleResetOffset}
            onReplayTrack={playbackStatus === 'ready' ? handleReplayTrack : undefined}
            onManualSearchLyrics={handleManualLyricsSearch}
            onPlayFromQueue={handlePlayFromQueue}
            onRemoveFromQueue={handleRemoveFromQueue}
          />

          {/* Subtle Cinema Corner Whisper when HUD auto-hides */}
          <div
            className={`fixed bottom-6 left-7 z-20 flex items-center gap-2.5 pointer-events-none transition-opacity duration-700 ease-apple ${
              !chromeVisible && !pureCinema ? 'opacity-65' : 'opacity-0'
            }`}
          >
            {activeSong.artworkUrl && (
              <img
                src={activeSong.artworkUrl}
                alt={activeSong.title}
                className="w-8 h-8 rounded-lg object-cover border border-white/15"
              />
            )}
            <div className="leading-tight">
              <div className="text-xs font-grotesk font-semibold text-white/90">{activeSong.title}</div>
              <div className="text-[10px] text-white/50">{activeSong.artist}</div>
            </div>
          </div>

          <section className="stage-workspace" data-cinema={pureCinema}
            data-provider={activeSong.source} aria-label="Listening stage">
          <div className="stage-scene">
          <div className="stage-visual" hidden={playbackStatus !== 'ready'}>
          <React.Suspense fallback={<div className="stage-source-state" role="status">Opening visual world…</div>}>
          <LyricsStage
            sculptureForm={sculptureForm}
            onFormChange={setSculptureForm}
            controlsVisible={chromeVisible && !pureCinema}
            song={activeSong}
            lyrics={lyrics}
            lyricsLoading={lyricsLoading}
            activeLineIdx={activeLineIdx}
            activeWordIdx={activeWordIdx}
            upcomingLineIdx={upcomingLineIdx}
            secondsUntilNext={secondsUntilNext}
            phase={lyricPhase}
            blueprint={blueprint}
            isPlaying={isPlaying && playbackStatus === 'ready'}
            visualIcons={visualIcons}
            audioPulseRef={audioPulseRef}
            onJumpToTime={handleJumpToTime}
            onOpenLyricsSearch={handleOpenLyricsSearch}
          />
          </React.Suspense>
          </div>
          {playbackStatus !== 'ready' && <section className="stage-source-state" aria-live="polite">
            <div className="stage-source-art" aria-hidden="true">
              <Music2 size={38} strokeWidth={1} />
              {activeSong.artworkUrl && <img src={activeSong.artworkUrl} alt=""
                onError={event => { event.currentTarget.hidden = true; }} />}
            </div>
            <h1>{activeSong.title}</h1>
            <p>{playbackStatus === 'needs-player' ? 'Play this recording in a separate YouTube player. Follow the lyrics here.'
              : playbackStatus === 'loading' ? 'Finding the full track…' : 'Full track unavailable'}</p>
            {playbackStatus !== 'loading' && <div className="stage-source-actions">
              <button onClick={handleTogglePlayback}>{playbackStatus === 'needs-player' ? 'Open YouTube player' : 'Try again'}</button>
              <label><Upload size={15} /> Open audio file<input className="sr-only" type="file" accept="audio/*"
                onChange={event => { const file = event.target.files?.[0]; if (file) handleLocalFile(file); event.target.value = ''; }} /></label>
            </div>}
          </section>}
          <SpectrumHorizon
            visible={playbackStatus === 'ready' && blueprint.showSpectrum}
            palette={blueprint.palette}
            audioPulseRef={audioPulseRef}
          />
          </div>
          </section>

          <footer className="stage-transport" aria-label="Playback controls" data-chrome={chromeVisible && !pureCinema}
            data-cinema={pureCinema} inert={pureCinema}>
            <div className="stage-controls">
              <div className="stage-track">
                <div className="stage-art" aria-hidden="true"><Music2 size={17} />
                  {activeSong.artworkUrl && <img key={activeSong.artworkUrl} src={activeSong.artworkUrl} alt=""
                    onError={event => { event.currentTarget.hidden = true; }} />}
                </div>
                <div className="stage-track-name">
                  <strong title={activeSong.title}>{activeSong.title}</strong><small>{activeSong.artist}</small>
                </div>
                {playbackStatus === 'ready' && <span className="stage-source-tag">
                  {activeSong.source === 'demo' ? 'Demo' : activeSong.source.startsWith('live_') ? 'Live' : 'Full'}
                </span>}
              </div>
              <div className="stage-playback">
                <button type="button" title="Previous" aria-label="Previous" onClick={() => void playAdjacent(-1)}><SkipBack /></button>
                <button type="button" className="stage-play" title="Play / Pause (Space)"
                  aria-label={playbackStatus === 'needs-player' ? 'Open YouTube player' : playbackStatus === 'unavailable' ? 'Retry full track' : activeSong.source.startsWith('live_') ? 'Stop live input' : isPlaying ? 'Pause' : 'Play'}
                  disabled={playbackStatus === 'loading'} onClick={handleTogglePlayback}>
                  {playbackStatus === 'loading' ? <Loader2 className="animate-spin" /> : isPlaying ? <Pause /> : <Play />}
                </button>
                <button type="button" title="Next" aria-label="Next" onClick={() => void playAdjacent(1)}><SkipForward /></button>
              </div>
              <div className="stage-tools">
                <div className="stage-volume">
                  <button type="button" onClick={toggleMute} title={muted ? 'Unmute' : 'Mute'}>
                    {muted || volume === 0 ? <VolumeX /> : <Volume2 />}
                  </button>
                  <input type="range" aria-label="Volume" min={0} max={1} step={0.01} value={muted ? 0 : volume}
                    onChange={event => updateVolume(Number(event.currentTarget.value))} />
                </div>
                <button type="button" className="stage-queue" title="Lyrics Timeline, Tap-to-Sync & Queue (L)"
                  aria-label="Lyrics and queue" aria-expanded={lyricsDrawerOpen}
                  onClick={() => { setVibePanelOpen(false); setLyricsDrawerOpen(value => !value); }}>
                  <ListMusic /><span>Lyrics &amp; queue</span>
                </button>
                <StageDisclosure label="More player controls" group="Player options" icon={<Ellipsis />}
                  disabled={pureCinema} className="stage-more">
                  <button type="button" data-keep-open aria-pressed={shuffle} title="Shuffle Queue"
                    onClick={() => { setShuffle(!shuffle); saveUserSettings({ shuffle: !shuffle }); }}>
                    <Shuffle /> Shuffle queue {shuffle && <Check className="option-check" />}
                  </button>
                  <button type="button" data-keep-open aria-pressed={repeatOne} title="Repeat Current Song"
                    onClick={() => { setRepeatOne(!repeatOne); saveUserSettings({ repeatOne: !repeatOne }); }}>
                    <Repeat1 /> Repeat track {repeatOne && <Check className="option-check" />}
                  </button>
                  <button type="button" data-keep-open aria-pressed={infiniteRadio} title="Infinite Radio Autoplay"
                    onClick={handleToggleInfiniteRadio}><InfinityIcon /> Endless radio {infiniteRadio && <Check className="option-check" />}</button>
                  <div className="stage-mobile-volume">
                    <button type="button" data-keep-open title={muted ? 'Unmute' : 'Mute'} onClick={toggleMute}>
                      {muted || volume === 0 ? <VolumeX /> : <Volume2 />}
                    </button>
                    <label>Volume <input type="range" aria-label="Player volume" min={0} max={1} step={0.01}
                      value={muted ? 0 : volume} onChange={e => updateVolume(Number(e.currentTarget.value))} /></label>
                  </div>
                  {lyrics.length > 0 && <div className="stage-offset">
                    <span>Lyric offset</span>
                    <button type="button" data-keep-open title="Delay lyrics -0.5s ([)" onClick={() => handleAdjustOffset(-0.5)}><Minus /></button>
                    <output>{lyricOffset >= 0 ? '+' : ''}{lyricOffset.toFixed(1)}s</output>
                    <button type="button" data-keep-open title="Advance lyrics +0.5s (])" onClick={() => handleAdjustOffset(0.5)}><Plus /></button>
                  </div>}
                  <button type="button" onClick={handleRecordClip} disabled={recordingSec !== null || playbackStatus !== 'ready'} title="Export 10s Reel Clip (.webm)">
                    <Video /> {recordingSec !== null ? 'Recording · ' + recordingSec + 's' : 'Export 10s clip'}
                  </button>
                  <button type="button" title="Pure Zero-UI Cinema Mode (H)"
                    onClick={event => { event.stopPropagation(); setPureCinema(true); }}><EyeOff /> Cinema mode</button>
                  <button type="button" onClick={openCompanion} title="Dual-Monitor Companion Screen (C)"><MonitorSmartphone /> Second screen</button>
                  <button type="button" onClick={toggleFullscreen} title="Fullscreen (F)">
                    {isFullscreen ? <Minimize2 /> : <Maximize2 />}{isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
                  </button>
                </StageDisclosure>
              </div>
            </div>
            {!activeSong.source.startsWith('live_') && <StageSeekBar duration={duration} disabled={playbackStatus !== 'ready'}
              fillRef={seekFillRef} rangeRef={seekInputRef} timeRef={timeLabelRef}
              onSeek={handleJumpToTime} format={fmtTime} />}
          </footer>
        </>
      )}

      {/* Tabbed AURA Studio Popover (accessible on BOTH Home Screen & Playing Stage!) */}
      <StudioPopover
        open={vibePanelOpen && !pureCinema}
        onClose={handleCloseStudio}
        blueprint={blueprint}
        activePresetId={activePresetId}
        onApplyPreset={applyPreset}
        onUpdateVisual={updateVisualSetting}
        visualIcons={visualIcons}
        onToggleVisualIcons={handleToggleVisualIcons}
        lockPreset={lockPreset}
        onToggleLockPreset={handleToggleLockPreset}
        hasActiveSong={Boolean(activeSong)}
        promptInput={promptInput}
        onPromptInputChange={setPromptInput}
        onPromptSteer={handlePromptSteer}
        isDirecting={isDirecting}
        eqPreset={eqPreset}
        eqBands={eqBands}
        onSelectEqPreset={handleSelectEqPreset}
        onChangeEqBand={handleChangeEqBand}
        volume={volume}
        muted={muted}
        onChangeVolume={updateVolume}
        onToggleMute={toggleMute}
        focusRemaining={focusRemaining}
        onToggleFocus={handleToggleFocus}
        onStartLiveTab={handleStartLiveTab}
        keyDraft={keyDraft}
        onKeyDraftChange={setKeyDraft}
        onSaveKey={handleSaveGeminiKey}
        keySaved={keySaved}
        saavnUrlDraft={saavnUrlDraft}
        onSaavnUrlDraftChange={setSaavnUrlDraft}
        onSaveSaavnUrl={handleSaveSaavnUrl}
        saavnUrlSaved={saavnUrlSaved}
      />
    </div>
  );
};

export default App;
