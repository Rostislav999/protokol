"""Persistent assignment templates, separate from protocol forms."""
from __future__ import annotations

import json
import os
from datetime import datetime, timezone
from hashlib import sha256
from pathlib import Path
import re
from threading import RLock
from uuid import uuid4
from zipfile import BadZipFile, ZipFile

from .assignments_documents import inspect_assignment_template
from .documents import TemplateError
from .library import ROOT
from .template_editor import replace_template_file

DEPARTMENTS = {
    "vet": "Ветеринарно-санітарна експертиза та іхтіопатологія",
    "bacteriology": "Бактеріологічне відділення",
    "chemistry": "Хіміко-токсикологічне та радіологічне відділення",
}
SCOPES = ("", "family", "first_course", "jam", "ready_second_cereals_potatoes", "ready_second_all")


class TemplateHistoryConflict(TemplateError):
    pass


class AssignmentLibrary:
    def __init__(self, directory: Path):
        self.directory = directory
        directory.mkdir(parents=True, exist_ok=True)
        self.index = directory / "library.json"
        self.seed_record = directory / "seeded.json"
        self.lock = RLock()
        entries = self.all() if self.index.exists() else []
        known = set(json.loads(self.seed_record.read_text(encoding="utf-8"))) if self.seed_record.exists() else set()
        manifest = json.loads((ROOT / "assets/assignments.json").read_text(encoding="utf-8"))
        for sample in manifest:
            if sample["id"] not in known and not any(e["id"] == sample["id"] for e in entries):
                data = (ROOT / "assets/assignments" / sample["asset"]).read_bytes()
                info = inspect_assignment_template(data)
                entry = {**sample, "available_fields": info["available_fields"],
                         "sample_weight": info["sample_weight"]}
                (directory / (entry["id"] + ".docx")).write_bytes(data)
                entries.append(entry)
        # Existing libraries, including user uploads, predate weight defaults.
        # Read their own Word files without replacing names, aliases or forms.
        for entry in entries:
            if "sample_weight" not in entry:
                try:
                    data = (directory / (entry["id"] + ".docx")).read_bytes()
                    entry["sample_weight"] = inspect_assignment_template(data)["sample_weight"]
                except (OSError, TemplateError):
                    entry["sample_weight"] = ""
        self._save(entries)
        self.seed_record.write_text(json.dumps(sorted(known | {s["id"] for s in manifest})), encoding="utf-8")

    def _save(self, entries):
        temp = self.index.with_suffix(".tmp")
        temp.write_text(json.dumps(entries, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(temp, self.index)

    def all(self) -> list[dict]:
        with self.lock:
            return json.loads(self.index.read_text(encoding="utf-8"))

    def get(self, template_id: str) -> dict:
        for entry in self.all():
            if entry["id"] == template_id:
                return entry
        raise KeyError("Шаблон завдання не знайдено.")

    def read(self, template_id: str) -> bytes:
        entry = self.get(template_id)
        return (self.directory / (entry["id"] + ".docx")).read_bytes()

    @staticmethod
    def _document_fields(data: bytes, department: str) -> dict:
        info = inspect_assignment_template(data)
        actual = info["department"]
        if actual and department and actual != department:
            raise TemplateError("Обране відділення не відповідає заголовку Word-шаблону.")
        department = actual or department
        if department not in DEPARTMENTS:
            raise TemplateError("Укажіть відділення або додайте до документа заголовок відділення.")
        if not info["standard"]:
            raise TemplateError("Укажіть конкретний НД у Word-шаблоні, щоб програма могла безпечно підібрати завдання.")
        return {"department": department, "product_name": info["product_name"], "standard": info["standard"],
                "sample_weight": info["sample_weight"], "available_fields": info["available_fields"]}

    def add(self, data: bytes, filename: str, name: str, aliases: list[str], department: str, product_scope: str):
        entry = {"id": uuid4().hex, "name": name.strip() or Path(filename).stem,
                 "filename": Path(filename).name, "aliases": aliases, "product_scope": product_scope,
                 **self._document_fields(data, department)}
        with self.lock:
            entries = self.all()
            path = self.directory / (entry["id"] + ".docx")
            try:
                path.write_bytes(data)
                self._save([*entries, entry])
            except BaseException:
                path.unlink(missing_ok=True)
                raise
        return entry

    def save_document(self, template_id: str, data: bytes, *, copy_name=None, filename=None) -> dict:
        with self.lock:
            entry = self.get(template_id)
            filename = Path(filename or entry["filename"]).name
            if copy_name is not None:
                return self.add(data, filename, copy_name, entry["aliases"], entry["department"], entry["product_scope"])
            updated = {**entry, **self._document_fields(data, entry["department"]), "filename": filename}
            return self._save_revision(entry, updated, data)

    def update(self, template_id: str, values: dict) -> dict:
        with self.lock:
            entry = self.get(template_id)
            return self._save_revision(entry, {**entry, **values}, self.read(template_id))

    @staticmethod
    def revision(entry, data):
        checksum = sha256(data)
        checksum.update(json.dumps(entry, ensure_ascii=False, sort_keys=True).encode("utf-8"))
        return checksum.hexdigest()

    def _version_path(self, template_id, version_id):
        if not re.fullmatch(r"[a-f0-9]{32}", version_id):
            raise KeyError("Версію шаблону не знайдено.")
        return self.directory / "history" / template_id / (version_id + ".zip")

    def _save_revision(self, old, updated, data):
        template_id = old["id"]
        original = self.read(template_id)
        if old == updated and original == data:
            return old
        version = uuid4().hex
        path = self._version_path(template_id, version)
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary = path.with_suffix(".tmp")
        try:
            with ZipFile(temporary, "w") as archive:
                archive.writestr("template.docx", original)
                archive.writestr("version.json", json.dumps({
                    "entry": old, "created_at": datetime.now(timezone.utc).isoformat(timespec="microseconds"),
                }, ensure_ascii=False).encode("utf-8"))
            os.replace(temporary, path)
        finally:
            temporary.unlink(missing_ok=True)
        entries = [updated if entry["id"] == template_id else entry for entry in self.all()]
        if original == data:
            self._save(entries)
        else:
            replace_template_file(self.directory / (template_id + ".docx"), data, lambda: self._save(entries))
        return updated

    def history(self, template_id):
        with self.lock:
            self.get(template_id)
            directory = self.directory / "history" / template_id
            versions = []
            for path in directory.glob("*.zip"):
                try:
                    record, _ = self.version(template_id, path.stem, include_document=False)
                    versions.append({"id": path.stem, "created_at": record["created_at"],
                                     "name": record["entry"]["name"]})
                except (KeyError, TemplateError, TypeError):
                    continue
            return sorted(versions, key=lambda value: value["created_at"], reverse=True)

    def version(self, template_id, version_id, *, include_document=True):
        with self.lock:
            self.get(template_id)
            path = self._version_path(template_id, version_id)
            if not path.is_file():
                raise KeyError("Версію шаблону не знайдено.")
            try:
                with ZipFile(path) as archive:
                    if archive.getinfo("version.json").file_size > 128 * 1024:
                        raise ValueError("Invalid version index")
                    if archive.getinfo("template.docx").file_size > 25 * 1024 * 1024:
                        raise ValueError("Invalid version size")
                    record = json.loads(archive.read("version.json"))
                    if record["entry"]["id"] != template_id:
                        raise ValueError("Invalid version identity")
                    return record, archive.read("template.docx") if include_document else None
            except (BadZipFile, KeyError, OSError, TypeError, ValueError, RuntimeError) as exc:
                raise TemplateError("Не вдалося прочитати попередню версію шаблону.") from exc

    def restore_version(self, template_id, version_id, revision):
        with self.lock:
            entry = self.get(template_id)
            if self.revision(entry, self.read(template_id)) != revision:
                raise TemplateHistoryConflict("Шаблон уже змінився. Відкрийте історію повторно.")
            record, data = self.version(template_id, version_id)
            old_entry = record["entry"]
            fields = {key: old_entry[key] for key in ("name", "aliases", "filename")}
            fields["product_scope"] = old_entry.get("product_scope", "")
            updated = {**entry, **fields, **self._document_fields(data, entry["department"])}
            return self._save_revision(entry, updated, data)

    def delete(self, template_id: str):
        with self.lock:
            entry = self.get(template_id)
            self._save([e for e in self.all() if e["id"] != template_id])
            (self.directory / (entry["id"] + ".docx")).unlink(missing_ok=True)
