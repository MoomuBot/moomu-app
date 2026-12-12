import { ThemeProvider } from 'next-themes';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from '@/app/App';
import { interceptLinks } from '@/app/router';
import { Toasts } from '@/app/toasts';
import './styles.css';

interceptLinks();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ThemeProvider attribute="class" storageKey="moomu.theme" enableSystem disableTransitionOnChange>
      <Toasts>
        <App />
      </Toasts>
    </ThemeProvider>
  </StrictMode>,
);
