# 日本語ヘルパー — Nihongo Helper

A local web app for live Japanese phone calls — deliveries, clinics, banks, utilities, and support lines. It transcribes caller audio in Japanese and English, extracts key details (prices, dates, tracking/reference numbers, IVR keypad menus), and drafts polite Romaji-first replies you can read aloud immediately.

![Live call workspace in dark mode](docs/screenshots/live.png)

## Features

- **Unexpected & planned calls:** Jump straight into live listening on an incoming call, or enter your goal beforehand to generate an opening line, likely questions, and custom ASR vocabulary.
- **Flexible audio capture:** Use **System audio + Mic** (or **System audio only**) for FaceTime/Continuity calls, or **Speakerphone** for a physical phone beside your Mac with quick **Mute (`M`)** while you speak.
- **Key details & IVR cards:** Prices, dates, names, reference numbers, and next steps pin above the transcript; automated keypad menus (`〜番を押してください`) render as `[Press 1]` / `[Press 2]` cards.
- **Instant lifelines & floating window:** Keys `1`–`6` surface zero-latency fallback phrases (*Slower?*, *Say again?*, *One moment*, etc.), `/` asks for any custom line, and **Float** opens an always-on-top Picture-in-Picture reply window.
- **Local-only history & Personal Info:** Details and call logs stay on disk in `data/` with Markdown export and a 1-click **Dark / Light** theme toggle.

## Screenshots

<details>
<summary>Start screen &amp; light theme</summary>

![Start screen](docs/screenshots/start.png)

![Live call workspace in light mode](docs/screenshots/live-light.png)

</details>

## Quick Start

Requires **Node 20+**, **Google Chrome**, and a **Gemini API key with billing enabled** (Live API models are not on the free tier).

```bash
npm install
cp .env.example .env   # add GEMINI_API_KEY from aistudio.google.com/apikey
npm run dev            # http://localhost:5173
```

Useful checks:

```bash
npm test               # parser, turn detection, drafting, and store tests
npm run doctor         # verify Gemini Live reachability before a call
```

Rehearse without a live call by placing an audio file in `public/` and opening `http://localhost:5173/?feed=/your-file.mp3`.

## Keyboard Shortcuts

| Key | Action |
|---|---|
| `⌘↵` | Draft a reply now |
| `/` | Type what you want to say or ask |
| `1`–`6` | Instant backup phrases (`Esc` returns to reply) |
| `Space` | Lock/unlock current reply (or jump to newest) |
| `[` `]` | Step through earlier/later replies |
| `M` | Mute/unmute caller capture in Speakerphone mode |
