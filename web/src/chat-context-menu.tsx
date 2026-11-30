import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

export type ConversationMenuAnchor = { key: string; x: number; y: number; trigger: HTMLElement };
export type ConversationMenuAction = { label: string; icon: ReactNode; run: () => void; disabled?: boolean };

export function ConversationContextMenu({ title, anchor, actions, close }: {
  title: string; anchor: ConversationMenuAnchor; actions: ConversationMenuAction[];
  close: (restoreFocus?: boolean) => void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const current = menu.current;
    if (!current) return;
    const rect = current.getBoundingClientRect();
    current.style.left = Math.max(8, Math.min(anchor.x, window.innerWidth - rect.width - 8)) + 'px';
    current.style.top = Math.max(8, Math.min(anchor.y, window.innerHeight - rect.height - 8)) + 'px';
    current.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true });
  }, [anchor]);

  useEffect(() => {
    function outside(event: Event) {
      if (event.target instanceof Node && (menu.current?.contains(event.target) ||
          (event.type === 'pointerdown' && anchor.trigger.getAttribute('aria-haspopup') === 'menu' &&
            anchor.trigger.contains(event.target)))) return;
      close();
    }
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('scroll', outside, true);
    window.addEventListener('resize', outside);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('scroll', outside, true);
      window.removeEventListener('resize', outside);
    };
  }, [anchor, close]);

  return createPortal(<div ref={menu} id="conversation-context-menu" className="conversation-context-menu" role="menu"
    aria-label={title + '的会话操作'} onContextMenu={event => event.preventDefault()} onKeyDown={event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close(true);
        return;
      }
      if (event.key === 'Tab') {
        close(true);
        return;
      }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
      if (!items.length) return;
      const index = items.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 :
        (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      items[next].focus();
    }}>
    {actions.map(action => <button key={action.label} type="button" role="menuitem" tabIndex={-1} disabled={action.disabled}
      onClick={() => { close(true); action.run(); }}>
      {action.icon}<span>{action.label}</span>
    </button>)}
  </div>, document.body);
}
