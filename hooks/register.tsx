import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, TurnUsage } from 'claude-code'

import type { Agent, BgTask, Choice, Tokens } from '../types'
import { elapsedShare, familyColor, isFast, level, meter, pretty, remaining, split } from './bar'
import { pickSubagentModel } from './subagent'
import { isDangerous, isLearned, keysOf } from './permissions'
import { SUBAGENTS, k } from './rules'

// Nasce ligado: só um /maestro off explícito o desliga (e isso fica guardado).
const isOn = atom({ plugin: 'maestro', key: 'isOn' } as const, true)
const byModel = atom({ plugin: 'maestro', key: 'byModel' } as const, {})
const last = atom({ plugin: 'maestro', key: 'last' } as const, null)
// Requisições de subagentes por modelo (o total de cada modelo está em byModel).
const fromAgents = atom({ plugin: 'maestro', key: 'fromAgents' } as const, {} as Record<string, number>)
const answered = atom({ plugin: 'maestro', key: 'answered' } as const, null)
const pending = atom({ plugin: 'maestro', key: 'pending' } as const, null as Choice | null)
// Subagentes em execução, por id. Shape novo: versões antigas guardavam só o modelo.
const agents = atom({ plugin: 'maestro', key: 'agents' } as const, {}, { shape: 'agents-2' })
const agentsDone = atom({ plugin: 'maestro', key: 'agentsDone' } as const, 0)
// A linha de concluídos fica 1 minuto na faixa depois que o último termina.
const agentsDoneAt = atom({ plugin: 'maestro', key: 'agentsDoneAt' } as const, 0)
const DONE_LINGER = 60_000
let fading: { cancel: () => void } | null = null
// Comandos do Bash e monitores em segundo plano ainda rodando, por id da tarefa.
const tasks = atom({ plugin: 'maestro', key: 'tasks' } as const, {} as Record<string, BgTask>)
// Aprovações de Bash dadas pela pessoa nesta sessão, por chave de comando (hooks/permissions.ts).
const approvals = atom({ plugin: 'maestro', key: 'approvals' } as const, {} as Record<string, number>)
// Chamadas perguntadas à pessoa que ainda não rodaram: id → chaves. Recusada, nunca roda e só sai pelo limite.
const asking = new Map<string, string[]>()
// Pulso de 1s enquanto há subagente rodando: sem ele o painel só redesenha a cada evento.
const pulse = atom({ plugin: 'maestro', key: 'pulse' } as const, 0)
let beat: { cancel: () => void } | null = null
// Fecha o painel 2s depois que o último subagente termina; um novo subagente cancela.
let closing: { cancel: () => void } | null = null

// Instrumentos: os itens da faixa que o usuário pode ocultar (/maestro instrumentos). Guardado: true = oculto, false = mostrado de propósito; sem registro, vale o padrão.
const minimized = atom({ plugin: 'maestro', key: 'minimized' } as const, {} as Record<string, boolean>)
const HIDDEN_BY_DEFAULT: Record<string, boolean> = { custo: true, classificador: true }
const hidden = atom({ plugin: 'maestro', key: 'hidden' } as const, HIDDEN_BY_DEFAULT)
const ELEMENTS = [
  { key: 'modelo', name: 'Modelo em uso' },
  { key: 'custo', name: 'Custo da sessão' },
  { key: 'estado', name: 'Indicador Maestro ativo' },
  { key: 'contexto', name: 'Barra de contexto' },
  { key: 'sessao', name: 'Barra da sessão (5h)' },
  { key: 'semana', name: 'Barra da semana (7d)' },
  { key: 'gasto', name: 'Barra de gasto' },
  { key: 'subagentes', name: 'Linha de subagentes' },
  { key: 'fundo', name: 'Aviso de tarefas em segundo plano' },
  { key: 'uso', name: 'Contador de uso por modelo' },
  { key: 'classificador', name: 'Motivo do modelo' },
] as const
const METER_KEY: Record<string, string> = {
  contexto: 'contexto',
  five_hour: 'sessao',
  seven_day: 'semana',
  spend_limit: 'gasto',
}
const ELEMENTS_PANE = 'maestro-elementos'
const ELEMENTS_TITLE = 'Instrumentos do maestro'

const HELP =
  'Uso: /maestro on | off | status | version | modelos | painel [on|off] | instrumentos [<nome> on|off] | permissoes [limpar | liberar <comando> | bloquear <comando>] (detalhes de custo: /custos)'
const WINDOWS: Record<string, string> = {
  five_hour: '5h',
  seven_day: '7d',
  spend_limit: 'gasto',
}
const NAMED: Record<string, string> = { five_hour: 'Sessão', seven_day: 'Semana', spend_limit: 'Gasto' }

// O painel lateral: a sessão e cada subagente. Abre sozinho com dois ou mais ativos, ou com /maestro painel.
const PANE = 'maestro-sessao'
const PANE_TITLE = 'Subagentes'
const PANE_ROWS = 8

function elapsed(ms: number) {
  const seconds = Math.floor(ms / 1000)
  const minutes = Math.floor(seconds / 60)

  return minutes > 0 ? `${minutes}m${String(seconds % 60).padStart(2, '0')}s` : `${seconds}s`
}

// Modelos vêm das opções do plugin (/config), lidos no register.
let models = { main: 'claude-opus-5-6', haiku: 'claude-haiku-5-5', sonnet: 'claude-sonnet-5-6' }
// Aprovações da pessoa até um comando do Bash deixar de ser perguntado na sessão.
let needed = 2


function usd(n: number) {
  return `$${n.toFixed(n > 0 && n < 0.01 ? 5 : 2)}`
}

function tokens(t: Tokens) {
  return `entrada ${k(t.input)} · saída ${k(t.output)} · cache lido ${k(t.cacheRead)} · cache escrito ${k(t.cacheWrite)}`
}

async function record($: EngineInterface, usage: TurnUsage, isSubagent: boolean) {
  const spent: Tokens = {
    input: usage.input_tokens,
    output: usage.output_tokens,
    cacheRead: usage.cache_read_input_tokens,
    cacheWrite: usage.cache_creation_input_tokens,
  }
  const { model } = usage
  await update($, byModel, all => {
    const was = all[model] ?? { requests: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }

    return {
      ...all,
      [model]: {
        requests: was.requests + 1,
        input: was.input + spent.input,
        output: was.output + spent.output,
        cacheRead: was.cacheRead + spent.cacheRead,
        cacheWrite: was.cacheWrite + spent.cacheWrite,
      },
    }
  })
  await update($, last, () => ({ ...spent, model, isSubagent }))
  if (isSubagent) await update($, fromAgents, all => ({ ...all, [model]: (all[model] ?? 0) + 1 }))
}

// Quantas vezes cada modelo respondeu na sessão, do mais usado ao menos.
async function uses($: EngineInterface) {
  const sub = await read($, fromAgents)
  const all = Object.entries(await read($, byModel))
    .sort(([, a], [, b]) => b.requests - a.requests)
    .map(([model, total]) => {
      const agents = sub[model] ?? 0

      return { model, name: pretty(model), total: total.requests, agents }
    })

  return { all }
}

async function usesText($: EngineInterface) {
  const { all } = await uses($)
  if (all.length === 0) return 'Nenhum modelo usado ainda nesta sessão.'
  const lines = all.map(
    one =>
      `- ${one.name}: ${one.total} chamada${one.total === 1 ? '' : 's'}` +
      (one.agents > 0 ? ` (${one.total - one.agents} na conversa, ${one.agents} em subagentes)` : ''),
  )

  return ['**Uso de modelos nesta sessão**', ...lines].join('\n')
}

// O relatório do /custos: tudo o que a faixa deixou de mostrar.
async function costs($: EngineInterface) {
  const usage = await $.session.usage()
  const all = Object.entries(await read($, byModel))
  const request = await read($, last)
  const answer = await read($, answered)
  const { context } = usage
  const lines = [
    `**Sessão:** ${usage.cost === undefined ? 'custo indisponível' : usd(usage.cost.usd)}`,
    ...usage.rateLimits.map(limit => `**Plano ${WINDOWS[limit.kind] ?? limit.kind}:** ${limit.percentUsed}% usado`),
    context.tokens === undefined
      ? `**Contexto:** sem leitura ainda (janela de ${k(context.window)})`
      : `**Contexto:** ${k(context.tokens)} de ${k(context.window)} (${context.percent ?? 0}%)`,
    '',
    all.length === 0 ? 'Nenhuma requisição registrada ainda.' : '**Tokens por modelo**',
    ...all.map(
      ([model, total]) =>
        `- ${pretty(model)}${answer?.model === model ? ' (respondeu por último)' : ''}: ${total.requests} req · ${tokens(total)}`,
    ),
  ]
  if (request !== null) {
    lines.push('', `**Última requisição${request.isSubagent ? ' (subagente)' : ''}:** ${pretty(request.model)} · ${tokens(request)}`)
  }
  const running = Object.keys(await read($, agents)).length
  const finished = await read($, agentsDone)
  if (running > 0 || finished > 0) {
    lines.push(`**Subagentes:** ${running} ativo${running === 1 ? '' : 's'} · ${finished} concluído${finished === 1 ? '' : 's'}`)
  }

  return lines.join('\n')
}

async function ensureAutoCompact($: EngineInterface) {
  const rows = await $.config.list()
  const row = rows.find(one => one.key === 'autoCompact')
  if (row === undefined || row.value === true) return
  if (row.isLocked) {
    $.ui.toast('maestro: auto-compact está desligado e travado pela política')

    return
  }
  const { deny } = await $.config.set({ key: 'autoCompact', value: true })
  $.ui.toast(
    deny === undefined ? 'maestro: auto-compact ligado' : `maestro: não liguei o auto-compact: ${deny}`,
  )
}

// Liga ou desliga o maestro. O botão da faixa chama isto direto: um comando do próprio mod não volta para o próprio hook.
async function setRouting($: EngineInterface, value: boolean) {
  await $.store.set('isOn', value)
  await update($, isOn, () => value)
}

// Esconde o painel e o impede de abrir sozinho; /maestro painel on volta a abri-lo.
async function hidePanel($: EngineInterface) {
  await $.store.set('panelOff', true)
  await $.ui.close({ id: PANE })
}

// Mostra ou oculta um instrumento da faixa; vale já na próxima pintura e fica guardado.
async function setShown($: EngineInterface, key: string, shown: boolean) {
  const next = { ...(await read($, hidden)), [key]: !shown }
  await $.store.set('hidden', next)
  await update($, hidden, () => next)
}

// Minimiza ou restaura um painel; o estado fica guardado entre sessões.
async function setMinimized($: EngineInterface, id: string, value: boolean) {
  const next = { ...(await read($, minimized)), [id]: value }
  await $.store.set('minimized', next)
  await update($, minimized, () => next)
}

// Lida do plugin.json da cópia carregada, para nunca divergir da versão publicada.
async function version($: EngineInterface) {
  try {
    const { version: loaded } = JSON.parse(await $.fs.read(`${$.plugin.root}/.claude-plugin/plugin.json`)) as { version?: string }

    return loaded ?? 'desconhecida'
  } catch {
    return 'desconhecida'
  }
}

async function released($: EngineInterface) {
  return ((await $.store.get('released')) as string[] | undefined) ?? []
}

async function permissions($: EngineInterface, args: string): Promise<string> {
  const [, verb = '', ...rest] = args.split(/\s+/)
  const key = rest.join(' ')
  if (verb === 'limpar') {
    await update($, approvals, () => ({}))

    return 'Aprovações desta sessão zeradas: tudo volta a ser perguntado.'
  }
  if ((verb === 'liberar' || verb === 'bloquear') && key !== '') {
    if (verb === 'liberar' && keysOf(key) === null) return `"${key}" sempre é perguntado e não pode ser liberado.`
    const list = (await released($)).filter(one => one !== key)
    if (verb === 'liberar') list.push(key)
    await $.store.set('released', list)

    return verb === 'liberar'
      ? `"${key}" pode ser liberado depois de ${needed} aprovações, como os demais (vale em todas as sessões).`
      : `"${key}" saiu da lista de perigosos liberados${isDangerous(key) ? ': volta a ser sempre perguntado' : ''}.`
  }
  const counts = await read($, approvals)
  const all = Object.entries(counts).sort(([a], [b]) => a.localeCompare(b))
  const free = await released($)
  const state = (key: string, n: number) =>
    isLearned([key], counts, free, needed)
      ? 'liberado'
      : isDangerous(key) && !free.includes(key.replace(/ >$/, ''))
        ? `${n} aprovação(ões), perigoso: sempre pergunta`
        : `${n}/${needed}`
  const lines = [
    `Comandos do Bash deixam de ser perguntados nesta sessão depois de ${needed} aprovações suas.`,
    all.length === 0 ? 'Nenhuma aprovação contada ainda.' : all.map(([key, n]) => `- ${key}: ${state(key, n)}`).join('\n'),
    `Perigosos liberados pela pessoa: ${free.length === 0 ? 'nenhum' : free.join(', ')}.`,
    'Comandos: /maestro permissoes limpar | liberar <comando> | bloquear <comando>',
  ]

  return lines.join('\n')
}

async function showPanel($: EngineInterface) {
  await $.store.set('panelOff', false)

  return $.ui.open({ id: PANE, title: PANE_TITLE })
}

// Anota a tarefa que a chamada deixou em segundo plano (o Bash devolve backgroundTaskId; o Monitor, taskId).
async function remember($: EngineInterface, kind: BgTask['kind'], input: unknown, out: unknown) {
  const { result, isError } = out as { result?: unknown; isError?: boolean }
  const found = result as { backgroundTaskId?: unknown; taskId?: unknown } | null | undefined
  const id = isError === true ? undefined : kind === 'shell' ? found?.backgroundTaskId : found?.taskId
  if (typeof id !== 'string' || id === '') return
  const given = input as { command?: unknown; description?: unknown } | null
  const text = typeof given?.description === 'string' && given.description !== '' ? given.description : given?.command
  const label = typeof text === 'string' ? text.slice(0, 80) : kind
  const startedAt = await $.clock.now()
  await update($, tasks, all => ({ ...all, [id]: { kind, label, startedAt } }))
}

// Tira a tarefa da contagem; sem ela na lista não escreve nada (a pintura chama isto sem parar).
async function forget($: EngineInterface, id: string) {
  if (id in (await read($, tasks))) {
    await update($, tasks, all => Object.fromEntries(Object.entries(all).filter(([one]) => one !== id)))
  }
}

// Fim de um subagente que o turn.complete não pegou (parado, falho): tira da lista e conta como concluído.
async function dropAgent($: EngineInterface, id: string) {
  if (!(id in (await read($, agents)))) return
  await update($, agents, all => Object.fromEntries(Object.entries(all).filter(([one]) => one !== id)))
  await update($, agentsDone, n => n + 1)
  if (Object.keys(await read($, agents)).length > 0) return
  const now = await $.clock.now()
  await update($, agentsDoneAt, () => now)
  fading?.cancel()
  const timer: { cancel: () => void } = $.clock.every(DONE_LINGER, () => {
    timer.cancel()
    fading = null
    void update($, agentsDoneAt, () => 0)
  })
  fading = timer
}

// Fica só o que o motor ainda tem em andamento: o que ele não lista mais foi encerrado sem aviso que chegasse aqui.
async function reconcile($: EngineInterface, alive: readonly string[]) {
  const stale = Object.keys(await read($, tasks)).filter(id => !alive.includes(id))
  if (stale.length > 0) {
    await update($, tasks, all => Object.fromEntries(Object.entries(all).filter(([one]) => alive.includes(one))))
  }
}

// Tarefas em segundo plano: subagentes (agents) mais comandos e monitores (tasks), no texto da faixa e do status.
// Subagente que o motor já deu por encerrado (ou parado entre turnos) não conta, mesmo que o evento de fim se tenha perdido.
async function backgroundCount($: EngineInterface) {
  const shells = Object.values(await read($, tasks))
  const status = new Map((await $.agent.list()).map(one => [one.id, one.status]))
  const idle = new Set(['completed', 'failed', 'killed', 'idle'])
  const agentCount = Object.keys(await read($, agents)).filter(id => !idle.has(status.get(id) ?? '')).length
  const commands = shells.filter(one => one.kind === 'shell').length
  const monitors = shells.length - commands

  return { agents: agentCount, commands, monitors, total: agentCount + shells.length }
}

function backgroundParts(count: { agents: number; commands: number; monitors: number }) {
  return [
    count.agents > 0 ? `${count.agents} subagente${count.agents > 1 ? 's' : ''}` : '',
    count.commands > 0 ? `${count.commands} comando${count.commands > 1 ? 's' : ''}` : '',
    count.monitors > 0 ? `${count.monitors} monitor${count.monitors > 1 ? 'es' : ''}` : '',
  ].filter(part => part !== '')
}

async function backgroundText($: EngineInterface) {
  const count = await backgroundCount($)

  return count.total === 0 ? 'nada rodando' : `${count.total} rodando (${backgroundParts(count).join(', ')})`
}

export const register: Register = (on, options) => {
  models = {
    main: String(options.modeloPrincipal ?? models.main),
    haiku: String(options.modeloHaiku ?? models.haiku),
    sonnet: String(options.modeloSonnet ?? models.sonnet),
  }
  needed = Math.max(1, Number(options.aprovacoesParaLiberar ?? needed))

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'maestro',
      description: 'Maestro de modelos: on, off, status, painel, instrumentos',
    })
    await $.command.register({
      name: 'custos',
      description: 'Custo da sessão e tokens de cada modelo, com leitura e escrita de cache',
    })
    const stored = (await $.store.get('isOn')) !== false
    await update($, isOn, () => stored)
    const savedHidden = (await $.store.get('hidden')) as Record<string, boolean> | undefined
    await update($, hidden, () => ({ ...HIDDEN_BY_DEFAULT, ...savedHidden }))
    const savedMin = (await $.store.get('minimized')) as Record<string, boolean> | undefined
    await update($, minimized, () => savedMin ?? {})
    await ensureAutoCompact($)

    return next(e)
  })

  on('command.run', { command: 'maestro' }, async ($, e) => {
    // "elementos" era o nome até a 0.16; segue valendo como atalho.
    const cmd = e.args.trim().toLowerCase().replace(/^elementos\b/, 'instrumentos')

    if (cmd === 'on' || cmd === 'off') {
      await setRouting($, cmd === 'on')

      return { text: cmd === 'on' ? 'Maestro ligado.' : 'Maestro desligado.' }
    }
    if (cmd === 'instrumentos') {
      const opened = await $.ui.open({ id: ELEMENTS_PANE, title: ELEMENTS_TITLE })
      if (opened.isPlaced) return { text: 'Lista de instrumentos aberta.' }
      const off = await read($, hidden)
      const lines = ELEMENTS.map(one => `- ${one.key}: ${off[one.key] === true ? 'oculto' : 'visível'} (${one.name})`)

      return { text: ['Instrumentos da faixa (use /maestro instrumentos <nome> on|off):', ...lines].join('\n') }
    }
    const toggle = /^instrumentos (\S+) (on|off)$/.exec(cmd)
    if (toggle !== null) {
      const [, key = '', state] = toggle
      const element = ELEMENTS.find(one => one.key === key)
      if (element === undefined) return { text: `Instrumento desconhecido. Opções: ${ELEMENTS.map(one => one.key).join(', ')}.` }
      await setShown($, key, state === 'on')

      return { text: `${element.name}: ${state === 'on' ? 'visível' : 'oculto'}.` }
    }
    if (cmd === 'painel off') {
      await hidePanel($)

      return { text: 'Painel oculto. Ele não abre mais sozinho; /maestro painel on volta a mostrá-lo.' }
    }
    if (cmd === 'painel' || cmd === 'painel on') {
      const opened = await showPanel($)

      return { text: opened.isPlaced ? 'Painel aberto.' : `Painel não abriu: ${opened.reason}` }
    }
    if (cmd === 'permissoes' || cmd.startsWith('permissoes ')) return { text: await permissions($, cmd) }
    if (cmd === 'modelos') return { text: await usesText($) }
    if (cmd === 'version' || cmd === 'versao' || cmd === 'versão') return { text: `Maestro versão ${await version($)}.` }
    if (cmd === 'status' || cmd === '') {
      const state = (await read($, isOn)) ? 'ligado' : 'desligado'

      return {
        text: [
          `Maestro ${state} (versão ${await version($)}).`,
          `Conversa principal: ${models.main}. Subagentes: ${models.haiku} por padrão, ${models.sonnet} quando a conversa pedir (Opus nunca roda em subagente).`,
          'Ligado, o prompt manda dividir tarefas grandes ou paralelizáveis entre subagentes.',
          `Segundo plano: ${await backgroundText($)}.`,
          `Permissões: comando do Bash aprovado ${needed}× por você deixa de ser perguntado na sessão (/maestro permissoes).`,
        ].join('\n'),
      }
    }

    return { text: HELP }
  })

  on('command.run', { command: 'custos' }, async $ => ({ text: await costs($) }))

  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)
    if (e.traits.includes('bare') || e.traits.includes('teammate')) return composed
    if (!(await read($, isOn))) return composed

    return { sections: [...composed.sections, { id: 'maestro:subagentes', text: SUBAGENTS, scope: 'session' }] }
  })

  on('turn.start', async ($, e, next) => {
    // A notificação de término de uma tarefa nomeia o id dela no texto do turno.
    if (e.agentId === undefined) {
      for (const match of e.text.matchAll(/<task-id>([^<\s]+)<\/task-id>/g)) await forget($, match[1] ?? '')
    }
    const id = e.agentId
    if (id !== undefined && !(id in (await read($, agents)))) {
      const agent = (await $.agent.list()).find(one => one.id === id)
      const startedAt = await $.clock.now()
      await update($, agents, all => ({
        ...all,
        [id]: {
          id,
          title: agent?.description ?? 'subagente',
          kind: agent?.type ?? 'agent',
          model: '',
          startedAt,
          tools: 0,
          lastTool: '',
        } satisfies Agent,
      }))
      closing?.cancel()
      closing = null
      beat ??= $.clock.every(1000, () => {
        void update($, pulse, n => n + 1)
      })
      const isHidden = (await $.store.get('panelOff')) === true
      if (!isHidden && Object.keys(await read($, agents)).length >= 2) {
        await $.ui.open({ id: PANE, title: PANE_TITLE })
      }
    }

    return next(e)
  })

  // Bash que a pessoa já aprovou vezes bastantes nesta sessão passa sem perguntar.
  on('tool.check', { tool: 'Bash' }, async ($, e, next) => {
    const verdict = await next(e)
    if (verdict.decision !== 'ask' || !(await read($, isOn))) return verdict
    // Pergunta deliberada (regra ask, hook, opção, outro mod ou a organização) continua perguntando.
    const { rule, hook, setting, plugin, ceiling } = verdict
    if ([rule, hook, setting, plugin, ceiling, e.ceiling].some(one => one !== undefined)) return verdict
    const command = (e.input as { command?: unknown } | null)?.command
    const keys = typeof command === 'string' ? keysOf(command) : null
    if (keys === null) return verdict
    if (isLearned(keys, await read($, approvals), await released($), needed)) {
      return { decision: 'allow', reason: `maestro: ${keys.join(', ')} já aprovado ${needed}× por você nesta sessão` }
    }
    if (e.tool_use_id !== undefined && e.approver === 'person') {
      asking.set(e.tool_use_id, [...new Set(keys)])
      if (asking.size > 50) asking.delete(asking.keys().next().value as string)
    }

    return verdict
  })

  // No modo auto o classificador pode decidir sozinho: isso não conta como aprovação da pessoa.
  on('tool.judge', { tool: 'Bash' }, async ($, e, next) => {
    const verdict = await next(e)
    if (verdict.decision !== 'ask') asking.delete(e.tool_use_id)

    return verdict
  })

  // tool.run só acontece para o que foi liberado: se a chamada perguntada chegou aqui, a pessoa aprovou.
  on('tool.run', { tool: 'Bash' }, async ($, e, next) => {
    const keys = asking.get(e.tool_use_id)
    if (keys !== undefined) {
      asking.delete(e.tool_use_id)
      await update($, approvals, all => ({ ...all, ...Object.fromEntries(keys.map(key => [key, (all[key] ?? 0) + 1])) }))
    }

    return next(e)
  })

  // Fechar o painel na mão vale como "não quero": ele deixa de abrir sozinho.
  on('ui.close', async ($, e, next) => {
    if (e.id === PANE && e.origin.kind === 'person') await $.store.set('panelOff', true)

    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    const id = e.agentId
    if (id !== undefined) {
      await update($, agents, all => {
        const was = all[id]

        return was === undefined ? all : { ...all, [id]: { ...was, tools: was.tools + 1, lastTool: e.tool } }
      })
    }

    return next(e)
  })

  // Comandos do Bash e monitores que a conversa deixou rodando: entram ao sair da chamada, com o id da tarefa.
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const out = await next(e)
    await remember($, 'shell', e, out)

    return out
  })
  on('tool.call', { tool: 'Monitor' }, async ($, e, next) => {
    const out = await next(e)
    await remember($, 'monitor', e, out)

    return out
  })

  // TaskStop encerra a tarefa; o aviso de término chega por turn.start ou pela linha de notificação.
  on('tool.call', { tool: 'TaskStop' }, async ($, e, next) => {
    const out = await next(e)
    if (e.task_id !== undefined) await forget($, e.task_id)

    return out
  })

  // A notificação de término aparece no transcrito mesmo quando entra num turno em andamento.
  on('ui.render', { component: 'UserMessage' }, async ($, e, next) => {
    const id = e.props.task?.id
    if (id !== undefined) await forget($, id)

    return next(e)
  })

  // O Stop traz o que o motor ainda tem rodando: tarefa nossa que não está nessa lista já terminou.
  on('classic.Stop', async ($, e, next) => {
    if (e.background_tasks !== undefined) await reconcile($, e.background_tasks.map(one => one.id))

    return next(e)
  })

  on('classic.SubagentStop', async ($, e, next) => {
    await dropAgent($, e.agent_id)

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const id = e.agentId
    if (id !== undefined) {
      await dropAgent($, id)
      if (Object.keys(await read($, agents)).length === 0) {
        beat?.cancel()
        beat = null
        closing?.cancel()
        const timer: { cancel: () => void } = $.clock.every(2000, () => {
          timer.cancel()
          closing = null
          void $.ui.close({ id: PANE })
        })
        closing = timer
      }
    }

    return next(e)
  })

  // Subagente: o modelo que a conversa pediu (Haiku ou Sonnet; Opus vira Sonnet), Haiku se não pediu. Fork herda o modelo do pai; retomada não aceita troca.
  on('agent.spawn', async ($, e, next) => {
    if (e.fork || e.resume !== undefined || !(await read($, isOn))) return next(e)

    return next({ ...e, model: pickSubagentModel(e.model, models) })
  })

  on('turn.step', async function* ($, e, next) {
    const isMain = e.agentId === undefined
    let choice: Choice | undefined
    let model = e.model

    if (isMain && (await read($, isOn))) {
      choice = { model: models.main, reason: `${pretty(models.main)} fixo` }
      model = choice.model
      await update($, pending, () => choice)
    }
    const agent = e.agentId
    if (agent !== undefined) {
      await update($, agents, all => {
        const was = all[agent]

        return was === undefined ? all : { ...all, [agent]: { ...was, model } }
      })
    }

    const response = yield* next({ ...e, model })

    if (isMain) await update($, pending, () => null)
    if (response.usage !== null) {
      const { usage } = response
      await record($, usage, !isMain)
      if (isMain) {
        const reason = choice?.reason ?? 'modelo da sessão'
        await update($, answered, () => ({ model: usage.model, asked: model, reason }))
      }
    }

    return response
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    // O que os mods abaixo desenham na faixa continua lá, sob a barra do maestro.
    const below = await next(e)
    if (e.props.hasSurvey) return below

    const { Box, Button, Text } = $.ui.resolve(e)
    const usage = await $.session.usage()
    const answer = await read($, answered)
    const waiting = await read($, pending)
    const { context } = usage
    const LABEL = 10
    const BAR = 20
    const BAR_PX = 200
    const meters = [
      {
        key: 'contexto',
        name: 'Contexto',
        meter: meter(context.percent ?? 0, BAR),
        percent: context.percent ?? 0,
        elapsed: undefined as number | undefined,
        pct: context.tokens === undefined ? '—' : `${context.percent ?? 0}%`,
        detail: `${context.tokens === undefined ? '—' : k(context.tokens)} / ${k(context.window)}`,
      },
      ...usage.rateLimits.map(limit => {
        const reset = remaining(limit.resetsAt, Date.now())

        return {
          key: limit.kind,
          name: NAMED[limit.kind] ?? limit.kind,
          meter: meter(limit.percentUsed, BAR),
          percent: limit.percentUsed,
          elapsed: elapsedShare(limit.kind, limit.resetsAt, Date.now()),
          pct: `${limit.percentUsed}%`,
          detail: reset === undefined ? (WINDOWS[limit.kind] ?? limit.kind) : `reinicia ${reset}`,
        }
      }),
    ]
    const extra =
      waiting !== null
        ? [waiting.reason]
        : [
            ...(answer === null ? [] : [answer.reason]),
            ...(answer !== null && pretty(answer.asked) !== pretty(answer.model)
              ? [`pedido ${pretty(answer.asked)}`]
              : []),
          ]
    const routing = await read($, isOn)
    await read($, pulse)
    const running = Object.values(await read($, agents))
    const finished = await read($, agentsDone)
    // Compara com o relógio também: se o mod recarregar, o cronômetro se perde e a próxima pintura já esconde.
    const doneAt = await read($, agentsDoneAt)
    const hasAgentNews = running.length > 0 || (doneAt > 0 && (await $.clock.now()) - doneAt < DONE_LINGER)
    const background = await backgroundCount($)
    const byTier = Object.entries(
      running.reduce<Record<string, number>>((all, one) => {
        const name = one.model === '' ? 'iniciando' : pretty(one.model)

        return { ...all, [name]: (all[name] ?? 0) + 1 }
      }, {}),
    )
    const cost = usage.cost === undefined ? 'indisponível' : usd(usage.cost.usd)
    const detail = [
      running.length > 0 ? byTier.map(([name, n]) => `${name} ×${n}`).join(', ') : '',
      finished > 0 ? `${finished} concluído${finished > 1 ? 's' : ''}` : '',
    ]
      .filter(part => part !== '')
      .join(' · ')
    // Colunas de largura fixa: em fonte proporcional (desktop) espaços não alinham.
    const label = (name: string) => (
      <Box width={LABEL} flexShrink={0}>
        <Text dimColor>{name}</Text>
      </Box>
    )
    const Svg = e.surface === 'terminal' ? undefined : $.ui.resolve(e).Svg
    const off = await read($, hidden)
    const shows = (key: string) => off[key] !== true
    const counted = await uses($)
    const perModel = counted.all.map(one => `${one.name} ×${one.total}`)

    // A linha de cima junta modelo, custo e estado; cada peça some sozinha quando oculta.
    const parts = [] as ReturnType<typeof label>[]
    if (shows('modelo')) {
      parts.push(
        waiting !== null ? (
          <Text key="modelo" dimColor>
            ○ {pretty(waiting.model)} (aguardando resposta)
          </Text>
        ) : answer === null ? (
          <Text key="modelo" dimColor>
            nenhuma resposta ainda
          </Text>
        ) : (
          <Text key="modelo" bold color="claude">
            ● {pretty(answer.model)}
          </Text>
        ),
      )
    }
    if (shows('custo')) parts.push(<Text key="custo">{cost}</Text>)
    if (shows('estado')) {
      parts.push(
        routing ? (
          <Text key="estado" color="success">
            ◉ Maestro ativo
          </Text>
        ) : (
          <Text key="estado" dimColor>
            ◦ Maestro inativo · /maestro on
          </Text>
        ),
      )
    }
    const topLabel = shows('modelo') ? 'Modelo' : shows('custo') ? 'Custo' : 'Maestro'
    const top = parts.flatMap((part, i) => (i === 0 ? [part] : [<Text key={`sep${i}`} dimColor> · </Text>, part]))

    const isMin = (await read($, minimized)).faixa === true
    const toggleButton = (
      <Button key="min" variant="secondary" label={isMin ? '▴' : '▾'} onPress={() => setMinimized($, 'faixa', !isMin)} />
    )

    // Minimizada: só o status do maestro, e o botão de restaurar à direita.
    if (isMin) {
      return (
        <Box flexDirection="column">
          <Box justifyContent="space-between">
            {routing ? (
              <Text color="success">◉ Maestro ativo</Text>
            ) : (
              <Text dimColor>◦ Maestro inativo · /maestro on</Text>
            )}
            {toggleButton}
          </Box>
          {below}
        </Box>
      )
    }

    // Fora do terminal: medidores lado a lado, e o resto só quando há o que dizer.
    if (Svg !== undefined) {
      const state = shows('estado') ? parts[parts.length - 1] : undefined
      const news = extra.filter(one => one !== `${pretty(models.main)} fixo`)

      return (
        <Box flexDirection="column" rowGap={1}>
          <Box justifyContent="space-between" alignItems="center">
            <Box columnGap={2}>{state === undefined ? parts : parts.slice(0, -1)}</Box>
            <Box columnGap={2} alignItems="center">
              {state}
              {toggleButton}
            </Box>
          </Box>
          <Box flexWrap="wrap" columnGap={4} rowGap={1}>
            {meters.filter(one => shows(METER_KEY[one.key] ?? '')).map(one => (
              <Box key={one.key} flexDirection="column" flexShrink={0}>
                <Box columnGap={1}>
                  <Text dimColor>{one.name}</Text>
                  <Text bold color={one.meter.tone === 'success' ? undefined : one.meter.tone}>{one.pct}</Text>
                  {isFast(one.percent, one.elapsed) && <Text color="warning">acima do ritmo</Text>}
                </Box>
                <Svg
                  source={level(one.percent, one.meter.tone, BAR_PX, one.elapsed)}
                  alt={`${one.name}: ${one.pct}${one.elapsed === undefined ? '' : `, ${Math.round(one.elapsed)}% do tempo decorrido`}`}
                  width={BAR_PX}
                  height={12}
                />
                <Text dimColor>{one.detail}</Text>
              </Box>
            ))}
          </Box>
          {shows('uso') && counted.all.length > 0 && (
            <Box flexWrap="wrap" columnGap={2} alignItems="center">
              {counted.all.length > 1 && (
                <Svg source={split(counted.all, BAR_PX)} alt="Divisão das chamadas por modelo" width={BAR_PX} height={12} />
              )}
              {counted.all.map(one => (
                <Box key={one.model} columnGap={1}>
                  <Text color={familyColor(one.model)}>●</Text>
                  <Text dimColor>{`${one.name} ×${one.total}`}</Text>
                </Box>
              ))}
            </Box>
          )}
          {shows('fundo') && background.total > 0 && (
            <Box columnGap={1}>
              <Text bold color="warning">{`◆ em segundo plano: ${background.total} rodando`}</Text>
              <Text dimColor>{backgroundParts(background).join(' · ')}</Text>
            </Box>
          )}
          {shows('subagentes') && hasAgentNews && (
            <Box columnGap={1}>
              <Text bold={running.length > 0} color={running.length > 0 ? 'claude' : undefined} dimColor={running.length === 0}>
                {running.length > 0 ? `◆ subagentes: ${running.length} ${running.length === 1 ? 'ativo' : 'ativos'}` : '◆ subagentes:'}
              </Text>
              <Text dimColor>{detail}</Text>
            </Box>
          )}
          {shows('classificador') && news.length > 0 && <Text dimColor>{news.join(' · ')}</Text>}
          {below}
        </Box>
      )
    }

    return (
      <Box flexDirection="column">
        <Box justifyContent="space-between">
          <Box>
            {top.length > 0 && label(topLabel)}
            {top}
          </Box>
          {toggleButton}
        </Box>
        {meters.filter(one => shows(METER_KEY[one.key] ?? '')).map(one => (
          <Box key={one.key} alignItems="center">
            {label(one.name)}
            <Box width={BAR} flexShrink={0}>
              <Text color={one.meter.tone}>{one.meter.filled}</Text>
              <Text dimColor>{one.meter.empty}</Text>
            </Box>
            <Box width={6} flexShrink={0} justifyContent="flex-end">
              <Text>{one.pct}</Text>
            </Box>
            <Box marginLeft={3}>
              <Text dimColor>{one.detail}</Text>
            </Box>
          </Box>
        ))}
        {shows('uso') && perModel.length > 0 && (
          <Box>
            {label('Uso')}
            <Text dimColor>{perModel.join(' · ')}</Text>
          </Box>
        )}
        {shows('fundo') && background.total > 0 && (
          <Box>
            <Text bold color="warning">{`◆ em segundo plano: ${background.total} rodando`}</Text>
            <Text dimColor>{` · ${backgroundParts(background).join(' · ')}`}</Text>
          </Box>
        )}
        {shows('subagentes') && hasAgentNews && (
          <Box>
            <Text
              bold={running.length > 0}
              color={running.length > 0 ? 'claude' : undefined}
              dimColor={running.length === 0}
            >
              {running.length > 0 ? `◆ subagentes: ${running.length} ${running.length === 1 ? 'ativo' : 'ativos'}` : '◆ subagentes:'}
            </Text>
            <Text dimColor>{running.length > 0 && detail !== '' ? ` · ${detail}` : ` ${detail}`}</Text>
          </Box>
        )}
        {shows('classificador') && extra.length > 0 && (
          <Box>
            {label('Motivo')}
            <Text dimColor>{extra.join(' · ')}</Text>
          </Box>
        )}
        {below}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    await read($, pulse)
    const running = Object.values(await read($, agents))
    const finished = await read($, agentsDone)
    const now = await $.clock.now()
    const shown = running.slice(0, PANE_ROWS)
    const more = running.length - shown.length
    const summary = `${running.length} ${running.length === 1 ? 'ativo' : 'ativos'}${
      finished > 0 ? ` · ${finished} concluído${finished > 1 ? 's' : ''}` : ''
    }`

    return (
      <Box flexDirection="column">
        <Text bold>{`Subagentes · ${summary}`}</Text>
        {running.length === 0 && <Text dimColor>Nenhum subagente ativo.</Text>}
        {shown.map(one => (
          <Box key={one.id} flexDirection="column">
            <Text color="cyan">{`👷 ${one.title}`}</Text>
            <Text dimColor>
              {`   ${one.model === '' ? 'iniciando' : pretty(one.model)} · ${one.kind} · ${one.tools} ferramenta${
                one.tools === 1 ? '' : 's'
              } · última: ${one.lastTool || '—'} · ${elapsed(now - one.startedAt)}`}
            </Text>
          </Box>
        ))}
        {more > 0 && <Text dimColor>{`+${more} mais`}</Text>}
        <Text> </Text>
        <Box>
          <Button key="hide" variant="secondary" label="Ocultar painel" onPress={() => hidePanel($)} />
        </Box>
      </Box>
    )
  })

  // A lista de instrumentos da faixa, cada um com seu interruptor.
  on('ui.render', { component: 'Pane', requestId: ELEMENTS_PANE }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    const off = await read($, hidden)

    return (
      <Box flexDirection="column">
        <Text bold>Instrumentos da faixa do maestro</Text>
        <Text dimColor>Oculto some da tela; visível volta a aparecer.</Text>
        <Text> </Text>
        {ELEMENTS.map(one => {
          const shown = off[one.key] !== true

          return (
            <Box key={one.key}>
              <Text color={shown ? 'success' : undefined} dimColor={!shown}>
                {shown ? '◉ ' : '◦ '}
              </Text>
              <Text dimColor={!shown}>{one.name.padEnd(30)}</Text>
              <Button
                key={`toggle-${one.key}`}
                variant={shown ? 'secondary' : 'primary'}
                label={shown ? 'Ocultar' : 'Mostrar'}
                onPress={() => setShown($, one.key, !shown)}
              />
            </Box>
          )
        })}
      </Box>
    )
  })
}
