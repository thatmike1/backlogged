import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

const project = fileURLToPath(new URL('../', import.meta.url));

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, project, 'BACKLOGGED_');
  const apiPort = Number(env.BACKLOGGED_PORT ?? 1370);
  if (!Number.isInteger(apiPort) || apiPort < 1 || apiPort > 65535) throw new RangeError('Set a valid BACKLOGGED_PORT.');

  return {
    plugins: [react()],
    server: {
      host: "localhost",
      strictPort: true,
      proxy: {
        '/api': { target: `http://127.0.0.1:${apiPort}` },
      },
    },
  };
});
