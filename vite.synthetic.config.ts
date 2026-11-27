import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const backend = process.env.SYNTHETIC_BACKEND_URL;
if (!backend || !/^http:\/\/127\.0\.0\.1:\d+$/.test(backend)) throw new Error('A loopback synthetic backend is required');
export default defineConfig({ plugins: [react()], server: { host: '127.0.0.1', proxy: { '/synthetic': { target: backend, rewrite: p => p.replace(/^\/synthetic/, '') } } } });
