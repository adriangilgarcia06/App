// Servidor local para probar la app sin Supabase: npm install && npm run dev
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { extname, join, normalize, sep } from 'node:path'
import { openDb } from './db.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const port = process.env.PORT || 8080
const { rpc } = await openDb()
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' }

createServer(async (req, res) => {
  const send = (code, type, body) => { res.writeHead(code, { 'content-type': type }); res.end(body) }
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname)
  if (path.startsWith('/rest/v1/rpc/')) {
    let body = ''
    for await (const chunk of req) body += chunk
    try { send(200, 'application/json', JSON.stringify(await rpc(path.slice(13), JSON.parse(body || '{}'))) ?? 'null') }
    catch (e) { send(400, 'application/json', JSON.stringify({ message: e.message })) }
    return
  }
  if (path === '/config.js') return send(200, types['.js'], `window.PORRA = { url: location.origin, key: 'local' }`)
  const file = normalize(join(root, path === '/' ? 'index.html' : path))
  if (!file.startsWith(root) || file.startsWith(join(root, 'dev') + sep)) return send(404, 'text/plain', 'No existe')
  try { send(200, types[extname(file)] || 'text/plain', await readFile(file)) } catch { send(404, 'text/plain', 'No existe') }
}).listen(port, () => console.log(`La Porra en http://localhost:${port} (los datos se borran al parar)`))
