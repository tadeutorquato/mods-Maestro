export type SubagentModels = { haiku: string; sonnet: string }

// O modelo pedido pela conversa principal na ferramenta Agent, limitado ao Sonnet; sem pedido, o mais barato.
export function pickSubagentModel(asked: string | undefined, models: SubagentModels) {
  const wanted = (asked ?? '').trim().toLowerCase()
  if (wanted === '' || wanted.includes('haiku')) return models.haiku
  if (wanted.includes('sonnet')) return models.sonnet
  if (wanted.includes('opus') || wanted.includes('fable') || wanted === 'inherit') return models.sonnet

  return asked ?? models.haiku
}
