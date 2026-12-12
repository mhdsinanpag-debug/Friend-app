import { defineConfig } from 'vite'
export default defineConfig({
  server: {
    proxy: {
      '/v1': 'http://127.0.0.1:3001',
      '/socket.io': { target: 'http://127.0.0.1:3001', ws: true },
    },
  },
})
