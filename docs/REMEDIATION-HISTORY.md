# Security and Review Remediation History

This record is reconstructed from repository commits, pull requests, code-scanning records, and review comments available on 2026-12-05. Severity is included only where the scanner or request supplied one. Review findings without a reported rating are marked **Unrated**. “Fixed on PR #4” describes the code on that pull request head; it does not mean an alert was dismissed or that the pull request has merged.

## Code-scanning findings

| Identifier | Severity | Finding | Remediation and disposition | Supporting evidence |
|---|---|---|---|---|
| CodeQL alert #1, `js/bad-code-sanitization` | Medium | Dynamic JavaScript construction in the browser test harness was flagged. | Dismissed as a false positive. The expressions passed to the harness evaluator are test-authored snippets and controlled fixtures, not arbitrary input from an application user. No application change was made for this alert. | Alert disposition is `false positive`; [PR #1](https://github.com/Stripeman/Bindery/pull/1) documents the assessment. |
| CodeQL alert #2, `js/path-injection` | High | Screenshot output paths in the browser test harness were flagged. | Dismissed as a false positive. The output directory is explicitly supplied by the person running the local test; screenshot names are fixed literals. The path is not sourced from untrusted application input. | Alert disposition is `false positive`; [PR #2](https://github.com/Stripeman/Bindery/pull/2) records the justification. |
| AI scan alert #3, CWE-190 | Medium | Imported IDs could exceed JavaScript's safe-integer range or exhaust the incrementing ID generator, leading to collisions. | Validate imported IDs as positive safe integers in the supported range and replace unsafe or duplicate IDs. Added exhaustion protection and regressions. The fix first shipped in merged [PR #3](https://github.com/Stripeman/Bindery/pull/3), commit [`d89dcdd`](https://github.com/Stripeman/Bindery/commit/d89dcdd76a2057e6ef4f3dcb868d8b8d3257ea97). The alert remained open on the default-branch scan at the last recorded check; it was not dismissed. | PR #3 description and its safe-ID tests; PR #4 tests unsafe, duplicate, and exhausted IDs. |
| AI scan alert #4, CWE-755 | Medium | A malformed backup could fail during workout processing after partial state replacement. | Validate and normalize the complete backup before replacing application state; reject the whole backup if any task or workout entry is invalid. The remediation is on PR #4. The alert remained open on the default-branch scan at the last recorded check; it was not dismissed. | [PR #4](https://github.com/Stripeman/Bindery/pull/4), commits `df67b22` and `cb826f5`; invalid-backup atomicity regressions in `tests/browser-test.mjs`. |
| AI scan alert #5, CWE-390 | Medium | Browser-storage write errors could be ignored, causing failed persistence to appear successful. | Track task, workout, and settings write failures and keep a visible warning; preserve warnings alongside action feedback and prevent destructive restore when existing unlinked data cannot be preserved. The remediation is on PR #4. The alert remained open on the default-branch scan at the last recorded check; it was not dismissed. | [PR #4](https://github.com/Stripeman/Bindery/pull/4), commit `df67b22`; browser tests exercise actual user actions and simulated quota failures. |
| AI scan alert #6, CWE-306 | Medium | The browser test harness previously exposed Chrome through a fixed localhost debugging port, allowing other local processes to connect to DevTools. | Use Chrome's private debugging pipe and a throwaway profile instead of a TCP debugging port. The remediation is on PR #4. The alert remained open on the default-branch scan at the last recorded check; it was not dismissed. | [PR #4](https://github.com/Stripeman/Bindery/pull/4), commits `df67b22` and `f905335`; harness invocation in `tests/browser-test.mjs`. |
| AI scan alert #7, CWE-754 | Medium | An invalid selected file could be linked or overwritten before its contents were validated. | Read and validate selected backups before preservation writes or linking, and keep generated IDs provisional until preservation succeeds. Same-file selections are rejected before writes. The remediation is on PR #4. The alert remained open on the default-branch scan at the last recorded check; it was not dismissed. | [PR #4](https://github.com/Stripeman/Bindery/pull/4), commits `562010a` and `cb826f5`; tests cover malformed files, same-file aliases, and preservation failures. |
| CodeQL alert #8, `js/command-line-injection` | Critical | A user-provided value was reported in the browser-test command line. | Investigated and fixed in the test harness: Chrome is launched as a fixed platform-specific executable with an argument array, without a shell, and uses the private debugging pipe. The PR-head scan reported no open alerts; no dismissal was recorded. | [PR #4](https://github.com/Stripeman/Bindery/pull/4), commit `f905335`; `tests/browser-test.mjs` uses `spawn` with fixed executable selection and argv arguments. |
| AI scan alert #9, CWE-20 | Medium | Invalid task due and completion dates could be accepted and disrupt scheduling or repeating tasks. | Recovered candidate: shared Gregorian calendar validation and atomic backup rejection. Scanner disposition pending. | Recovered invalid-date, leap-day, and legacy-timestamp regression tests. |
| AI scan alert #10, CWE-693 | Medium | Restoring data could overwrite the only preserved copy during subsequent autosave. | Recovered candidate: an independent persistent pre-restore snapshot, recovery action, and fail-closed preservation. Scanner disposition pending. | Recovered recovery, quota-failure, overlapping-operation, autosave, and startup regressions. |
| AI scan alert #11, CWE-190 | Low | Rounding a large finite workout value could overflow and serialize as null. | Recovered candidate: finite-value validation, safe rounding, and normalized chart arithmetic. Scanner disposition pending. | Recovered extreme-value, manual-entry, and serialization regressions. |

The last recorded PR-head CodeQL and GitHub Advanced Security checks passed on commit [`7f4d30d`](https://github.com/Stripeman/Bindery/commit/7f4d30ddcf3857cbed0ee867fda8187f47b3bbaf), with no open code-scanning alerts on that PR ref. Alerts #3–#7 were still reported open against the default branch at the last direct alert query. That difference is recorded rather than interpreted as dismissal or closure.

## Code-review findings

Review-comment identifiers below are GitHub review comment IDs on PR #4. Unless a scanner supplied a rating, severity is **Unrated**.

| Identifier | Severity | Finding | Remediation and disposition | Supporting evidence |
|---|---|---|---|---|
| Review comment `4810787167` | Unrated | Success/undo toasts could hide a storage-failure warning after real user actions. | Keep storage failures visible independently of transient success feedback; added action-level quota-failure regressions. | Commit `df67b22`; browser tests simulate deleting, completing, logging, and settings changes with storage failure. |
| Review comment `4810787177` | Unrated | The ID rollback test did not advance `lastId` before the workout validation failed. | Corrected the fixture so invalid-ID normalization advances the generator before backup rejection, then verifies rollback. | Commit `f905335`; invalid-backup rollback regression. |
| Review comment `4811236139` | Unrated | Collapsing pending writes could lose an intermediate target and report success for a file that was never written. | Queue writes with captured targets and immutable snapshots; preserve ordering. | Commit `0cdbafb`; A/B/C target-and-snapshot regression. |
| Review comment `4811236168` | Unrated | A failed autosave could be lost when switching files after the active queue became empty. | Track write failures and require successful preservation before switching. | Commits `0cdbafb` and `4ac61bc`; failed-write and file-switch regressions. |
| Review comment `4811236187` | Unrated | An edit during an asynchronous flush/read could be overwritten by restore. | Capture and verify data revision across asynchronous operations; reject stale operations. | Commit `0cdbafb`; edits-during-flush/read regressions. |
| Review comment `4811236212` | Unrated | A newer file selection could be overwritten by an older read, including at startup. | Validate selection epoch, revision, and current handle before accepting an operation. | Commit `0cdbafb`; overlapping selection and startup reconnection regressions. |
| Review comment `4811236236` | Unrated | A delayed completion or captured Undo action could mutate restored data. | Invalidate stale callbacks/actions during restore and guard callbacks against restored state. | Commits `0cdbafb` and `2eee366`; restore-before-animation and stale-Undo regression. |
| Review comment `4811714945` | Unrated | Autosaves could accumulate complete snapshots behind a slow write. | Bound autosaves per linked file to one active write and one replaceable pending latest snapshot; retain the 250 ms debounce. Explicit writes seal pending snapshots and remain ordered, never coalesced. | Commit [`ea6d32b`](https://github.com/Stripeman/Bindery/commit/ea6d32b6f03672003fe84e080ca1e8ac76584a3b); regression simulates hundreds of edits, failures, explicit barriers, restore, and switching. |
| Review comment `4811714980` | Unrated | A successful write through an alias handle could leave a stale failure warning for the same file entry. | Compare file-entry identity when clearing failures while retaining failures for other entries. | Commit `4ac61bc`; same-entry and unrelated-entry regression. |
| Review comment `4811715008` | Unrated | Startup compared pre-rollover linked data with post-rollover browser data. | Normalize the candidate file's repeating-task state before comparing. | Commit `4ac61bc`; startup rollover-divergence regression. |
| Review comment `4811829951` | Unrated | An edit or newer selection during final `close()` could invalidate linking after the destination had already been overwritten. | Temporarily lock interaction during final close and assign the new link synchronously after successful close; preserve the prior link on failure. | Commit `2eee366`; gated-close mouse/keyboard, selection, and close-failure tests. |
| Review comment `4811829971` | Unrated | Task completion did not advance the data revision until its delayed animation callback. | Advance the revision immediately when completion is requested. | Commit `2eee366`; completion-during-backup-read regression. |
| Review comment `4811967666` | Unrated | A redraw could remove the dragging row while stale window listeners later applied its IDs to restored data. | Track active drag state independently of the DOM and cancel it on redraw/restore. | Commit `562010a`; stale pointer event and restore regressions. |
| Review comment `4811967686` | Unrated | Selecting the currently linked file or an alias could overwrite it before reading its backup contents. | Compare file-entry identity and refuse same or unverifiable selections before preservation writes. | Commit `562010a`; same-handle and alias regressions. |
| Review comment `4812083126` | Unrated | The file-input import path bypassed same-source protection and could overwrite a linked backup before validation. | Read and validate every import path before preservation writes; commit provisional ID allocation only after preservation succeeds. | Commit `cb826f5`; file-input, linked-source, invalid-file, preservation-failure, and ID rollback regressions. |
| Unpublished review finding, 2026-12-05 | Moderate, as reported | Workout-date validation accepted impossible calendar dates that matched the `YYYY-MM-DD` shape. | Validate month lengths and Gregorian leap years before accepting a backup. | Commit `d30b47f`; invalid dates reject atomically while valid leap days and legacy timestamp dates remain accepted. |
| Unpublished review finding, 2026-12-05 | Unrated | A startup file read crossing midnight could compare browser and linked repeating tasks after different rollover dates, falsely reporting divergence. | Capture one reference date for both normalized comparison copies; allow a rollover-only tick to update the active startup revision. Keep edits and genuinely divergent data protected; retain the linked handle for later autosaves after success. | Commit [`7f4d30d`](https://github.com/Stripeman/Bindery/commit/7f4d30ddcf3857cbed0ee867fda8187f47b3bbaf); midnight was reproduced failing before the fix. Tests cover before/after midnight, crossing during read, rollover tick, divergence, concurrent edits, and post-reconnect autosave. |

## Test and scan progression

| Evidence | Result |
|---|---|
| PR #3 unsafe/near-limit ID regressions | Added; the PR description does not record a complete-suite test count. |
| PR #4, commit `4ac61bc` | Full browser suite reported 157/157 passing. |
| PR #4, commit `ea6d32b` | Full browser suite reported 183/183 passing after bounded autosave queue coverage. |
| PR #4, commit `7f4d30d` | Full browser suite reported 190/190 passing after midnight startup coverage. |
| Local baseline `16e5c03`, 2026-12-05 | 190/190 passed before recovery. |
| Reconstructed alerts #9–#11 candidate | Local recovery validation: 210/210 browser regression checks passed, including all 190 baseline checks and 20 recovered checks. Zero console errors. Scanner verification pending. |
| Follow-up review R1/R2 | Candidate fixes for malformed/unreadable browser storage and arbitrary date suffixes; seven additional regression checks added. Execution and scanner verification pending. |
| CodeQL and GitHub Advanced Security, PR-head commit `7f4d30d` | Both checks passed; no open alerts were returned for the PR head ref. |

These are historical results from the cited revisions; rerun the documented checks for the current change before release.

### Final local recovery validation

- All 217 browser regression checks passed.
- All 190 original baseline checks retained.
- All 20 recovered regression checks passed.
- All 7 additional review regression checks passed.
- Review findings R1 and R2 remediated.
- GitHub scanner verification remains pending.

### PR #5 follow-up review R3

- Medium, data integrity: malformed fields could be normalized away in retained rows, bypassing the stored-data guard.
- Candidate correction: validate known task and workout fields before coercion, preserve original raw storage on rejection, and reject malformed backup rows atomically. Retain valid legacy normalization and safe ID repair.
- Six additional regression checks added; execution and scanner verification pending.

### R3 regression validation

- All 223 browser regression checks passed.
- All 217 previous regression checks retained.
- All 6 additional R3 regression checks passed.
- Scanner and PR review verification pending.

### Post-merge scan and alert #12

- Main baseline `87466e2`: the subsequent AI scan showed 10 closed alerts, including #9–#11, and one new low-severity CWE-20 alert (#12) at the workout creation count conversion.
- Candidate remediation: reuse the existing safe integer count validator before workout creation and editing; reject malformed input before mutation or ID allocation, and retain the draft/editor on failure. Blank and zero counts remain optional.
- Four regression checks added for direct creation, form entry, atomic editing and valid count backup round trips. Local execution and scanner confirmation pending.
- The full alert narrative was not supplied; the candidate targets the reported line and equivalent edit path.

### Alert #12 final validation

- All 227 browser regression checks passed.
- All 223 previous regression checks retained.
- All four additional alert #12 regression checks passed.
- Zero browser console errors or exceptions.
- Final read-only code review: no actionable code defects.
- PR CodeQL checks passed with no open branch alerts.
- Post-merge AI scanner verification remains pending.

### Post-merge scan and alert #13

- The maintainer's main-branch scan showed 11 closed alerts and one new low-severity CWE-20 alert (#13), at the imported ID conversion. Alert #12 was closed.
- Candidate remediation: preserve only valid numeric or decimal-digit string IDs; safely replace other IDs without coercing objects, arrays or booleans. Retain duplicate-ID repair and range checks.
- Related input review: filter repeat-day types before coercion, parse complete decimal workout values consistently across import and manual entry, and reject malformed manual exercise text fields before mutation.
- The complete alert narrative was not supplied. The existing 227-test suite is unchanged; no regression run was requested for this candidate. Scanner verification pending.
