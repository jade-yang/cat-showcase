const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function loadPoster() {
    const context = vm.createContext({ TextEncoder, console });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'poster.js'), 'utf8'), context);
    return context;
}

describe('poster QR generator', () => {
    it('selects a version and keeps finder patterns intact', () => {
        const poster = loadPoster();
        const qr = poster.generateQRMatrix('http://localhost:3000/?cat=cat-001');
        assert.ok(qr);
        assert.equal(qr.size, 21 + (qr.version - 1) * 4);
        for (let row = 0; row < 7; row += 1) {
            for (let column = 0; column < 7; column += 1) {
                const expected = row === 0 || row === 6 || column === 0 || column === 6 || (row >= 2 && row <= 4 && column >= 2 && column <= 4);
                assert.equal(qr.modules[row][column], expected);
            }
        }
    });

    it('reserves format information and the fixed dark module', () => {
        const poster = loadPoster();
        const qr = poster.generateQRMatrix('https://example.com/cats?cat=cat-011');
        assert.ok(qr);
        assert.equal(qr.modules[qr.size - 8][8], true);
        assert.equal(typeof qr.modules[0][8], 'boolean');
        assert.equal(typeof qr.modules[8][0], 'boolean');
    });

    it('draws alignment patterns that intersect timing rows in version 7+', () => {
        const poster = loadPoster();
        const qr = poster.generateQRMatrix('x'.repeat(154));
        assert.equal(qr.version, 7);
        assert.equal(qr.modules[6][22], true);
        assert.equal(qr.modules[5][22], false);
        assert.equal(qr.modules[4][22], true);
        assert.equal(qr.modules[22][6], true);
    });

    it('accounts for mode headers and generates valid Reed-Solomon bytes', () => {
        const poster = loadPoster();
        const payload = 'http://localhost:3000/?cat=cat-001';
        const code = poster.qrCreateCodewords(payload);
        assert.equal(code.info.version, 3);
        assert.equal(code.codewords.length, 70);
        assert.deepEqual(Array.from(code.codewords.slice(55)), [230, 221, 178, 191, 58, 217, 212, 248, 152, 188, 44, 238, 210, 253, 55]);
        assert.equal(poster.qrCreateCodewords('x'.repeat(32)).info.version, 2);
    });

    it('rejects payloads beyond the supported lightweight range', () => {
        const poster = loadPoster();
        assert.equal(poster.generateQRMatrix('x'.repeat(233)), null);
    });
});
