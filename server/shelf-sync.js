'use strict';

function mergeShelf(baseIds, desiredIds, currentIds) {
  const sameOrder = (left, right) => left.length === right.length && left.every((id, index) => id === right[index]);
  const base = new Set(baseIds);
  const desired = new Set(desiredIds);
  const current = new Set(currentIds);
  const changedLocally = [...new Set([...baseIds, ...desiredIds])]
    .filter((id) => base.has(id) !== desired.has(id));
  const localChanged = !sameOrder(baseIds, desiredIds);
  const onlineChanged = !sameOrder(baseIds, currentIds);
  const localRemovals = changedLocally.filter((id) => base.has(id) && !desired.has(id));
  if (onlineChanged && !sameOrder(desiredIds, currentIds) && (localRemovals.length || !changedLocally.length)) {
    const conflicts = localRemovals.length ? localRemovals : [...new Set([...baseIds, ...desiredIds, ...currentIds])];
    return { conflicts, changedLocally, mergedIds: null };
  }
  if (!changedLocally.length && localChanged) return { conflicts: [], changedLocally, mergedIds: desiredIds };

  const mergedIds = currentIds.filter((id) => !changedLocally.includes(id));
  for (const id of desiredIds) {
    if (changedLocally.includes(id) && !mergedIds.includes(id)) mergedIds.push(id);
  }
  return { conflicts: [], changedLocally, mergedIds };
}

module.exports = { mergeShelf };
