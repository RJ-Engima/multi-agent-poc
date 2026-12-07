export function ClaudeMark({
  size = 20,
  spinning = false,
  className = '',
}: {
  size?: number;
  spinning?: boolean;
  className?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className={`${spinning ? 'animate-spin' : ''} ${className}`}
      style={spinning ? { animationDuration: '5s' } : undefined}
      aria-hidden="true"
    >
      <g stroke="var(--accent)" strokeWidth="2.1" strokeLinecap="round">
        <line x1="12" y1="2.5" x2="12" y2="8" />
        <line x1="12" y1="16" x2="12" y2="21.5" />
        <line x1="2.5" y1="12" x2="8" y2="12" />
        <line x1="16" y1="12" x2="21.5" y2="12" />
        <line x1="5.3" y1="5.3" x2="9.2" y2="9.2" />
        <line x1="14.8" y1="14.8" x2="18.7" y2="18.7" />
        <line x1="18.7" y1="5.3" x2="14.8" y2="9.2" />
        <line x1="9.2" y1="14.8" x2="5.3" y2="18.7" />
      </g>
    </svg>
  );
}
