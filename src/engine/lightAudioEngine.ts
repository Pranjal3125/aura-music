import { matchesRecordingDuration } from '../services/recordingDuration';

/**
 * Studio-Grade Zero-Lag 120fps Audio DSP & Beat-Sync Engine.
 * Supports:
 * - Real 320kbps full streams, Audius streams, Apple previews, local MP3/WAV/FLAC
 * - Automatic non-CORS Audio fallback if an audio CDN blocks `crossOrigin="anonymous"`
 * - Live Browser Tab Audio (Spotify Web / YouTube Music) & Room Mic capture!
 * - Real 3-Band Biquad Studio EQ (Bass 95Hz, Vocal Presence 1.8kHz, Treble Air 7.8kHz)
 * - 1024-pt FFT multi-band analyzer (Sub-Bass, Bass, Vocal Presence, Treble) + Spectral Flux Beat Detector
 * - Playback-clock-locked BPM + Vocal-Impulse Groove Engine when CDN blocks CORS PCM readback
 */
export interface AudioSampleOutput {
  bass: number;
  subBass: number;
  beat: number;
  mid: number;
  vocal: number;
  treble: number;
  energy: number;
  beatPhase: number;
  isLiveFft: boolean;
  spectrum: Float32Array;
}

interface YtPlayerLike {
  loadVideoById: (opts: string | { videoId: string; startSeconds?: number }) => void;
  playVideo: () => void;
  pauseVideo: () => void;
  stopVideo: () => void;
  seekTo: (seconds: number, allowSeekAhead: boolean) => void;
  setVolume: (vol: number) => void;
  mute: () => void;
  unMute: () => void;
  getCurrentTime: () => number;
  getDuration: () => number;
  getPlayerState: () => number;
  destroy: () => void;
}

interface YtApiGlobal {
  Player: new (
    el: HTMLElement,
    opts: {
      width: number | string;
      height: number | string;
      videoId: string;
      playerVars?: Record<string, string | number>;
      events?: {
        onReady?: (ev: { target: YtPlayerLike }) => void;
        onStateChange?: (ev: { data: number; target: YtPlayerLike }) => void;
        onError?: (ev: { data: number; target: YtPlayerLike }) => void;
        onAutoplayBlocked?: () => void;
      };
    }
  ) => YtPlayerLike;
  PlayerState?: {
    UNSTARTED: number;
    ENDED: number;
    PLAYING: number;
    PAUSED: number;
    BUFFERING: number;
    CUED: number;
  };
}

type YoutubeWindow = Window & { YT?: YtApiGlobal };

export class YoutubePlayerClosed extends Error {}

function waitForYoutubePlayer(win: YoutubeWindow, signal: AbortSignal): Promise<{ api: YtApiGlobal; slot: HTMLElement }> {
  return new Promise((resolve, reject) => {
    const deadline = performance.now() + 8500;
    let timer: number;
    const cleanup = () => {
      window.clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
    };
    const cancel = () => { cleanup(); reject(new DOMException('Track changed', 'AbortError')); };
    const closed = () => { cleanup(); reject(new YoutubePlayerClosed()); };
    const check = () => {
      if (signal.aborted) { cancel(); return; }
      if (win.closed) { closed(); return; }
      try {
        const slot = win.document.getElementById('youtube-player');
        if (slot && win.YT?.Player) { cleanup(); resolve({ api: win.YT, slot }); return; }
      } catch {
        closed(); // The source tab navigated to another origin.
        return;
      }
      if (performance.now() >= deadline) { cleanup(); reject(new Error('YouTube player did not load')); return; }
      timer = window.setTimeout(check, 100);
    };
    signal.addEventListener('abort', cancel, { once: true });
    check();
  });
}

export function extractYoutubeVideoId(url: string): string | null {
  if (!url.startsWith('youtube://')) return null;
  const id = url.slice('youtube://'.length).trim();
  return /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
}

export class LightAudioEngine {
  private primaryAudio: HTMLAudioElement;
  private fallbackAudio: HTMLAudioElement;
  private usingFallback = false;
  private usingYoutube = false;
  private ytWindow: YoutubeWindow | null = null;
  private acceptYoutubeWindow?: (win: YoutubeWindow) => void;
  private ytHostEl: HTMLDivElement | null = null;
  private ytPlayer: YtPlayerLike | null = null;
  private ytReady = false;
  private ytPlaying = false;
  private ytDuration = 0;
  private ytLastPollSec = 0;
  private ytLastPollMs = 0;
  private ytPendingResolve: (() => void) | null = null;
  private ytPendingReject: ((err: Error) => void) | null = null;
  private ytPendingTimer: number | null = null;
  private ytMetadataTimer: number | null = null;
  private ytMetadataDeadline = 0;
  private ytLoadSeq = 0;
  private loadSeq = 0;
  private captureRequest = 0;
  private sourceUrl = '';
  private loadController = new AbortController();
  private expectedCatalogDuration: number | undefined;
  private started = false;

  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private sourceNode: MediaElementAudioSourceNode | null = null;
  private streamNode: MediaStreamAudioSourceNode | null = null;
  private activeStream: MediaStream | null = null;

  // 3-Band Studio EQ Biquad Filter Chain
  private bassFilter: BiquadFilterNode | null = null;
  private midFilter: BiquadFilterNode | null = null;
  private trebleFilter: BiquadFilterNode | null = null;

  private eqState = { bass: 0, mid: 0, treble: 0 };
  private volumeState = 0.85;
  private freqData = new Uint8Array(512);
  private prevFreqData = new Uint8Array(512);
  private spectrumOut = new Float32Array(32);
  private logBinMap = new Uint16Array(33);
  private logBinsReady = false;
  private corsConnected = false;
  // Apple iTunes CDN omits Access-Control-Allow-Origin; skip doomed crossOrigin attempt to avoid CORS error & load latency
  private corsBlockedOrigins = new Set<string>(['https://audio-ssl.itunes.apple.com']);
  private liveMode: 'none' | 'tab' | 'mic' = 'none';
  private liveStartMs = 0;

  // Smooth multi-band envelopes & adaptive spectral flux beat detector
  private smoothSubBass = 0.06;
  private smoothBass = 0.08;
  private smoothMid = 0.08;
  private smoothVocal = 0.06;
  private smoothTreble = 0.05;
  private smoothEnergy = 0.07;
  private beatPulse = 0;
  private bassAvg = 0.14;
  private fluxAvg = 0.05;
  private lastBeatMs = 0;
  private estimatedBpm = 104;
  private beatPhase = 0;
  private lastSampleMs = 0;

  // Track-aware rhythm & vocal impulse state (used when CDN blocks CORS PCM readback)
  private trackBpm = 104;
  private vocalImpulse = 0;
  private lineAccentImpulse = 0;

  public onEnded?: () => void;
  public onPlayStateChange?: (playing: boolean) => void;
  public onDurationChange?: (duration: number) => void;
  public onStreamError?: (url: string, elapsed: number, reason?: 'player-closed') => void;
  public onYoutubeWindowNeeded?: () => void;
  public onCaptureEnded?: () => void;

  constructor(initial?: { volume?: number; eq?: { bass: number; mid: number; treble: number } }) {
    const initialVol =
      typeof initial?.volume === 'number' && Number.isFinite(initial.volume)
        ? Math.min(1, Math.max(0, initial.volume))
        : 0.85;
    this.volumeState = initialVol;

    this.primaryAudio = new Audio();
    this.primaryAudio.crossOrigin = 'anonymous';
    this.primaryAudio.preload = 'auto';
    this.primaryAudio.volume = initialVol;

    this.fallbackAudio = new Audio();
    this.fallbackAudio.preload = 'auto';
    this.fallbackAudio.volume = initialVol;

    if (initial?.eq) {
      this.setEq(initial.eq.bass, initial.eq.mid, initial.eq.treble);
    }

    const bindEvents = (el: HTMLAudioElement, isFallbackEl: boolean) => {
      const current = () => !!this.sourceUrl && !this.usingYoutube && this.liveMode === 'none' &&
        this.usingFallback === isFallbackEl && !!el.src;
      el.addEventListener('play', () => {
        if (current() && !el.paused) this.onPlayStateChange?.(true);
      });
      el.addEventListener('pause', () => {
        if (current() && el.paused) this.onPlayStateChange?.(false);
      });
      el.addEventListener('ended', () => {
        if (current() && el.ended) {
          this.onPlayStateChange?.(false);
          this.onEnded?.();
        }
      });
      el.addEventListener('durationchange', () => {
        if (!current() || !Number.isFinite(el.duration) || el.duration <= 0) return;
        if (this.expectedCatalogDuration === undefined || matchesRecordingDuration(el.duration, this.expectedCatalogDuration)) {
          this.onDurationChange?.(el.duration);
        } else if (this.started) this.onStreamError?.(this.sourceUrl, el.currentTime);
      });
      el.addEventListener('error', () => {
        if (current() && this.started && el.error) this.onStreamError?.(this.sourceUrl, el.currentTime);
      });
    };

    bindEvents(this.primaryAudio, false);
    bindEvents(this.fallbackAudio, true);
  }

  private get activeEl(): HTMLAudioElement {
    return this.usingFallback ? this.fallbackAudio : this.primaryAudio;
  }

  private buildLogBinMap(sampleRate: number, binCount: number): void {
    const nyquist = Math.max(8000, sampleRate * 0.5);
    const minFreq = 42;
    const maxFreq = Math.min(14500, nyquist * 0.88);
    const ratio = maxFreq / minFreq;
    for (let i = 0; i <= 32; i++) {
      const f = minFreq * Math.pow(ratio, i / 32);
      const bin = Math.min(binCount - 1, Math.max(1, Math.round((f / nyquist) * (binCount - 1))));
      this.logBinMap[i] = bin;
    }
    this.logBinsReady = true;
  }

  private ensureContext(): AudioContext | null {
    if (!this.ctx) {
      try {
        const AudioCtx =
          window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        this.ctx = new AudioCtx();
        this.analyser = this.ctx.createAnalyser();
        this.analyser.fftSize = 1024;
        this.analyser.smoothingTimeConstant = 0.68;
        this.freqData = new Uint8Array(this.analyser.frequencyBinCount);
        this.prevFreqData = new Uint8Array(this.analyser.frequencyBinCount);
        this.buildLogBinMap(this.ctx.sampleRate || 44100, this.analyser.frequencyBinCount);

        this.bassFilter = this.ctx.createBiquadFilter();
        this.bassFilter.type = 'lowshelf';
        this.bassFilter.frequency.value = 95;
        this.bassFilter.gain.value = this.eqState.bass;

        this.midFilter = this.ctx.createBiquadFilter();
        this.midFilter.type = 'peaking';
        this.midFilter.frequency.value = 1800;
        this.midFilter.Q.value = 1.0;
        this.midFilter.gain.value = this.eqState.mid;

        this.trebleFilter = this.ctx.createBiquadFilter();
        this.trebleFilter.type = 'highshelf';
        this.trebleFilter.frequency.value = 7800;
        this.trebleFilter.gain.value = this.eqState.treble;

        this.sourceNode = this.ctx.createMediaElementSource(this.primaryAudio);
        this.sourceNode.connect(this.bassFilter);
        this.bassFilter.connect(this.midFilter);
        this.midFilter.connect(this.trebleFilter);
        this.trebleFilter.connect(this.analyser);
        this.analyser.connect(this.ctx.destination);
        this.corsConnected = true;
      } catch {
        this.corsConnected = false;
      }
    }
    if (this.ctx?.state === 'suspended') {
      void this.ctx.resume();
    }
    return this.ctx;
  }

  public setEq(bassDb: number, midDb: number, trebleDb: number): void {
    this.eqState = { bass: bassDb, mid: midDb, treble: trebleDb };
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    this.bassFilter?.gain.setTargetAtTime(bassDb, now, 0.04);
    this.midFilter?.gain.setTargetAtTime(midDb, now, 0.04);
    this.trebleFilter?.gain.setTargetAtTime(trebleDb, now, 0.04);
  }

  public setTrackBpm(bpm: number): void {
    if (Number.isFinite(bpm) && bpm > 0) {
      const clamped = Math.min(185, Math.max(62, bpm));
      this.trackBpm = clamped;
      this.estimatedBpm = clamped;
    }
  }

  /**
   * Called by the lyric sync clock whenever a lyric line or word fires so
   * animations stay locked to vocal hits even on CORS-restricted streams.
   */
  public notifyVocalImpulse(strength = 0.75, isLineStart = false): void {
    const clamped = Math.min(1, Math.max(0.15, strength));
    this.vocalImpulse = Math.max(this.vocalImpulse, clamped);
    if (isLineStart) {
      this.lineAccentImpulse = Math.max(this.lineAccentImpulse, Math.min(1, clamped * 0.92));
    }
  }

  public stopLiveCapture(): void {
    if (this.streamNode) {
      try {
        this.streamNode.disconnect();
      } catch {
        // ignore
      }
      this.streamNode = null;
    }
    if (this.activeStream) {
      this.activeStream.getTracks().forEach((t) => t.stop());
      this.activeStream = null;
    }
    if (this.liveMode !== 'none' && this.analyser && this.ctx) {
      try {
        this.analyser.disconnect();
      } catch {
        // ignore
      }
      this.analyser.connect(this.ctx.destination);
    }
    this.liveMode = 'none';
    this.liveStartMs = 0;
  }

  private getOrigin(url: string): string | null {
    try {
      return new URL(url).origin;
    } catch {
      return null;
    }
  }

  private clearYoutubePending(): void {
    if (this.ytPendingTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.ytPendingTimer);
    }
    this.ytPendingTimer = null;
    this.ytPendingResolve = null;
    this.ytPendingReject = null;
  }

  private clearYoutubeMetadataWait(): void {
    if (this.ytMetadataTimer !== null) window.clearTimeout(this.ytMetadataTimer);
    this.ytMetadataTimer = null;
    this.ytMetadataDeadline = 0;
  }

  private stopYoutubeIfActive(): void {
    const reject = this.ytPendingReject;
    this.clearYoutubePending();
    this.clearYoutubeMetadataWait();
    reject?.(new DOMException('Track changed', 'AbortError'));
    if (this.usingYoutube) {
      this.usingYoutube = false;
      this.ytPlaying = false;
      this.ytDuration = 0;
      this.ytLastPollSec = 0;
      this.ytLastPollMs = 0;
      try {
        this.ytPlayer?.pauseVideo();
      } catch {
        // ignore
      }
    }
    this.ytReady = false;
    const player = this.ytPlayer;
    this.ytPlayer = null;
    try { player?.destroy(); } catch { /* the provider may already have removed the iframe */ }
    this.ytHostEl?.remove();
    this.ytHostEl = null;
  }

  public stop(): void {
    ++this.loadSeq;
    ++this.captureRequest;
    this.sourceUrl = '';
    this.started = false;
    this.loadController.abort();
    this.stopLiveCapture();
    this.stopYoutubeIfActive();
    for (const el of [this.primaryAudio, this.fallbackAudio]) {
      el.pause();
      el.removeAttribute('src');
      el.load?.();
    }
    this.onPlayStateChange?.(false);
  }

  private applyYoutubeVolume(): void {
    if (!this.ytPlayer || !this.ytReady) return;
    try {
      const pct = Math.round(this.volumeState * 100);
      if (pct <= 0 || (!this.started && this.expectedCatalogDuration !== undefined)) {
        this.ytPlayer.mute();
      } else {
        this.ytPlayer.unMute();
        this.ytPlayer.setVolume(pct);
      }
    } catch {
      // ignore
    }
  }

  private handleYoutubeStateChange(state: number, target: YtPlayerLike): void {
    if (!this.usingYoutube || this.ytLoadSeq !== this.loadSeq) return;
    if (state !== 1) this.clearYoutubeMetadataWait();
    if (state === 1) {
      let d = 0;
      try { d = target.getDuration(); } catch { /* The iframe can start before its metadata arrives. */ }
      if (this.expectedCatalogDuration !== undefined) {
        if (!(Number.isFinite(d) && d > 0)) {
          if (!this.ytMetadataDeadline) this.ytMetadataDeadline = performance.now() + 2500;
          if (performance.now() >= this.ytMetadataDeadline) this.handleYoutubeError(0);
          else if (this.ytMetadataTimer === null) {
            this.ytMetadataTimer = window.setTimeout(() => {
              this.ytMetadataTimer = null;
              this.handleYoutubeStateChange(1, target);
            }, 100);
          }
          return;
        }
        if (!matchesRecordingDuration(d, this.expectedCatalogDuration)) { this.handleYoutubeError(0); return; }
      }
      this.clearYoutubeMetadataWait();
      this.ytPlaying = true;
      if (Number.isFinite(d) && d > 0) {
        this.ytDuration = d;
        this.onDurationChange?.(d);
      }
      try {
        const t = target.getCurrentTime();
        if (isFinite(t) && t >= 0) {
          this.ytLastPollSec = t;
          this.ytLastPollMs = performance.now();
        }
      } catch {
        // ignore
      }
      this.started = true;
      this.applyYoutubeVolume();
      this.onPlayStateChange?.(true);
      const res = this.ytPendingResolve;
      this.clearYoutubePending();
      res?.();
    } else if (state === 2) {
      // PAUSED
      this.ytPlaying = false;
      this.onPlayStateChange?.(false);
    } else if (state === 0) {
      // ENDED
      this.ytPlaying = false;
      this.onPlayStateChange?.(false);
      this.onEnded?.();
    }
  }

  private handleYoutubeError(code: number | 'player-closed'): void {
    if (!this.usingYoutube || this.ytLoadSeq !== this.loadSeq) return;
    this.ytPlaying = false;
    const rej = this.ytPendingReject;
    this.clearYoutubePending();
    const url = this.sourceUrl;
    const elapsed = this.getCurrentTime();
    this.stop();
    if (rej) rej(code === 'player-closed' ? new YoutubePlayerClosed() : new Error(`YouTube embed playback error (${code})`));
    else this.onStreamError?.(url, elapsed, code === 'player-closed' ? code : undefined);
  }

  public openYoutubeWindow(): boolean {
    if (!this.acceptYoutubeWindow) return false;
    const url = new URL('youtube-player.html', document.baseURI);
    let win: Window | null;
    try { win = window.open(url.href, '_blank', 'popup,width=720,height=455'); }
    catch { return false; }
    if (!win) return false;
    this.ytWindow = win;
    this.acceptYoutubeWindow(win);
    return true;
  }

  public closeYoutubeWindow = (): void => {
    const win = this.ytWindow;
    this.ytWindow = null;
    win?.close();
  };

  private requestYoutubeWindow(signal: AbortSignal): Promise<YoutubeWindow> {
    if (this.ytWindow && !this.ytWindow.closed) return Promise.resolve(this.ytWindow);
    return new Promise((resolve, reject) => {
      const cancel = () => {
        this.acceptYoutubeWindow = undefined;
        reject(new DOMException('Track changed', 'AbortError'));
      };
      if (signal.aborted) { cancel(); return; }
      if (!this.onYoutubeWindowNeeded) { reject(new Error('Open a YouTube player to play this track')); return; }
      signal.addEventListener('abort', cancel, { once: true });
      this.acceptYoutubeWindow = win => {
        signal.removeEventListener('abort', cancel);
        this.acceptYoutubeWindow = undefined;
        resolve(win);
      };
      this.onYoutubeWindowNeeded();
    });
  }

  private async loadAndPlayYoutube(videoId: string, seq: number): Promise<void> {
    this.ytLoadSeq = seq;
    this.usingYoutube = true;
    this.ytPlaying = false;
    this.ytDuration = 0;
    this.ytLastPollSec = 0;
    this.ytLastPollMs = performance.now();

    const signal = this.loadController.signal;
    const win = await this.requestYoutubeWindow(signal);
    if (seq !== this.loadSeq) return;
    const { api: YT, slot } = await waitForYoutubePlayer(win, signal).catch(error => {
      if (error instanceof YoutubePlayerClosed && this.ytWindow === win) this.ytWindow = null;
      throw error;
    });
    if (seq !== this.loadSeq) return;
    win.addEventListener('pagehide', () => {
      if (this.ytWindow !== win || seq !== this.loadSeq) return;
      this.ytWindow = null;
      this.handleYoutubeError('player-closed');
    }, { once: true, signal });

    return new Promise<void>((resolve, reject) => {
      this.clearYoutubePending();
      this.ytPendingResolve = resolve;
      this.ytPendingReject = reject;
      this.ytPendingTimer = window.setTimeout(() => {
        if (seq !== this.loadSeq) return;
        // If player is cued/unstarted (e.g. autoplay gate) keep track loaded so user can press Play
        if (this.ytPlayer && this.ytReady) {
          try {
            const st = this.ytPlayer.getPlayerState();
            if (st === 5 || st === -1 || st === 2) {
              const rej = this.ytPendingReject;
              this.clearYoutubePending();
              rej?.(new DOMException('Press Play to start audio.', 'NotAllowedError'));
              return;
            }
          } catch {
            // ignore
          }
        }
        const rej = this.ytPendingReject;
        this.clearYoutubePending();
        rej?.(new Error('YouTube playback start timed out'));
      }, 6500);

      const host = win.document.createElement('div');
      const mountTarget = win.document.createElement('div');
      host.appendChild(mountTarget);
      slot.appendChild(host);
      this.ytHostEl = host;
      const origin =
        typeof window !== 'undefined' && /^https?:/i.test(window.location.origin)
          ? window.location.origin
          : undefined;

      try {
        this.ytPlayer = new YT.Player(mountTarget, {
          width: '100%',
          height: '100%',
          videoId,
          playerVars: {
            autoplay: 0,
            controls: 1,
            iv_load_policy: 3,
            modestbranding: 1,
            playsinline: 1,
            rel: 0,
            ...(origin ? { origin } : {}),
          },
          events: {
            onReady: (ev) => {
              if (!this.usingYoutube || seq !== this.loadSeq) return;
              this.ytReady = true;
              try {
                if (this.expectedCatalogDuration !== undefined) ev.target.mute();
                else this.applyYoutubeVolume();
                ev.target.playVideo();
              } catch {
                // ignore
              }
            },
            onStateChange: (ev) => { if (seq === this.loadSeq) this.handleYoutubeStateChange(ev.data, ev.target); },
            onError: (ev) => { if (seq === this.loadSeq) this.handleYoutubeError(ev.data); },
            onAutoplayBlocked: () => {
              if (seq !== this.loadSeq) return;
              const reject = this.ytPendingReject;
              this.clearYoutubePending();
              reject?.(new DOMException('Press Play to start audio.', 'NotAllowedError'));
            },
          },
        });
      } catch (err) {
        this.clearYoutubePending();
        reject(err instanceof Error ? err : new Error('YouTube player init failed'));
      }
    });
  }

  private async playElement(el: HTMLAudioElement, url: string, signal: AbortSignal): Promise<void> {
    el.volume = this.volumeState;
    el.src = url;
    const expected = this.expectedCatalogDuration;
    if (expected !== undefined) {
      await new Promise<void>((resolve, reject) => {
        const finish = (error?: Error) => {
          clearTimeout(timer);
          el.removeEventListener('loadedmetadata', metadata);
          el.removeEventListener('error', failed);
          signal.removeEventListener('abort', cancelled);
          if (error) reject(error); else resolve();
        };
        const metadata = () => finish(matchesRecordingDuration(el.duration, expected)
          ? undefined : new RangeError('Stream duration differs from the selected recording.'));
        const failed = () => finish(new Error('Audio metadata unavailable.'));
        const cancelled = () => finish(new DOMException('Track changed', 'AbortError'));
        const timer = setTimeout(failed, 6500);
        el.addEventListener('loadedmetadata', metadata);
        el.addEventListener('error', failed);
        signal.addEventListener('abort', cancelled, { once: true });
        if (signal.aborted) cancelled();
        else if (el.readyState >= 1) metadata();
      });
    }
    if (signal.aborted) return;
    await new Promise<void>((resolve, reject) => {
      const finish = (error?: unknown) => {
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
        if (error) reject(error); else resolve();
      };
      const cancel = () => finish(new DOMException('Track changed', 'AbortError'));
      const timer = setTimeout(() => finish(new Error('Audio playback timed out.')), 9000);
      signal.addEventListener('abort', cancel, { once: true });
      el.play().then(() => finish(), finish);
    });
    if (!signal.aborted) {
      this.started = true;
      if (Number.isFinite(el.duration) && el.duration > 0) this.onDurationChange?.(el.duration);
    }
  }

  public async loadAndPlay(url: string, expectedCatalogDuration?: number): Promise<void> {
    this.stop();
    if (!url) throw new Error('Missing full-track stream');
    const seq = this.loadSeq;
    this.loadController = new AbortController();
    const signal = this.loadController.signal;
    this.sourceUrl = url;
    this.expectedCatalogDuration = expectedCatalogDuration;
    this.prevFreqData.fill(0);
    this.vocalImpulse = 0;
    this.lineAccentImpulse = 0;

    const ytVideoId = extractYoutubeVideoId(url);
    if (ytVideoId) {
      await this.loadAndPlayYoutube(ytVideoId, seq);
      return;
    }
    const origin = this.getOrigin(url);
    this.usingFallback = !!origin && this.corsBlockedOrigins.has(origin);
    if (!this.usingFallback) {
      this.ensureContext();
      if (this.ctx?.state === 'suspended') void this.ctx.resume().catch(() => {});
      try {
        await this.playElement(this.primaryAudio, url, signal);
        return;
      } catch (err) {
        if (signal.aborted) return;
        if (err instanceof RangeError || (err instanceof DOMException && err.name === 'NotAllowedError')) throw err;
        this.usingFallback = true;
        this.primaryAudio.pause();
        this.primaryAudio.removeAttribute('src');
      }
    }
    await this.playElement(this.fallbackAudio, url, signal);
    if (!signal.aborted && origin) this.corsBlockedOrigins.add(origin);
  }

  public async startCapture(kind: 'tab' | 'mic', isCurrent: () => boolean = () => true): Promise<void> {
    const request = ++this.captureRequest;
    const ctx = this.ensureContext();
    if (!ctx || !this.analyser) throw new Error('AudioContext unavailable');

    const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
    const stream = kind === 'tab'
      ? await navigator.mediaDevices.getDisplayMedia({ video: true, audio })
      : await navigator.mediaDevices.getUserMedia({ audio });
    const audioTracks = stream.getAudioTracks();
    if (request !== this.captureRequest || !isCurrent()) {
      stream.getTracks().forEach(track => track.stop());
      throw new DOMException('Track changed', 'AbortError');
    }
    if (audioTracks.length === 0) {
      stream.getTracks().forEach(track => track.stop());
      throw new Error(kind === 'tab' ? 'Enable "Share tab audio" when choosing a tab.' : 'No microphone audio was available.');
    }
    stream.getVideoTracks().forEach(track => track.stop());
    const audioOnly = kind === 'tab' ? new MediaStream(audioTracks) : stream;
    let source: MediaStreamAudioSourceNode;
    try { source = ctx.createMediaStreamSource(audioOnly); } catch (error) {
      audioTracks.forEach(track => track.stop());
      throw error;
    }
    // Keep the current song and lyric clock intact until the selected input is usable.
    this.stop();
    this.closeYoutubeWindow();
    this.activeStream = audioOnly;
    this.liveMode = kind;
    this.liveStartMs = performance.now();

    try {
      this.analyser.disconnect();
    } catch {
      // ignore
    }
    this.streamNode = source;
    this.streamNode.connect(this.analyser);
    this.onPlayStateChange?.(true);

    audioTracks[0].onended = () => {
      if (this.activeStream !== audioOnly) return;
      this.stopLiveCapture();
      this.onPlayStateChange?.(false);
      this.onCaptureEnded?.();
    };
  }

  public startTabCapture(): Promise<void> { return this.startCapture('tab'); }
  public startMicCapture(): Promise<void> { return this.startCapture('mic'); }

  public play(): void {
    if (this.liveMode !== 'none' || !this.sourceUrl) return;
    if (this.usingYoutube) {
      this.applyYoutubeVolume();
      try {
        this.ytPlayer?.playVideo();
      } catch {
        // ignore
      }
      return;
    }
    if (!this.usingFallback) this.ensureContext();
    const url = this.sourceUrl;
    void this.activeEl.play().then(() => { if (this.sourceUrl === url) this.started = true; }).catch((err) => {
      if (this.sourceUrl === url && err?.name !== 'NotAllowedError' && err?.name !== 'AbortError') this.onStreamError?.(url, this.getCurrentTime());
    });
  }

  public pause(): void {
    if (this.liveMode !== 'none') {
      this.stopLiveCapture();
      this.onPlayStateChange?.(false);
      return;
    }
    if (this.usingYoutube) {
      this.ytPlaying = false;
      try {
        this.ytPlayer?.pauseVideo();
      } catch {
        // ignore
      }
      this.onPlayStateChange?.(false);
      return;
    }
    this.activeEl.pause();
  }

  public togglePlay(): void {
    if (this.liveMode !== 'none') {
      this.stopLiveCapture();
      this.onPlayStateChange?.(false);
      return;
    }
    if (this.usingYoutube) {
      if (this.ytPlaying) this.pause();
      else this.play();
      return;
    }
    if (this.activeEl.paused) this.play();
    else this.pause();
  }

  public isPlaying(): boolean {
    if (this.liveMode !== 'none') return true;
    if (this.usingYoutube) return this.ytPlaying;
    return !this.activeEl.paused && !this.activeEl.ended;
  }

  public seek(sec: number): void {
    if (this.liveMode !== 'none') return;
    if (isFinite(sec)) {
      const dur = this.getDuration();
      const target = Math.max(0, dur > 0 ? Math.min(dur, sec) : sec);
      if (this.usingYoutube) {
        this.ytLastPollSec = target;
        this.ytLastPollMs = performance.now();
        try {
          this.ytPlayer?.seekTo(target, true);
        } catch {
          // ignore
        }
        return;
      }
      this.activeEl.currentTime = target;
    }
  }

  public setVolume(v: number): void {
    const clamped = Math.max(0, Math.min(1, v));
    this.volumeState = clamped;
    this.primaryAudio.volume = clamped;
    this.fallbackAudio.volume = clamped;
    if (this.usingYoutube) {
      this.applyYoutubeVolume();
    }
  }

  public getCurrentTime(): number {
    if (this.liveMode !== 'none' && this.liveStartMs > 0) {
      return Math.max(0, (performance.now() - this.liveStartMs) / 1000);
    }
    if (this.usingYoutube) {
      if (this.ytPlayer && this.ytReady) {
        try {
          const polled = this.ytPlayer.getCurrentTime();
          if (isFinite(polled) && polled >= 0) {
            const now = performance.now();
            // Smooth sub-frame interpolation between YouTube's ~4-10Hz clock updates
            if (Math.abs(polled - this.ytLastPollSec) > 0.001 || !this.ytPlaying) {
              this.ytLastPollSec = polled;
              this.ytLastPollMs = now;
              return polled;
            }
            const extra = Math.min(0.32, Math.max(0, (now - this.ytLastPollMs) * 0.001));
            return this.ytLastPollSec + extra;
          }
        } catch {
          // ignore
        }
      }
      return this.ytLastPollSec;
    }
    return this.activeEl.currentTime || 0;
  }

  public resetLiveClock(): void {
    if (this.liveMode !== 'none') {
      this.liveStartMs = performance.now();
    }
  }

  public getDuration(): number {
    if (this.usingYoutube) {
      if (this.ytPlayer && this.ytReady) {
        try {
          const d = this.ytPlayer.getDuration();
          if (isFinite(d) && d > 0 && (this.expectedCatalogDuration === undefined ||
            matchesRecordingDuration(d, this.expectedCatalogDuration))) {
            this.ytDuration = d;
            return d;
          }
        } catch {
          // ignore
        }
      }
      return this.ytDuration;
    }
    return isFinite(this.activeEl.duration) ? this.activeEl.duration : 0;
  }

  public isLiveFftActive(): boolean {
    if (this.usingYoutube) return false;
    return Boolean(this.analyser && ((!this.usingFallback && this.corsConnected) || this.liveMode !== 'none'));
  }

  public samplePulse(dtSec?: number): AudioSampleOutput {
    const now = performance.now();
    const dt =
      typeof dtSec === 'number' && Number.isFinite(dtSec)
        ? Math.min(0.05, Math.max(0.001, dtSec))
        : this.lastSampleMs > 0
          ? Math.min(0.05, Math.max(0.001, (now - this.lastSampleMs) * 0.001))
          : 0.016;
    this.lastSampleMs = now;

    // Frame-rate independent impulse decays
    this.vocalImpulse *= Math.exp(-5.4 * dt);
    this.lineAccentImpulse *= Math.exp(-6.2 * dt);

    const playing = this.isPlaying();

    if (!playing) {
      const idle = 0.06 + 0.025 * Math.sin(now * 0.0014);
      const decay = 1 - Math.exp(-5.5 * dt);
      const fastDecay = Math.exp(-8.5 * dt);
      this.smoothSubBass += (idle * 0.7 - this.smoothSubBass) * decay;
      this.smoothBass += (idle - this.smoothBass) * decay;
      this.smoothMid += (idle - this.smoothMid) * decay;
      this.smoothVocal += (idle * 0.5 - this.smoothVocal) * decay;
      this.smoothTreble += (idle * 0.4 - this.smoothTreble) * decay;
      this.smoothEnergy += (idle - this.smoothEnergy) * decay;
      this.beatPulse *= fastDecay;
      for (let i = 0; i < 32; i++) {
        this.spectrumOut[i] *= fastDecay;
      }
      return {
        bass: this.smoothBass,
        subBass: this.smoothSubBass,
        beat: this.beatPulse,
        mid: this.smoothMid,
        vocal: this.smoothVocal,
        treble: this.smoothTreble,
        energy: this.smoothEnergy,
        beatPhase: this.beatPhase,
        isLiveFft: false,
        spectrum: this.spectrumOut,
      };
    }

    const atk = 1 - Math.exp(-24 * dt);
    const rel = 1 - Math.exp(-6.5 * dt);
    const specSmooth = 1 - Math.exp(-22 * dt);

    if (!this.usingYoutube && this.analyser && ((!this.usingFallback && this.corsConnected) || this.liveMode !== 'none')) {
      this.analyser.getByteFrequencyData(this.freqData);
      const binCount = this.freqData.length;
      const sampleRate = this.ctx?.sampleRate || 44100;
      const hzPerBin = sampleRate / (binCount * 2);

      if (!this.logBinsReady) {
        this.buildLogBinMap(sampleRate, binCount);
      }

      const binFor = (hz: number) => Math.min(binCount - 1, Math.max(1, Math.round(hz / hzPerBin)));
      const subEnd = Math.max(3, binFor(140));
      const bassEnd = Math.max(subEnd + 2, binFor(270));
      const vocStart = Math.max(bassEnd, binFor(320));
      const vocEnd = Math.max(vocStart + 6, binFor(3200));
      const trebStart = Math.max(vocEnd, binFor(4000));
      const trebEnd = Math.max(trebStart + 8, binFor(12500));

      let subSum = 0;
      let fluxSum = 0;
      for (let i = 1; i <= subEnd; i++) {
        const cur = this.freqData[i];
        subSum += cur;
        const diff = cur - this.prevFreqData[i];
        if (diff > 0) fluxSum += diff * 1.45;
      }
      const rawSubBass = subSum / (subEnd * 255);

      let bassSum = 0;
      for (let i = 1; i <= bassEnd; i++) {
        const cur = this.freqData[i];
        bassSum += cur;
        if (i > subEnd) {
          const diff = cur - this.prevFreqData[i];
          if (diff > 0) fluxSum += diff * 0.85;
        }
      }
      const rawBass = bassSum / (bassEnd * 255);

      let vocSum = 0;
      for (let i = vocStart; i <= vocEnd; i++) {
        vocSum += this.freqData[i];
      }
      const rawVocal = vocSum / ((vocEnd - vocStart + 1) * 255);

      let trebSum = 0;
      for (let i = trebStart; i <= trebEnd; i++) {
        trebSum += this.freqData[i];
      }
      const rawTreble = trebSum / ((trebEnd - trebStart + 1) * 255);

      // Copy frame into prevFreqData for next frame's spectral flux delta
      this.prevFreqData.set(this.freqData);

      // Logarithmic 32-band spectrum for smooth, full-range visuals
      for (let i = 0; i < 32; i++) {
        const lo = this.logBinMap[i];
        const hi = Math.max(lo, this.logBinMap[i + 1] - 1);
        let maxVal = 0;
        for (let b = lo; b <= hi; b++) {
          if (this.freqData[b] > maxVal) maxVal = this.freqData[b];
        }
        const norm = maxVal / 255;
        this.spectrumOut[i] += (norm - this.spectrumOut[i]) * specSmooth;
      }

      const rawEnergy = rawSubBass * 0.34 + rawBass * 0.26 + rawVocal * 0.28 + rawTreble * 0.12;

      if (rawBass + rawVocal + rawTreble > 0.008) {
        const normFlux = fluxSum / (bassEnd * 255);
        this.smoothSubBass += (rawSubBass - this.smoothSubBass) * (rawSubBass > this.smoothSubBass ? atk : rel);
        this.smoothBass += (rawBass - this.smoothBass) * (rawBass > this.smoothBass ? atk : rel);
        this.smoothVocal += (rawVocal - this.smoothVocal) * (rawVocal > this.smoothVocal ? atk : rel);
        this.smoothMid += ((rawVocal * 0.78 + rawBass * 0.22) - this.smoothMid) * (rawVocal > this.smoothMid ? atk : rel);
        this.smoothTreble += (rawTreble - this.smoothTreble) * (rawTreble > this.smoothTreble ? atk : rel);
        this.smoothEnergy += (rawEnergy - this.smoothEnergy) * (rawEnergy > this.smoothEnergy ? atk : rel);

        const avgRate = 1 - Math.exp(-2.6 * dt);
        this.bassAvg += (rawSubBass - this.bassAvg) * avgRate;
        this.fluxAvg += (normFlux - this.fluxAvg) * avgRate;

        const isFluxSpike = normFlux > Math.max(0.055, this.fluxAvg * 1.48) && rawSubBass > 0.16;
        const isBassSpike = rawSubBass > Math.max(0.24, this.bassAvg * 1.24);
        if ((isFluxSpike || isBassSpike) && now - this.lastBeatMs > 215) {
          const ibi = now - this.lastBeatMs;
          if (ibi >= 310 && ibi <= 1050) {
            const instBpm = 60000 / ibi;
            this.estimatedBpm = this.estimatedBpm * 0.84 + instBpm * 0.16;
          }
          this.lastBeatMs = now;
          this.beatPhase = 0;
          const strength = Math.max(rawSubBass - this.bassAvg, normFlux * 2.2);
          this.beatPulse = Math.min(1, 0.74 + strength * 1.6);
        } else {
          this.beatPulse *= Math.exp(-8.8 * dt);
          this.beatPhase = (this.beatPhase + dt * (this.estimatedBpm / 60)) % 1;
        }

        return {
          bass: Math.min(1, this.smoothBass * 1.24),
          subBass: Math.min(1, this.smoothSubBass * 1.28),
          beat: Math.min(1, Math.max(this.beatPulse, this.lineAccentImpulse * 0.4)),
          mid: Math.min(1, this.smoothMid * 1.28),
          vocal: Math.min(1, this.smoothVocal * 1.32 + this.vocalImpulse * 0.14),
          treble: Math.min(1, this.smoothTreble * 1.35),
          energy: Math.min(1, this.smoothEnergy * 1.25),
          beatPhase: this.beatPhase,
          isLiveFft: true,
          spectrum: this.spectrumOut,
        };
      }
    }

    // Playback-clock-locked BPM Groove + Vocal Impulse Engine (used on CORS-blocked previews)
    const curSec = this.getCurrentTime();
    const beatsPerSec = this.trackBpm / 60;
    const totalBeats = curSec * beatsPerSec;
    const beatFrac = totalBeats - Math.floor(totalBeats);
    const barBeat = Math.floor(totalBeats) % 4;
    this.beatPhase = beatFrac;

    // Punchy 4/4 kick envelope on beats 0 & 2, crisp snare/clap on beats 1 & 3, subtle offbeat groove
    const kickEnv = Math.exp(-beatFrac * (barBeat % 2 === 0 ? 7.2 : 9.8));
    const subDrive = barBeat === 0 ? 1.0 : barBeat === 2 ? 0.88 : 0.42;
    const snareEnv = barBeat % 2 === 1 ? Math.exp(-beatFrac * 8.5) * 0.75 : Math.exp(-Math.abs(beatFrac - 0.5) * 14) * 0.35;
    const hihatFrac = (totalBeats * 2) % 1;
    const hihatEnv = Math.exp(-hihatFrac * 12) * 0.55;

    const targetSub = Math.min(1, 0.14 + kickEnv * subDrive * 0.62 + this.lineAccentImpulse * 0.16);
    const targetBass = Math.min(1, 0.18 + kickEnv * 0.48 + 0.1 * Math.sin(totalBeats * Math.PI * 0.5) + this.lineAccentImpulse * 0.14);
    const targetVocal = Math.min(1, 0.14 + this.vocalImpulse * 0.68 + snareEnv * 0.22);
    const targetMid = Math.min(1, 0.18 + snareEnv * 0.42 + this.vocalImpulse * 0.44);
    const targetTreble = Math.min(1, 0.1 + hihatEnv * 0.52 + this.vocalImpulse * 0.24);
    const targetBeat = Math.min(1, Math.max(kickEnv * (barBeat % 2 === 0 ? 0.86 : 0.48), this.lineAccentImpulse * 0.72));
    const targetEnergy = Math.min(1, targetSub * 0.32 + targetBass * 0.25 + targetVocal * 0.28 + targetTreble * 0.15);

    this.smoothSubBass += (targetSub - this.smoothSubBass) * (targetSub > this.smoothSubBass ? atk : rel);
    this.smoothBass += (targetBass - this.smoothBass) * (targetBass > this.smoothBass ? atk : rel);
    this.smoothVocal += (targetVocal - this.smoothVocal) * (targetVocal > this.smoothVocal ? atk : rel);
    this.smoothMid += (targetMid - this.smoothMid) * (targetMid > this.smoothMid ? atk : rel);
    this.smoothTreble += (targetTreble - this.smoothTreble) * (targetTreble > this.smoothTreble ? atk : rel);
    this.smoothEnergy += (targetEnergy - this.smoothEnergy) * (targetEnergy > this.smoothEnergy ? atk : rel);
    this.beatPulse += (targetBeat - this.beatPulse) * (targetBeat > this.beatPulse ? atk : rel);

    for (let i = 0; i < 32; i++) {
      const bandNorm = i / 31;
      const harmonic = 0.72 + 0.28 * Math.sin(totalBeats * (1.8 + (i % 5) * 0.45) + i * 0.62);
      const val =
        bandNorm < 0.26
          ? targetSub * (1 - bandNorm * 1.1) * harmonic
          : bandNorm < 0.68
            ? (targetVocal * 0.65 + targetMid * 0.35) * harmonic
            : targetTreble * (1.15 - bandNorm * 0.5) * harmonic;
      const clampedVal = Math.min(1, Math.max(0.04, val));
      this.spectrumOut[i] += (clampedVal - this.spectrumOut[i]) * specSmooth;
    }

    return {
      bass: this.smoothBass,
      subBass: this.smoothSubBass,
      beat: this.beatPulse,
      mid: this.smoothMid,
      vocal: this.smoothVocal,
      treble: this.smoothTreble,
      energy: this.smoothEnergy,
      beatPhase: this.beatPhase,
      isLiveFft: false,
      spectrum: this.spectrumOut,
    };
  }

  public dispose(): void {
    this.onStreamError = undefined;
    this.stop();
    this.closeYoutubeWindow();
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
  }
}
