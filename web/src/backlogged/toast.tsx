// the one way the app tells him something happened. pages call notify.*, never sonner directly,
// and never keep a status line of their own.
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Toaster as Sonner, toast } from 'sonner';

const durations = { saved: 5000, undone: 2600, info: 3500, error: 7000 };

export const notify = {
  /**
   * a change that went through. with `undo`, the toast carries an Undo button; using it replaces
   * this same toast with the line `undo` resolves to (no further Undo), or an error if it fails.
   */
  saved(message: string, undo?: () => Promise<string | false>) {
    const id = toast(message, {
      duration: durations.saved,
      action: undo && {
        label: 'Undo',
        onClick: event => {
          // keep the toast so its text can turn into the undone line
          event.preventDefault();
          void undo().then(result => {
            if (result === false) toast.dismiss(id);
            else toast(result, { id, action: undefined, duration: durations.undone });
          });
        },
      },
    });
    return id;
  },
  /** something worth saying that changed nothing */
  info(message: string) {
    return toast(message, { duration: durations.info });
  },
  /** a failure, in words that say what did not happen */
  error(message: string) {
    return toast.error(message, { duration: durations.error });
  },
};

// a modal <dialog> makes everything outside it inert, toasts included. while one is open the
// toaster's container moves inside it (a DOM move, not a remount, so no toast is lost).
function useToastHost() {
  const [host] = useState(() => {
    const element = document.createElement('div');
    element.className = 'toast-host';
    return element;
  });
  useEffect(() => {
    document.body.append(host);
    const place = () => {
      const modal = [...document.querySelectorAll('dialog')].reverse().find(dialog => dialog.matches(':modal'));
      const parent = modal ?? document.body;
      if (host.parentElement !== parent) parent.append(host);
    };
    const observer = new MutationObserver(place);
    observer.observe(document.body, { subtree: true, childList: true, attributeFilter: ['open'] });
    return () => {
      observer.disconnect();
      host.remove();
    };
  }, [host]);
  return host;
}

export function Toaster() {
  const host = useToastHost();
  return createPortal(
    <Sonner
      position="bottom-right"
      visibleToasts={4}
      gap={10}
      offset={18}
      // on a phone the toasts sit above the fixed bottom nav
      mobileOffset={{ bottom: 'calc(78px + env(safe-area-inset-bottom))', left: 12, right: 12 }}
      containerAriaLabel="Messages"
      toastOptions={{
        unstyled: true,
        classNames: {
          toast: 'toast',
          title: 'toast-title',
          actionButton: 'toast-action',
          error: 'toast-error',
          icon: 'toast-icon',
        },
      }}
    />,
    host,
  );
}
