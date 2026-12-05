# Changelog

Notable project changes are recorded here. This changelog follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

No semantic-versioned releases or version tags exist in the repository history as of 2026-12-05. Changes are therefore recorded under `Unreleased`; no historical release versions or dates are inferred. When releases begin, assign versions at release time and move the relevant entries under dated `MAJOR.MINOR.PATCH` headings.

## [Unreleased]

### Added

- Added regression coverage for unsafe backup IDs, invalid backups, persistence failures, linked-file races, task rollover, midnight startup, and bounded autosave behavior. [#3](https://github.com/Stripeman/Bindery/pull/3), [#4](https://github.com/Stripeman/Bindery/pull/4)
- Added project security policy, remediation history, and this changelog.
- Added one persistent, independent pre-restore recovery snapshot and a recovery action in Data & Backup.

### Changed

- Coalesce linked-file autosaves to the latest pending snapshot per handle, even while a write is slow; retain the 250 ms debounce and ordered explicit-write barriers. [PR #4, `ea6d32b`](https://github.com/Stripeman/Bindery/commit/ea6d32b6f03672003fe84e080ca1e8ac76584a3b)
- Normalize browser and linked-file daily-task rollover against one date during startup comparison, including when a file read crosses midnight. [PR #4, `7f4d30d`](https://github.com/Stripeman/Bindery/commit/7f4d30ddcf3857cbed0ee867fda8187f47b3bbaf)

### Deprecated

- None.

### Removed

- None.

### Fixed

- Read and validate backup contents before preservation writes; keep generated IDs provisional until a restore succeeds.
- Reject impossible workout calendar dates and invalid backup entries without replacing current application data.
- Prevent stale file selections, edits, completion callbacks, undo actions, drag callbacks, and final file-close operations from replacing or corrupting restored data.
- Preserve visible browser-storage and linked-file failure warnings, and stop switching files when current data cannot be preserved.
- Treat aliases of the same file entry consistently when identifying write failures and refuse to restore from the currently linked file before reading it.
- Reject impossible task dates and invalid workout values atomically, while retaining valid legacy dates and finite values.
- Prevent rounding and chart arithmetic from turning finite extreme workout values into non-finite persisted data.
- Protect invalid pre-existing browser data from being silently overwritten and allow its original contents to be exported.
- Reject malformed legacy timestamp suffixes and protect malformed, non-array or unreadable browser storage; retain raw values in a separate forensic export.
- Validate known task and workout fields before normalization; reject malformed backups and protect original browser data from silent field loss.
- Validate workout sets and repetitions before creating or editing sessions; reject malformed or unsafe counts without changing saved data (AI scan alert #12 candidate).
- Validate imported ID types before conversion and replace malformed IDs safely; use complete decimal parsing for workout values and validate manual exercise text fields (AI scan alert #13 candidate).

### Security

- Addressed scanner findings for unsafe imported IDs, backup validation and state changes, ignored storage failures, browser-test debugging-port exposure, file-handle validation, and the browser-test command line. See [Remediation history](docs/REMEDIATION-HISTORY.md) for individual alert identifiers, dispositions, and evidence.
- The explicitly assessed false positives for dynamic test expressions and the test screenshot output path were dismissed with technical justifications; no other findings were automatically dismissed.
- Address AI scan alerts #9–#11 with shared calendar validation, a pre-restore recovery snapshot, and safe workout value handling; see the remediation history for scanner disposition and evidence.
