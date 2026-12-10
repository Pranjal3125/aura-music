import { useEffect, useId, useRef, useState, type ComponentProps, type CSSProperties } from 'react';
import {
  ArrowRight, ArrowUpRight, AudioLines, Check, ChevronDown, Compass,
  Disc3, Hand, Layers3, Library, Mic, MonitorPlay, MonitorSmartphone, Play,
  Radio, SlidersHorizontal, Upload, Volume2,
} from 'lucide-react';
import type { SongItem, VibePalette } from '../types';
import { VIBE_PRESETS } from '../data/presets';
import { SearchBar } from './SearchBar';
import { ShapePicker, SignalSculpture, type SculptureForm } from './SignalSculpture';
import './listening-room.css';

const SECTIONS = [
  { id: 'discover', label: 'Discover', icon: Compass },
  { id: 'worlds', label: 'Visual worlds', icon: Layers3 },
  { id: 'library', label: 'Track library', icon: Library },
  { id: 'stations', label: 'Radio', icon: Radio },
] as const;

const SUGGESTIONS = [
  ['No Lie · Sean Paul', 'No Lie Sean Paul Dua Lipa'], ['Starboy · The Weeknd', 'Starboy The Weeknd'],
  ['Kesariya', 'Kesariya Arijit Singh'], ['Tum Hi Ho', 'Tum Hi Ho Arijit Singh'],
  ['Apna Bana Le', 'Apna Bana Le Arijit Singh'], ['Blinding Lights', 'Blinding Lights The Weeknd'],
];

const STATIONS = [
  ['Violet Pop & Dance', 'Sean Paul Dua Lipa The Weeknd', '#bd9efa'],
  ['Trending Hindi', 'Arijit Singh Pritam Hindi', '#ffac8a'],
  ['Bollywood Soul', 'Arijit Singh Atif Aslam Bollywood', '#e5c395'],
  ['Indie Chill', 'Anuv Jain Indie India', '#95c7e1'],
  ['Punjabi Hits', 'Diljit Dosanjh AP Dhillon Punjabi', '#a3d6bd'],
  ['Electronic / Audius', 'Electronic Synthwave', '#a2abff'],
];

const WORLD_ART = [
  { id: 'verci-lumn', art: 'lumn', caption: 'Liquid light' },
  { id: 'starboy-noir', art: 'noir', caption: 'Scattered words' },
  { id: 'neon-fisheye', art: 'optical', caption: 'Optical glass' },
  { id: 'cyber-samurai', art: 'cyber', caption: 'Digital glitch' },
];

function trackDuration(song: SongItem) {
  const seconds = song.fullDuration || (song.isFullTrack ? song.duration : 0);
  if (!seconds || !Number.isFinite(seconds)) return '—';
  return Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');
}

interface Props {
  featured: SongItem[];
  loading: boolean;
  activePreset: string;
  studioOpen: boolean;
  savedVolume: number;
  form: SculptureForm;
  palette: VibePalette;
  search: ComponentProps<typeof SearchBar>;
  onForm: (form: SculptureForm) => void;
  onOriginal: () => void;
  originalDuration: string;
  onDemo: () => void;
  onPlay: (song: SongItem) => void;
  onRetry: () => void;
  onSuggest: (term: string) => void;
  onPreset: (id: string) => void;
  onStation: (label: string, query: string) => void;
  onStudio: () => void;
  onCompanion: () => void;
  onCapture: (kind: 'tab' | 'mic') => void;
}

export function ListeningRoom({ featured, loading, activePreset, studioOpen, savedVolume, form, palette, search, onForm, onOriginal, originalDuration, onDemo, onPlay, onRetry, onSuggest, onPreset, onStation, onStudio, onCompanion, onCapture }: Props) {
  const fileId = useId();
  const scrollRef = useRef<HTMLElement>(null);
  const inputMenu = useRef<HTMLDetailsElement>(null);
  const [section, setSection] = useState<string>('discover');
  const onPresetRef = useRef(onPreset);
  onPresetRef.current = onPreset;

  useEffect(() => {
    const container = scrollRef.current;
    if (!container) return;
    const sections = SECTIONS.map(item => document.getElementById(item.id)).filter((el): el is HTMLElement => !!el);
    // Measure headers on crossing, including direct links and ordinary scrolling.
    const updateSection = () => {
      const cut = container.getBoundingClientRect().top + Math.min(160, container.clientHeight / 3);
      const past = sections.filter(el => el.getBoundingClientRect().top <= cut);
      const atBottom = container.scrollTop > 0 && container.scrollHeight - container.scrollTop - container.clientHeight < 3;
      const twoColumns = sections.at(-1)?.offsetTop === sections.at(-2)?.offsetTop;
      const last = atBottom ? 'stations' : past.at(-1)?.id ?? 'discover';
      setSection(twoColumns && last === 'stations' && window.location.hash !== '#stations' ? 'library' : last);
    };
    const observer = new IntersectionObserver(updateSection, { root: container, rootMargin: '0px 0px -60% 0px', threshold: [0, 0.05, 1] });
    sections.forEach(el => observer.observe(el));
    const handleHash = () => {
      const id = window.location.hash.slice(1);
      if (!id) return;
      const element = document.getElementById(id);
      if (!element || !container.contains(element)) return;
      const isWorld = WORLD_ART.some(world => world.id === id);
      if (isWorld) onPresetRef.current(id);
      element.scrollIntoView({ block: isWorld ? 'center' : 'start' });
      updateSection();
    };
    handleHash();
    window.addEventListener('hashchange', handleHash);
    return () => { observer.disconnect(); window.removeEventListener('hashchange', handleHash); };
  }, []);

  useEffect(() => {
    const dismiss = (event: PointerEvent) => {
      const menu = inputMenu.current;
      if (menu?.open && event.target instanceof Node && !menu.contains(event.target)) menu.open = false;
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !inputMenu.current?.open) return;
      inputMenu.current.open = false;
      inputMenu.current.querySelector('summary')?.focus();
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', dismiss); document.removeEventListener('keydown', escape); };
  }, []);

  const closeInputMenu = () => { if (inputMenu.current) inputMenu.current.open = false; };

  return (
    <div className="room-layout">
      <aside className="room-rail">
        <a className="room-brand" href="#discover" aria-label="AURA home">
          <span className="aura-mark" aria-hidden="true"><i /><i /><i /><i /></span>AURA
        </a>
        <nav className="room-nav" aria-label="Browse">
          {SECTIONS.map(({ id, label, icon: Icon }) => (
            <a key={id} href={'#' + id} aria-current={section === id ? 'location' : undefined} onClick={() => setSection(id)}>
              <Icon aria-hidden="true" /><span>{label}</span>
            </a>
          ))}
        </nav>
        <div className="rail-bottom">
          <button onClick={onCompanion} title="Open second screen"><MonitorSmartphone /><span>Second screen</span><ArrowUpRight size={14} /></button>
          <div className="rail-volume" title={'Saved volume ' + savedVolume + '%'}><Volume2 /><span>Output volume</span><b>{savedVolume}%</b></div>
        </div>
      </aside>

      <div className="room-workspace">
        <header className="room-header">
          <a className="mobile-brand" href="#discover" aria-label="AURA home"><span className="aura-mark" aria-hidden="true"><i /><i /><i /><i /></span></a>
          <div className="room-global-search"><SearchBar {...search} accentColor="#baa4ff" /></div>
          <details className="source-menu" ref={inputMenu}>
            <summary aria-label="Audio sources" title="Audio sources"><AudioLines /><span>Audio sources</span><ChevronDown size={13} /></summary>
            <div className="source-options">
              <button onClick={() => { closeInputMenu(); document.getElementById(fileId)?.click(); }}><Upload />Upload audio</button>
              <button onClick={() => { closeInputMenu(); onCapture('tab'); }}><MonitorPlay />Visualize tab audio</button>
              <button onClick={() => { closeInputMenu(); onCapture('mic'); }}><Mic />Use microphone</button>
              <button className="source-companion" onClick={() => { closeInputMenu(); onCompanion(); }}><MonitorSmartphone />Open second screen</button>
            </div>
          </details>
          <input id={fileId} className="sr-only" type="file" accept="audio/*" tabIndex={-1} aria-label="Upload audio" onChange={e => {
            const file = e.currentTarget.files?.[0];
            if (file) search.onUploadLocalFile(file);
            closeInputMenu();
            e.currentTarget.value = '';
          }} />
          <button className="room-studio" onClick={onStudio} aria-expanded={studioOpen}><SlidersHorizontal /><span>Studio</span></button>
        </header>

        <main ref={scrollRef} className="listening-room" aria-label="Listening room">
          <div className="room-content">
            <div className="room-title"><h1>Listening room</h1><button onClick={() => document.getElementById(fileId)?.click()}><Upload size={14} />Open audio file</button></div>
            <section className="room-hero" id="discover" aria-labelledby="feature-title">
              <div className="hero-copy">
                <div className="feature-credit"><Disc3 size={15} />AURA Original · {originalDuration}</div>
                <h2 id="feature-title">Night <em>Signal</em></h2>
                <p>Late-night synths and a spoken vocal, with lyrics timed to every word.</p>
                <div className="hero-actions">
                  <button className="play-original" onClick={onOriginal}><Play size={15} fill="currentColor" />Play track</button>
                  <button className="launch-demo" onClick={onDemo} title="Play Phase Shift, the short instrumental demo">Instrumental demo <ArrowUpRight size={14} /></button>
                </div>
              </div>
              <div className="hero-exhibit">
                <div className="exhibit-floor" aria-hidden="true" />
                <SignalSculpture form={form} palette={palette} />
                <span className="exhibit-hint"><Hand size={13} />Drag to rotate</span>
                <ShapePicker form={form} onChange={onForm} />
              </div>
            </section>

            <section id="worlds" className="world-section" aria-labelledby="worlds-title">
              <div className="section-heading"><h2 id="worlds-title">Visual worlds</h2><button onClick={onStudio} aria-label="Open all presets in Studio">All presets <ArrowUpRight size={15} /></button></div>
              <div className="world-grid">
                {WORLD_ART.map(({ id, art, caption }) => {
                  const preset = VIBE_PRESETS.find(item => item.id === id)!;
                  const selected = activePreset === id;
                  return (
                    <button id={id} key={id} className="world-card" aria-pressed={selected} title={preset.description} onClick={() => onPreset(id)}>
                      <div className="world-art"><img src={'./worlds/' + art + '.webp'} alt="" width="600" height="310" decoding="async" />
                        <span className="world-check">{selected ? <Check size={14} /> : <ArrowUpRight size={14} />}</span>
                      </div>
                      <span className="world-title">{preset.name}</span><span className="world-caption">{caption}</span>
                    </button>
                  );
                })}
              </div>
            </section>

            <div className="room-catalog">
              <section id="library" aria-labelledby="library-title">
                <div className="section-heading"><h2 id="library-title">Track library</h2><Library aria-hidden="true" size={18} /></div>
                {loading ? (
                  <div className="track-list" aria-label="Loading featured tracks" aria-busy="true">{Array.from({ length: 6 }, (_, i) => <div className="track-placeholder" key={i}><i /><span /></div>)}</div>
                ) : featured.length === 0 ? (
                  <div className="track-empty"><p>The catalog is unavailable. Play Night Signal or open a local audio file.</p><button onClick={onRetry}>Retry catalog <ArrowRight size={14} /></button></div>
                ) : (
                  <div className="track-list">
                    {featured.map((song, index) => (
                      <button key={song.id} className="room-track" onClick={() => onPlay(song)}>
                        <span className="track-cover" style={{ '--hue': (246 + index * 51) % 360 } as CSSProperties}>
                          <Disc3 size={22} aria-hidden="true" />
                          {song.artworkUrl && <img key={song.artworkUrl} src={song.artworkUrl} alt="" width="46" height="46" loading="lazy" decoding="async" onError={e => { e.currentTarget.hidden = true; }} />}
                          <span className="cover-play"><Play size={15} fill="currentColor" /></span>
                        </span>
                        <span className="track-text"><strong>{song.title}</strong><small>{song.artist}</small></span>
                        <span className="track-length">{trackDuration(song)}</span>
                      </button>
                    ))}
                  </div>
                )}
                <div className="search-suggestions" aria-label="Suggested searches">{SUGGESTIONS.map(([label, query]) => <button key={query} onClick={() => onSuggest(query)}>{label}</button>)}</div>
              </section>
              <section id="stations" aria-labelledby="stations-title">
                <div className="section-heading"><h2 id="stations-title">Radio stations</h2><Radio size={19} aria-hidden="true" /></div>
                <div className="station-list">{STATIONS.map(([label, query, color]) => (
                  <button key={label} onClick={() => onStation(label, query)} style={{ '--station': color } as CSSProperties}>
                    <span className="station-icon"><Radio size={17} /></span>{label}<ArrowUpRight size={15} />
                  </button>
                ))}</div>
              </section>
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}
