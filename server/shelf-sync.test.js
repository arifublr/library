'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mergeShelf } = require('./shelf-sync');

test('merges offline changes when the online list changed different books', () => {
  const result = mergeShelf([1], [1, 2], [1, 3]);
  assert.deepEqual(result.conflicts, []);
  assert.deepEqual(result.mergedIds, [1, 3, 2]);
});

test('flags opposite changes to the same book for manual resolution', () => {
  const result = mergeShelf([1, 2], [1], [2]);
  assert.deepEqual(result.conflicts, [2]);
  assert.equal(result.mergedIds, null);
});

test('accepts concurrent changes that already agree', () => {
  const result = mergeShelf([1], [1, 2], [1, 2]);
  assert.deepEqual(result.conflicts, []);
  assert.deepEqual(result.mergedIds, [1, 2]);
});
