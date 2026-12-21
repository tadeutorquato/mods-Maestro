import { test, expect } from 'claude-code/testing'

import { pickSubagentModel } from './subagent'

const models = { haiku: 'claude-haiku-5-5', sonnet: 'claude-sonnet-5-6' }

test('sem pedido, o subagente roda no Haiku', () => {
  expect(pickSubagentModel(undefined, models)).toBe('claude-haiku-5-5')
  expect(pickSubagentModel('  ', models)).toBe('claude-haiku-5-5')
})

test('o pedido de Haiku ou Sonnet é respeitado, mesmo por apelido ou id completo', () => {
  expect(pickSubagentModel('haiku', models)).toBe('claude-haiku-5-5')
  expect(pickSubagentModel('sonnet', models)).toBe('claude-sonnet-5-6')
  expect(pickSubagentModel('claude-sonnet-4-5-20250929', models)).toBe('claude-sonnet-5-6')
  expect(pickSubagentModel('claude-haiku-4-5', models)).toBe('claude-haiku-5-5')
})

test('Opus e inherit nunca rodam em subagente: viram Sonnet', () => {
  expect(pickSubagentModel('opus', models)).toBe('claude-sonnet-5-6')
  expect(pickSubagentModel('claude-opus-5-6', models)).toBe('claude-sonnet-5-6')
  expect(pickSubagentModel('inherit', models)).toBe('claude-sonnet-5-6')
  expect(pickSubagentModel('fable', models)).toBe('claude-sonnet-5-6')
})

test('um modelo fora das três famílias passa como veio', () => {
  expect(pickSubagentModel('meu-modelo-interno', models)).toBe('meu-modelo-interno')
})
