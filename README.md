# IYDANI SCORER

**Write · Read · Play** — a desktop application for writing, hearing and
printing music in DNG notation.

> **In active development.** The notation editor works and is ready for
> hands-on testing.

## What it is

IYDANI SCORER lets a musician write Carnatic/DNG music on a measured DNG staff,
hear it played back, and print or export it as a finished sheet. It runs on the
computer by itself. The first time it opens it asks for your name, email and
phone, which needs the internet; after that it works offline, and has to go
online once every 7 days.

## What works today

### Writing music
- Enter notes by clicking an on-screen piano, typing on the computer keyboard
  (three letter rows = the three octaves), or playing a connected MIDI keyboard.
- How long a key is held decides the note value, so a held key can be written
  as a longer note without choosing a symbol first.
- All twelve tones across three octaves (mandra, madhya, taara), rests, dotted
  values, ties across divisions and ledger lines.
- Repeat marks, manual line breaks, the four talas at their true lengths, and
  custom time signatures (for example `3+2+2`).
- A piano-roll panel for editing one division by dragging, plus tabs, zoom and
  undo/redo.
- Svara labels in English, Kannada, Hindi, Telugu and Tamil, and light and dark
  themes.

### Hearing it
- Playback from recorded instrument samples, tuned to concert pitch (A = 440),
  with the note that is sounding highlighted on the sheet.
- A metronome that follows the tala, accenting the start of each group.
- Playback through a connected digital piano's own sound, and keeping time with
  the keyboard's metronome, either from the MIDI clock or by tapping along.

### Saving and sharing
- Save and open scores (`.dng.json`).
- Your open scores are saved automatically and come back when you reopen the
  app.
- Export to **PDF** (true-size A4 sheet), **SVG**, **MP3** and **MIDI**, or
  print directly.
- Import MIDI and MusicXML files. The melody is kept; the accompaniment is
  dropped.

## Download

Get the latest version from the
[Releases page](https://github.com/iamarjun23/IYDANI-SCORER/releases/latest):

- **Windows:** `IYDANI-Scorer-<version>-x64.exe` installs the app;
  `IYDANI-Scorer-<version>-portable.exe` runs without installing. The installer
  is not code-signed yet, so Windows may show a SmartScreen warning the first
  time: choose **More info**, then **Run anyway**.
- **Mac:** the build is not signed yet. The first time, right-click the app and
  choose **Open**.

Once installed, the app checks for updates by itself.

## Known limitations

- Imported music is reduced to a single melody line.
- Repeats inside repeats are not supported; the app will not let you place one.
- Compressed MusicXML (`.mxl`) files cannot be opened; use `.xml` or
  `.musicxml`. There is no MusicXML export.

## License

Proprietary. © DNG Studios / Lyptron. All rights reserved.
