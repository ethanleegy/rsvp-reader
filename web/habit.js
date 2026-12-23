'use strict';

// Habit setup and the Settings screen: when, how much and which days someone reads, and which
// reminders they get. The choices, preset times and all the wording are in reminder-settings.js;
// the saved plan and the scheduling are in reminders.js.
const habit = (() => {
  const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
  const WEEKDAYS = [1, 2, 3, 4, 5];
  const WEEK = [1, 2, 3, 4, 5, 6, 0]; // the order days are shown in: Monday first
  const KINDS = ['daily', 'nearlyDone', 'missYou'];
  const STEPS = ['when', 'amount', 'days', 'plan'];
  const OPEN_DELAY_MS = 300; // a beat between arriving on a page and setup appearing
  const SLIDE_MS = 460;      // one card flying out and the next one in

  const fill = (template, values) => template.replace(/\{(\w+)\}/g, (_, key) => values[key]);
  const capital = (text) => text[0].toUpperCase() + text.slice(1);

  // ---------- The plan in words ----------
  // A plan is { moment, time, amount, days }, as saved by reminders.js.
  const momentOf = (p) => HABIT.moments.find((m) => m.id === p.moment);
  const amountOf = (p) => HABIT.amounts.find((a) => a.id === p.amount);
  const sameDays = (a, b) => a.length === b.length && b.every((d) => a.includes(d));
  const inWeekOrder = (days) => WEEK.filter((d) => days.includes(d));

  // "9:30 PM", or "21:30" on a phone set to a 24-hour clock.
  function clock(time) {
    const [h, m] = time.split(':').map(Number);
    return new Date(2000, 0, 1, h, m).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  }

  function joinDays(names) {
    return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} ${HABIT.days.and} ${names.at(-1)}`;
  }

  function daysKind(days) {
    return sameDays(days, EVERY_DAY) ? 'every' : sameDays(days, WEEKDAYS) ? 'weekdays' : 'pick';
  }

  // "on Saturdays", "on Mon, Wed and Fri"
  function daysPhrase(days) {
    const picked = inWeekOrder(days);
    const names = picked.length < 3 ? picked.map((d) => `${HABIT.days.names[d]}s`) : picked.map((d) => HABIT.days.short[d]);
    return fill(HABIT.days[daysKind(days)].phrase, { days: joinDays(names) });
  }

  const phrases = {
    amount: (p) => amountOf(p).phrase,
    when: (p) => momentOf(p)?.phrase ?? fill(HABIT.customTime.phrase, { time: clock(p.time) }),
    days: (p) => daysPhrase(p.days),
  };

  const rowText = {
    amount: (p) => amountOf(p).name,
    when: (p) => [momentOf(p)?.name, clock(p.time)].filter(Boolean).join(', '),
    days: (p) => (daysKind(p.days) === 'pick'
      ? joinDays(inWeekOrder(p.days).map((d) => HABIT.days.short[d])) : HABIT.days[daysKind(p.days)].name),
  };

  // The plan sentence, with each part a button that changes it. They're spans because a <button>
  // can't wrap across lines like the rest of a sentence. They are kept and only their text
  // changes, so keyboard and screen reader focus isn't lost.
  function showSentence(el, p) {
    if (!el.childElementCount) {
      el.innerHTML = esc(HABIT.sentence).replace(/\{(\w+)\}/g, '<span role="button" tabindex="0" class="plan-part" data-edit="$1"></span>');
    }
    el.querySelectorAll('[data-edit]').forEach((b) => {
      b.textContent = phrases[b.dataset.edit](p);
      b.setAttribute('aria-label', `${b.textContent}. ${HABIT.settings[b.dataset.edit]}`);
    });
  }

  // ---------- What it adds up to ----------
  // The unfinished book they're on: the last one read, else another they've started, else null.
  function currentBook() {
    const { read } = reminders.saved;
    const wpm = state.wpm;
    if (read && !read.finished) {
      const b = findBook(read.id);
      // Data saved by the first version has no chapter count, so work it out from how far they are.
      const chaptersLeft = read.chaptersLeft ?? Math.max(1, Math.ceil((b?.chapters ?? 1) * (1 - read.percent / 100)));
      return { ...read, chaptersLeft, wpm };
    }
    const started = [...myBooks.list, ...(catalog ?? [])].find((b) => { const pct = progressOf(b.id); return pct > 0 && pct < 100; });
    return started ? fromCatalog(started, progressOf(started.id) / 100) : null;
  }

  function fromCatalog(b, done = 0) {
    return {
      id: b.id,
      title: b.title,
      percent: done * 100,
      bookLeft: Math.max(1, Math.round(b.words * (1 - done))),
      chaptersLeft: Math.max(1, Math.ceil((b.chapters ?? 1) * (1 - done))),
      wpm: state.wpm,
    };
  }

  function exampleBook() {
    const books = HABIT.payoff.exampleBooks.map((id) => catalog?.find((b) => b.id === id)).filter(Boolean);
    const b = books.find((x) => progressOf(x.id) !== 100) ?? books[0];
    return b ? fromCatalog(b) : null;
  }

  // Calendar days until a book is finished, reading only on the chosen days from tomorrow.
  function daysToFinish(book, p, from = Date.now()) {
    const amount = amountOf(p);
    const sittings = amount.chapters ? Math.ceil(book.chaptersLeft / amount.chapters)
      : Math.ceil((book.bookLeft / book.wpm) * REMINDERS.timeAllowance / amount.minutes);
    if (sittings <= 1) return 1;
    // Whole weeks first, then day by day.
    const weeks = Math.floor((sittings - 1) / p.days.length);
    let day = weeks * 7;
    for (let left = sittings - weeks * p.days.length; left > 0; left--) day = reminders.chosenDay(from, day + 1, p.days);
    return day;
  }

  function length(days) {
    const { units } = HABIT.payoff;
    const [n, unit] = days < 60 ? [days, units.day] : days < 700 ? [Math.round(days / 30.4), units.month]
      : [Math.round(days / 365), units.year];
    return `${n} ${unit[n === 1 ? 0 : 1]}`;
  }

  function payoff(p) {
    const book = currentBook() ?? exampleBook();
    if (!book?.bookLeft) return '';
    const amount = amountOf(p);
    const oneGo = amount.chapters ? book.chaptersLeft <= amount.chapters
      : (book.bookLeft / book.wpm) * REMINDERS.timeAllowance <= amount.minutes;
    const { payoff: text } = HABIT;
    const template = oneGo ? text.oneGo : daysKind(p.days) === 'every' ? text.everyDay : text.someDays;
    return fill(template, {
      amount: capital(amount.phrase), days: daysPhrase(p.days), title: book.title, length: length(daysToFinish(book, p)),
    });
  }

  // ---------- The dialog: setup's four steps, or one choice opened from Settings ----------
  const dialog = () => $('#habit');
  let draft = null;     // setup's choices until it ends; null when Settings is changing the saved plan
  let step = 'when';
  let single = false;   // showing one choice, opened from an underlined part or a row
  let opening = '';     // setup's first line
  let pickingDays = false;

  const planNow = () => draft ?? reminders.saved;

  function set(patch) {
    if (draft) Object.assign(draft, patch);
    else reminders.change(patch);
  }

  const radio = (name, value, checked, label, detail = '') => `
    <label class="choice"><input type="radio" name="${name}" value="${esc(value)}"${checked ? ' checked' : ''}>
      <span>${esc(label)}</span>${detail ? `<small>${esc(detail)}</small>` : ''}</label>`;

  const stepHtml = {
    when: (p) => `<div class="choices" role="radiogroup" aria-labelledby="habitTitle">
        ${HABIT.moments.map((m) => radio('moment', m.id, m.id === p.moment, m.name, clock(m.time))).join('')}
        ${radio('moment', '', !momentOf(p), HABIT.customTime.name)}
      </div>
      <label class="habit-time">${esc(HABIT.setup.time)} <input id="habitTime" type="time" value="${esc(p.time)}" required></label>`,
    amount: (p) => `<div class="choices" role="radiogroup" aria-labelledby="habitTitle">
        ${HABIT.amounts.map((a) => radio('amount', a.id, a.id === p.amount, a.name)).join('')}
      </div>`,
    days: (p) => `<div class="choices" role="radiogroup" aria-labelledby="habitTitle">
        ${['every', 'weekdays', 'pick'].map((k) => radio('days', k, k === (pickingDays ? 'pick' : daysKind(p.days)), HABIT.days[k].name)).join('')}
      </div>
      <div class="day-picks" role="group" aria-label="${esc(HABIT.days.pick.name)}">
        ${WEEK.map((d) => `<label class="day-pick"><input type="checkbox" value="${d}" aria-label="${esc(HABIT.days.names[d])}"><span aria-hidden="true">${esc(HABIT.days.short[d])}</span></label>`).join('')}
      </div>
      <p class="habit-hint" role="status"></p>`,
    plan: () => `<p class="plan-sentence"></p><p class="habit-hint">${esc(HABIT.setup.planHint)}</p>`,
    blocked: () => `<p class="habit-text">${esc(HABIT.setup.blocked)}</p>`,
  };

  // Where a card sits in the row: the steps in order, then a choice opened from the plan, then "blocked".
  const place = () => (step === 'blocked' ? STEPS.length + 1 : single ? STEPS.length : STEPS.indexOf(step));

  // Sends a copy of the current card off one side; the real card, by then showing the next step,
  // comes in from the other. Returns the function that starts it.
  let sliding = [];
  function prepareSlide() {
    sliding.forEach((a) => a.finish()); // a quick second tap: the last slide ends here
    if (!dialog().open || reducedMotion()) return () => {};
    const card = $('#habitCard');
    const old = card.cloneNode(true);
    const scrolled = $('#habitScroll').scrollTop;
    const from = place();
    old.inert = true;
    old.classList.add('leaving');
    [old, ...old.querySelectorAll('[id], [name]')].forEach((el) => { el.removeAttribute('id'); el.removeAttribute('name'); });
    return () => {
      const side = place() < from ? -1 : 1;
      card.after(old);
      old.querySelector('.habit-scroll').scrollTop = scrolled;
      const opts = { duration: SLIDE_MS, easing: 'cubic-bezier(.4, .1, .2, 1)' };
      const out = old.animate([{ transform: 'none' }, { transform: `translateX(${-100 * side}vw)` }], opts);
      out.onfinish = () => old.remove();
      sliding = [out, card.animate([{ transform: `translateX(${100 * side}vw)` }, { transform: 'none' }], opts)];
    };
  }

  // The snail has a coffee, a briefcase or a takeaway to match the reading moment, and dozes at bedtime.
  // Moments without a drawing in index.html get the plain snail.
  function dressSnail() {
    const el = $('#habitSnail');
    const moment = momentOf(planNow())?.id ?? '';
    if (el.dataset.moment === moment) return;
    el.dataset.moment = moment;
    el.classList.toggle('has-prop', !!moment && !!el.querySelector(`.prop-${CSS.escape(moment)}`));
    el.querySelector('.snail-svg').setAttribute('class', `snail-svg pose-${moment === 'bedtime' ? 'sleepy' : 'idle'}`);
  }

  function showStep(name, { alone = false } = {}) {
    const slide = prepareSlide();
    step = name;
    single = alone;
    const { setup } = HABIT;
    const n = STEPS.indexOf(step);
    const inSetup = !!draft && !single && n >= 0;
    const first = inSetup && n === 0;

    $('#habitCard').dataset.step = step;
    $('#habitCard').classList.toggle('in-setup', !!draft || step === 'blocked');
    $('#habitStep').hidden = !inSetup || step === 'plan';
    $('#habitStep').textContent = fill(setup.step, { n: n + 1, total: STEPS.length - 1 });
    $('#habitOpening').hidden = !first;
    $('#habitOpening').textContent = opening;
    $('#habitTitle').textContent = step === 'blocked' ? setup.blockedTitle : setup[step];
    pickingDays = daysKind(planNow().days) === 'pick';
    $('#habitBody').innerHTML = stepHtml[step](planNow());
    refresh();

    $('#habitNext').textContent = single || step === 'blocked' ? setup.done
      : step !== 'plan' ? setup.next : reminders.available ? setup.remind : setup.save;
    $('#habitBack').hidden = !inSetup || first;
    $('#habitBack').textContent = setup.back;
    $('#habitNo').hidden = !inSetup;
    $('#habitNo').textContent = setup.no;
    if (!dialog().open) dialog().showModal();
    $('#habitScroll').scrollTop = 0;
    $(first ? '#habitOpening' : '#habitTitle').focus({ preventScroll: true });
    slide();
  }

  // Bring everything on the current step in line with the choices, without rebuilding it.
  function refresh() {
    const p = planNow();
    dressSnail();
    const note = $('#habitPayoff');
    const text = ['amount', 'days', 'plan'].includes(step) ? payoff(p) : '';
    note.hidden = !text;
    if (note.textContent !== text) note.textContent = text; // only read out when it changes
    if (step === 'plan') showSentence($('#habitBody .plan-sentence'), p);
    if (step === 'days') {
      $('#habitBody .day-picks').hidden = !pickingDays;
      document.querySelectorAll('#habitBody .day-pick input').forEach((box) => { box.checked = p.days.includes(Number(box.value)); });
    }
  }

  function onChoice(e) {
    const { target: input } = e;
    const p = planNow();
    if (input.name === 'moment') {
      const m = HABIT.moments.find((x) => x.id === input.value);
      set(m ? { moment: m.id, time: m.time } : { moment: null });
      $('#habitTime').value = planNow().time;
    } else if (input.id === 'habitTime') {
      if (input.value) set({ time: input.value });
    } else if (input.name === 'amount') {
      set({ amount: input.value });
    } else if (input.name === 'days') {
      pickingDays = input.value === 'pick';
      if (!pickingDays) set({ days: input.value === 'every' ? EVERY_DAY : WEEKDAYS });
      $('#habitBody .habit-hint').textContent = '';
    } else if (input.closest('.day-pick')) {
      const day = Number(input.value);
      const days = input.checked ? [...p.days, day].sort() : p.days.filter((d) => d !== day);
      $('#habitBody .habit-hint').textContent = days.length ? '' : HABIT.days.needOne;
      if (days.length) set({ days });
    }
    refresh();
  }

  const close = () => { if (dialog().open) dialog().close(); };

  async function next() {
    // A time still being typed hasn't sent its change event on every phone.
    if (step === 'when' && $('#habitTime').value) set({ time: $('#habitTime').value });
    if (single) { if (draft) showStep('plan'); else close(); return; }
    if (step === 'blocked') { close(); return; }
    if (step !== 'plan') { showStep(STEPS[STEPS.indexOf(step) + 1]); return; }
    savePlan();
    if (!reminders.available) { close(); return; }
    $('#habitNext').disabled = true; // the phone's own question is showing
    const allowed = await reminders.turnOn();
    $('#habitNext').disabled = false;
    if (allowed) close();
    else showStep('blocked');
  }

  // Also used by the phone's back button and Escape.
  function back() {
    if (single && draft) showStep('plan');
    else if (draft && STEPS.indexOf(step) > 0) showStep(STEPS[STEPS.indexOf(step) - 1]);
    else if (draft && step === 'when') notNow();
    else close();
  }

  function savePlan() {
    reminders.change(draft);
    draft = null;
  }

  // Keeps whatever they had picked, with reminders off.
  function notNow() {
    savePlan();
    close();
  }

  // ---------- When setup appears ----------
  // Called at natural breaks: 'chapter' (just finished one), 'back' (out of the reader
  // or the finish screen), 'opened'. The finish screen always comes first.
  function offer(moment) {
    const { saved } = reminders;
    const { setup } = HABIT;
    if (saved.asked || screen === 'finish' || screen === 'welcome' || state.playing || dialog().open || myBooks.busy || !help.hidden || chaptersDialog.open) return;
    if (moment !== 'chapter' && !saved.finishedBook && (saved.ms ?? 0) < setup.askAfterMinutes * 60000) return;
    const words = saved.words ?? 0;
    // 1,234 → "1,200"; nobody needs the exact number.
    const round = words < 1000 ? 10 : 100;
    const shown = (Math.floor(words / round) * round).toLocaleString('en');
    opening = words < setup.fewWords ? setup.finished
      : fill(moment === 'opened' ? setup.readSoFar : setup.justRead, { words: shown });
    draft = { moment: saved.moment, time: saved.time, amount: saved.amount, days: saved.days };
    reminders.change({ asked: true });
    showStep('when');
    loadEverything().then(refresh);
  }

  // They've gone back to a book's page or the book list, or left the finish screen. Waits for the page transition to finish.
  function atBreak(name) {
    setTimeout(() => {
      if (screen !== name) return;
      if (transition?.some((a) => a.playState === 'running')) atBreak(name);
      else offer('back');
    }, OPEN_DELAY_MS);
  }

  // ---------- Settings ----------
  const switchHtml = (id, name, text = '') => `
    <label class="setting"><span class="setting-text"><span id="${id}Name">${esc(name)}</span>${text ? `<small id="${id}Text">${esc(text)}</small>` : ''}</span>
      <input id="${id}" class="switch" type="checkbox" role="switch" aria-labelledby="${id}Name"${text ? ` aria-describedby="${id}Text"` : ''}></label>`;

  function buildSettings() {
    const { settings: t } = HABIT;
    const kinds = KINDS.filter((k) => REMINDERS[k].on);
    $('#settingsTitle').textContent = t.title;
    $('#settingsBody').innerHTML = `
      <section aria-labelledby="planHead">
        <h2 id="planHead">${esc(t.planTitle)}</h2>
        <p id="settingsPlan" class="plan-sentence"></p>
        <p id="settingsPayoff" class="payoff" role="status"></p>
        <div class="settings-group">
          ${['when', 'amount', 'days'].map((k) => `<button type="button" class="setting" data-edit="${k}">
            <span>${esc(t[k])}</span> <span class="setting-value"></span></button>`).join('')}
        </div>
      </section>
      <section id="settingsReminders" aria-labelledby="remindersHead">
        <h2 id="remindersHead">${esc(t.remindersTitle)}</h2>
        <div id="settingsBlocked" class="blocked" role="status" hidden>
          <p>${esc(t.blocked)}</p>
          <button id="settingsAllow" type="button" class="menu-btn">${esc(t.allow)}</button>
        </div>
        <div class="settings-group">${switchHtml('remindMe', t.remindMe)}</div>
        <div class="settings-group">
          ${kinds.map((k) => `<div>${switchHtml(`remind-${k}`, t[k].name, t[k].text)}
            <p class="reminder-preview"><b>${esc(REMINDERS.heading)}</b> <span id="preview-${k}"></span></p></div>`).join('')}
        </div>
        <p class="settings-note">${esc(t.limit)}</p>
      </section>`;

    $('#remindMe').addEventListener('change', (e) => (e.target.checked ? reminders.turnOn() : reminders.turnOff()));
    $('#settingsAllow').addEventListener('click', () => reminders.turnOn());
    for (const k of kinds) {
      $(`#remind-${k}`).addEventListener('change', (e) => reminders.change({ types: { ...reminders.saved.types, [k]: e.target.checked } }));
    }
  }

  // Redraw Settings from the saved plan. Called when it opens and after every change.
  function update() {
    if (screen !== 'settings') return;
    const { saved } = reminders;
    showSentence($('#settingsPlan'), saved);
    const adds = payoff(saved);
    if ($('#settingsPayoff').textContent !== adds) $('#settingsPayoff').textContent = adds;
    document.querySelectorAll('#settingsBody .setting[data-edit]').forEach((row) => {
      row.querySelector('.setting-value').textContent = rowText[row.dataset.edit](saved);
    });

    $('#settingsReminders').hidden = !reminders.available;
    if (!reminders.available) return;
    $('#remindMe').checked = !!saved.on;
    const read = currentBook();
    for (const k of KINDS.filter((x) => REMINDERS[x].on)) {
      const box = $(`#remind-${k}`);
      box.checked = saved.types[k];
      box.disabled = !saved.on;
      $(`#preview-${k}`).textContent = reminders.preview(k, read, exampleBook()) ?? '';
    }
    reminders.permission().then((display) => {
      $('#settingsBlocked').hidden = !(display === 'denied' || (saved.on && display !== 'granted'));
      $('#settingsAllow').hidden = display === 'denied'; // the phone won't ask again: only its settings can change it
    }, () => {});
  }

  function showSettings() {
    update();
    loadEverything().then(update);
    $('#settingsBody').scrollTop = 0;
    $('#settingsTitle').focus({ preventScroll: true });
  }

  function start() {
    buildSettings();
    $('#habitBody').addEventListener('change', onChoice);
    $('#habitNext').addEventListener('click', next);
    $('#habitBack').addEventListener('click', back);
    $('#habitNo').addEventListener('click', notNow);
    dialog().addEventListener('cancel', (e) => { e.preventDefault(); back(); });
    // However it closes, setup's choices are kept.
    dialog().addEventListener('close', () => { if (draft) savePlan(); });
    document.addEventListener('click', (e) => {
      const edit = e.target.closest('[data-edit]')?.dataset.edit;
      if (edit) showStep(edit, { alone: true });
    });
    document.addEventListener('keydown', (e) => {
      if (!e.target.matches?.('.plan-part') || (e.key !== 'Enter' && e.key !== ' ')) return;
      e.preventDefault();
      e.target.click();
    });
  }

  return { start, offer, atBreak, update, showSettings, back, close, get open() { return dialog().open; }, daysToFinish, payoff };
})();
