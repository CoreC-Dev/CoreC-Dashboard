import { existsSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import path from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

function httpTarget(raw: string, allowWebSocket = false): URL {
  const target = new URL(raw)
  if (allowWebSocket && target.protocol === 'ws:') target.protocol = 'http:'
  if (allowWebSocket && target.protocol === 'wss:') target.protocol = 'https:'
  if (target.protocol !== 'http:' && target.protocol !== 'https:') throw new Error('Invalid target')
  return target
}

/**
 * Vite dev-server plugin: dynamic per-instance same-origin proxy.
 * In dev the browser sends /corec-proxy/* with X-CoreC-Target header (HTTP) or
 * /corec-ws?target=... (WS). This middleware proxies to the target backend so
 * the dev workflow matches production (server.mjs).
 */
function dynamicProxyPlugin(): Plugin {
  return {
    name: 'corec-dynamic-proxy',
    configureServer(server) {
      server.middlewares.use('/corec-proxy', (req, res) => {
        const targetRaw = req.headers['x-corec-target'] as string | undefined
        if (!targetRaw && req.method === 'HEAD' && req.url === '/') {
          res.writeHead(204, { 'Cache-Control': 'no-store' })
          res.end()
          return
        }
        if (!targetRaw) {
          res.writeHead(400, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: 'Missing X-CoreC-Target header' }))
          return
        }
        let target: URL
        try {
          target = httpTarget(targetRaw)
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: 'Invalid target URL' }))
          return
        }
        const reqUrl = req.url || '/'
        const fwdHeaders = { ...req.headers }
        delete fwdHeaders['x-corec-target']
        fwdHeaders.host = target.host
        const request = target.protocol === 'https:' ? httpsRequest : httpRequest
        const proxyReq = request(
          target.origin,
          {
            path: reqUrl,
            method: req.method || 'GET',
            headers: fwdHeaders,
          },
          (proxyRes) => {
            res.writeHead(proxyRes.statusCode || 502, proxyRes.headers)
            proxyRes.pipe(res, { end: true })
          },
        )
        proxyReq.on('error', (err) => {
          if (!res.headersSent) {
            res.writeHead(502, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ error: 'Backend unreachable', detail: err.message }))
          }
        })
        req.pipe(proxyReq)
      })

      server.httpServer?.on('upgrade', (req, socket, head) => {
        if (!req.url?.startsWith('/corec-ws')) return
        const urlObj = new URL(req.url, 'http://placeholder')
        const rawTarget = urlObj.searchParams.get('target')
        if (!rawTarget) {
          socket.destroy()
          return
        }
        let target: URL
        try {
          target = httpTarget(rawTarget, true)
        } catch {
          socket.destroy()
          return
        }
        // Proxy-level stream params override target defaults, including repeated keys.
        urlObj.searchParams.delete('target')
        for (const key of urlObj.searchParams.keys()) target.searchParams.delete(key)
        for (const [key, value] of urlObj.searchParams) target.searchParams.append(key, value)
        const targetPath = target.pathname + target.search
        const fwdHeaders = { ...req.headers }
        fwdHeaders.host = target.host
        const request = target.protocol === 'https:' ? httpsRequest : httpRequest
        const proxyReq = request(target.origin, {
          path: targetPath,
          method: 'GET',
          headers: fwdHeaders,
        })
        proxyReq.on('upgrade', (proxyRes, proxySocket, proxyHead) => {
          const headLines = [
            'HTTP/1.1 101 Switching Protocols',
            ...Object.entries(proxyRes.headers).map(([k, v]) => `${k}: ${v}`),
            '',
            '',
          ]
          socket.write(headLines.join('\r\n'))
          if (proxyHead?.length) socket.write(proxyHead)
          if (head?.length) proxySocket.write(head)
          proxySocket.pipe(socket)
          socket.pipe(proxySocket)
          const cleanup = () => {
            proxySocket.destroy()
            socket.destroy()
          }
          proxySocket.on('error', cleanup)
          socket.on('error', cleanup)
          proxySocket.on('close', cleanup)
          socket.on('close', cleanup)
        })
        proxyReq.on('error', () => {
          if (!socket.destroyed) socket.destroy()
        })
        proxyReq.end()
      })
    },
  }
}

/**
 * Vite plugin: self-host Monaco editor assets.
 * Serves node_modules/monaco-editor/min/vs at /monaco/min/vs in dev mode.
 * In production, copies the assets to dist/monaco/min/vs during build.
 */
const MONACO_VS_DIR = path.resolve(import.meta.dirname, 'node_modules/monaco-editor/min/vs')
const MONACO_SERVE_PREFIX = '/monaco/min/vs'
const MIME_MAP: Record<string, string> = {
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
}

function monacoSelfHostPlugin(): Plugin {
  return {
    name: 'monaco-self-host',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const reqUrl = req.url || ''
        if (!reqUrl.startsWith(MONACO_SERVE_PREFIX)) return next()
        const relPath = reqUrl.slice(MONACO_SERVE_PREFIX.length).split('?')[0]
        const filePath = path.join(MONACO_VS_DIR, relPath)
        stat(filePath)
          .then((s) => {
            if (!s.isFile()) throw new Error('not a file')
            return readFile(filePath)
          })
          .then((data) => {
            res.writeHead(200, {
              'Content-Type': MIME_MAP[path.extname(filePath)] || 'application/octet-stream',
            })
            res.end(data)
          })
          .catch(() => {
            res.writeHead(404)
            res.end('Not Found')
          })
      })
    },
    async writeBundle() {
      const distDir = path.resolve(import.meta.dirname, 'dist/monaco/min/vs')
      if (!existsSync(MONACO_VS_DIR)) return
      const { cp } = await import('node:fs/promises')
      await cp(MONACO_VS_DIR, distDir, { recursive: true })
    },
  }
}

export default defineConfig({
  // base './'：相对资源路径，适配任意宿主子路径
  base: './',
  plugins: [react(), tailwindcss(), dynamicProxyPlugin(), monacoSelfHostPlugin()],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
    },
  },
  server: {
    port: 3000,
    open: false,
    proxy: {
      '/corec-api': {
        target: httpTarget(process.env.COREC_TARGET || 'http://127.0.0.1:9090', true).origin,
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/corec-api/, ''),
        ws: true,
      },
    },
  },
  build: {
    chunkSizeWarningLimit: 500,
    // 入口 HTML 不预加载仅路由用到的 vendor chunk；懒路由仍预热自身依赖
    modulePreload: {
      resolveDependencies: (_filename, deps) =>
        deps.filter(
          (dep) =>
            !/(vendor-recharts|vendor-monaco|vendor-charts|vendor-xterm|vendor-jsyaml|configYaml)/.test(
              dep,
            ),
        ),
    },
    rollupOptions: {
      output: {
        // manualChunks：按 vendor 库分包（函数形式，rolldown 要求）
        manualChunks: (id) => {
          if (id.includes('node_modules')) {
            // className 工具单独成 vendor-cn，规则先于 recharts，避免并入图表 chunk
            if (
              id.includes('clsx') ||
              id.includes('tailwind-merge') ||
              id.includes('class-variance-authority')
            )
              return 'vendor-cn'
            if (id.includes('lucide-react')) return 'vendor-icons'
            if (id.includes('recharts') || id.includes('d3-')) return 'vendor-recharts'
            if (id.includes('react-dom') || id.includes('/react/') || id.includes('react-router'))
              return 'vendor-react'
            if (id.includes('@tanstack/react-query')) return 'vendor-query'
            if (id.includes('@radix-ui/') || id.includes('@floating-ui/')) return 'vendor-radix'
            if (id.includes('lightweight-charts')) return 'vendor-charts'
            if (id.includes('@xterm/')) return 'vendor-xterm'
            if (id.includes('js-yaml')) return 'vendor-jsyaml'
            if (id.includes('zod')) return 'vendor-zod'
            if (id.includes('/i18next/') || id.includes('react-i18next')) return 'vendor-i18n'
            if (id.includes('react-hook-form') || id.includes('@hookform/resolvers'))
              return 'vendor-rhf'
            if (id.includes('@monaco-editor/')) return 'vendor-monaco'
          }
          return undefined
        },
      },
    },
  },
})
