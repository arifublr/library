'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const archiveStudentAccounts = require('./archive-students');

test('archives selected students without deleting their records and revokes their sessions', async () => {
  const users = [
    { _id: 'student-1', role: 'student', active: true, name: 'Student One', loans: [12] },
    { _id: 'student-2', role: 'student', active: false, name: 'Student Two' },
    { _id: 'staff-1', role: 'librarian', active: true },
  ];
  const sessions = [{ userId: 'student-1' }, { userId: 'staff-1' }];
  const store = {
    users: {
      findOneAsync: async ({ _id }) => users.find((user) => user._id === _id),
      updateAsync: async (query, update) => {
        const user = users.find((item) => item._id === query._id && item.role === query.role && item.active === query.active);
        if (!user) return 0;
        Object.assign(user, update.$set);
        return 1;
      },
    },
    sessions: {
      removeAsync: async ({ userId }) => {
        const before = sessions.length;
        for (let i = sessions.length - 1; i >= 0; i--) {
          if (sessions[i].userId === userId) sessions.splice(i, 1);
        }
        return before - sessions.length;
      },
    },
  };

  const result = await archiveStudentAccounts(['student-1', 'student-2', 'staff-1', 'missing'], store);

  assert.deepEqual(result, { archived: 1, skipped: 3 });
  assert.equal(users[0].active, false);
  assert.deepEqual(users[0].loans, [12]);
  assert.ok(users[0].archivedAt);
  assert.deepEqual(sessions, [{ userId: 'staff-1' }]);
});
