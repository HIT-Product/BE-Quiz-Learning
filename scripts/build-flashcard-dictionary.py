"""Build the local dictionary from thichhoc-dict, ACoLi PanLex and a study glossary."""
import argparse
import json
import re
import tarfile
import unicodedata
import zipfile
from pathlib import Path

POS = {"n": "noun", "adj": "adj", "v": "verb", "adv": "adv"}
SEPARATORS = re.compile(r"[,;](?![^()]*\))")


def lexical_label(text):
    return (
        bool(text)
        and len(text) <= 100
        and any(char.isalpha() for char in text)
        and all(not char.isalpha() or "LATIN" in unicodedata.name(char, "") for char in text)
    )


def thichhoc_pairs(archive):
    rows = []
    with tarfile.open(archive, "r:gz") as bundle:
        for member in bundle:
            if not member.isfile() or "/dict-en-vi/data/entries/" not in member.name or not member.name.endswith(".jsonl"):
                continue
            with bundle.extractfile(member) as entries:
                for line in entries:
                    entry = json.loads(line)
                    use_entry(entry, rows)
    if not rows:
        raise ValueError("No thichhoc-dict entries in archive")
    rows.sort(key=lambda row: row[0])
    for _, entry in rows:
        yield entry


def use_entry(entry, rows):
    word = entry["headword"].strip()
    if not lexical_label(word):
        return
    pos = entry["pos"]
    descriptions = entry.get("senses_en", [])
    ipa = entry.get("pron")
    forms = list(dict.fromkeys(
        form.strip() for form in entry.get("inflections", [])
        if isinstance(form, str) and lexical_label(form.strip()) and form.casefold() != word.casefold()
    ))
    for sense, gloss in enumerate(entry.get("senses_vi", [])):
        if not isinstance(gloss, str):
            continue
        aliases = dict.fromkeys(value.strip().rstrip(".").strip() for value in SEPARATORS.split(gloss))
        for order, term in enumerate(filter(lexical_label, aliases)):
            translation = {"code": "vi", "word": term}
            if sense < len(descriptions) and descriptions[sense]:
                translation["sense"] = descriptions[sense]
            row = {
                "lang_code": "en",
                "word": word,
                "pos": POS.get(pos, pos),
                "dictionarySource": "thichhoc",
                "translations": [translation],
            }
            if forms:
                row["lookupForms"] = forms
                forms = []
            if isinstance(ipa, str) and ipa.strip():
                row["sounds"] = [{"ipa": ipa}]
            sort_key = (-(entry.get("freq") or 0), order, sense, list(POS).index(pos) if pos in POS else len(POS))
            rows.append((sort_key, row))


def panlex_pairs(archive):
    pairs = {}
    with zipfile.ZipFile(archive) as bundle, bundle.open("vi/vi-en.tsv") as entries:
        for line in entries:
            fields = line.decode("utf-8").rstrip("\r\n").split("\t")
            if len(fields) < 8 or not fields[0].endswith("@vi") or not fields[7].endswith("@en"):
                continue
            try:
                vi = json.loads(fields[0][:-3]).strip()
                en = json.loads(fields[7][:-3]).strip()
            except (json.JSONDecodeError, AttributeError):
                continue
            if not (lexical_label(en) and lexical_label(vi)):
                continue
            identity = (unicodedata.normalize("NFC", en).casefold(), unicodedata.normalize("NFC", vi).casefold())
            row, sources = pairs.setdefault(identity, ({"word": en, "vi": vi}, set()))
            sources.add(fields[1].split("#", 1)[0])
            if len(fields) > 8 and fields[8]:
                row.setdefault("pos", fields[8].rstrip(">").rsplit("/", 1)[-1].lower())
    if not pairs:
        raise ValueError("No Vietnamese–English pairs in PanLex archive")
    for row, sources in sorted(pairs.values(), key=lambda pair: -len(pair[1])):
        yield {
            "lang_code": "en",
            "word": row["word"],
            "pos": row.get("pos"),
            "dictionarySource": "panlex",
            "attestations": len(sources),
            "translations": [{"code": "vi", "word": row["vi"]}],
        }


def emit_with_ipa(row, pronunciations, output):
    candidates = pronunciations.get((row["word"].casefold(), row["pos"]), set())
    if len(candidates) == 1:
        row["sounds"] = [{"ipa": next(iter(candidates))}]
    print(json.dumps(row, ensure_ascii=False, separators=(",", ":")), file=output)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("thichhoc", type=Path)
    parser.add_argument("panlex", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    temporary = args.output.with_name(args.output.name + ".partial")
    pronunciations = {}
    with temporary.open("w", encoding="utf-8", newline="\n") as output:
        for row in thichhoc_pairs(args.thichhoc):
            if row.get("sounds"):
                key = (row["word"].casefold(), row["pos"])
                pronunciations.setdefault(key, set()).add(row["sounds"][0]["ipa"])
            print(json.dumps(row, ensure_ascii=False, separators=(",", ":")), file=output)
        for row in panlex_pairs(args.panlex):
            emit_with_ipa(row, pronunciations, output)
        glossary = Path(__file__).with_name("flashcard-study-glossary.json")
        for word, translation, pos, *sense in json.loads(glossary.read_text(encoding="utf-8")):
            row = {
                "lang_code": "en",
                "word": word,
                "pos": pos,
                "dictionarySource": "quiz-learning",
                "translations": [{"code": "vi", "word": translation}],
            }
            if sense:
                row["translations"][0]["sense"] = sense[0]
            emit_with_ipa(row, pronunciations, output)
    temporary.replace(args.output)


if __name__ == "__main__":
    main()
