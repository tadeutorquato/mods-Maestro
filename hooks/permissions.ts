// Aprendizado de permissões do Bash na sessão: o que a pessoa aprovou N vezes deixa de ser perguntado.

// Ferramentas cujo segundo termo é o comando de verdade (git status ≠ git push).
const SUBCOMMANDS = new Set([
  'git', 'npm', 'npx', 'yarn', 'pnpm', 'bun', 'docker', 'gh', 'claude', 'brew',
  'cargo', 'go', 'kubectl', 'pip', 'pip3', 'uv', 'make', 'swift', 'xcrun',
])

// Rodam outro comando que a chave não vê, ou com privilégio de administrador: a linha sempre pergunta.
const WRAPPERS = new Set([
  'sudo', 'su', 'doas',
  'time', 'timeout', 'nice', 'nohup', 'command', 'builtin', 'watch', 'caffeinate', 'stdbuf', 'script',
  'env', 'exec', 'xargs', 'eval', 'source', '.',
])

// Nunca liberados sozinhos, a menos que a pessoa os libere com /maestro permissoes liberar <chave>.
// Interpretadores e "executores" entram aqui porque rodam qualquer coisa que receberem.
export const DANGEROUS = [
  'rm', 'rmdir', 'dd', 'mkfs', 'diskutil', 'chmod', 'chown', 'kill', 'killall', 'pkill',
  'git push', 'git reset', 'git clean', 'git rebase', 'git checkout', 'git restore', 'git branch',
  'curl', 'wget', 'ssh', 'scp', 'rsync', 'mv', 'cp', 'ln', 'tee', 'truncate', 'install',
  'bash', 'sh', 'zsh', 'fish', 'osascript', 'open', 'python', 'python3', 'node', 'ruby', 'perl', 'find',
]

// Partes de uma linha, cada uma com a chave que identifica o comando; null quando a linha esconde comandos.
// shortcut: separa por operadores sem respeitar aspas; erra para o lado de perguntar (gera partes a mais), não de liberar.
export function keysOf(line: string): string[] | null {
  // Substituição de comando roda algo que a chave não vê.
  if (/\$\(|`|<\(|>\(/.test(line)) return null
  const keys: string[] = []
  // `&` sozinho (segundo plano) também separa; `2>&1`, `&>` e `>|` não.
  for (const raw of line.split(/&&|\|\||[;\n]|(?<!>)\||(?<![>&])&(?![>&])/)) {
    const part = raw.trim()
    if (part === '') continue
    const [first = '', second = ''] = part.split(/\s+/).map(word => word.replace(/[\\'"]/g, ''))
    // VAR=x no começo muda o que roda (PATH, NODE_OPTIONS, DYLD_*); caminho no nome pode ser outro binário.
    if (first === '' || /^[A-Za-z_][A-Za-z0-9_]*=/.test(first) || /[/(){}]/.test(first)) return null
    // macOS não diferencia maiúsculas: RM roda o rm.
    const name = first.toLowerCase()
    if (WRAPPERS.has(name)) return null
    // Flag antes do subcomando (git -C x push) esconderia o subcomando.
    if (SUBCOMMANDS.has(name) && second.startsWith('-')) return null
    let key = SUBCOMMANDS.has(name) && second !== '' ? `${name} ${second.toLowerCase()}` : name
    // Gravar em arquivo é outra permissão: "echo" aprendido não libera "echo > arquivo" (nem 2>, &>, >|).
    if (part.replace(/[0-9]*>\s*\/dev\/null/g, '').replace(/[0-9]*>&[0-9-]/g, '').includes('>')) key += ' >'
    keys.push(key)
  }

  return keys.length === 0 ? null : keys
}

export function isDangerous(key: string) {
  const base = key.replace(/ >$/, '')

  return DANGEROUS.some(one => base === one || base.startsWith(`${one} `))
}

// A linha passa sem perguntar quando cada parte já foi aprovada vezes bastantes e nenhuma é perigosa (salvo liberada).
export function isLearned(
  keys: readonly string[],
  approvals: Record<string, number>,
  released: readonly string[],
  needed: number,
) {
  return keys.every(
    key => (approvals[key] ?? 0) >= needed && (!isDangerous(key) || released.includes(key.replace(/ >$/, ''))),
  )
}
