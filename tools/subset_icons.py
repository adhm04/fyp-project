"""Shrink the Material Symbols icon font to only the icons the app uses.

The full font (~3 MB, every icon) is kept in tools/ as the source. This script scans
templates/ and static/js/ for words that are icon names, keeps only those icons and
writes static/vendor/fonts/material-symbols-rounded.woff2 (a few KB).

Re-run it after using a new icon:   pip install fonttools brotli
                                    python tools/subset_icons.py
"""
import re
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont

BASE = Path(__file__).resolve().parent.parent
SRC = BASE / "tools/material-symbols-rounded-full.woff2"
OUT = BASE / "static/vendor/fonts/material-symbols-rounded.woff2"


def ligatures(font):
    """Map icon name (e.g. 'home') -> glyph name, from the font's ligature table."""
    rev = {g: chr(c) for c, g in font.getBestCmap().items()}
    out = {}
    for lookup in font["GSUB"].table.LookupList.Lookup:
        for st in lookup.SubTable:
            if lookup.LookupType == 7:  # extension wrapper
                st = st.ExtSubTable
            if getattr(st, "LookupType", lookup.LookupType) != 4:
                continue
            for first, ligs in st.ligatures.items():
                for lig in ligs:
                    chars = [rev.get(g) for g in [first, *lig.Component]]
                    if None not in chars:
                        out["".join(chars)] = lig.LigGlyph
    return out


def used_words():
    words = set()
    for folder, pattern in [("templates", "*.html"), ("static/js", "*.js")]:
        for f in (BASE / folder).glob(pattern):
            words |= set(re.findall(r"[a-z][a-z0-9_]+", f.read_text(encoding="utf-8")))
    return words


def main():
    font = TTFont(SRC)
    names = ligatures(font)
    icons = sorted(w for w in used_words() if w in names)
    chars = sorted(set("".join(icons)))
    cmap = font.getBestCmap()

    opts = subset.Options()
    opts.flavor = "woff2"
    opts.layout_features = ["*"]
    opts.layout_closure = False          # do not pull in every other icon via ligatures
    opts.notdef_outline = True
    opts.name_IDs = ["*"]
    sub = subset.Subsetter(opts)
    sub.populate(glyphs=[names[i] for i in icons] + [cmap[ord(c)] for c in chars])
    sub.subset(font)
    font.save(OUT)

    check = ligatures(TTFont(OUT))
    missing = [i for i in icons if i not in check]
    assert not missing, f"icons lost while subsetting: {missing}"
    print(f"{len(icons)} icons kept -> {OUT.relative_to(BASE)} ({OUT.stat().st_size / 1024:.0f} KB, was "
          f"{SRC.stat().st_size / 1024:.0f} KB)")


if __name__ == "__main__":
    main()
