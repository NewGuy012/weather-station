interface CircularProgressProps {
  size?: number;
  label?: string;
}

const STROKE_WIDTH = 3.5;

export function CircularProgress({ size = 44, label = 'Loading' }: CircularProgressProps) {
  return (
    <div
      role="progressbar"
      aria-label={label}
      style={{ width: size, height: size }}
      className="inline-flex shrink-0 items-center justify-center"
    >
      <svg
        viewBox="0 0 48 48"
        width={size}
        height={size}
        fill="none"
        aria-hidden="true"
        className="ws-anim-spinner-rotate block"
      >
        <circle
          cx={24}
          cy={24}
          r={19}
          stroke="currentColor"
          strokeWidth={STROKE_WIDTH}
          className="text-slate-200 dark:text-slate-800"
        />
        <circle
          cx={24}
          cy={24}
          r={19}
          stroke="currentColor"
          strokeWidth={STROKE_WIDTH}
          strokeLinecap="round"
          strokeDasharray="76 43.38"
          className="ws-anim-spinner-arc text-sky-600 dark:text-sky-400"
        />
      </svg>
    </div>
  );
}
