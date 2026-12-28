from datetime import datetime, timezone
import io
from pathlib import Path
import re
from zipfile import ZipFile

from fastapi.testclient import TestClient
import pytest

from app.main import create_app
from app.assignments_documents import inspect_assignment_template
import app.assignments_api as assignment_api


@pytest.fixture
def client(tmp_path):
    with TestClient(create_app(tmp_path)) as c:
        yield c


def request_data(client, job_id="generation-one", start_number=1397):
    templates = client.get("/api/assignments/templates").json()["templates"]
    filenames = {"vet": "все.docx", "bacteriology": "бак.docx", "chemistry": "хім токс.docx"}
    selected = {d: {"template_id": next(t["id"] for t in templates if t["filename"] == name),
                    "sample_weight": "1,575 кг (3 шт.)"} for d, name in filenames.items()}
    return {"job_id": job_id, "confirmed": True, "start_number": start_number,
            "items": [{"id": "sample-one", "product_name": "Свинина тушкована", "standard": "ДСТУ 4450:2005", "departments": selected}]}


def test_add_samples_before_and_after_issued_range(client):
    import json
    from copy import deepcopy
    payload = request_data(client, 'initial-range', 1418)
    sample = deepcopy(payload['items'][0])
    sample['departments'] = {'vet': sample['departments']['vet']}
    payload['items'] = [{**sample, 'id': f'sample-{number}'} for number in range(1418, 1433)]
    first = client.post('/api/assignments/generate', json=payload)
    assert first.status_code == 200, first.text
    assert json.loads(first.headers['X-Sample-Numbers']) == list(map(str, range(1418, 1433)))
    expanded = {**payload, 'job_id': 'expanded-range', 'start_number': 1433,
                'items': [{**sample, 'id': 'before', 'sample_number': 1417}, *payload['items'],
                          {**sample, 'id': 'after', 'sample_number': 1433}]}
    result = client.post('/api/assignments/generate', json=expanded)
    assert result.status_code == 200, result.text
    assert json.loads(result.headers['X-Sample-Numbers']) == list(map(str, range(1417, 1434)))
    assert result.headers['X-Next-Sample-Number'] == '1434'
    assert client.post('/api/assignments/generate', json=expanded).content == result.content


def test_preview_reports_used_manual_numbers_and_rejects_invalid_requests(client):
    assert client.post('/api/assignments/generate', json=request_data(client)).status_code == 200
    result = client.post('/api/assignments/numbering/preview',
                         json={'sample_ids': ['new'], 'requested_numbers': {'new': 1397}})
    assert result.status_code == 200 and result.json()['conflicts'] == {'new': 1397}
    for value in (True, 0, -1, 1.5, '1417', 2147483648):
        assert client.post('/api/assignments/numbering/preview',
                           json={'sample_ids': ['new'], 'requested_numbers': {'new': value}}).status_code == 422
    assert client.post('/api/assignments/numbering/preview',
                       json={'sample_ids': ['new'], 'requested_numbers': {'outside': 1417}}).status_code == 422
    assert client.get('/api/assignments/numbering').json()['next_number'] == 1398


def test_legacy_generations_keep_their_fingerprint_when_manual_numbers_are_unused(client):
    from hashlib import sha256
    import json
    values = assignment_api.AssignmentGeneration.model_validate(request_data(client))
    old = values.model_dump()
    old.pop('issue_date')
    for item in old['items']:
        item.pop('sample_number')
        item.pop('allow_number_reuse')
        for selection in item['departments'].values():
            selection.pop('indicator_edits')
    expected = sha256(json.dumps(old, ensure_ascii=False, sort_keys=True).encode()).hexdigest()
    assert assignment_api.generation_fingerprint(values) == expected


def test_all_sixty_templates_departments_and_readonly_metadata(client):
    result = client.get("/api/assignments/templates").json()
    assert len(result["templates"]) == 60
    assert {d["id"] for d in result["departments"]} == {"vet", "bacteriology", "chemistry"}
    assert all(t["standard"] for t in result["templates"])
    assert client.get("/api/assignments/numbering").json() == {"next_number": None}


def test_per_assignment_edits_preview_and_remembered_choice_share_generation(client, monkeypatch):
    from app.template_editor import read_template_text

    monkeypatch.setattr(assignment_api, "kyiv_today", lambda: "2026-11-30")
    payload = request_data(client)
    item = payload["items"][0]
    selection = item["departments"]["vet"]
    item["departments"] = {"vet": selection}
    template_id = selection["template_id"]
    url = f"/api/assignments/templates/{template_id}"
    original = client.get(url + "/download").content
    indicators = client.get(url + "/indicators").json()
    paragraph = indicators["paragraphs"][0]["id"]
    selection["indicator_edits"] = {"revision": indicators["revision"], "changes": {str(paragraph): "Уточнений показник"}}
    match_values = {key: item[key] for key in ("product_name", "standard")}

    preview = client.post("/api/assignments/preview", json={"item": {**item, "sample_number": 1397}, "department": "vet"})
    assert preview.status_code == 200, preview.text
    assert client.get("/api/assignments/numbering").json()["next_number"] is None
    assert client.post("/api/assignments/match", json=match_values).json()["remembered"] == {}
    assert any(p["text"] == "Уточнений показник" for p in read_template_text(preview.content)["paragraphs"])

    result = client.post("/api/assignments/generate", json=payload)
    assert result.status_code == 200, result.text
    with ZipFile(io.BytesIO(result.content)) as archive:
        doc = archive.read(next(name for name in archive.namelist() if name.endswith(".docx")))
    assert doc == preview.content
    assert client.get(url + "/download").content == original
    equivalent = {**match_values, "standard": "ДСТУ 4450 : 2005"}
    assert client.post("/api/assignments/match", json=equivalent).json()["remembered"] == {"vet": template_id}
    assert client.post("/api/assignments/match", json={**match_values, "standard": "ДСТУ 4450:2026"}).json()["remembered"] == {}

    footer = next(p for p in read_template_text(original)["paragraphs"] if p["part"] == "footer")
    selection["indicator_edits"]["changes"] = {str(footer["id"]): "Інший колонтитул"}
    payload["job_id"] = "reject-unsafe-tweak"
    payload["start_number"] = 1398
    rejected = client.post("/api/assignments/generate", json=payload)
    assert rejected.status_code == 422
    assert client.get("/api/assignments/numbering").json()["next_number"] == 1398


def test_assignment_template_history_compares_and_restores_original(client):
    payload = request_data(client)
    template_id = payload["items"][0]["departments"]["vet"]["template_id"]
    url = f"/api/assignments/templates/{template_id}"
    original = client.get(url + "/download").content
    text = client.get(url + "/content").json()
    part = next(p for p in text["paragraphs"] if p["part"] == "footer")
    update = {"revision": text["revision"], "changes": {str(part["id"]): part["text"] + " · Історія"}}
    assert client.patch(url + "/content", json=update).status_code == 200
    version = client.get(url + "/history").json()["versions"][0]
    revision_url = url + "/history/" + version["id"]
    comparison = client.get(revision_url).json()
    assert "Історія" in comparison["diff"]

    entry = next(x for x in client.get("/api/assignments/templates").json()["templates"] if x["id"] == template_id)
    assert client.patch(url, json={"name": "Друга назва", "aliases": entry["aliases"]}).status_code == 200
    assert client.post(revision_url + "/restore", json={"revision": comparison["revision"]}).status_code == 409
    comparison = client.get(revision_url).json()
    restored = client.post(revision_url + "/restore", json={"revision": comparison["revision"]})
    assert restored.status_code == 200, restored.text
    assert restored.json()["id"] == template_id
    assert restored.json()["name"] == entry["name"]
    assert client.get(url + "/download").content == original
    assert len(client.get(url + "/history").json()["versions"]) == 3


def test_assignment_queue_tracks_missing_templates_and_current_outputs(client):
    import json

    template_id = request_data(client)["items"][0]["departments"]["vet"]["template_id"]
    sample = {"id": "queue-test", "product_name": "Зразок", "standard": "ДСТУ 4450:2005", "sample_number": "1421",
              "departments": {"vet": {"enabled": True, "template_id": template_id}}}
    draft = {"items": [sample, {"id": "not-issued", "skipped": True}]}
    ready = client.post("/api/packages", json={"title": "Готовий акт", "drafts": {"assignments": draft}}).json()
    missing = client.post("/api/packages", json={"title": "Акт для підбору", "drafts": {"assignments": {
        "items": [{**sample, "departments": {"vet": {"enabled": True, "template_id": ""}}}]}}}).json()
    queue = {act["id"]: act for act in client.get("/api/assignments/queue").json()["acts"]}
    assert queue[ready["id"]]["status"] == "ready" and queue[ready["id"]]["active"] == 1
    assert queue[missing["id"]]["status"] == "templates" and queue[missing["id"]]["missing_templates"] == 1
    output = client.post("/api/workbench/files", data={"scope": ready["id"], "section": "assignments",
                         "kind": "output_word", "draft": json.dumps(draft)}, files={"file": ("output.zip", b"test file")})
    assert output.status_code == 200, output.text
    assert any(row["id"] == ready["id"] and row["status"] == "issued"
               for row in client.get("/api/assignments/queue").json()["acts"])


def test_edit_assignment_footer_in_place_copy_and_replace(client):
    payload = request_data(client)
    item = payload["items"][0]
    item["departments"] = {"vet": item["departments"]["vet"]}
    template_id = item["departments"]["vet"]["template_id"]
    url = f"/api/assignments/templates/{template_id}"
    original = client.get(url + "/download").content
    editor = client.get(url + "/content").json()
    footer = next(p for p in editor["paragraphs"] if p["part"] == "footer" and re.search(r"\d{2}\.\d{2}\.\d{4}", p["text"]))
    changed_footer = re.sub(r"\d{2}\.\d{2}\.\d{4}", "01.12.2026", footer["text"], count=1)
    changes = {str(footer["id"]): changed_footer}
    updated = client.patch(url + "/content", json={"revision": editor["revision"], "changes": changes})
    assert updated.status_code == 200, updated.text
    assert updated.json()["id"] == template_id
    edited = client.get(url + "/download").content
    with ZipFile(io.BytesIO(original)) as before, ZipFile(io.BytesIO(edited)) as after:
        assert before.namelist() == after.namelist()
        assert [name for name in before.namelist() if before.read(name) != after.read(name)] == ["word/footer1.xml"]

    generated = client.post("/api/assignments/generate", json=payload)
    assert generated.status_code == 200, generated.text
    with ZipFile(io.BytesIO(generated.content)) as batch:
        document = batch.read(next(name for name in batch.namelist() if name.endswith(".docx")))
    from app.template_editor import read_template_text
    assert any("01.12.2026" in p["text"] for p in read_template_text(document)["paragraphs"] if p["part"] == "footer")

    stale = client.patch(url + "/content", json={"revision": editor["revision"], "changes": changes})
    assert stale.status_code == 409
    current = client.get(url + "/content").json()
    copy = client.patch(url + "/content", json={"revision": current["revision"], "copy_name": "Новий бланк"})
    assert copy.status_code == 200, copy.text
    copy_id = copy.json()["id"]
    assert copy_id != template_id and copy.json()["name"] == "Новий бланк"
    assert client.get(f"/api/assignments/templates/{copy_id}/download").content == edited

    invalid = client.put(url + "/content", data={"revision": current["revision"]}, files={"file": ("broken.docx", b"bad file")})
    assert invalid.status_code == 422 and client.get(url + "/download").content == edited
    replaced = client.put(url + "/content", data={"revision": current["revision"]}, files={"file": ("new.docx", original)})
    assert replaced.status_code == 200, replaced.text
    assert replaced.json()["id"] == template_id and replaced.json()["filename"] == "new.docx"
    assert client.get(url + "/download").content == original


def test_three_departments_share_sample_number_and_generated_date(client, monkeypatch):
    monkeypatch.setattr(assignment_api, "kyiv_today", lambda: "2026-10-28")
    result = client.post("/api/assignments/generate", json=request_data(client))
    assert result.status_code == 200, result.text
    assert result.headers["X-Sample-Numbers"] == '["1397"]'
    assert result.headers["X-Next-Sample-Number"] == "1398"
    with ZipFile(io.BytesIO(result.content)) as archive:
        names = [n for n in archive.namelist() if n.endswith(".docx")]
        assert len(names) == 3
        for name in names:
            info = inspect_assignment_template(archive.read(name))
            assert info["fields"]["sample_number"] == "1397"
            assert info["fields"]["issue_date"] == "28.10.2026"
            assert info["fields"]["product_name"] == "Свинина тушкована"
            assert info["fields"]["sample_weight"] == "1,575 кг (3 шт.)"


def test_manual_issue_date_preview_export_and_correction_keep_numbers(client, monkeypatch):
    import json

    monkeypatch.setattr(assignment_api, "kyiv_today", lambda: "2026-10-28")
    payload = {**request_data(client), "issue_date": "2024-02-29"}
    preview = client.post("/api/assignments/preview", json={
        "item": {**payload["items"][0], "sample_number": 1397},
        "department": "vet", "issue_date": payload["issue_date"],
    })
    assert preview.status_code == 200, preview.text
    assert inspect_assignment_template(preview.content)["fields"]["issue_date"] == "29.02.2024"
    assert client.get("/api/assignments/numbering").json()["next_number"] is None

    result = client.post("/api/assignments/generate", json=payload)
    assert result.status_code == 200, result.text
    assert result.headers["X-Assignment-Date"] == "2024-02-29"
    with ZipFile(io.BytesIO(result.content)) as archive:
        docs = [name for name in archive.namelist() if name.endswith(".docx")]
        assert len(docs) == 3
        for name in docs:
            assert inspect_assignment_template(archive.read(name))["fields"]["issue_date"] == "29.02.2024"
        assert json.loads(archive.read("НУМЕРАЦІЯ.json"))["issue_date"] == "2024-02-29"
        assert "Дата видачі завдань: 2024-02-29" in archive.read("ПЕРЕВІРИТИ.txt").decode()

    changed = {**payload, "issue_date": "2026-12-01"}
    assert client.post("/api/assignments/generate", json=changed).status_code == 422
    assert client.post("/api/assignments/print", json={
        "generation": changed, "confirmed": True, "printer": "test"
    }).status_code == 422
    corrected = client.post("/api/assignments/generate", json={**changed, "job_id": "correction", "start_number": 1398})
    assert corrected.status_code == 200, corrected.text
    assert corrected.headers["X-Assignment-Date"] == "2026-12-01"
    assert corrected.headers["X-Sample-Numbers"] == '["1397"]'
    assert corrected.headers["X-Next-Sample-Number"] == "1398"
    assert client.post("/api/assignments/generate", json=payload).content == result.content


def test_invalid_issue_date_is_rejected_before_numbering(client):
    payload = request_data(client)
    for value in ("", "2025-02-29", "2026-13-01", "20261201", "2026-01-01T00:00:00", 12345):
        preview = {"item": payload["items"][0], "department": "vet", "issue_date": value}
        assert client.post("/api/assignments/preview", json=preview).status_code == 422
        assert client.post("/api/assignments/generate", json={**payload, "issue_date": value}).status_code == 422
    assert client.get("/api/assignments/numbering").json()["next_number"] is None


def test_repeated_download_keeps_original_date_and_numbers(client, monkeypatch):
    monkeypatch.setattr(assignment_api, "kyiv_today", lambda: "2026-10-28")
    payload = request_data(client)
    first = client.post("/api/assignments/generate", json=payload)
    monkeypatch.setattr(assignment_api, "kyiv_today", lambda: "2026-10-29")
    second = client.post("/api/assignments/generate", json=payload)
    assert second.status_code == 200
    assert first.content == second.content
    assert second.headers["X-Assignment-Date"] == "2026-10-28"
    assert client.get("/api/assignments/numbering").json()["next_number"] == 1398
    new_sample = request_data(client, "generation-two", 1398)
    new_sample["items"][0]["id"] = "sample-two"
    next_job = client.post("/api/assignments/generate", json=new_sample)
    assert next_job.status_code == 200
    assert next_job.headers["X-Sample-Numbers"] == '["1398"]'
    changed = request_data(client)
    changed["items"][0]["product_name"] += " інша назва"
    assert client.post("/api/assignments/generate", json=changed).status_code == 422


def test_same_sample_keeps_its_number_when_another_department_is_added(client):
    first_payload = request_data(client)
    first_payload["items"][0]["departments"] = {"vet": first_payload["items"][0]["departments"]["vet"]}
    first = client.post("/api/assignments/generate", json=first_payload)
    assert first.status_code == 200
    later = request_data(client, "add-another-department", 1398)
    later["items"][0]["departments"] = {"chemistry": later["items"][0]["departments"]["chemistry"]}
    result = client.post("/api/assignments/generate", json=later)
    assert result.status_code == 200
    assert result.headers["X-Sample-Numbers"] == '["1397"]'
    assert result.headers["X-Next-Sample-Number"] == "1398"
    preview = client.post("/api/assignments/numbering/preview", json={"sample_ids": ["sample-one", "new-unallocated"]}).json()
    assert preview == {"next_number": 1398, "numbers": {"sample-one": "1397"}, "conflicts": {}}


def test_cached_assignment_download_survives_template_deletion(client):
    payload = request_data(client)
    first = client.post("/api/assignments/generate", json=payload)
    for selection in payload["items"][0]["departments"].values():
        assert client.delete("/api/assignments/templates/" + selection["template_id"]).status_code == 200
    repeated = client.post("/api/assignments/generate", json=payload)
    assert repeated.status_code == 200
    assert repeated.content == first.content
    assert client.get("/api/assignments/numbering").json()["next_number"] == 1398


def test_generation_rejects_missing_review_stale_preview_and_wrong_department(client):
    payload = request_data(client)
    payload["confirmed"] = False
    assert client.post("/api/assignments/generate", json=payload).status_code == 422
    payload["confirmed"] = True
    payload["items"][0]["departments"]["vet"]["template_id"] = payload["items"][0]["departments"]["chemistry"]["template_id"]
    assert client.post("/api/assignments/generate", json=payload).status_code == 422
    assert client.get("/api/assignments/numbering").json()["next_number"] is None
    assert client.post("/api/assignments/generate", json=request_data(client)).status_code == 200
    stale = request_data(client, "stale", 1397)
    assert client.post("/api/assignments/generate", json=stale).status_code == 422
    assert client.get("/api/assignments/numbering").json()["next_number"] == 1398


def test_render_failure_does_not_consume_number(client, monkeypatch):
    def broken(*args, **kwargs):
        raise assignment_api.TemplateError("Пошкоджений шаблон")
    monkeypatch.setattr(assignment_api, "render_assignment", broken)
    assert client.post("/api/assignments/generate", json=request_data(client)).status_code == 422
    assert client.get("/api/assignments/numbering").json()["next_number"] is None


def test_different_standard_requires_explicit_review_and_preserves_template_standard(client):
    payload = request_data(client)
    payload["items"][0]["standard"] = "ДСТУ 4450:2006"
    assert client.post("/api/assignments/generate", json=payload).status_code == 422
    for selected in payload["items"][0]["departments"].values():
        selected["allow_standard_override"] = True
    result = client.post("/api/assignments/generate", json=payload)
    assert result.status_code == 200
    with ZipFile(io.BytesIO(result.content)) as archive:
        for name in archive.namelist():
            if name.endswith(".docx"):
                assert inspect_assignment_template(archive.read(name))["standard"] == "ДСТУ 4450:2005"


@pytest.mark.parametrize('standard', ['ДСТУ 4450:2005', 'НД, введений вручну'])
def test_manual_selection_from_whole_library_when_product_has_no_matches(client, standard):
    payload = request_data(client)
    item = payload['items'][0]
    item.update(product_name='Назва з акта, яку програма не впізнала', standard=standard)
    matches = client.post('/api/assignments/match', json={
        'product_name': item['product_name'], 'standard': standard,
    }).json()
    assert not any(matches['departments'].values())
    assert not any(matches['review_departments'].values())
    assert client.post('/api/assignments/generate', json=payload).status_code == 422
    assert client.get('/api/assignments/numbering').json()['next_number'] is None
    for selection in item['departments'].values():
        selection['allow_standard_override'] = True
    result = client.post('/api/assignments/generate', json=payload)
    assert result.status_code == 200, result.text
    with ZipFile(io.BytesIO(result.content)) as archive:
        documents = [n for n in archive.namelist() if n.endswith('.docx')]
        assert len(documents) == 3
        for name in documents:
            info = inspect_assignment_template(archive.read(name))
            assert info['fields']['product_name'] == item['product_name']
            assert info['standard'] == 'ДСТУ 4450:2005'
        assert 'ручний, підтверджений' in archive.read('ПЕРЕВІРИТИ.txt').decode()


def test_manual_selection_still_requires_correct_department_and_final_confirmation(client):
    payload = request_data(client)
    selected = payload['items'][0]['departments']
    selected['vet']['allow_standard_override'] = True
    selected['vet']['template_id'] = selected['chemistry']['template_id']
    assert client.post('/api/assignments/generate', json=payload).status_code == 422
    assert client.get('/api/assignments/numbering').json()['next_number'] is None


def test_assignment_library_upload_edit_delete_persists(client):
    template = client.get("/api/assignments/templates").json()["templates"][0]
    original = client.get("/api/assignments/templates/" + template["id"] + "/download").content
    result = client.post("/api/assignments/templates", files={"file": ("custom.docx", original)},
                         data={"name": "Мій шаблон", "aliases": '["Свинина"]'})
    assert result.status_code == 200
    entry = result.json()
    assert entry["department"] == template["department"]
    assert entry["standard"] == template["standard"]
    assert client.patch("/api/assignments/templates/" + entry["id"], json={"name": "Нова назва", "aliases": []}).status_code == 200
    assert client.delete("/api/assignments/templates/" + entry["id"]).status_code == 200
    assert len(client.get("/api/assignments/templates").json()["templates"]) == 60


def test_counter_and_archives_survive_restart(tmp_path):
    with TestClient(create_app(tmp_path)) as first:
        payload = request_data(first)
        original = first.post("/api/assignments/generate", json=payload).content
    with TestClient(create_app(tmp_path)) as restarted:
        assert restarted.get("/api/assignments/numbering").json()["next_number"] == 1398
        assert restarted.post("/api/assignments/generate", json=payload).content == original


def test_issue_date_is_kyiv_date_not_utc(monkeypatch):
    class FixedDateTime(datetime):
        @classmethod
        def now(cls, tz=None):
            return datetime(2026, 10, 28, 22, 30, tzinfo=timezone.utc).astimezone(tz)
    monkeypatch.setattr(assignment_api, "datetime", FixedDateTime)
    assert assignment_api.kyiv_today() == "2026-10-29"
