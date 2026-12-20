---
title: Configuring Taobao Registry Mirrors for npm and Yarn
tags: [JavaScript]
date: 2021-03-05 00:00:00
---

NPM:

```
npm config set registry https://registry.npm.taobao.org
npm config set disturl https://npm.taobao.org/dist
npm config set electron_mirror https://npm.taobao.org/mirrors/electron/
```

YARN:

```
yarn config set registry https://registry.npm.taobao.org
yarn config set disturl https://npm.taobao.org/dist
yarn config set electron_mirror https://npm.taobao.org/mirrors/electron/
```
