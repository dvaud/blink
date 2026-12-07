import { useId } from "react";

/** The Silk Aurora app icon rendered inline at crisp vector resolution. */
export function BrandMark({ className = "logo" }: { className?: string }) {
  const id = useId();
  return (
    <svg className={className} viewBox="0 0 824 824" aria-hidden="true">
      <defs>
        <clipPath id={`${id}-c`}>
          <rect width="824" height="824" rx="186" />
        </clipPath>
        <linearGradient id={`${id}-bg`} x1="0" y1="0" x2="0" y2="824" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#060922" />
          <stop offset="0.52" stopColor="#131246" />
          <stop offset="1" stopColor="#071a36" />
        </linearGradient>
        <linearGradient id={`${id}-r1`} x1="0" y1="620" x2="824" y2="150" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#2de5b5" stopOpacity="0.92" />
          <stop offset="0.46" stopColor="#7c5cf6" stopOpacity="0.92" />
          <stop offset="1" stopColor="#f472d0" stopOpacity="0.92" />
        </linearGradient>
        <linearGradient id={`${id}-r2`} x1="0" y1="780" x2="824" y2="330" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#0fa69a" stopOpacity="0.82" />
          <stop offset="0.52" stopColor="#2de5b5" stopOpacity="0.86" />
          <stop offset="1" stopColor="#7c5cf6" stopOpacity="0.65" />
        </linearGradient>
        <linearGradient id={`${id}-eye`} x1="412" y1="316" x2="412" y2="554" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#ffffff" />
          <stop offset="0.58" stopColor="#f5f3ff" />
          <stop offset="1" stopColor="#c4faec" />
        </linearGradient>
        <filter id={`${id}-b`} x="-40%" y="-40%" width="180%" height="180%">
          <feGaussianBlur stdDeviation="38" />
        </filter>
      </defs>
      <g clipPath={`url(#${id}-c)`}>
        <rect width="824" height="824" fill={`url(#${id}-bg)`} />
        <path d="M -80 560 C 160 315, 480 455, 900 95 L 900 390 C 520 685, 200 580, -80 795 Z" fill={`url(#${id}-r1)`} opacity="0.78" filter={`url(#${id}-b)`} />
        <path d="M -60 720 C 210 495, 560 640, 880 335 L 880 880 L -60 880 Z" fill={`url(#${id}-r2)`} opacity="0.76" filter={`url(#${id}-b)`} />
        <g transform="translate(0 -6)" fill="none" stroke={`url(#${id}-eye)`} strokeLinecap="round" strokeLinejoin="round">
          <path d="M 274 426 Q 246 474, 214 504" strokeWidth="44" />
          <path d="M 412 458 L 412 544" strokeWidth="46" />
          <path d="M 550 426 Q 578 474, 610 504" strokeWidth="44" />
          <path d="M 154 340 C 240 490, 584 490, 670 340" strokeWidth="58" />
        </g>
        <rect x="4" y="4" width="816" height="816" rx="182" fill="none" stroke="rgba(255,255,255,0.28)" strokeWidth="8" />
      </g>
    </svg>
  );
}
