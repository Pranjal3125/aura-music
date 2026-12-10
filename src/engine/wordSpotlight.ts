import type { LyricLine, LyricStyleId, SongItem, SpotlightCue } from '../types';

// An authored visual score for the bundled 8-bar, 112 BPM instrumental.
// It is displayed only in its typography demo, and never returned by lyric search.
const beat = 60 / 112;
const demoScore: LyricLine[] = [
  'Light moves through glass', 'One wave takes shape', 'A thread of silver', 'Spins across the room',
  'Soft echoes cross paths', 'Each pulse travels further', 'The colors drift apart', 'And settle into silence',
].map((text, bar) => ({
  text, start: bar * 4 * beat, end: (bar + 1) * 4 * beat, wordTiming: 'explicit',
  words: text.split(' ').map((word, index) => ({
    text: word, start: (bar * 4 + index) * beat, end: (bar * 4 + index + 1) * beat,
  })),
}));

const stageLines = new WeakMap<LyricLine[], LyricLine[]>();

/** All visual worlds share the supplied timing resolution, including across seeks and displays. */
export function getStageCues(lyrics: LyricLine[], source: SongItem['source'] | undefined, style: LyricStyleId) {
  if (!lyrics.length) return source === 'demo' && style === 'star_map' ? demoScore : lyrics;
  const cached = stageLines.get(lyrics);
  if (cached) return cached;
  const normalized = lyrics.map((line): LyricLine => {
    if (line.wordTiming === 'explicit' && line.words.length) return line;
    const { text, start, end } = line;
    return { ...line, wordTiming: 'estimated', words: [{ text, start, end }] };
  });
  stageLines.set(lyrics, normalized);
  stageLines.set(normalized, normalized);
  return normalized;
}

// A seek returns to the same position. Exclude the two most recent positions so
// short words cannot flicker in place or bounce between two corners.
function buildCues(lines: LyricLine[], songId: string) {
  let seed = 2166136261;
  for (const char of songId) seed = Math.imul(seed ^ char.charCodeAt(0), 16777619);
  const coordinate = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return 0.04 + 0.92 * seed / 4294967296;
  };
  const points: SpotlightCue[] = [];
  return lines.map(line => {
    const wordCues = line.wordTiming === 'explicit' && line.words.length > 0;
    const timings = wordCues ? line.words : [line];
    return timings.map(source => {
      const index = points.length;
      const last = points[index - 1], beforeLast = points[index - 2];
      let x = 0.5, y = 0.5, best = -1;
      for (let attempt = 0; attempt < 16; attempt++) {
        const px = coordinate(), py = coordinate();
        const score = Math.min(
          last ? Math.hypot(px - last.x, py - last.y) : 1,
          beforeLast ? 1.65 * Math.hypot(px - beforeLast.x, py - beforeLast.y) : 1
        );
        if (score > best) { best = score; x = px; y = py; }
        if (best >= 0.36) break;
      }
      const cue: SpotlightCue = {
        text: source.text, start: source.start, end: source.end,
        unit: wordCues ? 'word' : 'line', index, x, y,
      };
      points.push(cue);
      return cue;
    });
  });
}

const scenes = new WeakMap<LyricLine[], { songId: string; lines: SpotlightCue[][] }>();

export function getSpotlightCue(lyrics: LyricLine[], songId: string, lineIndex: number, wordIndex: number) {
  if (lineIndex < 0 || lineIndex >= lyrics.length || wordIndex < 0) return undefined;
  let scene = scenes.get(lyrics);
  if (!scene || scene.songId !== songId) {
    scene = { songId, lines: buildCues(lyrics, songId) };
    scenes.set(lyrics, scene);
  }
  const row = scene.lines[lineIndex];
  return row[0]?.unit === 'line' ? row[0] : row[wordIndex];
}

export function connectorAt(ageMs: number, durationMs: number) {
  const life = Math.min(280, durationMs * 0.5);
  if (!(ageMs > 0 && ageMs < life)) return undefined;
  const t = ageMs / life;
  const fade = Math.min(1, (1 - t) / 0.56);
  return { extent: 1 - (1 - Math.min(1, t / 0.34)) ** 3, alpha: Math.min(1, t / 0.1) * fade * fade };
}

export function isContinuousCue(from: SpotlightCue | undefined, to: SpotlightCue | undefined, elapsed: number, wallDelta: number) {
  return Boolean(from && to && to.index === from.index + 1 && to.start - from.end < 0.55 &&
    elapsed >= -0.035 && elapsed <= wallDelta + 0.16);
}
