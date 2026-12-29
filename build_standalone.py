#!/usr/bin/env python3
"""
Bundle index.html + app.css + app.js + data/ into one self-contained file
(dist/sumods.html) that works offline and can be published anywhere.

  python build_standalone.py                 # every term in data/terms.json
  python build_standalone.py --terms 202601  # just one term
"""
import argparse
import base64
import re
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--terms", nargs="*", help="limit the bundle to these term codes")
    ap.add_argument("--out", default=str(ROOT / "dist" / "sumods.html"))
    args = ap.parse_args()

    html = (ROOT / "index.html").read_text(encoding="utf-8")
    css = (ROOT / "app.css").read_text(encoding="utf-8")
    js = (ROOT / "app.js").read_text(encoding="utf-8")
    index = json.loads((ROOT / "data" / "terms.json").read_text(encoding="utf-8"))

    terms = [t for t in index["terms"] if not args.terms or t["code"] in args.terms]
    index = {**index, "terms": terms}
    programs_path = ROOT / "data" / "programs.json"
    programs_dir = ROOT / "data" / "programs"
    program_index = json.loads((programs_dir / "index.json").read_text(encoding="utf-8")) \
        if (programs_dir / "index.json").exists() else None
    program_files = {p.stem: json.loads(p.read_text(encoding="utf-8"))
                     for p in programs_dir.glob("*.json")
                     if p.stem not in ("index", "overrides")} if programs_dir.exists() else {}
    overrides_path = programs_dir / "overrides.json"
    program_overrides = json.loads(overrides_path.read_text(encoding="utf-8")) if overrides_path.exists() else None
    catalog_path = ROOT / "data" / "catalog.json"

    def guides_bundle():
        """Guides, with their pictures inlined so the file works offline."""
        p = ROOT / "data" / "guides.json"
        if not p.exists():
            return None
        g = json.loads(p.read_text(encoding="utf-8"))
        def inline_img(m):
            f = ROOT / "img" / "guides" / m.group(1)
            return 'src="data:image/webp;base64,' + base64.b64encode(f.read_bytes()).decode() + '"' if f.exists() else m.group(0)
        for guide in g["guides"]:
            guide["html"] = re.sub(r'src="img/guides/([\w.-]+)"', inline_img, guide["html"])
        return g

    bundle = {
        "programIndex": program_index,
        "programFiles": program_files,
        "programOverrides": program_overrides,
        "approval": json.loads((ROOT / "data" / "special-approval.json").read_text(encoding="utf-8"))
                    if (ROOT / "data" / "special-approval.json").exists() else None,
        "weather": json.loads((ROOT / "data" / "weather.json").read_text(encoding="utf-8"))
                   if (ROOT / "data" / "weather.json").exists() else None,
        "infoAll": json.loads((ROOT / "data" / "info-all.json").read_text(encoding="utf-8"))
                   if (ROOT / "data" / "info-all.json").exists() else None,
        "catalog": json.loads(catalog_path.read_text(encoding="utf-8")) if catalog_path.exists() else None,
        "bookings": json.loads((ROOT / "data" / "bookings.json").read_text(encoding="utf-8"))
                    if (ROOT / "data" / "bookings.json").exists() else None,
        "noClasses": json.loads((ROOT / "data" / "no-classes.json").read_text(encoding="utf-8"))
                     if (ROOT / "data" / "no-classes.json").exists() else [],
        "tracks": json.loads((ROOT / "data" / "tracks.json").read_text(encoding="utf-8"))
                  if (ROOT / "data" / "tracks.json").exists() else None,
        "seatHistory": json.loads((ROOT / "data" / "seat-history.json").read_text(encoding="utf-8"))
                       if (ROOT / "data" / "seat-history.json").exists() else None,
        "guides": guides_bundle(),
        "programs": json.loads(programs_path.read_text(encoding="utf-8")).get("programs", [])
        if programs_path.exists() else [],
        "index": index,
        "terms": {t["code"]: json.loads((ROOT / "data" / f'{t["code"]}.json').read_text(encoding="utf-8"))
                  for t in terms},
        **{kind: {t["code"]: json.loads(p.read_text(encoding="utf-8"))
                  for t in terms if (p := ROOT / "data" / f'{t["code"]}-{kind}.json').exists()}
           for kind in ("info", "calendar", "exams", "regdays", "seats", "syllabi")},
    }
    data_js = json.dumps(bundle, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/")

    html = html.replace('<link rel="stylesheet" href="app.css">', f"<style>\n{css}\n</style>")
    html = html.replace('<script src="config.js"></script>', "")   # the bundle can't call out to a live service
    for tag in ('<link rel="manifest" href="manifest.webmanifest">',
                '<link rel="apple-touch-icon" href="icons/icon-192.png">',
                ):
        html = html.replace(tag, "")
    fav = ROOT / "icons" / "favicon.png"
    if fav.exists():
        html = re.sub(r'<link rel="icon" href="favicon\.ico[^>]*>\n', '', html)
        html = re.sub(r'href="icons/favicon\.png[^"]*"', 'href="data:image/png;base64,' + base64.b64encode(fav.read_bytes()).decode() + '"', html)
    for name in ("brand.png", "brand-hat.png"):     # the logo goes in the file, which has no icons folder beside it
        img = ROOT / "icons" / name
        if img.exists():
            html = html.replace(f'src="icons/{name}"', 'src="data:image/png;base64,' + base64.b64encode(img.read_bytes()).decode() + '"')
    html = html.replace('<script src="app.js"></script>',
                        f"<script>window.SUMODS_DATA={data_js};</script>\n<script>\n{js}\n</script>")

    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(html, encoding="utf-8")
    kb = out.stat().st_size / 1024
    print(f"{out} — {kb:.0f} KB, terms: {', '.join(t['code'] for t in terms)}")


if __name__ == "__main__":
    main()
