# Snailspace: Speed Reading

An MVP "TikTok for reading". Books are shown one word at a time using Rapid Serial Visual Presentation (RSVP), and each paragraph is its own swipeable card. Each chapter opens with a title card, and illustrations get cards of their own. A small snail crawls along the chapter progress bar: speedy while you read, idle when you stop, asleep after 30 seconds.

**Live:** https://ethanleegy.github.io/rsvp-reader/

Short stories for test sessions:

- [The Gift of the Magi](https://ethanleegy.github.io/rsvp-reader/?book=gift-of-the-magi) by O. Henry (~2,100 words, ~7 min)
- [The Telltale Heart](https://ethanleegy.github.io/rsvp-reader/?book=tell-tale-heart) by Edgar Allan Poe (~2,100 words, ~7 min)
- [A Scandal in Bohemia](https://ethanleegy.github.io/rsvp-reader/?book=scandal-in-bohemia) by Arthur Conan Doyle (~8,500 words, ~28 min)
- [Alice’s Adventures in Wonderland](https://ethanleegy.github.io/rsvp-reader/?book=alice-in-wonderland) by Lewis Carroll (the default)
- [Moby Dick](https://ethanleegy.github.io/rsvp-reader/?book=moby-dick) by Herman Melville

| Gesture | Action |
| --- | --- |
| Tap | Play / pause |
| Swipe up / down | Next / previous card (a paragraph auto-plays after a 0.5 s hold on the first word) |
| Double-tap left / right (playing) | Skip back / forward 5 words (then a 1 s hold) |
| Tap a title or picture card | Move on to the next card |
| Drag left / right | Slower / faster |
| Tap a word (paused) | Start from that word |
| Tap chapter title | Chapter list |

On desktop: Space, arrow keys and the mouse wheel also work. Reading position and speed are saved in the browser.

## Layout

- `web/` is the static site, deployed as-is by `.github/workflows/pages.yml`. There is no build step.
- `web/books/<name>.json` holds the books, and `web/books/<name>/` their illustrations. Open one with `?book=<name>` (the default is `alice-in-wonderland`).
- `web/manifest.json`, `web/sw.js` and `web/icons/` make it installable and offline-capable. Bump `VERSION` in `sw.js` when the list of cached files changes.
- The icons are drawn from the snail mascot in `design/icons/build.py`; run `python3 design/icons/build.py` (needs Google Chrome) to regenerate the PNGs in `web/icons/`.
- `web/fonts/` holds [Libron](https://github.com/nicoverbruggen/libron) by Nico Verbruggen (SIL Open Font License, see `web/fonts/OFL.txt`).
- `python/epub_to_json.py` converts an ePub into that JSON.

## Adding a book

```bash
pip install beautifulsoup4 lxml pillow
cd python
python epub_to_json.py path/to/book.epub -o ../web/books/my-book.json
```

It accepts a `.epub` file or an unzipped ePub folder, and skips title pages, imprints, colophons and endnotes.

It also adds the book to the library list (`web/books/index.json`) and saves a small copy of its cover as `web/books/my-book/cover.webp`. The library label ("Novel", "Philosophy" and so on) comes from `data/standard-ebooks-catalog.csv`; pass `--kind "..."` to set it yourself.

To take a single story out of a collection:

```bash
python epub_to_json.py ../epubs/o-henry_short-fiction.epub --list
python epub_to_json.py ../epubs/o-henry_short-fiction.epub --only "The Gift of the Magi" -o ../web/books/gift-of-the-magi.json
```

Put downloaded ePubs in `epubs/`. Git ignores that folder, so whole collections never get committed. The stories above came from Standard Ebooks (O. Henry *Short Fiction*, Poe *Short Fiction*, *The Adventures of Sherlock Holmes*).

## Run locally

```bash
cd web && python3 -m http.server 8000
```

## iOS and Android apps

The apps wrap `web/` with [Capacitor](https://capacitorjs.com) 8. `ios/` and `android/` are the native projects; `capacitor.config.json` sets the app ID (`com.snailspace.reader`) and points Capacitor at `web/`. Edit the web app as usual, then copy it into both apps:

```bash
npm install
npx cap sync
```

- **Android** needs Android Studio (or the Android SDK) and JDK 21. `npx cap run android` builds and installs on an emulator or a connected phone; from the command line, `cd android && JAVA_HOME=$(/usr/libexec/java_home -v 21) ./gradlew assembleDebug`.
- **iOS** needs the full Xcode app. `npx cap open ios` opens the project; pick a simulator and press Run. The iOS project uses Swift Package Manager, so CocoaPods isn't needed.

Inside the apps the service worker is skipped (every file ships with the app), and Android's back button steps back through the reader, book list and menu.

### Reminders

The apps can send reading reminders. The phone schedules them itself, so there's no server, and the web version doesn't have them.

**To change how often they come or what they say, edit [`web/reminder-settings.js`](web/reminder-settings.js)**, then run `npx cap sync` and rebuild. The scheduling itself is in `web/reminders.js`.

| Reminder | When |
|---|---|
| Daily read | Each day they haven't read, up to 3 in a row |
| Nearly done | 2 days after leaving a book that's at least 80% read, once per book |
| We miss you | 7 days after they last read, then nothing until they read again |

A reminder that comes due while the app is open on screen is skipped.

Readers are asked once, after their first finished chapter or story. After that, **Reminders** on the main menu changes the time or turns them off.

## Reels (TikTok, Instagram, Shorts)

`scripts/` also makes 9:16 promo reels from frame-perfect recordings of the web app (the `snailspace-reels` Claude skill drives it):

```bash
npm install && npx playwright install chromium   # once; also needs ffmpeg
npm run measure -- alice-in-wonderland 400       # the app's real reading time at a speed
npm run film -- tell-tale                         # films the takes in reel-plans/<plan>.yml → clips/
npm run reel -- tell-tale                         # edits them into reels/<plan>/<plan>_9x16.mp4
```

A plan in `reel-plans/` lists the takes to film (book, speed, where to start, how long, scripted taps) and the edit (hook, captions per beat, colours, end card, post caption). The recorder runs the app on a fake clock, so the footage never drops frames and every timer and reading time on screen is the app's own timing. `clips/` and `reels/` are ignored by git.
