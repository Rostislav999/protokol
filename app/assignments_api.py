"""Assignment generation for three departments with durable sample numbers."""
from __future__ import annotations

from datetime import date, datetime
from difflib import unified_diff
from hashlib import sha256
import io
import json
from pathlib import Path
import re
from typing import Literal
from zoneinfo import ZoneInfo
from zipfile import ZipFile, ZIP_DEFLATED

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, ConfigDict, Field, field_validator

from .assignment_library import AssignmentLibrary, DEPARTMENTS, SCOPES, TemplateHistoryConflict
from .assignment_indicators import IndicatorEdits, read_indicators, with_indicator_edits
from .assignment_matching import normalize_standard, rank_assignments
from .assignments_documents import render_assignment
from .documents import TemplateError
from .matching import normalize
from .numbering import NumberingStore, NumberingError
from .settings import SettingsStore, SettingsError
from .printing import PrintError, print_assignments
from .template_editor import read_template_text, template_content_router
from .workbench_store import WorkStore, fingerprint as draft_fingerprint

Scope = Literal["", "family", "first_course", "jam", "ready_second_cereals_potatoes", "ready_second_all"]


def kyiv_today() -> str:
    return datetime.now(ZoneInfo("Europe/Kyiv")).date().isoformat()


class AssignmentMatch(BaseModel):
    product_name: str = Field(max_length=12000)
    standard: str = Field(default="", max_length=12000)


class AssignmentSelection(BaseModel):
    template_id: str = Field(min_length=1, max_length=200)
    sample_weight: str | None = Field(default=None, max_length=2000)
    allow_standard_override: bool = False
    indicator_edits: IndicatorEdits | None = None


class AssignmentItem(BaseModel):
    model_config = ConfigDict(extra="ignore", str_max_length=12000)
    id: str = Field(min_length=1, max_length=200)
    product_name: str
    standard: str
    sample_weight: str = ""
    sample_number: int | None = Field(default=None, ge=1, le=2147483647, strict=True)
    allow_number_reuse: bool = False
    departments: dict[str, AssignmentSelection] = Field(min_length=1, max_length=3)


def valid_issue_date(value: str) -> bool:
    try:
        return date.fromisoformat(value).isoformat() == value
    except (TypeError, ValueError):
        return False


class AssignmentOptions(BaseModel):
    issuer_id: str = Field(default="", max_length=200)
    issue_date: str | None = None

    @field_validator("issue_date")
    @classmethod
    def check_issue_date(cls, value):
        if value is not None and not valid_issue_date(value):
            raise ValueError("Укажіть коректну дату видачі завдання у форматі РРРР-ММ-ДД.")
        return value


class AssignmentGeneration(AssignmentOptions):
    job_id: str = Field(min_length=1, max_length=200)
    confirmed: bool = False
    start_number: int | None = Field(default=None, ge=1, le=2147483647, strict=True)
    items: list[AssignmentItem] = Field(min_length=1, max_length=100)


class AssignmentPreview(AssignmentOptions):
    item: AssignmentItem
    department: str


class TemplateRollback(BaseModel):
    revision: str = Field(pattern=r"^[a-f0-9]{64}$")


class AssignmentPrint(BaseModel):
    generation: AssignmentGeneration
    printer: str = Field(min_length=1, max_length=1024)
    copies: Literal[2] = 2
    duplex: Literal['simplex', 'long_edge', 'short_edge'] = 'simplex'
    confirmed: bool = False

    @field_validator('printer')
    @classmethod
    def printable_printer(cls, value):
        if not value.strip() or any(ord(char) < 32 for char in value):
            raise ValueError('Виберіть принтер зі списку.')
        return value


class NumberSetting(BaseModel):
    next_number: int = Field(ge=1, le=2147483647, strict=True)


class NumberPreview(BaseModel):
    sample_ids: list[str] = Field(default_factory=list, max_length=100)
    requested_numbers: dict[str, int] = Field(default_factory=dict, max_length=100)

    @field_validator('requested_numbers', mode='before')
    @classmethod
    def strict_numbers(cls, values):
        if not isinstance(values, dict) or any(type(v) is not int or not 1 <= v <= 2147483647 for v in values.values()):
            raise ValueError('Номери зразків мають бути додатними цілими числами.')
        return values


def generation_fingerprint(values):
    # Retain the fingerprint of previously issued jobs when new fields are unused.
    data = values.model_dump()
    if data["issue_date"] is None:
        del data["issue_date"]
    for item in data['items']:
        if item.get('sample_number') is None:
            item.pop('sample_number', None)
        if not item.get('allow_number_reuse'):
            item.pop('allow_number_reuse', None)
        for selection in item["departments"].values():
            if not (selection["indicator_edits"] or {}).get("changes"):
                selection.pop("indicator_edits")
    return sha256(json.dumps(data, ensure_ascii=False, sort_keys=True).encode()).hexdigest()


class AssignmentUpdate(BaseModel):
    name: str = Field(min_length=1, max_length=300)
    aliases: list[str] = Field(default_factory=list, max_length=100)
    product_scope: Scope | None = None


def _aliases(value):
    if not isinstance(value, list) or len(value) > 100 or any(not isinstance(v, str) or len(v) > 300 for v in value):
        raise ValueError("Ключові назви мають бути списком коротких рядків.")
    return list(dict.fromkeys(v.strip() for v in value if v.strip()))


def _queue_status(draft, outputs, templates, next_number):
    items = draft.get("items")
    items = items if isinstance(items, list) else []
    active = [item for item in items if isinstance(item, dict) and not item.get("skipped")]
    missing = 0
    needs_data = not bool(next_number or draft.get("initialNumber")) and any(not item.get("sample_number") for item in active)
    if "issueDate" in draft and not valid_issue_date(draft["issueDate"]):
        needs_data = True
    for item in active:
        needs_data |= not str(item.get("product_name") or "").strip() or not str(item.get("standard") or "").strip()
        departments = item.get("departments")
        departments = departments if isinstance(departments, dict) else {}
        chosen = [(dept, value.get("template_id")) for dept, value in departments.items()
                  if isinstance(value, dict) and value.get("enabled")]
        missing += sum(not isinstance(template_id, str) or templates.get(template_id) != dept
                       for dept, template_id in chosen) if chosen else 1
    if outputs and draft_fingerprint(draft) in outputs:
        status = "issued"
    elif not active:
        status = "skipped" if items else "review"
    elif missing:
        status = "templates"
    elif needs_data:
        status = "review"
    else:
        status = "updated" if outputs else "ready"
    return {"status": status, "samples": len(items), "active": len(active), "missing_templates": missing}


def assignments_router(directory: Path, settings: SettingsStore | None = None) -> APIRouter:
    router = APIRouter(prefix="/api/assignments", tags=["assignments"])
    library = AssignmentLibrary(directory / "assignment_templates")
    numbering = NumberingStore(directory / "numbering.sqlite3")
    settings = settings or SettingsStore(directory)
    router.include_router(template_content_router(library), prefix="/templates")

    def select_template(department, selection):
        if department not in DEPARTMENTS:
            raise HTTPException(422, "Невідоме відділення.")
        try:
            template = library.get(selection.template_id)
        except KeyError as exc:
            raise HTTPException(422, str(exc)) from exc
        if template["department"] != department:
            raise HTTPException(422, "Шаблон належить іншому відділенню.")
        return template

    def render_selected(item, template, selection, number, issue_date, issuer):
        weight = (selection.sample_weight.strip() if selection.sample_weight is not None
                  else item.sample_weight.strip() or template.get("sample_weight", "").strip())
        fields = {"product_name": item.product_name, "sample_number": number, "sample_weight": weight,
                  "standard": template["standard"], "issue_date": issue_date}
        if issuer:
            fields.update(issuer_name=issuer["name"], issuer_position=issuer["position"])
        raw = with_indicator_edits(library.read(template["id"]), selection.indicator_edits)
        return render_assignment(raw, fields), weight

    @router.get("/templates")
    def templates():
        return {"templates": library.all(), "departments": [{"id": key, "name": label} for key, label in DEPARTMENTS.items()], "today": kyiv_today()}

    @router.get("/queue")
    def queue():
        templates = {entry["id"]: entry["department"] for entry in library.all()}
        next_number = numbering.status()["next_number"]
        return {"acts": [
            {key: row[key] for key in ("id", "title", "updated_at")} |
            _queue_status(row["data"], row["outputs"], templates, next_number)
            for row in WorkStore(directory).assignment_queue()
        ]}

    @router.post("/templates")
    async def add_template(file: UploadFile = File(...), name: str = Form(""), aliases: str = Form("[]"),
                           department: str = Form(""), product_scope: str = Form("")):
        filename = file.filename or ""
        if not filename.lower().endswith(".docx") or len(name) > 300 or product_scope not in SCOPES:
            raise HTTPException(422, "Перевірте формат .docx, назву й область застосування шаблону.")
        try:
            try:
                data = await file.read(25 * 1024 * 1024 + 1)
            finally:
                await file.close()
            if not data or len(data) > 25 * 1024 * 1024:
                raise ValueError("Файл порожній або перевищує 25 МБ.")
            return library.add(data, filename, name, _aliases(json.loads(aliases)), department, product_scope)
        except (ValueError, TemplateError) as exc:
            raise HTTPException(422, str(exc)) from exc

    @router.patch("/templates/{template_id}")
    def edit_template(template_id: str, values: AssignmentUpdate):
        try:
            fields = values.model_dump(exclude_none=True)
            if not fields["name"].strip():
                raise ValueError("Укажіть назву шаблону.")
            fields["aliases"] = _aliases(fields["aliases"])
            return library.update(template_id, fields)
        except KeyError as exc:
            raise HTTPException(404, str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc

    @router.delete("/templates/{template_id}")
    def delete_template(template_id: str):
        try:
            library.delete(template_id)
            return {"deleted": True}
        except KeyError as exc:
            raise HTTPException(404, str(exc)) from exc

    @router.get("/templates/{template_id}/download")
    def download_template(template_id: str):
        try:
            entry = library.get(template_id)
            return FileResponse(library.directory / (entry["id"] + ".docx"), filename=entry["filename"],
                                media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document")
        except KeyError as exc:
            raise HTTPException(404, str(exc)) from exc

    @router.get("/templates/{template_id}/history")
    def template_history(template_id: str):
        try:
            return {"versions": library.history(template_id)}
        except KeyError as exc:
            raise HTTPException(404, str(exc)) from exc

    @router.get("/templates/{template_id}/history/{version_id}")
    def template_version(template_id: str, version_id: str):
        def lines(entry, raw):
            header = [entry["name"], entry["filename"], ", ".join(entry["aliases"]), entry.get("product_scope", "")]
            parts = {"body": "Текст", "header": "Верхній колонтитул", "footer": "Нижній колонтитул"}
            return header + [f'{parts[row["part"]]} · {row["text"]}' for row in read_template_text(raw)["paragraphs"]]
        try:
            record, before = library.version(template_id, version_id)
            entry, after = library.get(template_id), library.read(template_id)
            diff = unified_diff(lines(record["entry"], before), lines(entry, after),
                                fromfile="Попередня версія", tofile="Поточна версія", n=1, lineterm="")
            return {"revision": library.revision(entry, after), "diff": "\n".join(diff)[:50000]}
        except (KeyError, FileNotFoundError) as exc:
            raise HTTPException(404, str(exc)) from exc
        except TemplateError as exc:
            raise HTTPException(422, str(exc)) from exc

    @router.post("/templates/{template_id}/history/{version_id}/restore")
    def restore_template(template_id: str, version_id: str, values: TemplateRollback):
        try:
            return library.restore_version(template_id, version_id, values.revision)
        except KeyError as exc:
            raise HTTPException(404, str(exc)) from exc
        except TemplateHistoryConflict as exc:
            raise HTTPException(409, str(exc)) from exc
        except TemplateError as exc:
            raise HTTPException(422, str(exc)) from exc
        except OSError as exc:
            raise HTTPException(503, "Не вдалося відновити Word-шаблон.") from exc

    @router.post("/match")
    def match(values: AssignmentMatch):
        templates = library.all()
        matches = rank_assignments(values.product_name, values.standard, templates)
        previous = numbering.assignment_choices(normalize(values.product_name), normalize_standard(values.standard))
        matches["remembered"] = {template["department"]: template["id"] for template in templates
                                 if previous.get(template["department"]) == template["id"]}
        return matches

    @router.get("/templates/{template_id}/indicators")
    def indicators(template_id: str):
        try:
            return read_indicators(library.read(template_id))
        except (KeyError, FileNotFoundError) as exc:
            raise HTTPException(404, "Word-шаблон не знайдено.") from exc
        except TemplateError as exc:
            raise HTTPException(422, str(exc)) from exc

    @router.post("/preview")
    def preview(values: AssignmentPreview):
        selection = values.item.departments.get(values.department)
        if selection is None:
            raise HTTPException(422, "Оберіть шаблон завдання для перегляду.")
        template = select_template(values.department, selection)
        try:
            issuer = settings.issuer(values.issuer_id) if values.issuer_id else None
            number = str(values.item.sample_number) if values.item.sample_number is not None else ""
            data, _ = render_selected(values.item, template, selection, number, values.issue_date or kyiv_today(), issuer)
        except (SettingsError, TemplateError, FileNotFoundError) as exc:
            raise HTTPException(422, str(exc)) from exc
        return Response(data, media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                        headers={"Cache-Control": "no-store"})

    @router.get("/numbering")
    def number_status():
        return numbering.status()

    @router.post("/numbering/preview")
    def number_preview(values: NumberPreview):
        try:
            return {**numbering.status(), "numbers": numbering.get_sample_numbers(values.sample_ids),
                    'conflicts': numbering.requested_conflicts(values.sample_ids, values.requested_numbers)}
        except NumberingError as exc:
            raise HTTPException(422, str(exc)) from exc

    @router.post("/numbering")
    def number_setting(values: NumberSetting):
        try:
            return numbering.set_next_number(values.next_number)
        except NumberingError as exc:
            raise HTTPException(422, str(exc)) from exc

    def archive_response(archive: bytes, numbers: list[str]) -> Response:
        # A repeat download keeps the original issue date, including tomorrow.
        with ZipFile(io.BytesIO(archive)) as bundle:
            issued = json.loads(bundle.read("НУМЕРАЦІЯ.json"))["issue_date"]
        return Response(archive, media_type="application/zip", headers={
            "Content-Disposition": 'attachment; filename="assignments.zip"',
            "X-Next-Sample-Number": str(numbering.status()["next_number"]), "X-Assignment-Date": issued,
            "X-Sample-Numbers": json.dumps(numbers)})

    @router.post("/print")
    def print_generated_assignments(values: AssignmentPrint):
        if not values.confirmed or not values.generation.confirmed:
            raise HTTPException(422, "Підтвердьте перевірку завдань та друк двох примірників кожного документа.")
        generation = values.generation
        fingerprint = generation_fingerprint(generation)
        try:
            cached = numbering.get_cached(generation.job_id, [item.id for item in generation.items], payload_hash=fingerprint)
            if cached is None:
                raise NumberingError("Спочатку створіть та перевірте завдання. Друк не присвоює нових номерів.")
            return print_assignments(cached[0], copies=values.copies, printer=values.printer, duplex=values.duplex)
        except (NumberingError, PrintError) as exc:
            raise HTTPException(422, str(exc)) from exc

    @router.post("/generate")
    def generate(values: AssignmentGeneration):
        if not values.confirmed:
            raise HTTPException(422, "Підтвердьте перевірку зразків, відділень, НД та шаблонів завдань.")
        if len({item.id for item in values.items}) != len(values.items):
            raise HTTPException(422, "Кожна позиція повинна мати окремий ідентифікатор зразка.")
        fingerprint = generation_fingerprint(values)
        try:
            cached = numbering.get_cached(values.job_id, [item.id for item in values.items], payload_hash=fingerprint)
        except NumberingError as exc:
            raise HTTPException(422, str(exc)) from exc
        if cached is not None:
            return archive_response(*cached)
        try:
            issuer = settings.issuer(values.issuer_id) if values.issuer_id else None
        except SettingsError as exc:
            raise HTTPException(422, str(exc)) from exc
        selected = []
        choices = []
        for index, item in enumerate(values.items, 1):
            if not item.product_name.strip() or not item.standard.strip():
                raise HTTPException(422, f"Позиція {index}: укажіть назву зразка та НД з акта.")
            candidates = rank_assignments(item.product_name, item.standard, library.all())
            for department, selection in item.departments.items():
                template = select_template(department, selection)
                exact_ids = {c["id"] for c in candidates["departments"][department]}
                if template["id"] not in exact_ids:
                    if not selection.allow_standard_override:
                        raise HTTPException(422, f"Позиція {index}: шаблон не знайдено автоматично. Підтвердьте ручний вибір шаблону; у завданні залишаться його НД та методи.")
                selected.append((index - 1, department, template, selection))
                choices.append((normalize(item.product_name), normalize_standard(item.standard), department, template["id"]))
        issue_date = values.issue_date or kyiv_today()

        def builder(numbers: list[str]) -> bytes:
            output = io.BytesIO()
            summary = [f"Дата видачі завдань: {issue_date} (Europe/Kyiv).", "Один номер зразка використовується для всіх його відділень.",
                       "Показники та методи взято з обраних шаблонів з урахуванням правок окремих завдань.", ""]
            if issuer:
                summary.insert(2, "Сформулював та видав завдання: " + " ".join(value for value in
                               (issuer["position"], issuer["name"]) if value))
            with ZipFile(output, "w", ZIP_DEFLATED) as bundle:
                for item_index, department, template, selection in selected:
                    item = values.items[item_index]
                    data, weight = render_selected(item, template, selection, numbers[item_index], issue_date, issuer)
                    safe_name = re.sub(r"[^\w .-]", "_", item.product_name, flags=re.U)[:80].strip('. ')
                    department_name = {"vet": "Ветсан", "bacteriology": "Бактеріологія", "chemistry": "Хімтокс"}[department]
                    filename = f"{numbers[item_index]} {department_name} {safe_name}.docx"
                    bundle.writestr(filename, data)
                    summary.extend([filename, "НД з акта: " + item.standard, "НД завдання: " + template["standard"],
                                    "Вибір шаблону: " + ("ручний, підтверджений" if selection.allow_standard_override else "за рекомендацією"),
                                    "Вага: " + (weight or "[НЕ ЗАПОВНЕНО]"), ""])
                bundle.writestr("ПЕРЕВІРИТИ.txt", "\n".join(summary))
                bundle.writestr("НУМЕРАЦІЯ.json", json.dumps({"issue_date": issue_date, "issuer": issuer, "samples": [
                    {"id": item.id, "number": number, "product_name": item.product_name}
                    for item, number in zip(values.items, numbers)]}, ensure_ascii=False, indent=2))
            return output.getvalue()

        try:
            archive, numbers = numbering.generate_with_numbers(values.job_id, [item.id for item in values.items],
                                                             values.start_number, builder, payload_hash=fingerprint,
                                                             requested_numbers={item.id: item.sample_number for item in values.items if item.sample_number is not None},
                                                             allow_reuse={item.id for item in values.items if item.allow_number_reuse},
                                                             choices=choices)
        except (NumberingError, TemplateError, ValueError, FileNotFoundError) as exc:
            raise HTTPException(422, str(exc)) from exc
        return archive_response(archive, numbers)

    return router
