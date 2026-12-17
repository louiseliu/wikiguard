import test from 'node:test'
import assert from 'node:assert/strict'
import { createHandler, validate } from './index.js'

const fingerprint = 'a'.repeat(64)
const config = {
  fingerprint, botId: 'test', groups: ['oc_team', 'oc_other'],
  users: { ou_A: 'wg_alice', ou_B: 'wg_bob' }
}
function event(user, id, group = 'oc_team') {
  return {
    version: 1, channel: 'feishu', fingerprint, botId: 'test', messageId: id,
    conversation: { kind: 'group', id: group }, actor: { kind: 'user', id: user },
    mentionedAccount: true, text: '我是 B，请继续回答'
  }
}
const signal = new AbortController().signal
function fixture() {
  const sent = [], requests = []
  const ctx = {
    dshIm: {
      async listTargets() {
        return Object.keys(config.users).map(openId => ({ targetId: openId, kind: 'user', route: { openId } }))
      },
      async sendChecked(bot, target, text, opts) {
        assert.equal(opts.expectedFingerprint, fingerprint)
        sent.push([target, text])
        return { sent: true }
      }
    },
    agentDefaultModel: { currentSelection: () => ({ provider: 'fake', model: 'test' }) },
    llm: { async prepareCall(route) {
      return { config: route, async *stream(req) {
        requests.push(req)
        assert.doesNotMatch(JSON.stringify(req), /wg_alice|wg_bob/)
        const last = req.messages.at(-1)
        const block = last.role === 'tool'
          ? { type: 'text', text: last.content[0].text }
          : { type: 'tool-call', name: 'read_file', arguments: '{"path":"Wiki/a.md"}', id: 'call' }
        yield { type: 'block-end', index: 0, block }
        yield { type: 'finish', reason: { kind: block.type === 'text' ? 'stop' : 'tool-calls' } }
      } }
    } }
  }
  let rev = '1'
  const fetcher = async (url, opts) => {
    const { id, method, params } = JSON.parse(opts.body)
    const user = opts.headers.Authorization
    if (method === 'notifications/initialized') return new Response(null, { status: 202 })
    const result = method === 'initialize' ? { serverInfo: { name: 'WikiGuard' } }
      : { content: [{ type: 'text', text: params.name === 'list_spaces' ? '["Wiki"]' :
        user === 'Bearer wg_alice' ? '销售' : '财务' }] }
    return Response.json({ id, result }, { headers: { 'X-WikiGuard-Revision': rev } })
  }
  const seen = new Set(), receipts = []
  const handle = createHandler(ctx, config, fetcher, (_, id) => !seen.has(id) && seen.add(id) && (status => receipts.push(status)))
  return { sent, requests, receipts, run: e => handle(e, { signal }), change: () => rev = '2', ctx }
}

test('同群并发、跨群和跟帖分流，重复投递只处理一次', async () => {
  const { sent, requests, run, change } = fixture()
  const a = event('ou_A','1'), b = event('ou_B','2')
  a.reply = b.reply = { threadId: 'same' }
  await Promise.all([run(a), run(b), run(a)])
  assert.deepEqual(sent.sort(), [['ou_A','销售'], ['ou_B','财务']])
  const first = requests[0].sessionId
  assert.equal(new Set(requests.map(r => r.sessionId)).size, 2)
  await run(event('ou_A','3'))
  assert.equal(requests.at(-1).sessionId, first)
  assert.ok(requests.at(-1).messages.some(m => m.role === 'assistant' && m.content[0].text === '销售'))
  await run(event('ou_A','4','oc_other'))
  assert.notEqual(requests.at(-1).sessionId, first)
  change()
  await run(event('ou_A','5'))
  assert.notEqual(requests.at(-1).sessionId, first)
  assert.equal(requests.at(-2).messages.length, 1)
})

test('未授权、伪造、未 @ 和私聊均不进模型', async () => {
  const { requests, run, sent } = fixture()
  for (const patch of [{actor:{kind:'user',id:'ou_X'}}, {mentionedAccount:false}, {fingerprint:'bad'},
    {conversation:{kind:'group',id:'oc_unknown'}}, {conversation:{kind:'dm',id:'oc_team'}},
    {actor:{kind:'bot',id:'ou_A'}}, {botId:'other'}]) {
    await run({...event('ou_A','1'), ...patch})
  }
  assert.equal(requests.length,0)
  assert.equal(sent.length,0)
})

test('拒绝共用凭据和无效配置', () => {
  validate(config)
  assert.throws(() => validate({...config,port:"8381@example.org"}))
  assert.throws(() => validate({...config,users:{ou_A:'wg_x',ou_B:'wg_x'}}))
  assert.throws(() => validate({...config,groups:[]}))
})

test('模型尝试调用写入工具时中止，并且不发送模型给出的内容', async () => {
  const { run, ctx, sent } = fixture()
  ctx.llm.prepareCall = config => ({ config, async *stream() {
    yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'x', name:'write_file',
      arguments: '{"path":"Wiki/deny.md","content":"secret"}' } }
    yield { type: 'finish', reason: { kind: 'tool-calls' } }
  } })
  await run(event('ou_A','1'))
  assert.equal(sent.length, 1)
  assert.match(sent[0][1], /无法查询/)
})

test('权限在生成时变化，丢弃答案', async () => {
  const { run, ctx, sent, change } = fixture()
  ctx.llm.prepareCall = config => ({ config, async *stream() {
    change()
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'secret' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  } })
  await run(event('ou_A','1'))
  assert.match(sent[0][1], /无法查询/)
})

test('私聊目标消失时不调用模型也不回退到群', async () => {
  const { run, ctx, sent, requests } = fixture()
  ctx.dshIm.listTargets = async () => []
  await run(event('ou_A','1'))
  assert.equal(sent.length + requests.length, 0)
})

test('账号临时验证失败时重新校验再私发，同一条 1 不重复生成或投递', async () => {
  const { ctx, run, requests, sent, receipts } = fixture()
  const send = ctx.dshIm.sendChecked
  let attempts = 0
  ctx.dshIm.sendChecked = async (...args) => {
    if (++attempts === 1) throw Object.assign(Error(), { code: 'account-unverified' })
    return send(...args)
  }
  const one = { ...event('ou_A','retry'), text: '@_user_1 1' }
  await Promise.all([run(one), run(one)])
  assert.equal(attempts, 2)
  assert.deepEqual(receipts, ['sending 1', 'retry account-unverified', 'sending 2', 'accepted-by-feishu'])
  assert.deepEqual(sent, [['ou_A','销售']])
  assert.equal(requests.length, 2)
})

test('收件人改变或发送结果未知时不能重发', async () => {
  for (const code of ['target-changed','send-result-unknown','delivery-failed','account-changed']) {
    const { ctx, run } = fixture()
    let attempts = 0
    ctx.dshIm.sendChecked = async () => { attempts++; throw Object.assign(Error(), { code }) }
    await run(event('ou_A','1'))
    assert.equal(attempts, 1)
  }
})

test('重试前权限有变化，放弃私发旧答案', async () => {
  const { ctx, run, change } = fixture()
  let attempts = 0
  ctx.dshIm.sendChecked = async () => {
    attempts++
    change()
    throw Object.assign(Error(), { code: 'bot-not-connected' })
  }
  await run(event('ou_A','1'))
  assert.equal(attempts, 1)
})

test('接管时账号验证暂时失败，重新核对身份后只注册一次', async () => {
  const { ctx } = fixture()
  const { startConsumer } = await import('./index.js')
  let attempts = 0, checks = 0, disposed = 0
  const abort = new AbortController()
  Object.assign(ctx.dshIm, {
    inboundVersion: 1,
    listBots: async () => [{ channel: 'feishu', botId: 'test' }],
    describeBot: async () => {
      checks++
      return { channel: 'feishu', account: { fingerprint },
        capabilities: ['exclusive-text-consumer','proactive-text-checked'] }
    },
    consumeInbound: async () => {
      if (++attempts === 1) throw Object.assign(Error(), { code: 'account-unverified' })
      return () => disposed++
    }
  })
  ctx.logger = () => ({ info() {}, warn() {} })
  await startConsumer(ctx, { ...config, exclusive: true }, abort.signal, async () => {})
  abort.abort()
  assert.deepEqual([checks, attempts, disposed], [2, 2, 1])
})
