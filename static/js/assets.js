// Cache-busting for files the app loads itself. index.html, as Hugo renders it (layouts/home.html), sets
// window.__v = {path: content hash} for every data file, stylesheet and image; asking for path?v=hash means a browser
// never keeps an old copy after an update. Served as plain files (pipeline serve) there is no map and paths stay bare.
// Paths are relative to the site root (the page), e.g. "img/sprites/landmarks/535.webp".
export const asset = (path) => (window.__v?.[path] ? `${path}?v=${window.__v[path]}` : path);
