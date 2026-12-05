# Outlier — Reel Analytics (Chrome extension)

Find outlier reels on any Instagram profile: median, average, outlier score, sort & filter.

## Install

1. Click **Code → Download ZIP** on this page and unzip it (or `git clone` the repo).
2. Open `chrome://extensions` in Chrome.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and pick the unzipped folder.
5. Open any Instagram profile and click the extension icon.

## Music extractor 🎵

- **On any reel you're watching:** click the 🎵 button (under the ✂ trim button) to download its music.
- **In the reel preview:** the side panel shows the song name + artist, with *Download music*, *Audio page ↗* and *Copy song name*. Hotkey **A**.
- Licensed songs download as the clean full track; original sounds as the creator's audio; reels with no music tag fall back to the reel's own audio track.
- Files go to `Downloads/Outlier/music/<artist>-<song>.m4a`.
