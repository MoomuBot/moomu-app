import { Button } from '@/components/motion/button/base';
// One toast stack for the whole site, on beUI's AnimatedToastStack.
import { createContext, type ReactNode, useContext, useEffect, useState } from 'react';
import { useAnimatedToastStack } from '@/components/motion/animated-toast-stack/use-animated-toast-stack';
import type { ToastInput } from '@/components/motion/animated-toast-stack/types';

type Show = (t: ToastInput) => string;
const Ctx = createContext<Show>(() => '');

export function Toasts({ children }: { children: ReactNode }) {
  const stack = useAnimatedToastStack({ limit: 4 });
  const [Stack, setStack] = useState<typeof import('@/components/motion/animated-toast-stack').AnimatedToastStack>();
  const latest = stack.toasts.at(-1);
  // Keep motion and sound out of the public page's initial download. Always
  // show the message, including when a connection drops during navigation.
  useEffect(() => {
    if (!latest || Stack) return;
    void import('@/components/motion/animated-toast-stack')
      .then(m => setStack(() => m.AnimatedToastStack))
      .catch(() => {});
  }, [latest, Stack]);
  return (
    <Ctx.Provider value={stack.showToast}>
      {children}
      {Stack ? <Stack
        toasts={stack.toasts}
        onDismiss={stack.dismissToast}
        onPause={stack.pause}
        onResume={stack.resume}
        position="bottom-center"
        fixed
      /> : latest && <div role="status" className="fixed inset-x-4 bottom-5 z-50 mx-auto max-w-md rounded-2xl bg-foreground p-4 text-sm text-background shadow-lg">
        <strong>{latest.title}</strong>
        {latest.description && <div>{latest.description}</div>}
        {latest.action && <Button variant="plain" className="mt-2 underline" onClick={() => latest.action?.onClick(latest)}>{latest.action.label}</Button>}
        {latest.dismissible && <Button variant="plain" className="ml-3 underline" onClick={() => stack.dismissToast(latest.id)}>Dismiss</Button>}
      </div>}
    </Ctx.Provider>
  );
}

export const useToast = () => useContext(Ctx);
