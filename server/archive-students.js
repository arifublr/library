'use strict';

async function archiveStudentAccounts(ids, { users, sessions }) {
  let archived = 0;
  for (const id of ids) {
    const user = await users.findOneAsync({ _id: id });
    if (!user || user.role !== 'student' || user.active !== true) continue;

    const updated = await users.updateAsync(
      { _id: user._id, role: 'student', active: true },
      { $set: { active: false, archivedAt: new Date().toISOString() } },
    );
    if (!updated) continue;

    await sessions.removeAsync({ userId: user._id }, { multi: true });
    archived++;
  }
  return { archived, skipped: ids.length - archived };
}

module.exports = archiveStudentAccounts;
