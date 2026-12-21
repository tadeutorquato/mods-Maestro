export type Meter = { filled: string; empty: string; tone: 'success' | 'warning' | 'error' }

// Barra de blocos: `filled` é o consumido (█), `empty` o resto (░). Sem texto dentro; o valor vai em coluna própria.
export function meter(percent: number, width: number): Meter {
  const share = Math.max(0, Math.min(100, percent)) / 100
  const cut = percent > 0 ? Math.max(1, Math.round(width * share)) : 0

  return {
    filled: '█'.repeat(cut),
    empty: '░'.repeat(width - cut),
    tone: percent >= 90 ? 'error' : percent >= 70 ? 'warning' : 'success',
  }
}

// claude-haiku-5-5 -> Haiku 5.5; o que não segue o padrão fica como veio.
export function pretty(model: string) {
  const id = model.replace(/^claude-/, '').replace(/\[.*\]$/, '').replace(/-\d{8}$/, '')
  const parts = /^([a-z]+)-(\d+)(?:-(\d+))?$/.exec(id)
  if (parts === null) return id
  const [, family = '', major, minor] = parts

  return `${family.charAt(0).toUpperCase()}${family.slice(1)} ${major}${minor === undefined ? '' : `.${minor}`}`
}

// Quanto falta para a janela reiniciar: 2h13min, 45min, 3d 4h.
export function remaining(iso: string | undefined, now: number) {
  const at = iso === undefined ? Number.NaN : Date.parse(iso)
  if (Number.isNaN(at)) return undefined
  const minutes = Math.max(0, Math.round((at - now) / 60000))
  const days = Math.floor(minutes / 1440)
  const hours = Math.floor((minutes % 1440) / 60)
  if (days > 0) return `${days}d ${hours}h`
  if (hours > 0) return `${hours}h${String(minutes % 60).padStart(2, '0')}min`

  return `${minutes}min`
}

const TONE_HEX: Record<Meter['tone'], string> = { success: '#5fb97a', warning: '#e0a83e', error: '#e0605c' }

// Barra fina para superfícies gráficas. A marca vertical é quanto da janela de tempo já passou: preenchimento além dela é gasto acima do ritmo.
export function level(percent: number, tone: Meter['tone'], width: number, elapsed?: number) {
  const x = (value: number) => Math.round((width * Math.max(0, Math.min(100, value))) / 100)
  const fill = percent > 0 ? Math.max(6, x(percent)) : 0

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="12" viewBox="0 0 ${width} 12">` +
    `<rect y="3" width="${width}" height="6" rx="3" fill="#888888" fill-opacity="0.28"/>` +
    (fill > 0 ? `<rect y="3" width="${fill}" height="6" rx="3" fill="${TONE_HEX[tone]}"/>` : '') +
    (elapsed === undefined
      ? ''
      : `<rect x="${Math.min(width - 2, x(elapsed))}" width="2" height="12" rx="1" fill="#a8a8a8"/>`) +
    `</svg>`
  )
}

const FAMILY_HEX: [RegExp, string][] = [[/opus/i, '#d97757'], [/sonnet/i, '#6a9bcc'], [/haiku/i, '#5fb97a']]

export function familyColor(model: string) {
  return FAMILY_HEX.find(([family]) => family.test(model))?.[1] ?? '#a8a8a8'
}

// Quem trabalhou na sessão: uma fatia por modelo, na proporção das chamadas.
export function split(all: readonly { model: string; total: number }[], width: number) {
  const sum = all.reduce((n, one) => n + one.total, 0)
  let at = 0
  const slices = all.map(one => {
    const wide = (width * one.total) / sum
    const slice = `<rect x="${at.toFixed(1)}" y="3" width="${Math.max(1, wide - 2).toFixed(1)}" height="6" rx="2" fill="${familyColor(one.model)}"/>`
    at += wide

    return slice
  })

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="12" viewBox="0 0 ${width} 12">${slices.join('')}</svg>`
}

const SPAN_MIN: Record<string, number> = { five_hour: 300, seven_day: 10080 }

// Percentual já decorrido da janela do limite; undefined quando não há duração ou horário conhecidos.
export function elapsedShare(kind: string, resetsAt: string | undefined, now: number) {
  const span = SPAN_MIN[kind]
  const at = resetsAt === undefined ? Number.NaN : Date.parse(resetsAt)
  if (span === undefined || Number.isNaN(at)) return undefined

  return Math.max(0, Math.min(100, 100 - ((at - now) / 60000 / span) * 100))
}

// Só avisa com folga de 10 pontos e uso relevante: no começo da janela qualquer gasto parece rápido.
export function isFast(percent: number, elapsed: number | undefined) {
  return elapsed !== undefined && percent >= 20 && percent > elapsed + 10
}
