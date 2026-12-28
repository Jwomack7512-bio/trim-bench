# Trim Bench 3.0

Cut music out of long recordings. Open a file or paste a YouTube link, let Trim Bench find the songs, check the cuts, and export each song as its own tagged MP3, M4A, FLAC or WAV. Or layer songs on a timeline and blend them into one mix. Everything except fetching YouTube links works offline.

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

The start screen offers local files, two demos and recent projects. In offline mode the link box is hidden. In narrow windows, use the buttons below the waveform to switch editing panels.

## Auditioning edits

- Click the playhead clock or press `G` to jump to a time. Enter seconds, `1:23.450` or `1:02:03`.
- Press `L` to loop the active song, selected section, or a marked stretch of a mix. In a mix with no mark, the loop spans the selected pieces and includes the other audible tracks. Press `L` again or Stop to end it. Loops up to 15 seconds are buffered for continuous repeats. Longer loops stream and can pause briefly when restarting.
- Click **Before** or press `B` to hear the selection without its sound effects. Press again to hear your settings. Cuts stay in place. Mixes keep the arrangement, speed, track levels, automation and automatic blends. Switching modes ends the comparison. Exports always use your edits.

## YouTube links

Paste a link in the box at the top and press Enter.

- **First time:** Trim Bench offers to download **yt-dlp** into `tools/`. It's a free, open-source downloader, about 25 MB, from its official GitHub releases.
- **What's downloaded:** only the audio.
- **When a link stops working:** use *☰ → Update YouTube downloader*. YouTube changes often, and yt-dlp keeps up with it.
- **Chapters:** if the video has chapters, or a track list with timestamps in its description, Trim Bench uses them to split the songs right away.

## Very long recordings

Opening a 2-hour upload all at once needs about 3 GB of memory, more than a browser window gets. So recordings longer than 45 minutes in WebM/Opus format are read a piece at a time, and that's the format YouTube links come in. Playing, viewing and exporting only decode the minutes they need, and everything works the same as for short files.

Long files in other formats (MP3, M4A…) still have to open in one piece. Around an hour or more, that can fail.

In **Edit & mix**, WebM/Opus recordings are read this way from 10 minutes on, so a mix can use pieces of several long uploads. Other recordings can add up to about 75 minutes in one mix. For a song out of a longer one, export it first and add that file.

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
  - With exactly one song checked, check another or clear the first check to enable these commands. The song shortcuts only work in **Split into songs**.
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

Every join gets a short click-free taper, or a crossfade if you choose one in the **Sound** tab. To choose how each join blends, press *Send to mix* and go on in Edit & mix.

## Edit & mix

A timeline with tracks, for putting songs and pieces of songs together without anyone noticing the joins. It has a tab of its own, so nothing changes for you if you only split songs. *Try a demo mix* builds one to play with.

**Adding songs**

- *Add files…* takes several at once. You can also drop files onto a track, or paste a YouTube link while this tab is open.
- *Send to mix*, in the other two tabs, brings over the checked songs (or all of them), or the sections, with their sound settings.
- Every song you add stays in the list under the timeline. Press `+` there to put it in again at the playhead, or drag it up by its dotted handle.

**Moving and cutting**

- Drag a piece along its track or onto another one. Dragging it below the last track makes a new track.
- Drag an end to trim it, or press `[` or `]` to trim it at the playhead. `S` splits the piece there.
- Shift+drag marks a stretch of a track, to cut, copy, delete or play.
- `Ctrl+X`, `Ctrl+C`, `Ctrl+V`, `Ctrl+D` (duplicate) and `Delete` work on the selected pieces or the marked stretch. Right-click offers these and a few more.
- **Close gaps:** when you delete or shorten something, the pieces joined to it move up, and pasting makes room. Pieces after an empty stretch stay where they are, so layers you've lined up stay lined up. Switch it off and nothing else moves.

**Blending**

- A piece that starts while another track is playing comes in quietly and rises over 3 seconds. One that ends while another track plays on sinks away. The other track keeps its volume.
- *Blend layers over*, in the Sound panel, changes that for the whole mix. *Fade in* and *Fade out* set it for one piece.
- Slide a piece over the end of another one on the same track, and they blend for as long as they overlap.

**Changing the volume anywhere**

- Every piece has a line across it. Select the piece and click the line to add a point, then drag the point up or down. The volume glides from one point to the next.
- Double-click a point to remove it. Points stay with the music when you move, trim or split a piece.
- For a whole stretch: mark it with Shift+drag, right-click it, and choose *Quieter here* or *Louder here*.

**When there's no good place to cut**

- **Snap to beats:** Trim Bench listens for the beat of every song. The list shows the beats per minute (BPM), and zooming in shows a tick for each beat. Pieces, ends and splits click onto beats, and a layer lines up its beats with the track it plays over. Hold `Alt` to place something freely. Songs without a steady beat only snap to other pieces and the playhead.
- **Smoother join** (`J`), for two pieces that touch: tries the beats near the cut on both sides, moves the cut to where they sound most alike, and plays it. Press it again for the next best.

**Tracks** have a name, a volume, `M` (mute: leave it out) and `S` (solo: only this one). What you hear is what gets exported, and a note under Export says when a track is left out.

Trim Bench doesn't change a song's tempo to match another one. To do that by hand, use *Speed* and compare the BPM in the list.

## Sound

The **Sound** tab sits beside *Find songs* (or *Sections*) in the lower panel. Its heading says what you're changing: the checked songs, or else the selected song. In Trim & combine it's the selected section, and with *Cut out* it's the whole result. In Edit & mix it's always in view and changes the selected pieces.

It has four pages. A dot marks the ones where something has been changed, and double-clicking a slider puts it back.

- **Volume**
  - *Volume:* from 24 dB quieter to 12 dB louder.
  - *Fade in / Fade out:* up to 20 seconds each, drawn as slopes on the waveform. *Default* follows the *Edges* setting under Export; *None* starts or ends at full volume.
- **Tone**
  - *Bass*, *Middle* and *Treble*, or a preset such as *More bass* or *Clearer voice*.
  - *Drums* and *Bass line* turn only those up or down. *Bass* lifts everything low, the kick drum too; *Bass line* goes for the notes. Trim Bench picks them out of the finished recording, so a little of the rest moves with them.
- **Speed**
  - *Speed:* half to double, at the same pitch.
  - *Pitch:* up to an octave higher or lower, at the same speed.
  - Small changes sound best. Big ones sound a little processed.
- **Clean up**
  - *Noise:* turns down steady noise such as tape hiss or a fan. It learns the noise from the quietest moments of the song, or from a stretch you mark with *Mark the noise…*. It can't take out voices, or music in the background.
  - *Hum:* takes out the low buzz of mains power, 60 Hz in the Americas and 50 Hz in most other places.
  - *Shorten silences:* cuts long silences down to a short pause. The cuts are hatched on the waveform, and nothing is lost: set it back to *Off* and they return.
  - *Trim silent edges* in Split into songs moves the outer boundaries of checked songs, or the selected song, inward. It leaves up to 80 ms of padding and preserves internal pauses. Undo the whole operation with Ctrl+Z.

**Apply to all** gives every song the same sound, and **Reset** goes back to the original. These work on the recording as a whole:

- **Match volume:** makes every song (or section) equally loud, and says how much each one changes. It uses the broadcast loudness standard (ITU-R BS.1770) with a target of −14 LUFS, about what streaming services use. The Volume slider then works from that level.
- **Crossfade between parts** (Trim & combine): blends the end of each part into the start of the next over 1 to 10 seconds. The parts overlap, so the result gets shorter. A section's own fade replaces the crossfade's curve on that side.

Preview and export use the same sound engine. **Before** only affects preview. When something is made louder or has effects on it, a limiter keeps the peaks under −1 dB so it doesn't distort. The recording itself never changes, and songs with sound settings show a small mark beside the title.

## History

The status bar shows when project edits are saving, saved or unavailable in local History. **Saved** refers to edits. The original file may still be needed for large recordings.

Every recording you open is saved in **History** (toolbar or Ctrl+H, plus *Recent* on the start screen). Each entry keeps its cuts, titles, tags and mode, and the original audio, up to 400 MB per recording. Each mix is an entry too, and audio that several entries use is kept only once.

- **Open** picks up where you left off.
- **Export again** reopens it and exports with the current settings.

History keeps the 25 most recent entries, on this computer only. Larger files keep their cuts and titles but not the audio: when you reopen one, you're asked for the original file, or a YouTube link is downloaded again. In a mix, the pieces stay in place, hatched and silent, until you bring the audio back with the button in the list of songs.

## Export

Click **Export** in the top toolbar or press `Ctrl+E` to review tags, format, edges and destination. Press `Esc` to return to editing without starting an export. Your settings are retained. After you start exporting, the dialog closes and the toolbar shows progress and a **Cancel** button.

The summary shows the format, total duration and estimated size of the audio being exported. Actual sizes vary with encoding, tags and packaging. The FLAC estimate assumes 65% of the WAV size.

Use **Presets…** to name and save the current format, bitrate and edge setting on this computer. Click a saved preset to apply it. The destination and tags stay unchanged.

The export icon in a song's row saves it immediately with the current settings, using its track number and the total from the full list. Exporting a checked batch numbers the files within that batch.

- **Formats:** several songs encode at once in the background, and playback keeps going while you export.
  - **MP3** (128–320 kbps) plays everywhere.
  - **M4A** (128 or 192 kbps) sounds a little better than MP3 at the same size. It's made by the encoder built into Edge and Windows, so the choice is hidden on PCs that don't have it.
  - **FLAC** and **WAV** (both 16-bit) keep the full quality. FLAC files are smaller and hold tags better.
- **Tags:** title, artist, album, track number (n/total) and year. WAV files get INFO tags.
- **Edges:** click-free 5 ms tapers by default, or 0.5 s / 1.5 s / 3 s fades. A song's own fades, set in the Sound tab, replace this.
- **Where files go:** `Music\Trim Bench\<Album>\01 - Title.mp3` with the helper, or a folder you pick in offline mode. Change it under *Export → Change…*.

## Keyboard

`Space` play/pause · `Enter` play selected song · `←/→` move 1 s (Shift: 10 s) · `↑/↓` previous/next song or section · `Alt+↑/↓` move a section earlier/later · `[` `]` set start/end · `S` split · `M` merge · `J` join · `Delete` remove song/section · `+`/`−` zoom · `Z` zoom to song · `F` show all · `Ctrl+Z`/`Ctrl+Y` undo/redo · `Ctrl+O` open · `Ctrl+E` open export settings · `Ctrl+H` history · `?` all shortcuts. Scroll the waveform to zoom, Shift+scroll to move.

In Edit & mix: `Enter` play from the selected piece, or the marked stretch · `J` smoother join · `Ctrl+X/C/V` cut, copy, paste · `Ctrl+D` duplicate · `Ctrl+A` select all · `Ctrl+click` select several · `,` `.` move a piece 10 ms (Shift: 100 ms) · `Shift+drag` mark a stretch · `Alt+drag` place freely · `Alt+scroll` up and down the tracks.

## Building the installers

Run `node tests/offline_check.js --ui` to check the editor with the demos in a temporary Edge or Chrome profile. Run `node tests/offline_check.js` for the offline audio checks.

```
python installer/build.py
```

This makes `dist/TrimBench-<version>-Setup.exe`, a self-extracting package built with IExpress (part of Windows), and `dist/TrimBench-<version>-Windows.zip`.

- **Bundled Python:** both carry the official embeddable Python 3.14 from python.org. It's downloaded once into `installer/.cache`, and its Python Software Foundation signature is checked.
- **Without Python:** `--no-python` makes a small package that relies on the PC's own Python.
- **Not committed:** `dist/` and `installer/.cache/`.

To publish a new version, raise the version in `trim_bench.py`, `installer/build.py`, `installer/install.ps1` and the About box in `app/index.html`, build, commit, then attach both files to a new GitHub Release:

```
gh release create v3.1 dist/TrimBench-3.1-Setup.exe dist/TrimBench-3.1-Windows.zip --title "Trim Bench 3.1"
```

The download link above always points to the newest Release.

## Files

| Path | What |
| --- | --- |
| `Trim Bench.pyw` | launcher |
| `trim_bench.py` | local helper: serves the app on 127.0.0.1, runs yt-dlp, saves exports (Python 3.8+, standard library only) |
| `app/` | the editor (HTML/CSS/JS). `split.js` is the song detector, `history.js` the History storage, `longaudio.js` reads long WebM/Opus recordings in pieces, `dsp.js` is the sound engine (volume, matching, fades, layers, limiter, tone, drums and bass line, speed, pitch, noise cleanup, finding beats), `mix.js` holds what a mix is and can do, `mixview.js` is the Edit & mix tab, `formats.js` writes FLAC and M4A |
| `app/vendor/lame.min.js` | lamejs 1.2.1 MP3 encoder (LGPL, from the LAME project, lame.sourceforge.net). See `LAMEJS-LICENSE.txt` |
| `installer/` | `install.ps1`, `uninstall.ps1`, `Install Trim Bench.cmd`, the icon, and `build.py` |
| `tools/` | yt-dlp.exe and, if needed, deno.exe, once YouTube is set up (not committed) |
| `cache/` | downloaded audio, cleared after 2 days |
| `config.json` | your export folder, once changed |
| `tests/` | `node tests/split_test.js` (song detector on generated compilations), `node tests/dsp_test.js` and `node tests/effects_test.js` (sound engine), `node tests/mix_test.js` (mixes and the beat finder), `node tests/offline_check.js` (offline mode in headless Edge) |

The helper only listens on this computer (127.0.0.1) and only accepts requests from the Trim Bench window. Nothing is uploaded anywhere.
