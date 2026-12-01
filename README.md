# RSVP Reader

An MVP "TikTok for reading". Books are shown one word at a time using Rapid Serial Visual Presentation (RSVP), and each paragraph is its own swipeable card.

**Live:** https://ethanleegy.github.io/rsvp-reader/

| Gesture | Action |
| --- | --- |
| Tap | Play / pause |
| Swipe up / down | Next / previous paragraph (auto-plays) |
| Drag left / right | Slower / faster |
| Tap a word (paused) | Start from that word |
| Tap chapter title | Chapter list |

On desktop: Space, arrow keys and the mouse wheel also work. Reading position and speed are saved in the browser.

## Layout

- `web/` is the static site, deployed as-is by `.github/workflows/pages.yml`. There is no build step.
- `web/books/<name>.json` holds the books. Open one with `?book=<name>` (the default is `moby-dick`).
- `python/epub_to_json.py` converts an ePub into that JSON.

## Adding a book

```bash
pip install beautifulsoup4 lxml
cd python
python epub_to_json.py path/to/book.epub -o ../web/books/my-book.json
```

It accepts a `.epub` file or an unzipped ePub folder, and skips title pages, imprints, colophons and endnotes.

## Run locally

```bash
cd web && python3 -m http.server 8000
```
