import { useEffect, useId, useRef, useState, type ReactNode } from 'react';

export function FilePopover({ label, trigger, iconOnly, alignEnd, children }: {
  label: string; trigger: ReactNode; iconOnly?: boolean; alignEnd?: boolean; children: (close: () => void) => ReactNode;
}) {
  const id = useId();
  const popup = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    function hideOnMove(event: Event) {
      const menu = popup.current;
      if (menu?.matches(':popover-open') && !(event.target instanceof Node && menu.contains(event.target))) menu.hidePopover();
    }
    window.addEventListener('scroll', hideOnMove, true);
    window.addEventListener('resize', hideOnMove);
    return () => {
      window.removeEventListener('scroll', hideOnMove, true);
      window.removeEventListener('resize', hideOnMove);
    };
  }, [open]);

  return <>
    <button className={iconOnly ? 'icon-button' : 'button'} type="button" popoverTarget={id} aria-label={label}
      title={iconOnly ? label : undefined} onClick={event => {
        if (!popup.current) return;
        const anchor = event.currentTarget.getBoundingClientRect();
        const width = 196;
        const margin = 8;
        const below = window.innerHeight - anchor.bottom - margin;
        const above = anchor.top - margin;
        const openAbove = below < 205 && above > below;
        const left = alignEnd ? anchor.right - width : anchor.left;
        Object.assign(popup.current.style, {
          left: Math.max(margin, Math.min(left, window.innerWidth - width - margin)) + 'px',
          top: openAbove ? 'auto' : anchor.bottom + 5 + 'px',
          bottom: openAbove ? window.innerHeight - anchor.top + 5 + 'px' : 'auto',
          maxHeight: Math.max(0, (openAbove ? above : below) - 5) + 'px',
        });
      }}>{trigger}</button>
    <div className="file-popover" ref={popup} popover="auto" id={id} aria-label={label}
      onToggle={event => setOpen(event.newState === 'open')}>
      {children(() => popup.current?.hidePopover())}
    </div>
  </>;
}
