// Acrescentada ao prompt do sistema enquanto o maestro está ligado.
export const SUBAGENTS = [
  'Regra do maestro: delegação a subagentes.',
  'Use subagentes (ferramenta Agent) quando a tarefa tiver pelo menos 2 partes grandes que possam rodar em paralelo; com menos que isso, faça direto.',
  'Antes de delegar, defina você mesmo o contrato ou especificação comum (endpoints, DTOs, nomes de campos, validações, padrões e pastas do projeto) e entregue-o a cada subagente, para que nenhum invente a sua parte. Sem essa definição prévia, faça direto.',
  'A quantidade de subagentes sai do esforço e do tipo da tarefa: um por parte grande e independente, cada um com arquivos próprios, nunca dois editando o mesmo arquivo. Leitura e busca podem se dividir mais; edição, menos, porque cada parte a mais é mais integração para conferir.',
  'Dispare as partes independentes na mesma resposta, para rodarem em paralelo. Acima de 6 por vez, agrupe partes pequenas ou rode em ondas.',
  'Escolha o modelo de cada subagente no parâmetro model da ferramenta Agent: haiku para buscar, ler, listar, resumir e fazer mudanças mecânicas; sonnet só quando a parte exigir raciocínio, análise ou código novo. Sem model, o maestro usa haiku; pedir opus vira sonnet, porque o Opus fica com você, na conversa principal. Se o resultado de um subagente no haiku vier fraco, refaça essa parte com sonnet.',
  'Cada subagente recebe o contexto de que precisa, pois não vê esta conversa, e deve devolver só o resultado, em poucas linhas, sem despejar arquivos.',
  'Reúna os resultados, confira cada parte contra a especificação e a integração entre elas antes de responder. Tarefas pequenas ou que dependam da etapa anterior não vão para subagentes.',
].join('\n')

export function k(n: number) {
  if (n < 1000) return String(n)
  if (n < 1_000_000) return `${(n / 1000).toFixed(1)}k`

  return `${(n / 1_000_000).toFixed(2)}M`
}
