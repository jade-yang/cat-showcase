const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { CatService } = require('../server/services/catService');

function createStorage(initial = {}) {
    const values = new Map(Object.entries(initial));
    return {
        getItem(key) {
            return values.has(key) ? values.get(key) : null;
        },
        setItem(key, value) {
            values.set(key, String(value));
        }
    };
}

function createClassList() {
    return {
        add() {},
        remove() {},
        toggle() {},
        contains() { return false; }
    };
}

function loadFrontend(storage = createStorage()) {
    const document = {
        body: { classList: createClassList() },
        documentElement: { classList: createClassList() },
        addEventListener() {},
        getElementById() { return null; },
        querySelectorAll() { return []; },
        querySelector() { return null; }
    };
    const window = {
        localStorage: storage,
        CatPlay: null,
        addEventListener() {},
        matchMedia: null
    };
    const context = vm.createContext({
        window,
        document,
        localStorage: storage,
        navigator: { maxTouchPoints: 0 },
        console,
        module: { exports: {} },
        Date,
        Math,
        URLSearchParams,
        setTimeout,
        clearTimeout,
        setInterval,
        clearInterval
    });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'script.js'), 'utf8'), context);
    return context;
}

describe('cat showcase features', () => {
    it('keeps 17 regular cats and one hidden cat in sync with server data', () => {
        const context = loadFrontend();
        const defaults = vm.runInContext('defaultCatsData', context);
        const serverCats = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'server', 'data', 'cats.json'), 'utf8'));

        assert.equal(defaults.length, 18);
        assert.equal(defaults.filter(cat => !cat.isHidden).length, 17);
        assert.equal(defaults.filter(cat => cat.isHidden).length, 1);
        assert.equal(serverCats.length, defaults.length);
        assert.deepEqual(serverCats.map(cat => cat.id), Array.from(defaults, cat => cat.id));
        assert.equal(serverCats.find(cat => cat.name === '星尘').isHidden, true);
        assert.equal(serverCats.find(cat => cat.name === '麻薯').ageLabel, '8个月');
    });

    it('derives visible, filtered and album counts from the unlocked cat array', () => {
        const context = loadFrontend();
        vm.runInContext(`
            catsData = defaultCatsData.map(normalizeClientCat);
            window.CatPlay = { getCollectedIds() { return []; } };
            currentFilter = 'all';
        `, context);

        assert.equal(vm.runInContext('getVisibleCats().length', context), 17);
        assert.equal(vm.runInContext('getFilteredCats().length', context), 17);
        assert.equal(vm.runInContext('getAlbumCats().length', context), 17);

        vm.runInContext('hiddenCatUnlocked = true', context);
        assert.equal(vm.runInContext('getVisibleCats().length', context), 18);
        assert.equal(vm.runInContext('getFilteredCats().length', context), 18);
        assert.equal(vm.runInContext('getAlbumCats().length', context), 18);
    });

    it('maps local time periods and personality tags to status bubbles', () => {
        const context = loadFrontend();
        const status = vm.runInContext(`getCatTimeStatus(
            { traits: ['爱睡觉'] },
            new Date(2026, 0, 1, 14, 0, 0)
        )`, context);
        assert.equal(status, '☀️ 窗台晒太阳打盹');

        const nightStatus = vm.runInContext(`getCatTimeStatus(
            { traits: ['活泼'] },
            new Date(2026, 0, 1, 23, 30, 0)
        )`, context);
        assert.equal(nightStatus, '🌙 客厅百米冲刺中');

        const morningStatus = vm.runInContext(`getCatTimeStatus(
            { traits: ['贪吃'] },
            new Date(2026, 0, 1, 7, 0, 0)
        )`, context);
        assert.equal(morningStatus, '🥣 蹲守饭碗等开饭');
    });

    it('resolves relation targets and survives blocked localStorage', () => {
        const context = loadFrontend({
            getItem() { throw new Error('blocked'); },
            setItem() { throw new Error('blocked'); }
        });
        vm.runInContext('catsData = defaultCatsData.map(normalizeClientCat)', context);

        assert.equal(vm.runInContext("getCatById('cat-013').relations[0].targetId", context), 'cat-017');
        assert.equal(vm.runInContext("getCatById('cat-012').relations[0].relationLabel", context), '拆家二人组');
        assert.equal(vm.runInContext("safeStorageSet('x', 'y')", context), false);
        assert.equal(vm.runInContext("safeStorageGet('x', 'fallback')", context), 'fallback');
    });

    it('preserves hidden flags, age labels and relations through server normalization', () => {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cat-feature-service-'));
        const service = new CatService({ dataFile: path.join(tempDir, 'cats.json'), seedData: [] });
        const normalized = service.normalizeCat({
            id: 'cat-test',
            name: '测试猫',
            breed: '测试品种',
            age: 0.67,
            ageLabel: '8个月',
            traits: ['粘人'],
            isHidden: true,
            relations: [{ targetId: 'cat-001', relationLabel: '测试关系' }]
        });

        assert.equal(normalized.isHidden, true);
        assert.equal(normalized.ageLabel, '8个月');
        assert.deepEqual(normalized.relations, [{ targetId: 'cat-001', relationLabel: '测试关系' }]);
    });
});
