// Explicit allowlist shared by the Worker bundle and Render's static response cache.
export const STATIC_ASSETS = new Set([
  '/index.html', '/design-system.css', '/styles.css', '/polling.css', '/design-classic.css',
  '/manifest.webmanifest', '/apple-touch-icon.png', '/icon-192.png', '/icon-512.png', '/icon-maskable-512.png',
  '/theme.js', '/install.js', '/motion.css', '/design-vapple.css', '/design-vapple-a100.css',
  '/design-vtoss.css', '/design-vtoss-a100.css', '/motion.js', '/app.js',
  '/gpu-jobs.js', '/live.js', '/fun-jobs.js', '/fun-jobs.css',
  '/sbatch-rankings.js', '/sbatch-rankings.css', '/a100.html', '/a100.css', '/a100.js'
]);
