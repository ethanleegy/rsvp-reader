'use strict';

// Turns an ePub into a book for the reader, on the device: nothing is sent anywhere.
//
// It makes the same kind of book as python/epub_to_json.py, but has to cope with ePubs from
// anywhere, so it also reads the table of contents, text outside <p> tags and sloppy markup.
// An ePub is a zip of web pages; the browser has everything needed to read one.
//
//   readEpub(file, { progress, signal }) → { book, words, cover, pictures }
//
// `book` is what the reader loads (see web/books/*.json), with pictures as { img: <number> }.
// `pictures` holds them in that order; they and `cover` are { type, data: ArrayBuffer }.
// It throws an EpubError whose `reason` is 'notEpub', 'locked', 'empty' or 'language'.
class EpubError extends Error {
  constructor(reason, detail = '') {
    super(`${reason} ${detail}`.trim());
    this.reason = reason;
  }
}

const readEpub = (() => {
  const PICTURE_MAX = [720, 960];  // px; pictures are shrunk to fit
  const COVER_MAX = [400, 600];
  const PICTURE_MIN = 120;         // px; anything smaller both ways is an ornament
  const KEEP_BYTES = 400000;       // a picture that already fits and is under this is kept as it is
  const WHOLE_FILE_BYTES = 80e6;   // bigger files are read a piece at a time
  const AT_ONCE = 8;               // pages unzipped at the same time
  const BREATHER_MS = 24;          // work this long, then let the screen redraw

  // Pages that aren't worth speed-reading, by epub:type, by <guide> type and by title.
  const SKIP_TYPES = new Set(['titlepage', 'halftitlepage', 'imprint', 'colophon', 'copyright-page',
    'endnotes', 'footnotes', 'toc', 'landmarks', 'loi', 'lot', 'index']);
  const SKIP_GUIDE = new Set(['cover', 'title-page', 'copyright-page', 'toc', 'index', 'colophon']);
  const SKIP_TITLE = /^(cover( page| image)?|title ?page|half ?title( page)?|(table of )?contents|copyright( page| notice)?)$/i;
  const SKIP_TITLE_IF_SHORT = /^(information|notes|index|colophon|about this (e?book|edition))$/i;
  const LEGAL = /all rights reserved|\bISBN\b/i;
  const SHORT_WORDS = 150;
  const TITLE_PAGE_WORDS = 40;
  const LEGAL_WORDS = 700;

  // Markup whose text isn't part of the reading.
  const SKIP_TAGS = new Set(['head', 'script', 'style', 'template', 'nav', 'aside', 'header', 'hgroup', 'rt', 'rp', 'math', 'audio', 'video', 'object', 'iframe']);
  const HEADINGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
  const BLOCKS = new Set(['p', 'div', 'section', 'article', 'main', 'body', 'blockquote', 'li', 'ul', 'ol', 'dl', 'dt', 'dd', 'figure',
    'figcaption', 'pre', 'table', 'tbody', 'thead', 'tr', 'td', 'th', 'hr', 'address', 'center', 'footer', ...HEADINGS]);
  const LICENCE = '#pg-header, #pg-footer, .pgheader, .pg-boilerplate'; // Project Gutenberg's own notices
  const RULE_ONLY = /^[\s*#~•·—–\-_=+.⁂❖◆◇★☆]*$/u; // "* * *" between scenes; but "…" can be a line of dialogue
  const SITE_ONLY = /^(https?:\/\/)?(www\.)?[\w-]+(\.[\w-]+)*\.(com|net|org|io|co|me|info)\/?$/i;

  const clean = (s) => s.replace(/[\u2060\ufeff\u200b\u00ad\u200a]/g, '').replace(/\s+/g, ' ').trim();
  const squash = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  // Words in text that has been through clean(), so there's one space between them.
  function countWords(s) {
    let n = s ? 1 : 0;
    for (let at = s.indexOf(' '); at >= 0; at = s.indexOf(' ', at + 1)) n++;
    return n;
  }
  const wordsIn = (items) => items.reduce((n, x) => n + (typeof x === 'string' ? countWords(x) : 0), 0);

  // ---------- Zip ----------
  async function openZip(file) {
    const whole = file.size <= WHOLE_FILE_BYTES ? await file.arrayBuffer() : null;
    const read = async (from, length) => (whole ? new Uint8Array(whole, from, length)
      : new Uint8Array(await file.slice(from, from + length).arrayBuffer()));
    const viewOf = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    // The list of files is at the end, found from a record in the last 64 KB.
    const tailFrom = Math.max(0, file.size - 65557);
    const tail = viewOf(await read(tailFrom, file.size - tailFrom));
    let end = tail.byteLength - 22;
    while (end >= 0 && tail.getUint32(end, true) !== 0x06054b50) end--;
    if (end < 0) throw new EpubError('notEpub', 'not a zip');
    const listBytes = await read(tail.getUint32(end + 16, true), tail.getUint32(end + 12, true));
    const list = viewOf(listBytes);
    const names = new TextDecoder();
    const files = new Map();
    for (let n = tail.getUint16(end + 10, true), at = 0; n > 0; n--) {
      const nameLength = list.getUint16(at + 28, true);
      files.set(names.decode(listBytes.subarray(at + 46, at + 46 + nameLength)), {
        method: list.getUint16(at + 10, true), size: list.getUint32(at + 20, true), at: list.getUint32(at + 42, true),
      });
      at += 46 + nameLength + list.getUint16(at + 30, true) + list.getUint16(at + 32, true);
    }

    // The bytes of one file, or null if it isn't there.
    async function bytes(name) {
      const f = files.get(name);
      if (!f) return null;
      const head = viewOf(await read(f.at, 30));
      const raw = await read(f.at + 30 + head.getUint16(26, true) + head.getUint16(28, true), f.size);
      if (f.method === 0) return raw;
      if (f.method !== 8) throw new EpubError('notEpub', `zip method ${f.method}`);
      const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    }
    return { bytes, has: (name) => files.has(name) };
  }

  // ---------- Pages ----------
  function decode(bytes) {
    const start = String.fromCharCode(...bytes.subarray(0, 200));
    const named = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be'
      : /^[^<]*<\?xml[^>]*encoding=["']([\w-]+)/.exec(start)?.[1] ?? 'utf-8';
    try {
      return new TextDecoder(named).decode(bytes);
    } catch {
      return new TextDecoder().decode(bytes);
    }
  }

  // &nbsp; and the like are only known to web pages, so spell them out before reading a page as XML.
  const entities = new Map();
  function entity(name) {
    if (!entities.has(name)) {
      const box = document.createElement('textarea');
      box.innerHTML = name;
      entities.set(name, box.value === name ? '' : box.value);
    }
    return entities.get(name);
  }

  function parse(bytes) {
    // Without its DOCTYPE, because looking that up takes longer than reading the page.
    const text = decode(bytes).replace(/^\ufeff/, '').replace(/<!DOCTYPE[^>[]*(\[[^\]]*\])?[^>]*>/i, '');
    const xml = text.trimStart().replace(/&(?!(amp|lt|gt|quot|apos);)[a-z][a-z\d]*;/gi, entity);
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    if (!doc.querySelector('parsererror')) return doc;
    // Broken XML: read it the forgiving way. That doesn't know <a/> or <title/> are complete.
    const open = text.replace(/<(?!br|hr|img|image|meta|link|input|col|wbr)([a-z][\w:-]*)((?:\s[^<>]*?)?)\/>/gi, '<$1$2></$1>');
    return new DOMParser().parseFromString(open, 'text/html');
  }

  // A link inside the ePub → [file, anchor].
  function resolve(base, href) {
    try {
      const url = new URL(href, `http://epub/${encodeURI(base)}`);
      if (url.host !== 'epub') return [null, ''];
      return [decodeURIComponent(url.pathname.slice(1)), decodeURIComponent(url.hash.slice(1))];
    } catch {
      return [null, ''];
    }
  }

  const attr = (el, name) => el?.getAttribute(name) ?? '';
  const typesOf = (el) => attr(el, 'epub:type').split(/\s+/).filter(Boolean);

  // One page → { types, title, heading, linked, parts: [{ label, items }] }. A page is cut into parts
  // where the table of contents points into the middle of it. `items` are paragraphs and pictures.
  function readPage(doc, path, anchors) {
    const types = new Set([...doc.querySelectorAll('body, section, article')].flatMap(typesOf));
    doc.querySelectorAll(LICENCE).forEach((el) => el.remove());

    const parts = [{ label: '', items: [] }];
    const headings = [];
    let started = false;   // past the opening headings
    let line = '';         // text of the block being read
    let linkText = 0, allText = 0;
    let waiting = [];      // pictures in this block; they only count if it has no text of its own
    let breaks = 0;
    const items = () => parts.at(-1).items;

    function flush() {
      const text = clean(line);
      if (text && !RULE_ONLY.test(text)) {
        items().push(text);
        started = true;
      } else if (!text) items().push(...waiting);
      line = '';
      waiting = [];
      breaks = 0;
    }

    function picture(el, src) {
      const [name] = resolve(path, src);
      if (!name) return;
      const figure = el.closest('figure');
      const lineart = `${attr(el, 'epub:type')} ${attr(el, 'class')}`.includes('black-on-transparent');
      waiting.push({ src: name, alt: clean(attr(el, 'alt')), caption: clean(figure?.querySelector('figcaption')?.textContent ?? ''), lineart });
    }

    function walk(node, inLink) {
      for (const child of node.childNodes) {
        if (child.nodeType === 3 || child.nodeType === 4) {
          const { data } = child;
          line += data;
          if (/\S/.test(data)) breaks = 0;
          allText += data.length;
          if (inLink) linkText += data.length;
          continue;
        }
        if (child.nodeType !== 1) continue;
        const tag = child.localName.toLowerCase();
        const id = attr(child, 'id') || (tag === 'a' ? attr(child, 'name') : '');
        if (id && anchors.has(id)) {
          flush();
          parts.push({ label: anchors.get(id), items: [] });
        }
        if (tag === 'br') {
          line += ' ';
          if (++breaks === 2) flush(); // a blank line, in books that don't use <p>
          continue;
        }
        if (tag === 'img') {
          const sharp = attr(child, 'srcset').split(',').map((s) => s.trim().split(/\s+/)).find(([, size]) => size === '2x');
          picture(child, sharp?.[0] ?? attr(child, 'src'));
          continue;
        }
        if (tag === 'svg') {
          const image = child.querySelector('image');
          if (image) picture(image, attr(image, 'href') || attr(image, 'xlink:href'));
          continue;
        }
        if (tag === 'header' || tag === 'hgroup') {
          // Skipped, but its headings name the chapter and it can hold the anchor for one.
          child.querySelectorAll('h1, h2, h3, h4, h5, h6').forEach((h) => { if (!started) headings.push(clean(h.textContent)); });
          const inside = [...child.querySelectorAll('[id]')].find((el) => anchors.has(attr(el, 'id')));
          if (inside) { flush(); parts.push({ label: anchors.get(attr(inside, 'id')), items: [] }); }
          continue;
        }
        if (SKIP_TAGS.has(tag) || child.hasAttribute('hidden') || typesOf(child).includes('noteref')) continue;
        if (tag === 'figcaption' && child.closest('figure')?.querySelector('img, image')) continue; // it goes with the picture
        // A footnote number: "word¹".
        if (tag === 'sup' && /^[\s\d*†‡[\]]*$/.test(child.textContent) && (inLink || child.querySelector('a'))) continue;
        if (HEADINGS.has(tag)) {
          flush();
          const anchor = [...child.querySelectorAll('[id], a[name]')].map((el) => attr(el, 'id') || attr(el, 'name')).find((x) => anchors.has(x));
          if (anchor) parts.push({ label: anchors.get(anchor), items: [] });
          const text = clean(child.textContent);
          if (!started) { if (text) headings.push(text); }
          else if (text && squash(text) !== squash(parts.at(-1).label)) items().push(text);
          child.querySelectorAll('img').forEach((img) => picture(img, attr(img, 'src')));
          flush();
          continue;
        }
        const block = BLOCKS.has(tag);
        if (block) flush();
        walk(child, inLink || (tag === 'a' && child.hasAttribute('href')));
        if (block) flush();
      }
    }
    const body = doc.querySelector('body');
    if (body) walk(body, false);
    flush();
    return { types, title: clean(doc.querySelector('title')?.textContent ?? ''), headings, linked: linkText / Math.max(1, allText), parts };
  }

  // ---------- Table of contents ----------
  // Map: file → { label, anchors: Map(anchor → label) }. EPUB 3 has a nav page, EPUB 2 an .ncx file.
  async function readContents(zip, opf, opfPath, hrefOf) {
    const toc = new Map();
    const add = (base, href, label) => {
      const [name, anchor] = resolve(base, href);
      const text = clean(label);
      if (!name || !text) return;
      if (!toc.has(name)) toc.set(name, { label: '', anchors: new Map() });
      if (anchor) toc.get(name).anchors.set(anchor, text);
      else toc.get(name).label ||= text;
    };
    const items = [...opf.querySelectorAll('manifest > item')];
    const nav = items.find((i) => attr(i, 'properties').split(/\s+/).includes('nav'));
    const ncx = items.find((i) => attr(i, 'media-type') === 'application/x-dtbncx+xml');
    for (const item of [nav, ncx]) {
      if (!item || toc.size) continue;
      const path = hrefOf(item);
      const bytes = await zip.bytes(path);
      if (!bytes) continue;
      const doc = parse(bytes);
      if (item === nav) {
        const list = [...doc.querySelectorAll('nav')].find((n) => typesOf(n).includes('toc')) ?? doc.querySelector('nav');
        list?.querySelectorAll('a[href]').forEach((a) => add(path, attr(a, 'href'), a.textContent));
      } else {
        doc.querySelectorAll('navMap navPoint').forEach((p) => {
          const own = (name) => [...p.children].find((c) => c.localName === name);
          add(path, attr(own('content'), 'src'), own('navLabel')?.textContent ?? '');
        });
      }
    }
    return toc;
  }

  // ---------- Pictures ----------
  const loadBitmap = (blob) => createImageBitmap(blob);
  const TYPES = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp' };

  // Shrinks a picture → { type, data, lineart }, or null if it can't be shown or is only an ornament.
  async function shrink(zip, name, [maxW, maxH], min = 0) {
    const type = TYPES[name.split('.').pop().toLowerCase()];
    const bytes = type && await zip.bytes(name);
    if (!bytes) return null;
    let bitmap;
    try {
      bitmap = await loadBitmap(new Blob([bytes], { type }));
    } catch {
      return null;
    }
    const { width, height } = bitmap;
    if (width < min && height < min) { bitmap.close(); return null; }

    // Ink on a see-through background needs paper behind it in dark mode.
    let lineart = false;
    if (type !== 'image/jpeg') {
      const small = Object.assign(document.createElement('canvas'), { width: 24, height: 24 }).getContext('2d', { willReadFrequently: true });
      small.drawImage(bitmap, 0, 0, 24, 24);
      const { data } = small.getImageData(0, 0, 24, 24);
      let clear = 0;
      for (let i = 3; i < data.length; i += 4) if (data[i] < 128) clear++;
      lineart = clear > 24 * 24 * 0.1;
    }

    const scale = Math.min(1, maxW / width, maxH / height);
    if (scale === 1 && bytes.length < KEEP_BYTES) { bitmap.close(); return { type, data: bytes.slice().buffer, lineart }; }
    const canvas = Object.assign(document.createElement('canvas'), { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) });
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const save = (as) => new Promise((done) => canvas.toBlob(done, as, 0.72));
    let blob = await save('image/webp');
    // Safari can't write WebP and hands back a much bigger PNG.
    if (blob?.type !== 'image/webp' && !lineart) blob = await save('image/jpeg');
    return blob && { type: blob.type, data: await blob.arrayBuffer(), lineart };
  }

  // ---------- The whole book ----------
  return async function readEpub(file, { progress = () => {}, signal } = {}) {
    let lastRest = performance.now();
    async function rest() {
      if (performance.now() - lastRest > BREATHER_MS) {
        await new Promise((done) => setTimeout(done));
        lastRest = performance.now();
      }
      signal?.throwIfAborted();
    }

    let zip;
    try {
      zip = await openZip(file);
    } catch (err) {
      throw err instanceof EpubError ? err : new EpubError('notEpub', err.message);
    }
    const container = await zip.bytes('META-INF/container.xml');
    const opfPath = container && attr(parse(container).querySelector('rootfile'), 'full-path');
    const opfBytes = opfPath && await zip.bytes(opfPath);
    if (!opfBytes) throw new EpubError('notEpub', 'no contents');
    const opf = parse(opfBytes);
    const meta = (name) => clean([...opf.querySelectorAll('metadata *')].find((el) => el.localName === name)?.textContent ?? '');

    const items = new Map([...opf.querySelectorAll('manifest > item')].map((i) => [attr(i, 'id'), i]));
    const hrefOf = (item) => resolve(opfPath, attr(item, 'href'))[0];
    const pages = [...opf.querySelectorAll('spine > itemref')]
      .filter((ref) => attr(ref, 'linear') !== 'no' && items.has(attr(ref, 'idref')))
      .map((ref) => hrefOf(items.get(attr(ref, 'idref'))))
      .filter((name) => zip.has(name));

    // Copy protection scrambles the pages. (Scrambled fonts are common and harmless.)
    const encryption = await zip.bytes('META-INF/encryption.xml');
    if (encryption) {
      const scrambled = new Set([...parse(encryption).querySelectorAll('CipherReference')].map((el) => resolve('', attr(el, 'URI'))[0]));
      if (pages.some((name) => scrambled.has(name))) throw new EpubError('locked');
    }

    const bookTitle = meta('title') || file.name.replace(/\.epub$/i, '');
    const toc = await readContents(zip, opf, opfPath, hrefOf);
    const guide = new Map([...opf.querySelectorAll('guide > reference')].map((r) => [resolve(opfPath, attr(r, 'href'))[0], attr(r, 'type').toLowerCase()]));

    // Read the pages, a few unzipping while the last few are being gone through.
    const read = [];
    for (let i = 0; i < pages.length; i += AT_ONCE) {
      const batch = pages.slice(i, i + AT_ONCE);
      const contents = await Promise.all(batch.map((name) => zip.bytes(name)));
      for (const [k, bytes] of contents.entries()) {
        const name = batch[k];
        read.push({ name, ...readPage(parse(bytes), name, toc.get(name)?.anchors ?? new Map()) });
        await rest();
      }
      progress(0.8 * Math.min(1, (i + AT_ONCE) / pages.length));
    }

    // ---------- Chapters ----------
    const titleCount = new Map();
    read.forEach((p) => titleCount.set(p.title, (titleCount.get(p.title) ?? 0) + 1));
    // <title> often holds the book's name, or the same words on every page.
    const ownTitle = (p) => (p.title && titleCount.get(p.title) === 1 && squash(p.title) !== squash(bookTitle)
      && !/^(unknown|untitled)$|\.x?html?$/i.test(p.title) ? p.title : '');
    const named = read.some((p) => toc.get(p.name)?.label || p.headings.length);

    const coverItem = [...items.values()].find((i) => attr(i, 'properties').split(/\s+/).includes('cover-image'))
      ?? items.get(attr([...opf.querySelectorAll('metadata meta')].find((m) => attr(m, 'name') === 'cover'), 'content'))
      ?? [...items.values()].find((i) => /^image\//.test(attr(i, 'media-type')) && /cover/i.test(`${attr(i, 'id')} ${attr(i, 'href')}`));
    const coverName = coverItem ? hrefOf(coverItem) : null;

    const chapters = [];
    let carry = []; // pictures from a page with no text (a frontispiece) open the next chapter
    let start = null;
    for (const page of read) {
      await rest();
      const guideType = guide.get(page.name);
      const main = page.types.has('bodymatter') || guideType === 'text';
      const pageTitle = toc.get(page.name)?.label || (page.headings.length ? page.headings.slice(0, 2).join(': ') : '') || ownTitle(page);
      const words = page.parts.reduce((n, part) => n + wordsIn(part.items), 0);
      const skip = [...page.types].some((t) => SKIP_TYPES.has(t))
        || (!page.types.has('bodymatter') && (SKIP_GUIDE.has(guideType)
          || SKIP_TITLE.test(pageTitle)
          || (SKIP_TITLE_IF_SHORT.test(pageTitle) && words < SHORT_WORDS)
          || (page.linked > 0.7 && words > 10)
          || (words < LEGAL_WORDS && LEGAL.test(page.parts.flatMap((p) => p.items).filter((x) => typeof x === 'string').join(' ')))));
      if (skip) continue;

      page.parts.forEach((part, k) => {
        const title = part.label || (k === 0 ? pageTitle : '');
        // A title page that doesn't say it is one: the book's name and a line or two.
        if (read.length + page.parts.length > 2 && !chapters.length && squash(title) === squash(bookTitle) && wordsIn(part.items) < TITLE_PAGE_WORDS) return;
        const content = part.items.filter((x) => typeof x === 'string' || x.src !== coverName);
        if (typeof content[0] === 'string' && title && squash(content[0]) === squash(title)) content.shift(); // the title again
        if (!content.length) return;
        if (!content.some((x) => typeof x === 'string')) { carry.push(...content); return; }
        if (main) start ??= chapters.length;
        // A page nobody named carries on the one before; converters cut long chapters up like that.
        if (!title && named && chapters.length) chapters.at(-1).paragraphs.push(...carry, ...content);
        else chapters.push({ title, paragraphs: [...carry, ...content] });
        carry = [];
      });
    }
    if (chapters.length) chapters.at(-1).paragraphs.push(...carry);

    // A web address stamped on most chapters isn't part of the book.
    const stamps = new Map();
    chapters.forEach((c) => new Set(c.paragraphs.filter((x) => typeof x === 'string' && SITE_ONLY.test(x)))
      .forEach((x) => stamps.set(x, (stamps.get(x) ?? 0) + 1)));
    chapters.forEach((c) => { c.paragraphs = c.paragraphs.filter((x) => !(stamps.get(x) > Math.max(2, chapters.length / 2))); });

    let words = 0;
    let letters = 0;
    for (const c of chapters) {
      for (const x of c.paragraphs) if (typeof x === 'string') { words += countWords(x); letters += x.length; }
      await rest();
    }
    if (!words) throw new EpubError('empty');
    // Languages written without spaces can't be shown a word at a time yet.
    if (letters / words > 25) throw new EpubError('language');

    // ---------- Pictures ----------
    const cover = coverName ? await shrink(zip, coverName, COVER_MAX) : null;
    const pictures = [];
    const seen = new Map(); // file → its number, or null for one that's left out
    const total = chapters.reduce((n, c) => n + c.paragraphs.filter((x) => typeof x !== 'string').length, 0);
    let done = 0;
    for (const c of chapters) {
      const kept = [];
      for (const x of c.paragraphs) {
        if (typeof x === 'string') { kept.push(x); continue; }
        if (!seen.has(x.src)) {
          const made = await shrink(zip, x.src, PICTURE_MAX, PICTURE_MIN);
          seen.set(x.src, made && { n: pictures.length, lineart: made.lineart });
          if (made) pictures.push({ type: made.type, data: made.data });
          await rest();
        }
        progress(0.8 + 0.2 * (++done / total));
        const made = seen.get(x.src);
        if (!made) continue;
        const item = { img: made.n };
        if (x.alt) item.alt = x.alt;
        if (x.caption) item.caption = x.caption;
        if (x.lineart || made.lineart) item.lineart = true;
        kept.push(item);
      }
      c.paragraphs = kept;
    }
    progress(1);
    return {
      book: { title: bookTitle, author: meta('creator'), start: start ?? 0, chapters },
      words, cover: cover && { type: cover.type, data: cover.data }, pictures,
    };
  };
})();
