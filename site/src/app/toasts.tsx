// One toast stack for the whole site, on beUI's AnimatedToastStack.
import { createContext, type ReactNode, useContext } from 'react';
import { AnimatedToastStack, useAnimatedToastStack } from '@/components/motion/animated-toast-stack';
import type { ToastInput } from '@/components/motion/animated-toast-stack/types';

type Show = (t: ToastInput) => string;
const Ctx = createContext<Show>(() => '');

export function Toasts({ children }: { children: ReactNode }) {
  const stack = useAnimatedToastStack({ limit: 4 });
  return (
    <Ctx.Provider value={stack.showToast}>
      {children}
      <AnimatedToastStack
        toasts={stack.toasts}
        onDismiss={stack.dismissToast}
        onPause={stack.pause}
        onResume={stack.resume}
        position="bottom-center"
        fixed
      />
    </Ctx.Provider>
  );
}

export const useToast = () => useContext(Ctx);
