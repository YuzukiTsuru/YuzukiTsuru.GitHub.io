---
title: 'F101 Zephyr LVGL List Scrolling Optimization'
tags: [Zephyr, RISC-V, Allwinner, F101]
date: 2026-10-14 00:00:00
---

Zephyr runs on the F101 with a screen resolution of 1024x614. The application is a TV-side Bilibili client whose main screen is a list of up to 100 cards, each containing a cover image and several text widgets, with scrolling handled by LVGL.

# Problem

Before optimization, a single scroll step took 250–350 ms of CPU time, yielding roughly 3 fps.

LVGL's default scrolling flow operates as follows: when a finger moves, all child objects inside the container have their coordinates shifted together, the entire container area is invalidated, and on the next refresh the whole region is re-rendered and written to the framebuffer.

Here, the re-rendered region is 1024x614 = 628,736 pixels, requiring reading cover images and glyphs, performing blending, and writing the entire block back to PSRAM. The F101 is a 600 MHz single-core processor, making memory bandwidth the primary bottleneck. Measured full-region re-rendering takes around 250 ms, and with additional overhead, a single scroll step takes approximately 354 ms.

```mermaid
flowchart LR
    A[Finger movement] --> B[LVGL shifts all child objects]
    B --> C["Invalidate entire list region<br/>1024×614 = 628736 px"]
    C --> D["Render: cover blending + text + rounded corners"]
    D --> E[Write to framebuffer]
    E --> F[Display engine scanout]
    style C fill:#f96,stroke:#333
    style D fill:#f96,stroke:#333
```

# Solution

During a scroll step, roughly 95% of the on-screen content is merely shifted vertically by tens of pixels, and only the narrow strip entering from the edge needs to be re-rendered.

The processing is split into two parts:

- Existing pixels in the framebuffer are block-copied using G2D in a few milliseconds.
- Newly exposed regions (tens to a couple hundred lines) are rendered by LVGL.

```mermaid
flowchart LR
    subgraph Before
    A1["Full list 628736 px render<br/>~250 ms"]
    end
    subgraph After
    B1["G2D framebuffer blit<br/>~9 ms plus fixed overhead"]
    B2["Render only newly exposed strips<br/>tens of lines × 1024"]
    B1 --> B2
    end
```

The implementation requires the following components:

1. LVGL invalidates the entire list by default. Temporarily disable invalidation (`lv_display_enable_invalidation`) inside `LV_EVENT_SCROLL` and let the application track the regions that need rendering.
2. Perform the copy in `LV_EVENT_REFR_START` so multiple scroll events within the same frame coalesce into a single blit.
3. Track how many lines enter at the top and bottom (`pend_top` / `pend_bottom`), and at refresh start call `lv_inv_area` to invalidate only those two strips.
4. Create widgets only for rows near the viewport.
5. Store cover images directly in XRGB8888, offloading format conversion to G2D.

# Implementation

## List State

Four fields are added to the grid structure:

```c
struct ui_grid {
	lv_obj_t *obj;
	...
	int last_scroll;		/* Scroll position at the previous scroll event */
	int pend_top, pend_bottom;	/* Unrendered lines entering at top/bottom */
	int shift_dy;			/* Accumulated lines to blit this frame; positive moves content up */
	bool no_shift;			/* Next scroll is a jump; render the entire list */
};
```

`no_shift` is used for `scroll_to`. Jumps such as switching lists or returning to the top bypass scroll blitting and render the full list.

The end-to-end flow of a single scroll from event to display:

```mermaid
sequenceDiagram
    participant U as Finger / Fling Anim
    participant L as LVGL
    participant C as ui_card.c
    participant G as G2D
    participant D as Display Engine

    U->>L: lv_obj_scroll_by_raw(dy)
    L->>C: LV_EVENT_SCROLL
    C->>C: shift_dy += dy<br/>update pend_top/bottom<br/>disable invalidation
    L-->>L: trailing lv_obj_invalidate is ignored
    Note over L: Timer triggers refresh
    L->>C: LV_EVENT_REFR_START
    C->>C: enable invalidation
    C->>G: shift_rows(): wait vsync → blit → fill exposed strip
    C->>L: lv_inv_area(top/bottom strips)
    L->>L: render only those two strips
    L->>D: write framebuffer (dirty regions only)
```

## Scroll Event

Inside the scroll event handler, only state is updated; no blitting or rendering occurs:

```c
static void scrolled(lv_event_t *e)          /* LV_EVENT_SCROLL */
{
	struct ui_grid *g = lv_event_get_user_data(e);
	lv_display_t *d = lv_display_get_default();
	lv_area_t r;
	int y = lv_obj_get_scroll_y(g->obj), dy = y - g->last_scroll, h;

	g->last_scroll = y;
	g->covers_dirty = true;
	if (!IS_ENABLED(CONFIG_BILI_SCROLL_SHIFT) || dy == 0) {
		return;
	}
	lv_obj_get_coords(g->obj, &r);
	h = lv_area_get_height(&r);
	if (g->no_shift) {
		stat.jump++;                       /* Jump: full-list render */
	} else if (lv_obj_has_flag(g->obj, LV_OBJ_FLAG_HIDDEN) ||
		   lv_obj_has_flag(lv_obj_get_parent(g->obj), LV_OBJ_FLAG_HIDDEN)) {
		stat.hidden++;                     /* Hidden: skip */
	} else if (g->shift_dy + dy >= h || -(g->shift_dy + dy) >= h) {
		stat.big++;                        /* Scrolled more than one screen in a frame: no blit */
	} else if (!move_pending(d, &r, dy)) {
		stat.pending++;                    /* See "Pending Render Areas" section */
	} else if (!shift_ready()) {
		stat.not_ready++;
	} else {
		stat.shifted++;
		g->shift_dy += dy;
		goto moved;
	}
	/* For any fallback above, skip blitting and let LVGL render the full list */
	if (inv_off) {
		lv_display_enable_invalidation(d, true);
		inv_off = false;
	}
	g->pend_top = g->pend_bottom = 0;
	g->shift_dy = 0;
	return;
moved:
	if (dy > 0) {                              /* Content moves up; dy lines enter at bottom */
		g->pend_bottom = MIN(h, g->pend_bottom + dy);
		g->pend_top = MAX(0, g->pend_top - dy);
	} else {
		g->pend_top = MIN(h, g->pend_top - dy);
		g->pend_bottom = MAX(0, g->pend_bottom + dy);
	}
	if (!inv_off) {
		lv_display_enable_invalidation(d, false);   /* Suppress full-list invalidation */
		inv_off = true;
	}
	refresh_soon(d);
}
```

Each fallback branch has its own counter (`jump` / `hidden` / `big` / `pending` / `not_ready`) for subsequent performance profiling.

`LV_EVENT_SCROLL` is emitted inside `lv_obj_scroll_by_raw()` **before** the final `lv_obj_invalidate(obj)`. Disabling invalidation inside the callback prevents LVGL's subsequent full-list invalidation from taking effect. The invalidation toggle is reference-counted (`false` increments, `true` decrements), so calls must be paired.

## Refresh Start

```c
static void add_strips(lv_event_t *e)          /* LV_EVENT_REFR_START */
{
	lv_display_t *d = lv_display_get_default();

	if (inv_off) {
		lv_display_enable_invalidation(d, true);   /* Re-enable; newly exposed strips need invalidation */
		inv_off = false;
	}
	for (int i = 0; i < GRIDS; i++) {
		struct ui_grid *g = registry[i];
		lv_area_t r, a;

		if (g == NULL || (g->pend_top == 0 && g->pend_bottom == 0 && g->shift_dy == 0)) {
			continue;
		}
		lv_obj_get_coords(g->obj, &r);
		if (g->shift_dy != 0 && shift_rows(r.y1, lv_area_get_height(&r), g->shift_dy) != 0) {
			stat.failed++;                     /* Blit failed: fall back to full-list render */
			lv_inv_area(d, &r);
		} else {
			if (g->pend_top > 0) {
				a = r;
				a.y2 = r.y1 + g->pend_top - 1;
				lv_inv_area(d, &a);
			}
			if (g->pend_bottom > 0) {
				a = r;
				a.y1 = r.y2 - g->pend_bottom + 1;
				lv_inv_area(d, &a);
			}
		}
		g->pend_top = g->pend_bottom = 0;
		g->shift_dy = 0;
	}
}
```

This callback is registered on the display object's `LV_EVENT_REFR_START`. `REFR_START` fires at the beginning of `lv_refr_now` before LVGL collects dirty regions, so the `lv_inv_area` calls here are rendered within the same refresh pass.

The blit is deferred out of the scroll event for two reasons:

- Touch sampling rate exceeds the display refresh rate, so multiple scroll events can occur within one frame, while each G2D invocation carries roughly 1.2 ms of fixed overhead.
- The framebuffer is actively scanned out by the display engine, so each in-place modification can introduce tearing seams (see next section).

At the start of each `ui_run` iteration, `ui_grids_scroll_flush()` is called: it re-enables invalidation and triggers a refresh if any unprocessed shift remains. Otherwise, if invalidation stayed disabled without a refresh occurring, normal render requests elsewhere would also be dropped.

## shift_rows()

`shift_rows()` resides in `gfx/shift.c` and handles the G2D blit. Below is the downward-scroll path (content moving up):

```c
int shift_rows(int y, int h, int dy)
{
	int n = dy < 0 ? -dy : dy, moved = h - n, first_new, ret;
	struct g2d_surface f, b;
	struct g2d_rect src, dst, strip;
	size_t bytes;

	if (!shift_ready() || n == 0 || moved <= 0 || y < 0 || y + h > (int)fb_h) {
		return -EINVAL;
	}
	bytes = (size_t)moved * stride;
	if (dy < 0) {
		/* Scroll up: content moves down, see next section */
		...
	} else {
		surfaces(&f, &b);
		sys_cache_data_flush_range(fb + (size_t)(y + n) * stride, bytes); /* Flush CPU-written lines to DRAM */
		display_sunxi_wait_vsync(disp, 40);                               /* Wait for vertical blanking */
		src = (struct g2d_rect){0, y + n, fb_w, moved};
		dst = (struct g2d_rect){0, y, fb_w, moved};
		ret = g2d_blit(g2d, &f, &src, &f, &dst, G2D_ROTATE_0, G2D_FLAG_NO_CACHE_OPS);
		first_new = y + moved;
	}
	if (ret == 0) {
		strip = (struct g2d_rect){0, first_new, fb_w, n};
		g2d_fill(g2d, &f, &strip, PAGE_COLOR);            /* Fill exposed strip with background color */
	}
	sys_cache_data_invd_range(fb + (size_t)y * stride, (size_t)h * stride);

	return ret;
}
```

Cache maintenance is performed at three points:

- Before blitting: flush lines written by the CPU that still reside in D-cache so G2D reads up-to-date data.
- `G2D_FLAG_NO_CACHE_OPS`: prevents the G2D driver from flushing/invalidating the entire region, leaving cache management to the caller.
- After blitting: invalidate before the CPU reads the region (LVGL partial rendering reads the background) so the CPU fetches the updated data from DRAM.

# Smearing During Fast Scrolling

After implementing the G2D blit, testing revealed smearing artifacts during rapid scrolling.

The display engine continuously scans out the framebuffer from top to bottom. Modifying pixels in place during scanout causes lines above the scanline to read pre-blit data and lines below to read post-blit data, creating a seam that appears as ghosting during fast scrolling.

```mermaid
flowchart TB
    subgraph "Framebuffer modified during scanout"
    S1["Above scanline: reads pre-blit pixels"]
    S2["── Scanline ──"]
    S3["Below scanline: reads post-blit pixels"]
    S1 --- S2 --- S3
    end
```

## Aligning to Vertical Blanking

The display driver already had `display_wait_vsync()`, which needed to be exported:

```c
int display_sunxi_wait_vsync(const struct device *dev, uint32_t timeout_ms)
{
	ARG_UNUSED(dev);

	return display_wait_vsync(timeout_ms);
}
```

G2D copies a 1024x600-scale region faster than the display engine scans out the same area. Starting from vsync and copying top-to-bottom ensures the copy front neither overtakes nor is overtaken by the scanline. Throughout scanout, the display reads either entirely old content or entirely new content.

## Scrolling Up

Top-to-bottom blitting works when content moves upward (scrolling down): source rows lie below destination rows, so reads precede writes.

When content moves downward (scrolling up), source rows lie above destination rows, and a top-to-bottom blit overwrites unread source rows. Testing overlapping G2D blits confirmed that upward moves produce correct results while downward moves duplicate portions of rows.

Therefore, when scrolling up, the lines to move are first copied to a bounce buffer, and after vsync arrives, copied back from the bounce buffer into the framebuffer:

```c
if (dy < 0) {
	if (bounce_size < bytes) {
		shift_release();
		bounce = aligned_alloc(64, bytes);
		if (bounce == NULL) {
			return -ENOMEM;
		}
		bounce_size = bytes;
		/* Bounce buffer is written only by G2D; clean/inv dirty CPU cache lines so they do not later overwrite G2D output */
		sys_cache_data_flush_and_invd_range(bounce, bytes);
	}
	surfaces(&f, &b);
	/* Framebuffer -> bounce buffer: independent of scanout, execute immediately */
	sys_cache_data_flush_range(fb + (size_t)y * stride, bytes);
	src = (struct g2d_rect){0, y, fb_w, moved};
	dst = (struct g2d_rect){0, 0, fb_w, moved};
	ret = g2d_blit(g2d, &f, &src, &b, &dst, G2D_ROTATE_0, G2D_FLAG_NO_CACHE_OPS);
	if (ret != 0) {
		return ret;
	}
	/* Wait for vsync, then bounce buffer -> framebuffer shifted down by n lines */
	display_sunxi_wait_vsync(disp, 40);
	src = (struct g2d_rect){0, 0, fb_w, moved};
	dst = (struct g2d_rect){0, y + n, fb_w, moved};
	ret = g2d_blit(g2d, &b, &src, &f, &dst, G2D_ROTATE_0, G2D_FLAG_NO_CACHE_OPS);
	first_new = y;
}
```

Flow for both directions:

```mermaid
flowchart TB
    subgraph ScrollDown["Scroll Down (content moves up, enters from bottom)"]
    U1[wait vsync] --> U2["Single in-place G2D blit<br/>read before write"]
    U2 --> U3[Fill exposed bottom strip]
    end
    subgraph ScrollUp["Scroll Up (content moves down, enters from top)"]
    D1["G2D: framebuffer → bounce buffer<br/>(scanout-independent, run immediately)"] --> D2[wait vsync]
    D2 --> D3["G2D: bounce buffer → framebuffer<br/>shifted down by n lines"]
    D3 --> D4[Fill exposed top strip]
    end
```

The bounce buffer is allocated on the first upward scroll using `aligned_alloc(64, ...)` to satisfy G2D alignment constraints, and released via `shift_release()` when entering the playback page. Free memory during video playback is roughly 3 MB.

## Background Fill

After blitting, the exposed strip still holds stale content from its previous position because blitting does not clear the source region. Before LVGL finishes rendering, if the scanline passes through this strip, misaligned content would appear. Thus, the exposed strip is immediately filled with the page background color after the blit:

```c
if (ret == 0) {
	strip = (struct g2d_rect){0, first_new, fb_w, n};
	g2d_fill(g2d, &f, &strip, PAGE_COLOR);   /* 0xff0b0f14, matching page background */
}
```

As a result, the exposed strip displays the background color for at most one frame.

G2D writes 0 (transparent black) for pixels with alpha 0. Transparent pixels in the UI layer are already 0, so pre- and post-blit values match without leaving ghosting. For the same reason, the pixel-by-pixel comparison described later cannot rely on alpha alone.

# Reducing Rendering Cost for Newly Exposed Regions

## Windowing

The list holds up to 100 cards, each with 6 child widgets. Creating all of them exceeds the LVGL heap capacity and makes layout traversal prohibitively slow. Widgets are therefore created only for rows within one card height above and below the viewport; out-of-range rows are destroyed and their covers returned to the cache:

```c
static void window_rows(struct ui_grid *g, int *first, int *last)
{
	int row_h = ui_card_height() + MARGIN;
	int top = lv_obj_get_scroll_y(g->obj), vh = lv_obj_get_height(g->obj);
	int rows = (g->built + CARD_COLS - 1) / CARD_COLS;

	*first = MAX(0, (top - row_h) / row_h);
	*last = MIN(rows - 1, (top + vh + row_h) / row_h);
}

/* ui_grid_sync() */
for (int i = 0; i < g->built; i++) {
	int row = i / CARD_COLS;
	struct ui_card *c = &g->cards[i];

	if (row >= first && row <= last) {
		if (c->obj == NULL && app_video(g->list, i, &v)) {
			card_build(g, i, &v);
			changed = true;
		}
	} else if (c->obj != NULL && (row < first - 1 || row > last + 1)) {
		card_destroy(c);
		changed = true;
	}
}
```

The destruction boundary extends one row farther (`first - 1`, `last + 1`) than the creation boundary to avoid thrashing widgets when scrolling back and forth near an edge.

## Cover Format

Covers are JPEGs decoded by the video engine into NV12. Previously, the CPU converted them to RGB565 before handing them to LVGL for blending. Because LVGL's render target is ARGB8888, every RGB565 pixel had to be expanded prior to blending.

Cover buffers now use XRGB8888 directly (`COVER_STRIDE 960`, 64-byte aligned), allowing LVGL to copy in the native format. NV12-to-XRGB8888 conversion and scaling are performed in a single `g2d_blit`, with a CPU implementation as fallback:

```c
static void to_xrgb(const struct vdec_frame *f, uint32_t *out)
{
	static const struct device *const g2d = DEVICE_DT_GET(DT_NODELABEL(g2d));

	if (device_is_ready(g2d)) {
		struct g2d_surface src = {
			.format = G2D_PIXFMT_NV12, .width = f->width, .height = f->height,
			.plane = {(void *)f->plane[0], (void *)f->plane[1]},
			.pitch = {f->stride[0], f->stride[1]},
		};
		struct g2d_surface dst = {
			.format = G2D_PIXFMT_XRGB8888, .width = COVER_STRIDE / 4, .height = COVER_H,
			.plane = {out}, .pitch = {COVER_STRIDE},
		};
		struct g2d_rect sr = {0, 0, f->width, f->height}, dr = {0, 0, COVER_W, COVER_H};

		if (g2d_blit(g2d, &src, &sr, &dst, &dr, G2D_ROTATE_0, G2D_FLAG_YUV_FULL_RANGE) == 0) {
			return;
		}
	}
	to_xrgb_c(f, out);                      /* Fallback: per-pixel CPU conversion */
}
```

JPEGs unsupported by the video engine (such as 4:4:4) are software-decoded with tjpgd. In the tjpgd callback, pixel byte order is B, G, R; an earlier implementation had the order reversed, inverting colors on some images:

```c
((uint32_t *)s->out)[y * s->stride + x] =
	0xff000000U | (uint32_t)p[2] << 16 | (uint32_t)p[1] << 8 | p[0];
```

## Rounded Corners

Cards originally used `clip_corner` for rounded corners, which causes LVGL to render the entire card into a temporary layer before clipping, adding roughly 10% overhead per frame.

Instead, two 10x10 A8 corner masks recolored to the page background color are overlaid on the upper corners of each cover. This achieves identical visual output without allocating temporary layers:

```c
#define CORNER		10
#define CORNER_STRIDE	16
static uint8_t corner_px[2][CORNER_STRIDE * CORNER] __aligned(4);
static lv_image_dsc_t corner_dsc[2];

static void corners_init(void)
{
	for (int y = 0; y < CORNER; y++) {
		for (int x = 0; x < CORNER; x++) {
			float dx = x + 0.5f - CORNER, dy = y + 0.5f - CORNER;
			float a = sqrtf(dx * dx + dy * dy) - CORNER + 0.5f;   /* 0 inside circle, 1 outside */
			uint8_t v = a <= 0.0f ? 0 : (a >= 1.0f ? 255 : (uint8_t)(a * 255.0f));

			corner_px[0][y * CORNER_STRIDE + x] = v;                  /* Top-left */
			corner_px[1][y * CORNER_STRIDE + CORNER - 1 - x] = v;     /* Top-right, mirrored */
		}
	}
	for (int k = 0; k < 2; k++) {
		corner_dsc[k] = (lv_image_dsc_t){
			.header = {.magic = LV_IMAGE_HEADER_MAGIC, .cf = LV_COLOR_FORMAT_A8,
				   .w = CORNER, .h = CORNER, .stride = CORNER_STRIDE},
			.data_size = sizeof(corner_px[k]),
			.data = corner_px[k],
		};
	}
}

/* card_build(), overlaid on top of the cover */
for (int k = 0; k < 2; k++) {
	lv_obj_t *m = lv_image_create(o);

	lv_obj_remove_flag(m, LV_OBJ_FLAG_CLICKABLE);
	lv_image_set_src(m, &corner_dsc[k]);
	lv_obj_set_pos(m, k ? CARD_W - CORNER : 0, 0);
	lv_obj_set_style_image_recolor(m, C_BG, 0);
	lv_obj_set_style_image_recolor_opa(m, LV_OPA_COVER, 0);
}
```

## Glyph Cache

Titles are rasterized in real time using TinyTTF. When a new row enters the screen, dozens of characters must be rendered, so cache hit rate determines the row's rendering time. TinyTTF's cache size is measured in glyph count rather than bytes:

```c
/* One screen of cards uses ~150 distinct medium-size glyphs and fewer in other sizes */
#define GLYPH_CACHE_S	160
#define GLYPH_CACHE_M	320
#define GLYPH_CACHE_L	64

ui_font_s = make(18, GLYPH_CACHE_S);
ui_font_m = make(22, GLYPH_CACHE_M);
ui_font_l = make(28, GLYPH_CACHE_L);
```

A cache that is too small causes repeated rasterization, while one that is too large consumes excessive heap. Note that with an unbounded cache, LVGL heap usage grows continuously during scrolling, exhibiting symptoms indistinguishable from a memory leak. Fixed sizes are therefore chosen based on the number of distinct glyphs visible in a screen of cards.

## Scrollbar

```c
lv_obj_set_scrollbar_mode(g->obj, LV_SCROLLBAR_MODE_OFF);
```

The scrollbar is drawn inside the list area and gets copied along with the pixels during blitting, leaving ghost trails on screen. Its fade transition animation also introduces another issue, covered in the "Scrollbar Transition Animation" section.

# Verification

To verify the correctness of the blit path, a pixel-by-pixel comparison was added to the self-test:

1. Automatically scroll the first page downward in steps of 48 px every 250 ms.
2. Print frame duration and scroll event statistics on each step.
3. After scrolling completes, wait until all covers finish loading (`cover_pending() == 0`), then capture framebuffer snapshot A.
4. Force a full-area re-render and capture snapshot B.
5. Compare A and B pixel-by-pixel and print the count of differing pixels.

The difference count must be 0. The first test run showed 125,176 / 628,736 differing pixels. Investigation revealed that additional covers finished loading between snapshots A and B, meaning the two snapshots did not represent the same state. After adding the requirement to wait for all covers to finish loading, the difference dropped to 0.

`lv_obj_scroll_by()` cannot be used in the self-test because it emits `SCROLL_BEGIN` / `SCROLL_END`, whose state changes invalidate the entire object and bypass scroll blitting. `lv_obj_scroll_by_raw()` must be used instead, matching the path triggered by finger dragging:

```c
void ui_home_scroll(int dy)
{
	...
	lv_obj_scroll_by_raw(g->obj, 0, -step);
}
```

# Slow Refresh Analysis

After applying the changes above, testing showed occasional stuttering during rapid scrolling. Diagnostic counters and logging were added (Kconfig `BILI_SCROLL_LOG`, disabled by default):

```c
static void add_strips(lv_event_t *e)
{
	refr_start_ms = k_uptime_get_32();
	...  /* blit + invalidate exposed strips */
	if (IS_ENABLED(CONFIG_BILI_SCROLL_LOG)) {
		dirty_areas = dirty_px = 0;
		for (uint32_t k = 0; k < d->inv_p; k++) {
			if (!d->inv_area_joined[k]) {
				dirty_areas++;
				dirty_px += lv_area_get_width(&d->inv_areas[k]) *
					    lv_area_get_height(&d->inv_areas[k]);
			}
		}
	}
}

static void note_refresh(lv_event_t *e)        /* LV_EVENT_REFR_READY; prints only when duration > 40 ms */
{
	if (IS_ENABLED(CONFIG_BILI_SCROLL_LOG)) {
		uint32_t total = k_uptime_get_32() - refr_start_ms;

		if (total > 40) {
			printk("scroll: dirty %u areas %u px, refresh %u ms (shift %u ms for %u rows) "
			       "moved %u jump %u hidden %u far %u pending %u failed %u\n",
			       dirty_areas, dirty_px, total, shift_ms, shift_steps,
			       stat.shifted, stat.jump, stat.hidden, stat.big, stat.pending, stat.failed);
		}
		shift_ms = shift_steps = 0;
	}
}
```

Sample log output:

```
scroll: dirty 2 areas 628736 px, refresh 133 ms (shift 14 ms for 52 rows) moved 758 jump 0 hidden 0 far 0 pending 7 failed 0
```

Log interpretation:

- The dirty area is 628,736 pixels—the entire list area—while the blit took only 14 ms. The bottleneck was not the blit; the entire list had been invalidated.
- `pending` kept incrementing, pointing to the issue analyzed in the next section.
- When shift takes 20–37 ms, dirty area spans tens of thousands to 200k pixels, and refresh takes 40–80 ms, behavior is normal; the remaining time is spent rendering newly exposed strips.

Sampling profiling was also added: the main thread's saved PC was sampled every 2 ms and mapped to functions via `addr2line`. Roughly half the samples fell into the PC=0 bucket (captured while the thread was running without a saved context). Thus the profiler only showed that memcpy and cache flushing were not dominant, without pinpointing the exact culprit. Root-cause attribution relied on the dirty-area logs and the stack trace described below.

# Pending Render Areas

In the first round of logs, `pending` incremented nearly every frame alongside many records showing 0 shifted rows and refresh times exceeding 100 ms.

The cause lay in `scrolled()`: if other pending render areas already existed inside the list when a scroll occurred (for example, a cover image finishing load and invalidating its card), blitting was aborted in favor of a full-list render. Otherwise, after blitting, those pending coordinates would no longer match the shifted screen content. During rapid scrolling, covers arrived continuously, triggering this fallback on almost every frame and rendering scroll blitting ineffective.

The fix is to avoid aborting the blit and instead shift the pending areas along with the screen content. LVGL stores pending render regions in `d->inv_areas[]`, where `d->inv_area_joined[i]` indicates an entry already merged into another region and should be ignored. Before blitting, regions wholly inside the list are translated by `-dy` and clipped. Only if any region extends beyond the list bounds does it fall back to full-list rendering:

```c
static bool move_pending(lv_display_t *d, const lv_area_t *r, int dy)
{
	/* Pass 1: check only, do not modify. Abort if any region extends outside the list */
	for (uint32_t i = 0; i < d->inv_p; i++) {
		lv_area_t x;

		if (!d->inv_area_joined[i] && lv_area_intersect(&x, &d->inv_areas[i], r) &&
		    !lv_area_is_in(&d->inv_areas[i], r, 0)) {
			return false;
		}
	}
	/* Pass 2: all regions are inside the list; translate and clip */
	for (uint32_t i = 0; i < d->inv_p; i++) {
		lv_area_t *a = &d->inv_areas[i], x;

		if (d->inv_area_joined[i] || !lv_area_intersect(&x, a, r)) {
			continue;
		}
		a->y1 -= dy;
		a->y2 -= dy;
		if (!lv_area_intersect(a, a, r)) {
			d->inv_area_joined[i] = 1;     /* Scrolled out of list bounds; no render needed */
		}
	}

	return true;
}
```

Splitting into two passes prevents partial modification before discovering a fallback is required.

After this change, `pending` dropped from nearly 200 to 0.

# Source of Full-List Invalidations

Once `pending` fallbacks were eliminated, logs still showed occasional refreshes covering all 628,736 pixels. At those times `inv_off` was 0—meaning execution was outside the application's invalidation-disabled window—and `pending`, `far`, and `jump` did not increment. The source of these invalidations needed to be identified.

An `LV_EVENT_INVALIDATE_AREA` callback was registered on the display object to print the return-address chain whenever an invalidated region had width ≥ 1000 and height ≥ 500. The build temporarily enabled `-DCONFIG_FRAME_POINTER=y` for this diagnosis. Zephyr's `arch_stack_walk` could only unwind 1–3 frames in this context and pointed to `main`, so `fp[-1]` (return address) and `fp[-2]` (caller frame pointer) were walked manually and resolved with `addr2line`:

```c
static void big_inv(lv_event_t *e)                    /* LV_EVENT_INVALIDATE_AREA */
{
	const lv_area_t *a = lv_event_get_param(e);
	static int n;

	if (lv_area_get_width(a) >= 1000 && lv_area_get_height(a) >= 500 && n < 40) {
		uintptr_t *fp = __builtin_frame_address(0);

		n++;
		printk("big invalidate %d,%d..%d,%d inv_off %d:", (int)a->x1, (int)a->y1,
		       (int)a->x2, (int)a->y2, inv_off);
		for (int i = 0; i < 14 && fp != NULL && ((uintptr_t)fp & 3) == 0 && fp[-1] != 0; i++) {
			printk(" %lx", (unsigned long)fp[-1]);
			if (fp[-2] <= (uintptr_t)fp) {
				break;
			}
			fp = (uintptr_t *)fp[-2];
		}
		printk("\n");
	}
}
```

Serial output:

```
big invalidate 0,124..1023,737 inv_off 0: 40039512 40018cd4 4005c0e2 4004f5c2 4004f538 4005464a ...
```

Resolved via `addr2line -f -e zephyr.elf` against the ELF from the same build:

```
lv_display_send_event
lv_inv_area
lv_obj_invalidate_area
lv_obj_invalidate
lv_obj_refresh_style
update_obj_state
lv_obj_remove_state              <- removes LV_STATE_SCROLLED
lv_obj_event_base
lv_indev_scroll_throw_handler    <- fling ends
```

When LVGL handles `SCROLL_BEGIN` / `SCROLL_END` in `lv_obj.c`, it adds and removes `LV_STATE_SCROLLED`:

```c
else if(code == LV_EVENT_SCROLL_BEGIN) {
    lv_obj_add_state(obj, LV_STATE_SCROLLED);
}
else if(code == LV_EVENT_SCROLL_END) {
    lv_obj_remove_state(obj, LV_STATE_SCROLLED);
    ...
}
```

Following the state change, `update_obj_state()` invokes `lv_obj_refresh_style()`, invalidating the entire object internally within LVGL rather than in application code.

## PREPROCESS

LVGL event callbacks can carry the `LV_EVENT_PREPROCESS` flag. Callbacks with this flag run before the class's default handler, while those without it run afterward. Invalidation can therefore be disabled before the default handler and re-enabled right after:

```c
/*
 * LVGL toggles LV_STATE_SCROLLED on the list at scroll start/end, refreshing styles
 * and causing a full-list re-render (100+ ms at fling end). Since the list defines
 * no style for that state, invalidation can simply be suppressed across the state change.
 */
static void state_guard_on(lv_event_t *e)      /* Before default handler: disable invalidation */
{
	lv_display_enable_invalidation(lv_display_get_default(), false);
}

static void state_guard_off(lv_event_t *e)     /* After default handler: enable invalidation */
{
	lv_display_enable_invalidation(lv_display_get_default(), true);
}

/* ui_grid_create() */
if (IS_ENABLED(CONFIG_BILI_SCROLL_SHIFT)) {
	lv_obj_add_event_cb(g->obj, state_guard_on,  LV_EVENT_SCROLL_BEGIN | LV_EVENT_PREPROCESS, NULL);
	lv_obj_add_event_cb(g->obj, state_guard_on,  LV_EVENT_SCROLL_END   | LV_EVENT_PREPROCESS, NULL);
	lv_obj_add_event_cb(g->obj, state_guard_off, LV_EVENT_SCROLL_BEGIN, NULL);
	lv_obj_add_event_cb(g->obj, state_guard_off, LV_EVENT_SCROLL_END,   NULL);
}
```

Two separate callbacks are required because `lv_event_get_code()` masks off the `PREPROCESS` bit (`return e->code & ~LV_EVENT_PREPROCESS`), making it impossible to distinguish pre- and post-processing inside a single handler.

Because the invalidation toggle is reference-counted, balanced pre/post calls nest cleanly with the `inv_off` toggle controlled by `scrolled()`.

# Scrollbar Transition Animation

Further testing showed most refreshes returning to normal, yet a small number of full-list invalidations persisted. Stack traces pointed to `trans_anim_cb`, the style transition animation:

```
anim_timer → trans_anim_cb → lv_obj_refresh_style → lv_obj_invalidate
```

The default theme defines two styles for the scrollbar part (`LV_PART_SCROLLBAR`): `bg_opa = 40%` in the normal state and `bg_opa = 100%` under `LV_STATE_SCROLLED`, complete with a transition animation (`scrollbar` and `scrollbar_scrolled` in `lv_theme_default.c`). Even with scrollbar mode set to `OFF`, the transition animation still launches on state changes, and each animation step invalidates the entire object.

The fix makes the scrollbar part share an identical style across both states and clears its transition. Local styles (`lv_obj_set_style_*`) take precedence over theme styles, so setting them on both states resolves the mismatch:

```c
for (int st = 0; st < 2; st++) {
	lv_style_selector_t sel = LV_PART_SCROLLBAR | (st ? LV_STATE_SCROLLED : 0);

	lv_obj_set_style_bg_opa(g->obj, LV_OPA_TRANSP, sel);
	lv_obj_set_style_transition(g->obj, NULL, sel);
}
```

Once both states have identical styles, `update_obj_state()` detects no difference, returns immediately, and neither spawns a transition animation nor triggers invalidation.

```mermaid
flowchart TD
    A["Fling end / Scroll begin"] --> B{"LV_STATE_SCROLLED change"}
    B -->|Default| C[refresh_style]
    C --> D[Full-list invalidation]
    C --> E["Scrollbar transition anim<br/>invalidates full list per step"]
    B -->|Modified| F["PREPROCESS: disable invalidation"]
    F --> G[State change triggers no invalidation]
    B -->|Modified| H["Identical scrollbar styles in both states<br/>no transition"]
```

# Results

|                          | Before              | After                                   |
| ------------------------ | ------------------- | --------------------------------------- |
| CPU time per scroll step | ~354 ms             | ~30 ms                                  |
| Dirty area during scroll | 628,736 px          | Tens of thousands to 200k px            |
| Fast-scroll smearing     | Present             | None                                    |
| `pending` fallbacks      | Nearly 200          | 0                                       |
| Slow refreshes (>40 ms)  | 90–180 ms, frequent | 40–80 ms, proportional to exposed lines |

Pixel-by-pixel comparison against full-area re-rendering showed 0 differing pixels, and scrolling remained smooth in the final test round.

# Related Files

- `zephyr-components/bilibili-tv/src/ui/ui_card.c`: windowed grid, scroll events, `move_pending`, `state_guard`, diagnostic logging
- `zephyr-components/bilibili-tv/src/gfx/shift.c`: G2D blit (vsync alignment, bounce buffer, background fill)
- `zephyr-components/bilibili-tv/src/ui/cover.c`: XRGB8888 cover cache and G2D format conversion
- `zephyr-components/bilibili-tv/src/ui/fonts.c`: glyph cache sizing
- `zephyr/drivers/display/sunxi/display_sunxi.c`: `display_sunxi_wait_vsync()`
- Kconfig: `BILI_SCROLL_SHIFT` (scroll blit), `BILI_COVER_G2D` (G2D cover conversion), `BILI_SCROLL_LOG` (slow-refresh logging and profiling)
