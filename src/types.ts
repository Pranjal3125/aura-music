export type SculptureForm = 'Knot' | 'Ribbon' | 'Bloom';

export type LyricStyleId =
  | 'sculpture'
  | 'apple_ui'
  | 'star_map'
  | 'constellation'
  | 'fisheye'
  | 'branches'
  | 'web'
  | 'tunnel'
  | 'mirror'
  | 'glitch'
  | 'kinetic'
  | 'liquid'
  | 'editorial'
  | 'codestyle';

export type EdgeStyleId = 'lumn_vivid' | 'laser_orbit' | 'violet_prism' | 'breathing_aura' | 'off';

export type AmbientParticleId = 'cosmos' | 'rain' | 'embers' | 'none';

export type EqPresetId = 'flat' | 'bass_boost' | 'late_night' | 'vocal_clarity' | 'concert';

export type LyricMatchSource = 'original_score' | 'lrclib_synced' | 'imported_lrc' | 'lrclib_plain' | 'lyrics_ovh_plain' | 'none';

export interface LyricWord {
  text: string;
  start: number;
  end: number;
}

export interface LyricLine {
  start: number;
  end: number;
  text: string;
  words: LyricWord[];
  /** Enhanced LRC can timestamp a word or a multi-word phrase. */
  wordTiming?: 'explicit' | 'estimated';
}

export interface SongItem {
  id: string;
  title: string;
  artist: string;
  album: string;
  duration: number;
  fullDuration?: number;
  artworkUrl: string;
  audioUrl: string;
  source: 'original' | 'demo' | 'saavn' | 'youtube' | 'audius' | 'itunes' | 'local' | 'live_tab' | 'live_mic';
  timedLyricsUrl?: string;
  isFullTrack: boolean;
  year?: string;
  playCount?: number;
}

export interface VibePalette {
  primary: string;
  secondary: string;
  accent: string;
}

export interface VibePreset {
  id: string;
  name: string;
  tag: string;
  description: string;
  palette: VibePalette;
  lyricStyle: LyricStyleId;
  edgeStyle: EdgeStyleId;
  particles: AmbientParticleId;
  showSpectrum: boolean;
}

export interface VibeBlueprint {
  moodName: string;
  archetype: string;
  directorNote: string;
  source: 'auto_ai' | 'gemini_4' | 'prompt_ai' | 'preset';
  palette: VibePalette;
  lyricStyle: LyricStyleId;
  edgeStyle: EdgeStyleId;
  particles: AmbientParticleId;
  showSpectrum: boolean;
}

export interface AudioPulseState {
  bass: number;
  subBass: number;
  beat: number;
  mid: number;
  vocal: number;
  treble: number;
  energy: number;
  beatPhase: number;
  lineProgress: number;
  wordProgress: number;
  isLiveFft: boolean;
  spectrum: Float32Array;
}

export interface CompanionSyncMessage {
  type: 'STATE_SYNC';
  song: {
    id: string;
    title: string;
    artist: string;
    album?: string;
    artworkUrl: string;
    duration: number;
    isFullTrack?: boolean;
    source?: SongItem['source'];
  };
  blueprint: VibeBlueprint;
  sculptureForm?: SculptureForm;
  currentTime: number;
  spotlightCue?: SpotlightCue;
  demoCues?: boolean;
  lyricOffset?: number;
  isPlaying: boolean;
  currentLineText: string;
  nextLineText?: string;
  bass: number;
  beat: number;
  vocal?: number;
  energy?: number;
  timestamp?: number;
}

export interface SpotlightCue {
  index: number;
  text: string;
  start: number;
  end: number;
  unit: 'word' | 'line';
  x: number;
  y: number;
}

export interface CompanionClearMessage {
  type: 'STATE_CLEAR';
  blueprint?: VibeBlueprint;
}

export type CompanionBroadcastMessage = CompanionSyncMessage | CompanionClearMessage;

export interface CompanionCommandMessage {
  type: 'CMD' | 'COMPANION_HELLO';
  action?: 'toggle_play' | 'prev' | 'next';
}
