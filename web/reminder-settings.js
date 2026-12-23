'use strict';

// ---------- Edit this file to change the habit setup, the Settings screen and the reminders ----------
//
// REMINDERS: when reminders come and what they say.
// HABIT: the choices, preset times, defaults and wording of the habit setup and Settings.
//
// After editing, run `npx cap sync` and rebuild the apps. Reminders only exist in the iOS and
// Android apps. A phone picks up new settings the next time its reader opens the updated app.
//
// Days are counted from the last day the person read. Reading again restarts the count, and no
// more than one reminder is ever sent in a day. Reminders only come on the days the reader
// chose: one that lands on another day waits for the next chosen day.
//
// Messages: one is picked per reminder, changing from day to day. Add, remove or reword as many
// as you like (keep at least one). These get filled in:
//   {title}        the book's title                "Alice's Adventures in Wonderland"
//   {chapter}      the chapter's title             "Down the Rabbit-Hole"
//   {chapterTime}  time left in the chapter        "6 minutes"
//   {bookTime}     time left in the book           "1 h 20 min"
// A message is skipped when it needs something the reader's book doesn't have, such as a chapter title.
const REMINDERS = {
  enabled: true,            // false removes all reminders from the app. `on: false` below removes just that one
  heading: 'Snailspace',    // the bold line at the top of every reminder

  // Daily read: they haven't read today.
  daily: {
    on: true,
    stopAfter: 3,           // stop after this many of their chosen days in a row without them reading
    messages: [
      '{chapterTime} to the end of the chapter in {title}.',
      'Your snail kept your place in {title}.',
      'Swap one scroll for a few pages of {title}.',
    ],
    // Extra messages for one book, used as well as the ones above. The name on the left is the book's id in books/index.json.
    bookMessages: {
      'alice-in-wonderland': ['Wonderland is waiting. {chapterTime} left in this chapter.'],
    },
    // Used when their last book is finished, or they haven't started one.
    noBookMessages: [
      'Ready for your next story? Pick a classic.',
      'A few quiet minutes with a good book?',
    ],
  },

  // Nearly done: they're close to the end of a book and have left it alone. Replaces that day's daily read.
  nearlyDone: {
    on: true,
    fromPercent: 80,        // how much of the book they must have read
    afterDays: 2,
    timesPerBook: 1,
    messages: [
      '{bookTime} left in {title}. Finish it tonight?',
      "You're nearly at the end of {title}. Just {bookTime} to go.",
    ],
  },

  // We miss you: they've been away for a while. It is the last reminder until they read again.
  missYou: {
    on: true,
    afterDays: 7,
    messages: [
      'Your page is saved whenever you want it.',
      "Your snail dozed off on your page. It's still there.",
    ],
  },

  // Real reading runs longer than words ÷ speed because of the pauses at commas and full stops.
  // The times in messages are multiplied by this.
  timeAllowance: 1.3,

  // For testing on a phone: makes each "day" last this many minutes, so the whole run plays out
  // in one sitting (the chosen time is ignored). On Android that also needs the
  // USE_EXACT_ALARM permission in AndroidManifest.xml. Must be 0 in the version people download.
  testDayMinutes: 0,
};

const HABIT = {
  // Reading moments to pick from, on a 24-hour clock. Picking one fills in its time, which the reader can adjust.
  // `phrase` is how it reads in the plan sentence. The snail's coffee, takeaway and briefcase go with the ids
  // (see `prop-coffee` in index.html); a new id gets the plain snail.
  moments: [
    { id: 'coffee', name: 'Morning coffee', time: '07:30', phrase: 'over morning coffee' },
    { id: 'lunch', name: 'Lunch', time: '12:30', phrase: 'at lunch' },
    { id: 'commute', name: 'Commute', time: '17:30', phrase: 'on my commute' },
    { id: 'bedtime', name: 'Bedtime', time: '21:30', phrase: 'at bedtime' },
  ],
  customTime: { name: 'Another time', phrase: 'at {time}' },

  // How much to read. Each has either `minutes` or `chapters`.
  amounts: [
    { id: 'chapter', name: 'One chapter', phrase: 'one chapter', chapters: 1 },
    { id: '5min', name: '5 minutes', phrase: '5 minutes', minutes: 5 },
    { id: '10min', name: '10 minutes', phrase: '10 minutes', minutes: 10 },
  ],

  // What setup starts on, and what Settings shows if they skipped it. Days: 0 = Sunday ... 6 = Saturday.
  defaults: { moment: 'bedtime', amount: '5min', days: [0, 1, 2, 3, 4, 5, 6] },

  days: {
    every: { name: 'Every day', phrase: 'every day' },
    weekdays: { name: 'Weekdays', phrase: 'on weekdays' },
    pick: { name: 'Pick days', phrase: 'on {days}' },
    names: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
    short: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
    and: 'and',
    needOne: 'Keep at least one day.',
  },

  sentence: "I'll read {amount} {when} {days}.",

  // What the chosen amount adds up to.
  payoff: {
    everyDay: '{amount} a day finishes {title} in about {length}.',
    someDays: '{amount} {days} finishes {title} in about {length}.',
    oneGo: '{amount} is enough to finish {title}.',
    units: { day: ['day', 'days'], month: ['month', 'months'], year: ['year', 'years'] },
    // For readers with no unfinished book: the first of these they haven't finished (ids in books/index.json).
    exampleBooks: ['alice-in-wonderland', 'jekyll-and-hyde', 'the-time-machine'],
  },

  // Setup appears once, at a break in reading: the end of a chapter or story, going back to
  // the book's page or the book list, or the next time they open the app.
  setup: {
    askAfterMinutes: 3,     // total reading before it appears; finishing a chapter or story also counts
    // How it opens. {words} is how many words they've read. `finished` is used when that's under `fewWords`.
    justRead: 'You just read {words} words. Want to make it a habit?',
    readSoFar: "You've read {words} words so far. Want to make it a habit?", // when the app is opened again
    finished: 'You just finished a chapter. Want to make it a habit?',
    fewWords: 100,
    when: 'When do you read?',
    amount: 'How much?',
    days: 'Which days?',
    time: 'Time',
    plan: "Here's your plan",
    planHint: 'Tap an underlined part to change it.',
    step: 'Step {n} of {total}',
    next: 'Next',
    back: 'Back',
    done: 'Done',
    remind: 'Remind me',
    save: 'Save my plan',   // instead of `remind` on the web, which has no reminders
    no: 'Not now',
    blockedTitle: 'Your plan is saved',
    blocked: "Your phone isn't letting Snailspace send notifications. Allow them in your phone's settings, under Snailspace, and your reminders will start.",
  },

  settings: {
    title: 'Settings',
    planTitle: 'Your plan',
    when: 'When',
    amount: 'How much',
    days: 'Which days',
    remindersTitle: 'Reminders',
    remindMe: 'Remind me',
    limit: 'Never more than one a day.',
    blocked: "Your phone is blocking notifications, so reminders can't arrive. Allow them in your phone's settings, under Snailspace.",
    allow: 'Allow notifications',
    daily: { name: 'Daily read', text: "On days you haven't read. Stops if you ignore three." },
    nearlyDone: { name: 'Nearly done', text: "When you're close to finishing a book." },
    missYou: { name: 'We miss you', text: 'Once, after a week away.' },
  },
};
