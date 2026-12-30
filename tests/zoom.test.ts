import { expect, test } from 'bun:test'
import { leastWindow, savedZoom } from '../src/zoom'

test('only a readable zoom is restored', () => {
  const saved = (value: string | null) => savedZoom({ getItem: () => value })
  expect(saved('1.25')).toBe(1.25)
  for (const value of [null, '', '0', '-1', '40', 'NaN', 'large']) expect(saved(value)).toBe(1)
})

test('no zoom turns the smallest window into the phone layout', () => {
  for (const factor of [0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2]) expect(leastWindow(factor).width / factor).toBeGreaterThanOrEqual(640)
})
