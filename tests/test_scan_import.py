"""Synthetic examples for the scanner and editable batch import."""
import pytest

from app import cover_letters, excel_api, extraction
from app.protocol_excel import Record, extract_text, write_excel_bytes


NUMBER = "91-012-3456-7890-2"
HEADING = "ПРОТОКОЛ ВИПРОБУВАНЬ №"
FOOTER = "Протокол випробувань №"


def scan(*pages):
    return extract_text("\n\n".join(pages), "unrelated.pdf", ocr_pages=pages)


@pytest.mark.parametrize("noise", [
    "012-3456-7890-2", "91-912-3456-7890-2", "912012-3456-7890-2",
    "91-012-3456", "291-012-3456-7890", "191-012-3456-7890-2",
])
def test_reconcile_ocr_with_repeated_number_on_multiple_pages(noise):
    r = scan(HEADING + noise + "\nвід 21.10.2026\n" + FOOTER + NUMBER,
             FOOTER + NUMBER + "\n№" + NUMBER)
    assert r.values["D"] == "№" + NUMBER
    assert r.values["E"] == "21.10.2026"
    assert r.number_note in r.warnings


def test_do_not_merge_separate_protocols_or_guess_from_file_name():
    other = "91-012-3456-7891-2"
    for first, second in [
        (HEADING + NUMBER, HEADING + other),
        (FOOTER + NUMBER, FOOTER + other),
        ((FOOTER + NUMBER + "\n") * 5, FOOTER + NUMBER + "\n" + (FOOTER + other + "\n") * 2),
        ((FOOTER + NUMBER + "\n") * 5, FOOTER + NUMBER + "\n" + HEADING + other),
    ]:
        with pytest.raises(ValueError):
            scan(first, second)
    with pytest.raises(ValueError):
        extract_text(HEADING + NUMBER + "\n" + HEADING + other)
    r = extract_text("ПРОТОКОЛ ВИПРОБУВАНЬ", f"{NUMBER}.pdf", ocr_pages=["ПРОТОКОЛ ВИПРОБУВАНЬ"])
    assert not r.values["D"]


def test_form_revision_is_not_a_protocol_date():
    page = "ПРОТОКОЛ ВИПРОБУВАНІ\n«25» серпня 2026 року\n"
    footer = FOOTER + NUMBER + "\nВидання 9. Введення в дію 12.02.2025"
    assert scan(page + footer).values["E"] == "25.08.2026"
    assert scan(footer).values["E"] == ""
    with pytest.raises(ValueError):
        scan(HEADING + NUMBER + "\nвід 25.08.2026", FOOTER + NUMBER + "\nвід 26.08.2026")


def test_repeated_name_for_this_sample_excludes_adjacent_columns():
    label = "№" + NUMBER + "— Зразок А"
    row = "Ідентифікаційний номер та назва зразка: №" + NUMBER + " — _Зразок А | 0"
    record = scan(HEADING + NUMBER + "\n" + row + "\nЗразки харчових продуктів\n" + label,
                  label + " " + label)
    assert record.values["G"] == "Зразок А"


def test_ocr_imperfect_labels_and_line_breaks():
    r = scan(HEADING + NUMBER + "\nвід 01.11.2026\n"
             "— Номерза Каталогом продуктів харчування: 12015.\n"
             "Ідентифікаційний номер та назва зразка: №" + NUMBER + " — Зразок А\n"
             "Зразки | харчових продуктів відібрано за адресою: тестова адреса\n"
             "Виробпик: Фабрика ЄДРПОУ 00123456\n"
             "Дата виготсвлення: 12.03.2026\n"
             "Розмір партії, від мкої відібрано зразок: 24,50 кг\n"
             "Вага зразка: 5\nод. по 300 г (1,5 кг).")
    assert r.values["G"] == "Зразок А"
    assert r.values["F"] == "12015"
    assert r.values["I"] == "12.03.2026"
    assert r.values["K"] == "24.50" and r.values["L"] == "0.3"
    assert r.values["N"] == "00123456"
    assert not r.values["J"]


def test_broken_vertical_rules_do_not_merge_rows_or_lose_last_column(monkeypatch):
    pytest.importorskip("cv2")
    from PIL import Image, ImageDraw
    image = Image.new("RGB", (1050, 740), "white")
    drawing = ImageDraw.Draw(image)
    fields = [None, "product_name", "manufacturer", "manufacture_date", "sample_weight", "batch_size", "seal_number"]
    for x in [50, 95, 295, 500, 660, 810, 970]:  # missing the right border at x=1010
        drawing.line((x, 50, x, 650), fill="black", width=2)
    for y in range(50, 651, 100):
        drawing.line((50, y, 1010, y), fill="black", width=2)
    monkeypatch.setattr(extraction, "_ocr_image", lambda *args, **kwargs: "Зразок 12345")
    result = extraction._ocr_table(image, "ukr", {"fields": fields})
    assert result["rows"] == result["detected_rows"] == len(result["locations"]) == 6
    assert result["locations"][0]["bbox"][2] > .95
    assert extraction._header_field("Маса тартй, від якої відібрано зразок") == "batch_size"
    assert extraction._header_field("Загальна вага відібраного зразка") == "sample_weight"


def test_failed_scan_remains_in_place_and_manual_excel_row_exports(monkeypatch):
    files = [("first.pdf", b"1"), ("missing.pdf", b"?"), ("last.pdf", b"3")]

    def read(data, filename):
        if data == b"?":
            raise ValueError("Нечитабельний скан")
        return Record(filename, {"D": "№91-012-" + data.decode(), "E": "11.11.2026", "M": "Виробник"})

    monkeypatch.setattr(excel_api, "_read_record", read)
    monkeypatch.setattr(cover_letters, "_read_record", read)
    monkeypatch.setattr(cover_letters, "_document_pages", lambda *_: 3)
    result = excel_api.import_protocols(files, [])
    rows = result["records"]
    assert [row["source"] for row in rows] == [name for name, _ in files]
    assert rows[1]["file_index"] == 1 and not rows[1]["values"]["D"] and result["warnings"]
    rows[1]["values"].update(D="№91-012-2", E="11.11.2026", G="Ручне введення", N="00123456")
    data, _ = write_excel_bytes(None, [Record(r["source"], r["values"]) for r in rows])
    workbook = cover_letters.workbook_records(data)
    assert list(workbook) == ["91-012-1", "91-012-2", "91-012-3"]
    assert workbook["91-012-2"]["N"] == "00123456"
    assert workbook["91-012-2"]["G"] == "Ручне введення"
    cover = cover_letters.prepare(files, [])
    assert [r["number"] for r in cover["records"]] == ["91-012-1", "", "91-012-3"]
    assert cover["manual_count"] == 1 and cover["warnings"]
    with pytest.raises(ValueError):
        cover_letters.LetterBatch(records=cover["records"])
    cover["records"][1].update(number="91-012-2", date="11.11.2026", supplier="Виробник", pages=2)
    letters = cover_letters.preview(cover_letters.LetterBatch(records=cover["records"], include_excel=False))
    assert len(letters["letters"][0]["content"]["attachments"]) == 3
    duplicate = cover_letters.prepare([files[0], files[0], files[-1]], [], review_duplicates=True)
    assert [r["number"] for r in duplicate["records"]] == ["91-012-1", "", "91-012-3"]
