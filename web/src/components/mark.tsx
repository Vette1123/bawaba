/** The doorway: a stepped Deco portal with its gate bars. */
export function Mark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
      <path d="M3 29V13h4V8h5V3h8v5h5v5h4v16" strokeLinejoin="miter" />
      <path d="M11 29V15M16 29V9M21 29V15" />
      <path d="M1 29h30" />
    </svg>
  )
}
