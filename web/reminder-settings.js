'use strict';

// ---------- Reminder settings: edit this file to change how often reminders come and what they say ----------
//
// After editing, run `npx cap sync` and rebuild the apps. Reminders only exist in the iOS and
// Android apps. A phone picks up new settings the next time its reader opens the updated app.
//
// Days are counted from the last day the person read. Reading again restarts the count, and no
// more than one reminder is ever sent in a day.
//
// Messages: one is picked per reminder, changing from day to day. Add, remove or reword as many
// as you like (keep at least one). These get filled in:
//   {title}        the book's title                "Alice's Adventures in Wonderland"
//   {chapter}      the chapter's title             "Down the Rabbit-Hole"
//   {chapterTime}  time left in the chapter        "6 minutes"
//   {bookTime}     time left in the book           "1 h 20 min"
// A message is skipped when it needs something the reader's book doesn't have, such as a chapter title.
const REMINDERS = {
  enabled: true,            // false removes reminders from the app altogether
  defaultTime: '20:30',     // 24-hour clock; each reader can pick their own time
  heading: 'Snailspace',    // the bold line at the top of every reminder

  // Daily read: they haven't read today.
  daily: {
    on: true,
    everyDays: 1,           // 1 = every day, 2 = every other day...
    stopAfter: 3,           // stop after this many in a row without them reading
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

  // The card that offers reminders. It appears once, after someone first finishes a chapter or story.
  ask: {
    title: 'Want a nudge tomorrow?',
    text: "One quiet reminder on days you haven't read. Never more than one a day.",
    yes: 'Yes, remind me',
    no: 'Not now',
  },

  // Real reading runs longer than words ÷ speed because of the pauses at commas and full stops.
  // The times in messages are multiplied by this.
  timeAllowance: 1.3,

  // For testing on a phone: makes each "day" last this many minutes, so the whole run plays out
  // in one sitting (the chosen time is ignored). On Android that also needs the
  // USE_EXACT_ALARM permission in AndroidManifest.xml. Must be 0 in the version people download.
  testDayMinutes: 0,
};
