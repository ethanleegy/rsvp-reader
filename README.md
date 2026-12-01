# RSVP Reader

An MVP "TikTok for reading": books are shown one word at a time using Rapid Serial Visual Presentation (RSVP). Each paragraph is its own swipeable card. Swipe up/down to move between paragraphs, and adjust speed (WPM) with one thumb.

- `jekyll/` — the web app (deployed to GitHub Pages via `.github/workflows/pages.yml`). Books load from `jekyll/books/*.json`.
- `python/` — converter that turns ePub/XHTML content into the book JSON format.

Local dev:

```bash
cd jekyll && bundle install && bundle exec jekyll serve
```
