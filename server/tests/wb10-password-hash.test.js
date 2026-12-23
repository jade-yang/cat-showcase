const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { UserService } = require('../services/userService');

describe('WB-10: malformed stored password hashes are rejected safely', () => {
  it('returns false instead of throwing for invalid stored hashes or input types', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cat-wb10-hash-'));
    try {
      const service = new UserService({ dataFile: path.join(dir, 'users.json') });
      assert.equal(service.verifyPassword('password123', 'not-a-hash'), false);
      assert.equal(service.verifyPassword('password123', 'salt:zzzz'), false);
      assert.equal(service.verifyPassword(123, 'salt:abcd'), false);
      assert.equal(service.verifyPassword('password123', null), false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
