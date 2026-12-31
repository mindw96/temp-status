// Explicit allowlist shared by the Worker bundle and Render's static response cache.
export const STATIC_ASSETS = new Set([
  '/index.html', '/design-system.css', '/styles.css', '/polling.css', '/design-classic.css',
  '/manifest.webmanifest', '/apple-touch-icon.png', '/icon-192.png', '/icon-512.png', '/icon-maskable-512.png',
  '/theme.js', '/install.js', '/motion.css', '/motion.js', '/lab-users.js', '/app.js', '/gpu-jobs.js', '/live.js',
  '/compact.css', '/mobile.css', '/mobile.js', '/storage.css', '/storage.js',
  '/sbatch-rankings.js', '/sbatch-rankings.css', '/a100.html', '/a100.css', '/a100.js'
]);

export function assetPath(path) {
  if (path === '/') return '/index.html';
  if (path === '/aigs' || path === '/aigs/' || path === '/a100' || path === '/a100/') return '/a100.html';
  return path;
}

// During a rolling deployment an old page can reach a newer server and vice versa.
// Only the exact query generated for these bytes may be cached without revalidation.
export function assetCacheControl(asset, search, fallback = 'no-cache') {
  return asset.version && search === '?v=' + asset.version
    ? 'public, max-age=31536000, immutable' : fallback;
}
