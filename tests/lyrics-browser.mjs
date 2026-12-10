import assert from 'node:assert/strict';

const enhancedLyrics = [
  '[00:03.00]<00:03.00>Silver <00:06.00>arcs<00:09.00>',
  '[00:33.00]<00:33.00>Golden <00:38.00>echoes<00:43.00>',
  '[01:36.00]<01:36.00>Final <01:42.00>phase<01:47.00>',
].join('\n');
const lineLyrics = '[00:03.00]First whole line\n[00:06.00]\n[00:33.00]Second whole line\n[00:36.00]';

function laterWordFromScore(lrc) {
  const offset = Number(lrc.match(/\[offset:\s*([+-]?\d+)\s*\]/i)?.[1] || 0) / 1000;
  const timestamp = match => Number(match[1]) * 60 + Number(match[2]) + Number('0.' + (match[3] || '0')) - offset;
  for (const line of lrc.split(/\r?\n/)) {
    const words = Array.from(line.matchAll(/<(\d+):([0-5]\d)(?:[.:](\d{1,3}))?>([^<]*)/g));
    for (let i = 0; i + 1 < words.length; i++) {
      const start = timestamp(words[i]), end = timestamp(words[i + 1]);
      const text = words[i][4].trim();
      if (start > 60 && start < 150 && end - start >= 0.24 && text && !/\s/u.test(text)) {
        return { text, time: Math.round((start + end) * 5) / 10 };
      }
    }
  }
  assert.fail('The bundled original needs an enhanced-LRC word after the first minute');
}

export async function verifyLyricsPlayback({ client, baseUrl, delay, capturePage }) {
  const evaluate = expression => client.evalExpr(expression);
  async function until(expression, message) {
    const deadline = Date.now() + 8000;
    do {
      if (await evaluate('Boolean(' + expression + ')')) return;
      await delay(65);
    } while (Date.now() < deadline);
    const actual = await evaluate(`({
      clock: document.querySelector('[aria-label="Seek playback"]')?.value,
      timeLabel: document.querySelector('.stage-timeline span')?.textContent,
      audioTime: window.originalAudio?.currentTime,
      seekableEnd: window.originalAudio?.seekable.length ? window.originalAudio.seekable.end(0) : 0,
      bufferedEnd: window.originalAudio?.buffered.length ? window.originalAudio.buffered.end(0) : 0,
      paint: window.lyricPaint?.rows,
      surface: document.body.innerText.slice(-850)
    })`);
    assert.fail(message + ': ' + JSON.stringify(actual));
  }
  const select = selector => 'document.querySelector(' + JSON.stringify(selector) + ')';
  const click = selector => evaluate(select(selector) + '.click()');
  async function selectWorld(label) {
    await click('summary[aria-label="Choose visual world"]');
    await evaluate(`Array.from(document.querySelectorAll('[role="group"][aria-label="Visual world"] button'))
      .find(button => button.textContent.trim() === ${JSON.stringify(label)}).click()`);
  }
  async function upload(selector, fileExpression) {
    await evaluate(`(async () => {
      const input = ${select(selector)};
      const transfer = new DataTransfer();
      transfer.items.add(${fileExpression});
      input.files = transfer.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
  }
  async function importLyrics(text, badge) {
    await click('[aria-label="Lyrics and queue"]');
    const selector = 'input[aria-label="Import timed lyrics"]';
    await until(select(selector), 'Open LRC import');
    await upload(selector, 'new File([' + JSON.stringify(text) + '], "fixture.lrc", { type: "text/plain" })');
    await until(`document.querySelector('.timeline-drawer')?.innerText.includes(${JSON.stringify(badge)})`, 'Lyric timing badge ' + badge);
    await click('button[title="Close drawer"]');
  }
  const seekRange = select('input[aria-label="Seek playback"]');
  async function seek(seconds) {
    // Preposition the native range one increment early. A trusted ArrowRight then
    // moves it to the requested tenth and commits through the normal keyboard path.
    await evaluate(`(() => {
      const range = ${seekRange};
      range.focus({ preventScroll: true });
      range.value = String(${seconds} - Number(range.step));
    })()`);
    const right = { key: 'ArrowRight', code: 'ArrowRight', windowsVirtualKeyCode: 39 };
    await client.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...right });
    await client.send('Input.dispatchKeyEvent', { type: 'keyUp', ...right });
  }
  const painted = text => `window.lyricPaint.rows.join(' ') === ${JSON.stringify(text)}`;

  // Observe the current paint on this canvas; the accessible caption intentionally
  // contains the complete lyric line while individual words move around the stage.
  async function watchScatteredWords() {
    await selectWorld('Scattered Words');
    await until(select('[data-aura-star-map] canvas'), 'Open scattered lyric world');
    await evaluate(`(() => {
      const ctx = document.querySelector('[data-aura-star-map] canvas').getContext('2d');
      const paint = window.lyricPaint = { rows: [], positions: {} };
      const fill = ctx.fillText.bind(ctx), clear = ctx.clearRect.bind(ctx);
      ctx.clearRect = (...args) => { paint.rows = []; clear(...args); };
      ctx.fillText = (word, ...args) => {
        fill(word, ...args);
        paint.rows.push(word);
        const { e, f } = ctx.getTransform();
        paint.positions[word] = [e, f];
      };
    })()`);
  }

  await client.send('Page.navigate', { url: baseUrl });
  await until(select('.room-hero .play-original'), 'Open the listening room');
  const originalMp3 = new URL('originals/night-signal.mp3', baseUrl).href;
  // The playback engine uses a detached HTMLAudioElement. Observe the real element
  // that play() receives, so hard-coded duration labels cannot pass this check.
  await evaluate(`(() => {
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function (...args) {
      if ((this.currentSrc || this.src) === ${JSON.stringify(originalMp3)}) {
        window.originalAudio = this;
        HTMLMediaElement.prototype.play = play;
      }
      return play.apply(this, args);
    };
  })()`);
  await click('.room-hero .play-original');
  await until(`document.querySelector('.stage-track-name strong')?.textContent === 'Night Signal' &&
    document.querySelector('[aria-label="Pause"]') && window.originalAudio?.currentTime > 0.15`, 'Play the original MP3 from the hero');
  const originalDuration = await evaluate('window.originalAudio.duration');
  assert.ok(Math.abs(originalDuration - 160) < 1, 'Actual MP3 must last about 160 seconds: ' + originalDuration);
  assert.ok(Math.abs(Number(await evaluate(seekRange + '.max')) - originalDuration) < 0.1, 'Original timeline must use the decoded duration');
  await click('[aria-label="Pause"]');
  await until(`document.querySelector('[aria-label="Play"]') && window.originalAudio.paused`, 'Pause the original');
  await click('[aria-label="Lyrics and queue"]');
  await until(`document.querySelector('.timeline-drawer')?.innerText.includes('TIMED WORDS')`, 'Read the original’s supplied word timings');
  await click('button[title="Close drawer"]');
  const scoreResponse = await fetch(new URL('originals/night-signal.lrc', baseUrl));
  assert.ok(scoreResponse.ok, 'Read the bundled original score');
  const cue = laterWordFromScore(await scoreResponse.text());
  await watchScatteredWords();
  await seek(cue.time);
  await until(painted(cue.text), 'Show the bundled score word at ' + cue.time + ' seconds');
  assert.ok(await evaluate(`window.originalAudio.paused && Math.abs(window.originalAudio.currentTime - ${cue.time}) < 0.15`),
    'The paused MP3 and visible lyric must share the selected timestamp');
  await capturePage?.('night-signal-scattered-words.png');
  await seek(0.8);
  // Record foreground words actually painted while the shipped MP3 plays through
  // the opening vocal. Check the transition times independently of the stage cursor.
  const livePaints = await evaluate(`new Promise((resolve, reject) => {
    const firstPaints = {};
    const deadline = performance.now() + 9000;
    const audio = window.originalAudio;
    function observe() {
      const word = window.lyricPaint.rows.at(-1);
      if (word && !(word in firstPaints)) firstPaints[word] = audio.currentTime;
      if (audio.currentTime >= 2.65) resolve(firstPaints);
      else if (performance.now() > deadline) reject(new Error('Opening vocal did not play'));
      else requestAnimationFrame(observe);
    }
    document.querySelector('button[aria-label="Play"]').click();
    requestAnimationFrame(observe);
  })`);
  for (const [word, onset] of [['Can', 1.250], ['you', 1.467], ['hear', 1.642], ['the', 1.877], ['rain?', 1.991]]) {
    assert.ok(livePaints[word] >= onset - 0.025 && livePaints[word] <= onset + 0.14,
      'Playing MP3 should paint ' + word + ' at ' + onset + ', observed ' + JSON.stringify(livePaints));
  }
  await click('[aria-label="Back to Home"]');
  await until(select('.room-hero .play-original'), 'Return home after original playback');

  const catalogTrack = "Array.from(document.querySelectorAll('.room-track')).find(b => b.textContent.includes('Kesariya'))";
  await until(catalogTrack, 'Load the catalog');
  await evaluate(catalogTrack + '.click()');
  await until(select('button[aria-label="Pause"]'), 'Play the catalog recording');
  await click('[aria-label="Pause"]');
  await watchScatteredWords();
  await seek(13.8);
  await click('[aria-label="Play"]');
  for (const word of ['Mujhko', 'itna', 'bataye', 'koi']) {
    await until(`window.lyricPaint.rows.at(-1) === ${JSON.stringify(word)}`, 'Catalog line must transition to ' + word);
  }
  await click('[aria-label="Back to Home"]');

  const audioInput = 'input[aria-label="Play a local audio file"]';
  await until(select(audioInput), 'Return to music search');
  const fixtureUrl = new URL('mock-audio.wav?duration=120', baseUrl).href;
  await upload(audioInput, `new File([await (await fetch(${JSON.stringify(fixtureUrl)})).blob()],
    'Fixture Quartet - Full Master.wav', { type: 'audio/wav' })`);
  await until(`document.querySelector('.stage-source-tag')?.textContent === 'Full' &&
    Number(${seekRange}?.max) === 120 && !!document.querySelector('[aria-label="Pause"]')`, 'Play the full two-minute local recording');
  await click('[aria-label="Pause"]');
  await until(select('button[aria-label="Play"]'), 'Pause the recording');
  await importLyrics(enhancedLyrics, 'TIMED WORDS');
  await watchScatteredWords();
  await seek(34);
  await until(painted('Golden'), 'Seek beyond the preview boundary to the first word of line two');
  await seek(39);
  await until(painted('echoes'), 'Seek to the second word in the same line');
  const frozen = await evaluate(seekRange + '.value');
  await delay(360);
  assert.equal(await evaluate(seekRange + '.value'), frozen, 'The paused clock must stay fixed');
  await seek(103);
  await until(painted('phase'), 'Seek to an exact word near the end of the recording');
  await seek(4);
  await until(painted('Silver'), 'Seek backward to the first lyric');
  const locations = await evaluate('window.lyricPaint.positions');
  assert.notDeepEqual(locations.Golden, locations.echoes, 'Consecutive words must appear at distinct locations');
  await seek(5.5);
  await click('[aria-label="Play"]');
  await until(painted('arcs'), 'Playback must advance across an enhanced-LRC word boundary');
  await until(`Number(${seekRange}.value) >= 6`, 'Real audio clock must advance after resuming');
  await click('[aria-label="Pause"]');
  await until(select('button[aria-label="Play"]'), 'Pause before importing line-only LRC');
  await seek(20);
  await until(`!window.lyricPaint.rows.some(text => ['Silver', 'arcs', 'Golden', 'echoes'].includes(text))`, 'Silence between timestamped words');

  await importLyrics(lineLyrics, 'ESTIMATED WORDS');
  await seek(32.8);
  await click('[aria-label="Play"]');
  for (const word of ['Second', 'whole', 'line']) {
    await until(`window.lyricPaint.rows.at(-1) === ${JSON.stringify(word)}`, 'Advance to ' + word + ' during ordinary line-timed playback');
  }
  await click('[aria-label="Pause"]');
  const places = await evaluate('window.lyricPaint.positions');
  assert.notDeepEqual(places.Second, places.whole);
  assert.notDeepEqual(places.whole, places.line);
  await seek(34.6);
  await until(painted('whole'), 'Seek backward within an estimated phrase');
  await selectWorld('Sculpture');
  await until(`(() => {
    const line = document.querySelector('.sculpture-line');
    return line?.textContent.trim() === 'Second whole line' && line.querySelector('[data-current-word]')?.textContent === 'whole';
  })()`, 'Sculpture keeps the same highlighted word after the world changes');

  const search = select('input[aria-label="Search songs and artists"]');
  await evaluate(`(() => {
    const input = ${search};
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Unreleased Studio Test');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  const result = `Array.from(document.querySelectorAll('[data-results-open="true"] button'))
    .find(button => button.textContent.includes('Unreleased Studio Test'))`;
  await until(result, 'Receive the catalog-only search result');
  await evaluate(result + '.click()');
  await until(`document.querySelector('.stage-source-state')?.innerText.includes('Full track unavailable') &&
    !!document.querySelector('button[aria-label="Retry full track"]')`, 'Keep preview-only catalog items unavailable');
  assert.equal(await evaluate(seekRange + '.disabled'), true, 'An unavailable item must have no playable timeline');
}
