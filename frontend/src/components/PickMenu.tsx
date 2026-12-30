import { useEffect, useRef, useState, type ReactNode } from 'react';

export interface PickOption<T extends string> {
  value: T;
  label: string;
  /** Shown in the button on narrower screens (default: label). */
  short?: string;
  icon: ReactNode;
  /** Hover text of the option in the menu. */
  title?: string;
}

interface Props<T extends string> {
  options: PickOption<T>[];
  /** The chosen option; null when the targets are mixed. */
  value: T | null;
  onChange: (value: T) => void;
  /** What the menu chooses, for its tooltip and accessible name (e.g. "Line type"). */
  label: string;
  /** Extra tooltip text after the label and the chosen option. */
  hint?: string;
  className?: string;
}

/**
 * A button showing the chosen option; pressing it lists the options, and choosing one closes
 * the list. Focus stays in the input line (mouse-down is not taken by the button or the items).
 */
export default function PickMenu<T extends string>({ options, value, onChange, label, hint, className = '' }: Props<T>) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const chosen = options.find((o) => o.value === value);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const title = `${label}: ${chosen?.label ?? 'mixed'}${hint ? ` (${hint})` : ''}`;
  return (
    <div className={`dropdown pick-menu ${className}`} ref={ref}>
      <button type="button" className="btn btn-sm search_config dropdown-toggle pick-menu-button"
        aria-haspopup="listbox" aria-expanded={open} aria-label={title} title={title}
        onMouseDown={(e) => e.preventDefault() /* keep focus in the input line */}
        onClick={() => setOpen((o) => !o)}>
        {chosen ? chosen.icon : <i className="fa-solid fa-shuffle" aria-hidden="true" />}
        <span className="label-full ms-1">{chosen?.label ?? 'Mixed'}</span>
        <span className="label-short ms-1">{chosen?.short ?? chosen?.label ?? 'Mixed'}</span>
      </button>
      {/* data-bs-popper activates Bootstrap's static positioning (normally set by its JS, which we don't load) */}
      <ul className={`dropdown-menu${open ? ' show' : ''}`} data-bs-popper="static" role="listbox" aria-label={label}>
        {options.map((o) => (
          <li key={o.value}>
            <button type="button" role="option" aria-selected={o.value === value}
              className={`dropdown-item pick-menu-item${o.value === value ? ' active' : ''}`} title={o.title}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => { setOpen(false); if (o.value !== value) onChange(o.value); }}>
              <span className="pick-menu-icon">{o.icon}</span>{o.label}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
