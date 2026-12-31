import { expect, test } from 'bun:test'
import { environmentChoice, sameWslEnvironment } from '../src/wslEnvironment'
test('managed and existing environments remain distinct', () => {
  expect(sameWslEnvironment({ mode: 'managed' }, { mode: 'managed' })).toBe(true)
  expect(sameWslEnvironment({ mode: 'managed' }, { mode: 'existing', distro: 'Nubols', user: null })).toBe(false)
  expect(sameWslEnvironment(null, { mode: 'managed' })).toBe(false)
})
test('Windows itself is a choice of its own, without a distribution', () => {
  expect(environmentChoice('windows', 'Ubuntu', 'jorge')).toEqual({ mode: 'windows' })
  expect(sameWslEnvironment({ mode: 'windows' }, { mode: 'windows' })).toBe(true)
  expect(sameWslEnvironment({ mode: 'existing', distro: 'Ubuntu', user: null }, { mode: 'windows' })).toBe(false)
})
test('switching distro or Linux user requires applying a different preference', () => {
  const current = { mode: 'existing' as const, distro: 'Ubuntu', user: 'jorge' }
  expect(sameWslEnvironment(current, environmentChoice('existing', 'Ubuntu', 'jorge'))).toBe(true)
  expect(sameWslEnvironment(current, environmentChoice('existing', 'Ubuntu', 'root'))).toBe(false)
  expect(sameWslEnvironment(current, environmentChoice('existing', 'Debian', 'jorge'))).toBe(false)
})
test('blank user means distribution default, not root', () => {
  expect(environmentChoice('existing', 'Ubuntu', '  ')).toEqual({ mode: 'existing', distro: 'Ubuntu', user: null })
  expect(environmentChoice('managed', 'Ubuntu', 'jorge')).toEqual({ mode: 'managed' })
})
