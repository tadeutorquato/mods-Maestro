import { test, expect } from 'claude-code/testing'

import { elapsedShare, isFast, level, meter, pretty, remaining, split } from './bar'

test('a barra de blocos enche na proporção, sem texto dentro', () => {
  const half = meter(50, 20)
  expect(half.filled).toBe('█'.repeat(10))
  expect(half.empty).toBe('░'.repeat(10))
  expect(half.tone).toBe('success')
  expect(meter(0, 20).filled).toBe('')
  expect(meter(1, 20).filled).toBe('█')
  expect(meter(100, 20).empty).toBe('')
  expect(meter(140, 20).empty).toBe('')
})

test('a cor da barra avisa quando o uso está alto', () => {
  expect(meter(69, 10).tone).toBe('success')
  expect(meter(70, 10).tone).toBe('warning')
  expect(meter(90, 10).tone).toBe('error')
})

test('o nome do modelo fica legível', () => {
  expect(pretty('claude-haiku-5-5')).toBe('Haiku 5.5')
  expect(pretty('claude-haiku-4-5-20251001')).toBe('Haiku 4.5')
  expect(pretty('claude-opus-5-5[1m]')).toBe('Opus 5.5')
  expect(pretty('meu-modelo-interno')).toBe('meu-modelo-interno')
})

test('o tempo até reiniciar fica curto e legível', () => {
  const now = Date.parse('2026-10-24T12:00:00Z')
  const at = (min: number) => new Date(now + min * 60000).toISOString()
  expect(remaining(at(45), now)).toBe('45min')
  expect(remaining(at(133), now)).toBe('2h13min')
  expect(remaining(at(3 * 1440 + 260), now)).toBe('3d 4h')
  expect(remaining(undefined, now)).toBeUndefined()
})

test('a barra gráfica enche na proporção e marca o tempo decorrido', () => {
  expect(level(50, 'success', 200)).toContain('<rect y="3" width="100" height="6"')
  expect(level(0, 'success', 200).match(/<rect/g)?.length).toBe(1)
  expect(level(140, 'warning', 200)).toContain('width="200" height="6" rx="3" fill="#e0a83e"')
  expect(level(10, 'success', 200, 45)).toContain('<rect x="90" width="2"')
  expect(level(10, 'success', 200, 100)).toContain('<rect x="198" width="2"')
})

test('o ritmo compara o uso com o tempo que já passou', () => {
  const now = Date.parse('2026-12-21T12:00:00Z')
  const at = (min: number) => new Date(now + min * 60000).toISOString()
  expect(elapsedShare('five_hour', at(150), now)).toBe(50)
  expect(elapsedShare('seven_day', at(2520), now)).toBe(75)
  expect(elapsedShare('spend_limit', at(150), now)).toBeUndefined()
  expect(elapsedShare('five_hour', undefined, now)).toBeUndefined()
  expect(isFast(65, 50)).toBe(true)
  expect(isFast(55, 50)).toBe(false)
  expect(isFast(15, 1)).toBe(false)
  expect(isFast(90, undefined)).toBe(false)
})

test('a divisão por modelo segue a proporção das chamadas', () => {
  const drawn = split([{ model: 'claude-haiku-5-5', total: 3 }, { model: 'claude-opus-5-6', total: 1 }], 200)
  expect(drawn).toContain('x="0.0" y="3" width="148.0"')
  expect(drawn).toContain('x="150.0" y="3" width="48.0"')
})
