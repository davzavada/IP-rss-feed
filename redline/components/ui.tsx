import React from 'react';
import { ChangeType } from '../types';
import { BOLD, ITALIC, StyledText, SUBSCRIPT, SUPERSCRIPT, UNDERLINE } from '../utils/richText';

// Small pieces every panel shares, so they look the same everywhere and match
// the site Redline is shown in.

/** How each kind of change is marked on screen. */
export const MARK_CLASS: Record<ChangeType, string> = {
  [ChangeType.UNCHANGED]: '',
  // Only padding inside the mark, no outer margin: a margin pushes the
  // surrounding words apart, so a changed number or an added semicolon looks as
  // if it had spaces around it that are not in the text.
  [ChangeType.ADDED]:
    'bg-add-soft text-add underline decoration-add-line decoration-2 underline-offset-2 rounded-sm px-0.5',
  [ChangeType.REMOVED]:
    'bg-del-soft text-del line-through decoration-del-line decoration-2 rounded-sm px-0.5 opacity-80',
  // The same word written differently: keep the body colour — it is not new
  // wording — and mark it with a dotted underline only.
  [ChangeType.CASE_CHANGED]: 'underline decoration-case decoration-2 underline-offset-2 decoration-dotted',
  // Wording that moved: green, struck through twice where it left and
  // underlined twice where it arrived.
  [ChangeType.MOVED_FROM]:
    'bg-move-soft text-move line-through decoration-move-line decoration-double rounded-sm px-0.5 opacity-80',
  [ChangeType.MOVED_TO]:
    'bg-move-soft text-move underline decoration-move-line decoration-double underline-offset-2 rounded-sm px-0.5',
};

const formatClass = (style: number): string =>
  [
    style & BOLD ? 'font-bold' : '',
    style & ITALIC ? 'italic' : '',
    style & UNDERLINE ? 'underline underline-offset-2' : '',
    style & SUPERSCRIPT ? 'align-super text-[0.72em]' : '',
    style & SUBSCRIPT ? 'align-sub text-[0.72em]' : '',
  ]
    .filter(Boolean)
    .join(' ');

/** Text drawn with the formatting it carries. */
export const Formatted: React.FC<{ pieces: readonly StyledText[] }> = ({ pieces }) => (
  <>
    {pieces.map((piece, index) =>
      piece.style ? (
        <span key={index} className={formatClass(piece.style)}>
          {piece.text}
        </span>
      ) : (
        <React.Fragment key={index}>{piece.text}</React.Fragment>
      )
    )}
  </>
);

export const card = 'rounded-[10px] border border-border bg-card shadow-xs';

export const panelLabel = 'text-sm font-semibold text-foreground';

export const iconButton =
  'inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-40';

export const outlineButton =
  'inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-md border border-border bg-card px-3 text-[13px] font-medium text-foreground shadow-xs transition-colors hover:bg-accent disabled:pointer-events-none disabled:opacity-50';

export const primaryButton =
  'inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-md bg-primary px-3 text-[13px] font-medium text-primary-foreground shadow-xs transition-opacity hover:opacity-90 disabled:pointer-events-none disabled:opacity-50';

/** A switch that reads as a button: ticked and filled when on. */
export const Toggle: React.FC<{
  pressed: boolean;
  onChange: (pressed: boolean) => void;
  title?: string;
  children: React.ReactNode;
}> = ({ pressed, onChange, title, children }) => (
  <button
    type="button"
    aria-pressed={pressed}
    title={title}
    onClick={() => onChange(!pressed)}
    className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border px-2.5 text-[13px] transition-colors ${
      pressed
        ? 'border-border bg-accent font-medium text-foreground'
        : 'border-transparent text-muted-foreground hover:bg-accent hover:text-foreground'
    }`}
  >
    <span
      aria-hidden="true"
      className={`flex h-3.5 w-3.5 items-center justify-center rounded-[4px] border ${
        pressed ? 'border-primary bg-primary text-primary-foreground' : 'border-faint'
      }`}
    >
      {pressed && (
        <svg viewBox="0 0 12 12" className="h-2.5 w-2.5" fill="none" stroke="currentColor" strokeWidth={2.2}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M2.5 6.5l2.2 2.2 4.8-5" />
        </svg>
      )}
    </span>
    {children}
  </button>
);

/** Two or three choices of which exactly one is on. */
export const Segmented = <T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: readonly (readonly [T, string, string?])[];
  onChange: (value: T) => void;
  label: string;
}) => (
  <div role="group" aria-label={label} className="inline-flex shrink-0 rounded-md bg-muted p-0.5">
    {options.map(([id, text, tip]) => (
      <button
        key={id}
        type="button"
        aria-pressed={value === id}
        title={tip}
        onClick={() => onChange(id)}
        className={`rounded-[5px] px-2 py-0.5 text-xs transition-colors ${
          value === id
            ? 'bg-raised font-medium text-foreground shadow-xs'
            : 'text-muted-foreground hover:text-foreground'
        }`}
      >
        {text}
      </button>
    ))}
  </div>
);
