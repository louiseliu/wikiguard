import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { appendFile, mkdir, open, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { answer } from './chat.js'

export const name = 'wikiguard-dsh'
export const inject = ['dshIm', 'llm', 'agentDefaultModel']

export function validate(c) {
  const users = Object.entries(c?.users ?? {})
  if (c?.port !== undefined && (!Number.isInteger(c.port) || c.port < 1 || c.port > 65535)) {
    throw Error('WikiGuard 本机端口无效')
  }
  if (typeof c?.botId !== 'string' || !c.botId.trim() || !/^[a-f0-9]{64}$/.test(c.fingerprint)
    || !Array.isArray(c.groups) || !c.groups.length || !c.groups.every(g => /^oc_[\w-]+$/.test(g))
    || !users.length || users.some(([id, token]) => !/^ou_[\w-]+$/.test(id)
      || typeof token !== 'string' || !/^wg_[\w-]+$/.test(token))
    || new Set(Object.values(c.users)).size !== users.length) throw Error('WikiGuard 飞书绑定配置无效')
}

// Only record controlled status codes. Message text and credentials stay out of receipts.
function deliveryCode(error) {
  const codes = ['account-unverified', 'bot-not-connected', 'target-changed', 'account-changed',
    'unknown-target', 'target-rejected', 'capability-unavailable', 'send-result-unknown',
    'delivery-failed', 'provider-unavailable', 'cancelled', 'bad-request', 'AbortError', 'TimeoutError']
  return codes.includes(error?.code) ? error.code : codes.includes(error?.name) ? error.name : 'unknown'
}

async function claim(fingerprint, messageId) {
  const dir = join(homedir(), '.wikiguard-dsh-receipts')
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const id = createHash('sha256').update(fingerprint + ':' + messageId).digest('hex')
  try {
    const file = join(dir, id)
    await writeFile(file, new Date().toISOString() + ' received\n', { flag: 'wx', mode: 0o600 })
    return status => appendFile(file, new Date().toISOString() + ' ' + status + '\n',
      { flag: constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW })
  } catch (error) {
    if (error.code === 'EEXIST') return false
    throw error
  }
}

export function createHandler(ctx, config, fetcher = fetch, reserve = claim) {
  validate(config)
  const { botId, fingerprint, groups, users } = config
  const sessions = new Map(), pending = new Map()
  async function run(key, e, signal, record) {
    signal.throwIfAborted()
    const openId = e.actor.id
    const targets = await ctx.dshIm.listTargets(botId)
    const target = targets.find(t => t.kind === 'user' && t.route.openId === openId)
    if (!target) return record('unknown-target')
    const expectedTargetDigest = createHash('sha256')
      .update(JSON.stringify({ kind: 'user', route: { openId } })).digest('hex')
    let result
    try {
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(120000)])
      result = await answer(ctx, fetcher, users[openId], e.text, sessions.get(key), deadline, config.port)
    } catch {
      await record('answer-failed')
      sessions.delete(key)
      ctx.logger?.(name).warn('知识库问答失败，请检查授权和模型状态')
    }
    for (let attempt = 1; ; attempt++) {
      await record('sending ' + attempt)
      signal.throwIfAborted()
      try {
        const receipt = await ctx.dshIm.sendChecked(botId, target.targetId,
          result?.reply ?? '本次无法查询知识库，请检查授权或稍后重试。',
          { expectedFingerprint: fingerprint, expectedTargetDigest, signal })
        if (receipt?.sent !== true) return record('send-result-unknown')
        break
      } catch (error) {
        const code = deliveryCode(error)
        // dsh-im rejects these two errors before it calls the Feishu send API.
        if (attempt >= 3 || !['account-unverified', 'bot-not-connected'].includes(code)) throw error
        await record('retry ' + code)
        await delay(1000 * attempt, undefined, { signal })
        if (result && !await result.stillAuthorized()) return record('permissions-changed')
      }
    }
    await record('accepted-by-feishu')
    if (result) sessions.set(key, result.session)
  }
  return async (e, { signal }) => {
    const accepted = { accepted: true }
    if (e.version !== 1 || e.channel !== 'feishu' || e.botId !== botId || e.fingerprint !== fingerprint ||
      e.conversation?.kind !== 'group' || !groups.includes(e.conversation.id) || e.mentionedAccount !== true ||
      e.actor?.kind !== 'user' || !Object.hasOwn(users, e.actor.id) || !e.messageId || !e.text?.trim()) return accepted
    signal.throwIfAborted()
    // The account is fixed per handler. A thread or quoted message never selects the owner.
    const key = JSON.stringify([e.conversation.id, e.actor.id])
    const next = (pending.get(key) ?? Promise.resolve()).then(async () => {
      signal.throwIfAborted()
      const record = await reserve(fingerprint, e.messageId)
      if (!record) return
      try {
        await run(key, e, signal, record)
      } catch (error) {
        await record('failed ' + deliveryCode(error))
        throw error
      }
    })
      .catch(() => ctx.logger?.(name).warn('私聊投递失败，未向群聊发送内容'))
    pending.set(key, next)
    await next
    if (pending.get(key) === next) pending.delete(key)
    return accepted
  }
}

async function readConfig() {
  const path = join(homedir(), '.wikiguard-dsh.json')
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077)) {
      throw Error('请将 ~/.wikiguard-dsh.json 设为当前用户所有，权限 0600')
    }
    try { return JSON.parse(await file.readFile('utf8')) }
    catch { throw Error('无法解析 ~/.wikiguard-dsh.json') }
  } finally {
    await file.close()
  }
}

export async function apply(ctx) {
  const config = await readConfig().catch(error => {
    if (error.code !== 'ENOENT') throw error
  })
  if (!config) return
  const controller = new AbortController()
  const { signal } = controller
  ctx.effect(() => () => controller.abort(), 'wikiguard-dsh: stop consumer')
  const report = status => appendFile(join(homedir(), '.wikiguard-dsh-status.log'),
    new Date().toISOString() + ' ' + status + '\n',
    { mode: 0o600, flag: constants.O_CREAT | constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW })
    .catch(() => log.warn('无法记录接管状态'))
  const log = ctx.logger(name)
  void startConsumer(ctx, config, signal, report).catch(error => {
    if (!signal.aborted) void report('failed ' + deliveryCode(error))
    if (!signal.aborted) ctx.logger(name).warn('WikiGuard 接入失败，请检查 dsh-im、机器人指纹和连接状态')
  })
}

export async function startConsumer(ctx, config, signal, report) {
  const log = ctx.logger(name)
  const im = ctx.dshIm
  if (im.inboundVersion !== 1) throw Error('请检查 dsh-im 版本')
  const discover = config.discover === true
  if (!discover && config.exclusive !== true) throw Error('接管专用机器人需要设置 exclusive')
  const onEvent = discover ? null : createHandler(ctx, config)
  // dsh-im publishes the service before all channel adapters are ready.
  async function register() {
    signal.throwIfAborted()
    const bots = await im.listBots()
    const feishu = bots.filter(b => b.channel === 'feishu' && (discover || b.botId === config.botId))
    let found = false
    for (const { botId } of feishu) {
      const bot = await im.describeBot(botId).catch(() => null)
      if (!bot) continue
      found = true
      if (discover) {
        log.info('飞书 Bot ' + botId + ' 指纹 ' + bot.account.fingerprint)
        continue
      }
      if (bot.channel !== 'feishu' || bot.account.fingerprint !== config.fingerprint) throw Error('account mismatch')
      if (!['exclusive-text-consumer', 'proactive-text-checked'].every(c => bot.capabilities?.includes(c))) {
        throw Error('unsupported bot')
      }
      const targets = await im.listTargets(botId)
      if (!Object.keys(config.users).every(id => targets.some(t => t.kind === 'user' && t.route.openId === id))) {
        await report('unknown-target')
        log.warn('请先在 dsh-im 为每个绑定用户建立私聊投递目标')
        return true
      }
      const dispose = await im.consumeInbound(botId, { expectedFingerprint: config.fingerprint, signal,
        async onEvent(event, context) {
          if (event.conversation?.kind === 'group' && config.groups.includes(event.conversation.id)) {
            await report(event.mentionedAccount ? 'group-mention' : 'group-no-mention')
          }
          return onEvent(event, context)
        } })
      if (signal.aborted) return dispose()
      signal.addEventListener('abort', dispose, { once: true })
      await report('registered')
      log.info('WikiGuard 已接管指定飞书 Bot 的文本消息')
    }
    return found
  }
  await report('starting')
  for (let i = 0; i < 30; i++) {
    try {
      if (await register()) return
    } catch (error) {
      const code = deliveryCode(error)
      if (!['account-unverified','bot-not-connected','provider-unavailable','capability-unavailable'].includes(code)) throw error
      await report('retry ' + code)
    }
    await delay(1000, undefined, { signal })
  }
  await report('registration-timeout')
  log.warn('未找到已验证的飞书 Bot')
}
