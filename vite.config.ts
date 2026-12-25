import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  root: 'web',
  base: process.env.BASE ?? '/',
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': new URL('./web/src', import.meta.url).pathname } },
  build: { outDir: '../dist', emptyOutDir: true },
  server: { port: 5173, strictPort: true, proxy: { '/api': 'http://localhost:4455' } },
})
