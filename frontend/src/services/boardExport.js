/* -------------------------------------------------------
 * boardExport.js — saving a drawing as a file on this computer
 *
 * The shapes on screen are copied together with the styles they use and the
 * fonts they are set in, so the file looks like the board without the app
 * around it. The grid, the tools, selections and cursors stay behind.
 * ------------------------------------------------------- */

const PADDING = 32;
const SCALE = 2;              // twice the drawn size, so it stays sharp when enlarged
const MAX_SIDE = 12000;       // what a browser will still draw onto a canvas
const MAX_AREA = 80e6;
const SVG_NS = 'http://www.w3.org/2000/svg';

export const FORMATS = {
  png: { name: 'Image (PNG)', hint: 'For documents, slides and chat', mime: 'image/png' },
  svg: { name: 'Vector (SVG)', hint: 'For web pages, sharp at any size', mime: 'image/svg+xml' },
};

/** Everything joined to a shape: its diagram, and whatever arrows lead to. */
export function diagramOf(id, elements) {
  const first = elements.find((el) => el.id === id);
  if (!first) return [];
  const found = new Set();
  const waiting = [first];
  while (waiting.length > 0) {
    const el = waiting.pop();
    if (found.has(el.id)) continue;
    found.add(el.id);
    elements.forEach((o) => {
      if (found.has(o.id)) return;
      if ((el.diagram && o.diagram === el.diagram) || o.from === el.id || o.to === el.id || el.from === o.id || el.to === o.id) waiting.push(o);
    });
  }
  return elements.filter((el) => found.has(el.id));
}

/** A file name from the drawing's title, or the project's name. */
export function fileNameFor(elements, project) {
  const titles = elements.filter((el) => el.diagram && el.type === 'text' && el.text?.trim());
  const name = titles.length === 1 ? titles[0].text : `${project || 'Causify'} whiteboard`;
  return name.replace(/[<>:"/\\|?*\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80).replace(/[. ]+$/, '') || 'whiteboard';
}

/* ── Styles and fonts ── */

const STATEFUL = /::?(before|after|placeholder|selection|hover|focus(-visible|-within)?|active|disabled)(\([^)]*\))?/g;

function rulesFor(scope) {
  const out = [];
  const root = []; // here the root is the drawing itself, so the app's defaults must not come after the board's
  [...document.styleSheets].forEach((sheet) => {
    let rules;
    try { rules = sheet.cssRules; } catch { return; } // another site's stylesheet
    [...rules].forEach((rule) => {
      if (!(rule instanceof CSSStyleRule) || /:(hover|focus|active)/.test(rule.selectorText)) return;
      if (/:root/.test(rule.selectorText)) { root.push(rule.cssText); return; }
      try { if (scope.querySelector(rule.selectorText.replace(STATEFUL, ''))) out.push(rule.cssText); } catch { /* not a selector we can test */ }
    });
  });
  return [...root, ...out].join('\n');
}

const asDataUrl = (blob) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});

const covers = (range, codes) => !range || range.split(',').some((part) => {
  const [from, to] = part.trim().replace(/^u\+/i, '').split('-');
  const low = parseInt(from.replace(/\?/g, '0'), 16);
  const high = parseInt((to || from).replace(/\?/g, 'F'), 16);
  return codes.some((c) => c >= low && c <= high);
});

/** Web fonts, written into the file: a picture cannot fetch them for itself. */
async function fontsFor(text, families) {
  const codes = [...new Set([...text].map((c) => c.codePointAt(0)))];
  const addresses = [];
  [...document.styleSheets].forEach((sheet) => {
    try { [...sheet.cssRules].forEach((r) => { if (r instanceof CSSImportRule && /^https:/.test(r.href)) addresses.push(r.href); }); } catch { if (sheet.href) addresses.push(sheet.href); }
  });
  const files = new Map();
  const signal = AbortSignal.timeout(6000);
  const faces = await Promise.all(addresses.map(async (address) => {
    const css = await (await fetch(address, { signal })).text();
    return Promise.all((css.match(/@font-face\s*{[^}]*}/g) || []).map(async (face) => {
      const family = face.match(/font-family:\s*['"]?([^'";]+)/)?.[1];
      const source = face.match(/url\(([^)]+)\)/)?.[1];
      if (!source || !families.includes(family) || !covers(face.match(/unicode-range:\s*([^;}]+)/)?.[1], codes)) return '';
      if (!files.has(source)) files.set(source, fetch(source, { signal }).then((r) => r.blob()).then(asDataUrl));
      return face.replace(source, await files.get(source));
    }));
  }));
  return faces.flat().join('\n');
}

/* ── The drawing ── */

/* Opened by itself in a browser, a drawing larger than the window is shown whole.
   A click brings it to full size, where it scrolls and the browser's zoom works.
   No script: many places refuse an SVG that carries one. */
const openingRules = (width, height, paper) => `svg:root { overflow: auto; background: ${paper}; outline: none; }
@media (max-width: ${width - 1}px), (max-height: ${height - 1}px) {
  svg:root:not(:focus) { max-width: 100vw; max-height: 100vh; overflow: hidden; }
  svg:root:not(:focus), svg:root:not(:focus) * { cursor: zoom-in !important; }
}`;

/**
 * @param {Element} stage   the board's element
 * @param {Set<string>|null} only  ids to include, or null for everything
 */
async function toSvg(stage, only) {
  const shapes = [...stage.querySelectorAll('.wb-canvas .wb-el')].filter((g) => !only || only.has(g.dataset.id));
  const boxes = shapes.map((g) => g.getBBox()).filter((b) => b.width || b.height);
  if (boxes.length === 0) throw new Error('There is nothing to save yet.');
  const x = Math.min(...boxes.map((b) => b.x)) - PADDING;
  const y = Math.min(...boxes.map((b) => b.y)) - PADDING;
  const width = Math.ceil(Math.max(...boxes.map((b) => b.x + b.width)) + PADDING - x);
  const height = Math.ceil(Math.max(...boxes.map((b) => b.y + b.height)) + PADDING - y);

  const live = getComputedStyle(stage);
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('xmlns', SVG_NS);
  svg.setAttribute('viewBox', `${x} ${y} ${width} ${height}`);
  svg.setAttribute('width', width);
  svg.setAttribute('height', height);
  // The board's own classes, for its colours; its position and size are not wanted.
  svg.setAttribute('class', stage.className);
  const sheet = document.createElementNS(SVG_NS, 'rect');
  const paper = live.getPropertyValue('--wb-sheet').trim();
  Object.entries({ x, y, width, height, fill: paper }).forEach(([k, v]) => sheet.setAttribute(k, v));
  svg.setAttribute('tabindex', '0'); // so that a click can enlarge it, see openingRules
  svg.append(sheet);
  shapes.forEach((shape) => {
    const copy = shape.cloneNode(true);
    copy.classList.remove('is-selected');
    copy.querySelectorAll('.hit, .people').forEach((el) => el.remove());
    svg.append(copy);
  });

  const holder = document.createDocumentFragment();
  holder.append(svg);
  const text = svg.textContent;
  const fonts = await fontsFor(text, ['Sora', 'JetBrains Mono']).catch((err) => {
    console.warn('[Whiteboard] Saved without its fonts:', err.message);
    return '';
  });
  const style = document.createElementNS(SVG_NS, 'style');
  style.textContent = `${fonts}\n${rulesFor(holder)}
svg.wb { position: static; inset: auto; container-type: normal; font: ${live.fontWeight} ${live.fontSize}/${live.lineHeight} ${live.fontFamily}; letter-spacing: ${live.letterSpacing}; }
foreignObject { overflow: visible; }
* { animation: none !important; transition: none !important; cursor: default !important; }
${openingRules(width, height, paper)}`;
  svg.prepend(style);
  return { source: new XMLSerializer().serializeToString(svg), width, height };
}

async function toPng({ source, width, height }) {
  const scale = Math.min(SCALE, MAX_SIDE / width, MAX_SIDE / height, Math.sqrt(MAX_AREA / (width * height)));
  const image = new Image();
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(source)}`;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise((resolve) => { canvas.toBlob(resolve, 'image/png'); });
  if (!blob) throw new Error('This drawing is too large for an image. Save it as SVG instead.');
  return blob;
}

/**
 * Ask where to put the drawing, and write it there.
 *
 * @returns {Promise<string|null>} the name it was saved under, or null if the user backed out
 */
export async function saveDrawing(stage, { format, only = null, name }) {
  const { mime } = FORMATS[format];
  const fileName = `${name}.${format}`;
  const draw = async () => {
    const svg = await toSvg(stage, only);
    return format === 'svg' ? new Blob([svg.source], { type: mime }) : toPng(svg);
  };

  const desktop = window.electronAPI?.workspace?.saveAs;
  if (desktop) {
    const bytes = new Uint8Array(await (await draw()).arrayBuffer());
    const saved = await desktop(fileName, bytes, { extension: format });
    return saved ? saved.fileName : null;
  }

  // A browser only opens its dialog straight after the click, so that comes before the drawing.
  if (window.showSaveFilePicker) {
    let handle;
    try {
      handle = await window.showSaveFilePicker({ suggestedName: fileName, types: [{ description: FORMATS[format].name, accept: { [mime]: [`.${format}`] } }] });
    } catch (err) {
      if (err.name === 'AbortError') return null;
      throw err;
    }
    const blob = await draw();
    const file = await handle.createWritable();
    await file.write(blob);
    await file.close();
    return handle.name;
  }

  const link = document.createElement('a');
  link.href = URL.createObjectURL(await draw());
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
  return fileName;
}
