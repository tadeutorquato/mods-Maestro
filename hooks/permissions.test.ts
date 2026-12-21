import { test, expect } from 'claude-code/testing'

import { isDangerous, isLearned, keysOf } from './permissions'

test('chaves: nome do comando, subcomando em ferramentas como git, e cada parte de linha composta', () => {
  expect(keysOf('cd /tmp')).toEqual(['cd'])
  expect(keysOf('ls -la')).toEqual(['ls'])
  expect(keysOf('\\rm x')).toEqual(['rm'])
  expect(keysOf('"RM" x')).toEqual(['rm'])
  expect(keysOf('git status --short')).toEqual(['git status'])
  expect(keysOf('cd x && npm test | tail -5; ls')).toEqual(['cd', 'npm test', 'tail', 'ls'])
  expect(keysOf('sleep 1 & rm -rf x')).toEqual(['sleep', 'rm'])
  expect(keysOf('npm test 2>&1 >/dev/null')).toEqual(['npm test'])
  expect(keysOf('echo oi > ~/.zshrc')).toEqual(['echo >'])
})

test('substituição de comando nunca aprende', () => {
  expect(keysOf('echo $(rm -rf ~)')).toBe(null)
  expect(keysOf('echo `whoami`')).toBe(null)
})

test('perigosos: rm, sudo, git push e interpretadores', () => {
  expect(isDangerous('rm')).toBe(true)
  expect(isDangerous('git push')).toBe(true)
  expect(isDangerous('bash')).toBe(true)
  expect(isDangerous('git status')).toBe(false)
  expect(isDangerous('cd')).toBe(false)
})

test('libera só quando todas as partes chegaram ao número de aprovações', () => {
  const counts = { cd: 2, ls: 1, rm: 5 }
  expect(isLearned(['cd'], counts, [], 2)).toBe(true)
  expect(isLearned(['cd', 'ls'], counts, [], 2)).toBe(false)
  expect(isLearned(['echo >'], { echo: 9 }, [], 2)).toBe(false)
  expect(isLearned(['rm'], counts, [], 2)).toBe(false)
  expect(isLearned(['rm'], counts, ['rm'], 2)).toBe(true)
})

test('nunca aprende o que esconde o comando de verdade', () => {
  for (const line of [
    'time rm x',
    'timeout 60 rm -rf ~',
    'git -C . push --force',
    'PATH=/tmp:$PATH ls',
    'NODE_OPTIONS=--require=/tmp/x.js npm test',
    '/tmp/x/ls',
    './script.sh',
    'xargs rm < lista',
  ]) {
    expect(keysOf(line)).toBe(null)
  }
})

test('toda forma de gravar em arquivo vira outra chave', () => {
  expect(keysOf('echo x 2>f')).toEqual(['echo >'])
  expect(keysOf('echo x &>f')).toEqual(['echo >'])
  expect(keysOf('echo x >| f')).toEqual(['echo >'])
  expect(keysOf('echo x | tee f')).toEqual(['echo', 'tee'])
  expect(isDangerous('tee')).toBe(true)
})

test('sudo, su e doas sempre perguntam', () => {
  expect(keysOf('sudo ls')).toBe(null)
  expect(keysOf('cd x && sudo rm -rf /')).toBe(null)
  expect(keysOf('su -')).toBe(null)
  expect(keysOf('doas ls')).toBe(null)
})
