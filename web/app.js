'use strict';

// ---------- Settings ----------
const CONTEXT_WORDS = 2;        // grey words shown either side of the current word
const WPM_DEFAULT = 300;
const WPM_MIN = 100;
const WPM_MAX = 1000;
const WPM_STEP = 25;
const PX_PER_WPM_STEP = 15;     // horizontal drag distance per speed step
const SPEED_DEADZONE_PX = 24;   // sideways drag allowed before the speed starts changing
const AXIS_LOCK_PX = 14;        // movement needed before a drag counts as a swipe or a speed drag
const SPEED_DRAG_RATIO = 2;     // a speed drag must be this many times more sideways than vertical
const SWIPE_MS = 280;
const PARAGRAPH_HOLD_MS = 500;  // first word of a new paragraph stays this much longer
const SKIP_HOLD_MS = 1000;      // same, after a double-tap skip
const SKIP_WORDS = 5;           // words jumped by a double tap
const DOUBLE_TAP_MS = 280;      // max gap between the two taps of a double tap
const LONG_WORD_LETTERS = 8;    // words with more letters than this...
const LONG_WORD_FACTOR = 1.4;   // ...stay on screen this much longer
const SNAIL_SLEEP_MS = 30000;   // the snail dozes off after this long without reading

// ---------- DOM ----------
const $ = (sel) => document.querySelector(sel);
const feed = $('#feed');
const track = $('#track');
const playBtn = $('#playBtn');
const toastEl = $('#toast');
const chaptersDialog = $('#chapters');
const help = $('#help');

const cards = [0, 1, 2].map(() => {
  const card = $('#cardTpl').content.firstElementChild.cloneNode(true);
  card.$ = {
    chapter: card.querySelector('.card-chapter'),
    textBox: card.querySelector('.text'),
    cover: card.querySelector('.cover'),
    text: card.querySelector('.text p'),
    pre: card.querySelector('.pre'),
    pivot: card.querySelector('.pivot'),
    post: card.querySelector('.post'),
    hint: card.querySelector('.hint'),
  };
  track.appendChild(card);
  return card;
});
const current = cards[1]; // cards[0] is the previous item, cards[2] the next

// ---------- State ----------
let book = null;
let bookId = 'alice-in-wonderland';
// The feed: one item per card. kind is 'chapter' (title card), 'text' (a paragraph) or
// 'image' (an illustration). ci is the chapter index; n numbers the text items in a chapter.
let items = [];
let chapterStart = [];    // index of each chapter's title card
let chapterLength = [];   // text paragraphs per chapter
let chapterWords = [];    // words per chapter (each item also records wordsBefore it in its chapter)
let timer = null;
const state = { i: 0, w: 0, wpm: WPM_DEFAULT, playing: false, busy: false };

// ---------- Storage (best effort; private mode may throw) ----------
const store = {
  get(key) { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} },
};

function save() {
  if (!book) return;
  // p (0..1) is how far through the book this is, for the library list.
  store.set(`rsvp:at:${bookId}`, { i: state.i, w: state.w, p: state.i / Math.max(1, items.length - 1) });
  store.set('rsvp:wpm', state.wpm);
}

// ---------- Text helpers ----------
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// A dash between two words ("ago—never", "said—“Come"), but not one that only touches
// a quote mark ("ever—”", "“—and"), which would leave the quote flashing on its own.
const DASH_BREAK = /([^\s“‘"'—–])([—–])(?=[“‘"']?[\p{L}\p{N}])/gu;

const isText = (i) => items[i]?.kind === 'text';

function words(i) {
  const p = items[i];
  if (!isText(i)) return [];
  if (!p.words) {
    p.words = [];
    p.glued = []; // true when a word was split from the next one at a dash (no space between)
    for (const chunk of p.text.split(/\s+/).filter(Boolean)) {
      const parts = chunk.replace(DASH_BREAK, '$1$2\n').split('\n');
      parts.forEach((w, k) => {
        p.words.push(w);
        p.glued.push(k < parts.length - 1);
      });
    }
  }
  return p.words;
}

// Optimal Recognition Point: the letter the eye should fixate on.
function splitWord(word) {
  const letters = [...word.matchAll(/[\p{L}\p{N}]/gu)].map((m) => m.index);
  if (!letters.length) return ['', word.slice(0, 1), word.slice(1)];
  const n = letters.length;
  const k = n <= 1 ? 0 : n <= 5 ? 1 : n <= 9 ? 2 : n <= 13 ? 3 : 4;
  const p = letters[k];
  return [word.slice(0, p), word[p], word.slice(p + 1)];
}

function delayFor(word) {
  let ms = 60000 / state.wpm;
  if (/[.!?…]["'”’)\]]*$/.test(word)) ms *= 2.2;
  else if (/[,;:—–]["'”’)\]]*$/.test(word)) ms *= 1.5;
  if ((word.match(/[\p{L}\p{N}]/gu) || []).length > LONG_WORD_LETTERS) ms *= LONG_WORD_FACTOR;
  return ms;
}

// ---------- Rendering ----------
// "IV: The Rabbit Sends in a Little Bill" -> ["Chapter IV", "The Rabbit Sends in a Little Bill"]
function splitTitle(title) {
  const m = title.match(/^([IVXLCDM]+|\d+)[:.]\s+(.+)$/);
  if (m) return [`Chapter ${m[1]}`, m[2]];
  if (/^([IVXLCDM]+|\d+)$/.test(title)) return ['Chapter', title]; // bare numeral, like "IV"
  return ['', title];
}

function renderCard(card, i) {
  const p = items[i];
  card.classList.toggle('empty', !p);
  card.classList.remove('playing');
  card.dataset.kind = p?.kind ?? '';
  card.$.cover.innerHTML = '';
  card.$.text.innerHTML = '';
  if (!p) return;
  card.$.hint.textContent = '';

  if (p.kind === 'chapter') {
    const [label, name] = splitTitle(book.chapters[p.ci].title || `Section ${p.ci + 1}`);
    const first = p.ci === 0 || p.ci === book.start;
    // A single story's title card shows the story title once, with the author underneath.
    const story = name === book.title;
    card.$.chapter.textContent = '';
    card.$.cover.innerHTML =
      (first && !story ? `<p class="cover-book">${esc(book.title)}${book.author ? `<br>${esc(book.author)}` : ''}</p>` : '') +
      (label ? `<p class="cover-label">${esc(label)}</p>` : '') +
      `<h1 class="cover-title">${esc(name)}</h1>` +
      (story && book.author ? `<p class="cover-author">${esc(book.author)}</p>` : '');
    return;
  }
  if (p.kind === 'image') {
    card.$.chapter.textContent = '';
    card.$.cover.innerHTML =
      `<figure><img src="books/${esc(p.img)}" alt="${esc(p.alt || '')}"${p.lineart ? ' class="lineart"' : ''}>` +
      (p.caption ? `<figcaption>${esc(p.caption)}</figcaption>` : '') + '</figure>';
    return;
  }

  card.$.chapter.textContent = p.n === 0 ? book.chapters[p.ci].title : '';
  // Words split at a dash are rejoined without a space, so "ago—never" reads naturally.
  card.$.text.innerHTML = words(i)
    .map((w, k) => `<span data-w="${k}">${esc(w)}</span>${p.glued[k] ? '' : ' '}`)
    .join('');
  card.$.textBox.scrollTop = 0;
}

function renderAll() {
  cards.forEach((card, k) => renderCard(card, state.i - 1 + k));
  // Paragraphs swiping in already look like they're playing (dim text, first word up),
  // since playback starts as soon as they land.
  for (const k of [0, 2]) {
    const i = state.i - 1 + k;
    if (isText(i)) {
      cards[k].classList.add('playing');
      showWord(cards[k], words(i), 0);
    }
  }
  update();
}

// Reflect the current state onto the current card, header and controls.
function update() {
  const p = items[state.i];
  const chapter = book.chapters[p.ci];
  const last = state.i === items.length - 1;

  if (p.kind === 'text') {
    const ws = words(state.i);
    const done = state.w >= ws.length;
    current.classList.toggle('playing', state.playing);
    current.$.hint.textContent = state.playing ? ''
      : done ? (last ? 'The end' : 'Swipe up for the next paragraph ↑')
      : state.w > 0 ? 'Paused · tap to resume'
      : 'Tap to play';

    // The faded paragraph follows along while playing, so pausing lands on the right spot.
    if (state.playing) showWord(current, ws, state.w);
    highlightWord(done ? -1 : state.w);
    $('#position').textContent = `¶ ${p.n + 1}/${chapterLength[p.ci]}`;
  } else {
    current.$.hint.textContent = last ? 'The end' : p.kind === 'chapter' ? 'Swipe up to start ↑' : 'Swipe up to keep reading ↑';
    $('#position').textContent = '';
  }

  $('#chapterTitle').textContent = chapter.title || book.title;
  $('#bookProgress').style.width = `${(state.i / Math.max(1, items.length - 1)) * 100}%`;
  const read = p.wordsBefore + Math.min(state.w + (state.playing ? 1 : 0), words(state.i).length);
  chapterTrack.style.setProperty('--p', chapterWords[p.ci] ? read / chapterWords[p.ci] : 0);
  setSnail(state.playing ? 'speedy' : 'idle');
  playBtn.textContent = state.playing ? '❚❚' : '▶';
  playBtn.setAttribute('aria-label', state.playing ? 'Pause' : 'Play');
}

function showWord(card, ws, w) {
  const [a, b, c] = splitWord(ws[w]);
  const before = ws.slice(Math.max(0, w - CONTEXT_WORDS), w).join(' ');
  const after = ws.slice(w + 1, w + 1 + CONTEXT_WORDS).join(' ');
  card.$.pre.innerHTML = (before ? `<span class="ctx">${esc(before)} </span>` : '') + esc(a);
  card.$.pivot.textContent = b;
  card.$.post.innerHTML = esc(c) + (after ? `<span class="ctx"> ${esc(after)}</span>` : '');
}

function highlightWord(k) {
  const box = current.$.textBox;
  box.querySelector('.now')?.classList.remove('now');
  const el = current.$.text.children[k];
  if (!el) return;
  el.classList.add('now');
  box.scrollTop = el.offsetTop - box.clientHeight / 2 + el.offsetHeight / 2;
}

// ---------- Snail: speedy while reading, idle when stopped, sleepy after a while ----------
const chapterTrack = $('.chapter-track');
const snail = $('#snail');
let snailPose = 'idle';
let snailSleepTimer = null;

function showPose(pose) {
  snail.classList.replace(`pose-${snailPose}`, `pose-${pose}`);
  snailPose = pose;
}

// Called on every update. Idle starts the countdown to sleepy; a sleeping snail
// stays asleep through updates until reading starts or the reader touches the screen.
function setSnail(pose) {
  if (pose === 'speedy') {
    clearTimeout(snailSleepTimer);
    snailSleepTimer = null;
    if (snailPose !== 'speedy') showPose('speedy');
    return;
  }
  if (snailPose === 'speedy') showPose('idle');
  if (snailPose === 'idle' && !snailSleepTimer) {
    snailSleepTimer = setTimeout(() => showPose('sleepy'), SNAIL_SLEEP_MS);
  }
}

// Any touch, click or key wakes it and restarts the countdown.
function wakeSnail() {
  if (snailPose === 'speedy') return;
  clearTimeout(snailSleepTimer);
  snailSleepTimer = null;
  showPose('idle');
  setSnail('idle');
}
['pointerdown', 'keydown'].forEach((type) => document.addEventListener(type, wakeSnail, true));

let toastTimer;
function toast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 700);
}

// ---------- Playback ----------
// Show the current word, then move on after its display time.
function tick() {
  const ws = words(state.i);
  if (state.w >= ws.length) return pause();
  update();
  nextWordIn(delayFor(ws[state.w]));
}

function nextWordIn(ms) {
  clearTimeout(timer);
  timer = setTimeout(() => { state.w++; tick(); }, ms);
}

// hold: extra time on the first word so the eye can settle on it.
function play(hold = 0) {
  if (state.busy) return;
  if (!isText(state.i)) return go(1); // play on a title or picture card moves on
  clearTimeout(timer);
  if (state.w >= words(state.i).length) state.w = 0; // replay a finished paragraph
  state.playing = true;
  update();
  nextWordIn(hold + delayFor(words(state.i)[state.w]));
}

function skip(dir) {
  state.w = clamp(state.w + dir * SKIP_WORDS, 0, words(state.i).length - 1);
  toast(dir < 0 ? `« ${SKIP_WORDS} words` : `${SKIP_WORDS} words »`);
  play(SKIP_HOLD_MS);
}

function pause() {
  clearTimeout(timer);
  state.playing = false;
  if (!book) return;
  update();
  save();
}

const toggle = () => (state.playing ? pause() : play());

function setWpm(v) {
  state.wpm = clamp(v, WPM_MIN, WPM_MAX);
  $('#wpm').textContent = `${state.wpm} wpm`;
  toast(`${state.wpm} wpm`);
}

// ---------- Navigation ----------
function animateTrack(y, then) {
  track.style.transition = `transform ${SWIPE_MS}ms cubic-bezier(.2,.8,.2,1)`;
  track.style.transform = `translateY(${y})`;
  setTimeout(() => {
    track.style.transition = 'none';
    track.style.transform = '';
    then?.();
  }, SWIPE_MS);
}

function go(dir) {
  const target = state.i + dir;
  if (state.busy) return;
  if (target < 0 || target >= items.length) {
    animateTrack('0px', () => state.playing && tick());
    return;
  }
  clearTimeout(timer);
  clearTimeout(singleTapTimer);
  state.playing = false;
  state.busy = true;
  animateTrack(`${-dir * 100}%`, () => {
    state.i = target;
    state.w = 0;
    state.busy = false;
    // Swap the cards' content without fades, so the new paragraph never flashes at full strength.
    track.classList.add('instant');
    renderAll();
    save();
    if (isText(target)) play(PARAGRAPH_HOLD_MS);
    void track.offsetHeight; // apply the styles before turning fades back on
    track.classList.remove('instant');
  });
}

function jumpTo(i) {
  clearTimeout(timer);
  state.playing = false;
  state.i = clamp(i, 0, items.length - 1);
  state.w = 0;
  renderAll();
  save();
}

// ---------- Gestures: tap = play/pause, vertical = paragraphs, horizontal = speed ----------
let gesture = null;

feed.addEventListener('pointerdown', (e) => {
  if (!book || state.busy) return;
  gesture = { x: e.clientX, y: e.clientY, t: performance.now(), axis: null, wpm: state.wpm };
  feed.setPointerCapture(e.pointerId);
});

feed.addEventListener('pointermove', (e) => {
  if (!gesture) return;
  const dx = e.clientX - gesture.x;
  const dy = e.clientY - gesture.y;
  if (!gesture.axis) {
    if (Math.hypot(dx, dy) < AXIS_LOCK_PX) return;
    // Only a clearly sideways drag changes speed; anything near diagonal is a swipe.
    gesture.axis = Math.abs(dx) > Math.abs(dy) * SPEED_DRAG_RATIO ? 'x' : 'y';
    if (gesture.axis === 'y') clearTimeout(timer); // hold the word while dragging
  }
  if (gesture.axis === 'y') {
    const atEdge = (dy > 0 && state.i === 0) || (dy < 0 && state.i === items.length - 1);
    track.style.transform = `translateY(${atEdge ? dy * 0.25 : dy}px)`;
  } else {
    const travel = Math.max(0, Math.abs(dx) - SPEED_DEADZONE_PX);
    const wpm = gesture.wpm + Math.sign(dx) * Math.round(travel / PX_PER_WPM_STEP) * WPM_STEP;
    if (wpm !== state.wpm) setWpm(wpm);
  }
});

feed.addEventListener('pointerup', (e) => {
  if (!gesture) return;
  const g = gesture;
  gesture = null;
  const dx = e.clientX - g.x;
  const dy = e.clientY - g.y;
  const dt = performance.now() - g.t;

  if (!g.axis) {
    if (dt < 500) onTap(e);
  } else if (g.axis === 'x') {
    // A drag that ended up mostly vertical was a fumbled swipe: put the speed back.
    if (Math.abs(dy) > Math.abs(dx) && state.wpm !== g.wpm) setWpm(g.wpm);
    save();
  } else {
    const flick = Math.abs(dy) > 40 && Math.abs(dy) / dt > 0.5;
    if (Math.abs(dy) > feed.clientHeight * 0.2 || flick) go(dy < 0 ? 1 : -1);
    else animateTrack('0px', () => state.playing && tick());
  }
});

feed.addEventListener('pointercancel', () => {
  if (gesture?.axis === 'y') animateTrack('0px', () => state.playing && tick());
  gesture = null;
});

// Paused: tap plays (from the tapped word, if any).
// Playing: double tap on the left/right half skips back/forward; a single tap pauses.
// The single tap waits DOUBLE_TAP_MS to make sure no second tap follows.
let lastTap = null;
let singleTapTimer = null;

function onTap(e) {
  if (!state.playing) {
    // Pointer capture retargets events to the feed, so find what was actually tapped.
    const word = document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-w]');
    if (word && current.contains(word)) state.w = Number(word.dataset.w);
    play();
    return;
  }

  const rect = feed.getBoundingClientRect();
  const side = e.clientX < rect.left + rect.width / 2 ? -1 : 1;
  const now = performance.now();
  clearTimeout(singleTapTimer);

  if (lastTap && lastTap.side === side && now - lastTap.t < DOUBLE_TAP_MS) {
    lastTap = { t: now, side }; // keep tapping to keep skipping
    skip(side);
    return;
  }

  lastTap = { t: now, side };
  singleTapTimer = setTimeout(() => {
    lastTap = null;
    pause();
  }, DOUBLE_TAP_MS);
}

// Desktop: mouse wheel / trackpad and keyboard.
let wheelLockedUntil = 0;
feed.addEventListener('wheel', (e) => {
  e.preventDefault();
  if (!book || Math.abs(e.deltaY) < 20 || performance.now() < wheelLockedUntil) return;
  wheelLockedUntil = performance.now() + 700;
  go(e.deltaY > 0 ? 1 : -1);
}, { passive: false });

document.addEventListener('keydown', (e) => {
  if (!book || screen !== 'reader' || chaptersDialog.open || !help.hidden) return;
  const actions = {
    ' ': toggle,
    ArrowDown: () => go(1),
    ArrowUp: () => go(-1),
    ArrowRight: () => { setWpm(state.wpm + WPM_STEP); save(); },
    ArrowLeft: () => { setWpm(state.wpm - WPM_STEP); save(); },
  };
  if (actions[e.key]) {
    e.preventDefault();
    actions[e.key]();
  }
});

// ---------- Buttons ----------
playBtn.addEventListener('click', () => book && toggle());
$('#slower').addEventListener('click', () => { setWpm(state.wpm - WPM_STEP); save(); });
$('#faster').addEventListener('click', () => { setWpm(state.wpm + WPM_STEP); save(); });
// Keep focus off buttons so Space always means play/pause.
document.querySelectorAll('button').forEach((b) => b.addEventListener('mouseup', () => b.blur()));

// ---------- Chapter list ----------
function buildChapterList() {
  $('#bookTitle').textContent = [book.title, book.author].filter(Boolean).join(' · ');
  $('#chapterList').innerHTML = book.chapters.map((c, ci) =>
    `<li><button data-ci="${ci}"><span>${esc(c.title || `Section ${ci + 1}`)}</span><small>${chapterLength[ci]} ¶</small></button></li>`
  ).join('');
}

$('#chapterBtn').addEventListener('click', () => {
  if (!book) return;
  pause();
  const ci = items[state.i].ci;
  chaptersDialog.querySelectorAll('[aria-current]').forEach((b) => b.removeAttribute('aria-current'));
  const btn = chaptersDialog.querySelector(`[data-ci="${ci}"]`);
  btn.setAttribute('aria-current', 'true');
  chaptersDialog.showModal();
  btn.scrollIntoView({ block: 'center' });
});

$('#chapterList').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-ci]');
  if (!btn) return;
  jumpTo(chapterStart[Number(btn.dataset.ci)]);
  chaptersDialog.close();
});

$('#closeChapters').addEventListener('click', () => chaptersDialog.close());
chaptersDialog.addEventListener('click', (e) => e.target === chaptersDialog && chaptersDialog.close());

// ---------- Help ----------
$('#helpBtn').addEventListener('click', () => { pause(); help.hidden = false; });
$('#helpOk').addEventListener('click', () => { help.hidden = true; store.set('rsvp:helped', true); });

// ---------- Screens: main menu → book picker → reader ----------
// Each screen is a history entry, so the browser's back button and Android's back
// button both step back through them. The reader's URL is ?book=<id>, so links to a
// book still open straight into it.
const screens = { home: $('#home'), library: $('#library') };
let screen = null;
let catalog = null;

function show(name) {
  const prev = screen;
  if (prev === 'reader' && name !== 'reader') pause();
  screen = name;
  const swap = () => {
    screens.home.hidden = name !== 'home';
    screens.library.hidden = name !== 'library';
  };
  // Menu to book picker: the snail dashes off and the red follows. Back plays it in reverse.
  if (prev === 'home' && name === 'library') pageWipe(1, swap);
  else if (prev === 'library' && name === 'home') pageWipe(-1, swap);
  else swap();
  if (name !== 'reader') document.title = 'Snailspace: Speed Reading';
  else if (book) document.title = `${book.title} · Snailspace`;
}

// ---------- Page transition: the snail speeds off to the right, a red circle chases it ----------
// The circle grows from where the snail sat until it fills the screen; the book picker's red
// background takes over from it. Going back runs the same animation backwards.
const WIPE_SNAIL_MS = 520;
const WIPE_CIRCLE_MS = 640;
const WIPE_FADE_MS = 180;     // the book picker's contents fading in or out
let wipeRun = null;           // the animations in flight, so a quick second tap can finish them

function pageWipe(dir, swap) {
  if (wipeRun) wipeRun.forEach((a) => a.finish());
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return swap();

  const wipe = $('#wipe');
  const circle = wipe.querySelector('.wipe-circle');
  const hero = $('#homeSnail');
  const content = [...screens.library.children];

  // Measure where the menu snail sits (the menu has to be shown for that).
  screens.home.hidden = false;
  const r = hero.getBoundingClientRect();
  const W = innerWidth, H = innerHeight;
  const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
  const R = Math.hypot(Math.max(cx, W - cx), Math.max(cy, H - cy));
  Object.assign(circle.style, { left: `${cx - R}px`, top: `${cy - R}px`, width: `${2 * R}px`, height: `${2 * R}px` });

  const runner = snail.cloneNode(true);
  runner.removeAttribute('id');
  runner.setAttribute('class', 'snail-svg pose-speedy');
  Object.assign(runner.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
  wipe.querySelector('.snail-svg')?.remove();
  wipe.append(runner);
  wipe.hidden = false;
  hero.style.visibility = 'hidden';

  const timing = (ms, delay, easing) => ({ duration: ms, delay, easing, fill: 'both', direction: dir > 0 ? 'normal' : 'reverse' });
  const dash = () => [
    runner.animate([{ transform: 'translateX(0)' }, { transform: `translateX(${W - r.left + 40}px)` }],
      timing(WIPE_SNAIL_MS, dir > 0 ? 0 : WIPE_CIRCLE_MS - WIPE_SNAIL_MS, 'cubic-bezier(.5, 0, .75, .25)')),
    circle.animate([{ transform: 'scale(0)' }, { transform: 'scale(1)' }],
      timing(WIPE_CIRCLE_MS, 0, 'cubic-bezier(.55, 0, .8, .35)')),
  ];
  const done = () => {
    wipe.hidden = true;
    runner.remove();
    hero.style.visibility = '';
    circle.getAnimations().forEach((a) => a.cancel());
    wipeRun = null;
  };

  if (dir > 0) {
    wipeRun = dash();
    Promise.all(wipeRun.map((a) => a.finished)).then(() => {
      swap();
      done();
      // The red stays; the page's contents and the title snail arrive on it.
      wipeRun = [
        ...content.map((el) => el.animate([{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }],
          { duration: WIPE_FADE_MS * 1.5, easing: 'ease-out' })),
        titleSnailArrive(),
      ];
    }, () => {});
  } else {
    // Fade the picker's contents, cover it with the full circle, then run the dash backwards.
    wipeRun = content.map((el) => el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: WIPE_FADE_MS, fill: 'forwards' }));
    Promise.all(wipeRun.map((a) => a.finished)).then(() => {
      const faded = wipeRun;
      wipeRun = dash();
      swap();
      faded.forEach((a) => a.cancel());
      return Promise.all(wipeRun.map((a) => a.finished));
    }).then(done, () => {});
  }
}

// The title snail speeds in from the left, then settles.
function titleSnailArrive() {
  const s = $('#titleSnail .snail-svg');
  s.setAttribute('class', 'snail-svg pose-speedy');
  const a = s.animate([{ transform: 'translateX(-70px)', opacity: 0 }, { transform: 'none', opacity: 1 }],
    { duration: 420, easing: 'cubic-bezier(.2, .8, .3, 1)' });
  a.finished.then(() => s.setAttribute('class', 'snail-svg pose-idle'), () => {});
  return a;
}

function navigate(state, url) {
  history.pushState(state, '', url);
  route(state);
}

function route(s) {
  if (s?.screen === 'reader') {
    show('reader');
    if (s.book !== bookId || !book) loadBook(s.book);
  } else if (s?.screen === 'library') {
    show('library');
    renderLibrary();
  } else {
    show('home');
  }
}

window.addEventListener('popstate', (e) => route(e.state));

const urlFor = (screenName) => location.pathname + (screenName === 'library' ? '#classics' : '');

// Ignore extra taps while the snail is already dashing off (they'd stack history entries).
$('#classicsBtn').addEventListener('click', () => screen === 'home' && navigate({ screen: 'library' }, urlFor('library')));
$('#libraryBack').addEventListener('click', () => screen === 'library' && history.back());
$('#readerBack').addEventListener('click', () => {
  // Opened from the library: step back to it. Opened from a link: replace with the library.
  if (history.state?.from === 'library') history.back();
  else { history.replaceState({ screen: 'library' }, '', urlFor('library')); route(history.state); }
});
// "Upload your own" is a placeholder for now.
$('#uploadBtn').addEventListener('click', () => {});

$('#bookList').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-book]');
  if (btn) navigate({ screen: 'reader', book: btn.dataset.book, from: 'library' }, `${location.pathname}?book=${btn.dataset.book}`);
});

function readingTime(words) {
  const min = Math.max(1, Math.round(words / state.wpm));
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
}

async function renderLibrary() {
  const list = $('#bookList');
  if (!catalog) {
    try {
      const res = await fetch('books/index.json');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      catalog = await res.json();
    } catch (err) {
      list.innerHTML = `<li class="book-empty">Couldn't load the book list (${esc(err.message)}).</li>`;
      return;
    }
  }
  list.innerHTML = catalog.map((b) => {
    const at = store.get(`rsvp:at:${b.id}`);
    const pct = at?.p != null ? Math.round(at.p * 100) : null;
    const meta = [b.kind, b.chapters && `${b.chapters} chapters`, `${readingTime(b.words)} at ${state.wpm} wpm`].filter(Boolean).join(' · ');
    const progress = pct == null ? ''
      : `<span class="book-progress-row"><span class="book-bar"><i style="width:${pct}%"></i></span>${pct >= 100 ? 'Finished' : `${pct}% read`}</span>`;
    // Books without a cover (stories taken from a collection) get a plain typeset one.
    const cover = b.cover
      ? `<img class="book-cover" src="books/${esc(b.cover)}" alt="" loading="lazy" decoding="async">`
      : `<span class="book-cover plain" aria-hidden="true"><span>${esc(b.title)}</span></span>`;
    return `<li><button class="book" data-book="${esc(b.id)}">${cover}
      <span class="book-info">
        <span class="book-title">${esc(b.title)}</span>
        <span class="book-author">${esc(b.author)}</span>
        <span class="book-meta">${esc(meta)}</span>${progress}
      </span>
    </button></li>`;
  }).join('');
}

// ---------- Loading a book ----------
let loadToken = 0;

async function loadBook(id) {
  const token = ++loadToken;
  pause();
  book = null;
  bookId = id;
  items = [];
  chapterStart = [];
  chapterLength = [];
  chapterWords = [];
  state.i = 0;
  state.w = 0;
  cards.forEach((card) => card.classList.add('empty'));
  const status = $('#status');
  status.textContent = 'Loading book…';
  status.hidden = false;
  $('#chapterTitle').textContent = 'Loading…';
  $('#position').textContent = '';
  $('#bookProgress').style.width = '0';

  let loaded;
  try {
    const res = await fetch(`books/${id}.json`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    loaded = await res.json();
  } catch (err) {
    if (token !== loadToken) return;
    status.textContent = `Couldn't load "${id}" (${err.message}).`;
    $('#chapterTitle').textContent = 'Snailspace';
    return;
  }
  if (token !== loadToken) return; // another book was picked while this one loaded
  book = loaded;

  // Each chapter: a title card, then its paragraphs and illustrations in order.
  book.chapters.forEach((c, ci) => {
    chapterStart.push(items.length);
    items.push({ kind: 'chapter', ci, wordsBefore: 0 });
    let n = 0;
    let total = 0;
    for (const p of c.paragraphs) {
      if (typeof p === 'string') {
        items.push({ kind: 'text', ci, n: n++, text: p, words: null, wordsBefore: total });
        total += words(items.length - 1).length;
      } else {
        items.push({ kind: 'image', ci, ...p, wordsBefore: total });
      }
    }
    chapterLength.push(n);
    chapterWords.push(total);
  });

  const saved = store.get(`rsvp:at:${bookId}`);
  state.i = clamp(saved?.i ?? chapterStart[book.start ?? 0] ?? 0, 0, items.length - 1);
  state.w = clamp(saved?.w ?? 0, 0, words(state.i).length);
  if (screen === 'reader') document.title = book.title ? `${book.title} · Snailspace` : 'Snailspace: Speed Reading';

  status.hidden = true;
  buildChapterList();
  renderAll();
  if (!store.get('rsvp:helped')) help.hidden = false;
}

// ---------- Start ----------
function init() {
  state.wpm = clamp(store.get('rsvp:wpm') ?? WPM_DEFAULT, WPM_MIN, WPM_MAX);
  $('#wpm').textContent = `${state.wpm} wpm`;

  // The main menu's snail is a copy of the reader's, without the id.
  const heroSnail = snail.cloneNode(true);
  heroSnail.removeAttribute('id');
  heroSnail.setAttribute('class', 'snail-svg pose-idle');
  $('#homeSnail').append(heroSnail);
  const titleSnail = heroSnail.cloneNode(true);
  $('#titleSnail').append(titleSnail);

  const requested = new URLSearchParams(location.search).get('book');
  let start;
  if (requested && /^[\w-]+$/.test(requested)) start = { screen: 'reader', book: requested };
  else if (location.hash === '#classics') start = { screen: 'library' };
  else start = { screen: 'home' };
  history.replaceState(start, '', location.pathname + location.search + location.hash);
  route(start);
}

init();

// Offline support for the installed web app (see sw.js). Inside the iOS and Android apps
// every file already ships with the app, so the service worker would only add stale copies.
const isNativeApp = !!window.Capacitor?.isNativePlatform?.();
if ('serviceWorker' in navigator && !isNativeApp) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

// Android back button: close an open popup, else step back a screen; on the main menu,
// send the app to the background like other Android apps do.
const nativeApp = window.Capacitor?.Plugins?.App;
if (isNativeApp && nativeApp) {
  nativeApp.addListener('backButton', () => {
    if (chaptersDialog.open) chaptersDialog.close();
    else if (!help.hidden) $('#helpOk').click();
    else if (screen === 'home') nativeApp.minimizeApp();
    else if (screen === 'reader') $('#readerBack').click();
    else history.back();
  });
}
