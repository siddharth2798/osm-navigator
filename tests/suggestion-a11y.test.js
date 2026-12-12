import { test } from 'node:test';
import assert from 'node:assert/strict';
import { moveIndex } from '../lib/suggestion-a11y.js';

test('ArrowDown steps through the options and wraps back to the text box (-1) after the last one', () => {
  assert.equal(moveIndex(-1, 'ArrowDown', 3), 0);
  assert.equal(moveIndex(0, 'ArrowDown', 3), 1);
  assert.equal(moveIndex(1, 'ArrowDown', 3), 2);
  assert.equal(moveIndex(2, 'ArrowDown', 3), -1);
});

test('ArrowUp from the text box jumps to the last option, then steps back up to the box', () => {
  assert.equal(moveIndex(-1, 'ArrowUp', 3), 2);
  assert.equal(moveIndex(2, 'ArrowUp', 3), 1);
  assert.equal(moveIndex(0, 'ArrowUp', 3), -1);
});

test('Home and End go to the first and last option', () => {
  assert.equal(moveIndex(1, 'Home', 4), 0);
  assert.equal(moveIndex(1, 'End', 4), 3);
});

test('with no options there is nothing to highlight, and unrelated keys change nothing', () => {
  for (const key of ['ArrowDown', 'ArrowUp', 'Home', 'End']) assert.equal(moveIndex(-1, key, 0), -1);
  assert.equal(moveIndex(2, 'a', 5), 2);
  assert.equal(moveIndex(-1, 'Tab', 5), -1);
});

test('a single option can be reached and left', () => {
  assert.equal(moveIndex(-1, 'ArrowDown', 1), 0);
  assert.equal(moveIndex(0, 'ArrowDown', 1), -1);
  assert.equal(moveIndex(-1, 'ArrowUp', 1), 0);
});
