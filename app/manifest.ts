import type { MetadataRoute } from 'next';

/**
 * Makes the app installable: "Add to Home Screen" on a phone (or "Install" in a
 * desktop browser) gives it its own icon and opens it full-screen, without the
 * browser's address bar. It opens on the last view (kept in the browser), and
 * shared links still open in the browser as before.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Asset Analyzer',
    short_name: 'Assets',
    description: 'Asset price charts and comprehensive statistics',
    start_url: '/',
    display: 'standalone',
    background_color: '#000000',
    theme_color: '#000000',
    icons: [
      { src: '/app-icon/192', sizes: '192x192', type: 'image/png' },
      { src: '/app-icon/512', sizes: '512x512', type: 'image/png' },
      { src: '/app-icon/512', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
