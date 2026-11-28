/**
 * The app's icon, drawn in code and rendered to PNG at build time (next/og), so there
 * are no image files to keep in step: a rising amber line over a baseline on the
 * app's near-black. The background fills the whole square — phones cut their own
 * shape (rounded square, circle) out of it — and the drawing stays inside the
 * central safe zone a "maskable" Android icon needs.
 */
export function AppIcon({ size }: { size: number }) {
  return (
    <div
      style={{
        width: size,
        height: size,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: '#0e0e0e',
      }}
    >
      <svg width={size * 0.6} height={size * 0.6} viewBox="0 0 100 100">
        <polyline
          points="6,76 30,50 48,62 72,28 94,12"
          fill="none"
          stroke="#f5a623"
          strokeWidth="10"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <line x1="6" y1="94" x2="94" y2="94" stroke="#8a8a8a" strokeWidth="6" strokeLinecap="round" />
      </svg>
    </div>
  );
}
