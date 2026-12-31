"""Build and exercise the self-contained Windows installer on Windows x64.

Run with the hashed requirements-windows-build.lock installed. No system-wide
Python/Tesseract installation is performed by this script or the installer.
"""
from __future__ import annotations

import argparse
from hashlib import sha256
from importlib import metadata
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request
from zipfile import ZipFile

if __package__:
    from . import release_evidence as evidence
    from .prepare_ocr import CHECKSUMS, prepare_models
else:
    import release_evidence as evidence
    from prepare_ocr import CHECKSUMS, prepare_models

ROOT = Path(__file__).resolve().parents[1]
STAGE = ROOT / "build/windows"
TESSERACT_URL = (
    "https://github.com/tesseract-ocr/tesseract/releases/download/"
    "5.5.6/tesseract-ocr-w64-setup-5.5.6.20261219.exe"
)
# GitHub release digests for the upstream installer and the separately published SPDX inventory.
TESSERACT_SHA256 = "094084a2c183be3b2d834ae5e15a942ebb85695ea164b1364e50d650c931d7e8"
OCR_SPDX_SHA256 = "a6c07334b7b1c1ace36bf34e449d35eb6425d49f344f92d506df080050ed9bc7"
MAX_DOWNLOAD = 100 * 1024 * 1024


def digest(path: Path) -> str:
    with path.open("rb") as stream:
        value = sha256()
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            value.update(block)
        return value.hexdigest()


def download_verified(url: str, path: Path, expected: str) -> None:
    if path.is_file() and digest(path) == expected:
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, suffix=".tmp", delete=False) as stream:
            temporary = Path(stream.name)
            count = 0
            with urllib.request.urlopen(url, timeout=90) as response:
                while data := response.read(1024 * 1024):
                    count += len(data)
                    if count > MAX_DOWNLOAD:
                        raise RuntimeError("Tesseract download exceeds the expected size limit.")
                    stream.write(data)
        if digest(temporary) != expected:
            raise RuntimeError("Tesseract checksum mismatch; downloaded runtime will not be used.")
        os.replace(temporary, path)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def find_tool(name: str, candidates: list[Path]) -> str:
    found = shutil.which(name)
    if found:
        return found
    for candidate in candidates:
        if candidate.is_file():
            return str(candidate)
    raise RuntimeError(f"Build tool {name} is missing. Use the Windows installer GitHub Actions workflow.")


def verify_ocr(root: Path) -> None:
    manifest = root / "doc/sbom.spdx.json"
    if digest(manifest) != OCR_SPDX_SHA256:
        raise RuntimeError("Unexpected upstream Tesseract inventory.")
    files = json.loads(manifest.read_bytes())["files"]
    expected = {f["fileName"]: c["checksumValue"] for f in files for c in f["checksums"]
                if c["algorithm"] == "SHA256" and f["fileName"].lower().endswith(".dll")}
    # INetC is an NSIS download plug-in under $PLUGINSDIR, never a runtime library.
    expected.pop("./INetC.dll", None)
    expected["./tesseract.exe"] = next(c["checksumValue"] for f in files if f["fileName"] == "./tesseract.exe"
                                       for c in f["checksums"] if c["algorithm"] == "SHA256")
    actual = {"./" + p.name: digest(p) for p in [root / "tesseract.exe", *root.glob("*.dll")]}
    if expected != actual:
        raise RuntimeError("Tesseract runtime does not match its SPDX inventory.")


def prepare_tesseract() -> Path:
    seven_zip = find_tool("7z", [Path(os.environ.get("ProgramFiles", "C:/Program Files")) / "7-Zip/7z.exe"])
    archive = STAGE / "downloads/tesseract-installer.exe"
    download_verified(TESSERACT_URL, archive, TESSERACT_SHA256)
    destination = STAGE / "tesseract"
    with tempfile.TemporaryDirectory(prefix="extract-", dir=STAGE) as temporary:
        extracted = Path(temporary)
        subprocess.run([seven_zip, "x", "-y", f"-o{extracted}", str(archive)], check=True)
        if not (extracted / "tesseract.exe").is_file() or not (extracted / "libtesseract-5.dll").is_file():
            raise RuntimeError("Unexpected Tesseract distribution layout.")
        if not (extracted / "doc/LICENSE").is_file():
            raise RuntimeError("Tesseract license is missing from its distribution.")
        verify_ocr(extracted)
        if destination.exists():
            shutil.rmtree(destination)
        destination.mkdir()
        for source in [extracted / "tesseract.exe", *extracted.glob("*.dll")]:
            shutil.copy2(source, destination / source.name)
        shutil.copytree(extracted / "doc", destination / "doc")
    (destination / "distribution.json").write_text(json.dumps({
        "url": TESSERACT_URL, "sha256": TESSERACT_SHA256,
        "files": {p.name: digest(p) for p in destination.glob("*") if p.is_file()},
    }, indent=2), encoding="utf-8")
    return destination


def collect_licenses() -> None:
    destination = STAGE / "licenses"
    if destination.exists():
        shutil.rmtree(destination)
    destination.mkdir(parents=True)
    inventory = []
    for distribution in metadata.distributions():
        name = distribution.metadata.get("Name", "unknown")
        safe_name = re.sub(r"[^A-Za-z0-9_.-]", "_", name)
        directory = destination / safe_name
        directory.mkdir(exist_ok=True)
        # Preserve the installed text instead of serializing email.Message:
        # legacy metadata (e.g. altgraph) can have multiline Description headers
        # that email's serializer rejects as an embedded-header injection.
        package_metadata = distribution.read_text("METADATA") or distribution.read_text("PKG-INFO")
        if package_metadata is None:
            package_metadata = json.dumps(list(distribution.metadata.items()), ensure_ascii=False, indent=2)
        directory.joinpath("METADATA.txt").write_text(package_metadata, encoding="utf-8")
        for entry in distribution.files or []:
            if not any(part.lower().startswith(("license", "licence", "copying", "notice", "copyright")) for part in entry.parts):
                continue
            source = Path(distribution.locate_file(entry))
            if source.is_file():
                relative = Path(*[part for part in entry.parts if part not in ("..", ".")])
                target = directory / relative
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(source, target)
        inventory.append({"name": name, "version": distribution.version})
    python_license = Path(sys.base_prefix) / "LICENSE.txt"
    if not python_license.is_file():
        raise RuntimeError("The Python runtime license could not be found.")
    shutil.copy2(python_license, destination / "PYTHON-LICENSE.txt")
    destination.joinpath("packages.json").write_text(json.dumps(inventory, indent=2), encoding="utf-8")
    # Ship the exact application source along with notices and upstream links.
    subprocess.run(["git", "archive", "--format=zip", f"--output={destination / 'protokol-source.zip'}", "HEAD"],
                   cwd=ROOT, check=True)


def check_bundle(executable: Path, directory: Path, *, window: bool) -> None:
    environment = dict(os.environ)
    for name in ("PYTHONHOME", "PYTHONPATH", "VIRTUAL_ENV", "TESSDATA_PREFIX"):
        environment.pop(name, None)
    # The bundled executable must work without Python, Tesseract, Qt or build
    # tools on PATH. Windows system components remain available.
    windows = Path(os.environ["SystemRoot"])
    environment["PATH"] = str(windows / "System32") + os.pathsep + str(windows)
    environment["PROTOKOL_DATA_DIR"] = str(directory / "data")
    environment["HTTP_PROXY"] = environment["HTTPS_PROXY"] = "http://127.0.0.1:9"
    environment["NO_PROXY"] = "127.0.0.1,localhost"
    subprocess.run([str(executable), "--smoke-test" if window else "--check"],
                   cwd=executable.parent, env=environment, check=True, timeout=240)


def require_clean_install_profile() -> None:
    """Do not overwrite another installation's uninstaller registration."""
    import winreg

    key = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\{A71497EF-82C6-4400-AB15-5CBFE75D8D86}_is1"
    for hive in (winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE):
        for view in (winreg.KEY_WOW64_64KEY, winreg.KEY_WOW64_32KEY):
            try:
                with winreg.OpenKey(hive, key, 0, winreg.KEY_READ | view):
                    pass
            except FileNotFoundError:
                continue
            raise RuntimeError("Protokol is already installed. Test installers on a clean Windows VM or GitHub runner.")


def build(version: str) -> Path:
    require_clean_install_profile()
    revision = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=ROOT, text=True).strip()
    if os.getenv("GITHUB_SHA", revision) != revision:
        raise RuntimeError("Checkout revision mismatch.")
    subprocess.run(["git", "diff", "--exit-code", "--quiet", "HEAD"], check=True, cwd=ROOT)
    if subprocess.check_output(["git", "ls-files", "--others", "--", "assets", "app/static"], cwd=ROOT):
        raise RuntimeError("Untracked payload inputs.")
    lock = ROOT / "requirements-windows-build.lock"
    wheels = evidence.verified_wheels(lock, STAGE / "pip-report.json")
    prepare_models(ROOT / "assets/tessdata", download=False)
    prepare_tesseract()
    collect_licenses()
    subprocess.run([sys.executable, "-m", "PyInstaller", "--noconfirm", "--clean",
                    str(ROOT / "packaging/protokol.spec")], cwd=ROOT, check=True)
    binary = ROOT / "dist/Protokol/Protokol.exe"
    check_bundle(binary, STAGE / "portable-check", window=False)
    check_bundle(binary, STAGE / "portable-check", window=True)
    compiler = find_tool("ISCC", [
        Path(os.environ.get("ProgramFiles(x86)", "C:/Program Files (x86)")) / "Inno Setup 6/ISCC.exe",
        Path(os.environ.get("ProgramFiles", "C:/Program Files")) / "Inno Setup 6/ISCC.exe",
    ])
    output = ROOT / "dist/installer"
    if output.exists() and any(output.iterdir()):
        raise RuntimeError("Use a clean dist/installer folder to avoid stale releases.")
    output.mkdir(parents=True, exist_ok=True)
    payload = evidence.manifest(binary.parent)
    events = STAGE / "installer-events.jsonl"
    events.write_bytes(b"")
    evidence.write_json(output / "payload.json", payload)
    evidence.write_json(output / "windows-inputs.json", wheels)
    evidence.write_json(output / "sbom.cdx.json", evidence.sbom(
        version, revision, platform.python_version(), wheels, TESSERACT_URL, TESSERACT_SHA256, CHECKSUMS, payload))
    shutil.copy2(STAGE / "tesseract/doc/sbom.spdx.json", output / "ocr.spdx.json")
    subprocess.run([compiler, f"/DAppVersion={version}", f"/DSourceDir={binary.parent}",
                    f"/DOutputDir={output}", str(ROOT / "packaging/protokol.iss")], cwd=ROOT, check=True)
    installer = output / f"Protokol-Setup-{version}-win64.exe"
    with tempfile.TemporaryDirectory(prefix="protokol-install-") as temporary:
        installed = Path(temporary) / "Протокол з пробілами"
        evidence.run_logged(events, "install", [str(installer), "/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART", "/SP-",
                        f"/DIR={installed}", f"/LOG={STAGE / 'install.log'}"], timeout=240)
        preserved = STAGE / "installed-check/data/preserve-user-data.txt"
        preserved.parent.mkdir(parents=True, exist_ok=True)
        preserved.write_text("Keep library and numbering on uninstall.", encoding="utf-8")
        large_data = preserved.parent / "retained-protocols.bin"
        large_size = 513 * 1024 * 1024
        with large_data.open("wb") as source:
            source.truncate(large_size)
        upgrade_backups = preserved.parent.with_name("data-backups")
        upgrade_backups.mkdir(exist_ok=True)
        (upgrade_backups / ".automatic-state.json").write_text('{"app_version":"1.8.7"}', encoding="utf-8")
        default_data = Path(os.environ["LOCALAPPDATA"]) / "Protokol/data"
        default_data.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=default_data, prefix="installer-validation-", delete=False) as marker:
            default_marker = Path(marker.name)
        try:
            try:
                evidence.check_registration(installed)
                generated = evidence.check_install(installed, payload)
                evidence.write_json(output / "generated-by-inno.json", generated)
                evidence.run_logged(events, "signatures", [
                    "pwsh.exe", "-NoProfile", "-NonInteractive", "-File",
                    str(ROOT / "scripts/check_windows_signatures.ps1"), "-Installed", str(installed),
                    "-Installer", str(installer), "-Report", str(output / "authenticode.json"),
                    "-Compiler", compiler, "-Extractor", find_tool("7z", [Path(os.environ["ProgramFiles"]) / "7-Zip/7z.exe"]),
                    "-Python", sys.executable], timeout=900)
                signed = json.loads((output / "authenticode.json").read_text(encoding="utf-8-sig"))
                signatures = {r["file"]: r for r in signed}
                for name, item in {**payload, **generated}.items():
                    if name.lower().endswith((".exe", ".dll", ".pyd", ".ocx")):
                        if signatures[name]["sha256"] != item["sha256"]:
                            raise RuntimeError("Missing or inconsistent signature inventory: " + name)
                if signatures["installer"]["sha256"] != digest(installer):
                    raise RuntimeError("Installer changed during verification.")
                check_bundle(installed / "Protokol.exe", STAGE / "installed-check", window=False)
                latest_backup = max(upgrade_backups.glob("backup-*.zip"), key=lambda path: path.stat().st_mtime)
                with ZipFile(latest_backup) as archive:
                    if archive.getinfo("data/retained-protocols.bin").file_size != large_size:
                        raise RuntimeError("The upgrade backup did not include the large existing data file.")
                check_bundle(installed / "Protokol.exe", STAGE / "installed-check", window=True)
            finally:
                evidence.run_logged(events, "uninstall", [
                    str(installed / "unins000.exe"), "/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART",
                    f"/LOG={STAGE / 'uninstall.log'}"], timeout=120)
                deadline = time.monotonic() + 60
                while installed.exists() and time.monotonic() < deadline:
                    time.sleep(0.25)
                if installed.exists():
                    raise RuntimeError("The test installation was not fully removed.")
            require_clean_install_profile()
            if not preserved.is_file() or not default_marker.is_file() or large_data.stat().st_size != large_size:
                raise RuntimeError("Uninstall removed persistent user data.")
        finally:
            default_marker.unlink(missing_ok=True)
    shutil.copy2(events, output / events.name)
    for filename, stage in (("install.log", "setup.done"), ("uninstall.log", "uninstall.done")):
        raw = (STAGE / filename).read_bytes().replace(b"\x00", b"")
        if f"stage={stage} status=success".encode("ascii") not in raw:
            raise RuntimeError(f"Missing completion event in {filename}")
    evidence.finalize(output, installer, {
        "version": version, "installer": installer.name, "commit": revision,
        "python": platform.python_version(), "pyinstaller": metadata.version("pyinstaller"),
        "lock_sha256": digest(lock), "wheel_count": len(wheels), "payload_files": len(payload),
        "payload_bytes": sum(f["size"] for f in payload.values()),
        "signature_counts": {status: sum(r["status"] == status for r in signed)
                             for status in sorted({r["status"] for r in signed})},
        "application_signature": signatures["Protokol.exe"]["status"],
        "installer_signature": signatures["installer"]["status"],
        "tools": {k: {"version": v["version"], "sha256": v["sha256"]} for k, v in signatures.items()
                  if k.startswith("build/")},
        "checks": ["locked Windows wheels", "OCR vendor SPDX", "bundled OCR and Excel",
                   "native window and file download", "silent installation", "per-user registration and cleanup", "installed payload SHA-256",
                   "Authenticode inventory (not a trust approval)", "install and uninstall completion events",
                   "installed startup and automatic backup with more than 512 MiB of existing data",
                   "installed OCR and Excel", "installed native window and download", "uninstall preserves user data"],
    })
    return installer


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--prepare-only", action="store_true", help="Verify and stage the private Tesseract distribution.")
    parser.add_argument("--version", default="1.9.0")
    args = parser.parse_args(argv)
    if os.name != "nt" or platform.machine().lower() not in ("amd64", "x86_64"):
        parser.error("Build on 64-bit Windows; use the Windows installer GitHub Actions workflow.")
    if not re.fullmatch(r"[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}", args.version):
        parser.error("Version must contain three numeric components, e.g. 1.0.0.")
    STAGE.mkdir(parents=True, exist_ok=True)
    if args.prepare_only:
        print(prepare_tesseract())
    else:
        print(build(args.version))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
