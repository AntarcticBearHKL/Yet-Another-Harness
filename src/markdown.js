'use strict';

// Markdown renderer for ticket reports. It supports GFM plus the common
// extensions used in long-form project documents. Raw HTML is sanitized.
(function () {
  if (window.YahMarkdown) return;

  const ALLOWED_HTML = new Set([
    'a',
    'abbr',
    'b',
    'blockquote',
    'br',
    'caption',
    'code',
    'col',
    'colgroup',
    'dd',
    'del',
    'details',
    'dfn',
    'div',
    'dl',
    'dt',
    'em',
    'figcaption',
    'figure',
    'h1',
    'h2',
    'h3',
    'h4',
    'h5',
    'h6',
    'hr',
    'i',
    'img',
    'ins',
    'kbd',
    'li',
    'mark',
    'ol',
    'p',
    'pre',
    'q',
    's',
    'samp',
    'section',
    'small',
    'span',
    'strong',
    'sub',
    'summary',
    'sup',
    'table',
    'tbody',
    'td',
    'tfoot',
    'th',
    'thead',
    'tr',
    'u',
    'ul',
    'var',
  ]);
  const DROP_HTML = new Set([
    'script',
    'style',
    'iframe',
    'object',
    'embed',
    'form',
    'input',
    'button',
    'textarea',
    'select',
    'option',
    'link',
    'meta',
    'base',
    'svg',
    'math',
  ]);
  const CALLOUT_LABELS = {
    note: '说明',
    info: '信息',
    tip: '提示',
    important: '重要',
    warning: '警告',
    caution: '注意',
    danger: '危险',
    success: '成功',
  };
  const CALLOUT_TONES = {
    note: 'note',
    info: 'info',
    tip: 'tip',
    important: 'important',
    warning: 'warning',
    caution: 'caution',
    danger: 'danger',
    success: 'success',
  };
  const KIND_LABELS = {
    submit: '提交',
    progress: '进展',
    complete: '完成',
    question: '提问',
    answer: '回答',
    task: '任务',
    result: '结果',
    accept: '验收',
    check: '检查',
    blocked: '阻塞',
    error: '错误',
    retry: '重试',
    report: '报告',
  };
  const KIND_TONES = {
    complete: 'success',
    accept: 'success',
    question: 'warning',
    blocked: 'error',
    error: 'error',
    answer: 'info',
    check: 'info',
  };
  const STATUS_LABELS = {
    draft: '未开始',
    analyzing: '分析中',
    in_progress: '执行中',
    review: '待验收',
    blocked: '阻塞',
    done: '已完成',
    cancelled: '已取消',
  };

  let uid = 0;
  function nextId(prefix) {
    uid += 1;
    return `${prefix}-${uid}`;
  }

  function el(tag, className = '', text = '') {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function decodeEntities(value) {
    const raw = String(value ?? '');
    if (!raw.includes('&')) return raw;
    const area = document.createElement('textarea');
    area.innerHTML = raw;
    return area.value;
  }

  function safeUrl(value, image = false) {
    const raw = String(value || '').trim();
    if (!raw) return '';
    if (/^javascript:/i.test(raw)) return '';
    if (/^data:image\/(png|jpe?g|gif|webp|avif|svg\+xml);/i.test(raw)) {
      return image ? raw : '';
    }
    if (/^data:/i.test(raw)) return '';
    if (/^(https?:|mailto:|#|\/|\.{0,2}\/)/i.test(raw)) return raw;
    return '';
  }

  function sanitizeFragment(html) {
    const template = document.createElement('template');
    template.innerHTML = String(html ?? '');
    const walk = (parent) => {
      for (const node of [...parent.childNodes]) {
        if (node.nodeType === Node.TEXT_NODE) continue;
        if (node.nodeType !== Node.ELEMENT_NODE) {
          node.remove();
          continue;
        }
        const tag = node.tagName.toLowerCase();
        if (DROP_HTML.has(tag)) {
          node.remove();
          continue;
        }
        if (!ALLOWED_HTML.has(tag)) {
          const text = document.createTextNode(node.textContent || '');
          node.replaceWith(text);
          continue;
        }
        for (const attribute of [...node.attributes]) {
          const name = attribute.name.toLowerCase();
          if (name.startsWith('on') || name === 'style' || name === 'srcdoc') {
            node.removeAttribute(attribute.name);
            continue;
          }
          if (name === 'href' || name === 'src' || name === 'poster') {
            const safe = safeUrl(
              attribute.value,
              name === 'src' || name === 'poster'
            );
            if (!safe) node.removeAttribute(attribute.name);
            else node.setAttribute(attribute.name, safe);
            continue;
          }
          if (!['title', 'alt', 'width', 'height', 'colspan', 'rowspan', 'open'].includes(name)) {
            node.removeAttribute(attribute.name);
          }
        }
        if (tag === 'a') {
          node.setAttribute('target', '_blank');
          node.setAttribute('rel', 'noreferrer');
        }
        if (tag === 'img') {
          node.setAttribute('loading', 'lazy');
          node.classList.add('md-image');
        }
        walk(node);
      }
    };
    walk(template.content);
    return template.content;
  }

  function collectDefinitions(lines) {
    const refs = new Map();
    const footnotes = new Map();
    const out = [];
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      const footnote = line.match(/^ {0,3}\[\^([^\]]+)\]:\s*(.*)$/);
      if (footnote) {
        const id = footnote[1].trim();
        const body = [footnote[2]];
        let cursor = index + 1;
        while (
          cursor < lines.length &&
          (lines[cursor].startsWith('    ') || lines[cursor].startsWith('\t'))
        ) {
          body.push(lines[cursor].replace(/^( {4}|\t)/, ''));
          cursor += 1;
        }
        footnotes.set(id, body.join('\n'));
        index = cursor - 1;
        continue;
      }
      const ref = line.match(
        /^ {0,3}\[([^\]]+)\]:\s*(\S+)(?:\s+["'(](.*?)["')])?\s*$/
      );
      if (ref) {
        refs.set(ref[1].trim().toLowerCase(), {
          href: ref[2],
          title: ref[3] || '',
        });
        continue;
      }
      out.push(line);
    }
    return { lines: out, refs, footnotes };
  }

  function splitFrontmatter(lines) {
    if (lines[0]?.trim() !== '---') return { lines, meta: null };
    let end = -1;
    for (let index = 1; index < Math.min(lines.length, 200); index += 1) {
      if (lines[index].trim() === '---') {
        end = index;
        break;
      }
    }
    if (end < 0) return { lines, meta: null };
    const meta = [];
    for (const line of lines.slice(1, end)) {
      if (!line.trim()) continue;
      const match = line.match(/^([^:]+):\s*(.*)$/);
      meta.push(match ? [match[1].trim(), match[2].trim()] : ['内容', line.trim()]);
    }
    return { lines: lines.slice(end + 1), meta };
  }

  function isBlank(line) {
    return !String(line || '').trim();
  }

  function isHr(line) {
    return /^ {0,3}((\*\s*){3,}|(-\s*){3,}|(_\s*){3,})$/.test(line);
  }

  function isTableStart(lines, index) {
    if (index + 1 >= lines.length) return false;
    if (!lines[index].includes('|')) return false;
    return /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(
      lines[index + 1]
    );
  }

  function matchList(line) {
    const match = String(line || '').match(
      /^(\s*)([-+*]|\d{1,9}[.)])\s+(.*)$/
    );
    if (!match) return null;
    return {
      indent: match[1].length,
      ordered: /^\d/.test(match[2]),
      start: /^\d/.test(match[2]) ? Number(match[2]) || 1 : 1,
      content: match[3],
    };
  }

  function isBlockStart(lines, index) {
    const line = lines[index];
    if (!line || !line.trim()) return true;
    if (/^ {0,3}(`{3,}|~{3,})/.test(line)) return true;
    if (/^ {0,3}#{1,6}\s+/.test(line)) return true;
    if (/^ {0,3}:::\s*[\w-]+/.test(line)) return true;
    if (/^ {0,3}>\s?/.test(line)) return true;
    if (isHr(line)) return true;
    if (matchList(line)) return true;
    if (/^\s*\$\$/.test(line)) return true;
    if (/^\s*<([a-zA-Z][\w-]*)(?:\s[^>]*)?>/.test(line)) return true;
    if (isTableStart(lines, index)) return true;
    if (
      index + 1 < lines.length &&
      /^ {0,3}(=+|-+)\s*$/.test(lines[index + 1]) &&
      line.trim()
    ) {
      return true;
    }
    return false;
  }

  function pushLiteral(out, value) {
    const raw = String(value ?? '');
    if (!raw) return;
    const rows = raw.split('\n');
    rows.forEach((row, index) => {
      if (index > 0) out.push(el('br'));
      if (row) out.push(document.createTextNode(decodeEntities(row)));
    });
  }

  function parseInline(source, state, tokenStore) {
    const stash = tokenStore || [];
    const put = (node) => {
      const key = `\u0000${stash.length}\u0001`;
      stash.push(node);
      return key;
    };
    let text = String(source ?? '');
    text = text.replace(/\\([\\`*{}\[\]()#+\-.!_>~|$])/g, (match, char) =>
      put(document.createTextNode(char))
    );
    text = text.replace(/(`+)([\s\S]*?)\1/g, (match, ticks, body) =>
      put(el('code', 'md-code-inline', body.replace(/^\n|\n$/g, '')))
    );
    text = text.replace(
      /<([a-zA-Z][\w-]*)(?:\s[^>]*)?>[\s\S]*?<\/\1>/g,
      (match) => {
        const fragment = sanitizeFragment(match);
        const wrap = el('span', 'md-html');
        wrap.append(fragment);
        return put(wrap);
      }
    );
    text = text.replace(/<([a-zA-Z][\w-]*)(?:\s[^>]*)?\/?>/g, (match) => {
      if (/^<https?:/i.test(match) || /^<mailto:/i.test(match)) return match;
      const fragment = sanitizeFragment(match);
      const wrap = el('span', 'md-html');
      wrap.append(fragment);
      return put(wrap);
    });

    const out = [];
    const pushText = (value) => {
      const parts = String(value ?? '').split(/\u0000(\d+)\u0001/);
      for (let index = 0; index < parts.length; index += 1) {
        const part = parts[index];
        if (index % 2 === 1) {
          const node = stash[Number(part)];
          if (node) out.push(node);
        } else if (part) {
          pushLiteral(out, part);
        }
      }
    };
    const pattern =
      /(!\[[^\]]*\]\([^)]*\)|\[[^\]]*\]\([^)]*\)|!\[[^\]]*\]\[[^\]]*\]|\[[^\]]*\]\[[^\]]*\]|\[\^[^\]]+\]|<https?:\/\/[^>\s]+>|<mailto:[^>\s]+>|https?:\/\/[^\s<>()]+|\*\*\*[^*\n]+\*\*\*|___[^_\n]+___|\*\*[^*\n]+\*\*|__[^_\n]+__|\*[^*\n]+\*|_[^_\n]+_|~~[^~\n]+~~|==[^=\n]+==|\^[^\^\n]+\^|~[^~\n]+~|\$[^$\n]+\$)/g;
    let last = 0;
    let match;
    while ((match = pattern.exec(text))) {
      if (match.index > last) pushText(text.slice(last, match.index));
      const token = match[0];
      if (token.startsWith('![') && token.includes('](')) {
        const image = parseImageToken(token, state, stash, put);
        if (image) out.push(image);
        else pushText(token);
      } else if (token.startsWith('[') && token.includes('](')) {
        const link = parseLinkToken(token, state, stash, put);
        if (link) out.push(link);
        else pushText(token);
      } else if (token.startsWith('[') && token.includes('][')) {
        const link = parseReferenceToken(token, state, stash, put);
        if (link) out.push(link);
        else pushText(token);
      } else if (token.startsWith('![') && token.includes('][')) {
        const match = token.match(/^!\[([^\]]*)\]\[([^\]]*)\]$/);
        const id = match ? (match[2] || match[1]).trim().toLowerCase() : '';
        const ref = id ? state.refs.get(id) : null;
        const src = ref ? safeUrl(ref.href, true) : '';
        if (src) {
          const image = el('img', 'md-image');
          image.src = src;
          image.alt = match[1] || '';
          image.title = ref.title || '';
          image.loading = 'lazy';
          out.push(image);
        } else {
          pushText(token);
        }
      } else if (token.startsWith('[^')) {
        const id = token.slice(2, -1).trim();
        const footnote = state.footnotes.get(id);
        if (footnote) {
          if (!state.usedFootnotes.includes(id)) state.usedFootnotes.push(id);
          const sup = el('sup', 'md-footnote-ref');
          const link = el('a', '', `[${id}]`);
          link.href = `#fn-${id}`;
          sup.append(link);
          out.push(sup);
        } else {
          pushText(token);
        }
      } else if (token.startsWith('<http') || token.startsWith('<mailto:')) {
        const url = token.slice(1, -1);
        out.push(linkNode(url, url));
      } else if (/^https?:\/\//.test(token)) {
        const clean = token.replace(/[.,;:!?]+$/, '');
        out.push(linkNode(clean, clean));
        if (clean.length < token.length) pushText(token.slice(clean.length));
      } else if (token.startsWith('**') || token.startsWith('__')) {
        const strong = el('strong');
        strong.append(...parseInline(token.slice(2, -2), state, stash));
        out.push(strong);
      } else if (token.startsWith('***') || token.startsWith('___')) {
        const strong = el('strong');
        const em = el('em');
        em.append(...parseInline(token.slice(3, -3), state, stash));
        strong.append(em);
        out.push(strong);
      } else if (token.startsWith('*') || token.startsWith('_')) {
        const em = el('em');
        em.append(...parseInline(token.slice(1, -1), state, stash));
        out.push(em);
      } else if (token.startsWith('~~')) {
        const del = el('del');
        del.append(...parseInline(token.slice(2, -2), state, stash));
        out.push(del);
      } else if (token.startsWith('==')) {
        const mark = el('mark', 'md-mark');
        mark.append(...parseInline(token.slice(2, -2), state, stash));
        out.push(mark);
      } else if (token.startsWith('^')) {
        const sup = el('sup');
        sup.append(...parseInline(token.slice(1, -1), state, stash));
        out.push(sup);
      } else if (token.startsWith('~')) {
        const sub = el('sub');
        sub.append(...parseInline(token.slice(1, -1), state, stash));
        out.push(sub);
      } else if (token.startsWith('$')) {
        out.push(el('span', 'md-math', token.slice(1, -1)));
      } else {
        pushText(token);
      }
      last = match.index + token.length;
    }
    if (last < text.length) pushText(text.slice(last));
    return out;
  }

  function linkNode(href, label, title = '') {
    const safe = safeUrl(href);
    if (!safe) return document.createTextNode(label);
    const link = el('a', 'md-link');
    link.href = safe;
    link.target = '_blank';
    link.rel = 'noreferrer';
    if (title) link.title = title;
    link.append(document.createTextNode(label));
    return link;
  }

  function parseDestination(raw) {
    const value = String(raw || '').trim();
    const match = value.match(/^(\S+)(?:\s+["'](.*?)["'])?$/);
    if (!match) return { href: value, title: '' };
    return { href: match[1], title: match[2] || '' };
  }

  function parseImageToken(token, state, stash, put) {
    const match = token.match(/^!\[([^\]]*)\]\(([^)]*)\)$/);
    if (!match) return null;
    const dest = parseDestination(match[2]);
    const src = safeUrl(dest.href, true);
    if (!src) return document.createTextNode(match[1] || dest.href);
    const image = el('img', 'md-image');
    image.src = src;
    image.alt = match[1] || '';
    image.loading = 'lazy';
    if (dest.title) image.title = dest.title;
    return image;
  }

  function parseLinkToken(token, state, stash, put) {
    const match = token.match(/^\[([^\]]*)\]\(([^)]*)\)$/);
    if (!match) return null;
    const dest = parseDestination(match[2]);
    const href = safeUrl(dest.href);
    if (!href) return document.createTextNode(match[1]);
    const link = el('a', 'md-link');
    link.href = href;
    link.target = '_blank';
    link.rel = 'noreferrer';
    if (dest.title) link.title = dest.title;
    link.append(...parseInline(match[1], state, stash));
    return link;
  }

  function parseReferenceToken(token, state, stash, put) {
    const match = token.match(/^\[([^\]]*)\]\[([^\]]*)\]$/);
    if (!match) return document.createTextNode(token);
    const id = (match[2] || match[1]).trim().toLowerCase();
    const ref = state.refs.get(id);
    if (!ref) return document.createTextNode(match[1]);
    const href = safeUrl(ref.href);
    if (!href) return document.createTextNode(match[1]);
    const link = el('a', 'md-link');
    link.href = href;
    link.target = '_blank';
    link.rel = 'noreferrer';
    if (ref.title) link.title = ref.title;
    link.append(...parseInline(match[1], state, stash));
    return link;
  }

  function renderCallout(type, title, bodyLines, state) {
    const tone = CALLOUT_TONES[type] || 'note';
    const section = el('section', `md-callout md-callout-${tone}`);
    const head = el('div', 'md-callout-title', title || CALLOUT_LABELS[type] || type);
    section.append(head);
    const body = el('div', 'md-callout-body');
    body.append(parseBlocks(bodyLines, state));
    section.append(body);
    return section;
  }

  function renderCode(language, bodyLines) {
    const source = bodyLines.join('\n');
    const lang = String(language || '').trim().toLowerCase();
    if (lang === 'mermaid') {
      const wrap = el('div', 'md-mermaid');
      wrap.append(el('div', 'md-mermaid-label', 'Mermaid'));
      const pre = el('pre', 'md-pre');
      pre.append(el('code', 'md-code language-mermaid', source));
      wrap.append(pre);
      return wrap;
    }
    if (lang === 'math' || lang === 'katex' || lang === 'tex') {
      const wrap = el('div', 'md-math-block');
      wrap.textContent = source;
      return wrap;
    }
    const wrap = el('div', 'md-code-block');
    const head = el('div', 'md-code-head');
    head.append(el('span', 'md-code-lang', language || 'code'));
    const copy = el('button', 'md-copy', '复制');
    copy.type = 'button';
    copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(source);
        copy.textContent = '已复制';
        setTimeout(() => {
          copy.textContent = '复制';
        }, 1200);
      } catch {
        copy.textContent = '复制失败';
      }
    });
    head.append(copy);
    const pre = el('pre', 'md-pre');
    const code = el('code', 'md-code', source);
    if (language) code.classList.add(`language-${lang}`);
    pre.append(code);
    wrap.append(head, pre);
    return wrap;
  }

  function collectContainer(lines, start) {
    const first = lines[start].match(
      /^ {0,3}:::\s*([A-Za-z][\w-]*)(?:\s+(.*))?\s*$/
    );
    const body = [];
    let depth = 0;
    let index = start + 1;
    for (; index < lines.length; index += 1) {
      const line = lines[index];
      if (/^ {0,3}:::\s*[A-Za-z][\w-]*(?:\s+.*)?$/.test(line)) {
        depth += 1;
        body.push(line);
        continue;
      }
      if (/^ {0,3}:::\s*$/.test(line)) {
        if (depth === 0) {
          index += 1;
          break;
        }
        depth -= 1;
        body.push(line);
        continue;
      }
      body.push(line);
    }
    return { type: first[1].toLowerCase(), title: first[2] || '', body, next: index };
  }

  function parseBlocks(lines, state) {
    const fragment = document.createDocumentFragment();
    let index = 0;
    while (index < lines.length) {
      const line = lines[index];
      if (isBlank(line)) {
        index += 1;
        continue;
      }

      const container = line.match(
        /^ {0,3}:::\s*([A-Za-z][\w-]*)(?:\s+(.*))?\s*$/
      );
      if (container) {
        const collected = collectContainer(lines, index);
        if (collected.type === 'details') {
          const details = document.createElement('details');
          details.className = 'md-details';
          details.open = true;
          details.append(el('summary', 'md-details-summary', collected.title || '详情'));
          const body = el('div', 'md-details-body');
          body.append(parseBlocks(collected.body, state));
          details.append(body);
          fragment.append(details);
        } else if (collected.type === 'toc') {
          fragment.append(renderToc(state));
        } else {
          fragment.append(
            renderCallout(collected.type, collected.title, collected.body, state)
          );
        }
        index = collected.next;
        continue;
      }

      const fence = line.match(/^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)(.*)$/);
      if (fence) {
        const marker = fence[1][0];
        const body = [];
        let cursor = index + 1;
        while (cursor < lines.length) {
          const close = lines[cursor].match(/^ {0,3}(`{3,}|~{3,})\s*$/);
          if (close && close[1][0] === marker) {
            cursor += 1;
            break;
          }
          body.push(lines[cursor]);
          cursor += 1;
        }
        fragment.append(renderCode(fence[2], body));
        index = cursor;
        continue;
      }

      if (/^\s*\$\$/.test(line)) {
        const first = line.replace(/^\s*\$\$\s*/, '');
        const body = [];
        let cursor = index + 1;
        if (first.includes('$$')) {
          body.push(first.replace(/\$\$.*$/, ''));
          fragment.append(mathBlock(body.join('\n')));
          index += 1;
          continue;
        }
        if (first) body.push(first);
        while (cursor < lines.length) {
          if (lines[cursor].includes('$$')) {
            body.push(lines[cursor].replace(/\$\$.*$/, ''));
            cursor += 1;
            break;
          }
          body.push(lines[cursor]);
          cursor += 1;
        }
        fragment.append(mathBlock(body.join('\n')));
        index = cursor;
        continue;
      }

      const heading = line.match(/^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/);
      if (heading) {
        const level = heading[1].length;
        const node = el(`h${level}`, `md-heading md-h${level}`);
        node.id = nextId('md-heading');
        state.headings.push({ level, text: heading[2], id: node.id });
        node.append(...parseInline(heading[2], state));
        fragment.append(node);
        index += 1;
        continue;
      }

      if (
        index + 1 < lines.length &&
        /^ {0,3}(=+|-+)\s*$/.test(lines[index + 1]) &&
        line.trim() &&
        !isHr(line) &&
        !isTableStart(lines, index)
      ) {
        const level = lines[index + 1].trim().startsWith('=') ? 1 : 2;
        const node = el(`h${level}`, `md-heading md-h${level}`);
        node.id = nextId('md-heading');
        state.headings.push({ level, text: line.trim(), id: node.id });
        node.append(...parseInline(line.trim(), state));
        fragment.append(node);
        index += 2;
        continue;
      }

      if (isHr(line)) {
        fragment.append(el('hr', 'md-hr'));
        index += 1;
        continue;
      }

      if (/^ {0,3}>\s?/.test(line)) {
        const quoteLines = [];
        while (index < lines.length && /^ {0,3}>\s?/.test(lines[index])) {
          quoteLines.push(lines[index].replace(/^ {0,3}>\s?/, ''));
          index += 1;
        }
        const callout = quoteLines[0]?.match(
          /^\[!([A-Za-z]+)\]\s*(.*)$/
        );
        if (callout) {
          const type = callout[1].toLowerCase();
          quoteLines.shift();
          const title = callout[2] || '';
          fragment.append(renderCallout(type, title, quoteLines, state));
        } else {
          const quote = el('blockquote', 'md-quote');
          quote.append(parseBlocks(quoteLines, state));
          fragment.append(quote);
        }
        continue;
      }

      if (
        /^\s*<([a-zA-Z][\w-]*)(?:\s[^>]*)?>/.test(line) &&
        !/^<https?:/i.test(line) &&
        !/^<mailto:/i.test(line)
      ) {
        const html = [];
        let cursor = index;
        while (cursor < lines.length && !isBlank(lines[cursor])) {
          html.push(lines[cursor]);
          cursor += 1;
        }
        const safe = sanitizeFragment(html.join('\n'));
        if (safe.childNodes.length > 0) {
          const wrap = el('div', 'md-html-block');
          wrap.append(safe);
          fragment.append(wrap);
          index = cursor;
          continue;
        }
      }

      if (isTableStart(lines, index)) {
        const table = parseTable(lines, index, state);
        fragment.append(table.node);
        index = table.next;
        continue;
      }

      if (matchList(line)) {
        const list = parseList(lines, index, state);
        fragment.append(list.node);
        index = list.next;
        continue;
      }

      if (
        index + 1 < lines.length &&
        /^\s*:\s+/.test(lines[index + 1]) &&
        line.trim()
      ) {
        const dl = el('dl', 'md-definition-list');
        let cursor = index;
        while (cursor < lines.length) {
          const term = lines[cursor];
          if (!term.trim() || !/^\s*:\s+/.test(lines[cursor + 1] || '')) break;
          const dt = el('dt');
          dt.append(...parseInline(term.trim(), state));
          dl.append(dt);
          cursor += 1;
          while (cursor < lines.length && /^\s*:\s+/.test(lines[cursor])) {
            const dd = el('dd');
            dd.append(
              ...parseInline(lines[cursor].replace(/^\s*:\s+/, ''), state)
            );
            dl.append(dd);
            cursor += 1;
          }
        }
        fragment.append(dl);
        index = cursor;
        continue;
      }

      if (/^ {4}/.test(line)) {
        const body = [];
        let cursor = index;
        while (
          cursor < lines.length &&
          (/^ {4}/.test(lines[cursor]) || isBlank(lines[cursor]))
        ) {
          body.push(lines[cursor].replace(/^ {4}/, ''));
          cursor += 1;
        }
        fragment.append(renderCode('', body));
        index = cursor;
        continue;
      }

      const imageOnly = line.match(/^\s*!\[([^\]]*)\]\(([^)]*)\)\s*$/);
      if (imageOnly) {
        const dest = parseDestination(imageOnly[2]);
        const src = safeUrl(dest.href, true);
        if (src) {
          const figure = el('figure', 'md-figure');
          const img = el('img', 'md-image');
          img.src = src;
          img.alt = imageOnly[1] || '';
          img.loading = 'lazy';
          if (dest.title) img.title = dest.title;
          figure.append(img);
          if (imageOnly[1]) {
            figure.append(el('figcaption', '', imageOnly[1]));
          }
          fragment.append(figure);
          index += 1;
          continue;
        }
      }

      const paragraph = [line.trim()];
      index += 1;
      while (
        index < lines.length &&
        !isBlank(lines[index]) &&
        !isBlockStart(lines, index)
      ) {
        paragraph.push(lines[index].trim());
        index += 1;
      }
      const p = el('p', 'md-p');
      p.append(...parseInline(paragraph.join('\n'), state));
      fragment.append(p);
    }
    return fragment;
  }

  function mathBlock(source) {
    const block = el('div', 'md-math-block');
    block.textContent = String(source || '').trim();
    return block;
  }

  function renderToc(state) {
    const toc = el('nav', 'md-toc');
    toc.append(el('div', 'md-toc-title', '目录'));
    const list = el('ol');
    for (const heading of state.headings) {
      const item = el('li');
      item.style.paddingLeft = `${Math.max(0, heading.level - 1) * 12}px`;
      const link = el('a', 'md-link', heading.text);
      link.href = `#${heading.id}`;
      item.append(link);
      list.append(item);
    }
    toc.append(list);
    return toc;
  }

  function splitTableRow(line) {
    let value = String(line || '').trim();
    if (value.startsWith('|')) value = value.slice(1);
    if (value.endsWith('|')) value = value.slice(0, -1);
    return value.split('|').map((cell) => cell.trim());
  }

  function parseTable(lines, start, state) {
    const header = splitTableRow(lines[start]);
    const align = splitTableRow(lines[start + 1]).map((cell) => {
      const left = cell.startsWith(':');
      const right = cell.endsWith(':');
      if (left && right) return 'center';
      if (right) return 'right';
      if (left) return 'left';
      return '';
    });
    const table = el('table', 'md-table');
    const thead = el('thead');
    const head = el('tr');
    header.forEach((cell, index) => {
      const th = el('th', align[index] ? `md-align-${align[index]}` : '');
      th.append(...parseInline(cell, state));
      head.append(th);
    });
    thead.append(head);
    table.append(thead);
    const tbody = el('tbody');
    let index = start + 2;
    while (
      index < lines.length &&
      !isBlank(lines[index]) &&
      lines[index].includes('|')
    ) {
      const cells = splitTableRow(lines[index]);
      const row = el('tr');
      for (let column = 0; column < header.length; column += 1) {
        const td = el(
          'td',
          align[column] ? `md-align-${align[column]}` : ''
        );
        td.append(...parseInline(cells[column] || '', state));
        row.append(td);
      }
      tbody.append(row);
      index += 1;
    }
    table.append(tbody);
    return { node: table, next: index };
  }

  function parseList(lines, start, state) {
    const first = matchList(lines[start]);
    const ordered = first.ordered;
    const list = el(ordered ? 'ol' : 'ul', `md-list ${ordered ? 'md-ordered' : 'md-unordered'}`);
    if (ordered && first.start !== 1) list.start = first.start;
    let index = start;
    while (index < lines.length) {
      const item = matchList(lines[index]);
      if (
        !item ||
        item.indent !== first.indent ||
        item.ordered !== ordered
      ) {
        break;
      }
      const itemLines = [item.content];
      let cursor = index + 1;
      let sawBlank = false;
      while (cursor < lines.length) {
        const next = lines[cursor];
        if (isBlank(next)) {
          sawBlank = true;
          itemLines.push('');
          cursor += 1;
          continue;
        }
        const nextItem = matchList(next);
        if (nextItem && nextItem.indent <= first.indent) break;
        const indent = (next.match(/^\s*/) || [''])[0].length;
        if (indent <= first.indent) {
          if (sawBlank || isBlockStart(lines, cursor)) break;
          itemLines.push(next.trim());
          cursor += 1;
          continue;
        }
        itemLines.push(next.slice(Math.min(indent, first.indent + 2)));
        cursor += 1;
      }
      while (itemLines.length > 0 && isBlank(itemLines[itemLines.length - 1])) {
        itemLines.pop();
      }
      const li = el('li', 'md-list-item');
      let task = null;
      if (itemLines.length > 0) {
        const taskMatch = itemLines[0].match(/^\[([ xX])\]\s+(.*)$/);
        if (taskMatch) {
          task = taskMatch[1].toLowerCase() === 'x';
          itemLines[0] = taskMatch[2];
        }
      }
      if (task !== null) {
        li.classList.add('md-task');
        li.append(el('span', `md-task-box${task ? ' checked' : ''}`));
      }
      const body = parseBlocks(itemLines, state);
      if (
        body.childNodes.length === 1 &&
        body.firstChild?.classList?.contains('md-p')
      ) {
        li.append(...body.firstChild.childNodes);
      } else {
        li.append(body);
      }
      list.append(li);
      index = cursor;
    }
    return { node: list, next: index };
  }

  function renderFootnotes(state) {
    if (state.usedFootnotes.length === 0) return null;
    const section = el('section', 'md-footnotes');
    section.append(el('h4', 'md-footnotes-title', '脚注'));
    const list = el('ol', 'md-footnotes-list');
    for (const id of state.usedFootnotes) {
      const body = state.footnotes.get(id);
      if (body === undefined) continue;
      const item = el('li', 'md-footnote');
      item.id = `fn-${id}`;
      item.append(...parseInline(body, state));
      list.append(item);
    }
    section.append(list);
    return section;
  }

  function render(container, source) {
    if (!container) return;
    const state = {
      refs: new Map(),
      footnotes: new Map(),
      usedFootnotes: [],
      headings: [],
    };
    const normalized = String(source ?? '').replace(/\r\n?/g, '\n');
    const split = splitFrontmatter(normalized.split('\n'));
    const collected = collectDefinitions(split.lines);
    state.refs = collected.refs;
    state.footnotes = collected.footnotes;
    container.replaceChildren();
    if (split.meta && split.meta.length > 0) {
      const details = document.createElement('details');
      details.className = 'md-frontmatter';
      details.open = true;
      details.append(el('summary', 'md-frontmatter-summary', '文档信息'));
      const dl = el('dl', 'md-frontmatter-list');
      for (const [key, value] of split.meta) {
        dl.append(el('dt', '', key), el('dd', '', value));
      }
      details.append(dl);
      container.append(details);
    }
    container.append(parseBlocks(collected.lines, state));
    const footnotes = renderFootnotes(state);
    if (footnotes) container.append(footnotes);
  }

  function plain(source) {
    let text = String(source ?? '')
      .replace(/^---[\s\S]*?---\s*/, '')
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/~~~[\s\S]*?~~~/g, ' ')
      .replace(/^\s*\|?[\s:|-]+\|?\s*$/gm, ' ')
      .replace(/^\s*>\s*\[![A-Z]+\]\s*/gm, '')
      .replace(/^\s*>\s?/gm, '')
      .replace(/^\s*:::[a-zA-Z-]+.*$/gm, '')
      .replace(/\[[ xX]\]\s*/g, '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]*)\]\[[^\]]*\]/g, '$1')
      .replace(/`+([^`]*)`+/g, '$1')
      .replace(/^#{1,6}\s+/gm, '')
      .replace(/[*_~=^]/g, '')
      .replace(/\|/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return text;
  }

  function closeOverlay(overlay) {
    overlay.classList.remove('open');
    setTimeout(() => overlay.remove(), 160);
  }

  function openReport(report, options = {}) {
    const item = report && typeof report === 'object' ? report : {};
    const overlay = el('div', 'md-report-overlay');
    let onKey = null;
    const closeReport = () => {
      if (onKey) {
        document.removeEventListener('keydown', onKey);
        onKey = null;
      }
      closeOverlay(overlay);
    };
    overlay.addEventListener('click', (event) => {
      if (event.target === overlay) closeReport();
    });
    const sheet = el('article', 'md-report-sheet');
    const head = el('header', 'md-report-head');
    const titleWrap = el('div', 'md-report-title-wrap');
    const kind = el(
      'span',
      `md-report-kind tone-${KIND_TONES[item.kind] || 'neutral'}`,
      KIND_LABELS[item.kind] || '报告'
    );
    titleWrap.append(kind, el('h2', 'md-report-title', item.title || '报告'));
    const meta = el('div', 'md-report-meta');
    if (item.ticketKey || item.ticketTitle) {
      meta.append(
        el(
          'span',
          '',
          [item.ticketKey, item.ticketTitle].filter(Boolean).join(' · ')
        )
      );
    }
    if (item.ticketStatus) {
      meta.append(
        el('span', '', STATUS_LABELS[item.ticketStatus] || item.ticketStatus)
      );
    }
    if (item.actor?.title) meta.append(el('span', '', item.actor.title));
    if (item.at) {
      meta.append(
        el(
          'span',
          '',
          new Date(item.at).toLocaleString('zh-CN', {
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
          })
        )
      );
    }
    titleWrap.append(meta);
    const excerpt =
      String(item.excerpt || '').trim() ||
      plain(String(item.summary || item.content || ''))
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 180);
    if (excerpt) {
      titleWrap.append(el('p', 'md-report-excerpt', excerpt));
    }
    head.append(titleWrap);
    const actions = el('div', 'md-report-actions');
    const markdownSource = [
      String(item.summary || item.content || ''),
      item.note ? `\n\n---\n\n${String(item.note)}` : '',
    ]
      .join('')
      .trim();
    const fileMeta = [
      item.ticketKey || item.ticketTitle
        ? [item.ticketKey, item.ticketTitle].filter(Boolean).join(' · ')
        : '',
      item.kind ? KIND_LABELS[item.kind] || item.kind : '',
      item.actor?.title || '',
      item.at ? new Date(item.at).toLocaleString('zh-CN') : '',
    ].filter(Boolean);
    const fileMarkdown = [
      `# ${item.title || '报告'}`,
      fileMeta.length ? `> ${fileMeta.join(' · ')}` : '',
      markdownSource,
    ]
      .filter(Boolean)
      .join('\n\n');
    const copy = el('button', 'md-report-button', '复制 Markdown');
    copy.type = 'button';
    copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(fileMarkdown);
        copy.textContent = '已复制';
        setTimeout(() => {
          copy.textContent = '复制 Markdown';
        }, 1200);
      } catch {
        copy.textContent = '复制失败';
      }
    });
    const download = el('button', 'md-report-button', '下载 .md');
    download.type = 'button';
    download.addEventListener('click', () => {
      const safeTitle = String(item.ticketKey || 'report')
        .replace(/[^\w.-]+/g, '-')
        .slice(0, 40);
      const blob = new Blob([fileMarkdown], {
        type: 'text/markdown;charset=utf-8',
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${safeTitle}-report.md`;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    });
    const close = el('button', 'md-report-button primary', '关闭');
    close.type = 'button';
    close.addEventListener('click', closeReport);
    actions.append(download, copy, close);
    head.append(actions);
    const body = el('div', 'md-report-body md-body');
    render(body, markdownSource || '（这份报告是空的）');
    const foot = el(
      'footer',
      'md-report-foot',
      'Markdown 报告 · 支持 GFM、表格、任务列表、代码块、脚注、定义列表、Callout、Details、数学块和安全 HTML'
    );
    sheet.append(head, body, foot);
    overlay.append(sheet);
    document.body.append(overlay);
    requestAnimationFrame(() => overlay.classList.add('open'));
    close.focus();
    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeReport();
      }
    };
    onKey = onKeyDown;
    document.addEventListener('keydown', onKeyDown);
    return { close: closeReport };
  }

  window.YahMarkdown = {
    render,
    plain,
    openReport,
    sanitizeFragment,
    kindLabel: (kind) => KIND_LABELS[kind] || '报告',
    kindTone: (kind) => KIND_TONES[kind] || 'neutral',
  };
})();
