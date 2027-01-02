# Trim Bench 4.1

Build a karate form soundtrack from several songs. [Merge songs](#merge-songs-for-a-routine) lets you hear both sides of each cut and adjust the transition. Use [Form tools](#form-tools) to lock hits to movements, fit a time limit and rehearse with video.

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

## Merge songs for a routine

In **Edit & mix** use **Library** to find sections, **Cut** for a full-width waveform, **Arrange** to change the running order, and **Merge songs** to fine-tune transitions. **Effects**, **Rehearse** and **Finish** open the relevant page of Form tools. Export remains available in the top toolbar. Smaller windows put snap, gap and new mix controls in **Options**.

1. Click **Merge songs…** on the start screen and select several files. You can also drop them together onto the empty start screen. If they're already in **Edit & mix**, click **Merge songs** above the timeline.
2. Click a song in **Running order**. Drag across its waveform to keep the section you want, adjust either edge, or type exact start and end times relative to the source song. **Play section** auditions your choice. Use the arrows to reorder songs. Each transition stays in its position in the list.
3. Click the control between two songs. Use **Both songs** to set where A ends and B starts. Choose **Hard cut**, **Crossfade** or **Pause & hit** and a length. Turn on **Loop** and click **Preview together**. Change styles while it plays to compare them. The mix duration at the top reflects the current edit.
4. Click **Apply to mix**, then **Export → Export mix** to save a single audio file. The pieces remain editable. One Undo restores the original arrangement. **Cancel** discards the draft and keeps the files you imported.

For a kick at 0:32, start with the incoming song's desired beat at 0:32. Turn on **Keep hit time** while comparing transitions. A half-second pause cuts the outgoing song at 0:31.5. A one-second crossfade brings in the preceding second of the incoming recording at 0:31 and reaches full level at 0:32. Select a later start in the incoming song if there is no earlier audio available. This holds the hit while editing that join. Later edits elsewhere can still move it.

- A normal crossfade overlaps the two excerpts and reduces the total time. A normal pause adds time. The maximum crossfade is half the shorter excerpt. Choosing a transition replaces any manual fades on the two ends involved.
- If you highlighted part of one timeline clip, open **Merge songs** and choose **Use highlight**. **Full song** restores the source section. To add more files, apply your edits first, use **Add files…**, then reopen the running order.
- For layers, choose one track to edit and keep the others in place. **All tracks in sequence** puts every piece in start-time order on one track, replacing the layered arrangement when you confirm. Preview includes other audible tracks. **Match volume across mix** affects the entire mix.

### Listen to both sides of a cut

Use **Last 5 s** to hear the end of A alone and **First 5 s** for the beginning of B. A shorter section plays in full. Click or drag on each waveform, or enter the **Exit** and **Entry** times relative to the start of each song. Short vertical marks show detected beats. Use **Nudge** to move either point by 10 ms, 100 ms or one nearby beat with the − and + buttons. Turn off **Keep hit time** to edit the cut points.

Set each **Level** independently. Double-click a slider to return to 0 dB. **Preview together** plays the actual transition with other audible layers. Adjusting the cuts or levels restarts the preview with your changes. Switch to **Overlap** to see exactly how the two clips meet on the timeline. A nudge that would disturb a locked cue or shorten a crossfade is rejected.

Choose **Drum focus** to listen for transients or **Bass focus** to compare low notes. These filters estimate what belongs to each part. Other sounds can bleed through. Return to **Full sound** to judge the transition. The focused sound is only for preview.

### Keep a version or move to another computer

In **Edit & mix**, open **History** (Ctrl+H) after applying edits.

- **Save snapshot…** keeps a named version, such as “Before shortening the opening”. **Open copy** creates an editable mix and leaves the snapshot intact. Rename or remove versions in History. The snapshot shares audio kept on this computer. If History cannot store a source, use a portable project instead.
- **Save project** (Ctrl+S) downloads a single **.trimbench** file containing the current mix, its full library of original recordings, effects, cues, tags, levels and timing. The file can be much larger than the finished track. A built-in demo is regenerated on open. Separate snapshots and the undo stack stay out of the file.
- The video name and offset travel with the project. The video itself stays local by default. To take it with you, check **Include video** in History before using **Save project**. This includes the complete original video file with its audio. Ctrl+S always leaves out the video.
- On another computer, choose **History → Open project…** and select the file. It opens as a new mix. Use Trim Bench 4.1 or later on both computers if you used **Silence**. Version 4.0 plays those sections at their original volume. To play the routine in a regular music player, use **Export → Export mix**.

### Build from a library

In **Edit & mix**, use **Build library…** or **Library only…** to load songs without putting the full recordings on the timeline. Click **Excerpt** beside a source, listen, and drag to keep the section you want. **Append** picks another source from the dropdown. **Duplicate** repeats a chorus and **Remove from order** leaves its source in the library. Move a row with the arrows, drag it onto another row, or focus its title and press Alt + Up or Down. **Close all gaps** removes pauses while retaining overlaps.

Use **⇄** on a visible timeline join or right-click a piece and choose **Edit transition…**. To arrange just a few pieces across different tracks, Ctrl-click them, right-click the selection, and choose **Arrange selected in sequence…**. They go to their own track starting at the earliest selected time. The other layers keep their positions.

### Compare transitions with Smart Merge

At a join, select **Smart Merge**, then compare **Original** with the alternatives in the dropdown. A steady pulse lets the app try beat-aligned cuts, estimated eight-count boundaries and blends. With an uncertain pulse, compare quieter cuts or similar sounds by ear. Tempo, phrase boundaries and the first beat are estimates. A beat near a cut can be more useful than the top-ranked suggestion.

Smart Merge level-matches previews. Check **Match volume across mix** to retain loudness matching for export. Where the tempos are close enough, **Match tempo** offers a pitch-preserving speed change for the incoming clip. Check the suggested speed and total time before accepting. The app considers half-time and double-time, skips changes over 25% faster or 20% slower, and filters out changes that conflict with locked hits.

## Form tools

Open **Edit & mix → Form tools** with music on the timeline. Changes to the mix are undoable.

### Cues and time

Choose starting cues on the empty Edit & mix screen before importing your music or use **Form tools → Cues & time → Add starting cues** for an existing routine. Traditional, Creative, Extreme and Weapons place suggested moves at different points across the current duration. Edit each time and name, then lock the hits that have to stay put. Templates add fixed times, so review them after major cuts.

- Press **K** or **+ Cue** during playback. Open **Cues & time** to name the cue or click its time to jump back. You can also enter an exact time when adding a cue.
- **Follow music** attaches a cue to a position in an audible clip. Select the desired clip first when layers overlap. If you remove that part, its unlocked cue stays at the last known time. **Fixed time** stays on the routine clock even if the music moves.
- **Lock hit** protects the position of the selected musical moment. For example, lock a side kick at 0:32 and a final pose at 0:58. An edit that would shift or cut away either moment is blocked. Unlock the cue to make that change. This protects timing only. Check volume, fades, mute and solo separately.
- Enter a **Target** such as 1:30, optionally enable **Warn if over** and **Show eight-counts**, then click **Set**. Clear the target and press Set to remove it. The clock uses audible duration, including pauses, speed changes and overlapping layers.
- Zoom in for eight-counts on a steady beat. **Count 1** restarts the sequence at the beat closest to a cue. Use it to align the first count to your choreography. Cue names and counts are visual aids.

### Practice

Choose a start and end from the cue list, playhead or routine boundaries. Practice at 50%, 75%, 90%, 100% or 110% speed without changing the pitch. Optionally loop the section, include the preceding music and play a four- or eight-beat count-in once. When no reliable pulse is available the count-in uses 120 BPM before the practice speed adjustment. Longer loops may briefly pause while restarting. These settings never change the export.

### Energy and musical key

**Library** opens the energy map. The thin strip under the timeline overview also shows intensity. Blue marks quieter passages, green marks medium intensity and orange marks peaks. The curve estimates relative energy from the recording levels, timing, clip and track gains, fades and overlaps. The finished render may differ after processing.

Choose the whole routine or an individual continuous song. Click a section, refine its times and name, then **Listen**. Use **Save excerpt** on a source or **Add cue** at the selected start in the routine. Suggested labels such as chorus or drop come from changes in volume, beat timing and repeated patterns. Treat them as starting points.

**Analyze keys** compares up to the first 90 seconds of each continuous source before pitch edits. Pick a song for its estimated key, confidence and suggested pairings. Click the button again to cancel. The original recordings remain unchanged.

### Fit competition time

Use **Form tools → Fit time**, enter a target such as 1:30 and click **Find edits**. Compare the original with a proposed change, then **Apply fit**. The target and edits are undoable together. Depending on available material, suggestions can reduce gaps, extend crossfades, remove a matching repeated passage, sustain the ending up to 10 seconds, or change tempo while preserving pitch. Tempo suggestions stay within 80–125% of the current speed. Locked hits, competing layers or insufficient audio may leave no exact option.

### Video rehearsal

Open **Form tools → Video** and choose a local recording. Scrub to a movement and use the frame buttons to refine the position. Select the actual frame rate for approximate stepping. Pick the matching music cue and press **Align frame**. Offset is the video time at the start of the music and may be negative. **Mark move** adds a locked hit where music is available, or a time marker in silence.

Choose the start and end in music time, speed and loop setting. The muted player follows the music clock. Browser seeking and variable frame rates can affect accuracy. The video is never mixed into an audio export. History tries to keep local videos up to 400 MB each. Relink the original if unavailable.

### Effects and ending

Pick an impact, drum, riser, sweep, sword swing, cinematic boom, thunder, whoosh or a source from the library. Use **Listen**, adjust gain and fade, and place the sound at a cue or the playhead. Risers end at the chosen time. Other sounds start there. Effects get a separate track. The Listen button previews up to ten seconds of a library source. **Check peaks** scans the rendered stereo mix for the highest sample level before encoding.

Set the playhead before opening Form tools for **Stop at playhead**. This trims every track, including muted layers. A final fade applies to the whole mix. **Hold tail** repeats and fades a short slice of the actual ending. **Final impact** adds a hit at the end. Check the resulting clock, listen with **Play ending**, and undo if needed. Export a single file with **Export → Export mix**.

### Competition checks and playback

Open **Finish**. **Check mix** scans both channels of the rendered audio for sample clipping, silence of at least 0.45 seconds and sudden starts or stops. Listen to flagged sections or click a timestamp to jump into the editor. **Accept** dismisses an intentional pause or stop for this check. **Check exported file** lets you inspect a saved WAV, MP3 or another format that the browser can decode. These are sample checks, not a true-peak measurement.

Use **Prepare mix** to load the whole mix at performance speed, then **Open player**. Full-screen mode depends on the browser. Tap **Start** once. Hold **Stop** or the **S** key for 1.2 seconds to end playback. The player supports preloading routines up to 15 minutes, subject to device memory. Check the sound system in advance and bring an exported backup.

## Edit & mix

A timeline with tracks, for putting songs and pieces of songs together without anyone noticing the joins. It has a tab of its own, so nothing changes for you if you only split songs. *Try a demo mix* builds one to play with.

**Adding songs**

- *Add files…* takes several at once. You can also drop files onto a track, or paste a YouTube link while this tab is open.
- *Send to mix*, in the other two tabs, brings over the checked songs (or all of them), or the sections, with their sound settings.
- Every song you add stays in the list under the timeline. Press `+` there to put it in again at the playhead, or drag it up by its dotted handle.

**Moving and cutting**

- Drag the playhead or click and drag on the time ruler below the tracks to seek. Playback pauses while you drag and resumes on release if it was playing. Click the start of a waveform to go to its exact start. `Home` goes to the start of the mix.
- Drag across a waveform in either direction to highlight a stretch of one track. Hold Shift to start on the playhead, a volume line or a handle. Press `Enter` to hear the highlight or `L` to loop it.
- To hear Track 2 alone, highlight the part of Track 1 you want to mute and click **Silence** beside **Split at playhead**. The striped section stays silent in playback and export. Both tracks stay in time, even with **Close gaps** on. Press `Enter` to check the result. Click **Restore** with the silent section highlighted to bring the sound back, or press `Ctrl+Z` to undo.
- Drag a piece by its title strip to move it along its track or onto another one. Dragging it below the last track makes a new track.
- Drag a handle at either end of the title strip to trim the piece, or press `[` or `]` to trim it at the playhead. `S` splits the piece there.
- `Ctrl+X`, `Ctrl+C`, `Ctrl+V`, `Ctrl+D` (duplicate) and `Delete` work on the selected pieces or the marked stretch. Right-click offers these and a few more.
- **Close gaps:** when you delete or shorten something, the pieces joined to it move up, and pasting makes room. Pieces after an empty stretch stay where they are, so layers you've lined up stay lined up. Switch it off and nothing else moves.

**Blending**

- A piece that starts while another track is playing comes in quietly and rises over 3 seconds. One that ends while another track plays on sinks away. The other track keeps its volume.
- *Blend layers over*, in the Sound panel, changes that for the whole mix. *Fade in* and *Fade out* set it for one piece.
- Slide a piece over the end of another one on the same track, and they blend for as long as they overlap.

**Changing the volume anywhere**

- Every piece has a line across it. Select the piece and click the line to add a point, then drag the point up or down. The volume glides from one point to the next.
- Double-click a point to remove it. Points stay with the music when you move, trim or split a piece.
- To change a whole stretch, drag across the waveform to highlight it, right-click it, and choose *Quieter here* or *Louder here*.

**When there's no good place to cut**

- **Snap to beats:** Trim Bench listens for the beat of every song. The list shows the beats per minute (BPM), and zooming in shows a tick for each beat. Pieces, ends and splits click onto beats, and a layer lines up its beats with the track it plays over. Hold `Alt` to place something freely. Songs without a steady beat only snap to other pieces and the playhead.
- **Smoother join** (`J`), for two pieces that touch: tries the beats near the cut on both sides, moves the cut to where they sound most alike, and plays it. Press it again for the next best.

**Tracks** have a name, a volume, `M` (mute: leave it out) and `S` (solo: only this one). What you hear is what gets exported, and a note under Export says when a track is left out.

For manual tempo matching, use *Speed* and compare the BPM in the list. Smart Merge also offers optional tempo matching.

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

History keeps the 25 most recent entries plus named snapshots on this computer. Clearing History removes snapshots too. Large recordings may need their original file when reopened. In a mix, missing pieces stay in place, hatched and silent, until you bring the audio back with the button in the list of songs.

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

To publish a new version, raise the version in `trim_bench.py`, `installer/build.py`, `installer/install.ps1` and the About box in `app/index.html`. Build, test, commit and push the changes. Replace 4.1 in the example below with the new version number.

```
gh release create v4.1 dist/TrimBench-4.1-Setup.exe dist/TrimBench-4.1-Windows.zip --title "Trim Bench 4.1" --draft
```

Verify the two attachments, then publish the draft as the latest release. The download link above follows the latest release.

## Files

See the [4.0 roadmap](PLAN-4.0.md) for current progress. The local routine builder lives in `app/routine.js`. Choreography and rehearsal tools use `app/forms.js`, `app/formview.js` and the shared mix model. The portable file format lives in `app/project.js`. Run `node tests/forms_test.js` and `node tests/project_test.js` for timing and storage checks, `node tests/offline_check.js --ui` for editor checks, and `node tests/offline_check.js --forms` for a full routine in a disposable Edge or Chrome profile.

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
