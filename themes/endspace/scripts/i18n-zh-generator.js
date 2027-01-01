'use strict';

const fs = require('fs');
const path = require('path');
const yfm = require('hexo-front-matter');
const moment = require('moment');
const cheerio = require('cheerio');

const HEADING_PROBE = /<h[1-4][\s>]/i;

function makeCollection(arr) {
  return {
    data: arr,
    length: arr.length,
    each(fn) {
      arr.forEach(fn);
    },
    forEach(fn) {
      arr.forEach(fn);
    },
    map(fn) {
      return arr.map(fn);
    },
    toArray() {
      return arr;
    },
    slice(start, end) {
      return arr.slice(start, end);
    }
  };
}

function buildToc(html) {
  if (!html || !HEADING_PROBE.test(html)) {
    return { toc: [], html: html || '' };
  }
  const $ = cheerio.load(html, null, false);
  const toc = [];
  const used = new Set();
  $('h1, h2, h3, h4').each(function () {
    const el = $(this);
    const text = el.text().trim();
    if (!text) return;
    let id = el.attr('id');
    if (!id) {
      id =
        text
          .toLowerCase()
          .replace(/[^\w\u4e00-\u9fa5]+/g, '-')
          .replace(/^-+|-+$/g, '') || 'h';
    }
    let candidate = id;
    let n = 1;
    while (used.has(candidate)) {
      candidate = id + '-' + ++n;
    }
    used.add(candidate);
    el.attr('id', candidate);
    el.attr('data-id', candidate);
    el.addClass('notion-h');
    const level = parseInt(this.tagName.slice(1), 10);
    toc.push({ id: candidate, text, indentLevel: Math.max(0, level - 1) });
  });
  return { toc, html: $.html() };
}

function slugifyTag(name) {
  if (name === 'C++') return 'cpp';
  return encodeURIComponent(String(name).trim().toLowerCase().replace(/\s+/g, '-'));
}

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

hexo.extend.filter.register('post_permalink', function (permalink) {
  return String(permalink || '')
    .replace(/^\/+/, '')
    .replace(/^live\/en\//, 'live/');
});

hexo.extend.generator.register('i18n_zh_mirror', function () {
  const themeEndspace = (hexo.theme.config && hexo.theme.config.endspace) || {};
  const i18nCfg = themeEndspace.i18n || {};
  const i18nEnabled = i18nCfg.enable !== false;

  const i18nPages = Array.isArray(i18nCfg.pages)
    ? i18nCfg.pages
    : ['aboutme', 'friends', 'promotion'];

  const routes = [];

  // Static pages (<page>/en/index.md -> /<page>/, and /zh/<page>/ only when i18n is enabled)
  for (const pageName of i18nPages) {
    const variants = [{ sub: 'en', outPath: `${pageName}/index.html`, lang: 'en' }];
    if (i18nEnabled) {
      variants.push({ sub: 'zh', outPath: `zh/${pageName}/index.html`, lang: 'zh-CN' });
    }
    for (const v of variants) {
      const mdPath = path.join(hexo.source_dir, pageName, v.sub, 'index.md');
      if (!fs.existsSync(mdPath)) continue;
      const parsedPage = yfm.parse(fs.readFileSync(mdPath, 'utf8'));
      const layoutName = parsedPage.layout || 'page';
      const bodyHtml = parsedPage._content
        ? hexo.render.renderSync({ text: parsedPage._content, engine: 'markdown' })
        : '';
      routes.push({
        path: v.outPath,
        layout: [layoutName],
        data: {
          lang: v.lang,
          title: parsedPage.title || pageName,
          content: bodyHtml
        }
      });
    }
  }

  if (!i18nEnabled) return routes;

  const zhDir = path.join(hexo.source_dir, i18nCfg.zh_posts_dir || '_posts/zh');
  if (!fs.existsSync(zhDir)) return routes;

  const files = fs
    .readdirSync(zhDir)
    .filter(f => f.endsWith('.md'))
    .sort();

  const perPage = (hexo.config.index_generator && hexo.config.index_generator.per_page) || 10;
  const tagMap = new Map();
  const posts = [];

  for (const file of files) {
    const fullPath = path.join(zhDir, file);
    const raw = fs.readFileSync(fullPath, 'utf8');
    const parsed = yfm.parse(raw);
    const slug = file.replace(/\.md$/, '');
    let postPath;
    if (parsed.permalink) {
      const clean = String(parsed.permalink).replace(/^\/+/, '');
      postPath = clean.endsWith('/') ? `zh/${clean}index.html` : `zh/${clean}`;
    } else {
      postPath = `zh/live/${slug}.aspx`;
    }

    let rendered;
    try {
      rendered = hexo.render.renderSync({ text: parsed._content || '', engine: 'markdown' });
    } catch (_err) {
      rendered = parsed._content || '';
    }
    const tocRes = buildToc(rendered);

    const rawTags = Array.isArray(parsed.tags) ? parsed.tags : parsed.tags ? [parsed.tags] : [];
    const tagObjs = rawTags.map(t => {
      const name = String(t);
      const tSlug = slugifyTag(name);
      return { name, slug: tSlug, path: `zh/tags/${tSlug}/` };
    });

    const rawCats = Array.isArray(parsed.categories)
      ? parsed.categories
      : parsed.categories
        ? [parsed.categories]
        : [];
    const catObjs = rawCats.map(c => ({ name: String(c), path: 'zh/categories/' }));

    const mDate = parsed.date ? moment(new Date(parsed.date)) : moment();
    const mUpdated = parsed.updated ? moment(new Date(parsed.updated)) : mDate;

    const postObj = {
      title: parsed.title || slug,
      slug,
      path: postPath,
      permalink: (hexo.config.url || '') + '/' + postPath,
      source: `_archived/zh/${file}`,
      date: mDate,
      updated: mUpdated,
      content: tocRes.html,
      excerpt: parsed.excerpt || '',
      description: parsed.description || '',
      cover: parsed.cover || '',
      thumbnail: parsed.thumbnail || '',
      photos: parsed.photos || [],
      mathjax: !!parsed.mathjax,
      plot: !!parsed.plot,
      fullTable: !!parsed.fullTable,
      fullWidth: !!parsed.fullWidth,
      layout: 'post',
      lang: 'zh-CN',
      tags: makeCollection(tagObjs),
      categories: makeCollection(catObjs),
      __toc: tocRes.toc,
      _aicToc: tocRes,
      prev: null,
      next: null
    };

    posts.push(postObj);
  }

  // Sort newest first (same as Hexo default)
  posts.sort((a, b) => b.date.valueOf() - a.date.valueOf());

  // Link adjacent prev/next posts and build tag map
  for (let i = 0; i < posts.length; i++) {
    posts[i].prev = i > 0 ? posts[i - 1] : null;
    posts[i].next = i < posts.length - 1 ? posts[i + 1] : null;
    posts[i].tags.data.forEach(t => {
      if (!tagMap.has(t.name)) {
        tagMap.set(t.name, { name: t.name, slug: t.slug, path: t.path, postsList: [] });
      }
      tagMap.get(t.name).postsList.push(posts[i]);
    });
  }

  // 1. Chinese Homepage (/zh/)
  routes.push({
    path: 'zh/index.html',
    layout: ['index'],
    data: {
      lang: 'zh-CN',
      posts: makeCollection(posts.slice(0, perPage))
    }
  });

  // 2. Chinese Posts pagination (/zh/posts/ and /zh/posts/page/N/)
  const totalPages = Math.max(1, Math.ceil(posts.length / perPage));
  for (let p = 1; p <= totalPages; p++) {
    const start = (p - 1) * perPage;
    const slice = posts.slice(start, start + perPage);
    const curPath = p === 1 ? 'zh/posts/index.html' : `zh/posts/page/${p}/index.html`;
    routes.push({
      path: curPath,
      layout: ['posts'],
      data: {
        lang: 'zh-CN',
        title: '文章',
        base: 'zh/posts/',
        total: totalPages,
        current: p,
        current_url: p === 1 ? 'zh/posts/' : `zh/posts/page/${p}/`,
        prev: p > 1 ? p - 1 : 0,
        prev_link: p > 2 ? `zh/posts/page/${p - 1}/` : p === 2 ? 'zh/posts/' : '',
        next: p < totalPages ? p + 1 : 0,
        next_link: p < totalPages ? `zh/posts/page/${p + 1}/` : '',
        posts: makeCollection(slice)
      }
    });
  }

  // 3. Individual Chinese Posts (/zh/live/<slug>.aspx)
  for (const post of posts) {
    routes.push({
      path: post.path,
      layout: ['post'],
      data: post
    });
  }

  // 4. Chinese Archives (/zh/archives/)
  routes.push({
    path: 'zh/archives/index.html',
    layout: ['archive'],
    data: {
      lang: 'zh-CN',
      title: '归档',
      archive: true,
      posts: makeCollection(posts)
    }
  });

  // 5. Chinese Tags index & per-tag pages (/zh/tags/ and /zh/tags/<slug>/)
  const zhTagsArr = Array.from(tagMap.values()).map(t => ({
    name: t.name,
    slug: t.slug,
    path: t.path,
    length: t.postsList.length,
    posts: makeCollection(t.postsList)
  }));

  routes.push({
    path: 'zh/tags/index.html',
    layout: ['tags'],
    data: {
      lang: 'zh-CN',
      title: 'title_tags',
      zhTags: zhTagsArr
    }
  });

  for (const t of zhTagsArr) {
    routes.push({
      path: `${t.path}index.html`,
      layout: ['tag'],
      data: {
        lang: 'zh-CN',
        title: `#${t.name}`,
        tag: t.name,
        posts: t.posts
      }
    });
  }

  routes.push({
    path: 'zh/search/index.html',
    layout: ['search'],
    data: { lang: 'zh-CN', title: 'title_search' }
  });

  // 7. Chinese Search Index (/zh/search.xml)
  const searchEntries = posts
    .map(p => {
      const tagsXml = p.tags.data.map(t => `<tag>${escapeXml(t.name)}</tag>`).join('');
      const catsXml = p.categories.data
        .map(c => `<category>${escapeXml(c.name)}</category>`)
        .join('');
      const cleanUrl = '/' + p.path.replace(/^\/+/, '').replace(/\/index\.html$/, '/');
      return (
        `<entry>` +
        `<title>${escapeXml(p.title)}</title>` +
        `<url>${escapeXml(cleanUrl)}</url>` +
        `<date>${p.date.toISOString()}</date>` +
        `<content type="html"><![CDATA[${p.content.replace(/\]\]>/g, ']]]]><![CDATA[>')}]]></content>` +
        `<categories>${catsXml}</categories>` +
        `<tags>${tagsXml}</tags>` +
        `</entry>`
      );
    })
    .join('\n');

  routes.push({
    path: 'zh/search.xml',
    data: `<?xml version="1.0" encoding="utf-8"?>\n<search>\n${searchEntries}\n</search>\n`
  });

  return routes;
});
