// Zobbly Service Worker — Instagram-style Persistent Disk Cache
// - App Shell (HTML/JS/CSS): Stale-While-Revalidate (instant 0ms launch)
// - Images & Thumbnails: Cache-First (zero re-download on reopen, max 250 entries)
// - API / Socket.IO: Bypass (managed by ZobblyCache delta sync & hard-delete purge)

const SHELL_CACHE = 'zobbly-shell-v3';
const MEDIA_CACHE = 'zobbly-media-v1';
const MAX_MEDIA_ENTRIES = 250;

const SHELL_URLS = [
    './',
    './index.html',
    './script1.js?v=185'
];

self.addEventListener('install', (event) => {
    self.skipWaiting();
    event.waitUntil(
        caches.open(SHELL_CACHE)
            .then((cache) => cache.addAll(SHELL_URLS).catch(() => {}))
    );
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys().then((keys) =>
            Promise.all(
                keys
                    .filter((k) => k !== SHELL_CACHE && k !== MEDIA_CACHE)
                    .map((k) => caches.delete(k))
            )
        ).then(() => self.clients.claim())
    );
});

function isImageRequest(request, url) {
    if (request.destination === 'image') return true;
    const path = url.pathname.toLowerCase();
    if (/\.(png|jpg|jpeg|webp|gif|svg|ico)$/.test(path)) return true;
    const host = url.hostname.toLowerCase();
    return (
        host.includes('img.youtube.com') ||
        host.includes('i.ytimg.com') ||
        host.includes('flagcdn.com') ||
        host.includes('i.ibb.co') ||
        (host.includes('res.cloudinary.com') && !/\.(mp4|mov|webm|m3u8)$/.test(path)) ||
        host.includes('images.unsplash.com') ||
        host.includes('plus.unsplash.com')
    );
}

async function trimCache(cacheName, maxItems) {
    try {
        const cache = await caches.open(cacheName);
        const keys = await cache.keys();
        if (keys.length > maxItems) {
            const toDelete = keys.slice(0, keys.length - maxItems);
            await Promise.all(toDelete.map((req) => cache.delete(req)));
        }
    } catch (e) {}
}

self.addEventListener('fetch', (event) => {
    const request = event.request;
    if (request.method !== 'GET') return;

    const url = new URL(request.url);

    // Never intercept API calls, Socket.IO, Firebase, or YouTube embeds/streams
    if (
        url.pathname.includes('/api/') ||
        url.pathname.includes('/socket.io/') ||
        url.hostname.includes('zobbly.onrender.com') ||
        url.hostname.includes('youtube.com') ||
        url.hostname.includes('youtube-nocookie.com') ||
        url.hostname.includes('googlevideo.com') ||
        url.hostname.includes('gstatic.com')
    ) {
        return;
    }

    // 1. Images & thumbnails: Cache-First (Instagram Glide/Fresco style)
    if (isImageRequest(request, url)) {
        event.respondWith(
            caches.open(MEDIA_CACHE).then(async (cache) => {
                const cached = await cache.match(request);
                if (cached) return cached;
                try {
                    const response = await fetch(request);
                    if (response && (response.ok || response.type === 'opaque')) {
                        cache.put(request, response.clone()).then(() => trimCache(MEDIA_CACHE, MAX_MEDIA_ENTRIES)).catch(() => {});
                    }
                    return response;
                } catch (e) {
                    return cached || Response.error();
                }
            })
        );
        return;
    }

    const isSameOrigin = url.origin === self.location.origin;

    // 2. HTML navigation / index.html: Network-First (never trap users on stale UI versions!)
    const isHtml = request.mode === 'navigate' || url.pathname === '/' || url.pathname.endsWith('.html');
    if (isSameOrigin && isHtml) {
        event.respondWith(
            caches.open(SHELL_CACHE).then(async (cache) => {
                try {
                    const response = await fetch(request);
                    if (response && response.ok) {
                        cache.put(request, response.clone()).catch(() => {});
                    }
                    return response;
                } catch (e) {
                    return (await cache.match(request)) || (await cache.match('./index.html')) || Response.error();
                }
            })
        );
        return;
    }

    // 3. Versioned JS/CSS & static CDN assets: Stale-While-Revalidate (0ms launch)
    const isStaticCdn = url.hostname.includes('cdnjs.cloudflare.com') || url.hostname.includes('fonts.googleapis.com') || url.hostname.includes('fonts.gstatic.com');
    if (isSameOrigin || isStaticCdn) {
        event.respondWith(
            caches.open(SHELL_CACHE).then(async (cache) => {
                const cached = await cache.match(request);
                const networkPromise = fetch(request)
                    .then((response) => {
                        if (response && (response.ok || response.type === 'opaque')) {
                            cache.put(request, response.clone()).catch(() => {});
                        }
                        return response;
                    })
                    .catch(() => cached);
                return cached || networkPromise;
            })
        );
    }
});

// Synchronized delete eviction from Service Worker disk cache
self.addEventListener('message', (event) => {
    const data = event.data || {};
    if (data.type === 'DELETE_MEDIA_URLS' && Array.isArray(data.urls)) {
        event.waitUntil(
            caches.open(MEDIA_CACHE).then((cache) =>
                Promise.all(
                    data.urls
                        .filter(Boolean)
                        .map((u) => cache.delete(u, { ignoreVary: true }).catch(() => {}))
                )
            )
        );
    } else if (data.type === 'CLEAR_ALL_CACHES') {
        event.waitUntil(
            caches.keys().then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
        );
    }
});
