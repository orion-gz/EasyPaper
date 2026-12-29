import test from 'node:test'
import assert from 'node:assert/strict'
import { libraryShortcut, nextItemIndex, uniqueFolderName } from '../src/libraryShortcuts.js'

const key = (name, mods = '') => ({
  key: name, ctrlKey: mods.includes('C'), metaKey: mods.includes('M'), altKey: mods.includes('A'), shiftKey: mods.includes('S'),
})

test('Windows and Linux follow Explorer', () => {
  const action = (...args) => libraryShortcut(key(...args), false)
  assert.equal(action('Enter'), 'open')
  assert.equal(action('F2'), 'rename')
  assert.equal(action('Backspace'), 'previous-folder')
  assert.equal(action('Delete'), 'delete')
  assert.equal(action('Enter', 'A'), 'info')
  assert.equal(action('ArrowLeft', 'A'), 'back')
  assert.equal(action('ArrowRight', 'A'), 'forward')
  assert.equal(action('ArrowUp', 'A'), 'parent')
  assert.equal(action('N', 'CS'), 'new-folder')
  assert.equal(action('Backspace', 'C'), null)
  assert.equal(action('ArrowUp', 'C'), null)
})

test('macOS follows Finder', () => {
  const action = (...args) => libraryShortcut(key(...args), true)
  assert.equal(action('Enter'), 'rename')
  assert.equal(action('ArrowDown', 'M'), 'open')
  assert.equal(action('o', 'M'), 'open')
  assert.equal(action('ArrowUp', 'M'), 'parent')
  assert.equal(action('Backspace', 'M'), 'delete')
  assert.equal(action('i', 'M'), 'info')
  assert.equal(action('[', 'M'), 'back')
  assert.equal(action(']', 'M'), 'forward')
})

test('letters work with a Korean input source, other combinations stay free', () => {
  assert.equal(libraryShortcut({ ...key('ㅋ', 'C'), code: 'KeyZ' }, false), 'undo')
  for (const event of [key('a'), key('Z', 'CS'), key('v', 'CA'), key('Enter', 'S'), key('r', 'C')]) {
    assert.equal(libraryShortcut(event, false), null)
  }
})

test('arrow keys follow the rows on screen', () => {
  // 7 items in 3 columns: 0 1 2 / 3 4 5 / 6
  assert.equal(nextItemIndex('ArrowDown', -1, 7, 3), 0)
  assert.equal(nextItemIndex('ArrowDown', 1, 7, 3), 4)
  assert.equal(nextItemIndex('ArrowDown', 5, 7, 3), 6)
  assert.equal(nextItemIndex('ArrowDown', 6, 7, 3), 6)
  assert.equal(nextItemIndex('ArrowUp', 1, 7, 3), 1)
  assert.equal(nextItemIndex('ArrowUp', 6, 7, 3), 3)
  assert.equal(nextItemIndex('ArrowRight', 6, 7, 3), 6)
  assert.equal(nextItemIndex('ArrowLeft', 3, 7, 3), 2)
  assert.equal(nextItemIndex('ArrowRight', 2, 7, 1), 2)
  assert.equal(nextItemIndex('End', 0, 7, 3), 6)
  assert.equal(nextItemIndex('Home', 6, 7, 3), 0)
  assert.equal(nextItemIndex('ArrowDown', -1, 0, 0), -1)
})

test('a new folder never takes the name of its neighbour', () => {
  assert.equal(uniqueFolderName('새 폴더', []), '새 폴더')
  assert.equal(uniqueFolderName('새 폴더', ['새 폴더', '새 폴더 (3)']), '새 폴더 (2)')
  assert.equal(uniqueFolderName('새 폴더', ['새 폴더', '새 폴더 (2)']), '새 폴더 (3)')
})
