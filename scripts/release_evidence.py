"""Windows build evidence: locked inputs, actual payload, and installation checks."""
from __future__ import annotations

from datetime import datetime, timezone
from hashlib import file_digest
from importlib import metadata
import json
import os
from pathlib import Path
import re
import subprocess
import time
from urllib.parse import urlsplit


def digest(path):
    with path.open("rb") as stream:
        return file_digest(stream, "sha256").hexdigest()


def write_json(path, value):
    path.write_text(json.dumps(value, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def normalize(name):
    return re.sub("[-_.]+", "-", name).lower()


def verified_wheels(lock, report, *, installed=True):
    blocks = re.split(r"(?m)^(?=[a-z0-9-]+==)", lock.read_text(encoding="utf-8"))[1:]
    pins = {b.split()[0]: b for b in blocks if "sys_platform == 'darwin'" not in b}
    wheels = []
    for item in json.loads(report.read_bytes())["install"]:
        info = item["download_info"]
        name, version = normalize(item["metadata"]["name"]), item["metadata"]["version"]
        pin = name + "==" + version
        url = urlsplit(info["url"])
        sha = info["archive_info"]["hashes"]["sha256"]
        if (url.scheme != "https" or url.netloc != "files.pythonhosted.org" or not url.path.endswith(".whl")
                or not re.fullmatch("[0-9a-f]{64}", sha) or "--hash=sha256:" + sha not in pins.pop(pin, "")
                or item.get("is_yanked") or (installed and metadata.version(name) != version)):
            raise RuntimeError("Unverified wheel: " + pin)
        wheels.append({"name": name, "version": version, "sha256": sha, "url": url._replace(query="", fragment="").geturl()})
    if pins or not wheels:
        raise RuntimeError("Missing locked Windows wheels: " + ", ".join(sorted(pins)))
    return sorted(wheels, key=lambda row: row["name"])


def manifest(folder):
    files = {}
    for path in sorted(folder.rglob("*")):
        if path.is_symlink() or path.is_junction():
            raise RuntimeError("Links are not allowed in the installer payload")
        if path.is_file():
            files[path.relative_to(folder).as_posix()] = {"size": path.stat().st_size, "sha256": digest(path)}
    return files


def check_install(folder, expected):
    actual = manifest(folder)
    generated = {}
    for name in list(actual):
        if re.fullmatch(r"unins\d{3}\.(?:dat|exe|msg)", name, re.I):
            generated[name] = actual.pop(name)
    if not expected or actual != expected:
        raise RuntimeError("Installed files differ from the inventoried payload: " +
                           str([k for k in set(expected) | set(actual) if actual.get(k) != expected.get(k)][:5]))
    return generated


def run_logged(events, stage, command, timeout):
    def log(**details):
        with events.open("a", encoding="utf-8") as stream:
            stream.write(json.dumps({"utc": datetime.now(timezone.utc).isoformat(), "stage": stage, **details}) + "\n")
    start = time.monotonic()
    log(event="begin")
    try:
        result = subprocess.run(command, timeout=timeout, check=True)
    except (subprocess.TimeoutExpired, subprocess.CalledProcessError, OSError) as error:
        log(event="error", error=type(error).__name__, code=getattr(error, "returncode", None),
            winerror=getattr(error, "winerror", None), errno=getattr(error, "errno", None),
            elapsed=round(time.monotonic() - start, 3))
        raise
    log(event="end", code=result.returncode, elapsed=round(time.monotonic() - start, 3))


def sbom(version, revision, python, wheels, ocr_url, ocr_hash, models, files):
    """Separate build inputs from files observed in the PyInstaller payload."""
    components = []
    def component(kind, name, version, group, sha=None, **fields):
        obj = {"type": kind, "name": name, "bom-ref": group + ":" + name,
               "properties": [{"name": "protokol:inventory", "value": group}], **fields}
        if version:
            obj["version"] = version
        if sha:
            obj["hashes"] = [{"alg": "SHA-256", "content": sha}]
        components.append(obj)

    def source(url):
        return [{"type": "distribution", "url": url}]
    for item in wheels:
        component("library", item["name"], item["version"], "windows-build-wheel", item["sha256"],
                  purl=f"pkg:pypi/{item['name']}@{item['version']}", externalReferences=source(item["url"]))
    component("application", "CPython", python, "runtime")
    component("application", "Tesseract", "5.5.6.20261219", "ocr-distribution", ocr_hash,
              externalReferences=source(ocr_url))
    for language, value in models.items():
        component("file", language + ".traineddata", None, "ocr-model", value)
    for name, data in files.items():
        component("file", name, None, "payload", data["sha256"])
    return {"bomFormat": "CycloneDX", "specVersion": "1.6", "version": 1,
            "metadata": {"component": {"type": "application", "name": "Protokol", "version": version,
                                       "properties": [{"name": "protokol:commit", "value": revision}]}},
            "components": components}


def finalize(output, installer, verification):
    checksum = digest(installer)
    verification["sha256"] = checksum
    write_json(output / "windows-validation.json", verification)
    items = [installer] + sorted(p for p in output.iterdir()
                                 if p != installer and p.name != "SHA256SUMS.txt" and p.is_file())
    lines = [f"{digest(p)}  {p.name}\n" for p in items]
    (output / "SHA256SUMS.txt").write_text("".join(lines), encoding="utf-8")
    if os.environ.get("GITHUB_ACTIONS") == "true":
        print("::notice title=Windows validation::" + json.dumps(verification).replace("%", "%25"))
        for line in lines:
            print("::notice title=SHA256::" + line.strip())
    if os.environ.get("GITHUB_OUTPUT"):
        with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as stream:
            stream.write(f"installer_sha256={checksum}\n")
            stream.write(f"signatures={verification['application_signature']}-{verification['installer_signature']}\n")
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as stream:
            stream.write("### Windows build verification\n\n```json\n" + json.dumps(verification, indent=2) +
                         "\n```\n\n```\n" + "".join(lines) + "```\n")


def check_registration(installed):
    """Verify per-user Add/Remove Programs registration on a clean runner."""
    import winreg

    key = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\{A71497EF-82C6-4400-AB15-5CBFE75D8D86}_is1"
    found = False
    for hive in (winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE):
        for view in (winreg.KEY_WOW64_64KEY, winreg.KEY_WOW64_32KEY):
            try:
                with winreg.OpenKey(hive, key, 0, winreg.KEY_READ | view) as handle:
                    location = winreg.QueryValueEx(handle, "InstallLocation")[0]
            except FileNotFoundError:
                continue
            if hive == winreg.HKEY_LOCAL_MACHINE or Path(location) != installed:
                raise RuntimeError("Unexpected registration scope or path.")
            found = True
    if not found:
        raise RuntimeError("No per-user installation registration.")
