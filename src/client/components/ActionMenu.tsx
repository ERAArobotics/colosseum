import React, {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { DotsThreeIcon } from './icons';
import './ActionMenu.css';

export interface ActionMenuItem {
  label: string;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
}

interface ActionMenuProps {
  items: ActionMenuItem[];
  /** Names the row for screen readers, e.g. "More actions for Team 12". */
  label?: string;
}

const MENU_GAP = 4;

export default function ActionMenu({
  items,
  label = 'More actions',
}: ActionMenuProps) {
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState({ top: 0, left: 0 });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  // The menu is portalled and fixed so a scrolling table wrapper cannot clip it.
  const place = useCallback(() => {
    if (!triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    const menuHeight = menuRef.current?.offsetHeight ?? 0;
    const menuWidth = menuRef.current?.offsetWidth ?? 0;
    const fitsBelow = rect.bottom + MENU_GAP + menuHeight <= window.innerHeight;
    setPosition({
      top: fitsBelow
        ? rect.bottom + MENU_GAP
        : Math.max(MENU_GAP, rect.top - MENU_GAP - menuHeight),
      left: Math.max(
        MENU_GAP,
        Math.min(
          rect.right - menuWidth,
          window.innerWidth - menuWidth - MENU_GAP,
        ),
      ),
    });
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    place();
    menuRef.current
      ?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')
      ?.focus({ preventScroll: true });
  }, [open, place]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (
        !menuRef.current?.contains(target) &&
        !triggerRef.current?.contains(target)
      ) {
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open, place]);

  const handleMenuKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
      return;
    }
    if (e.key === 'Tab') {
      // The menu lives at the end of <body>: hand focus back to the trigger
      // and let this Tab move on from there, in the row's own order.
      setOpen(false);
      triggerRef.current?.focus();
      return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const enabled = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>(
        '[role="menuitem"]:not(:disabled)',
      ) ?? [],
    );
    if (enabled.length === 0) return;
    const current = enabled.indexOf(
      document.activeElement as HTMLButtonElement,
    );
    const step = e.key === 'ArrowDown' ? 1 : -1;
    enabled[(current + step + enabled.length) % enabled.length].focus();
  };

  if (items.length === 0) return null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="btn btn-secondary btn-sm btn-icon action-menu-trigger"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((v) => !v)}
      >
        <DotsThreeIcon weight="bold" size={18} />
      </button>
      {open &&
        createPortal(
          <div
            ref={menuRef}
            id={menuId}
            role="menu"
            className="action-menu"
            style={{ top: position.top, left: position.left }}
            onKeyDown={handleMenuKeyDown}
            onBlur={(e) => {
              const next = e.relatedTarget as Node | null;
              if (
                next &&
                !menuRef.current?.contains(next) &&
                !triggerRef.current?.contains(next)
              ) {
                setOpen(false);
              }
            }}
          >
            {items.map((item) => (
              <button
                key={item.label}
                type="button"
                role="menuitem"
                tabIndex={-1}
                className={
                  item.danger
                    ? 'action-menu-item action-menu-item--danger'
                    : 'action-menu-item'
                }
                disabled={item.disabled}
                onClick={() => {
                  setOpen(false);
                  // A dialog opened by the action restores focus to the
                  // element focused before it: the row's trigger, not this
                  // item, which is about to unmount.
                  triggerRef.current?.focus();
                  item.onSelect();
                }}
              >
                {item.label}
              </button>
            ))}
          </div>,
          document.body,
        )}
    </>
  );
}
