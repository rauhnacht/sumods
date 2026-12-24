#!/usr/bin/env python3
"""
Guides: content/guides/*.md → data/guides.json (read by the app's Guides tab) and, through
build_pages.py, one static page each at /guides/<slug>/ for search engines.

A guide starts with a front-matter block:

  ---
  title: Building your timetable
  description: One line for the list and for search results.
  updated: 2026-12-24
  order: 1
  ---

and is written in a small Markdown subset: # / ## / ### headings, paragraphs, - and 1. lists,
> callouts, **bold**, *italic*, `code`, [links](https://…) and pictures on a line of their own:
![What the picture shows](tt-grid.webp) — the file sits in img/guides/. Links to "#…" stay inside the app.

  python build_guides.py            # writes data/guides.json
"""
from __future__ import annotations

import html
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SRC = ROOT / "content" / "guides"
OUT = ROOT / "data" / "guides.json"


def inline(text: str) -> str:
    out = html.escape(text, quote=False)
    out = re.sub(r"`([^`]+)`", r"<code>\1</code>", out)
    out = re.sub(r"\*\*([^*]+)\*\*", r"<strong>\1</strong>", out)
    out = re.sub(r"(?<![*\w])\*([^*\n]+)\*(?![*\w])", r"<em>\1</em>", out)

    def link(m: re.Match) -> str:
        label, url = m.group(1), m.group(2)
        external = re.match(r"https?://", url)
        attrs = ' rel="noopener" target="_blank"' if external else ""
        return f'<a href="{html.escape(url, quote=True)}"{attrs}>{label}</a>'
    return re.sub(r"\[([^\]]+)\]\(([^)\s]+)\)", link, out)


def webp_size(path: Path) -> tuple[int, int]:
    """Width and height of a WebP file, read from its header (no imaging library needed in CI)."""
    b = path.read_bytes()[:30]
    if b[:4] != b"RIFF" or b[8:12] != b"WEBP":
        raise ValueError(f"{path.name}: not a WebP file")
    kind = b[12:16]
    if kind == b"VP8 ":
        return int.from_bytes(b[26:28], "little") & 0x3FFF, int.from_bytes(b[28:30], "little") & 0x3FFF
    if kind == b"VP8L":
        v = int.from_bytes(b[21:25], "little")
        return (v & 0x3FFF) + 1, ((v >> 14) & 0x3FFF) + 1
    if kind == b"VP8X":
        return int.from_bytes(b[24:27], "little") + 1, int.from_bytes(b[27:30], "little") + 1
    raise ValueError(f"{path.name}: unknown WebP kind {kind!r}")


def slugify(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")


def to_html(md: str) -> tuple[str, list[dict]]:
    """Markdown subset → HTML, plus the ## headings (for a contents list)."""
    lines = md.splitlines()
    out: list[str] = []
    toc: list[dict] = []
    para: list[str] = []
    lst: tuple[str, list[str]] | None = None
    quote: list[str] = []

    def flush():
        nonlocal para, lst, quote
        if para:
            out.append(f"<p>{inline(' '.join(para))}</p>")
            para = []
        if lst:
            tag, items = lst
            out.append(f"<{tag}>" + "".join(f"<li>{inline(i)}</li>" for i in items) + f"</{tag}>")
            lst = None
        if quote:
            out.append(f'<aside class="guide-note">{inline(" ".join(quote))}</aside>')
            quote = []

    for raw in lines:
        line = raw.rstrip()
        if not line.strip():
            flush()
            continue
        h = re.match(r"^(#{1,3})\s+(.*)$", line)
        ul = re.match(r"^\s*[-*]\s+(.*)$", line)
        ol = re.match(r"^\s*\d+[.)]\s+(.*)$", line)
        q = re.match(r"^>\s?(.*)$", line)
        fig = re.match(r"^!\[([^\]]*)\]\(([\w.-]+)\)$", line.strip())
        if fig:
            flush()
            cap, name = fig.group(1), fig.group(2)
            if not (ROOT / "img" / "guides" / name).exists():
                raise ValueError(f"picture img/guides/{name} not found")
            w, h = webp_size(ROOT / "img" / "guides" / name)   # taken at 2x: shown at half their pixels
            out.append(f'<figure class="guide-fig"><img src="img/guides/{html.escape(name)}" alt="{html.escape(cap)}" width="{w // 2}" height="{h // 2}" loading="lazy">'
                       + (f"<figcaption>{inline(cap)}</figcaption>" if cap else "") + "</figure>")
            continue
        if h:
            flush()
            level = max(2, len(h.group(1)))      # the page title is the only h1
            text = h.group(2).strip()
            anchor = slugify(text)
            if level == 2:                    # "## Section" is listed in the contents
                toc.append({"id": anchor, "text": text})
            out.append(f'<h{level} id="{anchor}">{inline(text)}</h{level}>')
        elif ul or ol:
            if para or quote:
                flush()
            tag = "ul" if ul else "ol"
            if lst and lst[0] != tag:
                flush()
            if not lst:
                lst = (tag, [])
            lst[1].append((ul or ol).group(1))
        elif q:
            if para or lst:
                flush()
            quote.append(q.group(1))
        elif lst and raw.startswith("  "):     # a list item running onto the next line
            lst[1][-1] += " " + line.strip()
        else:
            if lst or quote:
                flush()
            para.append(line.strip())
    flush()
    return "\n".join(out), toc


def read_guide(path: Path) -> dict:
    text = path.read_text(encoding="utf-8")
    m = re.match(r"^---\n(.*?)\n---\n(.*)$", text, re.S)
    if not m:
        raise ValueError(f"{path.name}: no front matter")
    meta = {}
    for line in m.group(1).splitlines():
        if ":" in line:
            k, v = line.split(":", 1)
            meta[k.strip()] = v.strip()
    for key in ("title", "description", "updated"):
        if not meta.get(key):
            raise ValueError(f"{path.name}: front matter needs {key}")
    body, toc = to_html(m.group(2))
    words = len(re.sub(r"<[^>]+>", " ", body).split())
    return {"slug": path.stem, "title": meta["title"], "description": meta["description"],
            "updated": meta["updated"], "order": int(meta.get("order", 99)), "tag": meta.get("tag", ""),
            "minutes": max(1, round(words / 220)), "toc": toc, "html": body}


def build() -> list[dict]:
    guides = sorted((read_guide(p) for p in SRC.glob("*.md")), key=lambda g: (g["order"], g["title"]))
    OUT.write_text(json.dumps({"guides": guides}, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    return guides


if __name__ == "__main__":
    print(f"{len(build())} guides → {OUT.relative_to(ROOT)}")
