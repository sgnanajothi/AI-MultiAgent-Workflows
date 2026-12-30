import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const proxy = {
  '/health': 'http://127.0.0.1:3000',
  '/users': 'http://127.0.0.1:3000',
  '/tasks': 'http://127.0.0.1:3000',
};

export default defineConfig({
  plugins: [react()],
  server: { host: '127.0.0.1', port: 5173, proxy },
  preview: { host: '127.0.0.1', port: 4173, proxy },
});
