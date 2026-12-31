# Building the standalone Windows application

The end-user installer includes CPython (via PyInstaller), Python dependencies,
QtWebEngine/PySide6, a private Tesseract executable and its runtime DLLs, the
three verified OCR models, templates, and application assets. It does not run
pip, install Tesseract globally, or download components on the user's machine.
The application works in its own window. Microsoft Word is optional and is
needed only for the existing direct-to-printer feature.

## GitHub Actions

`.github/workflows/windows-installer.yml` runs on relevant pushes to `main` or
`build/windows-*` branches, or manually with **Run workflow**. A build branch
can produce a reviewable installer before merging changes. It builds on Windows Server 2022 with x64 Python
3.13.17, 7-Zip and Inno Setup 6 supplied by the hosted runner. Application and
build packages are pinned with SHA-256 hashes in `requirements-windows-build.lock`.
That lock preserves the application dependency versions in `requirements.lock`.

Only a successful workflow uploads **Protokol-Windows-Installer**. It contains
`Protokol-Setup-1.9.0-win64.exe`, `SHA256SUMS.txt`, `windows-validation.json`, the CycloneDX inventory
`sbom.cdx.json`, the vendor inventory `ocr.spdx.json`, verified input wheels
`windows-inputs.json`, the staged and installed file map `payload.json`,
`generated-by-inno.json`, `authenticode.json` and `installer-events.jsonl`. The artifact remains available for 30 days.
This workflow does not publish a GitHub release or sign the installer.

Version 1.8 improves sampling-act table extraction and row-count checks, adds
side-by-side original review with visible field warnings, and lets users repeat
local OCR on a selected scan fragment before applying it to one field. It also
adds sample copying, autocomplete, deletion undo, independent new-act packages
and package deletion.

Version 1.4 adds the persistent outgoing register, signer profiles, readable
interface preferences and PDF/page-count tools. Microsoft Word or LibreOffice
must be installed locally for PDF export and live DOCX pagination; neither
office editor is bundled. Generation and editing of DOCX remain available
without them. The Windows UI check exercises profiles, outgoing statuses,
copying a saved letter and text-size persistence without requiring Office.

Version 1.5 adds per-user light/dark/system themes, accent presets, three text
sizes, compact spacing and a default letter-editor view. The native check also
verifies live preview, Save/Cancel/reset, persistence after reload and unchanged
document paper, stamp ink, draft content and approval.

Version 1.7 queues two independent one-copy jobs per assignment, adds per-job
single-sided / long-edge / short-edge duplex settings, and allows adding samples
before or after an existing numbered range without renumbering its samples.

Version 1.6 adds independent document packages, retained sources and outputs,
letter revision history, cross-document consistency checks, favorite/recent
templates, cancellable import jobs, technical reports and keyboard shortcuts.
The native workspace check opens independent packages, restores a selected
letter revision, cancels a worker and verifies an active package after reload.

The build verifies the Tesseract download and the upstream SPDX manifest against pinned
SHA-256 values from the official Tesseract release, extracts it without executing its installer, and bundles all
its sibling DLLs. `scripts/build_windows.py` documents the exact upstream URL
and checksum. It preserves the upstream notices and packages Python/Qt/package
licenses and the application's exact source archive.

## Local build (Windows x64)

The build machine needs Python 3.13, Git, 7-Zip and Inno Setup 6. These tools are
only build prerequisites. Use a clean Windows VM/profile, since validation
performs a real installation and uninstallation with shortcuts and registry
entries. The script refuses to run if Protokol is already installed. From the
existing checkout:

```powershell
py -3.13 -m venv .venv
New-Item -ItemType Directory -Force build/windows | Out-Null
.\.venv\Scripts\python.exe -m pip --isolated install --only-binary=:all: --report build/windows/pip-report.json --require-hashes -r requirements-windows-build.lock
$env:PYTHONUTF8 = "1"
$env:PYTHONIOENCODING = "utf-8"
.\.venv\Scripts\python.exe scripts/build_windows.py --version 1.9.0
```

Generated files go under ignored `build/` and `dist/`. Do not add `.venv`, user
data, build outputs, or installer EXEs to the source repository. Do not create
a Git worktree unless explicitly requested. Build from a committed checkout:
the installer contains `git archive HEAD` as its source archive.

## Required validation

The script builds a PyInstaller directory bundle, then exercises both the
portable executable and a silently installed copy:

* `--check`: real multilingual OCR, template availability, local HTTP routes,
  and XLSX export with a supplier code whose leading zeroes survive.
* `--smoke-test`: renders the real interface and CSS in QtWebEngine, generates
  a Blob download, accepts it through the native download handler, and checks
  its bytes. The window then closes automatically.
* The installed path contains spaces and Cyrillic characters. Checks run with
  Python/Tesseract/build tools removed from PATH and unusable outbound proxy
  settings. Only Windows system components remain on PATH.
* Silent uninstall must leave persistent user data intact.

An installer is uploaded only after these checks succeed. Logs from failed
Windows builds are uploaded separately. Linux tests validate runtime preparation,
checksum failures, the local server, and Excel; they do not establish that a
Windows installer was built successfully.

For a GUI smoke test in a headless developer environment,
`QT_QPA_PLATFORM=offscreen` can be used. Do not disable the Chromium sandbox.
`--check` needs no graphical display.

The Qt shared libraries remain separate files to allow replacement with
compatible builds. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and the
licenses bundled with the installer for component licenses and source locations.


## Security review and logging

Build in a fresh virtual environment. PowerShell 7 is required on the build
machine for read-only Windows signature checks. Untrusted and absent signatures
are reported for security review. A hash mismatch fails the build. No certificate
is provisioned. CI success alone does not authorize deployment.

The Inno Setup log in the user's temporary directory contains native diagnostics
and timestamped `Protokol version=... stage=...` records. The same applies to
uninstallation. The build records UTC timestamps, process exit codes, timeouts
and Windows launch errors separately in installer-events.jsonl. Never publish
user installation logs without removing paths and other identifying information.
If Windows blocks process creation, no Inno Setup log may exist.

The desktop API requires a per-process token. The browser launcher uses
loopback and origin controls but does not provide OS-user isolation. Automated
Word conversion respects the configured PowerShell policy. If blocked, consult
IT and keep the policy unchanged. Direct Word output remains available.
