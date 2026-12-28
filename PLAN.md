# Trim Bench usability plan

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
