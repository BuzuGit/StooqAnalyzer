import { ImageResponse } from 'next/og';
import { AppIcon } from '@/lib/appIcon';

// The browser-tab icon (favicon). Edge runtime: on the Node runtime, next/og's renderer
// fails to load ("Invalid URL") when the app is built on Windows.
export const runtime = 'edge';
export const size = { width: 32, height: 32 };
export const contentType = 'image/png';

export default function Icon() {
  return new ImageResponse(<AppIcon size={32} />, size);
}
