"""Corrector ortográfico interno (ES Latinoamérica + EN) y normalizador de
mayúsculas reverenciales/divinidad exclusivo para letras de cantos.

Características:
- 100% offline y determinista (Mac + Windows).
- Construye léxico combinado español (Biblia + repertorio adoración/LatAm) + inglés.
- Reglas contextuales para nombres propios de Dios, títulos compuestos, adjetivos
  atribuidos a la deidad y posesivos/pronombres reverenciales ("Su gloria",
  "Tu presencia", "a Él", "Jesús", "Espíritu Santo", "His glory", "Lord").
- Devuelve una lista revisable de cambios (checked=True/False) con ubicación exacta
  para aplicar solo en Cantos sin tocar Biblia ni Bosquejos.
"""

from __future__ import annotations

import difflib
import os
import re
import sqlite3
import threading
import unicodedata
from typing import Any

_LEXICON_LOCK = threading.Lock()
_CACHED_LEXICON: dict[str, Any] | None = None

# Palabras donde quitar o poner tilde cambia sentido/tiempo verbal: nunca auto-acentuación ciega
AMBIGUOUS_ACCENT_BASES = {
    "aun", "como", "cuando", "cuanto", "cual", "cuan", "de", "donde", "el", "en",
    "es", "esta", "este", "esto", "mas", "mi", "o", "por", "porque", "que", "quien",
    "se", "si", "solo", "su", "te", "ti", "tu", "ya", "canto", "amo", "oro", "lloro",
    "clamo", "alabo", "adoro", "doy", "busco", "miro", "paso", "peso", "piso", "rio",
    "vino", "santo", "sabio", "hacia", "esta", "estas", "estan", "estoy", "sera",
    "hablo", "camino", "termino", "reino", "triunfo", "libre", "obra", "lleva",
    "toma", "llama", "sana", "salva", "viva", "viven", "guia", "envia", "confia",
    "espere", "espero", "entre", "sobre", "bajo", "para", "hacia", "medio", "mundo",
    "pueblo", "fuego", "cielo", "tiempo", "nuevo", "bueno", "ciego", "firme",
    "army", "fire", "lord", "holy", "king", "son", "live", "love", "sing", "came",
}

# Tildes faltantes muy frecuentes en letras de alabanza en español (no ambiguas)
DIRECT_ES_TYPOS: dict[str, str] = {
    "corazon": "corazón",
    "corazones": "corazones",
    "cancion": "canción",
    "adoracion": "adoración",
    "alabanza": "alabanza",
    "bendicion": "bendición",
    "salvacion": "salvación",
    "perdon": "perdón",
    "uncion": "unción",
    "oracion": "oración",
    "nacion": "nación",
    "exaltacion": "exaltación",
    "glorificacion": "glorificación",
    "consagracion": "consagración",
    "resurreccion": "resurrección",
    "redencion": "redención",
    "creacion": "creación",
    "generacion": "generación",
    "habitacion": "habitación",
    "manifestacion": "manifestación",
    "revelacion": "revelación",
    "sanacion": "sanación",
    "liberacion": "liberación",
    "restauracion": "restauración",
    "transformacion": "transformación",
    "humillacion": "humillación",
    "comunion": "comunión",
    "compasion": "compasión",
    "pasion": "pasión",
    "vision": "visión",
    "mision": "misión",
    "decision": "decisión",
    "razon": "razón",
    "espiritu": "espíritu",
    "musica": "música",
    "cantico": "cántico",
    "canticos": "cánticos",
    "angel": "ángel",
    "angeles": "ángeles",
    "arcangel": "arcángel",
    "arbol": "árbol",
    "arboles": "árboles",
    "lagrima": "lágrima",
    "lagrimas": "lágrimas",
    "lampara": "lámpara",
    "proposito": "propósito",
    "atmosfera": "atmósfera",
    "extasis": "éxtasis",
    "jubilo": "júbilo",
    "tambien": "también",
    "ademas": "además",
    "despues": "después",
    "detras": "detrás",
    "atras": "atrás",
    "aqui": "aquí",
    "alla": "allá",
    "alli": "allí",
    "asi": "así",
    "jamas": "jamás",
    "quizas": "quizás",
    "dia": "día",
    "dias": "días",
    "vacio": "vacío",
    "alegria": "alegría",
    "poderio": "poderío",
    "senoria": "señoría",
    "soberania": "soberanía",
    "compania": "compañía",
    "miseria": "miseria",
    "victoria": "victoria",
    "herencia": "herencia",
    "satanas": "Satanás",
    "belen": "Belén",
    "jerusalen": "Jerusalén",
    "sinai": "Sinaí",
    "isaias": "Isaías",
    "jeremias": "Jeremías",
    "elias": "Elías",
    "moises": "Moisés",
    "josue": "Josué",
    "abrahan": "Abrahán",
    "salomon": "Salomón",
    "gideon": "Gedeón",
    "maria": "María",
    "jose": "José",
    "lazaro": "Lázaro",
    "esteban": "Esteban",
    "judas": "Judas",
    "israel": "Israel",
    "sion": "Sión",
    "amen": "amén",
    "senor": "señor",
    "senores": "señores",
    "espanol": "español",
    "manana": "mañana",
    "sueno": "sueño",
    "dueno": "dueño",
    "pequeno": "pequeño",
    "pequena": "pequeña",
    "montana": "montaña",
    "montanas": "montañas",
    "enojado": "enojado",
    "reino": "reino",
    "fe": "fe",
    "unigenito": "unigénito",
    "primogenito": "primogénito",
    "principe": "príncipe",
    "altisimo": "altísimo",
}

DIRECT_EN_TYPOS: dict[str, str] = {
    "recieve": "receive",
    "beleive": "believe",
    "beutiful": "beautiful",
    "beautifull": "beautiful",
    "worhsip": "worship",
    "wroship": "worship",
    "worshp": "worship",
    "mighy": "mighty",
    "almighy": "almighty",
    "forver": "forever",
    "forevr": "forever",
    "thier": "their",
    "halleluja": "Hallelujah",
    "halleluyah": "Hallelujah",
    "alelujah": "Hallelujah",
    "praize": "praise",
    "glorify": "glorify",
    "gloirfy": "glorify",
    "savior": "Savior",
    "saviour": "Saviour",
    "messiah": "Messiah",
    "emmanuel": "Emmanuel",
    "immanuel": "Immanuel",
}

# Sustantivos y atributos divinos después de "su / sus / tu / tus / his / thy"
DIVINE_ATTR_ES = (
    "gloria|gracia|amor|poder|fuerza|fortaleza|trono|reino|nombre|palabra|voz|presencia|"
    "majestad|santidad|fidelidad|bondad|misericordia|perd[oó]n|salvaci[oó]n|unci[oó]n|fuego|"
    "luz|esp[ií]ritu|rostro|faz|mano|manos|brazo|brazos|pies|cruz|sangre|altar|santuario|"
    "templo|casa|voluntad|verdad|promesa|promesas|paz|gozo|victoria|hijo|cordero|gloriosa|tierna|"
    "santo\\s+esp[ií]ritu|santo\\s+nombre|preciosa\\s+sangre|gran\\s+amor|eterno\\s+amor"
)

DIVINE_ATTR_EN = (
    "glory|grace|love|power|strength|might|throne|kingdom|name|word|voice|presence|"
    "majesty|holiness|faithfulness|goodness|mercy|forgiveness|salvation|anointing|fire|"
    "light|spirit|face|hand|hands|arms|feet|cross|blood|altar|sanctuary|temple|house|"
    "will|truth|promise|promises|peace|joy|victory|son|lamb|holy\\s+spirit|holy\\s+name|precious\\s+blood"
)

COMMON_ES_WORSHIP_EXTRA = {
    "aleluya", "hosanna", "adorar", "adoramos", "adoro", "adorarte", "alabarte",
    "exaltar", "exaltarte", "exaltamos", "glorificar", "glorificamos", "glorificarte",
    "bendecimos", "bendecir", "proclamamos", "declaramos", "cantamos", "canto",
    "levantamos", "postrados", "rendidos", "rindo", "entrego", "ofrenda", "sacrificio",
    "avivamiento", "sobrenatural", "incomparable", "majestuoso", "majestuosa", "digno",
    "digna", "eterno", "eterna", "eternidad", "universo", "estrellas", "galaxias",
    "tormenta", "océano", "manantial", "refugio", "escudo", "victoria", "triunfo",
    "latidos", "clamor", "gratitud", "santuario", "corona", "calvario", "milagro",
    "milagros", "libertad", "sanidad", "sana", "salva", "vive", "reina", "reinas",
    "brilla", "brillas", "llena", "llenas", "fluye", "desciende", "derrama", "envía",
    "espíritu", "corazón", "canción", "adoración", "bendición", "unción", "perdón",
    "salvación", "oración", "nación", "pasión", "visión", "propósito", "atmósfera",
    "música", "cántico", "ángel", "ángeles", "lágrima", "lágrimas", "lámpara", "amén",
    "aquí", "allá", "allí", "así", "también", "además", "después", "jamás", "quizás",
    "señor", "jesús", "jesucristo", "cristo", "dios", "padre", "cordero", "redentor",
    "salvador", "creador", "todopoderoso", "omnipotente", "altísimo", "emanuel", "mesías",
    "jehová", "yahvé", "adonai", "elohim", "satanás", "israel", "jerusalén", "sión",
    "te", "ti", "tú", "tu", "tus", "su", "sus", "él", "ella", "ellos", "yo", "me", "mi",
    "mí", "nos", "nuestro", "nuestra", "nuestros", "nuestras", "por", "para", "con",
    "sin", "sobre", "bajo", "ante", "entre", "desde", "hasta", "hacia", "como", "que",
    "qué", "quién", "quien", "cuando", "donde", "siempre", "nunca", "todo", "toda",
    "todos", "todas", "cada", "solo", "sólo", "hoy", "ayer", "mañana", "noche", "día",
    "días", "vida", "vidas", "alma", "almas", "mente", "ser", "eres", "soy", "somos",
    "son", "es", "fue", "fui", "será", "serás", "hay", "habrá", "tiene", "tienes",
    "quiero", "puedo", "puedes", "ven", "vuelve", "quédate", "tócame", "lléname",
    "guíame", "sáname", "cámbiame", "abrázame", "escúchame", "líbrame", "levantaré",
    "cantaré", "adoraré", "exaltaré", "confiaré", "esperaré", "amaré", "seguiré",
}

COMMON_EN_WORSHIP = {
    "god", "jesus", "christ", "lord", "holy", "spirit", "ghost", "father", "son",
    "lamb", "king", "kings", "lords", "savior", "saviour", "redeemer", "creator",
    "almighty", "emmanuel", "immanuel", "messiah", "jehovah", "yahweh", "hallelujah",
    "alleluia", "hosanna", "amen", "praise", "worship", "glory", "glorify", "grace",
    "mercy", "love", "forever", "always", "never", "eternal", "eternity", "throne",
    "kingdom", "reign", "reigns", "name", "above", "all", "names", "worthy", "majesty",
    "power", "mighty", "strong", "strength", "fortress", "refuge", "shield", "rock",
    "cross", "blood", "grace", "sacred", "precious", "faith", "faithful", "faithfulness",
    "hope", "peace", "joy", "light", "shines", "shine", "heaven", "heavens", "earth",
    "heart", "soul", "mind", "voice", "sing", "singing", "song", "songs", "hands",
    "lift", "lifted", "raise", "high", "bow", "down", "kneel", "stand", "trust",
    "believe", "receive", "broken", "healed", "healing", "saved", "salvation", "set",
    "free", "freedom", "chains", "gone", "victory", "miracle", "wonder", "wonders",
    "awesome", "great", "greater", "higher", "deeper", "closer", "near", "presence",
    "anointing", "fire", "rain", "wind", "river", "ocean", "mountains", "valleys",
    "you", "your", "yours", "he", "him", "his", "thy", "thee", "thou", "we", "our",
    "us", "i", "my", "me", "the", "a", "an", "and", "or", "but", "for", "with", "in",
    "on", "at", "to", "unto", "of", "from", "by", "that", "this", "who", "whom",
    "is", "are", "was", "were", "be", "been", "being", "will", "shall", "can", "could",
    "let", "come", "comes", "came", "give", "given", "take", "hold", "stay", "still",
    "live", "lives", "alive", "dead", "rise", "risen", "one", "only", "true", "good",
    "beautiful", "wonderful", "perfect", "righteous", "righteousness", "holiness",
    "goodness", "their", "there", "they", "them", "she", "her", "it", "its",
}


def strip_accents(word: str) -> str:
    nfkd = unicodedata.normalize("NFD", word)
    return "".join(ch for ch in nfkd if not unicodedata.combining(ch))


def _build_lexicons(db_path: str | None = None) -> dict[str, Any]:
    es_words: set[str] = set(COMMON_ES_WORSHIP_EXTRA)
    es_words.update(DIRECT_ES_TYPOS.values())
    en_words: set[str] = set(COMMON_EN_WORSHIP)
    en_words.update(v.lower() for v in DIRECT_EN_TYPOS.values())

    # 1) Diccionario inglés del sistema en macOS/Linux si existe (/usr/share/dict/words)
    sys_dict = "/usr/share/dict/words"
    if os.path.isfile(sys_dict):
        try:
            with open(sys_dict, "r", encoding="utf-8", errors="ignore") as fh:
                for ln in fh:
                    w = ln.strip()
                    if 2 <= len(w) <= 22 and w.isalpha() and w.islower():
                        en_words.add(w)
        except Exception:
            pass

    # 2) Léxico español real desde la base de Biblias y Cantos instalada en SQLite
    if db_path and os.path.isfile(db_path):
        try:
            conn = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
            try:
                counts: dict[str, int] = {}
                for (txt,) in conn.execute("SELECT text FROM bible_verses"):
                    for w in re.findall(r"[a-zA-ZáéíóúüñÁÉÍÓÚÜÑ]{2,}", txt or ""):
                        lw = w.lower()
                        counts[lw] = counts.get(lw, 0) + 1
                for lw, cnt in counts.items():
                    if cnt >= 2:
                        es_words.add(lw)
                for (lyr,) in conn.execute("SELECT lyrics FROM songs"):
                    for w in re.findall(r"[a-zA-ZáéíóúüñÁÉÍÓÚÜÑ]{2,}", lyr or ""):
                        if re.search(r"[áéíóúüñ]", w.lower()):
                            es_words.add(w.lower())
            finally:
                conn.close()
        except Exception:
            pass

    # Índice de restauración de acentos (solo palabras no ambiguas)
    accent_map: dict[str, str] = {}
    for w in es_words:
        if any(ch in w for ch in "áéíóúü"):
            base = strip_accents(w)
            if base not in AMBIGUOUS_ACCENT_BASES and base not in es_words:
                accent_map.setdefault(base, w)
    for k, v in DIRECT_ES_TYPOS.items():
        if k not in AMBIGUOUS_ACCENT_BASES:
            accent_map[k] = v

    all_lower = {w.lower() for w in es_words} | en_words
    return {
        "es_words": es_words,
        "en_words": en_words,
        "all_lower": all_lower,
        "accent_map": accent_map,
    }


def get_lexicons(db_path: str | None = None) -> dict[str, Any]:
    global _CACHED_LEXICON
    with _LEXICON_LOCK:
        if _CACHED_LEXICON is None:
            _CACHED_LEXICON = _build_lexicons(db_path=db_path)
        return _CACHED_LEXICON


def _line_is_english(line: str, en_words: set[str], es_words: set[str]) -> bool:
    tokens = [t.lower() for t in re.findall(r"[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]+", line or "")]
    if not tokens:
        return False
    en_hits = sum(1 for t in tokens if t in en_words and t not in es_words)
    es_hits = sum(1 for t in tokens if t in es_words and t not in en_words)
    return en_hits > es_hits and en_hits >= 1


def _is_all_caps(s: str) -> bool:
    letters = [c for c in s if c.isalpha()]
    return len(letters) >= 2 and all(c.isupper() for c in letters)


def _match_case_like(src: str, target: str) -> str:
    if _is_all_caps(src):
        return target.upper()
    if src and src[0].isupper():
        return target[0].upper() + target[1:] if target else target
    return target


def _collect_divinity_issues(text: str, target: str, en_words: set[str], es_words: set[str]) -> list[dict[str, Any]]:
    issues: list[dict[str, Any]] = []
    used_spans: list[tuple[int, int]] = []

    def _overlaps(a: int, b: int) -> bool:
        return any(not (b <= ua or a >= ub) for ua, ub in used_spans)

    def _add(start: int, end: int, suggested: str, reason: str, checked: bool = True) -> None:
        orig = text[start:end]
        if orig == suggested or _is_all_caps(orig) or _overlaps(start, end):
            return
        line_no = text[:start].count("\n") + 1
        line_start = text.rfind("\n", 0, start) + 1
        line_end = text.find("\n", end)
        if line_end == -1:
            line_end = len(text)
        used_spans.append((start, end))
        issues.append({
            "id": f"{target}:{start}:{end}",
            "target": target,
            "kind": "divinidad",
            "line": line_no,
            "start": start,
            "end": end,
            "original": orig,
            "suggested": suggested,
            "alternatives": [suggested],
            "reason": reason,
            "checked": checked,
            "snippet": text[line_start:line_end].strip()[:120],
        })

    # A. Frases y títulos compuestos de Dios (ordenados de más largos a cortos)
    compound_rules = [
        (r"\besp[ií]ritu\s+santo\b", "Espíritu Santo", "Nombre propio de la Divinidad"),
        (r"\besp[ií]ritu\s+de\s+dios\b", "Espíritu de Dios", "Título compuesto de la Divinidad"),
        (r"\brey\s+de\s+reyes\b", "Rey de Reyes", "Título de Cristo / Dios en mayúscula"),
        (r"\bse[nñ]or\s+de\s+se[nñ]ores\b", "Señor de Señores", "Título de Cristo / Dios en mayúscula"),
        (r"\bcordero\s+de\s+dios\b", "Cordero de Dios", "Título de Cristo en mayúscula"),
        (r"\bhijo\s+de\s+dios\b", "Hijo de Dios", "Título de Cristo en mayúscula"),
        (r"\bpr[ií]ncipe\s+de\s+paz\b", "Príncipe de Paz", "Título mesiánico en mayúscula"),
        (r"\ble[oó]n\s+de\s+jud[aá]\b", "León de Judá", "Título bíblico de Cristo en mayúscula"),
        (r"\balfa\s+y\s+omega\b", "Alfa y Omega", "Título divino en mayúscula"),
        (r"\bpadre\s+celestial\b", "Padre Celestial", "Título de Dios en mayúscula"),
        (r"\bsanto\s+esp[ií]ritu\b", "Santo Espíritu", "Título del Espíritu Santo en mayúscula"),
        (r"\bholy\s+spirit\b", "Holy Spirit", "Divine proper name capitalized"),
        (r"\bholy\s+ghost\b", "Holy Ghost", "Divine proper name capitalized"),
        (r"\bking\s+of\s+kings\b", "King of Kings", "Divine title capitalized"),
        (r"\blord\s+of\s+lords\b", "Lord of Lords", "Divine title capitalized"),
        (r"\blamb\s+of\s+god\b", "Lamb of God", "Divine title capitalized"),
        (r"\bprince\s+of\s+peace\b", "Prince of Peace", "Divine title capitalized"),
    ]
    for pat, repl, reason in compound_rules:
        for m in re.finditer(pat, text, re.IGNORECASE):
            _add(m.start(), m.end(), repl, reason)

    # B. Adjetivos y títulos atribuidos directamente a Dios ("Dios fiel", "mi Rey", "buen Pastor")
    adj_rules = [
        (r"\b(Dios|Señor|Se[nñ]or|Rey|Padre)\s+(eterno|fiel|soberano|santo|justo|poderoso|bueno|vivo|verdadero|excelso|alt[ií]simo|grandioso)\b",
         lambda m: f"{m.group(1).replace('senor', 'Señor').replace('Senor', 'Señor').capitalize() if m.group(1).lower() in ('dios', 'rey', 'padre') else 'Señor'} {m.group(2).capitalize().replace('altisimo', 'Altísimo').replace('Altisimo', 'Altísimo')}",
         "Adjetivo atribuido a la Divinidad"),
        (r"\b(mi|el|al|del|oh|gran|buen)\s+(se[nñ]or|rey|padre|pastor|salvador|redentor|creador|cordero|mes[ií]as)\b",
         lambda m: f"{m.group(1)} {m.group(2).replace('ñ', 'ñ').capitalize().replace('Mesias', 'Mesías').replace('Senor', 'Señor')}",
         "Título reverencial de Dios en mayúscula"),
        (r"\beres\s+(digno|santo|fiel|rey|se[nñ]or|dios|todopoderoso)\b",
         lambda m: f"eres {m.group(1).capitalize().replace('Senor', 'Señor')}",
         "Atributo directo aplicado a Dios"),
    ]
    for pat, repl_fn, reason in adj_rules:
        for m in re.finditer(pat, text, re.IGNORECASE):
            repl = repl_fn(m)
            # preservar mayúscula inicial si el primer grupo ya venía con mayúscula
            if m.group(1) and m.group(1)[0].isupper():
                repl = repl[0].upper() + repl[1:]
            _add(m.start(), m.end(), repl, reason)

    # C. Posesivos y pronombres reverenciales ES ("su gloria" -> "Su gloria", "a él" -> "a Él")
    pos_es_re = re.compile(rf"\b(sus?|tus?)\s+({DIVINE_ATTR_ES})\b", re.IGNORECASE)
    for m in pos_es_re.finditer(text):
        pos_w = m.group(1)
        attr_w = m.group(2)
        if pos_w[0].islower():
            _add(
                m.start(1),
                m.end(1),
                pos_w[0].upper() + pos_w[1:].lower(),
                f"Posesivo reverencial referido a Dios («… {attr_w}»)",
                checked=True,
            )
        if attr_w.lower() in ("espiritu", "espíritu", "hijo", "cordero") and attr_w[0].islower() and not _overlaps(m.start(2), m.end(2)):
            fixed_a = "Espíritu" if attr_w.lower().startswith("esp") else attr_w[0].upper() + attr_w[1:]
            _add(m.start(2), m.end(2), fixed_a, "Sustantivo divino en mayúscula", checked=True)

    pron_es_re = re.compile(
        r"\b(a|en|de|por|para|ante|con|hacia|sin|como)\s+(el|él|ti)\b",
        re.IGNORECASE,
    )
    for m in pron_es_re.finditer(text):
        prep = m.group(1)
        pr = m.group(2)
        low_pr = pr.lower()
        # "el" tras "en/de/a/por..." normalmente es artículo antes de sustantivo ("en el cielo"),
        # solo proponer Él si ya lleva tilde ("él") o si NO va seguido de sustantivo común ("en él," / "a él sea" / "por él.")
        after = text[m.end():m.end() + 18].lstrip()
        if low_pr == "él" and pr[0].islower():
            _add(m.start(2), m.end(2), "Él", "Pronombre reverencial referido a Dios", checked=True)
        elif low_pr == "el" and pr[0].islower() and (not after or after[0] in ",.;:!?)\n" or re.match(r"^(sea|viv|hay|tengo|conf|creo|soy|está|y\b)", after, re.I)):
            _add(m.start(2), m.end(2), "Él", "Pronombre reverencial (Él) referido a Dios", checked=True)
        elif low_pr == "ti" and pr[0].islower():
            _add(m.start(2), m.end(2), "Ti", "Pronombre reverencial referido a Dios", checked=True)

    # D. Posesivos/pronombres reverenciales EN ("his glory" -> "His glory", "to him" -> "to Him")
    pos_en_re = re.compile(rf"\b(his|thy)\s+({DIVINE_ATTR_EN})\b", re.IGNORECASE)
    for m in pos_en_re.finditer(text):
        pw, aw = m.group(1), m.group(2)
        if pw[0].islower():
            _add(m.start(1), m.end(1), pw[0].upper() + pw[1:].lower(), f"Reverential possessive («… {aw}»)")
        if aw.lower() in ("spirit", "son", "lamb") and aw[0].islower() and not _overlaps(m.start(2), m.end(2)):
            _add(m.start(2), m.end(2), aw[0].upper() + aw[1:].lower(), "Divine noun capitalized")

    pron_en_re = re.compile(r"\b(praise|worship|love|trust|thank|adore|unto|to|in|for|by|of|before|with)\s+(him|thee|thou)\b", re.IGNORECASE)
    for m in pron_en_re.finditer(text):
        pr = m.group(2)
        if pr[0].islower():
            _add(m.start(2), m.end(2), pr[0].upper() + pr[1:].lower(), "Reverential pronoun capitalized")

    # E. Nombres propios individuales de la Divinidad
    single_divine_es = {
        "dios": ("Dios", "Nombre propio de Dios en mayúscula"),
        "jesus": ("Jesús", "Nombre propio de Jesús con tilde y mayúscula"),
        "jesús": ("Jesús", "Nombre propio de Jesús en mayúscula"),
        "jesucristo": ("Jesucristo", "Nombre propio de Jesucristo en mayúscula"),
        "cristo": ("Cristo", "Nombre propio de Cristo en mayúscula"),
        "jehova": ("Jehová", "Nombre propio de Jehová con tilde y mayúscula"),
        "jehová": ("Jehová", "Nombre propio de Jehová en mayúscula"),
        "yahve": ("Yahvé", "Nombre propio de Yahvé con tilde y mayúscula"),
        "yahveh": ("Yahvé", "Nombre propio de Yahvé en mayúscula"),
        "yahvé": ("Yahvé", "Nombre propio de Yahvé en mayúscula"),
        "adonai": ("Adonai", "Nombre de Dios en mayúscula"),
        "elohim": ("Elohim", "Nombre de Dios en mayúscula"),
        "emanuel": ("Emanuel", "Nombre profético de Cristo en mayúscula"),
        "emmanuel": ("Emmanuel", "Divine name capitalized"),
        "mesias": ("Mesías", "Título mesiánico con tilde y mayúscula"),
        "mesías": ("Mesías", "Título mesiánico en mayúscula"),
        "todopoderoso": ("Todopoderoso", "Atributo/título de Dios en mayúscula"),
        "omnipotente": ("Omnipotente", "Atributo/título de Dios en mayúscula"),
        "altisimo": ("Altísimo", "Título de Dios con tilde y mayúscula"),
        "altísimo": ("Altísimo", "Título de Dios en mayúscula"),
        "señor": ("Señor", "Título de Dios en mayúscula"),
        "senor": ("Señor", "Título de Dios con ñ y mayúscula"),
        "yahweh": ("Yahweh", "Divine name capitalized"),
        "jehovah": ("Jehovah", "Divine name capitalized"),
        "christ": ("Christ", "Divine name capitalized"),
        "god": ("God", "Divine name capitalized"),
        "lord": ("Lord", "Divine title capitalized"),
        "almighty": ("Almighty", "Divine attribute capitalized"),
        "redeemer": ("Redeemer", "Divine title capitalized"),
        "savior": ("Savior", "Divine title capitalized"),
        "saviour": ("Saviour", "Divine title capitalized"),
    }

    for m in re.finditer(r"\b[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]+\b", text):
        raw = m.group(0)
        low = raw.lower()
        if low in single_divine_es and not _overlaps(m.start(), m.end()):
            canon, reason = single_divine_es[low]
            # En inglés, respetar "Jesus" sin tilde si la línea está escrita en inglés
            if low == "jesus":
                line_s = text.rfind("\n", 0, m.start()) + 1
                line_e = text.find("\n", m.end())
                line_txt = text[line_s:(len(text) if line_e == -1 else line_e)]
                if _line_is_english(line_txt, en_words, es_words):
                    canon = "Jesus"
                    reason = "Divine name capitalized"
            if raw != canon and not _is_all_caps(raw):
                # Para "señor" / "senor" y "god" / "lord", siempre sugerir mayúscula reverencial
                _add(m.start(), m.end(), canon, reason, checked=True)

    return issues, used_spans


def analyze_song_spelling(title: str, lyrics: str, db_path: str | None = None) -> dict[str, Any]:
    """Analiza título y letra de canto (ES LatAm + EN + reglas de divinidad)."""
    lex = get_lexicons(db_path=db_path)
    es_words: set[str] = lex["es_words"]
    en_words: set[str] = lex["en_words"]
    all_lower: set[str] = lex["all_lower"]
    accent_map: dict[str, str] = lex["accent_map"]
    fuzzy_vocab = sorted(w for w in all_lower if 3 <= len(w) <= 16)

    issues: list[dict[str, Any]] = []

    for target_name, text_val in (("title", str(title or "")), ("lyrics", str(lyrics or ""))):
        if not text_val.strip():
            continue
        div_issues, div_spans = _collect_divinity_issues(text_val, target_name, en_words, es_words)
        issues.extend(div_issues)

        def _span_taken(a: int, b: int) -> bool:
            return any(not (b <= ua or a >= ub) for ua, ub in div_spans)

        for m in re.finditer(r"\b[A-Za-zÁÉÍÓÚÜÑáéíóúüñ]{2,}\b", text_val):
            a, b = m.start(), m.end()
            if _span_taken(a, b):
                continue
            raw = m.group(0)
            if _is_all_caps(raw):
                continue
            low = raw.lower()
            line_no = text_val[:a].count("\n") + 1
            line_s = text_val.rfind("\n", 0, a) + 1
            line_e = text_val.find("\n", b)
            snippet = text_val[line_s:(len(text_val) if line_e == -1 else line_e)].strip()[:120]

            # 1. Errores directos conocidos en ES o EN
            if low in DIRECT_ES_TYPOS:
                repl = _match_case_like(raw, DIRECT_ES_TYPOS[low])
                if repl != raw:
                    div_spans.append((a, b))
                    issues.append({
                        "id": f"{target_name}:{a}:{b}",
                        "target": target_name,
                        "kind": "ortografia",
                        "line": line_no,
                        "start": a,
                        "end": b,
                        "original": raw,
                        "suggested": repl,
                        "alternatives": [repl],
                        "reason": "Ortografía / tilde en español",
                        "checked": True,
                        "snippet": snippet,
                    })
                continue

            if low in DIRECT_EN_TYPOS:
                repl = _match_case_like(raw, DIRECT_EN_TYPOS[low])
                if repl != raw:
                    div_spans.append((a, b))
                    issues.append({
                        "id": f"{target_name}:{a}:{b}",
                        "target": target_name,
                        "kind": "ortografia",
                        "line": line_no,
                        "start": a,
                        "end": b,
                        "original": raw,
                        "suggested": repl,
                        "alternatives": [repl],
                        "reason": "Ortografía en inglés",
                        "checked": True,
                        "snippet": snippet,
                    })
                continue

            # 2. Palabra válida en español o inglés
            if low in all_lower:
                continue

            # 3. Restauración automática por falta de tilde contra léxico canónico
            stripped = strip_accents(low)
            if stripped in accent_map:
                repl = _match_case_like(raw, accent_map[stripped])
                if repl != raw:
                    div_spans.append((a, b))
                    issues.append({
                        "id": f"{target_name}:{a}:{b}",
                        "target": target_name,
                        "kind": "ortografia",
                        "line": line_no,
                        "start": a,
                        "end": b,
                        "original": raw,
                        "suggested": repl,
                        "alternatives": [repl],
                        "reason": "Falta tilde ortográfica",
                        "checked": True,
                        "snippet": snippet,
                    })
                continue

            # 4. Nombres propios desconocidos con mayúscula inicial no al inicio de frase suelen ser lugares/autores:
            # aún así ofrecemos sugerencia sin marcarla por defecto (checked=False) para evitar falsos positivos.
            if len(low) >= 4:
                cands = difflib.get_close_matches(low, fuzzy_vocab, n=3, cutoff=0.80)
                if cands:
                    alts = [_match_case_like(raw, c) for c in cands]
                    div_spans.append((a, b))
                    issues.append({
                        "id": f"{target_name}:{a}:{b}",
                        "target": target_name,
                        "kind": "sugerencia",
                        "line": line_no,
                        "start": a,
                        "end": b,
                        "original": raw,
                        "suggested": alts[0],
                        "alternatives": alts,
                        "reason": "Posible error de escritura (revisar)",
                        "checked": False,
                        "snippet": snippet,
                    })

    issues.sort(key=lambda x: (0 if x["target"] == "title" else 1, x["start"]))
    div_cnt = sum(1 for i in issues if i["kind"] == "divinidad")
    ort_cnt = sum(1 for i in issues if i["kind"] == "ortografia")
    sug_cnt = sum(1 for i in issues if i["kind"] == "sugerencia")

    return {
        "ok": True,
        "issues": issues,
        "counts": {
            "total": len(issues),
            "divinidad": div_cnt,
            "ortografia": ort_cnt,
            "sugerencia": sug_cnt,
        },
    }
