"""Generador QR ISO/IEC 18004 puro en Python (sin dependencias externas) -> SVG offline."""

from __future__ import annotations

import html
import math

# Tablas ISO/IEC 18004 para Versiones 1..10 en Nivel M (15% corrección) y fallback L (7%)
# Formato: (total_cw, ec_per_block, g1_blocks, g1_data, g2_blocks, g2_data)
_EC_TABLE_M = {
    1: (26, 10, 1, 16, 0, 0),
    2: (44, 16, 1, 28, 0, 0),
    3: (70, 26, 1, 44, 0, 0),
    4: (100, 18, 2, 32, 0, 0),
    5: (134, 24, 2, 43, 0, 0),
    6: (172, 16, 4, 27, 0, 0),
    7: (196, 18, 4, 31, 0, 0),
    8: (242, 22, 2, 38, 2, 39),
    9: (292, 22, 3, 36, 2, 37),
    10: (346, 26, 4, 43, 1, 44),
}

_EC_TABLE_L = {
    1: (26, 7, 1, 19, 0, 0),
    2: (44, 10, 1, 34, 0, 0),
    3: (70, 15, 1, 55, 0, 0),
    4: (100, 20, 1, 80, 0, 0),
    5: (134, 26, 1, 108, 0, 0),
    6: (172, 18, 2, 68, 0, 0),
    7: (196, 20, 2, 78, 0, 0),
    8: (242, 24, 2, 97, 0, 0),
    9: (292, 30, 2, 116, 0, 0),
    10: (346, 18, 2, 68, 2, 69),
}

_ALIGN_POS = {
    1: (),
    2: (6, 18),
    3: (6, 22),
    4: (6, 26),
    5: (6, 30),
    6: (6, 34),
    7: (6, 22, 38),
    8: (6, 24, 42),
    9: (6, 26, 46),
    10: (6, 28, 50),
}

_REMAINDER_BITS = {1: 0, 2: 7, 3: 7, 4: 7, 5: 7, 6: 7, 7: 0, 8: 0, 9: 0, 10: 0}

# Tablas GF(256) con polinomio primitivo x^8 + x^4 + x^3 + x^2 + 1 (0x11D)
_GF_EXP = [0] * 512
_GF_LOG = [0] * 256
_val = 1
for _i in range(255):
    _GF_EXP[_i] = _val
    _GF_LOG[_val] = _i
    _val <<= 1
    if _val & 0x100:
        _val ^= 0x11D
for _i in range(255, 512):
    _GF_EXP[_i] = _GF_EXP[_i - 255]


def _gf_mul(a: int, b: int) -> int:
    if a == 0 or b == 0:
        return 0
    return _GF_EXP[_GF_LOG[a] + _GF_LOG[b]]


def _rs_generator(ec_len: int) -> list[int]:
    poly = [1]
    for i in range(ec_len):
        factor = [1, _GF_EXP[i]]
        res = [0] * (len(poly) + 1)
        for pi, pv in enumerate(poly):
            for fi, fv in enumerate(factor):
                res[pi + fi] ^= _gf_mul(pv, fv)
        poly = res
    return poly


def _rs_remainder(data: list[int], ec_len: int) -> list[int]:
    gen = _rs_generator(ec_len)
    buf = list(data) + [0] * ec_len
    for i in range(len(data)):
        coef = buf[i]
        if coef != 0:
            for j in range(1, len(gen)):
                buf[i + j] ^= _gf_mul(gen[j], coef)
    return buf[len(data):]


def _bch_format(ecc_bits: int, mask: int) -> int:
    data = (ecc_bits << 3) | mask
    rem = data << 10
    gen = 0x537
    for shift in range(4, -1, -1):
        if rem & (1 << (shift + 10)):
            rem ^= gen << shift
    return ((data << 10) | rem) ^ 0x5412


def _bch_version(version: int) -> int:
    rem = version << 12
    gen = 0x1F25
    for shift in range(5, -1, -1):
        if rem & (1 << (shift + 12)):
            rem ^= gen << shift
    return (version << 12) | rem


def _pick_version_and_level(byte_len: int) -> tuple[int, str, tuple[int, int, int, int, int, int]]:
    for ver in range(1, 11):
        row = _EC_TABLE_M[ver]
        data_cap = row[2] * row[3] + row[4] * row[5]
        hdr_bits = 4 + (8 if ver <= 9 else 16)
        usable_bytes = (data_cap * 8 - hdr_bits) // 8
        if byte_len <= usable_bytes:
            return ver, "M", row
    for ver in range(1, 11):
        row = _EC_TABLE_L[ver]
        data_cap = row[2] * row[3] + row[4] * row[5]
        hdr_bits = 4 + (8 if ver <= 9 else 16)
        usable_bytes = (data_cap * 8 - hdr_bits) // 8
        if byte_len <= usable_bytes:
            return ver, "L", row
    raise ValueError("Texto demasiado largo para QR v1-v10")


def _encode_data_bits(raw: bytes, ver: int, total_data_cw: int) -> list[int]:
    bits: list[int] = []

    def push_bits(val: int, width: int) -> None:
        for shift in range(width - 1, -1, -1):
            bits.append((val >> shift) & 1)

    push_bits(0b0100, 4)  # Modo Byte
    push_bits(len(raw), 8 if ver <= 9 else 16)
    for b in raw:
        push_bits(b, 8)

    cap_bits = total_data_cw * 8
    term_len = min(4, cap_bits - len(bits))
    bits.extend([0] * term_len)
    while len(bits) % 8 != 0:
        bits.append(0)

    cw: list[int] = []
    for i in range(0, len(bits), 8):
        byte_val = 0
        for b in bits[i : i + 8]:
            byte_val = (byte_val << 1) | b
        cw.append(byte_val)

    pad_cycle = (0xEC, 0x11)
    idx = 0
    while len(cw) < total_data_cw:
        cw.append(pad_cycle[idx & 1])
        idx += 1
    return cw


def _interleave(data_cw: list[int], row: tuple[int, int, int, int, int, int], ver: int) -> list[int]:
    _, ec_len, g1_b, g1_d, g2_b, g2_d = row
    data_blocks: list[list[int]] = []
    ec_blocks: list[list[int]] = []
    pos = 0
    for count, size in ((g1_b, g1_d), (g2_b, g2_d)):
        for _ in range(count):
            blk = data_cw[pos : pos + size]
            pos += size
            data_blocks.append(blk)
            ec_blocks.append(_rs_remainder(blk, ec_len))

    final_cw: list[int] = []
    max_d = max(len(b) for b in data_blocks)
    for i in range(max_d):
        for blk in data_blocks:
            if i < len(blk):
                final_cw.append(blk[i])
    for i in range(ec_len):
        for blk in ec_blocks:
            final_cw.append(blk[i])

    out_bits: list[int] = []
    for byte_val in final_cw:
        for shift in range(7, -1, -1):
            out_bits.append((byte_val >> shift) & 1)
    out_bits.extend([0] * _REMAINDER_BITS[ver])
    return out_bits


def _build_base_matrix(ver: int) -> tuple[list[list[int | None]], list[list[bool]]]:
    size = ver * 4 + 17
    mat: list[list[int | None]] = [[None] * size for _ in range(size)]
    func: list[list[bool]] = [[False] * size for _ in range(size)]

    def set_fn(r: int, c: int, val: int) -> None:
        if 0 <= r < size and 0 <= c < size:
            mat[r][c] = val
            func[r][c] = True

    def draw_finder(top: int, left: int) -> None:
        for dr in range(-1, 8):
            for dc in range(-1, 8):
                r, c = top + dr, left + dc
                if not (0 <= r < size and 0 <= c < size):
                    continue
                if dr in (-1, 7) or dc in (-1, 7):
                    set_fn(r, c, 0)
                elif dr in (0, 6) or dc in (0, 6) or (2 <= dr <= 4 and 2 <= dc <= 4):
                    set_fn(r, c, 1)
                else:
                    set_fn(r, c, 0)

    draw_finder(0, 0)
    draw_finder(0, size - 7)
    draw_finder(size - 7, 0)

    # Patrones de alineamiento
    coords = _ALIGN_POS[ver]
    for r0 in coords:
        for c0 in coords:
            if (r0 <= 8 and c0 <= 8) or (r0 <= 8 and c0 >= size - 9) or (r0 >= size - 9 and c0 <= 8):
                continue
            for dr in range(-2, 3):
                for dc in range(-2, 3):
                    val = 1 if (abs(dr) == 2 or abs(dc) == 2 or (dr == 0 and dc == 0)) else 0
                    set_fn(r0 + dr, c0 + dc, val)

    # Patrones de sincronía
    for i in range(8, size - 8):
        bit = 1 if (i % 2 == 0) else 0
        if not func[6][i]:
            set_fn(6, i, bit)
        if not func[i][6]:
            set_fn(i, 6, bit)

    # Módulo oscuro obligatorio
    set_fn(size - 8, 8, 1)

    # Reservar áreas de información de formato
    for i in range(9):
        if i != 6:
            func[8][i] = True
            func[i][8] = True
    for i in range(8):
        func[8][size - 1 - i] = True
        if i < 7:
            func[size - 1 - i][8] = True

    # Información de versión (>= 7)
    if ver >= 7:
        vbits = _bch_version(ver)
        for i in range(18):
            bit = (vbits >> i) & 1
            a, b = size - 11 + (i % 3), i // 3
            set_fn(a, b, bit)
            set_fn(b, a, bit)

    return mat, func


def _place_bits(mat: list[list[int | None]], func: list[list[bool]], bits: list[int]) -> None:
    size = len(mat)
    bi = 0
    col = size - 1
    upward = True
    while col > 0:
        if col == 6:
            col -= 1
        rows = range(size - 1, -1, -1) if upward else range(size)
        for r in rows:
            for dc in (0, -1):
                c = col + dc
                if not func[r][c]:
                    mat[r][c] = bits[bi] if bi < len(bits) else 0
                    bi += 1
        upward = not upward
        col -= 2


def _mask_cond(mask: int, r: int, c: int) -> bool:
    if mask == 0:
        return (r + c) % 2 == 0
    if mask == 1:
        return r % 2 == 0
    if mask == 2:
        return c % 3 == 0
    if mask == 3:
        return (r + c) % 3 == 0
    if mask == 4:
        return ((r // 2) + (c // 3)) % 2 == 0
    if mask == 5:
        return ((r * c) % 2 + (r * c) % 3) == 0
    if mask == 6:
        return (((r * c) % 2) + ((r * c) % 3)) % 2 == 0
    return (((r + c) % 2) + ((r * c) % 3)) % 2 == 0


def _apply_format(mat: list[list[int]], ecc_bits: int, mask: int) -> None:
    size = len(mat)
    fmt = _bch_format(ecc_bits, mask)
    for i in range(15):
        bit = (fmt >> i) & 1
        # Copia 1 (superior izquierda: col 8 de arriba a abajo = bits 0..7, fila 8 derecha->izq = bits 8..14)
        if i < 6:
            mat[i][8] = bit
        elif i == 6:
            mat[7][8] = bit
        elif i == 7:
            mat[8][8] = bit
        elif i == 8:
            mat[8][7] = bit
        else:
            mat[8][14 - i] = bit
        # Copia 2 (fila 8 derecha->izq = bits 0..7, col 8 de abajo a arriba = bits 8..14)
        if i < 8:
            mat[8][size - 1 - i] = bit
        else:
            mat[size - 15 + i][8] = bit


def _penalty(mat: list[list[int]]) -> int:
    size = len(mat)
    score = 0

    # N1: 5+ módulos iguales consecutivos en fila/columna
    for r in range(size):
        run_c = mat[r][0]
        run_l = 1
        for c in range(1, size):
            if mat[r][c] == run_c:
                run_l += 1
            else:
                if run_l >= 5:
                    score += 3 + (run_l - 5)
                run_c = mat[r][c]
                run_l = 1
        if run_l >= 5:
            score += 3 + (run_l - 5)

    for c in range(size):
        run_c = mat[0][c]
        run_l = 1
        for r in range(1, size):
            if mat[r][c] == run_c:
                run_l += 1
            else:
                if run_l >= 5:
                    score += 3 + (run_l - 5)
                run_c = mat[r][c]
                run_l = 1
        if run_l >= 5:
            score += 3 + (run_l - 5)

    # N2: bloques 2x2 iguales
    for r in range(size - 1):
        for c in range(size - 1):
            v = mat[r][c]
            if mat[r][c + 1] == v and mat[r + 1][c] == v and mat[r + 1][c + 1] == v:
                score += 3

    # N3: patrones tipo finder 1011101 + 4 claros antes o después
    pat1 = (1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0)
    pat2 = (0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1)
    for r in range(size):
        row = mat[r]
        for c in range(size - 10):
            seg = tuple(row[c : c + 11])
            if seg == pat1 or seg == pat2:
                score += 40
    for c in range(size):
        for r in range(size - 10):
            seg = tuple(mat[r + k][c] for k in range(11))
            if seg == pat1 or seg == pat2:
                score += 40

    # N4: proporción de módulos oscuros respecto a 50%
    dark = sum(sum(row) for row in mat)
    total = size * size
    pct = (dark * 100) / total
    prev5 = int(math.floor(pct / 5.0) * 5)
    next5 = int(math.ceil(pct / 5.0) * 5)
    score += min(abs(prev5 - 50) // 5, abs(next5 - 50) // 5) * 10
    return score


def make_qr_matrix(text: str) -> list[list[int]]:
    raw = text.encode("utf-8")
    ver, level, row = _pick_version_and_level(len(raw))
    ecc_bits = 0b00 if level == "M" else 0b01
    total_data_cw = row[2] * row[3] + row[4] * row[5]
    data_cw = _encode_data_bits(raw, ver, total_data_cw)
    bits = _interleave(data_cw, row, ver)

    base_mat, func = _build_base_matrix(ver)
    _place_bits(base_mat, func, bits)
    size = len(base_mat)

    best_mat: list[list[int]] | None = None
    best_score = 10**9
    for mask in range(8):
        cand: list[list[int]] = [
            [
                int(base_mat[r][c] or 0) if func[r][c] else (int(base_mat[r][c] or 0) ^ (1 if _mask_cond(mask, r, c) else 0))
                for c in range(size)
            ]
            for r in range(size)
        ]
        _apply_format(cand, ecc_bits, mask)
        sc = _penalty(cand)
        if sc < best_score:
            best_score = sc
            best_mat = cand

    assert best_mat is not None
    return best_mat


def make_qr_svg(text: str, box_px: int = 188, border: int = 4) -> str:
    mat = make_qr_matrix(text)
    n = len(mat)
    vb = n + border * 2
    parts = []
    for r in range(n):
        for c in range(n):
            if mat[r][c]:
                parts.append(f"M{c + border},{r + border}h1v1h-1z")
    d = "".join(parts)
    safe_label = html.escape(text, quote=True)
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {vb} {vb}" '
        f'width="{box_px}" height="{box_px}" shape-rendering="crispEdges" '
        f'role="img" aria-label="Código QR: {safe_label}">'
        f'<rect width="{vb}" height="{vb}" fill="#ffffff"/>'
        f'<path d="{d}" fill="#0f172a"/>'
        f"</svg>"
    )
