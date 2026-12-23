'use strict';

// The reader's habit (when, how much, which days) and the reminders that go with it.
//
// Reminders only exist in the iOS and Android apps. The phone schedules them itself, so there is
// no server. When they come and what they say is set in reminder-settings.js. The screens are in habit.js.
//
// Every time someone reads, the whole run of reminders that would follow if they never came
// back is scheduled again from that day. So reading cancels today's reminder, and ignoring
// them lets the run end by itself.
const REMINDERS_KEY = 'rsvp:reminders';
const REMINDER_FIRST_ID = 7000; // notification ids: 7000, 7001...
const REMINDER_SKIP_MS = 5000;  // a reminder due while the app is open is dropped this long beforehand

const reminders = (() => {
  // The plan: moment (an id in HABIT.moments, or null for a time of their own), time, amount, days.
  // Reminders: on, types ({ daily, nearlyDone, missYou }), since (when the count last restarted
  // without reading), nudged ({ bookId: times }), planned (what is scheduled now), blocked.
  // Reading: lastRead, read (the last book read, see snapshot), ms and words (totals so far).
  // asked: habit setup has been shown. finishedBook: they've reached the end of one, so it's due.
  let saved = {};
  let plugin = null;       // the native notifications plugin; null on the web
  let snapshot = () => null;
  let queue = Promise.resolve();
  let skipTimer = null;
  let changed = () => {};  // tells the screens to redraw

  const persist = () => store.set(REMINDERS_KEY, saved);
  const dayStart = (t) => new Date(t).setHours(0, 0, 0, 0);

  // `time` ("20:30") on the day `days` after `from`. Goes through the calendar, not
  // 24-hour steps, so clock changes don't shift it.
  function dateAt(from, days, time) {
    if (REMINDERS.testDayMinutes) return from + days * REMINDERS.testDayMinutes * 60000;
    const [h, m] = time.split(':').map(Number);
    const d = new Date(from);
    d.setDate(d.getDate() + days);
    d.setHours(h, m, 0, 0);
    return d.getTime();
  }

  // Saved data plus defaults for whatever is missing. Readers from before there was a habit setup
  // keep their time and their on/off choice, with every day and every reminder on.
  function upgrade(old) {
    const { defaults, moments, amounts } = HABIT;
    const s = { ...old };
    if (s.on) s.asked = true;
    if (!s.days) {
      if (s.asked && s.time) s.moment = null;
      else { s.moment = defaults.moment; s.time = null; }
    }
    if (!s.time) s.time = moments.find((m) => m.id === s.moment)?.time ?? moments[0].time;
    if (!amounts.some((a) => a.id === s.amount)) s.amount = defaults.amount;
    if (!s.days?.length) s.days = s.asked ? [0, 1, 2, 3, 4, 5, 6] : [...defaults.days];
    s.types = { daily: true, nearlyDone: true, missYou: true, ...s.types };
    return s;
  }

  function timeText(words, wpm) {
    const min = Math.max(1, Math.round((words / wpm) * REMINDERS.timeAllowance));
    if (min >= 60) return min % 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min / 60} h`;
    return min === 1 ? '1 minute' : `${min} minutes`;
  }

  // Fill in one of the messages, or return null if none can be used.
  function message(templates, read, at) {
    const values = read ? {
      title: read.title,
      chapter: read.chapter,
      chapterTime: read.chapterLeft && timeText(read.chapterLeft, read.wpm),
      bookTime: read.bookLeft && timeText(read.bookLeft, read.wpm),
    } : {};
    const usable = templates.filter((t) => [...t.matchAll(/\{(\w+)\}/g)].every(([, key]) => values[key]));
    if (!usable.length) return null;
    const d = new Date(at);
    const day = REMINDERS.testDayMinutes ? Math.floor(at / (REMINDERS.testDayMinutes * 60000))
      : Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000);
    return usable[day % usable.length].replace(/\{(\w+)\}/g, (_, key) => values[key]);
  }

  // How many days after `from` the next chosen day is, starting `days` after it.
  function chosenDay(from, days, chosen) {
    const d = new Date(from);
    d.setHours(12, 0, 0, 0);
    d.setDate(d.getDate() + days);
    while (!chosen.includes(d.getDay())) { d.setDate(d.getDate() + 1); days++; }
    return days;
  }

  // The day reminders are counted from: the last one they read on, or the day before they
  // switched reminders on, so that today still counts if its time hasn't passed.
  function countFrom(s) {
    const { lastRead = 0, since = 0 } = s;
    if (since <= lastRead || dayStart(since) === dayStart(lastRead)) return Math.max(lastRead, since);
    if (REMINDERS.testDayMinutes || dateAt(since, 0, s.time) <= since) return since;
    return dateAt(since, -1, '12:00');
  }

  // Every reminder still to come if they don't read again: [{ kind, at, body, book }], at most one a day.
  function plan(s, now) {
    const { daily, nearlyDone, missYou } = REMINDERS;
    const uses = (kind) => REMINDERS[kind].on && s.types[kind];
    if (!s.days.length) return [];
    const from = countFrom(s);
    const read = s.read && !s.read.finished ? s.read : null;
    const byDay = new Map(); // days after `from` → reminder; later ones replace earlier ones
    const add = (kind, days, templates) => {
      const at = dateAt(from, days, s.time);
      const body = message(templates, read, at);
      if (body) byDay.set(days, { kind, at, body, book: read?.id ?? null });
    };
    const first = chosenDay(from, 1, s.days);

    if (uses('daily')) {
      for (let n = 1, day = first; n <= daily.stopAfter; n++, day = chosenDay(from, day + 1, s.days)) {
        add('daily', day, dailyTemplates(read));
      }
    }
    let nearlyDay = null;
    if (uses('nearlyDone') && read && read.percent >= nearlyDone.fromPercent
      && (s.nudged?.[read.id] ?? 0) < nearlyDone.timesPerBook) {
      nearlyDay = chosenDay(from, Math.max(1, nearlyDone.afterDays), s.days);
      add('nearlyDone', nearlyDay, nearlyDone.messages);
    }
    if (uses('missYou')) {
      // It never takes the place of "nearly done", or of the first daily read: someone who reads
      // once a week has only missed one day by then. It waits for the next chosen day instead.
      let day = chosenDay(from, Math.max(1, missYou.afterDays), s.days);
      while (day === nearlyDay || (uses('daily') && day === first)) day = chosenDay(from, day + 1, s.days);
      for (const other of [...byDay.keys()]) if (other > day) byDay.delete(other); // nothing follows it
      add('missYou', day, missYou.messages);
    }
    return [...byDay.values()].filter((r) => r.at > now).sort((a, b) => a.at - b.at);
  }

  function dailyTemplates(read) {
    const { messages, bookMessages, noBookMessages } = REMINDERS.daily;
    return read ? [...messages, ...(bookMessages[read.id] ?? [])] : noBookMessages;
  }

  // What a reminder would say today. `example` is a book to use when `read` is null and the reminder needs one.
  function preview(kind, read, example) {
    const templates = kind === 'daily' ? dailyTemplates(read) : REMINDERS[kind].messages;
    let book = read ?? (kind === 'daily' ? null : example);
    // "Nearly done" with the time that will be left by then, not all that's left now.
    if (kind === 'nearlyDone' && book && book.percent < REMINDERS.nearlyDone.fromPercent) {
      book = { ...book, bookLeft: book.bookLeft * (100 - REMINDERS.nearlyDone.fromPercent) / (100 - book.percent) };
    }
    return message(templates, book, Date.now());
  }

  // Replace whatever is scheduled with a fresh plan. Runs one at a time.
  function sync() {
    if (!plugin) return queue;
    queue = queue.then(async () => {
      const now = Date.now();
      // Count the "nearly done" reminders that have gone out since last time.
      for (const r of saved.planned ?? []) {
        if (r.kind === 'nearlyDone' && r.at <= now) saved.nudged = { ...saved.nudged, [r.book]: (saved.nudged?.[r.book] ?? 0) + 1 };
      }
      saved.planned = (saved.planned ?? []).filter((r) => r.at > now);
      const { notifications: pending } = await plugin.getPending();
      if (pending.length) await plugin.cancel({ notifications: pending.map(({ id }) => ({ id })) });
      const allowed = saved.on && (await permission()) === 'granted';
      if (allowed && saved.blocked) saved.since = now; // they've just allowed notifications: start counting from today
      saved.blocked = saved.on && !allowed;
      const next = allowed ? plan(saved, now) : [];
      if (next.length) {
        await plugin.schedule({
          notifications: next.map((r, i) => ({
            id: REMINDER_FIRST_ID + i,
            title: REMINDERS.heading,
            body: r.body,
            schedule: { at: new Date(r.at), allowWhileIdle: true },
            // Android may deliver it up to an hour or so late. Exact alarms need a permission that
            // Google Play restricts, so only test builds use them.
            isExactNotification: !!REMINDERS.testDayMinutes,
            foreground: false,
            extra: { book: r.book },
          })),
        });
      }
      saved.planned = next.map(({ kind, at, book }, i) => ({ id: REMINDER_FIRST_ID + i, kind, at, book }));
      persist();
      skipWhileOpen();
    }).catch((err) => console.warn('Reminders:', err));
    return queue;
  }

  // Nobody needs a reminder to open an app they're looking at: drop each one that comes due while
  // it's open. The rest stay scheduled, so they still arrive if the phone closes the app.
  function skipWhileOpen() {
    clearTimeout(skipTimer);
    const next = (saved.planned ?? []).find((r) => r.at - REMINDER_SKIP_MS > Date.now());
    if (!next) return;
    const wait = Math.min(next.at - REMINDER_SKIP_MS - Date.now(), 2 ** 31 - 1); // the longest a timer can run
    skipTimer = setTimeout(() => {
      if (!document.hidden && next.at - Date.now() <= REMINDER_SKIP_MS) {
        saved.planned = saved.planned.filter((r) => r !== next);
        persist();
        queue = queue.then(() => plugin.cancel({ notifications: [{ id: next.id }] }))
          .catch((err) => console.warn('Reminders:', err));
      }
      skipWhileOpen();
    }, wait);
  }

  // Called when the app comes back to the front.
  function opened() {
    if (!plugin) return;
    plugin.removeAllDeliveredNotifications().catch(() => {});
    if (saved.on) sync(); // they may have just allowed notifications in the phone's settings
    changed();
  }

  // Called whenever words start playing.
  function reading() {
    const now = Date.now();
    const before = saved.lastRead;
    const last = saved.read?.id;
    saved.lastRead = now;
    saved.read = snapshot() ?? saved.read;
    persist();
    // The first reading of the day must cancel today's reminder straight away. Later changes wait for leaving().
    if (plugin && saved.on && (!before || REMINDERS.testDayMinutes || dayStart(before) !== dayStart(now) || last !== saved.read?.id)) {
      sync();
      plugin.removeAllDeliveredNotifications().catch(() => {});
    }
  }

  // Called for each word read, with how long it was on screen.
  function word(ms) {
    saved.ms = (saved.ms ?? 0) + ms;
    saved.words = (saved.words ?? 0) + 1;
  }

  // Called when reading stops: bring the times left up to date.
  function paused() {
    const now = snapshot();
    if (now && now.id === saved.read?.id) saved.read = now;
    persist();
  }

  // Called when the app goes to the background.
  function leaving() {
    paused();
    if (saved.on) sync();
  }

  // ---------- For habit setup and Settings (see habit.js) ----------
  const permission = async () => (await plugin.checkPermissions()).display;

  // Change part of the plan or the reminders. Takes effect straight away. It doesn't restart the
  // count: a run of reminders that has ended stays ended until they read, or switch reminders on.
  function change(patch) {
    Object.assign(saved, patch);
    persist();
    sync();
    changed();
  }

  // The master switch. Resolves to whether the phone lets reminders through. If it doesn't,
  // they stay switched on and start once the reader allows notifications.
  async function turnOn() {
    let display;
    try {
      ({ display } = await plugin.requestPermissions());
    } catch { /* treated as not allowed */ }
    change({ on: true, since: Date.now() });
    return display === 'granted';
  }

  const turnOff = () => change({ on: false });

  // native: the notifications plugin, or nothing on the web, which has no reminders.
  // getSnapshot: describes the open book, or null. openBook: opens a book by id where the
  // reader left off. onChange: called when anything shown in Settings has changed.
  function start({ native, getSnapshot, openBook, onChange }) {
    saved = upgrade(store.get(REMINDERS_KEY));
    snapshot = getSnapshot;
    changed = onChange;
    if (!native) return;
    plugin = native;
    if (!REMINDERS.enabled) {
      saved.on = false; // clears anything an earlier version scheduled
      sync().then(() => { plugin = null; });
      return;
    }
    plugin.addListener('localNotificationActionPerformed', ({ notification }) => {
      const id = notification.extra?.book;
      if (id) openBook(id);
    });
    sync();
  }

  return {
    start, reading, word, paused, opened, leaving, change, turnOn, turnOff, permission, plan, preview, upgrade, chosenDay,
    get saved() { return saved; },
    get available() { return !!plugin && REMINDERS.enabled; },
  };
})();
