import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'

// Playwright intercepts only the first request in an HTTP redirect chain.
// Serve the built shell for real follow-up navigations in routing tests.
const shell = new URL('../../node_modules/.cache/jewgle-browser/index.html', import.meta.url)
createServer(async (request, response) => {
  const url = new URL(request.url, 'http://localhost:4173')
  if (url.pathname === '/auth/callback' || url.pathname === '/join') {
    response.writeHead(308, { Location: '/' + url.search }).end()
    return
  }
  if (url.pathname === '/') {
    response.writeHead(200, { 'Content-Type': 'text/html' }).end(await readFile(shell))
    return
  }
  response.writeHead(404).end()
}).listen(4173)
