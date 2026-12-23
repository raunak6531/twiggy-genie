export function BrandMark({
  className = 'h-6 w-6',
  showWordmark = true,
  light = false,
}: {
  className?: string;
  showWordmark?: boolean;
  light?: boolean;
}) {
  return (
    <span className="inline-flex items-center gap-2.5 select-none">
      <svg
        viewBox="0 0 28 28"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className={className}
        aria-hidden="true"
      >
        <path
          d="M14 24V13.5C14 8.5 17.5 4.8 22.8 4.2C22.4 9.7 19 13.4 14 14.5"
          fill="#C96D4D"
        />
        <path
          d="M14 16.5C14 11.4 10.7 7.8 5.4 7.2C5.7 12.6 9.1 16 14 16.5Z"
          fill="#C96D4D"
          fillOpacity="0.72"
        />
        <path
          d="M14 24.5C14 20.5 14 16.5 14 13.5"
          stroke="#C96D4D"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      </svg>
      {showWordmark ? (
        <span
          className={`text-[19px] font-semibold tracking-tight ${
            light ? 'text-[#252722]' : 'text-[#F2EFE7]'
          }`}
        >
          twiggy<span className="text-[#C96D4D]">.</span>
        </span>
      ) : null}
    </span>
  );
}

export function DietBadge({
  vegType,
  jainFriendly = false,
  compact = false,
}: {
  vegType: 'veg' | 'egg' | 'nonveg';
  jainFriendly?: boolean;
  compact?: boolean;
}) {
  const palette =
    vegType === 'veg'
      ? { border: 'border-[#3D5940]', dot: 'bg-[#3D5940]', label: 'Veg' }
      : vegType === 'egg'
        ? { border: 'border-[#B67A28]', dot: 'bg-[#B67A28]', label: 'Egg' }
        : { border: 'border-[#A23E30]', dot: 'bg-[#A23E30]', label: 'Non-veg' };

  return (
    <span className="inline-flex items-center gap-1.5">
      <span
        className={`inline-flex h-3.5 w-3.5 items-center justify-center rounded-[3px] border ${palette.border}`}
        title={palette.label}
      >
        <span className={`h-1.5 w-1.5 rounded-full ${palette.dot}`} />
      </span>
      {!compact ? <span className="text-xs text-[#5D6157]">{palette.label}</span> : null}
      {jainFriendly ? (
        <span className="rounded-full bg-[#D9E1D5] px-2 py-0.5 text-[11px] font-medium text-[#2E4631]">
          Jain
        </span>
      ) : null}
    </span>
  );
}

export function SpiceIndicator({ level }: { level: number }) {
  const safeLevel = Math.max(0, Math.min(5, level));
  return (
    <span
      className="inline-flex items-center gap-0.5"
      title={safeLevel === 0 ? 'No spice (0/5)' : `Spice ${safeLevel}/5`}
      aria-label={`Spice level ${safeLevel} out of 5`}
    >
      {[1, 2, 3, 4, 5].map((n) => (
        <span
          key={n}
          className={`h-1.5 w-1.5 rounded-full ${
            n <= safeLevel ? 'bg-[#C96D4D]' : 'bg-[#252722]/12'
          }`}
        />
      ))}
    </span>
  );
}

export function getInitials(name: string | undefined): string {
  if (!name) return 'TG';
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 1) return (parts[0]?.slice(0, 2) ?? 'TG').toUpperCase();
  return `${parts[0]?.[0] ?? ''}${parts[parts.length - 1]?.[0] ?? ''}`.toUpperCase();
}

export function formatInr(amount: number): string {
  return `₹${amount.toLocaleString('en-IN')}`;
}
