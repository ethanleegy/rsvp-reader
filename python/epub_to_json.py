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
      "chapters": [ {"title": "...", "paragraphs": ["plain text", ...]}, ... ]
    }

Words are split on the client, so paragraphs are stored as plain strings.
Requires: beautifulsoup4, lxml
"""

import argparse
import json
import posixpath
import re
import zipfile
from pathlib import Path

from bs4 import BeautifulSoup

# Sections that aren't worth speed-reading (EPUB 3 epub:type values).
SKIP_TYPES = {
    "titlepage", "halftitlepage", "imprint", "colophon", "copyright-page",
    "endnotes", "footnotes", "toc", "landmarks", "loi", "lot", "index",
}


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


def parse_section(data):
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

    paragraphs = []
    for p in soup.find_all("p"):
        if p.find_parent(["hgroup", "header", "nav", "aside"]):
            continue
        text = clean(p.get_text())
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
    for ref in opf.find("spine").find_all("itemref"):
        if ref.get("linear") == "no":
            continue
        href = manifest[ref["idref"]].split("#")[0]
        chapter = parse_section(src.read(posixpath.join(opf_dir, href)))
        if chapter:
            chapters.append(chapter)

    # Open the reader at the main text, not the front matter.
    start = next((i for i, c in enumerate(chapters) if c.get("bodymatter")), 0)
    for c in chapters:
        c.pop("bodymatter", None)

    return {
        "title": clean(title.get_text()) if title else "",
        "author": clean(author.get_text()) if author else "",
        "start": start,
        "chapters": chapters,
    }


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
    args = parser.parse_args()

    book = convert(args.epub)
    if args.list:
        for i, c in enumerate(book["chapters"]):
            print(f"{i:4}  {c['title']}  ({len(c['paragraphs'])} paragraphs)")
        return
    if args.only:
        book = pick_story(book, args.only)

    out = Path(args.output)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(book, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    n_paras = sum(len(c["paragraphs"]) for c in book["chapters"])
    print(f"{book['title']} by {book['author']}: {len(book['chapters'])} chapters, "
          f"{n_paras} paragraphs -> {out} ({out.stat().st_size / 1024:,.0f} KB)")


if __name__ == "__main__":
    main()
