import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      // API_PORT lets a preview/dev session point at an API on another port
      // (4000 stays the default for the standard setup).
      '/api': `http://localhost:${process.env.API_PORT ?? 4000}`,
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          // Heavy charting library — only needed on Dashboard, Insights, PortfolioAnalysis, manager pages
          recharts: ['recharts'],
          // React Query — used everywhere but large
          'react-query': ['@tanstack/react-query'],
          // Router
          'react-router': ['react-router-dom'],
          // Shared types
          shared: ['@sweeppro/shared'],
        },
      },
    },
    // Increase chunk size warning limit since we're deliberately splitting
    chunkSizeWarningLimit: 600,
  },
});
