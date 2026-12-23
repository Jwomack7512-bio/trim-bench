# Trim Bench 2.4

Cut music out of long recordings. Open a file or paste a YouTube link, let Trim Bench find the songs, check the cuts, and export each song as its own tagged MP3, M4A, FLAC or WAV. Everything except fetching YouTube links works offline.

### ⬇ [Download Trim Bench for Windows](https://github.com/Jwomack7512-bio/trim-bench/releases/latest)

On the download page, get **`TrimBench-…-Setup.exe`** and double-click it. That's the whole install. It needs Windows 10 or 11.

## Installing on a Windows PC

Download **`TrimBench-…-Setup.exe`** (or the `.zip`) from the [Releases page](https://github.com/Jwomack7512-bio/trim-bench/releases/latest). To build those files yourself, see [Building the installers](#building-the-installers).

- **Setup.exe**: double-click it. Because it isn't code-signed, Windows may show *"Windows protected your PC"*. Click *More info → Run anyway*.
- **Zip**: right-click → *Extract All*, then double-click **`Install Trim Bench.cmd`** in the extracted folder.

What the installer does:

- installs for the current user only, with no admin rights needed, into `%LOCALAPPDATA%\Programs\Trim Bench`,
- adds Start menu and desktop shortcuts,
- adds an entry under *Settings → Apps*, where you uninstall it.

Uninstalling leaves your exported songs alone.

The installer carries its own copy of Python (the official embeddable Python from python.org). Nothing else needs to be installed on the PC. Everything works:

- **YouTube links:** the first link asks once to download what's needed.
  - yt-dlp, about 25 MB.
  - Deno, about 45 MB, only if the PC has no Node.js. yt-dlp uses it to read YouTube pages.
- **Saving:** songs go straight into `Music\Trim Bench`.
- **Offline:** everything except fetching links works without internet.

Reinstalling keeps the downloaded tools and your export-folder setting. To skip the helper and use offline mode, run `install.ps1 -Offline`.

## Running from this folder

Double-click **`Trim Bench.pyw`**. It needs Python. The editor opens in its own window and a small helper starts in the background. The helper quits about 15 seconds after you close the window.

You can also open `app/index.html` directly in Edge or Chrome. That's the same offline mode the installer uses without Python.

## YouTube links

Paste a link in the box at the top and press Enter.

- **First time:** Trim Bench offers to download **yt-dlp** into `tools/`. It's a free, open-source downloader, about 25 MB, from its official GitHub releases.
- **What's downloaded:** only the audio.
- **When a link stops working:** use *☰ → Update YouTube downloader*. YouTube changes often, and yt-dlp keeps up with it.
- **Chapters:** if the video has chapters, or a track list with timestamps in its description, Trim Bench uses them to split the songs right away.

## Very long recordings

Opening a 2-hour upload all at once needs about 3 GB of memory, more than a browser window gets. So recordings longer than 45 minutes in WebM/Opus format are read a piece at a time, and that's the format YouTube links come in. Playing, viewing and exporting only decode the minutes they need, and everything works the same as for short files.

Long files in other formats (MP3, M4A…) still have to open in one piece. Around an hour or more, that can fail.

## Splitting a long upload into songs

Recordings longer than 6 minutes open in **Split into songs** mode and are split automatically. The detector looks for:

- **gaps**: silence between tracks (the most reliable cue),
- **valleys**: a fade-out followed by a fade-in,
- **changes in the sound**: tone colour and key differ on either side of a crossfade or a hard cut. A breakdown or solo inside a song doesn't count, because the song sounds the same again a little later.

If you know how many songs there are, type the number under *Find songs* and press *Find songs* again. Results are much better that way.

Other ways to mark songs:

- **YouTube chapters**: one click when the video has them.
- **Paste track list…**: paste lines like `0:00 Song` or `Song (3:45)` from the description.
  - A list of names only renames the songs you already have.
  - With *Nudge track-list times* on, each time moves to the nearest real gap or quiet spot.

Fixing cuts:

- **Edges:** drag any edge on the waveform. A boundary shared by two songs moves for both.
- **Checking a cut:** ⇤ / ⇥ in the song list play the first or last 6 seconds of a song, exactly as it will be exported. ⤓ exports just that song. The trash can removes it from the list.
- **Keys:**
  - `S` splits at the playhead.
  - `Delete` removes the selected song; its audio is skipped.
  - `[` / `]` move a start or end to the playhead.
- **Checkboxes:** songs start unchecked. Check the songs you want to work on; the box at the top of the column checks or unchecks them all. *Merge*, *Join*, *Remove* and *Export* then act on the checked songs only. With nothing checked, *Export* takes every song.
- **Merge vs Join:** both turn the checked songs into one song (with nothing checked, the selected song and the next one).
  - **Merge** (`M`) keeps everything that plays between them, including any unchecked songs in between.
  - **Join** (`J`) leaves out whatever plays between them: a talking break, or songs you didn't check. Use it to put two separate parts of a video into one track. The left-out stretch shows hatched. Press `S` inside it to split the parts apart again.
- **New song over a gap:** Shift+drag.
- **Leaving a song out:** remove it with its trash can, or check only the songs you want before exporting.
- **Undo:** Ctrl+Z / Ctrl+Y undo and redo everything.

## Trim & combine

Use this to keep one part of a recording, or to stitch several parts together into one file.

- **Select:** drag across the waveform.
- **Several parts:** Shift+drag, or use *Add section*, to mark more parts. Each section is listed with its own start and end.
- **What to do with them:**
  - **Keep & combine** keeps only the marked parts and joins them into one file, in the order of the list. *Export combined* saves that file.
  - **Cut out** removes the marked parts and joins what's left.
- **Whole songs:** if the recording was split into songs, the songs show as dashed lines with their names at the top of the waveform. Click a name to add that whole song as a section (click again to take it out). Songs play in the order you click them.
- **Change the order:** drag a section by its dotted handle (⠿), use its ↑ ↓ buttons, or select it and press Alt+↑ / Alt+↓. The number badge on the waveform shows where each part plays. A new section always goes last.
- **Check it:** *Preview result* plays the parts in the order they'll be saved.

Every join gets a short click-free taper, or a crossfade if you choose one in the **Sound** tab.

## Sound

The **Sound** tab sits beside *Find songs* (or *Sections*) in the lower panel. Its heading says what you're changing: the checked songs, or else the selected song. In Trim & combine it's the selected section, and with *Cut out* it's the whole result.

It has four pages. A dot marks the ones where something has been changed, and double-clicking a slider puts it back.

- **Volume**
  - *Volume:* from 24 dB quieter to 12 dB louder.
  - *Fade in / Fade out:* up to 20 seconds each, drawn as slopes on the waveform. *Default* follows the *Edges* setting under Export; *None* starts or ends at full volume.
- **Tone:** bass, middle and treble, or a preset such as *More bass* or *Clearer voice*.
- **Speed**
  - *Speed:* half to double, at the same pitch.
  - *Pitch:* up to an octave higher or lower, at the same speed.
  - Small changes sound best. Big ones sound a little processed.
- **Clean up**
  - *Noise:* turns down steady noise such as tape hiss or a fan. It learns the noise from the quietest moments of the song, or from a stretch you mark with *Mark the noise…*. It can't take out voices, or music in the background.
  - *Hum:* takes out the low buzz of mains power, 60 Hz in the Americas and 50 Hz in most other places.
  - *Shorten silences:* cuts long silences down to a short pause. The cuts are hatched on the waveform, and nothing is lost: set it back to *Off* and they return.

**Apply to all** gives every song the same sound, and **Reset** goes back to the original. These work on the recording as a whole:

- **Match volume:** makes every song (or section) equally loud, and says how much each one changes. It uses the broadcast loudness standard (ITU-R BS.1770) with a target of −14 LUFS, about what streaming services use. The Volume slider then works from that level.
- **Crossfade between parts** (Trim & combine): blends the end of each part into the start of the next over 1 to 10 seconds. The parts overlap, so the result gets shorter. A section's own fade replaces the crossfade's curve on that side.

What you hear is what gets saved: playing and exporting use the same sound engine. When something is made louder or has effects on it, a limiter keeps the peaks under −1 dB so it doesn't distort. The recording itself never changes, and songs with sound settings show a small mark beside the title.

## History

Every recording you open is saved in **History** (toolbar or Ctrl+H, plus *Recent* on the start screen). Each entry keeps its cuts, titles, tags and mode, and the original audio, up to 400 MB per recording.

- **Open** picks up where you left off.
- **Export again** reopens it and exports with the current settings.

History keeps the 25 most recent recordings, on this computer only. Larger files keep their cuts and titles but not the audio: when you reopen one, you're asked for the original file, or a YouTube link is downloaded again.

## Export

- **Formats:** several songs encode at once in the background, and playback keeps going while you export.
  - **MP3** (128–320 kbps) plays everywhere.
  - **M4A** (128 or 192 kbps) sounds a little better than MP3 at the same size. It's made by the encoder built into Edge and Windows, so the choice is hidden on PCs that don't have it.
  - **FLAC** and **WAV** (both 16-bit) keep the full quality. FLAC files are smaller and hold tags better.
- **Tags:** title, artist, album, track number (n/total) and year. WAV files get INFO tags.
- **Edges:** click-free 5 ms tapers by default, or 0.5 s / 1.5 s / 3 s fades. A song's own fades, set in the Sound tab, replace this.
- **Where files go:** `Music\Trim Bench\<Album>\01 - Title.mp3` with the helper, or a folder you pick in offline mode. Change it under *Export → Change…*.

## Keyboard

`Space` play/pause · `Enter` play selected song · `←/→` move 1 s (Shift: 10 s) · `↑/↓` previous/next song or section · `Alt+↑/↓` move a section earlier/later · `[` `]` set start/end · `S` split · `M` merge · `J` join · `Delete` remove song/section · `+`/`−` zoom · `Z` zoom to song · `F` show all · `Ctrl+Z`/`Ctrl+Y` undo/redo · `Ctrl+O` open · `Ctrl+E` export · `Ctrl+H` history · `?` all shortcuts. Scroll the waveform to zoom, Shift+scroll to move.

## Building the installers

```
python installer/build.py
```

This makes `dist/TrimBench-<version>-Setup.exe`, a self-extracting package built with IExpress (part of Windows), and `dist/TrimBench-<version>-Windows.zip`.

- **Bundled Python:** both carry the official embeddable Python 3.14 from python.org. It's downloaded once into `installer/.cache`, and its Python Software Foundation signature is checked.
- **Without Python:** `--no-python` makes a small package that relies on the PC's own Python.
- **Not committed:** `dist/` and `installer/.cache/`.

To publish a new version, raise the version in `trim_bench.py`, `installer/build.py`, `installer/install.ps1` and the About box in `app/index.html`, build, commit, then attach both files to a new GitHub Release:

```
gh release create v2.5 dist/TrimBench-2.5-Setup.exe dist/TrimBench-2.5-Windows.zip --title "Trim Bench 2.5"
```

The download link above always points to the newest Release.

## Files

| Path | What |
| --- | --- |
| `Trim Bench.pyw` | launcher |
| `trim_bench.py` | local helper: serves the app on 127.0.0.1, runs yt-dlp, saves exports (Python 3.8+, standard library only) |
| `app/` | the editor (HTML/CSS/JS). `split.js` is the song detector, `history.js` the History storage, `longaudio.js` reads long WebM/Opus recordings in pieces, `dsp.js` is the sound engine (volume, matching, fades, crossfades, limiter, tone, speed, pitch, noise cleanup), `formats.js` writes FLAC and M4A |
| `app/vendor/lame.min.js` | lamejs 1.2.1 MP3 encoder (LGPL, from the LAME project, lame.sourceforge.net). See `LAMEJS-LICENSE.txt` |
| `installer/` | `install.ps1`, `uninstall.ps1`, `Install Trim Bench.cmd`, the icon, and `build.py` |
| `tools/` | yt-dlp.exe and, if needed, deno.exe, once YouTube is set up (not committed) |
| `cache/` | downloaded audio, cleared after 2 days |
| `config.json` | your export folder, once changed |
| `tests/` | `node tests/split_test.js` (song detector on generated compilations), `node tests/dsp_test.js` and `node tests/effects_test.js` (sound engine), `node tests/offline_check.js` (offline mode in headless Edge) |

The helper only listens on this computer (127.0.0.1) and only accepts requests from the Trim Bench window. Nothing is uploaded anywhere.
