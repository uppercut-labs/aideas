import { Modal } from "@uppercut-labs/react-modal-dialog";
import { type ReactNode, useState } from "react";
import { Button } from "@/components/ui/button";

interface ConfirmDialogProps {
  open: boolean;
  /** Verb + noun, the same as the confirm button ("Delete idea"). */
  title: string;
  children: ReactNode;
  confirmLabel: string;
  busyLabel: string;
  onConfirm: () => Promise<void>;
  onClose: () => void;
}

/**
 * A destructive confirmation on @uppercut-labs/react-modal-dialog: an alertdialog that traps
 * focus, starts on Cancel, closes on Escape and returns focus to its trigger. While the action
 * runs both buttons are disabled and the dialog stays open; a failure shows inside it.
 */
export function ConfirmDialog({
  open,
  title,
  children,
  confirmLabel,
  busyLabel,
  onConfirm,
  onClose,
}: ConfirmDialogProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function close() {
    setError(null);
    onClose();
  }

  async function confirm() {
    setBusy(true);
    setError(null);
    try {
      await onConfirm();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      role="alertdialog"
      title={title}
      onClose={close}
      closeDisabled={busy}
      showCloseButton={false}
      describedBy="confirm-dialog-body"
      backdropClassName="fixed inset-0 z-50 grid place-items-center overscroll-contain bg-black/50 p-4"
      className="w-full max-w-md rounded-xl border bg-popover p-6 text-popover-foreground shadow-xl outline-none"
      titleClassName="text-lg font-semibold tracking-tight"
      bodyClassName="mt-2 text-sm text-muted-foreground"
      actionsClassName="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end"
      actions={
        <>
          <Button variant="outline" onClick={close} disabled={busy} data-autofocus>
            Cancel
          </Button>
          <Button
            variant="destructive"
            onClick={confirm}
            disabled={busy}
            aria-busy={busy}
            className="bg-destructive text-white hover:bg-destructive/90 dark:bg-destructive dark:text-stone-950 dark:hover:bg-destructive/90"
          >
            {busy ? busyLabel : confirmLabel}
          </Button>
        </>
      }
    >
      <div id="confirm-dialog-body" className="space-y-2">
        {children}
        {error !== null && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
}
