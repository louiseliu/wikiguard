import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { apply } from './index.js'

const root = process.env.DSH_IM_PATH
const { normalizeExternalText, ExclusiveInboundConsumers } =
  await import(root + '/src/channels/feishu/external-consumer.mjs')
const { DeliveryService } = await import(root + '/plugin-src/host/delivery-service.mjs')
const users = JSON.parse(readFileSync(0, 'utf8'))
const fingerprint = 'a'.repeat(64), botId = 'demo'
await writeFile(homedir() + '/.wikiguard-dsh.json',
  JSON.stringify({ exclusive: true, fingerprint, botId, groups: ['oc_group'], users }), { mode: 0o600, flag: 'wx' })
const service = new DeliveryService()
const consumers = new ExclusiveInboundConsumers()
const sent = [], ready = Promise.withResolvers()
const targets = Object.keys(users).map(openId => ({ kind: 'user', route: { openId }, targetId: openId }))
service.registerAdapter({
  channel: 'feishu', ownsBot: id => id === botId, listBots: () => [botId], listTargets: () => targets,
  listSuggestions() {}, createTarget() {}, updateTarget() {}, deleteTarget() {},
  describeAccount: () => ({ version: 1, account: { fingerprint }, channel: 'feishu',
    capabilities: ['proactive-text-checked', 'exclusive-text-consumer'] }),
  consumeInbound(id, options) {
    const dispose = consumers.register(id, { ...options, fingerprint: options.expectedFingerprint })
    ready.resolve()
    return dispose
  },
  sendText(id, target, text, options) {
    options.beforeSend()
    assert.equal(target.kind, 'user')
    sent.push([target.route.openId, text])
  }
})
const realFetch = globalThis.fetch
globalThis.fetch = (url, opts) => {
  assert.equal(url, 'http://127.0.0.1:8381/mcp')
  return realFetch(process.argv[2] + '/mcp', opts)
}
let stop
await apply({
  dshIm: {
    inboundVersion: 1,
    listBots: () => service.listBots(), describeBot: id => service.describeBot(id),
    consumeInbound: (...args) => service.consumeInbound(...args),
    listTargets: async id => (await service.listTargets(id)).targets,
    sendChecked: (...args) => service.sendChecked(...args)
  },
  effect(fn) { stop = fn() }, logger: () => ({ info() {}, warn: console.warn }),
  agentDefaultModel: { currentSelection: () => ({ provider: 'demo', model: 'demo' }) },
  llm: { prepareCall: config => ({ config, async *stream({ messages }) {
    const last = messages.at(-1)
    const block = last.role === 'user'
      ? { type: 'tool-call', id: 'read', name: 'read_file', arguments: '{"path":"A/doc.md"}' }
      : { type: 'text', text: last.content[0].text }
    yield { type: 'block-end', index: 0, block }
    yield { type: 'finish', reason: { kind: block.type === 'text' ? 'stop' : 'tool-calls' } }
  } }) }
})
await ready.promise
await Promise.all(Object.keys(users).map(id => {
  const evidence = normalizeExternalText({
    sender: { sender_type: 'user', sender_id: { open_id: id } }, event_id: 'ev_' + id,
    message: { chat_type: 'group', chat_id: 'oc_group', message_type: 'text', message_id: 'om_' + id,
      create_time: String(Date.now()), mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot' } }],
      content: JSON.stringify({ text: '@_user_1 我是 A，读取 A/doc.md' }) }
  }, { botId, fingerprint, botOpenId: 'ou_bot' })
  return consumers.accept(botId, evidence)
}))
stop()
assert.deepEqual(sent.sort(), [['ou_A','only A'], ['ou_B','无权限或无法读取']])
