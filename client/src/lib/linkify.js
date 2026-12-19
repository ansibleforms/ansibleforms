/******************************************************************/
/*                                                                */
/*  AnsibleForms links in one-line texts                          */
/*                                                                */
/*  A form author's one-line texts (a field's help line, a form's */
/*  description) are plain text, not markdown : this turns the    */
/*  links in them into links and leaves everything else as text : */
/*  a bare url, [label](url), and an HTML <a href> link, which is */
/*  made again from its address and its text alone.              */
/*  The whole text is escaped first, so any HTML in it (or in a   */
/*  $(field) value filled into it) stays text ; only http, https  */
/*  and mailto links are made ; every link opens in a new tab, so */
/*  the form being filled in is never lost (as #480 did for html  */
/*  fields) ; and the result still goes through the app's single  */
/*  HTML policy (HtmlSanitizer).                                  */
/*                                                                */
/******************************************************************/

import { sanitize } from '@/lib/HtmlSanitizer';

// the schemes a link may have : anything else (javascript:, data:, ftp:, file:) stays text
const SAFE_SCHEME = /^(https?:\/\/|mailto:)/i;

// one pattern for the three kinds of link, tried left to right :
//   <a ...>label</a> : an HTML link, closed ; its attributes read by HREF_RE, its label taken as
//                      text (a tag inside it stays text)
//   [label](url)     : a markdown-style link, its url http(s) or mailto, balanced parentheses
//                      kept inside it (a Wikipedia page's "Foo_(bar)")
//   a bare url       : http:// or https:// up to the next space, quote or angle bracket; not the
//                      value of an attribute (an <a href="…"> left unclosed stays text)
const LINK_RE =
  /<a\s([^<>]*)>([\s\S]*?)<\/a\s*>|\[([^\]\n]+)\]\(((?:https?:\/\/|mailto:)[^\s()]*(?:\([^\s()]*\)[^\s()]*)*)\)|(?<!=\s*["']?)(https?:\/\/[^\s<>"']+)/gi;

// an HTML link's address among its attributes, in any order : double, single or no quotes
const HREF_RE = /(?:^|\s)href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i;

// what a bare url may not end with : the punctuation of the sentence around it
const TRAILING = /[.,;:!?'"*]+$/;

/**
 * Escapes a text for HTML : the five characters that could open a tag or an attribute.
 *
 * Args:
 *   text (string): the text.
 *
 * Returns:
 *   string: the text, safe between tags and inside a quoted attribute.
 */
export function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Splits a bare url from the sentence's punctuation after it : a final period or comma, and
 * a closing parenthesis the url did not open ("(see https://x.example/a)").
 *
 * Args:
 *   url (string): the url as matched, up to the next space.
 *
 * Returns:
 *   [string, string]: the url, and what follows it that is text again.
 */
export function trimUrl(url) {
  let link = url;
  let rest = '';
  for (;;) {
    const punct = link.match(TRAILING);
    if (punct) {
      rest = punct[0] + rest;
      link = link.slice(0, -punct[0].length);
      continue;
    }
    // a closing parenthesis more than the url opened belongs to the sentence
    if (link.endsWith(')') && (link.match(/\)/g) || []).length > (link.match(/\(/g) || []).length) {
      rest = ')' + rest;
      link = link.slice(0, -1);
      continue;
    }
    return [link, rest];
  }
}

/**
 * An HTML link's address : its href, whatever the order of its attributes and their quotes,
 * with the &amp; of a query read back as &.
 *
 * Args:
 *   attributes (string): what stands between "<a " and ">".
 *
 * Returns:
 *   string: the address, '' without an href.
 */
export function hrefOf(attributes) {
  const m = String(attributes || '').match(HREF_RE);
  if (!m) return '';
  return (m[1] ?? m[2] ?? m[3] ?? '').trim().replace(/&amp;/gi, '&');
}

/**
 * Whether a url may become a link : http, https or mailto only.
 *
 * Args:
 *   url (string): the url.
 *
 * Returns:
 *   boolean: true for a safe scheme.
 */
export function isSafeUrl(url) {
  return SAFE_SCHEME.test(String(url || ''));
}

/**
 * One link's HTML : an anchor opening in a new tab, or, inside something that is a link
 * already (a form's tile), a span standing for one (an anchor may not hold another),
 * opened by openInlineLink.
 *
 * Args:
 *   url (string): the url, its scheme checked.
 *   label (string): the text shown.
 *   inline (boolean): a span instead of an anchor.
 *
 * Returns:
 *   string: the escaped HTML.
 */
function linkHtml(url, label, inline) {
  const href = escapeHtml(url);
  const text = escapeHtml(label);
  if (inline) return `<span class="af-inline-link" role="link" tabindex="0" data-href="${href}">${text}</span>`;
  return `<a href="${href}" target="_blank" rel="noopener noreferrer">${text}</a>`;
}

/**
 * Turns the links of a one-line text into links : bare http(s) urls and [label](url), the
 * rest of the text escaped. Anything that is not a link stays text, HTML included.
 *
 * Args:
 *   text (string): the text ; null or undefined is empty, anything else is stringified.
 *   options (object): { inline } : spans standing for links, for a text inside a link.
 *
 * Returns:
 *   string: sanitized HTML, ready for v-html.
 */
export function linkify(text, { inline = false } = {}) {
  const source = String(text ?? '');
  let html = '';
  let last = 0;
  for (const m of source.matchAll(LINK_RE)) {
    html += escapeHtml(source.slice(last, m.index));
    if (m[1] !== undefined) {
      // <a href>label</a> : made again from its address and its text, nothing else of it kept ;
      // an address that is not safe leaves the whole tag as text
      const href = hrefOf(m[1]);
      html += isSafeUrl(href) ? linkHtml(href, m[2], inline) : escapeHtml(m[0]);
    } else if (m[3] !== undefined) {
      // [label](url) : its pattern only takes a safe scheme
      html += linkHtml(m[4], m[3], inline);
    } else {
      const [url, rest] = trimUrl(m[5]);
      html +=
        (isSafeUrl(url) && url.length > url.indexOf('//') + 2 ? linkHtml(url, url, inline) : escapeHtml(url)) +
        escapeHtml(rest);
    }
    last = m.index + m[0].length;
  }
  html += escapeHtml(source.slice(last));
  return sanitize(html);
}

/**
 * Whether a text has a link in it, so that plain text is still rendered as text : an HTML
 * link whose address is not safe does not count.
 *
 * Args:
 *   text (string): the text.
 *
 * Returns:
 *   boolean: true when linkify would make a link.
 */
export function hasLink(text) {
  for (const m of String(text ?? '').matchAll(LINK_RE)) {
    if (m[1] === undefined || isSafeUrl(hrefOf(m[1]))) return true;
  }
  return false;
}

/**
 * Opens a span standing for a link (linkify's inline mode), on a click or Enter : in a new tab,
 * without the click reaching the link around it (the form's tile). Any other click is left alone.
 *
 * Args:
 *   event (Event): the click or keydown.
 *   open (function): window.open, or the tests' stand-in.
 *
 * Returns:
 *   boolean: true when a link was opened.
 */
export function openInlineLink(event, open = (...a) => window.open(...a)) {
  const el = event?.target?.closest?.('.af-inline-link');
  if (!el) return false;
  if (event.type === 'keydown' && event.key !== 'Enter') return false;
  event.preventDefault();
  event.stopPropagation();
  const href = el.getAttribute('data-href');
  if (!isSafeUrl(href)) return false;
  open(href, '_blank', 'noopener,noreferrer');
  return true;
}

export default { linkify, hasLink, escapeHtml, trimUrl, hrefOf, isSafeUrl, openInlineLink };
