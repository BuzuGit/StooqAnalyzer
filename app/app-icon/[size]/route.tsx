import { ImageResponse } from 'next/og';
import { AppIcon } from '@/lib/appIcon';

/**
 * The installable-app icons the manifest (app/manifest.ts) lists — /app-icon/192 and
 * /app-icon/512, the two sizes Android asks for. Edge runtime: on the Node runtime,
 * next/og's renderer fails to load ("Invalid URL") when the app is built on Windows.
 * The response is cached for a year, so each size renders once per deployment.
 */
const SIZES = [192, 512];

export const runtime = 'edge';

export function GET(_request: Request, { params }: { params: { size: string } }) {
  const size = SIZES.includes(Number(params.size)) ? Number(params.size) : 512;
  return new ImageResponse(<AppIcon size={size} />, {
    width: size,
    height: size,
    headers: { 'Cache-Control': 'public, max-age=31536000, immutable' },
  });
}
