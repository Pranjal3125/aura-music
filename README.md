# AURA — AI-Directed OLED Music Visualizer & Synced Lyrics

A lightweight, 60fps pure-OLED dark-room music stage with instant song search, real-time word-synced lyrics, album-matched GPU perimeter edge lighting, and autonomous + optional Gemini AI vibe direction.

## Live Demo
👉 **https://pranjal3125.github.io/aura-music/**

## Key Features
- **Instant Song Search & Full Streams**: Search Hindi, Bollywood, Punjabi, Indie & Global tracks with direct 320kbps streams, YouTube full-track playback, Apple catalog search, and local audio drag-and-drop.
- **13 Real-Time Synced Lyric Visual Worlds**: Powered by LRCLIB with word-level cursor tracking across `Apple UI Reel`, `Signal Sculpture`, `Constellation`, `Fisheye`, `Branches`, `Web`, `Tunnel`, `Mirror`, `Glitch`, `Kinetic`, `Liquid`, `Editorial Serif`, and `Codestyle`.
- **GPU Perimeter Edge Lighting (`LumnEdgeCanvas`)**: 5 reactive ambient modes (`Lumn Vivid`, `Laser Orbit`, `Violet Prism`, `Breathing Aura`, `Off`) driven by live BPM groove & vocal impulse detection.
- **Autonomous Vibe Brain + Optional Gemini Director**: Automatically adapts color palette, lyric stage, edge lighting, and particle atmosphere (`Cosmos`, `Rain`, `Embers`) to every song.
- **Dual-Monitor Companion Mode**: Open `?mode=companion` (`C`) on a second monitor for a synced spinning vinyl + edge lighting display.
- **Resilient User Preferences**: Persists volume, 3-band EQ, preset locks, and visual modes across `localStorage` and cookies with automatic sanitization.

## Local Development

```bash
npm install
npm run dev       # Start Vite dev server
npm test          # Run 25+ automated core & React UI tests
npm run build     # Type-check with TypeScript and build production bundle
```

On Windows, you can also double-click **`Start-AURA.bat`** to launch AURA locally.
