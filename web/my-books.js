'use strict';

// "Your books": ePubs the reader adds themselves. They are converted by epub.js and saved in this
// browser's or app's own database, so nothing is uploaded and they work offline.
// The list and the book's page are the classics' own, drawn in app.js.

// ---------- Edit the wording here ----------
const MY_BOOKS = {
  title: 'Your books',
  note: 'They stay on this device. Nothing is uploaded.',
  add: 'Add an ePub',
  addNote: "From this device's files",
  empty: "Books bought from Kindle or Apple Books are usually locked, so they won't open here.",
  chapters: ['chapter', 'chapters'],
  adding: 'Unpacking your book',
  cancel: 'Cancel',
  ok: 'OK',
  another: 'Pick another file',
  already: 'You already have this book',
  openIt: 'Open it',
  remove: 'Remove',
  removeTitle: 'Remove {title}?',
  removeText: "Your place in it goes too. The original file isn't touched.",
  keep: 'Keep it',
  // What went wrong: heading, then what to do about it.
  problems: {
    notEpub: ["That isn't an ePub", "Pick a file that ends in .epub. PDFs and Kindle files won't work."],
    locked: ['This book is locked', 'The shop it came from only lets its own app open it. Try an ePub without copy protection.'],
    empty: ['No words found', 'This ePub only has pictures, or its pages are empty.'],
    language: ["Can't read this language yet", 'Snailspace shows one word at a time, and this book is written without spaces between words.'],
    full: ['Not enough space', 'Free up some space on this device, or remove a book, then try again.'],
    failed: ["Couldn't add this book", 'Something in the file went wrong. Try another copy of it.'],
  },
};

const myBooks = (() => {
  const PREFIX = 'own-'; // how these books' ids start; none of the classics' do
  const DB = 'snailspace';
  const PICTURES_KEPT = 8; // recent pictures held ready, so a card drawn again doesn't flicker

  const isOwn = (id) => !!id?.startsWith(PREFIX);

  // ---------- The database ----------
  // books: one small entry per book, for the list. texts: id → the book. pictures: "id/number" → picture.
  let opening = null;
  function database() {
    opening ??= new Promise((done, fail) => {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore('books', { keyPath: 'id' });
        req.result.createObjectStore('texts');
        req.result.createObjectStore('pictures');
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onclose = () => { opening = null; }; // the phone can close it while the app sleeps
        db.onversionchange = () => { db.close(); opening = null; };
        done(db);
      };
      req.onerror = () => fail(req.error);
    }).catch((err) => { opening = null; throw err; });
    return opening;
  }

  async function read(name, run) {
    const db = await database();
    return new Promise((done, fail) => {
      const req = run(db.transaction(name).objectStore(name));
      req.onsuccess = () => done(req.result);
      req.onerror = () => fail(req.error);
    });
  }

  // All or nothing: a book is never left half saved.
  async function write(run) {
    const db = await database();
    return new Promise((done, fail) => {
      const tx = db.transaction(['books', 'texts', 'pictures'], 'readwrite');
      tx.oncomplete = () => done();
      tx.onabort = tx.onerror = () => fail(tx.error);
      run((name) => tx.objectStore(name));
    });
  }

  // ---------- The list ----------
  let list = [];
  let loading = null;
  const urlOf = ({ type, data }) => URL.createObjectURL(new Blob([data], { type }));
  // What the app's lists use: `coverUrl` instead of a path to a cover.
  const entry = ({ cover, ...b }) => ({ ...b, coverUrl: cover ? urlOf(cover) : null });

  // Newest first. If the database can't be opened (some private windows), it's an empty list.
  function load() {
    loading ??= read('books', (s) => s.getAll())
      .then((all) => { list = all.sort((a, b) => b.added - a.added).map(entry); }, () => { loading = null; });
    return loading.then(() => list);
  }

  const find = (id) => list.find((b) => b.id === id);

  async function text(id) {
    const book = await read('texts', (s) => s.get(id));
    if (!book) throw new Error('it was removed from this device');
    return book;
  }

  // ---------- Pictures in the reader ----------
  const ready = new Map(); // "id/number" → address, most recent last
  // The src of a picture: straight away if it's ready, otherwise empty until fillPictures finds it.
  const pictureHtml = (id, n) => `src="${ready.get(`${id}/${n}`) ?? ''}" data-own="${esc(id)}/${n}"`;

  function fillPictures(root) {
    root.querySelectorAll('img[data-own][src=""]').forEach(async (img) => {
      const key = img.dataset.own;
      const picture = await read('pictures', (s) => s.get(key)).catch(() => null);
      if (!picture) return;
      if (!ready.has(key)) ready.set(key, urlOf(picture));
      img.src = ready.get(key);
      if (ready.size > PICTURES_KEPT) {
        const [oldest, url] = ready.entries().next().value;
        ready.delete(oldest);
        URL.revokeObjectURL(url);
      }
    });
  }

  // ---------- Adding a book ----------
  let adding = null;   // the AbortController of the book being added
  let picking = false; // the phone's file picker is open

  function pick() {
    picking = true;
    $('#ownFile').value = ''; // so the same file can be picked twice
    $('#ownFile').click();
  }

  async function add(file) {
    const job = new AbortController();
    adding = job;
    showDialog({ title: MY_BOOKS.adding, text: file.name.replace(/\.epub$/i, ''), pose: 'speedy', bar: true, buttons: [[MY_BOOKS.cancel, close]] });
    try {
      const made = await readEpub(file, {
        signal: job.signal,
        progress: (part) => {
          if (adding !== job) return;
          $('#ownBar i').style.width = `${part * 100}%`;
          $('#ownBar').setAttribute('aria-valuenow', Math.round(part * 100));
        },
      });
      await load();
      if (adding !== job) return;
      const { book, words, cover, pictures } = made;
      const same = list.find((b) => b.title === book.title && b.author === book.author && b.words === words);
      if (same) {
        adding = null;
        showDialog({ title: MY_BOOKS.already, text: same.title, pose: 'idle', buttons: [[MY_BOOKS.openIt, () => arrive(same.id)], [MY_BOOKS.ok, close]] });
        return;
      }

      const id = `${PREFIX}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
      const saved = { id, title: book.title, author: book.author, chapters: book.chapters.length - book.start, words, added: Date.now(), cover };
      navigator.storage?.persist?.().catch(() => {}); // ask the browser not to clear them when space runs low
      await write((store) => {
        store('books').add(saved);
        store('texts').add(book, id);
        pictures.forEach((p, n) => store('pictures').add(p, `${id}/${n}`));
      });
      list.unshift(entry(saved));
      if (adding === job) arrive(id);
      else if (screen === 'library') renderLibrary(); // cancelled a moment too late: it's there, and can be removed
    } catch (err) {
      if (adding !== job) return; // cancelled
      adding = null;
      const reason = err instanceof EpubError ? err.reason : err?.name === 'QuotaExceededError' ? 'full' : 'failed';
      if (reason === 'failed') console.error(err);
      const [title, text] = MY_BOOKS.problems[reason];
      showDialog({ title, text, pose: 'sleepy', buttons: [[MY_BOOKS.another, () => { close(); pick(); }], [MY_BOOKS.ok, close]] });
    }
  }

  // On to the new book's page.
  function arrive(id) {
    close();
    navigate({ screen: 'preview', book: id, from: screen === 'library' ? 'library' : undefined }, previewUrl(id));
  }

  // ---------- Removing a book ----------
  function askRemove(id) {
    const b = find(id);
    if (!b) return;
    showDialog({
      title: MY_BOOKS.removeTitle.replace('{title}', () => b.title), text: MY_BOOKS.removeText, pose: 'idle',
      buttons: [[MY_BOOKS.remove, () => remove(id)], [MY_BOOKS.keep, close]],
    });
  }

  async function remove(id) {
    try {
      await write((store) => {
        store('books').delete(id);
        store('texts').delete(id);
        store('pictures').delete(IDBKeyRange.bound(`${id}/`, `${id}/\uffff`));
      });
    } catch (err) {
      console.error(err);
      return;
    }
    const gone = find(id);
    if (gone?.coverUrl) URL.revokeObjectURL(gone.coverUrl);
    list = list.filter((b) => b.id !== id);
    forgetBook(id);
    close();
    if (screen === 'preview') $('#previewBack').click();
  }

  // ---------- The dialog ----------
  const dialog = () => $('#ownDialog');

  function showDialog({ title, text, pose, bar = false, buttons }) {
    $('#ownSnail .snail-svg').setAttribute('class', `snail-svg pose-${pose}`);
    $('#ownTitle').textContent = title;
    $('#ownText').textContent = text;
    $('#ownBar').hidden = !bar;
    $('#ownBar i').style.width = '0';
    const [main, second] = [$('#ownMain'), $('#ownSecond')];
    [main.hidden, second.hidden] = [bar, false];
    // While it works there's only a quiet Cancel.
    const shown = bar ? [second] : [main, second];
    shown.forEach((btn, i) => { [btn.textContent, btn.onclick] = buttons[i]; });
    if (!dialog().open) dialog().showModal();
    $('#ownTitle').focus({ preventScroll: true });
  }

  // Also stops a book that's being added.
  function close() {
    const job = adding;
    adding = null;
    job?.abort();
    if (dialog().open) dialog().close();
  }

  // The "Add an ePub" row at the top of the list, and a note under it when there are no books.
  const addHtml = () => `<li class="own-add-row"><button id="ownAdd" class="own-add"><span class="own-plus" aria-hidden="true">+</span>
    <span><b>${esc(MY_BOOKS.add)}</b><small>${esc(MY_BOOKS.addNote)}</small></span></button></li>`;
  const emptyHtml = () => `<li class="book-empty">${esc(MY_BOOKS.empty)}</li>`;

  function start() {
    $('#bookList').addEventListener('click', (e) => { if (e.target.closest('#ownAdd') && screen === 'library') pick(); });
    const input = $('#ownFile');
    // Android goes by a file's type, and downloads often have none, which would grey the book out.
    if (/Android/.test(navigator.userAgent)) input.accept += ',application/octet-stream';
    input.addEventListener('change', () => {
      picking = false;
      if (input.files[0]) add(input.files[0]);
    });
    input.addEventListener('cancel', () => { picking = false; });
    document.addEventListener('pointerdown', () => { picking = false; }, true);
    $('#removeBook').textContent = MY_BOOKS.remove;
    $('#removeBook').addEventListener('click', () => screen === 'preview' && askRemove(history.state?.book));
    dialog().addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  }

  return {
    start, isOwn, load, find, text, pictureHtml, fillPictures, addHtml, emptyHtml, close,
    get list() { return list; },
    get open() { return dialog().open; },
    // Choosing or adding a book: not the moment for habit setup.
    get busy() { return picking || dialog().open; },
  };
})();
