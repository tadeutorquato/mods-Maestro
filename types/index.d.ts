export type Tokens = {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

export type Totals = Tokens & { requests: number }

export type LastRequest = Tokens & { model: string; isSubagent: boolean }

export type Choice = { model: string; reason: string }

// O modelo que respondeu a última requisição da conversa principal, e por quê.
export type Answered = { model: string; asked: string; reason: string }

// Um subagente em execução: o que ele é, com que modelo roda e o que já fez.
export type Agent = {
  id: string
  title: string
  kind: string
  // '' até o primeiro passo do modelo.
  model: string
  startedAt: number
  tools: number
  lastTool: string
}

// Comando do Bash ou monitor deixado rodando em segundo plano.
export type BgTask = { kind: 'shell' | 'monitor'; label: string; startedAt: number }

declare module 'claude-code' {
  interface PluginState {
    maestro: {
      isOn: boolean
      byModel: Record<string, Totals>
      last: LastRequest | null
      fromAgents: Record<string, number>
      answered: Answered | null
      pending: Choice | null
      agents: Shaped<Record<string, Agent>>
      agentsDone: number
      // Quando o último subagente terminou (ms); 0 quando a linha já pode sumir.
      agentsDoneAt: number
      tasks: Record<string, BgTask>
      approvals: Record<string, number>
      pulse: number
      hidden: Record<string, boolean>
      minimized: Record<string, boolean>
    }
  }
}
