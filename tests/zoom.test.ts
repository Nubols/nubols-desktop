import { expect, test } from 'bun:test'
import { savedZoom } from '../src/zoom'

test('only a readable zoom is restored', () => {
  const saved = (value: string | null) => savedZoom({ getItem: () => value })
  expect(saved('1.25')).toBe(1.25)
  for (const value of [null, '', '0', '-1', '40', 'NaN', 'large']) expect(saved(value)).toBe(1)
})
