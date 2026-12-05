# Bindery

A clean, simple task list and workout progress tracker that lives in **one HTML file**. There's nothing to install, no account to create and no server: open the file in a browser and start adding tasks.

<p>
  <img src="docs/today.png" alt="Today view: a task list with repeating tasks and row actions" width="420">
  <img src="docs/progress-history.png" alt="Progress view: exercise chips, quick-log form, range switch, stats, chart and history by month" width="300">
</p>

## Getting started

1. Download [`Bindery Task List.html`](Bindery%20Task%20List.html).
2. Open it in your browser (double-click it).
3. Type a task and press **Enter**.

Fonts are built into the file, so it looks the same offline.

## Verifying application integrity (SHA-256)

Before opening a downloaded copy, verify that it matches the assessed HTML file. The following checksum identifies the application file from commit [`15c1c20`](https://github.com/Stripeman/Bindery/commit/15c1c20) (December 5, 2026), for which the local browser regression suite reported 227/227 passing and PR #6 CodeQL checks passed. This is a revision-specific checksum, not a claim that subsequent versions have the same hash or that all scanner alerts are closed.

```text
e2669c264c9a74d8aac95722c318a2b58d1c992c327ea640f96db75f362027e2
```

Open a terminal in the folder containing `Bindery Task List.html` and run the command for your platform:

**Windows — PowerShell**

```powershell
Get-FileHash -LiteralPath "Bindery Task List.html" -Algorithm SHA256
```

**Windows — Command Prompt**

```cmd
certutil -hashfile "Bindery Task List.html" SHA256
```

**Linux / Git Bash**

```bash
sha256sum "Bindery Task List.html"
```

**macOS**

```bash
shasum -a 256 "Bindery Task List.html"
```

Compare the full 64-character hexadecimal result (letter case does not matter) with the expected checksum published through a trusted official repository or assessment report for that exact revision. A match confirms byte-for-byte integrity relative to that checksum; it does not independently prove safety or publisher identity. A mismatch means the file differs: do not open it until the discrepancy is resolved. Download the original raw HTML for the assessed revision, rather than saving a rendered GitHub page or copying its text. Git checkout line-ending conversion, editing or repackaging can also change the checksum. The checksum above was obtained from the maintainer's Windows working copy; if the official raw download differs, verify its bytes and use a separately published checksum for that distribution before relying on it.

For subsequent assessed versions, publish the revision-specific checksum generated from the exact distributed HTML bytes and update this section or the corresponding release assessment. Documentation-only changes do not change the HTML checksum.

## What it does

### Today
- **Add, tick off, edit and delete tasks.** Click a task's title to edit it. Deleting or completing a task shows a short **Undo** message.
- **Notes.** Add a note to any task.
- **Later.** Move a task out of today's list into a folded *Later* section.
- **Dates.** Give a task a date when editing it. A task with a past date stays on today's list marked *Overdue*; a task with a future date waits for its day.
- **Repeating tasks.** Set a task to repeat daily or on chosen weekdays. Once ticked off, it comes back on its next day.
- **Reorder.** Drag the handle on the left of a task, or focus it and use the arrow keys.
- **Calendar.** Tap the **Today** tab again (or the big title) to open a month calendar with a year picker. Pick a future day to plan tasks for it, or a past day to see what you finished and logged.
- **Done today / Earlier.** Finished tasks fold away under *Done today*; older ones move to *Earlier*.

### Progress
- **Log a workout** with an exercise name, a value (weight, reps, distance…), a unit and a date. **Sets × reps** fields are optional.
- **Quick logging.** Tap an exercise chip to fill in your last entry, adjust with **−/+**, then press **Log it**.
- **Tick a workout task to log it.** If a task's title contains an exercise you've logged before (for example *"Leg day: Squat"*), ticking it offers a single line to log the session.
- **Chart and stats.** Each exercise shows its latest value, change, best value and a chart spaced by date. Tap a point to see its value. New personal bests are marked **PB**.
- **Look back in time.** Switch between the last **60 / 120 / 180 days**, a specific **year**, or **all time**. The stats, chart and history all follow your choice. Each exercise starts on all time until its first and latest entries are 60 days apart, then on 60 days.
- **History.** Every entry for the selected exercise, newest first, grouped by month, 30 at a time with **Show more** for older ones.
- **Fix mistakes.** Click a logged entry to edit or delete it. The **×** on an exercise chip lets you rename it, merge it into another exercise (handy for typos like *Push Ups* vs *Pushups*) or delete it, and nothing is deleted without confirmation.
- **Weekly summary.** Sessions this week and your week streak are shown under the title.

### Appearance
Under the ⚙ button: **Auto / Light / Dark** theme, five accent colours and five background colours. Works on phones too: tap **⋯** on a task for its actions.

## Where your data is kept

Your tasks and workouts are stored **in your browser** on your own device. Nothing is sent anywhere.

Because browser storage can be cleared, use the ⚙ button to keep a copy:

- **Link a data file…** (Chrome and Edge): pick a `.json` file, for example next to the HTML file, and every change is saved to it automatically. Next time, use **Use existing file…** to reconnect.
- **Save a backup copy / Restore from backup…** (any browser): download a `.json` backup and load it back later.
- **Recover previous data**: restore the most recent pre-restore snapshot kept independently in this browser. Recovering swaps that snapshot with the data currently in the app.

Backups with invalid task or workout entries are rejected without changing your current data. Backup contents are read and validated before the current data is preserved for a restore. Legacy task-array backups are still supported. If a browser-storage or linked-file write fails, a persistent warning appears: save a backup copy before closing the page. Tasks and workouts use separate browser-storage entries, so a failed save can leave only some changes stored. Switching or restoring files is stopped if the current data cannot be preserved, or if it changes while the operation is in progress. Finish any pending task action before trying again. When a new file is being committed and linked, the app briefly pauses interaction until the write finishes.

Before a destructive restore, Bindery saves the current tasks and workouts in a separate browser-storage recovery slot; restoration is refused if that write fails. The slot is not changed by autosaves and survives reopening the same browser profile, but only the most recent snapshot is retained. It is not a substitute for an exported backup: clearing browser data or losing the profile removes it. If stored entries or their storage format are invalid or unreadable, the app blocks saving and restoration. Export the original storage for repair: `bindery-original-storage.json` includes the exact readable raw values and their status. Unreadable values cannot be captured, and unsaved edits are not included. This forensic export must be repaired into a normal backup before importing. Date-only values and valid legacy ISO timestamps are accepted; arbitrary suffixes are rejected.

Workout values support all finite JavaScript numbers, from `-Number.MAX_VALUE` to `Number.MAX_VALUE`, including very small nonzero values. Manual values are normally rounded to two decimal places; values too large for safe rounding and nonzero values that would round to zero are retained. Imported values are not rounded. An unrepresentable difference between extreme values is shown as a dash.

On startup, if the remembered file differs from browser data, Bindery leaves the browser data unchanged and asks you to reconnect the file explicitly. Linked-file writes are queued, but cannot finish after the page is closed. Linked files are not synchronized with other tabs or external editors; avoid editing them elsewhere while Bindery is open.

Rapid edits coalesce into the latest pending autosave even while a file write is slow; an active write is allowed to finish, and explicit file saves remain ordered separately. Daily repeating-task rollover is normalized to the same date for browser and file data before checking whether the remembered file matches.

While a file is linked, **Use existing file…** refuses that same file (including another handle to it) rather than overwriting it before reading. Choose a separate backup to restore. Previously queued autosaves to the linked file still run.

## Project history and security

- [Changelog](CHANGELOG.md): unreleased changes and release-history policy.
- [Security policy](SECURITY.md): dependency requirements, vulnerability reporting, required checks, and known limitations.
- [Remediation history](docs/REMEDIATION-HISTORY.md): security alerts, review findings, dispositions, evidence, and regression-test progression.

Pull requests that change functionality, enhancements, fixes, or security behavior must include an appropriately categorized `CHANGELOG.md` entry under **Unreleased**. Do not add project history or security documentation to the application HTML.

## Tests

`tests/browser-test.mjs` drives headless Google Chrome through the app and checks each feature, in light and dark mode and at desktop and phone sizes. It uses a throwaway browser profile and Chrome's debugging pipe, so it does not expose a TCP debugging port and your own data isn't touched.

Requirements: Node.js 22 or newer and Google Chrome.

```bash
node tests/browser-test.mjs "Bindery Task List.html" <folder-for-screenshots>
```

The script prints a PASS/FAIL line per check, exits with code 0 when everything passes, and saves screenshots to the folder you give it. It uses the platform's standard Chrome location.

## Credits

Created by **Terry Remsik** ([@Stripeman](https://github.com/Stripeman)).

Fonts: Newsreader, Bodoni Moda and Spline Sans Mono, embedded in the HTML file under the [SIL Open Font License](https://openfontlicense.org).

## License

Copyright © 2026 Terry Remsik. Released under the [MIT License](LICENSE): you're free to use, copy, change and share it, as long as the copyright notice and license are kept. The embedded fonts keep their own license (see above).
