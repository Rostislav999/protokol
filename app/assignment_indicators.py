"""Text overrides for the indicators and methods of one assignment."""
from io import BytesIO
from zipfile import ZipFile

from lxml import etree
from pydantic import BaseModel, Field

from .documents import TemplateError
from .template_editor import edit_template_text, read_template_text
from .word_pagination import NS, Q


class IndicatorEdits(BaseModel):
    revision: str = Field(pattern=r"^[a-f0-9]{64}$")
    changes: dict[int, str] = Field(max_length=1000)


def read_indicators(data: bytes) -> dict:
    content = read_template_text(data)
    with ZipFile(BytesIO(data)) as archive:
        xml = archive.read("word/document.xml")
    root = etree.fromstring(xml, etree.XMLParser(resolve_entities=False, no_network=True))

    def paragraph_text(paragraph):
        return "".join(node.text or "" for node in paragraph.iter(Q("t"))
                       if next(node.iterancestors(Q("p")), None) is paragraph)

    def label(cell):
        return " ".join(" ".join(paragraph_text(p) for p in cell.iter(Q("p"))).casefold().split())

    cells = []
    for table in root.iter(Q("tbl")):
        in_indicators = False
        for row in table.findall("w:tr", NS):
            columns = row.findall("w:tc", NS)
            if in_indicators:
                cells.extend(columns)
            elif len(columns) >= 2:
                first, second = label(columns[0]), label(columns[1])
                if "показник" in first and "метод" in second:
                    in_indicators = True
                elif first.startswith(("за показниками", "позначення нд на метод", "методи випробувань")):
                    cells.extend(columns[1:])

    allowed = {paragraph for cell in cells for paragraph in cell.iter(Q("p"))}
    paragraphs = [p for p in root.iter(Q("p")) if paragraph_text(p).strip()]
    visible = (block for block in content["paragraphs"] if block["part"] == "body")
    content["paragraphs"] = [block for para, block in zip(paragraphs, visible, strict=True) if para in allowed]
    return content


def with_indicator_edits(data: bytes, edits: IndicatorEdits | None) -> bytes:
    if edits is None or not edits.changes:
        return data
    content = read_indicators(data)
    if content["revision"] != edits.revision:
        raise TemplateError("Шаблон змінився. Відкрийте показники завдання та перевірте правки.")
    if edits.changes.keys() - {block["id"] for block in content["paragraphs"]}:
        raise TemplateError("Правки мають стосуватися лише таблиці показників вибраного шаблону.")
    if any(len(text) > 15000 for text in edits.changes.values()):
        raise TemplateError("Текст показника або методу надто довгий.")
    return edit_template_text(data, edits.changes)
