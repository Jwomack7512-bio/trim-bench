# Trim Bench 4.0 · Karate forms

Trim Bench 4.0 lets an instructor hear, adjust and undo a transition without moving a rehearsed kick, then take the routine from the editing computer to the dojo. The [earlier roadmap](PLAN.md) covers the routine builder, Smart Merge, cue locks, rehearsal controls and finishing tools.

## Implementation and testing

| Phase | Progress | Evidence |
| --- | --- | --- |
| 1. Two-song editor | Implemented | Verified independent cuts, five-second solos, levels, beat and time nudges, a live loop, overlap display, locked cues, draft cancellation and one undo. Checked the layout at 760 × 560 and 1160 × 780. |
| 2. Snapshots | Implemented | Saved and renamed a version, opened a working copy, changed its target and checked the original. Shared audio and the named version survived pruning 26 newer projects. |
| 2. Portable files | Implemented | Downloaded a project in one Edge profile and opened it in a second empty profile. Verified both audio sources, a one-second blend and a −4 dB level. A separate five-song round trip with an effect, two locks and a target reproduced the 50-second WAV within 0.0001 sample amplitude on the tested channel. Truncation and a cancelled switch after a storage failure preserved the open mix. |
| 3. Sections and energy | Implemented | Verified the relative energy display with a muted layer, speed changes, silence, repeated dynamics and beat timing. Auditioned an excerpt and saved it to the library in a disposable profile. |
| 4. Competition time | Implemented | Tested gap and crossfade changes, repeated excerpts, held endings, protected hits and tempo options. A 7.9-second target produced a decoded stereo WAV of exactly 379,200 frames at 48 kHz. |
| 5. Video | Implemented | Recorded a silent test pattern locally. Checked offset, frame stepping, marked kick, looping at 75%, History and opt-in video packaging. Frame steps use the selected FPS and browser seeking. |
| 6. Finishing | Implemented | Added four synthesized effects, local key estimates and preview filters. Checked stereo issues, normal-speed preloading and stop protection. Processing three seconds of synthetic stereo audio took about 150 ms per filter in a local Node test. The bass pass increased process memory by around 10 MB. These are approximate masks and hardware-dependent measurements. |
| 7. Workspaces and templates | Implemented | Added direct workspace controls, a full-width cutting view and four editable cue templates. Checked dark and light views at compact and desktop widths. |

These checks use synthetic WAVs, a generated video test pattern and the built-in demo on one Windows computer. Cross-device playback and an instructor listening test with actual form music are still pending.

Run `node tests/studio_test.js`, `node tests/project_test.js`, `node tests/forms_test.js`, `node tests/offline_check.js --studio`, `node tests/offline_check.js --forms` and `node tests/offline_check.js --ui` to repeat the feature checks. The browser scripts use disposable profiles.

## 1. Hear and edit both sides of a join

- Extend Merge songs. Keep the combined overlap display and add a close view of two independent source waveforms. Give each song its own exit or entry time, beat and millisecond nudges, level and five-second solo. Let the user loop the actual transition and hear changes while adjusting.
- Preserve original audio, other tracks, speed, effects, neighboring transitions and cue locks. Explain why an edit cannot fit. Treat the entire dialog as one undo step. Cancel discards the draft.
- Check a hard cut, pause and crossfade, short excerpts, missing beats, different speeds, independent levels, a held hit and the two extremes of each recording. Listen to solos and the combined result. Check small screens, keyboard access, undo and rendered samples.

## 2. Keep versions and take a project to another computer

- **Named snapshots.** Save an arrangement under a name in History, sharing stored originals. Open a working copy to compare changes without overwriting the saved version. Make retention and unavailable audio explicit. Check rename, reopen after restart, removal, storage errors and pruning.
- **Portable project.** Add separate Save project and Open project controls for a versioned file containing the current mix, library, original audio, generated effects, cues, levels, tags and timing. Leave audio export for the finished track. Validate source references, lengths and format before switching. Import as a new entry.
- Reopen a five-song routine in a clean profile without the original files. Compare cues, settings, length and rendered audio. Check corrupt, unsupported and incomplete files with an unsaved mix already open.

## 3. Find sections and map energy

- Reuse local beat analysis. Calculate a smoothed energy curve and look for repeated sections, intensity changes and quiet boundaries. Offer editable candidate labels for intro, verse, chorus, build, drop, high energy and ending. Show uncertain matches and support manual labels.
- Show a compact energy strip in the arrangement, aligned to output time across trims, overlaps, speed changes and muted layers. Add optional choreography labels for opening, build, power, controlled movement and final attack. Clicking a section auditions it or selects it for the library.
- Test silent, uneven and steady recordings, repeated phrases and long sources. Review proposed boundaries by ear. Verify that analysis can be cancelled and never changes the audio.

## 4. Fit competition time

- Build on the target clock, cue locks and section map. Rank reversible options to shorten gaps, remove a repeated phrase, tighten transitions or extend a hold. Offer pitch-preserving tempo changes with the exact percentage shown separately.
- Preview each option against the original. Show time gained, final length and affected cuts. Allow one-step undo. If no option preserves locks and the ending, explain which constraint prevents the fit.
- Check under, over and exact targets, overlapping layers, silent tails and locked final hits. Decode the export and compare its duration with the preview.

## 5. Synchronize a form video

- Import a local rehearsal video. Set the start offset, step through frames and mark moves while watching the student. Link kicks, strikes and the finish to existing cues. Scrub and rehearse the selected range with the soundtrack.
- Store the offset, markers and media reference with a relink option. Keep camera audio out of the competition export. Make including a video in a portable copy an explicit choice.
- Check start, middle and finish alignment after seeking, looping and changing rehearsal speed. Handle an unavailable video or unsupported format without losing the music.

## 6. Finish and perform

- **Effects.** Extend the existing effects track with original sword swings, cinematic booms, thunder, impacts and whooshes. Audition level and timing before adding. Test clipping, repeat use and undo.
- **Export checks.** Extend peak scanning to flag clipping, unexpected silence and abrupt starts or endings. Jump to each issue, replay it, and allow intentional pauses and stops. Check decoded WAV and compressed output.
- **Competition playback.** Preload the complete mix for offline full-screen playback. Show a prominent start control, elapsed and remaining time and an intentional stop gesture with an accessible keyboard equivalent. Test accidental taps, device interruption and replay at normal speed.
- **Musical key and isolation.** Show estimated key and confidence alongside tempo. Suggest compatible pairings for listening. Evaluate local bass and drum separation for transition previews, compare against the original, and measure latency, artifacts and memory on the target Windows machine before enabling it.

## 7. Simplify the workspaces and add templates

- Organize the editing flow as Library → Cut → Arrange → Transitions → Effects → Rehearse → Export. Share one project, selection and undo history. Keep waveforms prominent, the advanced timeline accessible and Export in its popup. Check keyboard navigation, small windows and both themes at each step.
- Offer editable starting layouts for traditional, creative, extreme and weapons forms. Use optional timing and cue suggestions that an instructor can change. Test a blank project and each template through export and reopening.

## Release check

The model, renderer, effects, split, offline, editor, forms and studio checks passed on Windows. Verified the offline ZIP in a disposable Edge profile, including WAV and MP3 inspection and relinking video. The setup EXE contains the same payload as the Windows ZIP. Ran the packaged installer script with a separate test location and shortcut folder, without registering it in Windows. All 22 installed app files matched the source.

Before a competition, rehearse a full routine using instructor-provided recordings on a second computer. Compare the timing at the first strike, a middle join and the finish, and verify playback with the competition sound system. The Windows installers update the same app location as 3.0.
