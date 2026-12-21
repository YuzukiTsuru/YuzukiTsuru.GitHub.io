'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

// Build-time D2 diagram renderer for Hexo.
// Compiles ```d2 fenced blocks into inline responsive SVGs with light/dark
// theme support (remapping D2's prefers-color-scheme media query to html.dark)
// and content-addressed disk caching under node_modules/.cache/d2/.

const D2_VERSION_KEY = 'v1-elk-t0-dt200-pad16';
const CACHE_DIR = path.join(process.cwd(), 'node_modules', '.cache', 'd2');
const memoryCache = new Map();
let d2Available = null;

function checkD2Available() {
  if (d2Available !== null) return d2Available;
  try {
    execFileSync('d2', ['--version'], { stdio: 'ignore' });
    d2Available = true;
  } catch (_err) {
    d2Available = false;
    hexo.log.warn('[d2-diagram] `d2` CLI not found in PATH; ```d2 blocks will render as raw code.');
  }
  return d2Available;
}

/**
 * Rewrite D2's `@media screen and (prefers-color-scheme:dark){...}` block so
 * dark-mode styles follow `<html class="dark">` (used by the endspace theme)
 * instead of only the OS color scheme.
 */
function remapDarkThemeToHtmlClass(svg) {
  return svg.replace(
    /@media\s+screen\s+and\s+\(prefers-color-scheme:\s*dark\)\s*\{([\s\S]*?)\}(?=\s*<\/style>)/g,
    (_, inner) => {
      // Prefix each selector inside the media block with `html.dark `
      const scoped = inner.replace(/([^{}]+)\{([^{}]+)\}/g, (match, selectorList, decls) => {
        const prefixed = selectorList
          .split(',')
          .map(sel => `html.dark ${sel.trim()}`)
          .join(',');
        return `${prefixed}{${decls}}`;
      });
      return scoped;
    }
  );
}

function escapeHtml(str) {
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function parseD2Options(meta) {
  const layout = meta && /layout=(\w+)/.test(meta) ? meta.match(/layout=(\w+)/)[1] : 'elk';
  return { layout };
}

function renderD2Block(source, meta) {
  const trimmed = source.trim();
  if (!trimmed) return '';

  const { layout } = parseD2Options(meta || '');
  const hash = crypto
    .createHash('sha256')
    .update(`${D2_VERSION_KEY}:${layout}:${trimmed}`)
    .digest('hex')
    .slice(0, 16);

  if (memoryCache.has(hash)) {
    return memoryCache.get(hash);
  }

  const cacheFile = path.join(CACHE_DIR, `${hash}.svg`);
  if (fs.existsSync(cacheFile)) {
    const cached = fs.readFileSync(cacheFile, 'utf8');
    memoryCache.set(hash, cached);
    return cached;
  }

  if (!checkD2Available()) {
    return `<pre class="d2-fallback"><code class="language-d2">${escapeHtml(trimmed)}</code></pre>`;
  }

  try {
    const rawSvg = execFileSync(
      'd2',
      [`--layout=${layout}`, '--theme=0', '--dark-theme=200', '--pad=16', '--no-xml-tag', '-', '-'],
      {
        input: trimmed,
        encoding: 'utf8',
        maxBuffer: 10 * 1024 * 1024,
        stdio: ['pipe', 'pipe', 'pipe']
      }
    );

    // Strip any blank lines so Markdown HTML block parsing never splits mid-SVG
    const cleanSvg = remapDarkThemeToHtmlClass(rawSvg.trim()).replace(/\r?\n\s*\r?\n/g, '\n');
    const html = `<div class="d2-diagram">${cleanSvg}</div>`;

    try {
      fs.mkdirSync(CACHE_DIR, { recursive: true });
      fs.writeFileSync(cacheFile, html, 'utf8');
    } catch (_err) {
      // Cache write failure is non-fatal
    }

    memoryCache.set(hash, html);
    return html;
  } catch (err) {
    const stderr = err.stderr ? String(err.stderr).trim() : err.message;
    hexo.log.error(`[d2-diagram] Failed to compile D2 diagram:\n${stderr}`);
    return `<pre class="d2-fallback"><code class="language-d2">${escapeHtml(trimmed)}</code></pre>`;
  }
}

// 1. Intercept ```d2 blocks in normal Hexo posts BEFORE backtick_code_block (priority 10)
//    so highlight.js does not wrap them as code figures.
const D2_FENCE_RE = /^```d2(?:[ \t]+([^\n]*))?\r?\n([\s\S]*?)\r?\n```[ \t]*$/gm;

hexo.extend.filter.register(
  'before_post_render',
  function (data) {
    if (!data || !data.content || data.content.indexOf('```d2') === -1) {
      return data;
    }
    data.content = data.content.replace(D2_FENCE_RE, (_, meta, code) => renderD2Block(code, meta));
    return data;
  },
  9
);

// 2. Also register a Marked block extension so hexo.render.renderSync({ engine: 'markdown' })
//    (used by i18n-zh-generator.js for /zh/ posts and static pages) renders ```d2 identically.
hexo.extend.filter.register('marked:extensions', function (extensions) {
  extensions.push({
    name: 'd2Diagram',
    level: 'block',
    start(src) {
      return src.indexOf('```d2');
    },
    tokenizer(src) {
      const match = src.match(/^```d2(?:[ \t]+([^\n]*))?\r?\n([\s\S]*?)\r?\n```[ \t]*(?:\r?\n|$)/);
      if (match) {
        return {
          type: 'd2Diagram',
          raw: match[0],
          meta: match[1] || '',
          text: match[2]
        };
      }
    },
    renderer(token) {
      return `${renderD2Block(token.text, token.meta)}\n`;
    }
  });
});
