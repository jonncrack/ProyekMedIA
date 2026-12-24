#!/usr/bin/env python3
"""
Renderizador gratuito y sin Microsoft Office para archivos .pptx.
Extrae fondos, tema de colores, formas, tablas, imágenes y tipografía vía python-pptx/XML,
compone diapositivas HTML5 exactas en proporción 1:1 y las convierte en imágenes PNG HD
usando Chrome headless local (+ PyMuPDF) o Playwright Chromium sin abrir ventanas externas.
"""
from __future__ import annotations

import base64
import html
import io
import os
import shutil
import subprocess
import tempfile
import xml.etree.ElementTree as ET

import platform_utils

EMU_PER_PX = 9525.0  # 96 DPI estándar

NS = {
    "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
    "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    "p": "http://schemas.openxmlformats.org/presentationml/2006/main",
}


def _apply_lum_mod_off(hex_color: str, lum_mod: int = 100000, lum_off: int = 0) -> str:
    hex_color = hex_color.lstrip("#")
    if len(hex_color) != 6:
        return "#000000"
    r, g, b = (int(hex_color[i:i + 2], 16) / 255.0 for i in (0, 2, 4))
    import colorsys

    h, l, s = colorsys.rgb_to_hls(r, g, b)
    l = l * (lum_mod / 100000.0) + (lum_off / 100000.0)
    l = max(0.0, min(1.0, l))
    nr, ng, nb = colorsys.hls_to_rgb(h, l, s)
    return "#{:02x}{:02x}{:02x}".format(int(nr * 255), int(ng * 255), int(nb * 255))


def _extract_theme_colors(prs) -> dict[str, str]:
    defaults = {
        "dk1": "#000000",
        "lt1": "#ffffff",
        "dk2": "#1f2937",
        "lt2": "#f1f5f9",
        "accent1": "#2563eb",
        "accent2": "#0d9488",
        "accent3": "#d97706",
        "accent4": "#7c3aed",
        "accent5": "#db2777",
        "accent6": "#059669",
        "hlink": "#2563eb",
        "folHlink": "#7c3aed",
    }
    try:
        for master in prs.slide_masters:
            for rel in master.part.rels.values():
                if "theme" in rel.reltype:
                    root = ET.fromstring(rel.target_part.blob)
                    scheme = root.find(".//a:clrScheme", NS)
                    if scheme is not None:
                        for child in scheme:
                            tag = child.tag.split("}")[-1]
                            srgb = child.find("a:srgbClr", NS)
                            sysc = child.find("a:sysClr", NS)
                            if srgb is not None and srgb.get("val"):
                                defaults[tag] = "#" + srgb.get("val").lower()
                            elif sysc is not None and sysc.get("lastClr"):
                                defaults[tag] = "#" + sysc.get("lastClr").lower()
                    break
    except Exception:
        pass
    defaults["tx1"] = defaults["dk1"]
    defaults["bg1"] = defaults["lt1"]
    defaults["tx2"] = defaults["dk2"]
    defaults["bg2"] = defaults["lt2"]
    return defaults


def _parse_color_el(el, theme_colors: dict[str, str]) -> tuple[str | None, float]:
    """Devuelve (hex_color, alpha_0_to_1) para un nodo XML de color DrawingML."""
    if el is None:
        return None, 1.0
    srgb = el.find("a:srgbClr", NS)
    scheme = el.find("a:schemeClr", NS)
    alpha = 1.0
    color = None

    node = srgb if srgb is not None else scheme
    if node is None:
        return None, 1.0

    if srgb is not None and srgb.get("val"):
        color = "#" + srgb.get("val").lower()
    elif scheme is not None and scheme.get("val"):
        color = theme_colors.get(scheme.get("val"), "#1e293b")

    if color:
        lm_el = node.find("a:lumMod", NS)
        lo_el = node.find("a:lumOff", NS)
        sh_el = node.find("a:shade", NS)
        ti_el = node.find("a:tint", NS)
        al_el = node.find("a:alpha", NS)
        if al_el is not None and al_el.get("val"):
            alpha = max(0.0, min(1.0, int(al_el.get("val")) / 100000.0))
        if lm_el is not None or lo_el is not None:
            lm = int(lm_el.get("val")) if lm_el is not None and lm_el.get("val") else 100000
            lo = int(lo_el.get("val")) if lo_el is not None and lo_el.get("val") else 0
            color = _apply_lum_mod_off(color, lm, lo)
        if sh_el is not None and sh_el.get("val"):
            color = _apply_lum_mod_off(color, int(sh_el.get("val")), 0)
        if ti_el is not None and ti_el.get("val"):
            pct = int(ti_el.get("val"))
            color = _apply_lum_mod_off(color, pct, 100000 - pct)
    return color, alpha


def _hex_to_rgba(hex_color: str, alpha: float = 1.0) -> str:
    h = hex_color.lstrip("#")
    if len(h) != 6:
        return hex_color
    r, g, b = int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)
    if alpha >= 0.999:
        return f"#{h}"
    return f"rgba({r},{g},{b},{alpha:.3f})"


def _blob_to_uri(blob: bytes, content_type: str = "image/png", asset_ctx: dict | None = None) -> str:
    if blob[:4] == b"\x89PNG":
        ctype, ext = "image/png", ".png"
    elif blob[:3] == b"\xff\xd8\xff":
        ctype, ext = "image/jpeg", ".jpg"
    elif blob[:4] == b"GIF8":
        ctype, ext = "image/gif", ".gif"
    elif blob[:4] == b"RIFF" and blob[8:12] == b"WEBP":
        ctype, ext = "image/webp", ".webp"
    elif b"<svg" in blob[:300].lower():
        ctype, ext = "image/svg+xml", ".svg"
    else:
        ctype, ext = (content_type or "image/png"), ".png"

    if asset_ctx is not None:
        import hashlib
        key = hashlib.sha1(blob).hexdigest()[:16]
        if key not in asset_ctx["cache"]:
            fname = f"{key}{ext}"
            fpath = os.path.join(asset_ctx["dir"], fname)
            with open(fpath, "wb") as f:
                f.write(blob)
            asset_ctx["cache"][key] = f"_assets/{fname}"
        return asset_ctx["cache"][key]

    return f"data:{ctype};base64,{base64.b64encode(blob).decode('ascii')}"


def _fill_css_from_xml(container_xml, part, theme_colors: dict[str, str], asset_ctx: dict | None = None) -> str:
    if container_xml is None:
        return ""
    if container_xml.find("a:noFill", NS) is not None:
        return ""
    sf = container_xml.find("a:solidFill", NS)
    if sf is not None:
        col, alpha = _parse_color_el(sf, theme_colors)
        if col:
            return f"background:{_hex_to_rgba(col, alpha)};"
    gf = container_xml.find("a:gradFill", NS)
    if gf is not None:
        stops = []
        for gs in gf.findall("a:gsLst/a:gs", NS):
            pos = int(gs.get("pos") or "0") / 1000.0
            col, alpha = _parse_color_el(gs, theme_colors)
            if col:
                stops.append((pos, _hex_to_rgba(col, alpha)))
        if len(stops) >= 2:
            stops.sort(key=lambda t: t[0])
            lin = gf.find("a:lin", NS)
            ang = int(lin.get("ang") or "0") / 60000.0 if lin is not None else 135.0
            css_ang = (ang + 90.0) % 360.0
            stop_str = ", ".join(f"{c} {p:.1f}%" for p, c in stops)
            return f"background:linear-gradient({css_ang:.0f}deg, {stop_str});"
        if stops:
            return f"background:{stops[0][1]};"
    bf = container_xml.find("a:blipFill", NS)
    if bf is not None and part is not None:
        blip = bf.find("a:blip", NS)
        if blip is not None:
            rid = blip.get(f"{{{NS['r']}}}embed")
            if rid and rid in part.rels:
                try:
                    tpart = part.rels[rid].target_part
                    uri = _blob_to_uri(tpart.blob, getattr(tpart, "content_type", "image/png"), asset_ctx)
                    return f"background:url('{uri}') center/cover no-repeat;"
                except Exception:
                    pass
    return ""


def _resolve_slide_bg_css(slide, theme_colors: dict[str, str], asset_ctx: dict | None = None) -> str:
    holders = [slide, slide.slide_layout]
    try:
        holders.append(slide.slide_layout.slide_master)
    except Exception:
        pass
    for holder in holders:
        try:
            bg_el = holder._element.find("p:cSld/p:bg", NS)
            if bg_el is None:
                continue
            bg_pr = bg_el.find("p:bgPr", NS)
            if bg_pr is not None:
                css = _fill_css_from_xml(bg_pr, holder.part, theme_colors, asset_ctx)
                if css:
                    return css
            bg_ref = bg_el.find("p:bgRef", NS)
            if bg_ref is not None:
                col, alpha = _parse_color_el(bg_ref, theme_colors)
                if col:
                    return f"background:{_hex_to_rgba(col, alpha)};"
        except Exception:
            continue
    return "background:#ffffff;"


def _align_css(align_enum) -> str:
    s = str(align_enum or "")
    if "CENTER" in s:
        return "center"
    if "RIGHT" in s:
        return "right"
    if "JUSTIFY" in s:
        return "justify"
    return "left"


def _valign_css(anchor_enum) -> str:
    s = str(anchor_enum or "")
    if "MIDDLE" in s:
        return "center"
    if "BOTTOM" in s:
        return "flex-end"
    return "flex-start"


def _render_text_frame_html(tf, scale: float, theme_colors: dict[str, str], is_title: bool = False) -> tuple[str, bool]:
    if not tf:
        return "", False
    font_mult = 1.0
    autofit = "TEXT_TO_FIT_SHAPE" in str(getattr(tf, "auto_size", "") or "")
    try:
        body_pr = tf._txBody.find("a:bodyPr", NS)
        if body_pr is not None:
            norm = body_pr.find("a:normAutofit", NS)
            if norm is not None:
                autofit = True
                if norm.get("fontScale"):
                    font_mult = max(0.35, min(1.0, int(norm.get("fontScale")) / 100000.0))
    except Exception:
        pass
    parts = []
    for para in tf.paragraphs:
        align = _align_css(para.alignment)
        p_xml = para._p
        p_pr = p_xml.find("a:pPr", NS)
        def_rpr = p_pr.find("a:defRPr", NS) if p_pr is not None else None
        bullet = ""
        if p_pr is not None:
            bu_char = p_pr.find("a:buChar", NS)
            bu_num = p_pr.find("a:buAutoNum", NS)
            if bu_char is not None and bu_char.get("char"):
                bullet = html.escape(bu_char.get("char")) + " "
            elif bu_num is not None:
                bullet = "• "

        run_spans = []
        if not para.runs and para.text:
            pt = 28.0 if is_title else 18.0
            px = max(9.0, pt * (96.0 / 72.0) * scale * font_mult)
            run_spans.append(f'<span style="font-size:{px:.1f}px;">{html.escape(para.text)}</span>')
        else:
            for run in para.runs:
                txt = run.text or ""
                if not txt:
                    continue
                font = run.font
                r_xml = run._r
                r_pr = r_xml.find("a:rPr", NS)
                pt = None
                if font.size is not None:
                    pt = font.size.pt
                elif para.font.size is not None:
                    pt = para.font.size.pt
                elif def_rpr is not None and def_rpr.get("sz"):
                    pt = int(def_rpr.get("sz")) / 100.0
                else:
                    pt = 28.0 if is_title else 16.0
                px = max(8.0, pt * (96.0 / 72.0) * scale * font_mult)

                col = None
                if r_pr is not None:
                    sf = r_pr.find("a:solidFill", NS)
                    if sf is not None:
                        c, a = _parse_color_el(sf, theme_colors)
                        if c:
                            col = _hex_to_rgba(c, a)
                if col is None and def_rpr is not None:
                    sf = def_rpr.find("a:solidFill", NS)
                    if sf is not None:
                        c, a = _parse_color_el(sf, theme_colors)
                        if c:
                            col = _hex_to_rgba(c, a)

                style = [f"font-size:{px:.1f}px"]
                if font.name:
                    style.append(f'font-family:"{html.escape(font.name)}","Inter",sans-serif')
                if font.bold:
                    style.append("font-weight:700")
                if font.italic:
                    style.append("font-style:italic")
                if font.underline:
                    style.append("text-decoration:underline")
                if col:
                    style.append(f"color:{col}")
                escaped = html.escape(txt).replace("\n", "<br/>")
                run_spans.append(f'<span style="{";".join(style)};">{escaped}</span>')

        inner = "".join(run_spans) or "&nbsp;"
        lvl = getattr(para, "level", 0) or 0
        pad_l = lvl * 18.0 * scale
        parts.append(
            f'<div style="text-align:{align};padding-left:{pad_l:.1f}px;line-height:1.25;margin-bottom:2px;">{bullet}{inner}</div>'
        )
    return "".join(parts), autofit


def _render_shape_html(shape, part, scale: float, theme_colors: dict[str, str], asset_ctx: dict | None = None, ox: float = 0.0, oy: float = 0.0, sx: float = 1.0, sy: float = 1.0) -> str:
    try:
        left = ((shape.left or 0) - ox) * sx / EMU_PER_PX * scale
        top = ((shape.top or 0) - oy) * sy / EMU_PER_PX * scale
        width = max(1.0, (shape.width or 0) * sx / EMU_PER_PX * scale)
        height = max(1.0, (shape.height or 0) * sy / EMU_PER_PX * scale)
    except Exception:
        return ""

    rot = 0.0
    try:
        rot = float(getattr(shape, "rotation", 0.0) or 0.0)
    except Exception:
        pass
    rot_css = f"transform:rotate({rot:.2f}deg);" if abs(rot) > 0.1 else ""

    # Grupos (recursión)
    if str(getattr(shape, "shape_type", "")) == "GROUP (6)" or hasattr(shape, "shapes"):
        try:
            sp_xml = shape._element
            xfrm = sp_xml.find("p:grpSpPr/a:xfrm", NS)
            ch_off = xfrm.find("a:chOff", NS) if xfrm is not None else None
            ch_ext = xfrm.find("a:chExt", NS) if xfrm is not None else None
            c_ox = int(ch_off.get("x") or "0") if ch_off is not None else 0
            c_oy = int(ch_off.get("y") or "0") if ch_off is not None else 0
            c_w = max(1, int(ch_ext.get("cx") or str(shape.width or 1))) if ch_ext is not None else max(1, shape.width or 1)
            c_h = max(1, int(ch_ext.get("cy") or str(shape.height or 1))) if ch_ext is not None else max(1, shape.height or 1)
            children_html = "".join(
                _render_shape_html(
                    ch,
                    part,
                    scale,
                    theme_colors,
                    asset_ctx,
                    c_ox,
                    c_oy,
                    ((shape.width or 1) * sx) / c_w,
                    ((shape.height or 1) * sy) / c_h,
                )
                for ch in shape.shapes
            )
            return f'<div style="position:absolute;left:{left:.1f}px;top:{top:.1f}px;width:{width:.1f}px;height:{height:.1f}px;{rot_css}">{children_html}</div>'
        except Exception:
            pass

    # Imagen directa
    if str(getattr(shape, "shape_type", "")) == "PICTURE (13)" or hasattr(shape, "image"):
        try:
            blob = shape.image.blob
            uri = _blob_to_uri(blob, shape.image.content_type, asset_ctx)
            op_css = ""
            try:
                am = shape._element.find("p:blipFill/a:blip/a:alphaModFix", NS)
                if am is not None and am.get("amt"):
                    op_val = max(0.0, min(1.0, int(am.get("amt")) / 100000.0))
                    if op_val < 0.999:
                        op_css = f"opacity:{op_val:.3f};"
            except Exception:
                pass
            return (
                f'<img src="{uri}" alt="" style="position:absolute;left:{left:.1f}px;top:{top:.1f}px;'
                f'width:{width:.1f}px;height:{height:.1f}px;object-fit:fill;{op_css}{rot_css}" />'
            )
        except Exception:
            pass

    # Tabla
    if getattr(shape, "has_table", False):
        try:
            rows_html = []
            for row in shape.table.rows:
                cells_html = []
                for cell in row.cells:
                    tc_pr = cell._tc.find("a:tcPr", NS)
                    bg = _fill_css_from_xml(tc_pr, part, theme_colors, asset_ctx) or "background:rgba(255,255,255,0.88);"
                    txt, _ = _render_text_frame_html(cell.text_frame, scale, theme_colors)
                    cells_html.append(f'<td style="{bg}border:1px solid rgba(100,116,139,0.35);padding:4px 6px;vertical-align:middle;">{txt}</td>')
                rows_html.append("<tr>" + "".join(cells_html) + "</tr>")
            return (
                f'<table style="position:absolute;left:{left:.1f}px;top:{top:.1f}px;width:{width:.1f}px;height:{height:.1f}px;'
                f'border-collapse:collapse;table-layout:fixed;overflow:hidden;{rot_css}">{"".join(rows_html)}</table>'
            )
        except Exception:
            pass

    sp_pr = shape._element.find("p:spPr", NS)
    fill_css = _fill_css_from_xml(sp_pr, part, theme_colors, asset_ctx)

    border_css = ""
    if sp_pr is not None:
        ln = sp_pr.find("a:ln", NS)
        if ln is not None and ln.find("a:noFill", NS) is None:
            lw = max(1.0, (int(ln.get("w") or "12700") / EMU_PER_PX) * scale)
            sf = ln.find("a:solidFill", NS)
            col, alpha = _parse_color_el(sf, theme_colors) if sf is not None else (None, 1.0)
            if col:
                border_css = f"border:{lw:.1f}px solid {_hex_to_rgba(col, alpha)};"

    radius_css = ""
    try:
        st = str(getattr(shape, "auto_shape_type", "") or "")
        if "OVAL" in st:
            radius_css = "border-radius:50%;"
        elif "ROUNDED_RECTANGLE" in st:
            radius_css = f"border-radius:{max(6.0, min(width, height) * 0.14):.1f}px;"
    except Exception:
        pass

    text_html = ""
    valign = "flex-start"
    autofit = False
    if getattr(shape, "has_text_frame", False):
        is_title = bool(getattr(shape, "is_placeholder", False) and "TITLE" in str(shape.placeholder_format.type))
        valign = _valign_css(shape.text_frame.vertical_anchor)
        text_html, autofit = _render_text_frame_html(shape.text_frame, scale, theme_colors, is_title=is_title)

    if not fill_css and not border_css and not text_html:
        return ""

    af_attr = ' data-autofit="1"' if autofit and text_html else ""
    return (
        f'<div class="pptx-box"{af_attr} style="position:absolute;left:{left:.1f}px;top:{top:.1f}px;width:{width:.1f}px;height:{height:.1f}px;'
        f'display:flex;flex-direction:column;justify-content:{valign};padding:3px 6px;overflow:hidden;'
        f'{fill_css}{border_css}{radius_css}{rot_css}">{text_html}</div>'
    )


def _find_chrome_binary() -> str | None:
    found = platform_utils.find_chromium_browser()
    if found and found.get("bin"):
        return found["bin"]
    return None


def _build_deck_html(prs, deck_dir: str, target_w: float = 1280.0) -> tuple[str, int, int, str]:
    theme_colors = _extract_theme_colors(prs)
    raw_w = max(1.0, (prs.slide_width or 12192000) / EMU_PER_PX)
    raw_h = max(1.0, (prs.slide_height or 6858000) / EMU_PER_PX)
    scale = target_w / raw_w
    w_px = round(target_w)
    h_px = max(360, round(raw_h * scale))

    assets_dir = os.path.join(deck_dir, "_assets")
    os.makedirs(assets_dir, exist_ok=True)
    asset_ctx = {"dir": assets_dir, "cache": {}}

    pages_html = []
    for slide in prs.slides:
        bg_css = _resolve_slide_bg_css(slide, theme_colors, asset_ctx)
        layers = []
        holders = [slide.slide_layout]
        try:
            holders.insert(0, slide.slide_layout.slide_master)
        except Exception:
            pass
        for holder in holders:
            try:
                for sh in holder.shapes:
                    if getattr(sh, "is_placeholder", False):
                        continue
                    layers.append(_render_shape_html(sh, holder.part, scale, theme_colors, asset_ctx))
            except Exception:
                pass
        for sh in slide.shapes:
            layers.append(_render_shape_html(sh, slide.part, scale, theme_colors, asset_ctx))
        pages_html.append(
            f'<section class="slide-page" style="width:{w_px}px;height:{h_px}px;{bg_css}">{"".join(layers)}</section>'
        )

    doc = f"""<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="UTF-8" />
<style>
  @page {{ size: {w_px}px {h_px}px; margin: 0; }}
  * {{ box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }}
  html, body {{ margin: 0; padding: 0; background: #000; color: #0f172a; font-family: "Inter", -apple-system, BlinkMacSystemFont, sans-serif; }}
  .slide-page {{ position: relative; overflow: hidden; page-break-after: always; break-after: page; }}
  .slide-page:last-child {{ page-break-after: auto; break-after: auto; }}
</style>
</head>
<body>
{"".join(pages_html)}
<script>
document.querySelectorAll('.pptx-box[data-autofit="1"]').forEach((box) => {{
  const spans = Array.from(box.querySelectorAll('span'));
  let ratio = 1.0;
  while (ratio > 0.35 && (box.scrollHeight > box.clientHeight + 2 || box.scrollWidth > box.clientWidth + 2)) {{
    ratio *= 0.92;
    spans.forEach((sp) => {{
      const base = parseFloat(sp.dataset.basePx || sp.style.fontSize || '18');
      if (!sp.dataset.basePx) sp.dataset.basePx = String(base);
      sp.style.fontSize = Math.max(8, base * ratio).toFixed(1) + 'px';
    }});
  }}
}});
</script>
</body>
</html>"""
    return doc, w_px, h_px, assets_dir


def render_pptx_free(pptx_path: str, deck_dir: str, deck_id: str, pdf_renderer_fn, pillow_fallback_fn) -> tuple[list[str], str]:
    """
    Renderiza un .pptx a imágenes PNG HD sin Microsoft Office:
    1) Chrome headless -> PDF -> PyMuPDF (sin abrir ventanas externas)
    2) Playwright Chromium capturando cada diapositiva si Chrome no responde
    3) Respaldo offline Pillow como último recurso
    """
    import urllib.parse
    from pptx import Presentation

    prs = Presentation(pptx_path)
    if not len(prs.slides):
        return [], "empty"

    html_doc, w_px, h_px, assets_dir = _build_deck_html(prs, deck_dir, target_w=1280.0)
    tmp_html = os.path.join(deck_dir, "_slides.html")
    tmp_pdf = os.path.join(deck_dir, "deck_rendered.pdf")
    with open(tmp_html, "w", encoding="utf-8") as f:
        f.write(html_doc)

    def _cleanup_tmp():
        for p in (tmp_html, tmp_pdf):
            try:
                if os.path.exists(p):
                    os.remove(p)
            except Exception:
                pass
        shutil.rmtree(assets_dir, ignore_errors=True)

    chrome_bin = _find_chrome_binary()
    if chrome_bin:
        chrome_profile_dir = tempfile.mkdtemp(prefix="proyekmedia_chrome_prof_")
        try:
            file_uri = "file://" + urllib.parse.quote(tmp_html)
            res = subprocess.run(
                [
                    chrome_bin,
                    "--headless=new",
                    "--disable-gpu",
                    "--no-sandbox",
                    "--no-first-run",
                    "--no-default-browser-check",
                    "--disable-extensions",
                    "--disable-background-networking",
                    f"--user-data-dir={chrome_profile_dir}",
                    "--no-pdf-header-footer",
                    f"--print-to-pdf={tmp_pdf}",
                    file_uri,
                ],
                capture_output=True,
                text=True,
                timeout=180,
                **platform_utils.popen_silent_kwargs(),
            )
            if res.returncode == 0 and os.path.exists(tmp_pdf) and os.path.getsize(tmp_pdf) > 512:
                slides = pdf_renderer_fn(tmp_pdf, deck_dir, deck_id)
                if slides:
                    _cleanup_tmp()
                    return slides, "pptx-chrome-free"
        except Exception:
            pass
        finally:
            shutil.rmtree(chrome_profile_dir, ignore_errors=True)

    # Segundo motor gratuito sin Office: Playwright Chromium capturando cada diapositiva
    try:
        from playwright.sync_api import sync_playwright

        slides = []
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            page = browser.new_page(viewport={"width": w_px, "height": h_px}, device_scale_factor=1.25)
            page.goto("file://" + urllib.parse.quote(tmp_html), wait_until="load")
            loc = page.locator(".slide-page")
            total = loc.count()
            for i in range(total):
                fname = f"slide_{i + 1:03d}.png"
                loc.nth(i).screenshot(path=os.path.join(deck_dir, fname))
                slides.append(f"/presentaciones/{urllib.parse.quote(deck_id)}/{fname}")
            browser.close()
        if slides:
            _cleanup_tmp()
            return slides, "pptx-chromium-free"
    except Exception:
        pass

    _cleanup_tmp()
    return pillow_fallback_fn(pptx_path, deck_dir, deck_id), "python-pptx-fallback"
