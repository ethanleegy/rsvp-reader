'use strict';

// The welcome screen: the first time the app is opened, the snail says hello one word at a time
// and asks what kind of books they like, then dashes off to the main menu.
//
// It's a placeholder for later features. The answer is saved as rsvp:welcome ({ v, interest })
// and nothing uses it yet. Open the app at #welcome to see the screen again.

// ---------- Edit this to change the welcome screen ----------
const WELCOME = {
  on: true,              // false: new readers go straight to the main menu
  everyTime: false,      // true: show it whenever the app opens, for testing
  wpm: 200,              // how fast the snail talks; slower than reading, since it's their first time

  greeting: 'hi! welcome to Snailspace!',
  next: 'tap to continue',  // shown at the bottom of the screen, not said by the snail
  question: 'what type of books interest you?',
  goodbye: 'happy scrolling!',

  // Six fit on a small phone without scrolling. `id` is what gets saved, so keep it when rewording a name.
  interests: [
    { id: 'adventure', name: 'Adventure & travel' },
    { id: 'mystery', name: 'Mystery & horror' },
    { id: 'scifi', name: 'Sci-fi & fantasy' },
    { id: 'romance', name: 'Romance & drama' },
    { id: 'comedy', name: 'Comedy & satire' },
    { id: 'ideas', name: 'Ideas & true stories' },
  ],
};

const welcome = (() => {
  const KEY = 'rsvp:welcome';
  const ARRIVE_MS = 900;      // the snail running in
  const SENTENCE_EXTRA = 1.6; // longer on the last word of a sentence, in words' worth of time
  const GLIDE_MS = 320;       // the words and snail moving up to make room for the choices
  const DASH_MS = 620;        // the snail running off
  const BLACK_AFTER_MS = 260; // how far into its run the screen starts going dark
  const BLACK_MS = 420;
  const MENU_FADE_MS = 900;   // the main menu coming up from black

  let run = 0;           // goes up when the screen starts or ends, so an old one stops
  let hurry = () => {};  // ends the wait for the next word
  let hurried = false;   // they tapped: skip to the end of what's being said
  let onTap = null;      // what a tap does once the snail has finished talking

  const box = () => $('#welcomeSnail');
  const pose = (name) => box().querySelector('.snail-svg').setAttribute('class', `snail-svg pose-${name}`);
  const wait = (ms) => new Promise((done) => {
    const timer = setTimeout(done, ms);
    hurry = () => { clearTimeout(timer); done(); };
  });

  // New here: they've never been through this, or used the app before it existed.
  function due() {
    if (!WELCOME.on) return false;
    if (WELCOME.everyTime) return true;
    if (store.get(KEY) || store.get('rsvp:helped')) return false;
    try {
      return !Object.keys(localStorage).some((k) => k.startsWith('rsvp:at:'));
    } catch {
      return false; // nothing can be saved, so it would come up every time
    }
  }

  // Shows `text` a word at a time. Resolves to false if the screen has gone in the meantime.
  // A tap ends it early, and so does reduced motion.
  async function say(text) {
    const me = run;
    const word = $('#welcomeWord');
    $('#welcomeSpoken').textContent = text; // screen readers get the whole sentence
    $('#welcomeLine').hidden = true;
    hurried = reducedMotion();
    word.hidden = hurried;
    for (const w of text.split(' ')) {
      if (hurried) break;
      const [pre, pivot, post] = splitWord(w);
      word.querySelector('.pre').textContent = pre;
      word.querySelector('.pivot').textContent = pivot;
      word.querySelector('.post').textContent = post;
      // A little nod with each word, so it's the snail that's talking.
      box().animate([{ transform: 'none' }, { transform: 'translateY(-5px)' }, { transform: 'none' }], { duration: 170, easing: 'ease-out' });
      await wait((60000 / WELCOME.wpm) * (1 + (endsSentence(w) ? SENTENCE_EXTRA : 0)));
      if (me !== run) return false;
    }
    word.hidden = true;
    return true;
  }

  // Leaves the whole line on screen where the words were, for anyone who missed some.
  // `next` is the instruction at the bottom of the screen.
  function settle(text, next = '') {
    $('#welcomeLine').textContent = text;
    $('#welcomeLine').disabled = !next; // without one there's nothing to tap, so it's only text
    $('#welcomeLine').hidden = false;
    $('#welcomeNext').textContent = next;
    $('#welcomeNext').hidden = !next;
  }

  // Shows or hides the choices. The words and the snail slide to their new place instead of jumping.
  let glides = [];
  function showChoices(on) {
    const words = $('.welcome-middle');
    const from = words.getBoundingClientRect().top;
    glides.forEach((a) => a.cancel());
    glides = [];
    $('#welcomeChoices').hidden = !on;
    const by = from - words.getBoundingClientRect().top;
    if (!by || reducedMotion()) return Promise.resolve();
    glides = [words, box()].map((el) => el.animate([{ transform: `translateY(${by}px)` }, { transform: 'none' }],
      { duration: GLIDE_MS, easing: 'ease-out' }));
    return new Promise((done) => setTimeout(done, GLIDE_MS));
  }

  async function start() {
    const me = ++run;
    onTap = null;
    $('#welcomeLine').hidden = $('#welcomeWord').hidden = $('#welcomeNext').hidden = true;
    $('#welcomeChoices').hidden = true;
    $('#welcomeSpoken').textContent = '';
    box().style.visibility = '';

    if (!reducedMotion()) {
      // Have the lettering ready, so the first word doesn't change font as it's read.
      box().style.visibility = 'hidden';
      await Promise.race([document.fonts?.load('700 2rem Libron').catch(() => {}), new Promise((done) => setTimeout(done, 700))]);
      if (me !== run) return;
      box().style.visibility = '';
      pose('speedy');
      await box().animate([{ transform: `translateX(-${Math.round(innerWidth / 2 + 160)}px)` }, { transform: 'none' }],
        { duration: ARRIVE_MS, easing: 'cubic-bezier(.3, .5, .3, 1)' }).finished;
      if (me !== run) return;
    }
    pose('idle');
    if (!await say(WELCOME.greeting)) return;
    settle(WELCOME.greeting, WELCOME.next);
    $('#welcomeLine').focus({ preventScroll: true });
    onTap = ask;
  }

  async function ask() {
    onTap = null;
    $('#welcomeNext').hidden = true;
    if (!await say(WELCOME.question)) return;
    settle(WELCOME.question);
    showChoices(true);
    $('#welcomeChoices').querySelectorAll('button').forEach((b) => { b.disabled = false; b.classList.remove('picked'); });
    $('#welcomeChoices').focus({ preventScroll: true });
  }

  async function choose(btn) {
    const me = run;
    store.set(KEY, { v: 1, interest: btn.dataset.interest });
    btn.classList.add('picked');
    $('#welcomeChoices').querySelectorAll('button').forEach((b) => { b.disabled = true; });
    if (!reducedMotion()) await wait(260); // long enough to see which one they tapped
    if (me !== run) return;
    $('#welcomeLine').hidden = true;
    await showChoices(false);
    if (me !== run || !await say(WELCOME.goodbye)) return;
    if (reducedMotion()) { settle(WELCOME.goodbye); await wait(900); }
    if (me === run) leave();
  }

  // The snail dashes off, the screen goes black, and the main menu fades up out of it.
  async function leave() {
    const me = ++run;
    const black = $('#blackout');
    const still = reducedMotion();
    black.hidden = false;
    if (!still) {
      pose('speedy');
      box().animate([{ transform: 'none' }, { transform: `translateX(${Math.round(innerWidth / 2 + 160)}px)` }],
        { duration: DASH_MS, easing: 'cubic-bezier(.5, 0, .75, .35)', fill: 'forwards' });
    }
    await black.animate([{ opacity: 0 }, { opacity: 1 }],
      { duration: BLACK_MS, delay: still ? 0 : BLACK_AFTER_MS, easing: 'ease-in', fill: 'both' }).finished;
    if (me === run && screen === 'welcome') {
      history.replaceState({ screen: 'home' }, '', location.pathname);
      route(history.state);
      $('#classicsBtn').focus({ preventScroll: true });
      $('#classicsBtn').blur(); // so Tab and screen readers start at the menu, with no ring drawn on it
    }
    box().getAnimations().forEach((a) => a.cancel());
    await black.animate([{ opacity: 1 }, { opacity: 0 }], { duration: MENU_FADE_MS, easing: 'ease-out', fill: 'both' }).finished;
    black.getAnimations().forEach((a) => a.cancel());
    black.hidden = true;
  }

  function init() {
    $('#welcomeChoices').setAttribute('aria-label', WELCOME.question);
    $('#welcomeChoices').innerHTML = WELCOME.interests.map(({ id, name }) =>
      `<button type="button" class="welcome-choice" data-interest="${esc(id)}">${esc(name)}</button>`).join('');
    // A tap anywhere: finish what's being said, or carry on.
    $('#welcome').addEventListener('click', (e) => {
      const choice = e.target.closest('[data-interest]');
      if (choice) { choose(choice); return; }
      if (onTap) onTap();
      else if (!$('#welcomeWord').hidden && $('#welcomeSpoken').textContent !== WELCOME.goodbye) { hurried = true; hurry(); }
    });
  }

  return { init, due, start };
})();
