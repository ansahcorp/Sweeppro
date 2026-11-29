import { ReactNode, useId } from 'react';
import { ChevronDown, Minus, Plus } from 'lucide-react';

type AccordionItemProps = {
  /** Whether the panel is expanded. */
  open: boolean;
  /** Called when the trigger is activated (click / keyboard). */
  onToggle: () => void;
  /** Heading content shown at the left of the trigger button. */
  label: ReactNode;
  /** Panel content — always mounted so open/close can animate. */
  children: ReactNode;
  /** Which open/close cue the heading shows: a rotating chevron (default)
   *  or a plus sign that becomes a minus when expanded. */
  cue?: 'chevron' | 'plus';
  /** Extra classes for the trigger button (size, weight, color…). */
  triggerClassName?: string;
  /** Extra classes for the content box (spacing, dividers…). */
  contentClassName?: string;
  /** Extra classes for the chevron cue (size, `lg:hidden`, …). */
  chevronClassName?: string;
  /**
   * Classes that force the panel open above a breakpoint — for layouts that
   * only collapse on small screens (e.g. footer columns). Must re-open both
   * the grid row and the visibility, e.g. `lg:grid-rows-[1fr] lg:visible`.
   */
  forceOpenClassName?: string;
};

/**
 * Accessible, animated disclosure item (the footer accordion pattern):
 * - trigger button exposes `aria-expanded` / `aria-controls`;
 * - panel is a labelled region whose body stays mounted so the 0fr ⇄ 1fr
 *   grid-row transition can animate open/close;
 * - a subtle rotating chevron signals the open/closed state of the heading;
 * - animation is disabled when the OS reports reduced motion.
 */
export function AccordionItem({
  open,
  onToggle,
  label,
  children,
  cue = 'chevron',
  triggerClassName = '',
  contentClassName = '',
  chevronClassName = '',
  forceOpenClassName = '',
}: AccordionItemProps) {
  const headId = useId();
  const panelId = useId();

  return (
    <div>
      <button
        type="button"
        id={headId}
        onClick={onToggle}
        aria-expanded={open}
        aria-controls={panelId}
        className={`group flex w-full items-center justify-between gap-2 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 ${triggerClassName}`}>
        <span className="min-w-0">{label}</span>
        {/* Subtle open/close cue. Chevron: points down when collapsed and
            rotates up — brightening on hover — when expanded. Plus: a + that
            turns into a −. Decorative; state lives on aria-expanded. */}
        <span
          aria-hidden="true"
          className={`ml-2 shrink-0 leading-none text-muted/80 transition-transform duration-300 ease-out motion-reduce:transition-none group-hover:text-text ${
            cue === 'plus' ? 'font-bold' : open ? 'rotate-180 text-muted' : ''
          } ${chevronClassName}`}>
          {cue === 'plus'
            ? (open ? <Minus className="h-4 w-4" strokeWidth={2.5} /> : <Plus className="h-4 w-4" strokeWidth={2.5} />)
            : <ChevronDown className="h-4 w-4" strokeWidth={2} />}
        </span>
      </button>
      <div
        id={panelId}
        role="region"
        aria-labelledby={headId}
        className={`grid transition-[grid-template-rows] duration-300 ease-out motion-reduce:transition-none ${open ? 'grid-rows-[1fr] visible' : 'grid-rows-[0fr] invisible'} ${forceOpenClassName}`}>
        {/* The overflow-hidden element is the grid item: browsers collapse a 0fr
            row only when this item carries no padding/border of its own, so
            content styling (spacing, dividers…) goes on the nested wrapper. */}
        <div className="overflow-hidden">
          <div className={contentClassName}>{children}</div>
        </div>
      </div>
    </div>
  );
}
