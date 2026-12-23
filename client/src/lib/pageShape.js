/******************************************************************/
/*                                                                */
/*  A page's shape as it was left : its title's steps, its tabs   */
/*  (their icons, labels and counts, the open one) and what the   */
/*  open tab held (its fields : each label, its kind, its help    */
/*  lines ; or its table : its columns and rows). Taken from the  */
/*  page as it unloads (a reload, closing the tab), kept with the */
/*  menus for the user (lib/menuMemory.js) ; the start-up screen  */
/*  draws a record's page from it (lib/pageSkeleton.js), so its   */
/*  placeholders are the page's own, not a guess. A form's page   */
/*  keeps its groups of fields, a job's its title's buttons.      */
/*                                                                */
/******************************************************************/
import { remembered } from '@/lib/menuMemory';
import BaseUrl from '@/lib/BaseUrl';

// a help line's height (a .form-text line, 21px) ; the most kept for one field
const HELP_LINE = 21;
const MOST_HELP = 3;

/**
 * An address without the app's base nor a trailing slash : the shapes' key.
 *
 * Args:
 *   path (string): the address.
 *
 * Returns:
 *   string: the key.
 */
export function shapeKey(path) {
  const clean = path.startsWith(BaseUrl) ? path.slice(BaseUrl.length) : path;
  return clean.replace(/\/+$/, '') || '/';
}

/**
 * Whether an element is drawn (not hidden by a closed tab or a v-show).
 *
 * Args:
 *   el (Element): the element.
 *
 * Returns:
 *   boolean: true when it takes room on the page.
 */
function drawn(el) {
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

/**
 * The words of an element, without those of its badges (a tab's count).
 *
 * Args:
 *   el (Element): the element.
 *
 * Returns:
 *   string: its own words.
 */
function ownText(el) {
  const copy = el.cloneNode(true);
  copy.querySelectorAll('.badge').forEach((b) => b.remove());
  return copy.textContent.replace(/\s+/g, ' ').trim();
}

/**
 * The width of an element's words, in px.
 *
 * Args:
 *   el (Element): the element.
 *
 * Returns:
 *   number: the width ; 0 without words.
 */
function textWidth(el) {
  const range = document.createRange();
  range.selectNodeContents(el);
  return Math.round(range.getBoundingClientRect().width);
}

/**
 * A column's header word, measured : its own text (not its sort arrow beside it), else what it holds.
 *
 * Args:
 *   th (Element): the header cell.
 *
 * Returns:
 *   number: its width in px.
 */
function headWidth(th) {
  const text = [...th.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim());
  if (!text) return Math.max(0, textWidth(th.querySelector('span, div') || th));
  const range = document.createRange();
  // the word without the spaces around it in the markup
  const start = text.textContent.search(/\S/);
  range.setStart(text, start);
  range.setEnd(text, start + text.textContent.trim().length);
  return Math.round(range.getBoundingClientRect().width);
}

/**
 * The tabs of the page : each its icon, its label, its count (its badge's words).
 *
 * Args:
 *   root (Element): the page's main part.
 *
 * Returns:
 *   Object|null: { items, active } ; null without tabs.
 */
function readTabs(root) {
  const links = [...root.querySelectorAll('.nav-tabs > .nav-item > .nav-link')].filter(drawn);
  if (!links.length) return null;
  const items = links.map((a) => {
    const badge = a.querySelector('.badge');
    const icon = a.querySelector('svg')?.dataset?.icon || 'circle';
    return { icon, label: ownText(a), ...(badge ? { count: badge.textContent.trim() || ' ' } : {}) };
  });
  return {
    items,
    active: Math.max(
      0,
      links.findIndex((a) => a.classList.contains('active')),
    ),
  };
}

/**
 * The fields of a card : each its label (a required one's star apart), its kind (a box, a switch,
 * an editor, a value) and its height, its help lines, and the room it takes down to the next
 * field's label (what lies between, without a label of its own, is room too).
 *
 * Args:
 *   body (Element): the card's body.
 *
 * Returns:
 *   Array: the fields, { label, required, kind, height, help, span, lead (the first's : the room
 *     above it) }.
 */
function readFields(body) {
  const labels = [...body.querySelectorAll('label.form-label')].filter(drawn);
  // where the card's content starts : what lies above the first field (a notice) is room too
  const start = body.getBoundingClientRect().top + parseFloat(getComputedStyle(body).paddingTop || '0');
  // where the card's content ends : the last field's room runs down to it
  const end = body.getBoundingClientRect().bottom - parseFloat(getComputedStyle(body).paddingBottom || '0');
  return labels.map((label, i) => {
    const block = label.parentElement;
    const top = label.getBoundingClientRect().top;
    const next = labels[i + 1];
    const span = Math.round((next ? next.getBoundingClientRect().top : end) - top);
    const content = [...block.children].find((c) => c !== label && !c.classList.contains('form-text') && drawn(c));
    const star = label.querySelector('.text-danger');
    const words = label.cloneNode(true);
    words.querySelectorAll('.text-danger, .badge').forEach((x) => x.remove());
    const editor = block.querySelector('.cm-editor, .ace_editor, textarea');
    const box = block.querySelector('.input-group, .form-control, .form-select');
    // a value shown in a frame of its own (the SSH key's art, its public key) : its text's lines
    const frame = !editor && !box && content ? framedText(content) : null;
    const kind = block.querySelector('.form-switch, .form-check')
      ? 'switch'
      : editor
        ? 'editor'
        : box
          ? 'box'
          : frame
            ? 'framed'
            : 'value';
    const helps = [...block.querySelectorAll(':scope > .form-text, :scope > div > .form-text')].filter(drawn);
    const help = Math.min(
      MOST_HELP,
      helps.reduce((n, h) => n + Math.max(1, Math.round(h.getBoundingClientRect().height / HELP_LINE)), 0),
    );
    return {
      ...(i === 0 && top - start > 1 ? { lead: Math.round(top - start) } : {}),
      label: words.textContent.replace(/\s+/g, ' ').trim(),
      ...(star ? { required: true } : {}),
      kind,
      help,
      span,
      ...(content ? { height: Math.round(content.getBoundingClientRect().height) } : {}),
      ...(frame ? { frame } : {}),
    };
  });
}

// the most lines of a framed value drawn grey (a longer text is cut by its frame anyway)
const MOST_FRAME_LINES = 24;

/**
 * A value in a frame (a bordered block, the SSH key's art in a <pre>) : its padding, its lines'
 * height and each line's width, read from its text as laid out.
 *
 * Args:
 *   content (Element): the field's content, the frame or what holds it.
 *
 * Returns:
 *   Object|null: { pad, line, mono, widths } ; null when not framed or without text.
 */
function framedText(content) {
  const framed = [content, content.firstElementChild].find(
    (e) => e && parseFloat(getComputedStyle(e).borderTopWidth) > 0,
  );
  if (!framed || !framed.textContent.trim()) return null;
  const style = getComputedStyle(framed);
  const box = framed.getBoundingClientRect();
  const left = box.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft);
  const range = document.createRange();
  range.selectNodeContents(framed);
  // its lines : the text's boxes, one per line (by their top), each as far right as it reaches
  const lines = new Map();
  for (const r of range.getClientRects()) {
    if (!r.width) continue;
    const top = Math.round(r.top);
    lines.set(top, Math.max(lines.get(top) || 0, r.right - left));
  }
  const widths = [...lines.keys()]
    .sort((a, b) => a - b)
    .slice(0, MOST_FRAME_LINES)
    .map((k) => Math.round(lines.get(k)));
  if (!widths.length) return null;
  return {
    pad: [Math.round(parseFloat(style.paddingTop)), Math.round(parseFloat(style.paddingLeft))],
    line: Math.round(parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.5),
    mono: /mono|courier|consol/i.test(style.fontFamily),
    widths,
  };
}

/**
 * A card's table : each column its width, its label's and its values' widths, what it shows ; its
 * rows.
 *
 * Args:
 *   table (HTMLTableElement): the table.
 *
 * Returns:
 *   Object: { columns, rows, headless, rowHeights }.
 */
function readTable(table) {
  // its head's cells ; a table without a head (the status checks) : its first row's
  const heads = [...(table.tHead?.rows[0]?.cells || table.tBodies[0]?.rows[0]?.cells || [])];
  const rows = [...(table.tBodies[0]?.rows || [])].filter((r) => r.cells.length === heads.length);
  const columns = heads.map((th, i) => {
    const width = Math.round(th.getBoundingClientRect().width);
    if (th.querySelector('input[type=checkbox]')) return { width, kind: 'check' };
    const cells = rows.map((r) => r.cells[i]);
    // the spacer takes the room the others leave (directives/fitColumns.js)
    if (th.classList.contains('af-fit-spacer')) return { kind: 'spacer' };
    if (!ownText(th)) {
      if (cells.some((c) => c.querySelector('.dropdown, [data-bs-toggle], .af-row-menu')))
        return { width, kind: 'menu' };
      if (cells.every((c) => !c.textContent.trim()))
        return { width, kind: cells.some((c) => c.querySelector('svg')) ? 'icon' : 'empty' };
    }
    const widths = cells.map(textWidth).sort((a, b) => a - b);
    const cell = widths.length ? widths[Math.floor(widths.length / 2)] : 0;
    const pill = cells.some((c) => c.querySelector('.badge'));
    const end = getComputedStyle(th).textAlign === 'right' || th.classList.contains('text-end');
    return {
      width,
      head: headWidth(th),
      cell: Math.min(cell, Math.max(0, width - 29)),
      ...(pill ? { kind: 'pill' } : {}),
      ...(end ? { align: 'end' } : {}),
    };
  });
  // each row's height when one is not the usual 37px (rows of two lines, the status checks')
  const heights = rows.map((r) => Math.round(r.getBoundingClientRect().height));
  // the room around it in its card's body (a table in the body's padding, the status checks')
  const body = table.closest('.card-body')?.getBoundingClientRect();
  const box = table.getBoundingClientRect();
  const inset = body ? [Math.round(box.top - body.top), Math.round(body.bottom - box.bottom)] : [0, 0];
  return {
    columns,
    rows: Math.max(1, rows.length),
    ...(table.tHead ? {} : { headless: true }),
    ...(heights.some((h) => h !== 37) ? { rowHeights: heights } : {}),
    ...(inset.some((x) => x > 0) ? { inset: inset.map((x) => Math.max(0, x)) } : {}),
  };
}

/**
 * The page's shape as it is now : its title's steps, its tabs, its card's fields or table.
 *
 * Returns:
 *   Object|null: { crumbs, tabs, fields | table } ; null for a page without the usual card.
 */
export function readPageShape() {
  const root = document.querySelector('main');
  if (!root) return null;
  const title = root.querySelector('.af-title-line h3[aria-label]');
  const crumbs = title ? title.getAttribute('aria-label').split(' › ') : readFormTitle(root);
  if (!crumbs) return null;
  const buttons = readButtons(root);
  const filters = readFilters(root);
  // whether its title had its info (its "?" : a page's description ; a form's title has none)
  const info = !!root.querySelector('h3 .af-info-btn');
  // a form's page : its own title line and its groups of fields (pages/form.vue)
  const form = readForm(root);
  if (form) return { crumbs, buttons, info, form };
  const body = root.querySelector('.af-page-end > .card-body');
  // a page without its card (a job's) : its title and buttons ; the Summary's open table too
  if (!body) {
    const open = root.querySelector('.af-summary-tables table');
    return { crumbs, buttons, info, ...(open ? { table: readTable(open) } : {}) };
  }
  const tabs = readTabs(root);
  const fields = readFields(body);
  const table = [...body.querySelectorAll('table')].find(drawn);
  const pager = readPager(root);
  return {
    crumbs,
    tabs,
    buttons,
    info,
    ...(filters ? { filters } : {}),
    ...(pager ? { pager } : {}),
    ...(fields.length ? { fields } : table ? { table: readTable(table) } : {}),
  };
}

/**
 * The page's filters on its title line (af-filter-group, the audit log's) : each select's width,
 * as wide as its choices made it. Only a group of selects (the server log's day and search are
 * drawn from its choices, lib/pageSkeleton.js).
 *
 * Args:
 *   root (Element): the page's main part.
 *
 * Returns:
 *   number[]|null: the widths in px ; null without such a group.
 */
function readFilters(root) {
  const group = root.querySelector('.af-title-controls .af-filter-group');
  if (!group || group.querySelector('.af-skeleton, input')) return null;
  const selects = [...group.querySelectorAll('select')].filter(drawn);
  return selects.length ? selects.map((s) => Math.round(s.getBoundingClientRect().width)) : null;
}

/**
 * The pager under the page's card (BsDataTable, AppTablePager) : the rows it said it showed, the
 * page size, each box (Previous, the pages, Next) with its words and arrow.
 *
 * Args:
 *   root (Element): the page's main part.
 *
 * Returns:
 *   Object|null: { count, size (its longest choice), boxes: [{ label, before, after }] } ; null
 *     without a pager.
 */
function readPager(root) {
  const pager = [...root.querySelectorAll('.af-table-pager:not(.af-table-pager-inline)')].find(drawn);
  if (!pager) return null;
  const size = pager.querySelector('.af-page-size');
  return {
    count: pager.querySelector('.af-table-count')?.textContent.trim() || '',
    // the size box is as wide as its longest choice (a select's own width)
    size: [...(size?.options || [])]
      .map((o) => o.textContent.trim())
      .reduce((a, b) => (b.length > a.length ? b : a), ''),
    boxes: [...pager.querySelectorAll('.page-link')].filter(drawn).map((box) => {
      const svg = box.querySelector('svg[data-icon]');
      const icon = svg?.getAttribute('data-icon') || null;
      // an arrow before the words (Previous) or after them (Next) : in the box's left or right half
      const r = box.getBoundingClientRect();
      const before = !!svg && svg.getBoundingClientRect().left < r.left + r.width / 2;
      return {
        label: box.textContent.trim(),
        ...(icon ? (before ? { before: icon } : { after: icon }) : {}),
      };
    }),
  };
}

/**
 * A form's title (pages/form.vue draws its own) : its steps, Forms and the form's name.
 *
 * Args:
 *   root (Element): the page's main part.
 *
 * Returns:
 *   Array|null: the steps ; null on another page.
 */
function readFormTitle(root) {
  const h3 = root.querySelector('.af-page-head h3');
  if (!h3) return null;
  const link = h3.querySelector('.af-crumb-link');
  // the name : the title's own text after the link (its help popover's button has no text)
  const name = [...h3.childNodes]
    .filter((n) => n.nodeType === Node.TEXT_NODE)
    .map((n) => n.textContent)
    .join('')
    .trim();
  return link && name ? [link.textContent.trim(), name] : null;
}

/**
 * The title line's controls, in their order : the search, each button by its icon and label (a
 * menu's caret, a split button's), each switch.
 *
 * Args:
 *   root (Element): the page's main part.
 *
 * Returns:
 *   Array|null: 'search', a width in px (a button without a label), { icon, label, caret, split,
 *     switch } ; null without controls.
 */
function readButtons(root) {
  const box = root.querySelector('.af-title-controls');
  if (!box) return null;
  const items = [];
  const taken = [];
  for (const el of box.querySelectorAll('.af-search, .af-table-search, .btn-group, .btn, .form-check')) {
    if (!drawn(el) || taken.some((x) => x.contains(el))) continue;
    taken.push(el);
    if (el.matches('.af-search, .af-table-search')) {
      items.push('search');
      continue;
    }
    const main = el.matches('.btn-group') ? el.querySelector('.btn:not(.dropdown-toggle-split)') || el : el;
    const icon = main.querySelector('svg[data-icon]')?.getAttribute('data-icon') || null;
    const label = (main.innerText || '').replace(/\s+/g, ' ').trim();
    if (el.matches('.form-check')) items.push({ icon, label, switch: true });
    else if (!label) items.push(Math.round(el.getBoundingClientRect().width));
    else if (el.querySelector('.dropdown-toggle-split')) items.push({ icon, label, split: true });
    else items.push({ icon, label, ...(main.classList.contains('dropdown-toggle') ? { caret: true } : {}) });
  }
  return items.length ? items : null;
}

/**
 * How far a field's choices reach (its radio buttons, its checkbox and their words) : from its
 * left to the right of the last one.
 *
 * Args:
 *   holder (Element): the field's value under its label.
 *   box (DOMRect): its place.
 *
 * Returns:
 *   number: the width in px.
 */
function choicesWidth(holder, box) {
  const ends = [...holder.querySelectorAll('input, label, .btn, .badge, span')]
    .filter(drawn)
    .map((e) => e.getBoundingClientRect().right);
  return ends.length ? Math.max(0, Math.max(...ends) - box.left) : box.width;
}

/**
 * A form's body as it was drawn (pages/form.vue, AppForm) : its toolbar's switches, its groups
 * (cards) of fields, its Submit bar ; each placed from the body's top, in px down and in parts of
 * its width across, so the placeholders take the same places at any width.
 *
 * Args:
 *   root (Element): the page's main part.
 *
 * Returns:
 *   Object|null: { offset (under the title line), height, toolbar: [width], groups: [{ top, height, fields: [{ top, left, label,
 *     box: { top, left, width, height, framed } }] }], submit: { top, height } } ; null on another
 *     page.
 */
function readForm(root) {
  const groups = [...root.querySelectorAll('.af-form-group')].filter(drawn);
  const bar = root.querySelector('.af-form-toolbar');
  if (!groups.length || !bar) return null;
  const area = bar.parentElement.getBoundingClientRect();
  const submit = bar.parentElement.querySelector(':scope > .d-grid');
  // where the body starts under the title line (its margin included)
  const head = root.querySelector('.af-page-head');
  const below = head
    ? head.getBoundingClientRect().bottom + parseFloat(getComputedStyle(head).marginBottom || '0')
    : area.top;
  return {
    offset: Math.max(0, Math.round(area.top - below)),
    height: Math.round(area.height),
    // the switches at its left (verbose ...) : each its width
    toolbar: [...bar.querySelectorAll('.form-check')]
      .filter(drawn)
      .map((e) => Math.round(e.getBoundingClientRect().width)),
    groups: groups.map((g) => {
      const outer = g.getBoundingClientRect();
      // the fields placed inside its border, as the placeholders are
      const card = { top: outer.top + g.clientTop, left: outer.left + g.clientLeft };
      // across : in parts of the card's inner width (the placeholders' containing block)
      const part = (w) => Math.round((w / (g.clientWidth || 1)) * 10000) / 100;
      return {
        top: Math.round(outer.top - area.top),
        height: Math.round(outer.height),
        fields: [...g.querySelectorAll('label.fw-bold')].filter(drawn).map((label) => {
          const r = label.getBoundingClientRect();
          // the field's value under its label : its input (a box) or its choices
          const holder = label.closest('.mt-3')?.querySelector(':scope > .mb-3') || null;
          const box = holder && drawn(holder) ? holder.getBoundingClientRect() : null;
          const framed = !!holder?.querySelector(
            'input.form-control, select, textarea, .form-select, .multiselect, .cm-editor',
          );
          return {
            top: Math.round(r.top - card.top),
            left: part(r.left - card.left),
            label: Math.min(textWidth(label), Math.round(r.width)),
            ...(box
              ? {
                  box: {
                    top: Math.round(box.top - card.top),
                    left: part(box.left - card.left),
                    width: part(framed ? box.width : Math.min(box.width, choicesWidth(holder, box))),
                    height: Math.round(box.height),
                    framed,
                  },
                }
              : {}),
          };
        }),
      };
    }),
    ...(submit && drawn(submit)
      ? {
          submit: {
            top: Math.round(submit.getBoundingClientRect().top - area.top),
            height: Math.round(submit.getBoundingClientRect().height),
          },
        }
      : {}),
  };
}

/**
 * Keeps the page's shape for its address : called as the page unloads.
 *
 * Args:
 *   path (string): the page's address.
 */
export function keepPageShape(path) {
  // a page still loading (its placeholders on it) : the shape it had before is kept
  if (document.querySelector('main .af-skeleton')) return;
  let shape = null;
  try {
    shape = readPageShape();
  } catch {
    // a page in an odd state : nothing kept, the usual placeholders next time
  }
  if (!shape) return;
  const shapes = remembered('pageShapes');
  const key = shapeKey(path);
  const others = { ...(shapes.value || {}) };
  delete others[key];
  shapes.value = { ...others, [key]: shape };
}

/**
 * The shape a page had when it was last left.
 *
 * Args:
 *   path (string): the page's address.
 *
 * Returns:
 *   Object|null: its shape ; null when not kept.
 */
export function pageShape(path) {
  return remembered('pageShapes').value?.[shapeKey(path)] || null;
}

/** Keeps each page's shape as the tab unloads it (a reload, a close) : started once, by main.js. */
export function watchPageShapes() {
  window.addEventListener('pagehide', () => keepPageShape(window.location.pathname));
}

export default { shapeKey, readPageShape, keepPageShape, pageShape, watchPageShapes };
