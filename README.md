# AURA · 3D Listening Room

Play **Night Signal**, a 2:40 electronic spoken-word original with the recording and word timings included on the site. Drag the sculpture or use the arrow keys to turn it. Switch between Knot, Ribbon and Bloom while the track plays. [Open the listening room](https://pranjal3125.github.io/aura-music/)

## Playback and lyrics

- Search for a recording, choose a radio station, or open a local audio file. Catalog playback checks the duration of a matching full recording. If a provider cannot play it, the player offers a retry and local audio. **Instrumental demo** plays Phase Shift, a separate eight-bar loop.
- Full audio streams play directly in AURA. For a YouTube-only recording, select **Open YouTube player** and return to AURA to follow the lyrics. The lyrics fill the stage on phones and desktops. AURA’s play and seek controls follow the source window.
- Open **Lyrics and queue** to see the timing source, match another recording, import a timestamped `.lrc` file, or adjust the offset. Each world highlights one word at a time. Supplied word timestamps follow the recording directly. With line or phrase timestamps, AURA estimates each transition between those anchors. Plain lyrics are available to read in the drawer.
- Select **Starboy Noir** for Scattered Words. Each timed cue appears at a different position. A single link briefly connects consecutive cues during continuous playback. With reduced motion enabled, text stays centered. [Open Starboy Noir](https://pranjal3125.github.io/aura-music/#starboy-noir)
- The Studio includes 14 lyric worlds, edge lighting, visual presets and EQ. **Audio sources** accepts a microphone or shared tab when the browser supports capture. Open **Second screen** for a companion display synchronized with the player.

## Local development

```sh
npm ci
npm run dev
npm test
npm run build
npm run test:browser
```

The browser suite opens an isolated Chrome profile and serves the production build on loopback. It checks the home layout, audio clock, imported lyrics, player controls and companion with deterministic media fixtures. Set `CHROME_PATH` to use a different Chrome executable. Set `AURA_CAPTURE_SCREENSHOTS_DIR` to save the desktop and mobile screenshots.

On Windows, double-click **Start-AURA.bat** to open the development site.
