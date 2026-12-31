"""Edit the text of a library DOCX while retaining its Word structure."""
from difflib import SequenceMatcher
from hashlib import sha256
from io import BytesIO
import os
import re
import shutil
from zipfile import BadZipFile, ZipFile

from .office_guard import check_office_parts

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from pydantic import BaseModel, Field

from .documents import TemplateError, _apply_text_values, _read_xml, _replace_range

MAX_DOCX = 25 * 1024 * 1024
_PART = re.compile(r"word/(?:document|header[^/]*|footer[^/]*)\.xml")
_TOKEN = re.compile(r"\w+|\s+|[^\w\s]")
_INVALID_TEXT = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]")


def _check_size(data):
    if not 0 < len(data) <= MAX_DOCX:
        raise TemplateError("Файл порожній або перевищує 25 МБ.")


def _paragraphs(archive):
    members = archive.infolist()
    if len(members) > 3000 or sum(item.file_size for item in members) > 80 * 1024 * 1024:
        raise TemplateError("Word-шаблон надто великий після розпакування.")
    names = archive.namelist()
    if len(names) != len(set(names)) or "word/document.xml" not in names:
        raise TemplateError("Некоректна структура Word-шаблону.")
    check_office_parts(archive, TemplateError)
    for name in sorted(names):
        if _PART.fullmatch(name):
            xml = archive.read(name)
            yield name, xml, [p for p in _read_xml(xml, require_marker=False) if p.text.strip()]


def read_template_text(data: bytes) -> dict:
    _check_size(data)
    blocks = []
    try:
        with ZipFile(BytesIO(data)) as archive:
            for name, _, paragraphs in _paragraphs(archive):
                part = "body" if name == "word/document.xml" else "header" if name.startswith("word/header") else "footer"
                for para in paragraphs:
                    blocks.append({"id": len(blocks), "part": part, "text": para.text})
    except (BadZipFile, OSError, RuntimeError) as exc:
        raise TemplateError("Не вдалося прочитати Word-шаблон.") from exc
    return {"revision": sha256(data).hexdigest(), "paragraphs": blocks}


def edit_template_text(data: bytes, changes: dict[int, str]) -> bytes:
    _check_size(data)
    if not changes:
        return data
    if any(_INVALID_TEXT.search(value) for value in changes.values()):
        raise TemplateError("Текст містить символи, які Word не підтримує.")

    updates = {}
    index = 0
    output = BytesIO()
    try:
        with ZipFile(BytesIO(data)) as original, ZipFile(output, "w") as target:
            for name, xml, paragraphs in _paragraphs(original):
                values = {}
                for para in paragraphs:
                    new_text = changes.get(index)
                    index += 1
                    old_text = para.text
                    if new_text is None or new_text == old_text:
                        continue
                    before = list(_TOKEN.finditer(old_text))
                    after = list(_TOKEN.finditer(new_text))
                    matcher = SequenceMatcher(None, [m.group() for m in before], [m.group() for m in after])
                    old_offsets = [m.start() for m in before] + [len(old_text)]
                    new_offsets = [m.start() for m in after] + [len(new_text)]
                    for tag, a, b, c, d in reversed(matcher.get_opcodes()):
                        if tag == "equal":
                            continue
                        start = old_offsets[a]
                        old_span = old_text[start:old_offsets[b]]
                        new_span = new_text[new_offsets[c]:new_offsets[d]]
                        # A single letter may be in a different formatted run
                        # from the rest of its word.
                        for op, left, right, begin, end in reversed(SequenceMatcher(None, old_span, new_span).get_opcodes()):
                            if op != "equal":
                                _replace_range(para, values, start + left, start + right, new_span[begin:end])
                if values:
                    updates[name] = _apply_text_values(xml, paragraphs, values)
            if any(not 0 <= key < index for key in changes):
                raise TemplateError("Абзац не знайдено. Відкрийте шаблон повторно.")
            if not updates:
                return data
            target.comment = original.comment
            for member in original.infolist():
                content = updates.get(member.filename)
                target.writestr(member, original.read(member) if content is None else content)
    except (BadZipFile, OSError, RuntimeError) as exc:
        raise TemplateError("Не вдалося змінити Word-шаблон.") from exc
    result = output.getvalue()
    _check_size(result)
    return result


def replace_template_file(path, data, save_index):
    """Stage both Word files before updating the library index."""
    incoming = path.with_suffix(".edit.tmp")
    previous = path.with_suffix(".previous.tmp")
    needs_recovery = False
    try:
        incoming.write_bytes(data)
        shutil.copyfile(path, previous)
        os.replace(incoming, path)
        try:
            save_index()
        except BaseException:
            needs_recovery = True
            os.replace(previous, path)
            needs_recovery = False
            raise
    finally:
        incoming.unlink(missing_ok=True)
        if not needs_recovery:
            previous.unlink(missing_ok=True)


class TemplateTextUpdate(BaseModel):
    revision: str = Field(pattern=r"^[a-f0-9]{64}$")
    changes: dict[int, str] = Field(default_factory=dict)
    copy_name: str | None = Field(default=None, min_length=1, max_length=250)


def template_content_router(library):
    router = APIRouter()

    def current(template_id, revision=None):
        try:
            data = library.read(template_id)
        except (KeyError, FileNotFoundError) as exc:
            raise HTTPException(404, "Word-шаблон не знайдено.") from exc
        if revision is not None and sha256(data).hexdigest() != revision:
            raise HTTPException(409, "Шаблон уже змінився. Відкрийте його повторно.")
        return data

    @router.get("/{template_id}/content")
    def content(template_id: str):
        try:
            with library.lock:
                return read_template_text(current(template_id))
        except TemplateError as exc:
            raise HTTPException(422, str(exc)) from exc

    @router.patch("/{template_id}/content")
    def update_text(template_id: str, values: TemplateTextUpdate):
        try:
            copy_name = values.copy_name.strip() if values.copy_name is not None else None
            if copy_name == "":
                raise TemplateError("Укажіть назву нового шаблону.")
            with library.lock:
                original = current(template_id, values.revision)
                edited = edit_template_text(original, values.changes)
                return library.save_document(template_id, edited, copy_name=copy_name)
        except TemplateError as exc:
            raise HTTPException(422, str(exc)) from exc
        except OSError as exc:
            raise HTTPException(503, "Не вдалося записати Word-шаблон.") from exc

    @router.put("/{template_id}/content")
    def replace_file(template_id: str, revision: str = Form(...), file: UploadFile = File(...)):
        try:
            filename = file.filename or ""
            if not filename.lower().endswith(".docx"):
                raise TemplateError("Виберіть Word-файл у форматі .docx.")
            data = file.file.read(MAX_DOCX + 1)
            read_template_text(data)
            with library.lock:
                current(template_id, revision)
                return library.save_document(template_id, data, filename=filename)
        except TemplateError as exc:
            raise HTTPException(422, str(exc)) from exc
        except OSError as exc:
            raise HTTPException(503, "Не вдалося записати Word-шаблон.") from exc
        finally:
            file.file.close()

    return router
