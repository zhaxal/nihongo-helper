import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => {
  // The same .env the token server reads, so changing PORT there moves both.
  const env = loadEnv(mode, process.cwd(), '');
  return {
    plugins: [react()],
    server: {
      port: 5173,
      // The API key lives only in the token server; the browser talks to it
      // through this proxy so there is no CORS setup to get wrong.
      proxy: {
        // 127.0.0.1, not localhost: the server binds IPv4 loopback only, and
        // localhost can resolve to ::1 first.
        '/api': { target: `http://127.0.0.1:${env.PORT || 8787}`, changeOrigin: true },
      },
    },
  };
});
