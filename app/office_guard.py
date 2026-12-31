"""Limit active content in OOXML before forwarding documents to an editor."""
from hashlib import sha256
import re
from urllib.parse import unquote
from zipfile import BadZipFile

from lxml import etree


# The same embedded Paint image is present in all 22 bundled protocol forms.
_FORM_IMAGE = "de022092241680d45fbed3fca3f00a0515cbb9fe9b9b6cd826bb61d02f74791f"
_FIELD = re.compile(r"\b(?:DDEAUTO|DDE|INCLUDETEXT|INCLUDEPICTURE|LINK|DATABASE)\b", re.I)
_MESSAGE = "Документ містить активні або зовнішні компоненти. Використайте звичайну копію без них."


def check_office_parts(archive, error=ValueError):
    """Caller must first bound both part count and total decompressed size."""
    seen = set()
    try:
        for entry in archive.infolist():
            name = unquote(entry.filename).replace("\\", "/").casefold()
            if (name in seen or entry.flag_bits & 1 or name.startswith("/") or ":" in name
                    or ".." in name.split("/") or "\\" in entry.filename):
                raise error("Неприпустиме ім’я або дублікат частини документа.")
            seen.add(name)
            if entry.is_dir():
                continue
            if name.endswith(".bin"):
                if (name != "word/embeddings/oleobject1.bin"
                        or sha256(archive.read(entry)).hexdigest() != _FORM_IMAGE):
                    raise error(_MESSAGE)
            if any(p in name.split("/") for p in ("activex", "externallinks", "macrosheets")):
                raise error(_MESSAGE)
            if not (name == "[content_types].xml" or name.endswith(".rels")
                    or (name.startswith("word/") and name.endswith(".xml") and name != "word/styles.xml")):
                continue
            data = archive.read(entry)
            if b"<!DOCTYPE" in data.upper() or b"<!ENTITY" in data.upper():
                raise error("DTD у документі Office не підтримується.")
            root = etree.fromstring(data, etree.XMLParser(load_dtd=False, no_network=True, resolve_entities=False))
            if root.getroottree().docinfo.doctype:
                raise error("DTD у документі Office не підтримується.")
            if name == "[content_types].xml":
                if any(re.search(r"macroenabled|vbaproject|activex", e.get("ContentType", ""), re.I)
                       for e in root):
                    raise error(_MESSAGE)
            elif name.endswith(".rels"):
                for rel in root:
                    kind = rel.get("Type", "").rsplit("/", 1)[-1].lower()
                    target = unquote(rel.get("Target", "")).strip()
                    external = (rel.get("TargetMode", "").lower() == "external"
                                or re.match(r"(?i)^(?:[a-z][a-z0-9+.\-]*:|[/\\]{2})", target))
                    if kind in {"vbaproject", "control", "afchunk", "package"}:
                        raise error(_MESSAGE)
                    if external and not (kind == "hyperlink" and re.match(r"(?i)^(https?://|mailto:)", target)):
                        raise error(_MESSAGE)
            else:
                # Word may split a single field instruction across multiple runs.
                instructions = []
                for node in root.iter("{*}OLEObject", "{*}instrText", "{*}delInstrText", "{*}fldSimple", "{*}fldChar"):
                    local = etree.QName(node).localname
                    if local == "OLEObject" and (node.get("ProgID") != "PBrush" or node.get("Type") != "Embed"):
                        raise error(_MESSAGE)
                    if local in ("instrText", "delInstrText"):
                        instructions.append(node.text or "")
                    elif local == "fldSimple":
                        instructions.extend(v for k, v in node.attrib.items() if k.endswith("}instr"))
                    elif local == "fldChar":
                        instructions.append(" ")
                if _FIELD.search("".join(instructions)):
                    raise error(_MESSAGE)
    except (etree.XMLSyntaxError, BadZipFile, NotImplementedError, EOFError) as exc:
        raise error("Пошкоджений компонент документа Office.") from exc
