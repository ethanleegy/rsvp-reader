'use strict';

// The finish screen, and the reading time behind it.

// ---------- Settings: wording and the tip link ----------
const FINISH = {
  // Address of a tip page, such as 'https://example.com/snailspace'. While it's empty there is no
  // tip link. It only ever shows on the web, never in the iOS or Android apps.
  tipUrl: '',
  tip: 'Enjoyed this? Tip the snail',

  finished: 'You finished',
  reachedEnd: 'You reached the end', // when they've played less than `readShare` of the book
  readShare: 0.9,
  time: 'spent reading',
  words: 'words read',
  speed: 'average speed',           // includes pauses, so it's lower than the speed setting
  wpm: '{n} wpm',
  hours: '{n} h',
  minutes: '{n} min',
  underAMinute: 'Under 1 min',
  spoken: { h: ['hour', 'hours'], min: ['minute', 'minutes'] }, // for screen readers
  next: 'Find your next read',
  again: 'Read again',

  delayMs: 500,         // after the last word, before the screen opens
  pictureDelayMs: 2000, // the same for a book that ends in a picture, so there's time to look at it
};

const FINISH_DASH_MS = 1300; // the snail's run over the finish line

const finish = (() => {
  // ---------- Reading time, kept for each book ----------
  // Saved as rsvp:read:<book id>:
  //   v       version of this format
  //   ms      time words were on screen while playing; never pauses or time away
  //   played  words played, counting replays (for the average speed)
  //   seen    which words have been played, as [from, to) ranges of the book's words in order,
  //           so replaying a paragraph doesn't count twice
  //   before  only for a book started before this was recorded: how many words in they already were
  const VERSION = 1;
  const key = (id) => `rsvp:read:${id}`;
  let stats = null; // for the open book
  let timer = null;

  // Where the book proper begins, after any front matter the reader skips over.
  const firstWord = () => items[chapterStart[book.start ?? 0] ?? 0].first;
  // The book's word number for word w of card i. Halves of a word split at a dash share one number.
  const wordNumber = (i, w) => items[i].first + (items[i].glued ?? []).slice(0, w).filter((g) => !g).length;

  // Called when a book has loaded. `at` is its saved place, or undefined if it's new to them.
  function load(at) {
    stats = store.get(key(bookId));
    if (stats?.v === VERSION) return;
    stats = { v: VERSION, ms: 0, played: 0, seen: [] };
    const before = at ? wordNumber(state.i, state.w) - firstWord() : 0;
    if (before > 0) {
      stats.before = before;
      save();
    }
  }

  function save() {
    if (stats && book) store.set(key(bookId), stats);
  }

  function reset(id) {
    store.set(key(id), null);
    if (id === bookId) stats = { v: VERSION, ms: 0, played: 0, seen: [] };
  }

  // The current word has just been on screen for `ms`.
  function word(ms) {
    if (!stats) return;
    stats.ms += ms;
    if (items[state.i].glued[state.w]) return; // the first half of a split word: counted with the second
    stats.played++;
    see(wordNumber(state.i, state.w));
  }

  function see(n) {
    const { seen } = stats;
    let k = seen.findIndex(([, to]) => n <= to); // the first range that n is in, touches, or comes before
    if (k < 0) k = seen.length;
    const range = seen[k];
    if (range && n >= range[0] && n < range[1]) return;
    if (range && n === range[1]) range[1]++;
    else if (range && n === range[0] - 1) range[0]--;
    else seen.splice(k, 0, [n, n + 1]);
    const after = seen[k + 1];
    if (after && seen[k][1] === after[0]) { seen[k][1] = after[1]; seen.splice(k + 1, 1); }
  }

  // What can honestly be said about this reading.
  function summary() {
    const start = firstWord();
    const total = bookWords - start;
    const count = (from) => stats.seen.reduce((sum, [a, b]) => sum + Math.max(0, b - Math.max(a, from)), 0);
    const timed = count(start) >= total * FINISH.readShare;
    // Someone who was partway through before time was recorded did finish, but there's no time to show.
    const { before = 0 } = stats;
    const finished = timed || before + count(start + before) >= total * FINISH.readShare;
    return {
      finished,
      ...(timed && stats.ms > 0 && { ms: stats.ms, words: count(0), wpm: Math.round(stats.played / (stats.ms / 60000)) }),
    };
  }

  // ---------- When it opens ----------
  const atEnd = () => state.i === items.length - 1;

  // The last word has played, or the reader has reached a picture that ends the book.
  function reached() {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (screen === 'reader' && book && atEnd() && !state.playing && !state.busy && !gesture && !chaptersDialog.open && help.hidden) open();
    }, isText(state.i) ? FINISH.delayMs : FINISH.pictureDelayMs);
  }

  function open() {
    clearTimeout(timer);
    if (screen !== 'reader' || !book) return;
    navigate({ screen: 'finish', book: bookId }, `${readerUrl(bookId)}#end`);
  }

  // ---------- The screen ----------
  const put = (template, n) => template.replace('{n}', n);

  function timeParts(ms) {
    const min = Math.round(ms / 60000);
    return { h: Math.floor(min / 60), min: min % 60 };
  }

  function timeText(ms) {
    const { h, min } = timeParts(ms);
    return [h && put(FINISH.hours, h), min && put(FINISH.minutes, min)].filter(Boolean).join(' ') || FINISH.underAMinute;
  }

  function timeSpoken(ms) {
    const parts = timeParts(ms);
    return ['h', 'min'].filter((u) => parts[u]).map((u) => `${parts[u]} ${FINISH.spoken[u][parts[u] === 1 ? 0 : 1]}`).join(' ')
      || FINISH.underAMinute;
  }

  // Stories taken from a collection have no cover, so they get a typeset one.
  function showCover(b) {
    $('#finishCover').innerHTML = b?.cover ? `<img src="books/${esc(b.cover)}" alt="">`
      : `<div class="finish-plain"><b>${esc(book.title)}</b><i>${esc(book.author ?? '')}</i></div>`;
  }

  function show() {
    const s = summary();
    $('#finishHead').textContent = s.finished ? FINISH.finished : FINISH.reachedEnd;
    $('#finishTitle').textContent = book.title;
    $('#finishAuthor').textContent = book.author ?? '';
    $('#finish').classList.toggle('no-time', !s.ms);
    $('#finishNumbers').hidden = !s.ms;
    if (s.ms) {
      $('#finishTime').textContent = timeText(s.ms);
      $('.finish-time').style.setProperty('--chars', $('#finishTime').textContent.length);
      $('#finishTimeSpoken').textContent = timeSpoken(s.ms);
      $('#finishWords').textContent = s.words.toLocaleString('en');
      $('#finishSpeed').textContent = put(FINISH.wpm, s.wpm);
    }
    if (catalog) showCover(catalog.find((b) => b.id === bookId));
    else {
      const id = bookId;
      $('#finishCover').innerHTML = '';
      loadCatalog().then((list) => list.find((b) => b.id === id), () => null).then((b) => { if (book && id === bookId) showCover(b); });
    }
    $('#finish').scrollTop = 0;
    $('#finishHeading').focus({ preventScroll: true });
    dash();
    // Habit setup, if it's still to come, waits until they leave this screen.
    if (!reminders.saved.asked) reminders.change({ finishedBook: true });
  }

  // The snail speeds in from the left, crosses the line and settles down for a rest.
  function dash() {
    const runner = $('#finishSnail');
    const svg = runner.querySelector('.snail-svg');
    const pose = (name) => svg.setAttribute('class', `snail-svg pose-${name}`);
    runner.getAnimations().forEach((a) => a.cancel());
    if (reducedMotion()) return pose('idle');
    pose('speedy');
    runner.animate([{ transform: `translateX(-${Math.round(innerWidth / 2 + 120)}px)` }, { transform: 'none' }],
      { duration: FINISH_DASH_MS, easing: 'cubic-bezier(.3, .4, .3, 1)' })
      .finished.then(() => pose('idle'), () => {});
  }

  // "Read again" steps back to the reader and starts the book over there (see route).
  let restarting = false;
  function takeRestart() {
    const r = restarting;
    restarting = false;
    return r;
  }

  function start() {
    $('#finishTimeLabel').textContent = FINISH.time;
    $('#finishWordsLabel').textContent = FINISH.words;
    $('#finishSpeedLabel').textContent = FINISH.speed;
    $('#finishNext').textContent = FINISH.next;
    $('#finishAgain').textContent = FINISH.again;
    $('#finishNext').addEventListener('click', () => screen === 'finish' && !transition && navigate({ screen: 'library', from: 'finish' }, libraryUrl()));
    $('#finishAgain').addEventListener('click', () => {
      if (screen !== 'finish' || restarting) return;
      restarting = true;
      history.back();
    });
    const tip = $('#finishTip');
    tip.hidden = isNativeApp || !/^https:\/\//.test(FINISH.tipUrl);
    if (!tip.hidden) {
      tip.href = FINISH.tipUrl;
      tip.textContent = FINISH.tip;
    }
  }

  return { start, load, save, reset, word, reached, open, show, takeRestart, summary, timeText };
})();
