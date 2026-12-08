'use strict';

// ---------- Settings ----------
const CONTEXT_WORDS = 2;        // grey words shown either side of the current word
const WPM_DEFAULT = 300;
const WPM_MIN = 100;
const WPM_MAX = 1000;
const WPM_STEP = 25;
const PX_PER_WPM_STEP = 15;     // horizontal drag distance per speed step
const SWIPE_MS = 280;
const HOLD_MS = 1000;           // first word stays still this long after a swipe or skip
const SKIP_WORDS = 5;           // words jumped by a double tap
const DOUBLE_TAP_MS = 280;      // max gap between the two taps of a double tap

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
    text: card.querySelector('.text p'),
    pre: card.querySelector('.pre'),
    pivot: card.querySelector('.pivot'),
    post: card.querySelector('.post'),
    hint: card.querySelector('.hint'),
    bar: card.querySelector('.progress i'),
  };
  track.appendChild(card);
  return card;
});
const current = cards[1]; // cards[0] is the previous paragraph, cards[2] the next

// ---------- State ----------
let book = null;
let bookId = 'alice-in-wonderland';
let paras = [];           // flat list: { ci: chapter index, n: index in chapter, text, words }
let chapterStart = [];    // first paragraph index of each chapter
let timer = null;
const state = { i: 0, w: 0, wpm: WPM_DEFAULT, playing: false, busy: false };

// ---------- Storage (best effort; private mode may throw) ----------
const store = {
  get(key) { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} },
};

function save() {
  store.set(`rsvp:pos:${bookId}`, { i: state.i, w: state.w });
  store.set('rsvp:wpm', state.wpm);
}

// ---------- Text helpers ----------
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// A dash between two words ("ago—never", "said—“Come"), but not one that only touches
// a quote mark ("ever—”", "“—and"), which would leave the quote flashing on its own.
const DASH_BREAK = /([^\s“‘"'—–])([—–])(?=[“‘"']?[\p{L}\p{N}])/gu;

function words(i) {
  const p = paras[i];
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
  if (word.length > 8) ms *= 1.2;
  return ms;
}

// ---------- Rendering ----------
function renderCard(card, i) {
  const p = paras[i];
  card.classList.toggle('empty', !p);
  card.classList.remove('playing');
  if (!p) return;
  card.$.chapter.textContent = p.n === 0 ? book.chapters[p.ci].title : '';
  // Words split at a dash are rejoined without a space, so "ago—never" reads naturally.
  card.$.text.innerHTML = words(i)
    .map((w, k) => `<span data-w="${k}">${esc(w)}</span>${p.glued[k] ? '' : ' '}`)
    .join('');
  card.$.textBox.scrollTop = 0;
  card.$.bar.style.width = '0%';
  card.$.hint.textContent = '';
}

function renderAll() {
  cards.forEach((card, k) => renderCard(card, state.i - 1 + k));
  update();
}

// Reflect the current state onto the current card, header and controls.
function update() {
  const ws = words(state.i);
  const done = state.w >= ws.length;
  const p = paras[state.i];
  const chapter = book.chapters[p.ci];

  current.classList.toggle('playing', state.playing);
  current.$.bar.style.width = `${(Math.min(state.w + (state.playing ? 1 : 0), ws.length) / ws.length) * 100}%`;
  current.$.hint.textContent = state.playing ? ''
    : done ? (state.i < paras.length - 1 ? 'Swipe up for the next paragraph ↑' : 'The end')
    : state.w > 0 ? 'Paused · tap to resume'
    : 'Tap to play';

  // The faded paragraph follows along while playing, so pausing lands on the right spot.
  if (state.playing) showWord(ws);
  highlightWord(done ? -1 : state.w);

  $('#chapterTitle').textContent = chapter.title || book.title;
  $('#position').textContent = `¶ ${p.n + 1}/${chapter.paragraphs.length}`;
  $('#bookProgress').style.width = `${(state.i / Math.max(1, paras.length - 1)) * 100}%`;
  playBtn.textContent = state.playing ? '❚❚' : '▶';
  playBtn.setAttribute('aria-label', state.playing ? 'Pause' : 'Play');
}

function showWord(ws) {
  const [a, b, c] = splitWord(ws[state.w]);
  const before = ws.slice(Math.max(0, state.w - CONTEXT_WORDS), state.w).join(' ');
  const after = ws.slice(state.w + 1, state.w + 1 + CONTEXT_WORDS).join(' ');
  current.$.pre.innerHTML = (before ? `<span class="ctx">${esc(before)} </span>` : '') + esc(a);
  current.$.pivot.textContent = b;
  current.$.post.innerHTML = esc(c) + (after ? `<span class="ctx"> ${esc(after)}</span>` : '');
}

function highlightWord(k) {
  const box = current.$.textBox;
  box.querySelector('.now')?.classList.remove('now');
  const el = current.$.text.children[k];
  if (!el) return;
  el.classList.add('now');
  box.scrollTop = el.offsetTop - box.clientHeight / 2 + el.offsetHeight / 2;
}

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
  clearTimeout(timer);
  if (state.w >= words(state.i).length) state.w = 0; // replay a finished paragraph
  state.playing = true;
  update();
  nextWordIn(hold + delayFor(words(state.i)[state.w]));
}

function skip(dir) {
  state.w = clamp(state.w + dir * SKIP_WORDS, 0, words(state.i).length - 1);
  toast(dir < 0 ? `« ${SKIP_WORDS} words` : `${SKIP_WORDS} words »`);
  play(HOLD_MS);
}

function pause() {
  clearTimeout(timer);
  state.playing = false;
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
  if (target < 0 || target >= paras.length) {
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
    renderAll();
    save();
    play(HOLD_MS);
  });
}

function jumpTo(i) {
  clearTimeout(timer);
  state.playing = false;
  state.i = clamp(i, 0, paras.length - 1);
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
    if (Math.hypot(dx, dy) < 10) return;
    gesture.axis = Math.abs(dy) > Math.abs(dx) ? 'y' : 'x';
    if (gesture.axis === 'y') clearTimeout(timer); // hold the word while dragging
  }
  if (gesture.axis === 'y') {
    const atEdge = (dy > 0 && state.i === 0) || (dy < 0 && state.i === paras.length - 1);
    track.style.transform = `translateY(${atEdge ? dy * 0.25 : dy}px)`;
  } else {
    setWpm(gesture.wpm + Math.round(dx / PX_PER_WPM_STEP) * WPM_STEP);
  }
});

feed.addEventListener('pointerup', (e) => {
  if (!gesture) return;
  const g = gesture;
  gesture = null;
  const dy = e.clientY - g.y;
  const dt = performance.now() - g.t;

  if (!g.axis) {
    if (dt < 500) onTap(e);
  } else if (g.axis === 'x') {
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
  if (!book || chaptersDialog.open || !help.hidden) return;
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
    `<li><button data-ci="${ci}"><span>${esc(c.title || `Section ${ci + 1}`)}</span><small>${c.paragraphs.length} ¶</small></button></li>`
  ).join('');
}

$('#chapterBtn').addEventListener('click', () => {
  if (!book) return;
  pause();
  const ci = paras[state.i].ci;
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

// ---------- Start ----------
async function init() {
  const requested = new URLSearchParams(location.search).get('book');
  if (requested && /^[\w-]+$/.test(requested)) bookId = requested;

  try {
    const res = await fetch(`books/${bookId}.json`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    book = await res.json();
  } catch (err) {
    $('#status').textContent = `Couldn't load "${bookId}" (${err.message}).`;
    $('#chapterTitle').textContent = 'RSVP Reader';
    return;
  }

  book.chapters.forEach((c, ci) => {
    chapterStart.push(paras.length);
    c.paragraphs.forEach((text, n) => paras.push({ ci, n, text, words: null }));
  });

  const saved = store.get(`rsvp:pos:${bookId}`);
  state.i = clamp(saved?.i ?? chapterStart[book.start ?? 0] ?? 0, 0, paras.length - 1);
  state.w = clamp(saved?.w ?? 0, 0, words(state.i).length);
  state.wpm = clamp(store.get('rsvp:wpm') ?? WPM_DEFAULT, WPM_MIN, WPM_MAX);
  $('#wpm').textContent = `${state.wpm} wpm`;
  document.title = book.title ? `${book.title} · RSVP Reader` : 'RSVP Reader';

  $('#status').remove();
  buildChapterList();
  renderAll();
  if (!store.get('rsvp:helped')) help.hidden = false;
}

init();

// Offline support for the installed app (see sw.js).
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
