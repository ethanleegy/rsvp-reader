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
// Extra time on some words, as a share of a normal word's time (0.5 = half as long again).
// At higher speeds these shares grow (see pauseBoost), so a pause stays long enough to register.
const SENTENCE_END_EXTRA = 1.2; // . ! ? …
const CLAUSE_EXTRA = 0.5;       // , ; : —
const LONG_WORD_LETTERS = 8;    // words with more letters than this...
const LONG_WORD_EXTRA = 0.4;    // ...get this much extra
const CAPITAL_EXTRA = 0.35;     // capitalised words mid-sentence: names, places, unfamiliar words
const PAUSE_BOOST_POWER = 0.6;  // how fast the extras grow above the default speed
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
let bookWords = 0;        // words in the whole book; a word split at a dash counts once
let chapterWords = [];    // words per chapter (each item also records wordsBefore it in its chapter)
let timer = null;
const isNativeApp = !!window.Capacitor?.isNativePlatform?.();
const state = { i: 0, w: 0, wpm: WPM_DEFAULT, playing: false, busy: false };

// ---------- Storage (best effort; private mode may throw) ----------
const store = {
  get(key) { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} },
  remove(key) { try { localStorage.removeItem(key); } catch {} },
};

function save() {
  if (!book) return;
  // p (0..1) is how far through the book this is, for the library list.
  store.set(`rsvp:at:${bookId}`, { i: state.i, w: state.w, p: state.i / Math.max(1, items.length - 1) });
  store.set('rsvp:wpm', state.wpm);
  finish.save();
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

const SENTENCE_END = /[.!?…]["'”’)\]]*$/;
const CLAUSE_END = /[,;:—–]["'”’)\]]*$/;
// Titles whose full stop doesn't end the sentence ("Dr. Watson").
const TITLE = /^["'“‘(]*(Mr|Mrs|Ms|Messrs|Dr|St|Mt|Jr|Sr|Capt|Col|Gen|Lt|Sgt|Prof|Rev|Hon)\.$/;
const endsSentence = (word) => SENTENCE_END.test(word) && !TITLE.test(word);

// 1 at the default speed and below; above it the extras grow: about 1.5× at 600 wpm, 2× at 1000.
const pauseBoost = () => Math.max(1, state.wpm / WPM_DEFAULT) ** PAUSE_BOOST_POWER;

// A capitalised word that isn't just starting a sentence (or "I", "I'm"...): often a name
// or an unfamiliar word, which takes a moment longer to take in.
function isCapitalised(ws, w) {
  const word = ws[w].replace(/^[^\p{L}\p{N}]+/u, '');
  if (!/^\p{Lu}/u.test(word) || /^I(?![\p{L}])/u.test(word)) return false;
  return w > 0 && !endsSentence(ws[w - 1]);
}

// How long word w of a paragraph stays on screen.
function delayFor(ws, w) {
  const word = ws[w];
  let extra = 0;
  if (endsSentence(word)) extra += SENTENCE_END_EXTRA;
  else if (CLAUSE_END.test(word)) extra += CLAUSE_EXTRA;
  if ((word.match(/[\p{L}\p{N}]/gu) || []).length > LONG_WORD_LETTERS) extra += LONG_WORD_EXTRA;
  if (isCapitalised(ws, w)) extra += CAPITAL_EXTRA;
  return (60000 / state.wpm) * (1 + extra * pauseBoost());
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
      `<figure><img ${myBooks.isOwn(bookId) ? myBooks.pictureHtml(bookId, p.img) : `src="books/${esc(p.img)}"`} alt="${esc(p.alt || '')}"${p.lineart ? ' class="lineart"' : ''}>` +
      (p.caption ? `<figcaption>${esc(p.caption)}</figcaption>` : '') + '</figure>';
    myBooks.fillPictures(card.$.cover);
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
      : done ? (last ? 'The end ↑' : 'Swipe up for the next paragraph ↑')
      : state.w > 0 ? 'Paused · tap to resume'
      : 'Tap to play';

    // The faded paragraph follows along while playing, so pausing lands on the right spot.
    if (state.playing) showWord(current, ws, state.w);
    highlightWord(done ? -1 : state.w);
    $('#position').textContent = `¶ ${p.n + 1}/${chapterLength[p.ci]}`;
  } else {
    current.$.hint.textContent = last ? 'The end ↑' : p.kind === 'chapter' ? 'Swipe up to start ↑' : 'Swipe up to keep reading ↑';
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
  if (state.w >= ws.length) {
    pause();
    if (state.i === items.length - 1) finish.reached();
    return;
  }
  update();
  nextWordIn(delayFor(ws, state.w));
}

function nextWordIn(ms) {
  clearTimeout(timer);
  timer = setTimeout(() => { reminders.word(ms); finish.word(ms); state.w++; tick(); }, ms);
}

// hold: extra time on the first word so the eye can settle on it.
function play(hold = 0) {
  if (state.busy) return;
  if (!isText(state.i)) return go(1); // play on a title or picture card moves on
  clearTimeout(timer);
  if (state.w >= words(state.i).length) state.w = 0; // replay a finished paragraph
  state.playing = true;
  update();
  reminders.reading();
  nextWordIn(hold + delayFor(words(state.i), state.w));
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
  reminders.paused();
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
  if (target >= items.length) {
    // Past the last card is the finish screen.
    if (state.playing) pause();
    animateTrack('0px');
    finish.open();
    return;
  }
  if (target < 0) {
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
    else if (target === items.length - 1) finish.reached(); // a picture that ends the book
    else if (dir > 0 && items[target].kind === 'chapter') habit.offer('chapter'); // the last chapter is done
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
  if (!book || screen !== 'reader' || chaptersDialog.open || habit.open || !help.hidden) return;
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

// ---------- Screens: main menu → book picker → book preview → reader ----------
// Each screen is a history entry, so the browser's back button and Android's back
// button both step back through them. The reader's URL is ?book=<id>, so links to a
// book still open straight into it; a preview is #classics/<id>, and Settings is #settings.
// The reader's own books are the same two pages at #yours and #yours/<id>.
// The finish screen is ?book=<id>#end; opening that afresh goes to the reader.
const screens = { welcome: $('#welcome'), home: $('#home'), library: $('#library'), preview: $('#preview'), settings: $('#settings'), finish: $('#finish') };
let screen = null;
let catalog = null;

function show(name) {
  const prev = screen;
  if (prev === 'reader' && name !== 'reader') pause();
  screen = name;
  const swap = () => { for (const [k, el] of Object.entries(screens)) el.hidden = k !== name; };

  // Menu ⇄ book picker and preview ⇄ reader: the snail dashes off with a red ring behind it.
  // Book picker ⇄ preview: the list flies off to the left and the preview flies in.
  // Going back plays the same animation in reverse.
  switch (`${prev}>${name}`) {
    case 'home>library': ringWipe({ from: $('#homeSnail'), run: 1, dir: 1, swap, arrive: libraryArrive }); break;
    case 'library>home': ringWipe({ from: $('#homeSnail'), run: 1, dir: -1, swap, reveal: 'home', leave: [...screens.library.children] }); break;
    case 'library>preview': slide(1, swap); break;
    case 'preview>library': slide(-1, swap); break;
    case 'preview>reader': ringWipe({ from: $('#previewSnail'), run: 1, dir: 1, swap, hold: () => readerReady }); break;
    case 'finish>library': ringWipe({ from: $('#finishSnail'), run: 1, dir: 1, swap, arrive: libraryArrive }); break;
    case 'reader>preview': ringWipe({ from: $('#previewSnail'), run: 1, dir: -1, swap, reveal: 'preview', leave: readerParts() }); break;
    default: finishTransition(); swap();
  }
  // Going back out of the reader is a break in reading: maybe offer habit setup.
  if ((prev === 'reader' && name === 'preview') || (prev === 'preview' && name === 'library')
    || prev === 'finish') habit.atBreak(name);
  if (name !== 'reader') document.title = 'Snailspace: Speed Reading';
  else if (book) document.title = `${book.title} · Snailspace`;
}

// ---------- Page transitions ----------
const RING_SNAIL_MS = 520;    // the snail's dash off screen
const RING_CIRCLE_MS = 640;   // each circle growing to fill the screen
const RING_GAP_MS = 170;      // the background-coloured circle starts this much after the red one
const SLIDE_MS = 380;
const FADE_MS = 180;          // a page's contents fading in or out around the ring
let transition = null;        // animations in flight, so a quick second tap can finish them
const RING_HOLD_MAX_MS = 1500; // longest the covered screen waits for a book on a slow connection

// Setting up a big book freezes the page for a moment, so it waits until the ring has
// covered the screen, where the pause can't be seen (see loadBook).
let covered = null;           // resolves once the ring covers the screen; null when nothing is animating
let uncover = () => {};
const whenCovered = () => covered ?? Promise.resolve();

const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const allFinished = (anims) => Promise.all(anims.map((a) => a.finished));
const readerParts = () => [$('header.bar'), $('#feed'), $('.chapter-track'), $('footer.controls')];

function finishTransition() {
  if (transition) transition.forEach((a) => a.finish());
  transition = null;
}

// The snail (a copy of the one in `from`) speeds off to the right (run 1) or left (run -1)
// while a red circle and then a background-coloured one grow from where it sat, so a red
// ring sweeps out across the screen. The new page's background takes over from the last
// circle. dir -1 runs it all backwards: `leave` fades, the circles shrink, the snail returns.
function ringWipe({ from, run, dir, swap, arrive, reveal, hold, leave = [] }) {
  finishTransition();
  if (reducedMotion()) return swap();

  const wipe = $('#wipe');
  const [red, dark] = wipe.querySelectorAll('.wipe-circle');

  // Measure where the snail sits; going back, its page is still hidden, so show it for a moment.
  if (reveal) screens[reveal].hidden = false;
  const r = from.getBoundingClientRect();
  if (reveal) screens[reveal].hidden = true;
  const W = innerWidth, H = innerHeight;
  const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
  const R = Math.hypot(Math.max(cx, W - cx), Math.max(cy, H - cy));
  for (const c of [red, dark]) {
    Object.assign(c.style, { left: `${cx - R}px`, top: `${cy - R}px`, width: `${2 * R}px`, height: `${2 * R}px` });
  }

  const runner = snail.cloneNode(true);
  runner.removeAttribute('id');
  runner.setAttribute('class', 'snail-svg pose-speedy');
  Object.assign(runner.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
  wipe.querySelector('.snail-svg')?.remove();
  wipe.append(runner);

  // One timeline; backwards, each piece starts where it would have ended.
  const total = RING_GAP_MS + RING_CIRCLE_MS;
  const part = (el, frames, duration, delay, easing) => el.animate(frames, {
    duration, easing, fill: 'both',
    delay: dir > 0 ? delay : total - delay - duration,
    direction: dir > 0 ? 'normal' : 'reverse',
  });
  const flip = run < 0 ? ' scaleX(-1)' : '';
  const away = run > 0 ? W - r.left + 40 : -(r.right + 40);
  const grow = [{ transform: 'scale(0)' }, { transform: 'scale(1)' }];
  const play = () => {
    wipe.hidden = false;
    from.style.visibility = 'hidden';
    return [
      part(runner, [{ transform: `translateX(0)${flip}` }, { transform: `translateX(${away}px)${flip}` }],
        RING_SNAIL_MS, 0, 'cubic-bezier(.5, 0, .75, .25)'),
      part(red, grow, RING_CIRCLE_MS, 0, 'cubic-bezier(.55, 0, .8, .35)'),
      part(dark, grow, RING_CIRCLE_MS, RING_GAP_MS, 'cubic-bezier(.55, 0, .8, .35)'),
    ];
  };
  const cleanup = () => {
    wipe.hidden = true;
    runner.remove();
    from.style.visibility = '';
    [red, dark].forEach((c) => c.getAnimations().forEach((a) => a.cancel()));
    transition = null;
  };

  if (dir > 0) {
    transition = play();
    covered = new Promise((res) => { uncover = res; });
    allFinished(transition).then(() => {
      // Fully covered: let the next page finish setting up (within reason) before showing it.
      uncover();
      covered = null;
      return hold && Promise.race([hold(), new Promise((res) => setTimeout(res, RING_HOLD_MAX_MS))]);
    }).then(() => {
      swap();
      cleanup();
      transition = arrive?.() ?? null;
    }, () => {});
  } else {
    // Fade the page being left, cover it with the full circles, then run the dash backwards.
    transition = leave.map((el) => el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: FADE_MS, fill: 'forwards' }));
    allFinished(transition).then(() => {
      const faded = transition;
      transition = play();
      swap();
      faded.forEach((a) => a.cancel());
      return allFinished(transition);
    }).then(cleanup, () => {});
  }
}

// The book list flies off to the left as the preview flies in from the right (dir 1), or back.
function slide(dir, swap) {
  finishTransition();
  if (reducedMotion()) return swap();
  const list = $('#bookList');
  screens.library.hidden = false;
  screens.preview.hidden = false;
  const opts = { duration: SLIDE_MS, easing: 'cubic-bezier(.65, 0, .35, 1)', fill: 'both', direction: dir > 0 ? 'normal' : 'reverse' };
  transition = [
    list.animate([{ transform: 'none' }, { transform: 'translateX(-100%)' }], opts),
    screens.preview.animate([{ transform: 'translateX(100%)' }, { transform: 'none' }], opts),
  ];
  allFinished(transition).then(() => {
    swap();
    transition.forEach((a) => a.cancel());
    transition = null;
  }, () => {});
}

// The book picker's snail is as tall as the title, search and filters beside it.
// (CSS can't derive a width from a stretched height, so size it here.)
new ResizeObserver(([entry]) => {
  $('#titleSnail').style.width = `${Math.round(entry.contentRect.height * 212 / 150)}px`;
}).observe($('.library-controls'));

// After the ring: the book picker's contents fade up and its snail speeds in from the left.
function libraryArrive() {
  const s = $('#titleSnail .snail-svg');
  s.setAttribute('class', 'snail-svg pose-speedy');
  const zoom = s.animate([{ transform: 'translateX(-180px)', opacity: 0 }, { transform: 'none', opacity: 1 }],
    { duration: 480, easing: 'cubic-bezier(.2, .8, .3, 1)' });
  zoom.finished.then(() => s.setAttribute('class', 'snail-svg pose-idle'), () => {});
  return [
    ...[...screens.library.children].map((el) => el.animate(
      [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }],
      { duration: FADE_MS * 1.5, easing: 'ease-out' })),
    zoom,
  ];
}

// ---------- Navigation ----------
function navigate(state, url) {
  history.pushState(state, '', url);
  route(state);
}

function route(s) {
  if (s?.screen === 'finish' && book && s.book === bookId && state.i === items.length - 1) {
    show('finish');
    finish.show();
  } else if (s?.screen === 'reader' || s?.screen === 'finish') {
    const restart = finish.takeRestart() || s.restart;
    if (restart) {
      // "Start": forget the saved place. Drop the flag so going forward again won't restart.
      store.set(`rsvp:at:${s.book}`, null);
      finish.reset(s.book);
      history.replaceState({ ...s, restart: false }, '', location.href);
    }
    // Start loading first so the ring transition can wait for the book to be ready.
    if (s.book !== bookId || !book) readerReady = loadBook(s.book);
    else {
      readerReady = Promise.resolve();
      if (restart) jumpTo(chapterStart[book.start ?? 0] ?? 0);
    }
    show('reader');
  } else if (s?.screen === 'preview') {
    renderPreview(s.book);
    show('preview');
  } else if (s?.screen === 'library') {
    setShelf(s.shelf ?? 'classics');
    renderLibrary();
    show('library');
  } else if (s?.screen === 'settings') {
    show('settings');
    habit.showSettings();
  } else if (s?.screen === 'welcome') {
    show('welcome');
    welcome.start();
  } else {
    show('home');
  }
}

window.addEventListener('popstate', (e) => { habit.close(); myBooks.close(); route(e.state); });

const settingsUrl = () => `${location.pathname}#settings`;
const shelfOf = (id) => (myBooks.isOwn(id) ? 'yours' : 'classics');
const libraryUrl = (shelf = 'classics') => `${location.pathname}#${shelf}`;
const previewUrl = (id) => `${location.pathname}#${shelfOf(id)}/${id}`;
const readerUrl = (id) => `${location.pathname}?book=${id}`;

// Ignore extra taps while a transition is already under way (they'd stack history entries).
$('#classicsBtn').addEventListener('click', () => screen === 'home' && navigate({ screen: 'library', from: 'home' }, libraryUrl()));
$('#libraryBack').addEventListener('click', () => {
  if (screen !== 'library') return;
  if (history.state?.from === 'home') history.back();
  else { history.replaceState({ screen: 'home' }, '', location.pathname); route(history.state); }
});
$('#settingsBtn').addEventListener('click', () => screen === 'home' && navigate({ screen: 'settings', from: 'home' }, settingsUrl()));
$('#settingsBack').addEventListener('click', () => {
  if (screen !== 'settings') return;
  if (history.state?.from === 'home') history.back();
  else { history.replaceState({ screen: 'home' }, '', location.pathname); route(history.state); }
});
$('#ownBtn').addEventListener('click', () => screen === 'home' && navigate({ screen: 'library', shelf: 'yours', from: 'home' }, libraryUrl('yours')));

$('#bookList').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-book]');
  if (btn && screen === 'library') navigate({ screen: 'preview', book: btn.dataset.book, from: 'library' }, previewUrl(btn.dataset.book));
});

// Back from a page opened straight from a link has nowhere to go back to, so it replaces itself.
$('#previewBack').addEventListener('click', () => {
  if (screen !== 'preview') return;
  if (history.state?.from === 'library') history.back();
  else {
    const shelf = shelfOf(history.state?.book);
    history.replaceState({ screen: 'library', shelf }, '', libraryUrl(shelf));
    route(history.state);
  }
});
$('#readerBack').addEventListener('click', () => {
  if (screen !== 'reader') return;
  if (history.state?.from === 'preview') history.back();
  else { history.replaceState({ screen: 'preview', book: bookId }, '', previewUrl(bookId)); route(history.state); }
});

function openReader(restart) {
  const id = history.state?.book;
  if (screen === 'preview' && id) navigate({ screen: 'reader', book: id, from: 'preview', restart }, readerUrl(id));
}
$('#continueBtn').addEventListener('click', () => openReader(false));
$('#startBtn').addEventListener('click', () => openReader(true));

// ---------- Book list ----------
const VIEW_KEY = 'rsvp:view';
const lib = { shelf: 'classics', query: '', filter: 'All', view: store.get(VIEW_KEY) === 'grid' ? 'grid' : 'list' };

// Which books the picker shows: 'classics' or 'yours'.
function setShelf(shelf) {
  if (lib.shelf !== shelf) {
    lib.query = '';
    $('#bookSearch').value = '';
    $('#bookList').innerHTML = '';
  }
  lib.shelf = shelf;
  const own = shelf === 'yours';
  $('#libraryTitle').textContent = own ? MY_BOOKS.title : 'The classics';
  $('#libraryNote').textContent = MY_BOOKS.note;
  $('#libraryNote').hidden = !own;
  $('#bookFilters').hidden = own;
  $('#bookSearch').hidden = own && !myBooks.list.length;
}

function readingTime(words) {
  const min = Math.max(1, Math.round(words / state.wpm));
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
}

// "2h 51m", or "67h" for a long book: fits a stat tile on one line. So do "208k" and "1.21M" words.
const shortCount = (n) => (n < 1e5 ? n.toLocaleString('en') : n < 999500 ? `${Math.round(n / 1000)}k` : `${(n / 1e6).toFixed(2)}M`);
function shortTime(words) {
  const min = Math.max(1, Math.round(words / state.wpm));
  return min < 60 ? `${min}m` : min < 600 ? `${Math.floor(min / 60)}h ${min % 60}m` : `${Math.round(min / 60)}h`;
}

const progressOf = (id) => {
  const p = store.get(`rsvp:at:${id}`)?.p;
  return p == null ? null : Math.round(p * 100);
};

let catalogLoad = null;
function loadCatalog() {
  catalogLoad ??= fetch('books/index.json')
    .then((res) => { if (!res.ok) throw new Error(`HTTP ${res.status}`); return res.json(); })
    .then((list) => (catalog = list))
    .catch((err) => { catalogLoad = null; throw err; });
  return catalogLoad;
}

// One of the classics or one of the reader's own, once their lists have loaded.
const findBook = (id) => (myBooks.isOwn(id) ? myBooks.find(id) : catalog?.find((b) => b.id === id));
// The list that book `id` is in.
const loadBooks = (id) => (myBooks.isOwn(id) ? myBooks.load() : loadCatalog());
const loadEverything = () => Promise.allSettled([loadCatalog(), myBooks.load()]);

const coverSrc = (b) => b?.coverUrl ?? (b?.cover ? `books/${b.cover}` : null);

function coverHtml(b, cls = 'book-cover') {
  // Books without a cover (stories taken from a collection) get a plain typeset one.
  const src = coverSrc(b);
  return src
    ? `<img class="${cls}" src="${esc(src)}" alt="" decoding="async">`
    : `<span class="${cls} plain" aria-hidden="true"><span>${esc(b.title)}</span></span>`;
}

async function renderLibrary() {
  const list = $('#bookList');
  const { shelf } = lib;
  const own = shelf === 'yours';
  let books;
  try {
    books = await (own ? myBooks.load() : loadCatalog());
    if (lib.shelf !== shelf) return; // they've moved on to the other one
  } catch (err) {
    list.innerHTML = `<li class="book-empty">Couldn't load the book list (${esc(err.message)}).</li>`;
    return;
  }
  if (own) $('#bookSearch').hidden = !books.length;
  else renderFilters();
  list.classList.toggle('grid', lib.view === 'grid');
  document.querySelectorAll('[data-view]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.view === lib.view));

  const q = lib.query.trim().toLowerCase();
  const shown = books.filter((b) => {
    if (q && !`${b.title} ${b.author}`.toLowerCase().includes(q)) return false;
    if (own) return true;
    if (lib.filter === 'Reading') { const pct = progressOf(b.id); return pct != null && pct < 100; }
    return lib.filter === 'All' || b.kind === lib.filter;
  });
  const top = own ? myBooks.addHtml() : '';
  if (!shown.length) {
    list.innerHTML = top + (own && !books.length ? myBooks.emptyHtml() : '<li class="book-empty">No books match.</li>');
    return;
  }
  list.innerHTML = top + shown.map((b) => {
    const pct = progressOf(b.id);
    const meta = [b.kind, b.chapters && `${b.chapters} ${MY_BOOKS.chapters[b.chapters === 1 ? 0 : 1]}`, `${readingTime(b.words)} at ${state.wpm} wpm`].filter(Boolean).join(' · ');
    const progress = pct == null ? ''
      : `<span class="book-progress-row"><span class="book-bar"><i style="width:${pct}%"></i></span><span class="book-pct">${pct >= 100 ? 'Finished' : `${pct}% read`}</span></span>`;
    return `<li><button class="book" data-book="${esc(b.id)}">${coverHtml(b)}
      <span class="book-info">
        <span class="book-title">${esc(b.title)}</span>
        ${b.author ? `<span class="book-author">${esc(b.author)}</span>` : ''}
        <span class="book-meta">${esc(meta)}</span>${progress}
      </span>
    </button></li>`;
  }).join('');
}

// Filter chips: everything, books in progress (if any), then each kind of book, most common first.
function renderFilters() {
  const counts = {};
  catalog.forEach((b) => { counts[b.kind] = (counts[b.kind] || 0) + 1; });
  const reading = catalog.some((b) => { const pct = progressOf(b.id); return pct != null && pct < 100; });
  const chips = ['All', ...(reading ? ['Reading'] : []), ...Object.keys(counts).sort((a, b) => counts[b] - counts[a])];
  if (!chips.includes(lib.filter)) lib.filter = 'All';
  $('#bookFilters').innerHTML = chips.map((c) =>
    `<button class="chip" data-filter="${esc(c)}" aria-pressed="${c === lib.filter}">${esc(c)}</button>`).join('');
}

$('#bookSearch').addEventListener('input', (e) => { lib.query = e.target.value; renderLibrary(); });
$('#bookFilters').addEventListener('click', (e) => {
  const chip = e.target.closest('[data-filter]');
  if (chip) { lib.filter = chip.dataset.filter; renderLibrary(); }
});
document.querySelector('.view-toggle').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-view]');
  if (btn) { lib.view = btn.dataset.view; store.set(VIEW_KEY, lib.view); renderLibrary(); }
});

// ---------- Book preview ----------
async function renderPreview(id) {
  const own = myBooks.isOwn(id);
  $('#removeBook').hidden = !own;
  try {
    await loadBooks(id);
  } catch {
    return;
  }
  if (history.state?.book !== id) return;
  const b = findBook(id);
  if (!b) {
    // A link to a book they've since removed.
    if (own && screen === 'preview') $('#previewBack').click();
    return;
  }
  const pct = progressOf(id);
  const started = pct != null && pct > 0 && pct < 100;
  const left = started ? Math.round(b.words * (1 - pct / 100)) : b.words;
  const stat = (value, label) => `<div class="stat"><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>`;

  $('#previewCover').innerHTML = coverHtml(b, 'preview-cover-img');
  $('#previewKind').textContent = b.kind || '';
  $('#previewTitle').textContent = b.title;
  $('#previewAuthor').textContent = b.author;
  $('#previewStats').innerHTML = [
    b.chapters ? stat(String(b.chapters), b.chapters === 1 ? 'Chapter' : 'Chapters') : stat('1', 'Story'),
    stat(shortCount(b.words), 'Words'),
    stat(shortTime(left), started ? `Left at ${state.wpm} wpm` : `At ${state.wpm} wpm`),
    stat(pct == null || pct === 0 ? 'New' : pct >= 100 ? 'Done' : `${pct}%`, 'Read'),
  ].join('');
  // Continue only makes sense once a book has been started; Start always begins at chapter one.
  $('#continueBtn').hidden = !started;
  if (id !== bookId || !book) prefetchBook(id); // so it's downloaded before Continue or Start
  $('#startBtn').classList.toggle('primary', !started);
}

// ---------- Loading a book ----------
let loadToken = 0;
let readerReady = Promise.resolve();

// Book downloads, started early from the preview page. Only the latest is kept.
let prefetched = { id: null, json: null };
function prefetchBook(id) {
  if (prefetched.id === id) return prefetched.json;
  const json = myBooks.isOwn(id) ? myBooks.text(id) : fetch(`books/${id}.json`).then((res) => {
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  });
  json.catch(() => { if (prefetched.json === json) prefetched = { id: null, json: null }; });
  prefetched = { id, json };
  return json;
}

// One of the reader's own books has been removed: drop everything saved about it.
function forgetBook(id) {
  if (bookId === id) { pause(); book = null; }
  if (prefetched.id === id) prefetched = { id: null, json: null };
  store.remove(`rsvp:at:${id}`);
  store.remove(`rsvp:read:${id}`);
  if (reminders.saved.read?.id === id) reminders.change({ read: null });
}

async function loadBook(id) {
  const token = ++loadToken;
  pause();
  book = null;
  bookId = id;
  items = [];
  chapterStart = [];
  chapterLength = [];
  chapterWords = [];
  bookWords = 0;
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
    loaded = await prefetchBook(id);
    await whenCovered();
  } catch (err) {
    if (token !== loadToken) return;
    status.textContent = myBooks.isOwn(id) ? `Couldn't open this book (${err.message}).` : `Couldn't load "${id}" (${err.message}).`;
    $('#chapterTitle').textContent = 'Snailspace';
    return;
  }
  if (token !== loadToken) return; // another book was picked while this one loaded
  prefetched = { id: null, json: null }; // the reader keeps its own copy from here on
  book = loaded;

  // Each chapter: a title card, then its paragraphs and illustrations in order.
  book.chapters.forEach((c, ci) => {
    chapterStart.push(items.length);
    items.push({ kind: 'chapter', ci, wordsBefore: 0, first: bookWords });
    let n = 0;
    let total = 0;
    for (const p of c.paragraphs) {
      if (typeof p === 'string') {
        items.push({ kind: 'text', ci, n: n++, text: p, words: null, wordsBefore: total, first: bookWords });
        total += words(items.length - 1).length;
        bookWords += items.at(-1).glued.filter((g) => !g).length;
      } else {
        items.push({ kind: 'image', ci, ...p, wordsBefore: total, first: bookWords });
      }
    }
    chapterLength.push(n);
    chapterWords.push(total);
  });

  const saved = store.get(`rsvp:at:${bookId}`);
  state.i = clamp(saved?.i ?? chapterStart[book.start ?? 0] ?? 0, 0, items.length - 1);
  state.w = clamp(saved?.w ?? 0, 0, words(state.i).length);
  finish.load(saved);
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
  $('#titleSnail').append(heroSnail.cloneNode(true));
  $('#previewSnail').append(heroSnail.cloneNode(true));
  $('#habitSnail').append(heroSnail.cloneNode(true));
  $('#finishSnail').append(heroSnail.cloneNode(true));
  $('#ownSnail').append(heroSnail.cloneNode(true));
  $('#welcomeSnail').append(heroSnail.cloneNode(true));
  welcome.init();

  const requested = new URLSearchParams(location.search).get('book');
  let start;
  if (requested && /^[\w-]+$/.test(requested)) start = { screen: 'reader', book: requested };
  else if (/^#(classics|yours)\/[\w-]+$/.test(location.hash)) start = { screen: 'preview', book: location.hash.split('/')[1] };
  else if (/^#(classics|yours)$/.test(location.hash)) start = { screen: 'library', shelf: location.hash.slice(1) };
  else if (location.hash === '#settings') start = { screen: 'settings' };
  else start = { screen: location.hash === '#welcome' || welcome.due() ? 'welcome' : 'home' };
  history.replaceState(start, '', location.pathname + location.search + (start.screen === 'reader' ? '' : location.hash));
  route(start);
}

reminders.start({
  native: isNativeApp ? window.Capacitor.Plugins?.LocalNotifications : null,
  getSnapshot: readingSnapshot,
  openBook: openFromReminder,
  onChange: () => habit.update(),
});
habit.start();
finish.start();
myBooks.start();
init();
if (screen !== 'reader') habit.offer('opened');

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    reminders.opened();
    if (isNativeApp) habit.offer('opened');
    return;
  }
  // Stop on the current word when the app or tab is left, so it's still there on the way back
  // and time away doesn't count as reading.
  if (state.playing) pause();
  reminders.leaving();
});

// Offline support for the installed web app (see sw.js). Inside the iOS and Android apps
// every file already ships with the app, so the service worker would only add stale copies.
if ('serviceWorker' in navigator && !isNativeApp) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

// Android back button: close an open popup, else step back a screen; on the main menu,
// send the app to the background like other Android apps do.
const nativeApp = window.Capacitor?.Plugins?.App;
if (isNativeApp && nativeApp) {
  nativeApp.addListener('backButton', () => {
    if (chaptersDialog.open) chaptersDialog.close();
    else if (habit.open) habit.back();
    else if (myBooks.open) myBooks.close();
    else if (!help.hidden) $('#helpOk').click();
    else if (screen === 'home' || screen === 'welcome') nativeApp.minimizeApp();
    else if (screen === 'reader') $('#readerBack').click();
    else if (screen === 'settings') $('#settingsBack').click();
    else history.back();
  });
}

// ---------- Habit and reminders (see habit.js and reminders.js) ----------
// What reminders and Settings need to know about the open book.
function readingSnapshot() {
  if (!book) return null;
  const p = items[state.i];
  const inChapter = p.wordsBefore + Math.min(state.w, words(state.i).length);
  const sum = (list) => list.reduce((a, b) => a + b, 0);
  return {
    id: bookId,
    title: book.title,
    chapter: book.chapters[p.ci].title,
    percent: (state.i / Math.max(1, items.length - 1)) * 100,
    finished: state.i === items.length - 1,
    chapterLeft: chapterWords[p.ci] - inChapter,
    bookLeft: sum(chapterWords.slice(p.ci)) - inChapter,
    chaptersLeft: chapterWords.filter((n, ci) => n && (ci > p.ci || (ci === p.ci && n > inChapter))).length,
    wpm: state.wpm,
  };
}

function openFromReminder(id) {
  if (chaptersDialog.open) chaptersDialog.close();
  habit.close();
  myBooks.close();
  if (screen === 'reader' && bookId === id) return;
  const s = { screen: 'reader', book: id };
  if (screen === 'reader') { history.replaceState(s, '', readerUrl(id)); route(s); }
  else navigate(s, readerUrl(id));
}
