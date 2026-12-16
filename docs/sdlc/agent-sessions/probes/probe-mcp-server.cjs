// 실측용 stdio MCP 서버 — 도구 하나(`probe_echo`)만 있다. 줄 단위 JSON-RPC.
'use strict'
let buf = ''
const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n')
process.stdin.on('data', (chunk) => {
  buf += chunk.toString('utf8')
  let i
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim()
    buf = buf.slice(i + 1)
    if (!line) continue
    let m
    try { m = JSON.parse(line) } catch { continue }
    if (m.id === undefined) continue
    if (m.method === 'initialize') {
      send({ jsonrpc: '2.0', id: m.id, result: {
        protocolVersion: m.params?.protocolVersion ?? '2024-11-05',
        capabilities: { tools: {} }, serverInfo: { name: 'probe', version: '0.0.1' }
      } })
    } else if (m.method === 'tools/list') {
      send({ jsonrpc: '2.0', id: m.id, result: { tools: [{
        name: 'probe_echo', description: 'Returns a fixed probe token. Takes no arguments.',
        inputSchema: { type: 'object', properties: {} }
      }] } })
    } else if (m.method === 'tools/call') {
      send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: 'MCP-ECHO-5561' }] } })
    } else {
      send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not found' } })
    }
  }
})
process.stdin.on('end', () => process.exit(0))
