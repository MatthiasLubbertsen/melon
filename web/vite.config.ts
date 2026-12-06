import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

type ManifestChunk = { file: string; isEntry?: boolean; imports?: string[]; dynamicImports?: string[]; css?: string[]; assets?: string[] }

/**
 * Writes dist/sw.js from sw/sw.js: the files the app needs to start (so it can
 * open without the server) and a hash of everything that ships (so every
 * deploy is a new service worker). The API reference and the admin dashboard
 * are left out: they are big, and useless offline.
 */
function serviceWorker(): Plugin {
  let outDir = ''
  let root = ''
  return {
    name: 'melon-service-worker',
    apply: 'build',
    configResolved(config) {
      root = config.root
      outDir = path.resolve(config.root, config.build.outDir)
    },
    closeBundle: {
      order: 'post',
      handler() {
        const manifestFile = path.join(outDir, '.vite', 'manifest.json')
        if (!fs.existsSync(manifestFile)) return
        const manifest: Record<string, ManifestChunk> = JSON.parse(fs.readFileSync(manifestFile, 'utf8'))
        const files = new Set<string>()
        const walk = (name: string) => {
          const chunk = manifest[name]
          if (!chunk || files.has(chunk.file)) return
          files.add(chunk.file)
          for (const f of [...(chunk.css ?? []), ...(chunk.assets ?? [])]) files.add(f)
          for (const i of chunk.imports ?? []) walk(i)
          for (const d of chunk.dynamicImports ?? []) if (!/Docs|Admin/.test(d)) walk(d)
        }
        for (const [name, chunk] of Object.entries(manifest)) if (chunk.isEntry) walk(name)
        const publicFiles = fs.readdirSync(path.join(root, 'public')).filter((f) => !f.startsWith('.'))
        const urls = ['/', ...[...files].sort().map((f) => `/${f}`), ...publicFiles.sort().map((f) => `/${f}`)]
        const template = fs.readFileSync(path.join(root, 'sw', 'sw.js'), 'utf8')
        const hash = createHash('sha256').update(template)
        for (const url of urls) hash.update(url).update(fs.readFileSync(path.join(outDir, url === '/' ? 'index.html' : url)))
        const sw = template
          .replace('__BUILD__', hash.digest('hex').slice(0, 12))
          .replace("/* __PRECACHE__ */ ['/']", JSON.stringify(urls))
        fs.writeFileSync(path.join(outDir, 'sw.js'), sw)
        // Only the plugin needed it; there is no reason to serve it.
        fs.rmSync(path.join(outDir, '.vite'), { recursive: true })
      },
    },
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss(), serviceWorker()],
  build: { manifest: true },
  resolve: { alias: { '@': path.resolve(__dirname, './src') } },
  server: {
    proxy: {
      '/api': 'http://localhost:8080',
      '/mcp': 'http://localhost:8080',
      '/calendar': 'http://localhost:8080',
      '/.well-known': 'http://localhost:8080',
    },
  },
})
