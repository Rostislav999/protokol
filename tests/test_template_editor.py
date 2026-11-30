from io import BytesIO
from zipfile import ZipFile

import pytest

from app.template_editor import edit_template_text, read_template_text, replace_template_file


def test_edit_single_header_digit_preserves_runs_and_other_parts():
    w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
    header = (f'<w:hdr xmlns:w="{w}"><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Р-11</w:t></w:r>'
              '<w:r><w:rPr><w:i/></w:rPr><w:t>1</w:t></w:r></w:p></w:hdr>').encode()
    body = f'<w:document xmlns:w="{w}"><w:body><w:p><w:r><w:t>Р-111</w:t></w:r></w:p></w:body></w:document>'.encode()
    original = BytesIO()
    with ZipFile(original, "w") as archive:
        archive.writestr("word/header1.xml", header)
        archive.writestr("word/document.xml", body)
    data = original.getvalue()
    paragraph = next(p for p in read_template_text(data)["paragraphs"] if p["part"] == "header")
    edited = edit_template_text(data, {paragraph["id"]: "Р-119"})
    with ZipFile(BytesIO(edited)) as archive:
        assert archive.read("word/document.xml") == body
        assert archive.read("word/header1.xml") == header.replace(b"<w:t>1</w:t>", b"<w:t>9</w:t>")


def test_template_content_is_rolled_back_when_its_index_cannot_be_saved(tmp_path):
    path = tmp_path / "template.docx"
    path.write_bytes(b"original document")

    def fail_save():
        raise OSError("failed to update the index")

    with pytest.raises(OSError, match="failed to update the index"):
        replace_template_file(path, b"edited document", fail_save)
    assert path.read_bytes() == b"original document"
    assert list(tmp_path.iterdir()) == [path]
