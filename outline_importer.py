"""Extractor offline determinista de bosquejos desde PDF, DOCX, PPTX, TXT, MD y RTF.

Convierte archivos de prédica o enseñanza enviados al momento en tarjetas
proyectables legibles (Propuesta de bosquejo editable) antes de guardarse en SQLite.
"""

from __future__ import annotations

import io
import os
import re
from typing import Any

BIBLE_REF_RE = re.compile(
    r"\b(?:[1-3]\s+)?(?:G[ée]nesis|[ÉE]xodo|Lev[íi]tico|N[úu]meros|Deuteronomio|Josu[ée]|Jueces|Rut|"
    r"Samuel|Reyes|Cr[óo]nicas|Esdras|Nehem[íi]as|Ester|Job|Salmos?|Proverbios|Eclesiast[ée]s|Cantares|"
    r"Isa[íi]as|Jerem[íi]as|Lamentaciones|Ezequiel|Daniel|Oseas|Joel|Am[óo]s|Abd[íi]as|Jon[áa]s|"
    r"Miqueas|Nah[úu]m|Habacuc|Sofon[íi]as|Hageo|Zacar[íi]as|Malaqu[íi]as|"
    r"Mateo|Marcos|Lucas|Juan|Hechos|Romanos|Corintios|G[áa]latas|Efesios|Filipenses|Colosenses|"
    r"Tesalonicenses|Timoteo|Tito|Filem[óo]n|Hebreos|Santiago|Pedro|Judas|Apocalipsis)"
    r"\s+\d{1,3}(?::\d{1,3}(?:[-–]\d{1,3})?)?",
    re.IGNORECASE,
)

HEADING_LINE_RE = re.compile(
    r"^(?:#{1,4}\s+|\d{1,2}[.)]\s+|[IVXLCDM]{1,5}[.)]\s+|(?:PUNTO|TEMA|CITA|TEXTO|CONCLUSI[ÓO]N|INTRODUCCI[ÓO]N)\b)",
    re.IGNORECASE,
)


def _decode_text(raw_bytes: bytes) -> str:
    for enc in ("utf-8-sig", "utf-8", "cp1252", "latin-1"):
        try:
            return raw_bytes.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw_bytes.decode("utf-8", errors="replace")


def _strip_rtf(rtf_text: str) -> str:
    # Eliminación ligera sin dependencias externas para RTF simples
    text = re.sub(r"\\par[d]?\b", "\n", rtf_text)
    text = re.sub(r"\\line\b", "\n", text)
    text = re.sub(r"\\'[0-9a-fA-F]{2}", " ", text)
    text = re.sub(r"\\[a-zA-Z]+\-?\d*\s?", "", text)
    text = text.replace("{", "").replace("}", "")
    return text


def _split_long_block(block: str, max_chars: int = 340) -> list[str]:
    clean = re.sub(r"\n{3,}", "\n\n", block.strip())
    if len(clean) <= max_chars:
        return [clean] if clean else []

    lines = [ln.strip() for ln in clean.splitlines() if ln.strip()]
    if len(lines) > 1:
        chunks = []
        buf = ""
        for ln in lines:
            cand = f"{buf}\n{ln}".strip() if buf else ln
            if len(cand) > max_chars and buf:
                chunks.append(buf)
                buf = ln
            else:
                buf = cand
        if buf:
            chunks.append(buf)
        if all(len(c) <= max_chars * 1.25 for c in chunks):
            return chunks

    sentences = re.split(r"(?<=[.!?;:])\s+", clean)
    out = []
    cur = ""
    for sent in sentences:
        cand = f"{cur} {sent}".strip() if cur else sent
        if len(cand) > max_chars and cur:
            out.append(cur)
            cur = sent
        else:
            cur = cand
    if cur:
        out.append(cur)
    return out


def _normalize_lines_to_cards(raw_text: str) -> list[str]:
    txt = str(raw_text or "").replace("\r\n", "\n").replace("\r", "\n")
    # Separar explícitamente donde haya delimitadores o saltos dobles
    raw_blocks = re.split(r"\n\s*(?:---+|===+)\s*\n|\n\s*\n", txt)
    blocks: list[str] = []
    for blk in raw_blocks:
        lines = [ln.rstrip() for ln in blk.splitlines() if ln.strip()]
        if not lines:
            continue
        cur_lines: list[str] = []
        for ln in lines:
            if HEADING_LINE_RE.match(ln.strip()) and cur_lines:
                blocks.append("\n".join(cur_lines).strip())
                cur_lines = [ln.strip()]
            else:
                cur_lines.append(ln.strip())
        if cur_lines:
            blocks.append("\n".join(cur_lines).strip())

    cards: list[str] = []
    for blk in blocks:
        cards.extend(_split_long_block(blk))
    return [c for c in cards if c]


def _extract_pdf(raw_bytes: bytes) -> list[str]:
    try:
        import fitz

        doc = fitz.open(stream=raw_bytes, filetype="pdf")
        try:
            page_texts = []
            for p in doc:
                t = (p.get_text("text") or "").strip()
                if t:
                    page_texts.append(t)
        finally:
            doc.close()
        return _normalize_lines_to_cards("\n\n".join(page_texts))
    except ImportError:
        from pypdf import PdfReader

        reader = PdfReader(io.BytesIO(raw_bytes))
        pages = [(pg.extract_text() or "").strip() for pg in reader.pages]
        return _normalize_lines_to_cards("\n\n".join(p for p in pages if p))


def _extract_docx(raw_bytes: bytes) -> tuple[str, list[str]]:
    import docx

    document = docx.Document(io.BytesIO(raw_bytes))
    title_hint = ""
    raw_sections: list[str] = []
    buf: list[str] = []

    for para in document.paragraphs:
        txt = (para.text or "").strip()
        style_name = (para.style.name if para.style else "") or ""
        is_heading = style_name.lower().startswith("heading") or style_name.lower().startswith("título") or style_name.lower() == "title"
        if not txt:
            if buf:
                raw_sections.append("\n".join(buf))
                buf = []
            continue
        if is_heading:
            if not title_hint and ("title" in style_name.lower() or "1" in style_name):
                title_hint = txt
            if buf:
                raw_sections.append("\n".join(buf))
                buf = []
            buf.append(txt)
        else:
            if HEADING_LINE_RE.match(txt) and buf:
                raw_sections.append("\n".join(buf))
                buf = [txt]
            else:
                buf.append(txt)
    if buf:
        raw_sections.append("\n".join(buf))

    for tbl in document.tables:
        for row in tbl.rows:
            cells = [c.text.strip() for c in row.cells if c.text and c.text.strip()]
            if cells:
                raw_sections.append(" — ".join(dict.fromkeys(cells)))

    cards: list[str] = []
    for sec in raw_sections:
        cards.extend(_split_long_block(sec))
    return title_hint, [c for c in cards if c]


def _extract_pptx(raw_bytes: bytes) -> tuple[str, list[str]]:
    from pptx import Presentation

    prs = Presentation(io.BytesIO(raw_bytes))
    cards: list[str] = []
    title_hint = ""
    for idx, slide in enumerate(prs.slides, start=1):
        parts: list[str] = []
        for shape in slide.shapes:
            if shape.has_text_frame:
                lines = [p.text.strip() for p in shape.text_frame.paragraphs if p.text and p.text.strip()]
                if lines:
                    parts.append("\n".join(lines))
            elif shape.has_table:
                for row in shape.table.rows:
                    cells = [c.text.strip() for c in row.cells if c.text and c.text.strip()]
                    if cells:
                        parts.append(" | ".join(cells))
        slide_text = "\n".join(parts).strip()
        if idx == 1 and parts and not title_hint:
            title_hint = parts[0].splitlines()[0][:90].strip()
        if slide_text:
            cards.extend(_split_long_block(slide_text, max_chars=420))
    return title_hint, cards


def parse_outline_document(filename: str, raw_bytes: bytes) -> dict[str, Any]:
    """Analiza un archivo subido y genera una propuesta editable de bosquejo."""
    clean_name = os.path.basename(filename or "bosquejo.txt")
    stem, ext = os.path.splitext(clean_name)
    ext_low = ext.lower()
    title_hint = ""
    cards: list[str] = []

    if ext_low == ".pdf":
        cards = _extract_pdf(raw_bytes)
    elif ext_low == ".docx":
        title_hint, cards = _extract_docx(raw_bytes)
    elif ext_low == ".pptx":
        title_hint, cards = _extract_pptx(raw_bytes)
    elif ext_low in (".txt", ".md", ".csv", ".tsv", ".text"):
        cards = _normalize_lines_to_cards(_decode_text(raw_bytes))
    elif ext_low == ".rtf":
        cards = _normalize_lines_to_cards(_strip_rtf(_decode_text(raw_bytes)))
    else:
        # Intento universal de texto plano para archivos sin extensión conocida
        decoded = _decode_text(raw_bytes)
        if "\x00" in decoded[:256]:
            raise ValueError(f"Formato no soportado para extracción directa de texto ({ext_low or 'binario'}). Usa PDF, DOCX, PPTX, TXT o RTF.")
        cards = _normalize_lines_to_cards(decoded)

    if not cards:
        raise ValueError("No se encontró texto legible dentro del archivo.")

    if not title_hint:
        first_line = cards[0].splitlines()[0].lstrip("#•*- ").strip()
        if 4 <= len(first_line) <= 95:
            title_hint = first_line
        else:
            title_hint = stem.replace("_", " ").replace("-", " ").strip() or "Bosquejo importado"

    full_text = "\n\n".join(cards)
    refs_found = list(dict.fromkeys(m.group(0).strip() for m in BIBLE_REF_RE.finditer(full_text)))[:12]

    return {
        "ok": True,
        "filename": clean_name,
        "title": title_hint[:110],
        "preacher": "",
        "points": cards,
        "detected_refs": refs_found,
        "content": full_text,
    }
