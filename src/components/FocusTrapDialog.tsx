import React, { useRef } from 'react';
import { useModalFocusTrap } from '../lib/useModalFocusTrap';

export interface FocusTrapDialogProps extends React.HTMLAttributes<HTMLDivElement> {
  open?: boolean;
  onEscape?: () => void;
}

/**
 * Reusable accessible modal backdrop with automatic keyboard focus trapping,
 * ref-counted body scroll locking, topmost Escape handling, and focus restoration whenever mounted.
 */
export const FocusTrapDialog: React.FC<FocusTrapDialogProps> = ({
  open = true,
  onEscape,
  children,
  ...rest
}) => {
  const ref = useRef<HTMLDivElement | null>(null);
  useModalFocusTrap(open, ref, onEscape ? { onEscape } : undefined);
  return (
    <div ref={ref} role="dialog" aria-modal="true" {...rest}>
      {children}
    </div>
  );
};
