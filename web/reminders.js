'use strict';

// Reading reminders for the iOS and Android apps. The phone schedules them itself, so there is
// no server. How often they come and what they say is set in reminder-settings.js.
//
// Every time someone reads, the whole run of reminders that would follow if they never came
// back is scheduled again from that day. So reading cancels today's reminder, and ignoring
// them lets the run end by itself.
const REMINDERS_KEY = 'rsvp:reminders';
const REMINDER_FIRST_ID = 7000; // notification ids: 7000, 7001...
const REMINDER_SKIP_MS = 5000;  // a reminder due while the app is open is dropped this long beforehand

const reminders = (() => {
  // on, time, asked, since (when switched on), lastRead, nudged ({ bookId: times }),
  // read (the last book read, see snapshot), planned (what is scheduled now)
  let saved = {};
  let plugin = null;       // the native notifications plugin; null on the web
  let snapshot = () => null;
  let queue = Promise.resolve();
  let skipTimer = null;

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

  // Every reminder still to come if they don't read again: [{ kind, at, body, book }], at most one a day.
  function plan(s, now) {
    const { daily, nearlyDone, missYou } = REMINDERS;
    const from = Math.max(s.lastRead ?? 0, s.since ?? 0);
    const read = s.read && !s.read.finished ? s.read : null;
    const byDay = new Map(); // days after `from` → reminder; later ones replace earlier ones
    const add = (kind, days, templates) => {
      const at = dateAt(from, days, s.time);
      const body = message(templates, read, at);
      if (body) byDay.set(days, { kind, at, body, book: read?.id ?? null });
    };

    if (daily.on) {
      const templates = read ? [...daily.messages, ...(daily.bookMessages[read.id] ?? [])] : daily.noBookMessages;
      const every = Math.max(1, daily.everyDays);
      for (let n = 1; n <= daily.stopAfter; n++) {
        if (missYou.on && n * every >= missYou.afterDays) break; // nothing follows "we miss you"
        add('daily', n * every, templates);
      }
    }
    if (missYou.on) add('missYou', Math.max(1, missYou.afterDays), missYou.messages);
    if (nearlyDone.on && read && read.percent >= nearlyDone.fromPercent
      && (s.nudged?.[read.id] ?? 0) < nearlyDone.timesPerBook) {
      add('nearlyDone', Math.max(1, nearlyDone.afterDays), nearlyDone.messages);
    }
    return [...byDay.values()].filter((r) => r.at > now).sort((a, b) => a.at - b.at);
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
      const allowed = saved.on && (await plugin.checkPermissions()).display === 'granted';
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
    skipWhileOpen();
  }

  // Called whenever words start playing.
  function reading() {
    if (!plugin) return;
    const now = Date.now();
    const before = saved.lastRead;
    const last = saved.read?.id;
    saved.lastRead = now;
    saved.read = snapshot() ?? saved.read;
    persist();
    // The first reading of the day must cancel today's reminder straight away. Later changes wait for leaving().
    if (saved.on && (!before || REMINDERS.testDayMinutes || dayStart(before) !== dayStart(now) || last !== saved.read?.id)) {
      sync();
      plugin.removeAllDeliveredNotifications().catch(() => {});
    }
  }

  // Called when the app goes to the background: bring the times left up to date.
  function leaving() {
    if (!plugin) return;
    const now = snapshot();
    if (now && now.id === saved.read?.id) saved.read = now;
    persist();
    if (saved.on) sync();
  }

  // ---------- The card: offers reminders once, and is the settings screen after that ----------
  const card = () => $('#reminders');

  function openCard(asking) {
    const { ask } = REMINDERS;
    $('#remindersTitle').textContent = asking ? ask.title : 'Reminders';
    $('#remindersText').textContent = ask.text;
    $('#remindersTime').value = saved.time;
    $('#remindersYes').textContent = asking ? ask.yes : saved.on ? 'Save' : 'Turn on';
    $('#remindersNo').textContent = !asking && saved.on ? 'Turn off' : ask.no;
    $('#remindersNote').hidden = true;
    card().showModal();
  }

  // Called when a chapter or story is finished.
  function finishedChapter() {
    if (!plugin || saved.on || saved.asked) return;
    saved.asked = true;
    persist();
    openCard(true);
  }

  async function turnOn() {
    const time = $('#remindersTime').value || REMINDERS.defaultTime;
    let display;
    try {
      ({ display } = await plugin.requestPermissions());
    } catch { /* treated as not allowed */ }
    if (display !== 'granted') {
      $('#remindersNote').hidden = false;
      return;
    }
    if (!saved.on) saved.since = Date.now();
    Object.assign(saved, { on: true, asked: true, time });
    persist();
    card().close();
    sync();
  }

  function turnOff() {
    card().close();
    if (!saved.on) return;
    saved.on = false;
    persist();
    sync();
  }

  // native: the notifications plugin. getSnapshot: describes the open book, or null.
  // openBook: opens a book by id where the reader left off.
  function start({ native, getSnapshot, openBook }) {
    if (!native) return;
    saved = { time: REMINDERS.defaultTime, ...store.get(REMINDERS_KEY) };
    plugin = native;
    snapshot = getSnapshot;
    if (!REMINDERS.enabled) {
      saved.on = false; // clears anything an earlier version scheduled
      sync().then(() => { plugin = null; });
      return;
    }
    $('#remindersBtn').hidden = false;
    $('#remindersBtn').addEventListener('click', () => openCard(false));
    $('#remindersYes').addEventListener('click', turnOn);
    $('#remindersNo').addEventListener('click', turnOff);
    card().addEventListener('click', (e) => e.target === card() && card().close());
    plugin.addListener('localNotificationActionPerformed', ({ notification }) => {
      const id = notification.extra?.book;
      if (card().open) card().close();
      if (id) openBook(id);
    });
    sync();
  }

  return { start, reading, opened, leaving, finishedChapter, plan };
})();
