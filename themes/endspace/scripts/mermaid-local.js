'use strict';

const CDN_MERMAID_BLOCK =
  /<!-- hexo injector body_end start -->\s*<script src="https:\/\/cdn\.jsdelivr\.net\/npm\/mermaid@[^"]+\/dist\/mermaid\.min\.js"><\/script>\s*<script>\s*document\.addEventListener\('DOMContentLoaded', function\(\) \{\s*mermaid\.initialize\([\s\S]*?\);\s*\}\);\s*<\/script>\s*<!-- hexo injector body_end end -->/g;

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// Convert ```mermaid blocks during Markdown rendering too so hexo.render.renderSync
// (used by i18n-zh-generator.js for /zh/ posts, which bypasses before_post_render)
// produces <pre class="mermaid"> matching EN posts.
hexo.extend.filter.register('marked:extensions', function (extensions) {
  extensions.push({
    name: 'mermaidFence',
    level: 'block',
    start(src) {
      return src.indexOf('```mermaid');
    },
    tokenizer(src) {
      const match = src.match(/^```mermaid[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*(?:\r?\n|$)/);
      if (match) {
        return {
          type: 'mermaidFence',
          raw: match[0],
          text: match[1]
        };
      }
    },
    renderer(token) {
      return `<pre class="mermaid">${escapeHtml(token.text)}</pre>\n`;
    }
  });
});

hexo.extend.filter.register('after_render:html', function (html) {
  if (!html || html.indexOf('cdn.jsdelivr.net/npm/mermaid@') === -1) return html;
  return html.replace(CDN_MERMAID_BLOCK, '');
});
