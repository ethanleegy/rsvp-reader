"""Convert an ePub into the compact JSON book format used by the reader.

Usage:
    python epub_to_json.py BOOK.epub [-o ../web/books/book.json]
    python epub_to_json.py path/to/unzipped-epub-folder -o ../web/books/moby-dick.json
    python epub_to_json.py COLLECTION.epub --list                 # show section titles
    python epub_to_json.py COLLECTION.epub --only "The Gift of the Magi" -o ../web/books/gift-of-the-magi.json

Output format:
    {
      "title": "...", "author": "...",
      "start": 3,   # index of the first main-text chapter (skips front matter)
      "chapters": [ {"title": "...", "paragraphs": ["plain text", {"img": ...}, ...]}, ... ]
    }

Words are split on the client, so paragraphs are stored as plain strings.
Illustrations become {"img": "<book>/illustration-2.webp", "alt": "...", "lineart": true} items,
with the images written to a folder named after the output file (paths are relative to it).
"lineart" marks black ink on a transparent background, which the reader puts on a paper-coloured plate.

Requires: beautifulsoup4, lxml; Pillow to shrink images (without it they're copied as-is).
"""

import argparse
import io
import json
import posixpath
import re
import shutil
import zipfile
from pathlib import Path

from bs4 import BeautifulSoup

# Sections that aren't worth speed-reading (EPUB 3 epub:type values).
SKIP_TYPES = {
    "titlepage", "halftitlepage", "imprint", "colophon", "copyright-page",
    "endnotes", "footnotes", "toc", "landmarks", "loi", "lot", "index",
}

IMAGE_MAX = (720, 960)  # px; illustrations are shrunk to fit this box
SKIP_PARENTS = ["hgroup", "header", "nav", "aside"]


class EpubSource:
    """Reads files from either a .epub zip or an unzipped ePub folder."""

    def __init__(self, path):
        self.path = Path(path)
        if self.path.is_dir():
            # Standard Ebooks source repos keep the ePub in src/
            if (self.path / "src" / "META-INF").is_dir():
                self.path = self.path / "src"
            self.zip = None
        else:
            self.zip = zipfile.ZipFile(self.path)

    def read(self, name):
        if self.zip:
            return self.zip.read(name)
        return (self.path / name).read_bytes()


def xml(data):
    return BeautifulSoup(data, "lxml-xml")


def clean(text):
    # Word joiners, zero-width spaces, soft hyphens, and the hair spaces Standard Ebooks puts
    # between nested quotes; left in, they would split off lone quote marks.
    text = re.sub(r"[\u2060\ufeff\u200b\u00ad\u200a]", "", text)
    return re.sub(r"\s+", " ", text).strip()


def epub_types(soup):
    types = set()
    for tag in soup.find_all(["body", "section", "article"]):
        types.update((tag.get("epub:type") or "").split())
    return types


def parse_section(data, href):
    soup = xml(data)
    if epub_types(soup) & SKIP_TYPES:
        return None

    for br in soup.find_all("br"):
        br.replace_with(" ")

    title_tag = soup.find("title")
    heading = soup.find(["h1", "h2", "h3"])
    title = clean(title_tag.get_text()) if title_tag else ""
    if not title and heading:
        title = clean(heading.get_text(" "))

    # Paragraphs and illustrations, in reading order.
    paragraphs = []
    for el in soup.find_all(["p", "img"]):
        if el.find_parent(SKIP_PARENTS):
            continue
        if el.name == "img":
            if el.find_parent("p"):
                continue  # inline images (ornaments, symbols) aren't illustrations
            figure = el.find_parent("figure")
            caption = figure.find("figcaption") if figure else None
            # Prefer the high-resolution version from srcset when there is one.
            src = el["src"]
            for cand in (el.get("srcset") or "").split(","):
                parts = cand.split()
                if len(parts) == 2 and parts[1] == "2x":
                    src = parts[0]
            paragraphs.append({
                "src": posixpath.normpath(posixpath.join(posixpath.dirname(href), src)),
                "alt": clean(el.get("alt") or ""),
                "caption": clean(caption.get_text(" ")) if caption else "",
                "lineart": "black-on-transparent" in (el.get("epub:type") or "") + " ".join(el.get("class") or []),
            })
            continue
        if el.find_parent("figcaption"):
            continue  # already used as the image caption
        text = clean(el.get_text())
        if text:
            paragraphs.append(text)

    if not paragraphs:
        return None
    return {"title": title, "paragraphs": paragraphs, "bodymatter": "bodymatter" in epub_types(soup)}


def convert(path):
    src = EpubSource(path)

    container = xml(src.read("META-INF/container.xml"))
    opf_path = container.find("rootfile")["full-path"]
    opf_dir = posixpath.dirname(opf_path)
    opf = xml(src.read(opf_path))

    title = opf.find("dc:title") or opf.find("title")
    author = opf.find("dc:creator") or opf.find("creator")
    manifest = {item["id"]: item["href"] for item in opf.find_all("item")}

    chapters = []
    carry = []  # pictures from a section with no text (a frontispiece) open the next chapter
    for ref in opf.find("spine").find_all("itemref"):
        if ref.get("linear") == "no":
            continue
        href = posixpath.join(opf_dir, manifest[ref["idref"]].split("#")[0])
        chapter = parse_section(src.read(href), href)
        if not chapter:
            continue
        if not any(isinstance(p, str) for p in chapter["paragraphs"]):
            carry += chapter["paragraphs"]
            continue
        chapter["paragraphs"][:0] = carry
        carry = []
        chapters.append(chapter)

    # Open the reader at the main text, not the front matter.
    start = next((i for i, c in enumerate(chapters) if c.get("bodymatter")), 0)
    for c in chapters:
        c.pop("bodymatter", None)

    return src, {
        "title": clean(title.get_text()) if title else "",
        "author": clean(author.get_text()) if author else "",
        "start": start,
        "chapters": chapters,
    }


def export_images(src, book, out):
    """Write each illustration next to the JSON (in a folder named after it) and
    replace its ePub path with the path the reader loads it from."""
    folder = out.with_suffix("")
    if folder.exists():
        shutil.rmtree(folder)
    try:
        from PIL import Image
    except ImportError:
        Image = None

    count = 0
    for chapter in book["chapters"]:
        for k, item in enumerate(chapter["paragraphs"]):
            if isinstance(item, str):
                continue
            path = item.pop("src")
            data = src.read(path)
            folder.mkdir(parents=True, exist_ok=True)
            count += 1
            name = f"illustration-{count}"
            if Image:
                im = Image.open(io.BytesIO(data))
                im = im.convert("RGBA" if "transparency" in im.info or im.mode in ("RGBA", "LA", "P") else "RGB")
                im.thumbnail(IMAGE_MAX)
                name += ".webp"
                im.save(folder / name, "WEBP", quality=65)
            else:
                name += posixpath.splitext(path)[1]
                (folder / name).write_bytes(data)
            item["img"] = f"{folder.name}/{name}"
            for key in ("alt", "caption", "lineart"):
                if not item[key]:
                    del item[key]
            chapter["paragraphs"][k] = {"img": item.pop("img"), **item}
    return count


def squash(s):
    """Lowercase letters and digits only, so "Tell-Tale" matches "Telltale"."""
    return re.sub(r"[^a-z0-9]", "", s.lower())


def pick_story(book, query):
    """Reduce a collection to the one section whose title matches `query`."""
    q = squash(query)
    titles = [squash(c["title"]) for c in book["chapters"]]
    # Exact title, then "I: Title"-style prefixes, then anywhere in the title.
    for test in (lambda t: t == q, lambda t: t.endswith(q), lambda t: q in t):
        hits = [i for i, t in enumerate(titles) if test(t)]
        if len(hits) == 1:
            story = book["chapters"][hits[0]]
            return {
                "title": story["title"],
                "author": book["author"],
                "collection": book["title"],
                "start": 0,
                "chapters": [story],
            }
        if len(hits) > 1:
            names = ", ".join(book["chapters"][i]["title"] for i in hits)
            raise SystemExit(f'"{query}" matches several sections: {names}')
    raise SystemExit(f'No section matches "{query}". Use --list to see the titles.')


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("epub", help=".epub file or unzipped ePub folder")
    parser.add_argument("-o", "--output", default="../web/books/book.json")
    parser.add_argument("--only", metavar="TITLE", help="export just one story/section from a collection")
    parser.add_argument("--list", action="store_true", help="print the section titles and exit")
    parser.add_argument("--no-images", action="store_true", help="leave the illustrations out")
    args = parser.parse_args()

    src, book = convert(args.epub)
    if args.list:
        for i, c in enumerate(book["chapters"]):
            n = sum(isinstance(p, str) for p in c["paragraphs"])
            print(f"{i:4}  {c['title']}  ({n} paragraphs)")
        return
    if args.only:
        book = pick_story(book, args.only)

    out = Path(args.output)
    out.parent.mkdir(parents=True, exist_ok=True)
    if args.no_images:
        for c in book["chapters"]:
            c["paragraphs"] = [p for p in c["paragraphs"] if isinstance(p, str)]
    n_images = export_images(src, book, out)
    out.write_text(json.dumps(book, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    n_paras = sum(isinstance(p, str) for c in book["chapters"] for p in c["paragraphs"])
    print(f"{book['title']} by {book['author']}: {len(book['chapters'])} chapters, "
          f"{n_paras} paragraphs, {n_images} illustrations -> {out} ({out.stat().st_size / 1024:,.0f} KB)")


if __name__ == "__main__":
    main()
