export default function Arc({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 400 160" aria-hidden="true">
      <path
        d="M10 150 A205 205 0 0 1 390 150 A275 275 0 0 0 10 150 Z"
        fill="currentColor"
      />
    </svg>
  );
}

export function Kicker({ children }: { children: React.ReactNode }) {
  return (
    <div className="kicker">
      <Arc className="kicker-arc" />
      {children}
    </div>
  );
}
