# Trim Bench 2.0

Cut music out of long recordings. Open a file or paste a YouTube link, let Trim Bench find the songs, check the cuts, and export each song as its own tagged MP3 or WAV.

## Starting it

Double-click **`Trim Bench.pyw`**. It opens the editor in its own window (an Edge app window, no browser bars) and starts a small helper in the background. The helper quits about 15 seconds after you close the window.

For a desktop icon: right-click `Trim Bench.pyw` → *Send to* → *Desktop (create shortcut)*.

You can also open `app/index.html` directly in a browser. Everything works except YouTube links and saving straight into a folder (exports download as a .zip instead).

## YouTube links

Paste a link in the box at the top and press Enter. The first time, Trim Bench offers to download **yt-dlp** (a free, open-source downloader, about 25 MB from its official GitHub releases) into `tools/`. Only the audio is downloaded. If a link stops working, use *☰ → Update YouTube downloader*: YouTube changes often and yt-dlp keeps up with it.

If the video has chapters, or a track list with timestamps in its description, Trim Bench uses them to split the songs right away.

## Splitting a long upload into songs

Recordings longer than 6 minutes open in **Split into songs** mode and are split automatically. The detector looks for:

- **gaps**: silence between tracks (the most reliable cue),
- **valleys**: a fade-out followed by a fade-in,
- **changes in the sound**: tone colour and key differ on either side of a crossfade or a hard cut. A breakdown or solo inside a song doesn't count, because the song sounds the same again a little later.

If you know how many songs there are, type the number under *Find songs* and press *Find songs* again. Results are much better that way.

Other ways to mark songs:

- **YouTube chapters**: one click when the video has them.
- **Paste track list…**: paste lines like `0:00 Song` or `Song (3:45)` from the description. A list of names only renames the songs you already have. With *Nudge track-list times* on, each time moves to the nearest real gap or quiet spot.

Fixing cuts:

- Drag any edge on the waveform. A boundary shared by two songs moves for both.
- Use ⇤ / ⇥ in the song list to hear the first or last 6 seconds of a song, exactly as it will be exported.
- `S` splits at the playhead, `M` merges with the next song, `Delete` removes a song (its audio is skipped), and `[` / `]` move a start or end to the playhead.
- Shift+drag over a gap marks a new song.
- Untick a song to leave it out of the export.
- Ctrl+Z / Ctrl+Y undo and redo everything.

## Single trim

For one song: drag across the waveform to select, then choose *Keep selection* or *Remove selection* (cuts the middle out and joins the rest).

## Export

- MP3 (128–320 kbps, several songs encode at once) or 16-bit WAV.
- Tags: title, artist, album, track number (n/total) and year. WAV files get INFO tags.
- Edges: click-free 5 ms tapers by default, or 0.5 s / 1.5 s / 3 s fades.
- Files go to `Music\Trim Bench\<Album>\01 - Title.mp3`. Change the folder under *Export → Change…*.

## Keyboard

`Space` play/pause · `Enter` play selected song · `←/→` move 1 s (Shift: 10 s) · `↑/↓` previous/next song · `[` `]` set start/end · `S` split · `M` merge · `Delete` remove · `+`/`−` zoom · `Z` zoom to song · `F` show all · `Ctrl+Z`/`Ctrl+Y` undo/redo · `Ctrl+O` open · `Ctrl+E` export · `?` all shortcuts. Scroll the waveform to zoom, Shift+scroll to move.

## Files

| Path | What |
| --- | --- |
| `Trim Bench.pyw` | launcher |
| `trim_bench.py` | local helper: serves the app on 127.0.0.1, runs yt-dlp, saves exports (Python 3.8+, standard library only) |
| `app/` | the editor (HTML/CSS/JS). `split.js` is the song detector |
| `tools/` | yt-dlp.exe, once installed |
| `cache/` | downloaded audio, cleared after 2 days |
| `config.json` | your export folder, once changed |
| `tests/split_test.js` | detector tests on generated compilations: `node tests/split_test.js` |

The helper only listens on this computer (127.0.0.1) and only accepts requests from the Trim Bench window. Nothing is uploaded anywhere.
