// The four-petal mark of Trova (owner's decision, docs/DESIGN_SYSTEM.md section 6).
const PETAL = 'M30 30C30 15 19 4 4 4C4 19 15 30 30 30Z';

export function Logo({ className = 't-logo' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 64 64" aria-hidden="true" focusable="false">
      <path d={PETAL} fill="var(--petal-1)" />
      <path d={PETAL} fill="var(--petal-2)" transform="rotate(90 32 32)" />
      <path d={PETAL} fill="var(--petal-3)" transform="rotate(180 32 32)" />
      <path d={PETAL} fill="var(--petal-4)" transform="rotate(270 32 32)" />
    </svg>
  );
}
