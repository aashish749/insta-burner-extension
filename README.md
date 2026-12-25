# Organic Hub Extension (Chrome)

Notes & plan for the Organic Hub (send to-dos to Claude), plus the Instagram helper: download, preview, music. (Was called InstaBurner / Outlier.) Profile pages are left exactly as Instagram draws them (no sort button, nothing added inside the grid tiles; hover a reel for the preview + download buttons).

## Install

1. Click **Code → Download ZIP** on this page and unzip it (or `git clone` the repo).
2. Open `chrome://extensions` in Chrome.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and pick the unzipped folder.
5. Open any Instagram profile and hover a reel for preview + download.

## Update

- A red **NEW** on the extension icon = a newer version is out. The Hub shows a bar at the top too.
- Mac: paste this in Terminal, then click **Reload extension** in the Hub (or `chrome://extensions` → ↻):
  `curl -fsSL https://organichub.agency/extension-update.sh | bash`
  It finds the folder your browser loads the extension from and puts the new files in it. Your notes stay.
- Windows: download the ZIP again, drag the new files into your **old** folder (Replace), then `chrome://extensions` → ↻ reload.

## Music extractor 🎵

- **On any reel you're watching:** click the 🎵 button (under the ✂ trim button) to download its music.
- **In the reel preview:** the side panel shows the song name + artist, with *Download music*, *Audio page ↗* and *Copy song name*. Hotkey **A**.
- Licensed songs download as the clean full track; original sounds as the creator's audio; reels with no music tag fall back to the reel's own audio track.
- Files go to `Downloads/Outlier/music/<artist>-<song>.m4a`.

## Mobile-style search 🔎

- Type in Instagram's search box and press **Enter** (or click the blue *Posts & reels* pill in the box): opens the grid of posts + reels for those words, like search on the phone, instead of only accounts.

## Notes 📝

- Click the extension icon to open your notes in the sidebar. (✂ on a reel opens the trim editor there instead.)
- Hover the button at the top left to open the sidebar with your folders and notes. It closes when you move away. Drag a note onto a folder to move it, or use the picker in the header. Deleting a folder keeps its notes.
- **Add to Burner:** the bookmark button on a reel (under 🎵) saves its video and link into the *Inspiration* folder.
- Saved reels show *Open on Instagram ↗*, *Copy link* and *Open in editor ✂* (opens the saved video in the trim editor).
- The sidebar has a search bar: finds notes by title, text or reel link. Esc clears it.
- Type `/` for blocks: text, headings 1–3, to-do, bulleted and numbered lists, callout, accordion, image, gallery, divider.
- Images can also be pasted or dropped in.
- Notes save automatically on this computer. Removing the extension deletes them (unless they're synced to the Hub).

## Plan → Claude 📋

- To-dos can have sub-to-dos: **Tab** makes a to-do a sub-to-do of the one above, **Shift+Tab** moves it back out.
- Hover a to-do → **↗ Send to Claude**. Write (or speak 🎤) the details: what exactly, links, "done when…".
  - **Run now:** the chat opens in the Hub's Claude panel.
  - **Schedule:** pick a time; your Mac starts it by itself then (Coffee ☕ keeps it awake until then).
- Claude ticks the sub-tasks off in your note while it works, adds sub-tasks it finds, and leaves a "↳ done: …" line or a question.
- Badges on the to-do: ⏰ time · ● Claude on it · ? needs you · ✓ done.
- Links in notes are clickable. 🎤 in the header writes what you say where the cursor is (English, Nepali or mixed).
  The first time, a tab asks you to allow the microphone.

## Claude's space 🔒

- A note **Claude Work** and the folders **Claude Work** and **Claude** are always there and can't be deleted or renamed.
- Claude writes its plan there as to-dos for every multi-step job, ticks them off while it works, and marks
  ⏳ waiting on something / ❓ needs your decision. Bigger projects get their own note in those folders.

## Hub sync ☁ (Claude Code reads your notes)

Nothing to set up: if you're signed in to **organichub.agency** in this browser, your notes sync by themselves
(a few seconds after each edit, every 5 min as a backup). Your Claude Code (connected to the Hub) can then read them: just say "read my notes about …".

- You only see it when something is wrong: signed out of the Hub (with a *Sign in to the Hub* button) or sync failing for 15+ min. Otherwise it stays hidden.
- Each person's notes stay theirs: your Claude Code only sees your own notes.
- Text, folders, to-dos and saved reel links sync. Images and reel videos stay in the browser.
- Deleted notes are removed from the Hub too.
