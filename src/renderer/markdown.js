(function (root) {
  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function renderInline(text) {
    const codeTokens = [];
    let out = text.replace(/`([^`]+)`/g, (_m, code) => {
      const idx = codeTokens.length;
      codeTokens.push(`<code>${escapeHtml(code)}</code>`);
      return `\u0000CODE${idx}\u0000`;
    });

    out = escapeHtml(out);
    out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    out = out.replace(/__([^_]+)__/g, '<strong>$1</strong>');
    out = out.replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/g, '<em>$1</em>');

    out = out.replace(/\u0000CODE(\d+)\u0000/g, (_m, idx) => codeTokens[Number(idx)] || '');
    return out;
  }

  function renderMarkdown(md) {
    if (!md) return '';
    const normalized = String(md).replace(/\r\n/g, '\n');
    const segments = normalized.split(/(```[\w-]*\n[\s\S]*?```)/g);
    const htmlParts = [];

    for (const seg of segments) {
      if (!seg) continue;

      if (seg.startsWith('```') && seg.endsWith('```')) {
        const inner = seg.replace(/^```[\w-]*\n?/, '').replace(/```$/, '');
        htmlParts.push(`<pre><code>${escapeHtml(inner.trimEnd())}</code></pre>`);
        continue;
      }

      const lines = seg.split('\n');
      let listType = null;
      let paragraph = [];

      const flushParagraph = () => {
        if (paragraph.length > 0) {
          htmlParts.push(`<p>${renderInline(paragraph.join(' '))}</p>`);
          paragraph = [];
        }
      };

      const closeList = () => {
        if (listType) {
          htmlParts.push(`</${listType}>`);
          listType = null;
        }
      };

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) {
          flushParagraph();
          closeList();
          continue;
        }

        const headingMatch = /^(#{1,3})\s+(.+)$/.exec(line);
        if (headingMatch) {
          flushParagraph();
          closeList();
          const level = Math.min(3, headingMatch[1].length);
          htmlParts.push(`<h${level}>${renderInline(headingMatch[2])}</h${level}>`);
          continue;
        }

        const ulMatch = /^[-*•]\s+(.+)$/.exec(line);
        if (ulMatch) {
          flushParagraph();
          if (listType !== 'ul') {
            closeList();
            listType = 'ul';
            htmlParts.push('<ul>');
          }
          htmlParts.push(`<li>${renderInline(ulMatch[1])}</li>`);
          continue;
        }

        const olMatch = /^\d+\.\s+(.+)$/.exec(line);
        if (olMatch) {
          flushParagraph();
          if (listType !== 'ol') {
            closeList();
            listType = 'ol';
            htmlParts.push('<ol>');
          }
          htmlParts.push(`<li>${renderInline(olMatch[1])}</li>`);
          continue;
        }

        closeList();
        paragraph.push(line);
      }

      flushParagraph();
      closeList();
    }

    return htmlParts.join('');
  }

  const exported = { renderMarkdown, escapeHtml };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  } else {
    root.GlanceMarkdown = exported;
  }
})(typeof window !== 'undefined' ? window : globalThis);
