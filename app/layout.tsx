import type { Metadata, Viewport } from 'next';
import { Inter } from 'next/font/google';
import './globals.css';
import { ThemeProvider } from '@/components/ThemeProvider';

const inter = Inter({ subsets: ['latin'] });

export const metadata: Metadata = {
  title: 'Asset Analyzer',
  description: 'Asset price charts and comprehensive statistics',
  applicationName: 'Asset Analyzer',
  // Added to an iPhone home screen it opens full-screen, titled "Assets", with a black
  // (opaque) status bar so the page isn't drawn underneath it.
  appleWebApp: { capable: true, title: 'Assets', statusBarStyle: 'black' },
};

// Phone browser chrome in the app's (default dark) colour. Width and scale are the
// usual defaults, stated because exporting a viewport replaces Next's.
export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#000000',
};

// Runs before paint to set the theme class and avoid a flash of the wrong theme.
// Defaults to dark unless the user has explicitly chosen light.
const noFlashScript = `(function(){try{var t=localStorage.getItem('theme');if(t!=='light'){document.documentElement.classList.add('dark');}}catch(e){document.documentElement.classList.add('dark');}})();`;

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: noFlashScript }} />
      </head>
      <body className={inter.className}>
        <ThemeProvider>{children}</ThemeProvider>
      </body>
    </html>
  );
}
