const ALLOWED_TAGS = new Set([
  'a',
  'b',
  'blockquote',
  'br',
  'div',
  'em',
  'h1',
  'h2',
  'h3',
  'h4',
  'hr',
  'i',
  'li',
  'ol',
  'p',
  's',
  'span',
  'strike',
  'strong',
  'table',
  'tbody',
  'td',
  'th',
  'thead',
  'tr',
  'u',
  'ul',
]);

const DROP_WITH_CONTENT_TAGS = new Set([
  'script',
  'style',
  'iframe',
  'object',
  'embed',
  'svg',
  'math',
  'template',
  'noscript',
]);

const ALLOWED_ATTRS = new Set([
  'href',
  'title',
  'target',
  'rel',
  'colspan',
  'rowspan',
  'align',
  'style',
]);

const SAFE_STYLE_PROPS = new Set([
  'color',
  'background-color',
  'font-weight',
  'font-style',
  'font-size',
  'font-family',
  'text-align',
  'text-decoration',
  'line-height',
]);

function isSafeHref(raw: string): boolean {
  const cleaned = raw.trim().toLowerCase();
  if (!cleaned) return false;
  if (cleaned.startsWith('#') || cleaned.startsWith('/')) return true;
  if (
    cleaned.startsWith('http://') ||
    cleaned.startsWith('https://') ||
    cleaned.startsWith('mailto:')
  ) {
    return true;
  }
  return false;
}

function sanitizeStyleAttribute(rawStyle: string): string {
  const safeParts: string[] = [];
  for (const decl of rawStyle.split(';')) {
    const idx = decl.indexOf(':');
    if (idx === -1) continue;
    const prop = decl.slice(0, idx).trim().toLowerCase();
    const val = decl.slice(idx + 1).trim();
    if (!SAFE_STYLE_PROPS.has(prop)) continue;
    if (/url\s*\(|expression\s*\(|javascript:|behavior:/i.test(val)) continue;
    if (!val) continue;
    safeParts.push(`${prop}: ${val}`);
  }
  return safeParts.join('; ');
}

/**
 * Sanitizes rich-text email HTML using a strict tag/attribute/protocol allowlist
 * so pasted or loaded template HTML cannot execute scripts or event handlers.
 */
export function sanitizeEmailHtml(html: string): string {
  if (!html) return '';
  if (typeof DOMParser === 'undefined') {
    return html
      .replace(/<(script|style|iframe|object|embed|svg|math)[\s\S]*?<\/\1>/gi, '')
      .replace(/\s+on[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
      .replace(/(href|src)\s*=\s*("|\')?\s*(javascript|vbscript|data):[^"'\s>]*\2?/gi, '$1=""');
  }

  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');

  const sanitizeNode = (node: Node): void => {
    const children = Array.from(node.childNodes);
    for (const child of children) {
      if (child.nodeType === Node.COMMENT_NODE) {
        child.remove();
        continue;
      }
      if (child.nodeType !== Node.ELEMENT_NODE) {
        continue;
      }
      const el = child as Element;
      const tag = el.tagName.toLowerCase();

      if (DROP_WITH_CONTENT_TAGS.has(tag)) {
        el.remove();
        continue;
      }

      sanitizeNode(el);

      if (!ALLOWED_TAGS.has(tag)) {
        const parent = el.parentNode;
        if (parent) {
          while (el.firstChild) {
            parent.insertBefore(el.firstChild, el);
          }
          el.remove();
        }
        continue;
      }

      for (const attr of Array.from(el.attributes)) {
        const attrName = attr.name.toLowerCase();
        if (attrName.startsWith('on') || !ALLOWED_ATTRS.has(attrName)) {
          el.removeAttribute(attr.name);
          continue;
        }
        if (attrName === 'href') {
          if (!isSafeHref(attr.value)) {
            el.removeAttribute(attr.name);
          }
        } else if (attrName === 'target') {
          if (attr.value !== '_blank' && attr.value !== '_self') {
            el.removeAttribute(attr.name);
          } else if (attr.value === '_blank') {
            el.setAttribute('rel', 'noopener noreferrer');
          }
        } else if (attrName === 'style') {
          const safeStyle = sanitizeStyleAttribute(attr.value);
          if (safeStyle) el.setAttribute('style', safeStyle);
          else el.removeAttribute('style');
        }
      }
    }
  };

  sanitizeNode(doc.body);
  return doc.body.innerHTML;
}

/**
 * Extracts plain text from HTML without attaching untrusted HTML to the live DOM.
 */
export function stripHtmlToTextSafe(html: string): string {
  if (!html) return '';
  if (typeof DOMParser === 'undefined') {
    return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  }
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return (doc.body.textContent || '').replace(/\s+/g, ' ').trim();
}
