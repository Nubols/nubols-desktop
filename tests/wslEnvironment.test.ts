import { expect, test } from 'bun:test'
import { environmentChoice, firstDistro, launchMode, MANAGED, sameWslEnvironment } from '../src/wslEnvironment'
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
  expect(sameWslEnvironment(current, environmentChoice('wsl', 'Ubuntu', 'jorge'))).toBe(true)
  expect(sameWslEnvironment(current, environmentChoice('wsl', 'Ubuntu', 'root'))).toBe(false)
  expect(sameWslEnvironment(current, environmentChoice('wsl', 'Debian', 'jorge'))).toBe(false)
})
test('blank user means distribution default, not root', () => {
  expect(environmentChoice('wsl', 'Ubuntu', '  ')).toEqual({ mode: 'existing', distro: 'Ubuntu', user: null })
  expect(environmentChoice('wsl', MANAGED, 'jorge')).toEqual({ mode: 'managed' })
})
test('a session runs where its folder is, or always on one side', () => {
  expect(environmentChoice('folder', 'Ubuntu', 'jorge')).toEqual({ mode: 'folder' })
  expect(launchMode({ mode: 'folder' })).toBe('folder')
  expect(launchMode({ mode: 'windows' })).toBe('windows')
  for (const selection of [{ mode: 'managed' as const }, { mode: 'existing' as const, distro: 'Debian', user: null }]) expect(launchMode(selection)).toBe('wsl')
})
test('the distribution offered first is the one in use, else one of the user', () => {
  const status = (selection: Parameters<typeof launchMode>[0], distributions: string[], managed = false) => firstDistro({ selection, distributions, managed, warning: null })
  expect(status({ mode: 'folder' }, ['docker-desktop', 'Debian', 'Ubuntu'])).toBe('Ubuntu')
  expect(status({ mode: 'folder' }, ['docker-desktop', 'Nubols'], true)).toBe(MANAGED)
  expect(status({ mode: 'folder' }, ['docker-desktop'])).toBe('')
  expect(status({ mode: 'managed' }, ['Ubuntu'], true)).toBe(MANAGED)
  // It was removed: another one is offered.
  expect(status({ mode: 'managed' }, ['Ubuntu'])).toBe('Ubuntu')
  expect(status({ mode: 'existing', distro: 'Debian', user: null }, ['Ubuntu', 'Debian'])).toBe('Debian')
})
