// beUI checks NODE_ENV for development-only warnings; Vite replaces it at build time.
declare const process: { env: { NODE_ENV?: string } };
