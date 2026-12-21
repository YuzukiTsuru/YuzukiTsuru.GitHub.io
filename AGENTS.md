# AGENTS.md

Guidelines for AI agents working on `YuzukiTsuru.GitHub.io` (Hexo 8.1 + custom `endspace` theme).

## Repository Layout

| Path | Role |
| --- | --- |
| `source/_posts/zh/` | Simplified Chinese posts (`YYYY-MM-DD-<slug>.md`) |
| `source/_posts/en/` | English posts (`YYYY-MM-DD-<slug>.md`), paired 1:1 with `zh/` |
| `source/_archived/` | Archived legacy posts (do not edit unless asked) |
| `source/images/` | Static image assets |
| `themes/endspace/` | Custom Hexo theme (EJS templates, SCSS, Tailwind CSS, JS, Hexo scripts) |
| `themes/endspace/scripts/d2-diagram.js` | Build-time `d2` fence → inline responsive SVG renderer (light/dark via `html.dark`) |
| `themes/endspace/scripts/mermaid-local.js` | Mermaid fence renderer for `/zh/` and `/en/` posts |
| `themes/endspace/scripts/i18n-zh-generator.js` | Bilingual routing and `docId` pairing between `en/` and `zh/` |

## Writing & Updating Posts

### 1. Bilingual Pairing & Frontmatter
- Always create/update **both** `source/_posts/zh/YYYY-MM-DD-<slug>.md` and `source/_posts/en/YYYY-MM-DD-<slug>.md` with the exact same filename and matching `date` / `tags`.
- Standard frontmatter:
  ```yaml
  ---
  title: 'Post Title'
  date: 2026-12-21 23:00:00
  tags: [Tag1, Tag2]
  ---
  ```
- Optional frontmatter flags supported by `endspace`:
  - `mathjax: true` — loads MathJax 3 (`tex-svg.js`) for `$...$` / `$$...$$` formulas.
  - `plot: true` — loads `d3.min.js` and `function-plot.js`.

### 2. MathJax / LaTeX Rules
- **Never** leave `$...$` or `$$...$$` in a post unless `mathjax: true` is set in its frontmatter.
- For simple arithmetic or units (e.g. `252 × 2 × 2 = 1008 MB/s`), prefer plain text / inline code instead of enabling MathJax just for one expression.

### 3. Inline SVG Diagrams (Preferred for Charts & Architecture)
- Wrap each inline SVG in a horizontally scrollable container:
  ```html
  <div style="margin: 1.5rem 0; overflow-x: auto;">
  <svg viewBox="0 0 920 300" width="920" height="300" style="width: 100%; max-width: 920px; height: auto; display: block; margin: 0 auto;" xmlns="http://www.w3.org/2000/svg" font-family="Inter, -apple-system, BlinkMacSystemFont, sans-serif">
    ...
  </svg>
  </div>
  ```
- **CRITICAL (`hexo-renderer-marked` / CommonMark)**: **NEVER put blank lines inside `<div ...><svg ...>...</svg></div>`**. Any blank line terminates the HTML block in `marked`, causing subsequent `<rect>` / `<text>` lines to render as raw Markdown text outside the SVG. Avoid standalone `<!-- ... -->` comment lines inside the SVG block as well.
- Use `endspace` theme CSS variables with light fallbacks so SVGs adapt automatically to light and dark mode:
  - Backgrounds: `var(--endspace-bg-primary, #ffffff)`, `var(--endspace-bg-secondary, #f8fafc)`
  - Text: `var(--endspace-text-primary, #1f2937)`, `var(--endspace-text-secondary, #4b5563)`
  - Borders: `var(--endspace-border-base, #cbd5e1)`
  - Accents: `#3b82f6` (blue), `#10b981` (green), `#8b5cf6` (purple), `#d97706` (amber), `#ef4444` (red), `#64748b` (slate)
- Use unique `<marker id="...">` names per SVG so markers never collide when multiple SVGs appear on the same page.
- Before committing, validate every inline SVG block for XML well-formedness and zero internal blank lines:
  ```sh
  python3 -c '
  import re, sys, xml.etree.ElementTree as ET
  for p in sys.argv[1:]:
      txt = open(p).read()
      for blk in re.findall(r"<div style=\"margin: 1\.5rem 0; overflow-x: auto;\">[\s\S]*?</div>", txt):
          assert "\n\n" not in blk, f"blank line inside SVG block in {p}"
          ET.fromstring(re.search(r"<svg[\s\S]*?</svg>", blk).group(0))
      print("OK:", p)
  ' source/_posts/zh/<post>.md source/_posts/en/<post>.md
  ```

### 4. D2 & Mermaid Diagrams
- Fenced ` ```d2 ` blocks compile to inline SVGs at build time via `themes/endspace/scripts/d2-diagram.js` (requires `d2` in `PATH`, installed in CI by `.github/workflows/hexo-deploy.yml`).
- Fenced ` ```mermaid ` blocks are supported via `mermaid-local.js`, though hand-crafted inline SVGs or `d2` are preferred for technical diagrams and data charts.

### 5. Writing Style
- Keep technical posts direct, factual, and grounded in first-hand code, register values, commands, and measured data.
- Avoid AI-style filler, repetitive summary clichés, and unrequested debugging diaries; focus on architecture, methodology, real results, and actionable conclusions.

## Build, Lint & Deployment

```sh
npm run dev          # Watch SCSS, Tailwind CSS, and Hexo dev server
npm run build        # Compile SCSS + Tailwind CSS + hexo generate
npm run lint:check   # ESLint + Stylelint + Prettier check
```

- Pushing to `master` triggers GitHub Actions (`.github/workflows/hexo-deploy.yml`) to build and publish the site.
- Commit messages follow Conventional Commits (e.g. `feat(post): ...`, `fix(post): ...`, `fix(theme): ...`).
