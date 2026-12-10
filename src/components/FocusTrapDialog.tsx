import React, { useRef } from 'react';
import { useModalFocusTrap } from '../lib/useModalFocusTrap';

export interface FocusTrapDialogProps extends React.HTMLAttributes<HTMLDivElement> {
  open?: boolean;
}

/**
 * Reusable accessible modal backdrop with automatic keyboard focus trapping
 * and focus restoration whenever mounted.
 */
export const FocusTrapDialog: React.FC<FocusTrapDialogProps> = ({
  open = true,
  children,
  ...rest
}) => {
  const ref = useRef<HTMLDivElement | null>(null);
  useModalFocusTrap(open, ref);
  return (
    <div ref={ref} role="dialog" aria-modal="true" {...rest}>
      {children}
    </div>
  );
};
