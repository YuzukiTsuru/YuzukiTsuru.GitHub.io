---
title: Fixing WordPress Automatic Caching of CSS and JS Files
tags: [Web]
date: 2019-03-03 00:00:00
---

Skipping the backstory—I spent an entire afternoon blaming the CDN and purging its cache, only to discover WordPress was responsible.

Let's get straight to the point.

First, inspect how WordPress loads static files:

<blockquote>
  File: <a href="https://developer.wordpress.org/reference/functions/get_stylesheet_uri/" title="wp-includes/theme.php">wp-includes/theme.php</a>
</blockquote>

```php
function get_stylesheet_uri() {
    $stylesheet_dir_uri = get_stylesheet_directory_uri();
    $stylesheet_uri     = $stylesheet_dir_uri . '/style.css';
    return apply_filters( 'stylesheet_uri', $stylesheet_uri, $stylesheet_dir_uri );
}
```

<del>Why does WordPress use URI instead of a straightforward URL</del> (frustrated aside)

It simply returns a CSS file path, which looks normal. Let's look elsewhere.

Check where <code>get_stylesheet_uri()</code> is invoked in the theme template files.

<blockquote>
  File: <a href="https://github.com/mashirozx/Sakura/blob/23570d70042980d3e2d45c9711bd9a6ebbc2544a/functions.php#L179" title="functions.php line 79">functions.php line 79</a>
</blockquote>

```php
if (akina_option('app_no_jsdelivr_cdn')) {
wp_enqueue_style( 'saukra_css', get_stylesheet_uri(), array(), SAKURA_VERSION );
wp_enqueue_script( 'app', get_template_directory_uri() . '/js/sakura-app.js', array(), SAKURA_VERSION, true );
```

Found the root cause: the theme template passes a static version constant (`SAKURA_VERSION`), not WordPress core itself.

The fix is straightforward: append a timestamp to the version parameter during development:

```php
if (akina_option('app_no_jsdelivr_cdn')) {
wp_enqueue_style( 'saukra_css', get_stylesheet_uri(), array(), SAKURA_VERSION.time() );
wp_enqueue_script( 'app', get_template_directory_uri() . '/js/sakura-app.js', array(), SAKURA_VERSION, true );
```

That resolves the caching issue cleanly.

Remember to revert this change once development is complete.
