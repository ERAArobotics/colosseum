import { useState, useCallback } from 'react';
import Modal from './Modal';

export interface ConfirmModalProps {
  title: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  confirmStyle?: 'primary' | 'danger' | 'warning';
  hideCancel?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export default function ConfirmModal({
  title,
  message,
  confirmText = 'Confirm',
  cancelText = 'Cancel',
  confirmStyle = 'primary',
  hideCancel = false,
  onConfirm,
  onCancel,
}: ConfirmModalProps) {
  const getButtonClass = () => {
    switch (confirmStyle) {
      case 'danger':
        return 'btn btn-danger confirm-btn-danger';
      case 'warning':
        return 'btn btn-warning';
      default:
        return 'btn btn-primary';
    }
  };

  return (
    <Modal
      onClose={onCancel}
      className={confirmStyle === 'danger' ? 'confirm-modal--danger' : ''}
      style={{ maxWidth: '450px' }}
    >
      <h3>{title}</h3>
      <p className="modal-lead">{message}</p>
      <div className="modal-actions">
        {!hideCancel && (
          <button
            type="button"
            className="btn btn-secondary"
            onClick={onCancel}
          >
            {cancelText}
          </button>
        )}
        <button type="button" className={getButtonClass()} onClick={onConfirm}>
          {confirmText}
        </button>
      </div>
    </Modal>
  );
}

// Helper hook for using confirmation modals
interface UseConfirmOptions {
  title: string;
  message: string;
  confirmText?: string;
  cancelText?: string;
  confirmStyle?: 'primary' | 'danger' | 'warning';
  hideCancel?: boolean;
}

export function useConfirm() {
  const [isOpen, setIsOpen] = useState(false);
  const [options, setOptions] = useState<UseConfirmOptions | null>(null);
  const [resolveRef, setResolveRef] = useState<
    ((value: boolean) => void) | null
  >(null);

  const confirm = useCallback((opts: UseConfirmOptions): Promise<boolean> => {
    return new Promise((resolve) => {
      setOptions(opts);
      setResolveRef(() => resolve);
      setIsOpen(true);
    });
  }, []);

  const handleConfirm = useCallback(() => {
    setIsOpen(false);
    resolveRef?.(true);
  }, [resolveRef]);

  const handleCancel = useCallback(() => {
    setIsOpen(false);
    resolveRef?.(false);
  }, [resolveRef]);

  const ConfirmDialog =
    isOpen && options ? (
      <ConfirmModal
        title={options.title}
        message={options.message}
        confirmText={options.confirmText}
        cancelText={options.cancelText}
        confirmStyle={options.confirmStyle}
        hideCancel={options.hideCancel}
        onConfirm={handleConfirm}
        onCancel={handleCancel}
      />
    ) : null;

  return { confirm, ConfirmDialog };
}
