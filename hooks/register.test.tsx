import { test, expect, mock } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { AgentSpawnInput, On, TurnStepInput, TurnStepResult } from 'claude-code'

const usage = {
  input_tokens: 10,
  output_tokens: 5,
  cache_read_input_tokens: 100,
  cache_creation_input_tokens: 20,
}

type World = {
  sent: string[]
  status: string[]
  toasts: string[]
  opened: string[]
  context: number
  usd: number
  // Resultado de uma chamada de ferramenta, por tool_use_id.
  results: Record<string, unknown>
  clock: ReturnType<typeof mock.clock>
}

// O fundo da cadeia: faz o papel do engine e anota o que o maestro pediu.
function world(on: On): World {
  const seen: World = { sent: [], status: [], toasts: [], opened: [], context: 0, usd: 1, results: {}, clock: mock.clock(on) }
  mock.store(on)
  on('agent.list', () => ({ value: [] }))
  on('classic.Stop', () => ({}))
  on('classic.SubagentStop', () => ({}))
  on('tool.call', (_, e) => ({ result: seen.results[e.tool_use_id ?? ''] ?? 'ok' }))
  on('ui.close', () => ({ value: undefined }))
  on('ui.open', (_, e) => {
    seen.opened.push(e.id)

    return { value: { isPlaced: true } }
  })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: 'ok' }))
  on('agent.spawn', (_, e) => ({ model: e.model ?? e.parentModel, agentId: 'novo' }))
  on('ui.status', (_, e) => {
    seen.status.push(String(e.text))

    return { value: undefined }
  })
  on('ui.toast', (_, e) => {
    seen.toasts.push(e.text)

    return { value: undefined }
  })
  // A faixa de outro mod, por baixo: a do maestro tem de preservá-la.
  on('ui.render', { component: 'AbovePrompt' }, ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>FAIXA DE OUTRO MOD</Text>
  })
  on('prompt.compose', () => ({ sections: [{ id: 'intro', text: 'base', scope: 'shared' as const }] }))
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      context: { tokens: seen.context, window: 200000, percent: 0 },
      rateLimits: [{ kind: 'five_hour', percentUsed: 23.5 }],
      cost: { usd: seen.usd },
    },
  }))
  on('turn.step', async function* (_, e) {
    seen.sent.push(e.model)
    const result: TurnStepResult = {
      turnId: e.turnId,
      index: e.index,
      answer: 'ok',
      toolUses: [],
      stopReason: 'end_turn',
      usage: { ...usage, model: e.model },
    }

    return result
  })

  return seen
}

function command($: Engine, args: string) {
  return $.command.run({
    command: 'maestro',
    args,
    origin: { kind: 'composer' },
    presentation: { isFullscreen: false, columns: 120 },
  })
}

async function step($: Engine, e: TurnStepInput) {
  const stream = $.turn.step(e)
  let item = await stream.next()
  while (item.done !== true) item = await stream.next()

  return item.value
}

async function drawBand($: Engine, surface: 'terminal' | 'desktop' = 'terminal') {
  const band = await $.ui.mount({
    plugin: 'maestro',
    surface,
    component: 'AbovePrompt',
    props: {
      hasSurvey: false,
      isCollapsed: false,
      isWorking: false,
      maxRows: 10,
      bodyColumns: 120,
      scroll: { offset: 0, bodyRows: 10 },
      view: {},
    },
  })

  return JSON.stringify(await band.drawn())
}

test('ligado: a conversa principal fica no Opus no turno inteiro', async ($, on) => {
  const seen = world(on)
  await command($, 'on')
  await command($, 'instrumentos classificador on')
  await $.turn.start({ text: 'crie um site do zero', turnId: 't1' })
  await step($, { turnId: 't1', index: 0, model: 'claude-sonnet-5-6', messageCount: 1 })
  await step($, { turnId: 't1', index: 1, model: 'claude-sonnet-5-6', messageCount: 3 })
  expect(seen.sent).toEqual(['claude-opus-5-6', 'claude-opus-5-6'])
  const drawn = await drawBand($)
  expect(drawn).toContain('Opus 5.6')
  expect(drawn).toContain('Opus 5.6 fixo')
})

test('o passo do subagente não é reescrito', async ($, on) => {
  const seen = world(on)
  await command($, 'on')
  await $.turn.start({ text: 'liste minhas tarefas', turnId: 't1' })
  await step($, { turnId: 't1', index: 0, model: 'claude-haiku-5-5', messageCount: 1, agentId: 'a1' })
  expect(seen.sent).toEqual(['claude-haiku-5-5'])
})

test('desligado: o modelo da sessão passa intacto', async ($, on) => {
  const seen = world(on)
  await command($, 'off')
  await $.turn.start({ text: 'crie um site do zero', turnId: 't1' })
  await step($, { turnId: 't1', index: 0, model: 'claude-opus-5-5', messageCount: 1 })
  expect(seen.sent).toEqual(['claude-opus-5-5'])
})

function spawn($: Engine, extra: Partial<AgentSpawnInput> = {}) {
  return $.agent.spawn({
    tool_use_id: 'u1',
    prompt: 'busque X',
    description: 'buscar',
    subagentType: 'general-purpose',
    provider: { plugin: 'engine', tier: 'core' },
    parentModel: 'claude-sonnet-5-6',
    background: false,
    fork: false,
    ...extra,
  } as never)
}

test('ligado: subagente nasce no Haiku, sobe ao Sonnet se a conversa pedir e nunca vai ao Opus', async ($, on) => {
  world(on)
  await command($, 'on')
  expect((await spawn($)).model).toBe('claude-haiku-5-5')
  expect((await spawn($, { model: 'haiku' })).model).toBe('claude-haiku-5-5')
  expect((await spawn($, { model: 'sonnet' })).model).toBe('claude-sonnet-5-6')
  expect((await spawn($, { model: 'opus' })).model).toBe('claude-sonnet-5-6')
})

test('fork, retomada e maestro desligado não mexem no modelo do subagente', async ($, on) => {
  world(on)
  await command($, 'on')
  expect((await spawn($, { fork: true })).model).toBe('claude-sonnet-5-6')
  expect((await spawn($, { resume: { agentId: 'a1' } })).model).toBe('claude-sonnet-5-6')
  await command($, 'off')
  expect((await spawn($, { model: 'opus' })).model).toBe('opus')
})

test('/maestro custos mostra os tokens de cada modelo, com cache', async ($, on) => {
  world(on)
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  await command($, 'off')
  await $.turn.start({ text: 'oi', turnId: 't1' })
  await step($, { turnId: 't1', index: 0, model: 'claude-sonnet-5-6', messageCount: 1 })
  const ran = await $.command.run({
    command: 'maestro',
    args: 'custos',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: false, columns: 120 },
  })
  expect(ran.text).toContain('**Sessão:** $1.00')
  expect(ran.text).toContain('**Plano 5h:** 23.5% usado')
  expect(ran.text).toContain('- Sonnet 5.6 (respondeu por último): 1 req · entrada 10 · saída 5 · cache lido 100 · cache escrito 20')
})

for (const surface of ['terminal', 'desktop'] as const) {
  test(`barra mostra só a sessão atual e preserva a faixa de outro mod (${surface})`, async ($, on) => {
    world(on)
    await command($, 'instrumentos custo on')
    await command($, 'instrumentos classificador on')
    await command($, 'off')
    await $.turn.start({ text: 'oi', turnId: 't1' })
    await step($, { turnId: 't1', index: 0, model: 'claude-sonnet-5-6', messageCount: 1 })
    const drawn = await drawBand($, surface)
    expect(drawn).toContain('$1.00')
    expect(drawn).toContain('Sonnet 5.6')
    expect(drawn).toContain('modelo da sessão')
    expect(drawn).toContain('Sessão')
    expect(drawn).toContain('0%')
    expect(drawn).toContain('0 / 200.0k')
    expect(drawn).not.toContain('cache lido')
    expect(drawn).not.toContain(' req ')
    expect(drawn).toContain('FAIXA DE OUTRO MOD')
  })
}

test('a faixa indica se o maestro está ativo; nasce ativo e só /maestro off desativa', async ($, on) => {
  world(on)
  const props = {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 120,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  }
  const band = await $.ui.mount({ plugin: 'maestro', surface: 'terminal', component: 'AbovePrompt', props })
  expect(JSON.stringify(await band.drawn())).toContain('◉ Maestro ativo')
  await command($, 'off')
  expect(JSON.stringify(await band.drawn())).toContain('◦ Maestro inativo')
  await command($, 'on')
  expect(JSON.stringify(await band.drawn())).toContain('◉ Maestro ativo')
})

async function sections($: Engine, traits: readonly string[] = []) {
  const composed = await $.prompt.compose({ model: 'claude-sonnet-5-6', promptModel: 'claude-sonnet-5-6', surfaces: [], tools: [], outputStyle: null, traits: traits as never })

  return composed.sections.map(one => one.id)
}

test('ligado: o prompt ganha a regra de subagentes', async ($, on) => {
  world(on)
  await command($, 'on')
  expect(await sections($)).toEqual(['intro', 'maestro:subagentes'])
})

test('desligado: o prompt fica como está', async ($, on) => {
  world(on)
  await command($, 'off')
  expect(await sections($)).toEqual(['intro'])
})

test('ligado, mas em teammate: sem a regra', async ($, on) => {
  world(on)
  await command($, 'on')
  expect(await sections($, ['teammate'])).toEqual(['intro'])
})

test('mostra quantos subagentes estão ativos, por modelo, e quantos já concluíram', async ($, on) => {
  world(on)
  await command($, 'on')
  expect(await drawBand($)).not.toContain('Subagentes')
  await $.turn.start({ text: 'divida', turnId: 'a1', agentId: 'x' })
  await $.turn.start({ text: 'divida', turnId: 'a2', agentId: 'y' })
  await step($, { turnId: 'a1', index: 0, model: 'claude-haiku-5-5', messageCount: 1, agentId: 'x' })
  const two = await drawBand($)
  expect(two).toContain('◆ subagentes: 2 ativos')
  expect(two).toContain('Haiku 5.5 ×1')
  expect(two).toContain('iniciando ×1')
  await $.turn.complete({ turnId: 'a1', agentId: 'x', reason: 'answer' } as never)
  const one = await drawBand($)
  expect(one).toContain('◆ subagentes: 1 ativo')
  expect(one).toContain('1 concluído')
})

test('segundo plano: conta comandos e monitores até a notificação de término', async ($, on) => {
  const seen = world(on)
  await command($, 'on')
  expect(await drawBand($)).not.toContain('em segundo plano')
  seen.results.b1 = { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'bash1' }
  seen.results.b2 = { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'bash2' }
  seen.results.m1 = { taskId: 'mon1', timeoutMs: 1000 }
  await $.tool.call({ tool: 'Bash', command: 'npm run dev', run_in_background: true, tool_use_id: 'b1' })
  await $.tool.call({ tool: 'Bash', command: 'sleep 99', run_in_background: true, tool_use_id: 'b2' })
  await $.tool.call({ tool: 'Monitor', description: 'log', command: 'tail -f x', timeout_ms: 1000, tool_use_id: 'm1' })
  // Comando em primeiro plano não conta.
  await $.tool.call({ tool: 'Bash', command: 'ls', tool_use_id: 'fg' })
  const three = await drawBand($)
  expect(three).toContain('◆ em segundo plano: 3 rodando')
  expect(three).toContain('2 comandos')
  expect(three).toContain('1 monitor')
  expect((await command($, 'status')).text).toContain('Segundo plano: 3 rodando')
  await $.turn.start({ text: '<task-notification><task-id>bash1</task-id><status>completed</status></task-notification>', turnId: 't1' })
  expect(await drawBand($)).toContain('◆ em segundo plano: 2 rodando')
  await $.tool.call({ tool: 'TaskStop', task_id: 'bash2', tool_use_id: 's1' })
  await $.tool.call({ tool: 'TaskStop', task_id: 'mon1', tool_use_id: 's2' })
  expect(await drawBand($)).not.toContain('em segundo plano')
  expect((await command($, 'status')).text).toContain('Segundo plano: nada rodando')
})

test('segundo plano: o Stop descarta tarefa que o motor já não lista', async ($, on) => {
  const seen = world(on)
  await command($, 'on')
  seen.results.b1 = { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'bash1' }
  seen.results.b2 = { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'bash2' }
  await $.tool.call({ tool: 'Bash', command: 'a', run_in_background: true, tool_use_id: 'b1' })
  await $.tool.call({ tool: 'Bash', command: 'b', run_in_background: true, tool_use_id: 'b2' })
  expect(await drawBand($)).toContain('◆ em segundo plano: 2 rodando')
  // A notificação de término se perdeu; o motor só lista bash2.
  await $.classic.Stop({ background_tasks: [{ id: 'bash2', type: 'shell', status: 'running', description: 'b' }] } as never)
  expect(await drawBand($)).toContain('◆ em segundo plano: 1 rodando')
  await $.classic.Stop({ background_tasks: [] } as never)
  expect(await drawBand($)).not.toContain('em segundo plano')
})

test('segundo plano: subagente encerrado pelo motor não conta, nem em dobro como concluído', async ($, on) => {
  const { clock } = world(on)
  await clock.advance(1000)
  await command($, 'on')
  await $.turn.start({ text: 'x', turnId: 'a1', agentId: 'x' })
  expect(await drawBand($)).toContain('◆ em segundo plano: 1 rodando')
  await $.classic.SubagentStop({ agent_id: 'x' } as never)
  await $.turn.complete({ turnId: 'a1', agentId: 'x', reason: 'answer' } as never)
  const band = await drawBand($)
  expect(band).not.toContain('em segundo plano')
  expect(band).toContain('1 concluído')
})

test('segundo plano: inclui os subagentes em execução e some com o instrumento oculto', async ($, on) => {
  world(on)
  await command($, 'on')
  await $.turn.start({ text: 'x', turnId: 'a1', agentId: 'x' })
  expect(await drawBand($)).toContain('◆ em segundo plano: 1 rodando')
  await command($, 'instrumentos fundo off')
  expect(await drawBand($)).not.toContain('em segundo plano')
})

test('dois subagentes abrem o painel sozinhos; um só não', async ($, on) => {
  const seen = world(on)
  await command($, 'on')
  await $.turn.start({ text: 'divida', turnId: 'a1', agentId: 'x' })
  expect(seen.opened).toEqual([])
  await $.turn.start({ text: 'divida', turnId: 'a2', agentId: 'y' })
  expect(seen.opened).toEqual(['maestro-sessao'])
})

test('painel off oculta e não abre mais sozinho; painel on volta', async ($, on) => {
  const seen = world(on)
  await command($, 'on')
  await command($, 'painel off')
  await $.turn.start({ text: 'divida', turnId: 'a1', agentId: 'x' })
  await $.turn.start({ text: 'divida', turnId: 'a2', agentId: 'y' })
  expect(seen.opened).toEqual([])
  await command($, 'painel on')
  expect(seen.opened).toEqual(['maestro-sessao'])
  await $.turn.start({ text: 'divida', turnId: 'a3', agentId: 'z' })
  expect(seen.opened).toEqual(['maestro-sessao', 'maestro-sessao'])
})

test('o painel mostra só os subagentes: por subagente, o modelo e a última ferramenta', async ($, on) => {
  world(on)
  await command($, 'on')
  await $.turn.start({ text: 'divida', turnId: 'a1', agentId: 'x' })
  await $.turn.start({ text: 'divida', turnId: 'a2', agentId: 'y' })
  await step($, { turnId: 'a1', index: 0, model: 'claude-haiku-5-5', messageCount: 1, agentId: 'x' })
  await $.tool.call({ tool: 'Grep', pattern: 'x', tool_use_id: 'u1', agentId: 'x' })
  const pane = await $.ui.mount({
    plugin: 'maestro',
    surface: 'desktop',
    component: 'Pane',
    requestId: 'maestro-sessao',
    props: {
      title: 'Subagentes',
      isFocused: false,
      bodyColumns: 60,
      placement: 'dock',
      scroll: { offset: 0, bodyRows: 30 },
      view: {},
    },
  })
  const drawn = JSON.stringify(await pane.drawn())
  expect(drawn).not.toContain('Maestro: ligado')
  expect(drawn).not.toContain('Custo:')
  expect(drawn).toContain('2 ativos')
  expect(drawn).toContain('👷 subagente')
  expect(drawn).toContain('Haiku 5.5')
  expect(drawn).toContain('1 ferramenta')
  expect(drawn).toContain('última: Grep')
  expect(drawn).toContain('iniciando')
  await pane.unmount()
})

test('instrumentos: abre a lista; ocultar tira da faixa e mostrar traz de volta', async ($, on) => {
  const seen = world(on)
  const ran = await command($, 'instrumentos')
  expect(ran.text).toContain('Lista de instrumentos aberta')
  expect(seen.opened).toContain('maestro-elementos')

  expect(await drawBand($)).toContain('Contexto')
  await command($, 'instrumentos contexto off')
  const without = await drawBand($)
  expect(without).not.toContain('Contexto')
  expect(without).toContain('Sessão')
  await command($, 'instrumentos contexto on')
  expect(await drawBand($)).toContain('Contexto')
})

test('instrumentos: oculta a linha de cima peça por peça e a de subagentes', async ($, on) => {
  world(on)
  await command($, 'instrumentos custo off')
  await command($, 'instrumentos estado off')
  await command($, 'instrumentos subagentes off')
  const drawn = await drawBand($)
  expect(drawn).not.toContain('$1.00')
  expect(drawn).not.toContain('Maestro ativo')
  expect(drawn).not.toContain('subagentes:')
  expect(drawn).toContain('nenhuma resposta ainda')
  await command($, 'instrumentos modelo off')
  expect(await drawBand($)).not.toContain('Modelo')
})

test('custo e motivo nascem ocultos; mostrar vale e fica', async ($, on) => {
  world(on)
  await command($, 'on')
  await $.turn.start({ text: 'oi', turnId: 't1' })
  await step($, { turnId: 't1', index: 0, model: 'claude-opus-5-6', messageCount: 1 })
  const quiet = await drawBand($)
  expect(quiet).not.toContain('$1.00')
  expect(quiet).not.toContain('Opus 5.6 fixo')
  await command($, 'instrumentos custo on')
  await command($, 'instrumentos classificador on')
  // Outro instrumento mexido depois não devolve o padrão.
  await command($, 'instrumentos uso off')
  const full = await drawBand($)
  expect(full).toContain('$1.00')
  expect(full).toContain('Opus 5.6 fixo')
})

test('a linha de subagentes some 1 minuto depois do último terminar e volta com um novo', async ($, on) => {
  const { clock } = world(on)
  await command($, 'on')
  // O relógio simulado começa em zero, que o mod lê como "nada terminou".
  await clock.advance(1000)
  for (const surface of ['terminal', 'desktop'] as const) {
    await $.turn.start({ text: 'x', turnId: 'a1', agentId: 'x' })
    await $.turn.complete({ turnId: 'a1', agentId: 'x', reason: 'answer' } as never)
    await clock.advance(59_000)
    expect(await drawBand($, surface)).toContain('concluído')
    await clock.advance(1000)
    expect(await drawBand($, surface)).not.toContain('subagentes')
    await $.turn.start({ text: 'y', turnId: 'a2', agentId: 'y' })
    await clock.advance(120_000)
    expect(await drawBand($, surface)).toContain('1 ativo')
    await $.turn.complete({ turnId: 'a2', agentId: 'y', reason: 'answer' } as never)
    await clock.advance(60_000)
  }
})

test('instrumentos: o nome antigo, elementos, segue funcionando', async ($, on) => {
  world(on)
  expect((await command($, 'elementos')).text).toContain('Lista de instrumentos aberta')
  await command($, 'elementos contexto off')
  expect(await drawBand($)).not.toContain('Contexto')
  await command($, 'instrumentos contexto on')
  expect(await drawBand($)).toContain('Contexto')
})

test('instrumentos: nome desconhecido não muda nada', async ($, on) => {
  world(on)
  const ran = await command($, 'instrumentos xyz off')
  expect(ran.text).toContain('Instrumento desconhecido')
})

test('instrumentos: o painel lista cada instrumento com o interruptor', async ($, on) => {
  world(on)
  const pane = await $.ui.mount({
    plugin: 'maestro',
    surface: 'desktop',
    component: 'Pane',
    requestId: 'maestro-elementos',
    props: { title: 'Instrumentos do maestro', isFocused: false, bodyColumns: 60, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} },
  })
  expect(JSON.stringify(await pane.drawn())).toContain('Barra de contexto')
  await pane.press({ key: 'toggle-contexto' })
  expect(JSON.stringify(await pane.drawn())).toContain('Mostrar')
  expect(await drawBand($)).not.toContain('Contexto')
  await pane.press({ key: 'toggle-contexto' })
  expect(await drawBand($)).toContain('Contexto')
  await pane.unmount()
})

test('fora do terminal as barras são caixas de largura fixa, sem █ e ░', async ($, on) => {
  world(on)
  await command($, 'off')
  await $.turn.start({ text: 'oi', turnId: 't1' })
  await step($, { turnId: 't1', index: 0, model: 'claude-sonnet-5-6', messageCount: 1 })
  const desktop = await drawBand($, 'desktop')
  expect(desktop).not.toContain('█')
  expect(desktop).not.toContain('░')
  expect(desktop).toContain('<svg')
  const terminal = await drawBand($, 'terminal')
  expect(terminal).toContain('░')
})

// Abertura de sessão: o maestro não pergunta nem roda comando sozinho.
function opening(on: On, advisor: string | undefined, answer: string) {
  const seen = { asked: [] as string[], ran: [] as string[] }
  const clock = mock.clock(on)
  mock.store(on)
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('config.list', () => ({ value: [] }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('ui.toast', () => ({ value: undefined }))
  on('settings.read', () => ({ value: advisor === undefined ? {} : { advisorModel: advisor } }) as never)
  on('tool.call', { tool: 'AskUserQuestion' }, (_, e) => {
    const { questions } = e as unknown as { questions: { question: string }[] }
    const question = questions[0]?.question ?? ''
    seen.asked.push(question)

    return { result: { questions, answers: { [question]: answer } } } as never
  })
  on('command.run', { command: 'advisor' }, (_, e) => {
    seen.ran.push(e.args)

    return { text: 'ok' }
  })

  return { seen, clock }
}

test('sessão nova não propõe mais o advisor', async ($, on) => {
  const { seen, clock } = opening(on, 'sonnet', 'Usar opus')
  await $.session.start({ cwd: '/x', surface: 'terminal', isInteractive: true })
  await clock.advance(1000)
  expect(seen.asked).toEqual([])
  expect(seen.ran).toEqual([])
})

// Permissões: o que a pessoa aprovou duas vezes passa sem perguntar.
function asks(on: On) {
  mock.store(on)
  on('tool.check', () => ({ decision: 'ask' as const }))
  on('tool.judge', () => ({ decision: 'ask' as const }))
  on('tool.run', () => ({ result: 'ok' }))
}

async function approved($: Engine, id: string, command: string) {
  const verdict = await $.tool.check({ tool: 'Bash', input: { command }, tool_use_id: id, approver: 'person' } as never)
  if (verdict.decision === 'ask') await $.tool.run({ tool: 'Bash', input: { command }, tool_use_id: id } as never)

  return verdict.decision
}

test('cd aprovado duas vezes deixa de ser perguntado; rm nunca', async ($, on) => {
  asks(on)
  expect(await approved($, 'u1', 'cd /a')).toBe('ask')
  expect(await approved($, 'u2', 'cd /b')).toBe('ask')
  expect(await approved($, 'u3', 'cd /c')).toBe('allow')
  expect(await approved($, 'u4', 'cd /c && ls')).toBe('ask')
  for (const id of ['r1', 'r2', 'r3']) expect(await approved($, id, 'rm x')).toBe('ask')
  const listed = await command($, 'permissoes')
  expect(listed.text).toContain('- cd: liberado')
  expect(listed.text).toContain('- rm: 3 aprovação(ões), perigoso')
})

test('perigoso liberado pela pessoa passa depois das aprovações', async ($, on) => {
  asks(on)
  await command($, 'permissoes liberar rm')
  await approved($, 'r1', 'rm x')
  await approved($, 'r2', 'rm y')
  expect(await approved($, 'r3', 'rm z')).toBe('allow')
})

test('aprovação do classificador do modo auto não conta', async ($, on) => {
  mock.store(on)
  on('tool.check', () => ({ decision: 'ask' as const }))
  on('tool.judge', () => ({ decision: 'allow' as const }))
  on('tool.run', () => ({ result: 'ok' }))
  for (const id of ['u1', 'u2', 'u3']) {
    await $.tool.check({ tool: 'Bash', input: { command: 'cd /a' }, tool_use_id: id, approver: 'person' } as never)
    await $.tool.judge({ tool: 'Bash', input: { command: 'cd /a' }, tool_use_id: id } as never)
    await $.tool.run({ tool: 'Bash', input: { command: 'cd /a' }, tool_use_id: id } as never)
  }
  const verdict = await $.tool.check({ tool: 'Bash', input: { command: 'cd /a' }, tool_use_id: 'u4', approver: 'person' } as never)
  expect(verdict.decision).toBe('ask')
})

test('maestro desligado e limpar: volta a perguntar', async ($, on) => {
  asks(on)
  await approved($, 'u1', 'cd /a')
  await approved($, 'u2', 'cd /a')
  await command($, 'off')
  expect(await approved($, 'u3', 'cd /a')).toBe('ask')
  await command($, 'on')
  await command($, 'permissoes limpar')
  expect(await approved($, 'u4', 'cd /a')).toBe('ask')
})

test('pergunta deliberada (regra ask, hook ou organização) nunca é liberada', async ($, on) => {
  mock.store(on)
  on('tool.check', () => ({ decision: 'ask' as const, rule: 'Bash(cd:*)' }))
  on('tool.run', () => ({ result: 'ok' }))
  for (const id of ['u1', 'u2', 'u3']) expect(await approved($, id, 'cd /a')).toBe('ask')
})

test('sudo não pode ser liberado nem depois de aprovado', async ($, on) => {
  asks(on)
  expect((await command($, 'permissoes liberar sudo')).text).toContain('não pode ser liberado')
  for (const id of ['s1', 's2', 's3']) expect(await approved($, id, 'sudo ls')).toBe('ask')
})

test('conta quantas vezes cada modelo respondeu e separa os subagentes', async ($, on) => {
  world(on)
  await command($, 'on')
  await $.turn.start({ text: 'oi', turnId: 't1' })
  await step($, { turnId: 't1', index: 0, model: 'claude-opus-5-5', messageCount: 1 })
  await step($, { turnId: 't1', index: 1, model: 'claude-opus-5-5', messageCount: 3 })
  await $.turn.start({ text: 'busque', turnId: 'a1', agentId: 'x' })
  await step($, { turnId: 'a1', index: 0, model: 'claude-haiku-5-5', messageCount: 1, agentId: 'x' })
  await step($, { turnId: 'a1', index: 2, model: 'claude-sonnet-5-6', messageCount: 1, agentId: 'x' })
  const text = (await command($, 'modelos')).text ?? ''
  expect(text).toContain('- Opus 5.6: 2 chamadas')
  expect(text).toContain('- Haiku 5.5: 1 chamada (0 na conversa, 1 em subagentes)')
  expect(text).toContain('- Sonnet 5.6: 1 chamada (0 na conversa, 1 em subagentes)')
  expect(text).not.toContain('Advisor')
  const drawn = await drawBand($)
  expect(drawn).toContain('Opus 5.6 ×2 · Haiku 5.5 ×1 · Sonnet 5.6 ×1')
  await command($, 'instrumentos uso off')
  expect(await drawBand($)).not.toContain('Opus 5.6 ×2')
})

test('sem nenhuma resposta ainda: o contador avisa', async ($, on) => {
  world(on)
  expect((await command($, 'modelos')).text).toContain('Nenhum modelo usado ainda')
})

test('no desktop a faixa só mostra subagentes e motivo quando há novidade', async ($, on) => {
  world(on)
  await command($, 'on')
  await $.turn.start({ text: 'oi', turnId: 't1' })
  await step($, { turnId: 't1', index: 0, model: 'claude-opus-5-6', messageCount: 1 })
  const quiet = await drawBand($, 'desktop')
  expect(quiet).toContain('Opus 5.6 ×1')
  expect(quiet).toContain('Maestro ativo')
  expect(quiet).not.toContain('subagentes')
  expect(quiet).not.toContain('Opus 5.6 fixo')
  await $.turn.start({ text: 'busque', turnId: 'a1', agentId: 'x' })
  await step($, { turnId: 'a1', index: 0, model: 'claude-haiku-5-5', messageCount: 1, agentId: 'x' })
  const busy = await drawBand($, 'desktop')
  expect(busy).toContain('subagentes: 1 ativo')
  expect(busy).toContain('Divisão das chamadas por modelo')
})
