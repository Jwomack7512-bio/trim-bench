# Trim Bench roadmap for karate forms

Continue with the [4.0 plan for editing transitions, saving versions and preparing for competition](PLAN-4.0.md).

## Goal

An instructor can combine the best sections of several songs into one competition track, rehearse a difficult move, and change a transition without losing the timing of a rehearsed finish. Keep the existing timeline available for detailed work. A routine uses the same clips, audio engine, History and export path as a mix. Originals stay intact.

## Local implementation record

Trim Bench 4.0 includes all six phases. The instructions in README cover the new start screen, library, transition controls and Form tools.

| Phase | Implemented | Verification |
| --- | --- | --- |
| 1. Merge | Source trimming, transition audition, hard cuts, crossfades, pauses and temporary hit alignment | Compared rendered audio and preview samples. Checked the duration and sources on both sides of a half-second pause. |
| 2. Builder | Library-only imports, excerpt selection, append, repeat, remove, reorder, gap closing, timeline shortcuts and selected layers | Built a five-source sequence with a repeated section. Reopened it from History with effects and original files. |
| 3. Cues | Named music and time markers, K during playback, per-hit locks, conflict checking and explicit unlocking | Protected cues at 0:32 and 0:48 against deletion, speed changes, ripple edits and cutting the ending. |
| 4. Smart Merge | Musical and quiet joins, original comparison, local tempo confidence and optional pitch-preserving matching | Tested the 96 and 104 BPM demo pair, uneven beats, half-time handling and uncertain input. |
| 5. Clock | Audible duration, optional target and export confirmation, visible eight-counts and reset cues | Checked a 0:50 mix against a 0:45 target and decoded the exported WAV to verify its length. |
| 6. Rehearsal and finishing | Speed, looping, lead-in, count-in, effects tracks, peak scan, final hit, hold, stop and fade | A two-second selection loops in four seconds at half speed. Checked effects, peaks, undo and normal-speed output. |

These checks use test tones and Trim Bench's own demos. Beat groupings are estimates. Check automatic selections by ear with the instructor's recordings during rehearsal.

## 1. Merge different songs

Start here. Test the path with two separate files and with the layered demo.

- Offer **Merge songs** at startup and in Edit & mix. Select several files once. Show an ordered list of excerpts with a control between each pair. Allow editing just one track and explicitly arranging layers in sequence.
- Drag over a waveform to keep an excerpt or enter exact start and end times. Audition it and move it earlier or later without dragging clips across tracks. Show the resulting duration and offer the existing loudness matching control.
- Compare a hard cut, a timed crossfade and a pause before the hit. Loop the join using the actual mix renderer. Show when the incoming section lands and how much the duration changes. Offer a way to keep the hit in place when there is enough source audio.
- Keep edits provisional until Apply. Cancel leaves imported audio available. Apply is one undo step. Verify gaps, overlaps, short clips, different speeds, hand-set fades, missing audio, other tracks, History and a rendered file.

Automated checks cover the layered demo, two separate WAV files, excerpt timing, reordering, looped previews, undo, History and exported audio. A six-second test routine contains the two input tones separated by exactly half a second of silence ending at 0:03. Use a real practice session to assess whether the musical choices work for the instructor.

## 2. Expand the routine builder

- Separate the source library from the running order. Add files to the library without placing them. Let the user audition a source, mark an excerpt and append it repeatedly. Support drag ordering, keyboard moves, duplicate, remove and optional automatic gap closing.
- Expose a transition directly on the timeline. Provide undoable alternatives to bring selected clips from different tracks together while leaving unrelated layers alone.
- Verify a five-song routine with repeated choruses and a separate effects track. A saved routine must reopen with the same order, settings and duration.

## 3. Choreography cues and timing locks

- Drop named markers during playback for a kick, punch, jump, release or final pose. Allow markers to follow the music or stay at an absolute time. Show them in a cue list and on the timeline.
- Lock a musical hit to a routine time. Check trims, moves, tempo edits, suggested joins and deletions against all locks. Block conflicting edits with a reason and an explicit unlock action. Never silently stretch music.
- Test a kick at 0:32 and a second locked finish through reorder, undo, save and reopen. Cue labels stay out of the exported audio.

## 4. Smart Merge

- Build on the beat finder and Smoother join. Rank nearby downbeats, phrase boundaries and quiet cuts. Identify uncertain beat estimates and keep manual placement available.
- Compare the original with suggested cuts and blends using level-matched previews. Show the tempo change and duration before optional pitch-preserving speed matching. Respect locks and source limits.
- Test differing tempos, halftime, drifting beats, speech and percussion-free passages. Check rendered audio for clicks, clipping, tempo drift and shifted cues.

## 5. Routine clock and counts

- Set a user-defined target duration, show time remaining or overtime, and include pauses, speed changes, overlaps and audible layers in the total. Provide an optional warning before export.
- Add beat numbers, groups of eight and a user-set first count. Support reset points after pauses and tempo changes. Verify the clock against exported sample counts.

## 6. Rehearsal, effects and endings

- Loop a cue range with optional lead-in, count-in and pitch-preserving practice speed. Keep rehearsal changes out of export. Test playback at several speeds against the same saved project.
- Add a library of original or user-supplied impacts, drum hits, risers and sweeps. Audition, place and align effects on a separate track. Include gain and fade controls and check peak levels.
- Offer a final hit, a clean stop, a held tail and a timed fade. Audition the last few seconds against the target and export a competition copy with no rehearsal sounds.

## Release checks

Run automated audio, mix, offline and UI checks, then rehearse a complete routine in a compact and a desktop window. Verify existing 3.0 projects and older single-recording workflows. Publish separately after local review.

---

# Trim Bench 3.0 usability plan

The work targets the current desktop editor and its offline mode. Keep the existing themes, waveforms, project format and local processing. Use the built-in demos and generated audio for testing.

## 1. Protect edits and exported tags

- Give Merge and Join one selection rule for buttons and shortcuts. With exactly one check, require another. With none, use the active song and its neighbor.
- Limit song shortcuts to Split into songs. Preserve the mix editor's smoother join.
- Number an individual row export against the whole recording. Keep checked batch exports numbered within the batch.
- Verify with track 1 active and track 5 checked, then test Undo and both other modes.

## 2. Simplify the editor

- Show open, drop, demo and recent actions before loading audio. Explain link availability in offline mode.
- Increase song action targets, clarify the Sound controls, and keep mode tabs, song rows and export controls accessible at narrower widths.
- Show when History is saving, saved or unavailable for recordings and mixes. Keep export status separate.

## 3. Make exports predictable

- Open export settings from the toolbar or Ctrl+E so all three editors can use the full workspace. Keep progress and cancellation available during background exports.
- Show output duration, estimated size, format and destination together. Account for checked songs, speed, overlap and channel count. Label compression estimates.
- Save and reuse named format, bitrate and edge presets locally. Handle unavailable formats and removal.

## 4. Speed up auditioning and cleanup

- Allow timestamp entry at the playhead and reject invalid positions.
- Loop a song, section or mix selection. Stop cleanly when editing or switching projects.
- Compare original and processed sound during preview without modifying project settings or exports.
- Offer one undoable action to trim leading and trailing silence on selected songs. Preserve internal pauses and joined sections.

## 5. Verify and document

- Exercise the desktop and compact layouts in Edge, including offline startup, demos, History, controls and export settings.
- Add regression checks, run the audio, mix and offline suites, and update the user guide. Leave packaging and publication for a separate release.

## Execution record

All five stages are complete in the source tree. During verification, the automatic splitter made extra cuts in two generated compilations. It now checks whether similar music resumes beyond a quiet passage. The splitter suite includes another compilation to check that genuine crossfades still land in the right place.

| Check | Result |
| --- | --- |
| `node tests/split_test.js` | Passed automatic and specified counts on five compilations, plus track-list parsing |
| `node tests/dsp_test.js`, `node tests/effects_test.js`, `node tests/mix_test.js` | Passed |
| `node tests/offline_check.js` | Passed in Edge, including audio workers and encoding |
| `node tests/offline_check.js --ui` | Passed in Edge at ten widths from 760 to 1360 pixels, including the export dialog, cancellation, MP3 tags, audio comparison and autosave failure recovery |

Checks used local demo material. Live link downloads were outside this verification. For 3.0, the Windows packages built successfully. All 59 ZIP entries matched the source files or bundled runtime, and the installer contained the same ZIP.
