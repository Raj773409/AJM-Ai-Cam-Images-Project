/** The Christmas star: a long four-point star over a softer diagonal one, with a halo and turning rays. */
export default function Star({ className = "" }: { className?: string }) {
  return (
    <div className={`xstar ${className}`} aria-hidden="true">
      <i className="xstar-halo" />
      <svg className="xstar-rays" viewBox="-100 -100 200 200">
        {Array.from({ length: 16 }, (_, i) => <line key={i} x1="0" y1="0" x2="0" y2={i % 2 ? -62 : -92} transform={`rotate(${i * 22.5})`} />)}
      </svg>
      <svg className="xstar-core" viewBox="-100 -100 200 200">
        <defs>
          <radialGradient id="xstar-fill">
            <stop offset="0" stopColor="#fff" />
            <stop offset=".35" stopColor="#fff6dc" />
            <stop offset="1" stopColor="#f2c66d" />
          </radialGradient>
        </defs>
        <path fill="url(#xstar-fill)" opacity=".75" transform="rotate(45)" d="M0-46 4-4 46 0 4 4 0 46-4 4-46 0-4-4z" />
        <path fill="url(#xstar-fill)" d="M0-98 6-6 62 0 6 6 0 98-6 6-62 0-6-6z" />
        <circle r="7" fill="#fff" />
      </svg>
    </div>
  );
}
