# Security Policy

## Architecture and dependencies

Bindery is a single, self-contained HTML application that uses native HTML, CSS, JavaScript, and browser APIs. It must remain dependency-free: do not add npm packages, external libraries, authentication services, backend infrastructure, or runtime-loaded assets. Embedded fonts are data within the HTML file and retain their own license notices. The application must continue to work offline.

Security and project-history documentation lives in separate Markdown files in this repository. Do not embed changelogs, security reports, remediation histories, or mechanisms for retrieving them in the application.

## Reporting a vulnerability

Please do not publish exploitable details in a public issue before maintainers have had a chance to assess them. Use GitHub's private vulnerability reporting or Security Advisories for this repository if that option is available. Otherwise, contact the repository maintainer privately through GitHub. Include affected file(s), the conditions needed to reproduce the issue, impact, and a suggested mitigation when known. Do not include real user backups or other private data.

Reports are assessed and fixed through reviewed repository changes. Scanner alerts are not automatically dismissed. A finding assessed as a false positive must have a documented, technically supported justification and an explicit scanner disposition.

## Required checks for changes

Pull requests that change functionality, enhancements, fixes, or security behavior must:

- Update the appropriate category under `CHANGELOG.md`'s `Unreleased` section.
- Add or update focused regression tests for introduced or corrected behavior.
- Run the complete browser regression suite with Node.js 22 or newer and Google Chrome:

  ```bash
  node tests/browser-test.mjs "Bindery Task List.html" <folder-for-screenshots>
  ```

- Pass the repository's CodeQL JavaScript/TypeScript and GitHub Advanced Security checks, and review AI security scan findings when that scan runs. Review any new or changed findings; do not suppress rules or dismiss alerts just to obtain a clean report.
- Preserve the single-file app, offline operation, zero external dependencies, and backward compatibility with valid existing backups.

The browser suite uses a temporary Chrome profile and Chrome's debugging pipe. It must not expose a TCP debugging port or use real application data.

## Known limitations

- Data is stored locally in browser storage and optional linked JSON files. There is no server-side copy, authentication, or encryption layer; device and browser-profile security remain important.
- Tasks and workouts use separate browser-storage entries. A storage failure can leave a partial browser copy; the application warns and blocks a restore when it cannot preserve existing data.
- A restore requires a separate browser-storage snapshot of the current tasks and workouts. Only the most recent snapshot is retained; browser data clearing, profile loss, storage failure, and other tabs are not covered. Keep independent exported backups. If stored entries are invalid, malformed, non-array or unreadable, saves and restores are blocked. A forensic export preserves readable raw storage strings and identifies unreadable keys; it cannot be restored directly or capture later unsaved edits.
- Workout values are limited to finite JavaScript numbers (`-Number.MAX_VALUE` through `Number.MAX_VALUE`). Normal manual entry rounds to two decimal places, except when safe rounding would overflow or would turn a nonzero value into zero; imported finite values retain their numeric value. A difference that exceeds the finite range is displayed as a dash.
- Abrupt page closure can interrupt pending file writes. Writes are serialized within one page only and are not coordinated with other tabs or external editors.
- The browser cannot guarantee destination-file contents after an underlying filesystem or file-close failure. Avoid editing a linked file externally while Bindery is open, and keep separate backups.
- Backups are JSON files and should be treated as user data. The application does not transmit them to a service.

See [the remediation history](docs/REMEDIATION-HISTORY.md) for the recorded scanner alerts, review findings, dispositions, and evidence.
