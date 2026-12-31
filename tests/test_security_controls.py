from io import BytesIO
from zipfile import ZipFile
import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app import backups, word_tools
from app.main import create_app
from app.office_guard import check_office_parts
from app.protocol_excel import xml


@pytest.fixture
def api(tmp_path):
    app = create_app(tmp_path / "data")
    with TestClient(app, base_url="http://127.0.0.1:8900") as client:
        yield client


@pytest.mark.parametrize("headers", [
    {"host": "outside.invalid:8900"}, {"origin": "null"},
    {"origin": "http://127.0.0.1:8901"}, {"sec-fetch-site": "cross-site"},
    {"host": "localhost:80"}, {"origin": "https://example.org"},
])
def test_loopback_boundary(api, headers):
    assert api.get("/api/health", headers=headers).status_code == 403
    assert api.post("/api/excel/from-act", headers=headers).status_code == 403


def test_desktop_instance_token_and_limits(api):
    api.app.state.desktop_token = b"synthetic"
    path = "/api/health"
    assert api.get(path).status_code == 403
    assert api.get(path, headers={"X-Protokol-Session": "another"}).status_code == 403
    api.headers.update({"X-Protokol-Session": "synthetic", "Origin": "http://127.0.0.1:8900"})
    result = api.get(path)
    assert result.status_code == 200 and result.headers["cache-control"] == "no-store"
    assert "synthetic" not in result.text
    assert api.post(path, headers={"content-length": str(170 * 1024**2)}).status_code == 413
    assert api.post(path, headers={"transfer-encoding": "chunked"}).status_code == 411


@pytest.mark.parametrize("part,data", [
    ("word/vbaProject.bin", b"dummy"),
    ("word/embeddings/oleObject1.bin", b"unknown"),
    ("word/_rels/document.xml.rels", b'<Relationships><Relationship TargetMode="External" Type="image" Target="https://example.invalid"/></Relationships>'),
    ("word/header1.xml", b"<w><instrText>INCLUDE</instrText><instrText>TEXT</instrText></w>"),
    ("word/settings.xml", "<!DOCTYPE doc><doc/>".encode("utf-16")),
])
def test_active_office_content_blocked_before_editor(part, data, monkeypatch):
    stream = BytesIO()
    with ZipFile(stream, "w") as archive:
        archive.writestr("[Content_Types].xml", "<Types/>")
        archive.writestr("word/document.xml", "<doc/>")
        archive.writestr(part, data)
    monkeypatch.setattr(word_tools, "office_status", lambda: pytest.fail("editor inspection reached"))
    with pytest.raises(word_tools.OfficeError):
        word_tools.process_documents([("input.docx", stream.getvalue())])


def test_existing_bundled_templates_pass_active_content_policy():
    files = list((Path(__file__).parents[1] / "assets").rglob("*.docx"))
    assert len(files) >= 22
    for source in files:
        with ZipFile(source) as z:
            check_office_parts(z)


def test_dtd_and_windows_reserved_paths():
    with pytest.raises(ValueError):
        xml("<!DOCTYPE data><data/>".encode("utf-16"))
    for path in ("logs/CONOUT$.txt", "templates/LPT².docx", "CON .html", "COM¹"):
        with pytest.raises(backups.BackupError):
            backups._relative(path)


def test_word_obeys_machine_policy(monkeypatch):
    source = next((Path(__file__).parents[1] / "assets").rglob("*.docx"))
    monkeypatch.setattr(word_tools, "office_status", lambda: {"available": True, "engine": "word"})
    monkeypatch.setattr(word_tools, "_powershell", lambda: "powershell.exe")
    def check(command, **kwargs):
        assert "-ExecutionPolicy" not in command and "Bypass" not in command
        assert "-File" in command and not kwargs.get("shell")
        settings = Path(command[command.index("-SettingsPath") + 1])
        assert len(json.loads(settings.read_text())["documents"]) == 1
        raise PermissionError("policy")
    from app import progress
    monkeypatch.setattr(progress, "office_process", check)
    with pytest.raises(word_tools.OfficeError):
        word_tools.process_documents([("input.docx", source.read_bytes())])


def test_build_inventory_catches_mismatch_and_retains_error_code(tmp_path):
    import subprocess
    import sys
    from scripts import release_evidence as evidence
    target = tmp_path / "installed"
    target.mkdir()
    binary = target / "app.exe"
    binary.write_bytes(b"synthetic")
    inventory = evidence.manifest(target)
    (target / "unins000.dat").write_bytes(b"uninstall")
    assert "unins000.dat" in evidence.check_install(target, inventory)
    binary.write_bytes(b"changed")
    with pytest.raises(RuntimeError):
        evidence.check_install(target, inventory)
    log = tmp_path / "events.jsonl"
    with pytest.raises(subprocess.CalledProcessError):
        evidence.run_logged(log, "test", [sys.executable, "-c", "raise SystemExit(5)"], timeout=20)
    assert json.loads(log.read_text().splitlines()[-1])["code"] == 5


def test_locked_wheel_requires_exact_project_and_digest(tmp_path):
    from scripts import release_evidence as evidence
    lock, report = tmp_path / "lock", tmp_path / "pip.json"
    sha = "a" * 64
    lock.write_text("sample==1 --hash=sha256:" + sha)
    item = {"metadata": {"name": "sample", "version": "1"},
            "download_info": {"url": "https://files.pythonhosted.org/pkg/sample.whl",
                              "archive_info": {"hashes": {"sha256": sha}}}}
    evidence.write_json(report, {"install": [item]})
    assert evidence.verified_wheels(lock, report, installed=False)[0]["sha256"] == sha
    item["download_info"]["archive_info"]["hashes"]["sha256"] = "b" * 64
    evidence.write_json(report, {"install": [item]})
    with pytest.raises(RuntimeError):
        evidence.verified_wheels(lock, report, installed=False)
