const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const CatPlay = require('../play.js');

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

describe('cat play state', () => {
    it('starts with three fish and recovers from corrupted storage', () => {
        CatPlay.init(createStorage());
        assert.equal(CatPlay.getState().fishCount, 3);

        CatPlay.init(createStorage({ catPlayStateV1: '{not-json' }));
        assert.equal(CatPlay.getState().fishCount, 3);
        assert.deepEqual(CatPlay.getState().extraExp, {});
    });

    it('persists fish, bonus EXP, feed count, stamps, achievements and test results', () => {
        const storage = createStorage();
        CatPlay.init(storage);
        CatPlay.addFish(2);
        CatPlay.spendFish();
        CatPlay.recordFeed('cat-001', 10);
        CatPlay.recordFeed('cat-001', 10);
        CatPlay.addStamp('cat-001', 'good');
        CatPlay.addStamp('cat-001', 'good');
        storage.setItem('yarnScore', '5');
        CatPlay.checkAchievements({ cats: [], favorites: [], yarnScore: 5 });
        CatPlay.getState().lastTest = {
            catId: 'cat-001',
            answers: ['clingy', 'sleepy', 'shy'],
            matchScore: 98,
            testedAt: '2026-12-03T00:00:00.000Z'
        };
        CatPlay.addStamp('cat-001', 'love');

        CatPlay.init(storage);
        const restored = CatPlay.getState();
        assert.equal(restored.fishCount, 4);
        assert.equal(restored.feedCount, 2);
        assert.equal(CatPlay.getBonusExp('cat-001'), 20);
        assert.equal(CatPlay.getStampCounts('cat-001').good, 2);
        assert.equal(CatPlay.getStampCounts('cat-001').love, 1);
        assert.ok(restored.achievements['yarn-apprentice']);
        assert.equal(restored.lastTest.catId, 'cat-001');
        assert.equal(restored.lastTest.matchScore, 98);
    });

    it('keeps working in memory when localStorage throws', () => {
        const unavailable = {
            getItem() { throw new Error('blocked'); },
            setItem() { throw new Error('blocked'); }
        };
        assert.doesNotThrow(() => CatPlay.init(unavailable));
        assert.equal(CatPlay.addFish(1), 4);
        assert.equal(CatPlay.spendFish(), true);
        assert.equal(CatPlay.addStamp('cat-001', 'love'), 1);
    });

    it('ignores unknown sticker ids', () => {
        CatPlay.init(createStorage());
        assert.equal(CatPlay.addStamp('cat-001', 'unknown'), 0);
        assert.deepEqual(CatPlay.getStampCounts('cat-001'), {});
    });

    it('persists local interactions, bonus EXP and collected cats', () => {
        const storage = createStorage();
        CatPlay.init(storage);
        const result = CatPlay.recordInteraction('cat-001', 5);
        assert.equal(result.interactions, 1);
        assert.equal(result.bonusExp, 5);
        assert.deepEqual(CatPlay.getCollectedIds(), ['cat-001']);

        CatPlay.init(storage);
        assert.equal(CatPlay.getInteractionCount('cat-001'), 1);
        assert.equal(CatPlay.getBonusExp('cat-001'), 5);
        assert.equal(CatPlay.getCollectedCount(), 1);
    });

    it('records one PK vote per matchup and adds exactly five EXP', () => {
        const storage = createStorage();
        CatPlay.init(storage);
        const vote = CatPlay.castPkVote('match-1', 'cat-002');
        assert.equal(vote.catId, 'cat-002');
        assert.equal(vote.tally, 1);
        assert.equal(CatPlay.getInteractionCount('cat-002'), 1);
        assert.equal(CatPlay.getBonusExp('cat-002'), 5);
        assert.equal(CatPlay.castPkVote('match-1', 'cat-002'), null);
        assert.equal(CatPlay.getPkTally('cat-002'), 1);
    });

    it('recovers new interaction fields from corrupted or partial storage', () => {
        CatPlay.init(createStorage({ catPlayStateV1: '{bad-json' }));
        assert.equal(CatPlay.getInteractionCount('cat-001'), 0);
        assert.deepEqual(CatPlay.getCollectedIds(), []);
        assert.equal(CatPlay.castPkVote('match-2', 'cat-003').interaction.interactions, 1);
    });
});

describe('soul cat matching', () => {
    const cats = [
        { id: 'gentle', name: '奶茶', traits: ['粘人', '安静'] },
        { id: 'active', name: '黑豆', traits: ['活泼', '好奇'] }
    ];

    it('scores keyword overlap and picks the highest match', () => {
        const result = CatPlay.findSoulCat(cats, ['clingy', 'sleepy', 'shy'], () => 0);
        assert.equal(result.cat.id, 'gentle');
        assert.equal(result.score, 4);
        assert.equal(CatPlay.getMatchPercent(result.score), 98);
    });

    it('randomizes among tied cats', () => {
        const tied = [cats[0], { id: 'other', name: '小白', traits: ['粘人', '安静'] }];
        assert.equal(CatPlay.findSoulCat(tied, ['clingy', 'sleepy', 'shy'], () => 0).cat.id, 'gentle');
        assert.equal(CatPlay.findSoulCat(tied, ['clingy', 'sleepy', 'shy'], () => 0.99).cat.id, 'other');
    });
});

describe('radar and achievements', () => {
    it('keeps all five radar dimensions within 0–100 and renders labels', () => {
        const cat = {
            name: '咪咪',
            traits: ['粘人', '活泼', '贪吃'],
            likes: 20,
            favorites: 3,
            exp: 320,
            favorite: '小鱼干'
        };
        const radar = CatPlay.calculateRadar(cat);
        assert.equal(radar.length, 5);
        assert.ok(radar.every(item => item.value >= 0 && item.value <= 100));
        const svg = CatPlay.renderRadarSVG(cat);
        assert.match(svg, /radar-shape/);
        assert.match(svg, /rgba\(255, 107, 129, 0.25\)/);
        radar.forEach(item => assert.ok(svg.includes(item.label)));
    });

    it('unlocks all four achievements at their thresholds', () => {
        const storage = createStorage({ yarnScore: '15' });
        CatPlay.init(storage);
        for (let index = 0; index < 5; index += 1) CatPlay.recordFeed('cat-001', 10);
        const cats = [
            { id: 'a', traits: ['粘人', '安静'] },
            { id: 'b', traits: ['活泼', '好奇'] }
        ];
        const unlocked = CatPlay.checkAchievements({ cats, favorites: ['a', 'b'], yarnScore: 15 });
        assert.deepEqual(unlocked.map(item => item.id).sort(), [
            'cat-lover',
            'gold-feeder',
            'yarn-apprentice',
            'yarn-master'
        ]);
    });

    it('adds local bonus EXP to the existing growth formula', () => {
        const context = vm.createContext({});
        vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'growth.js'), 'utf8'), context);
        const exp = vm.runInContext("calculateGrowth({ likes: 2, favorites: 1, shares: 1, views: 3, gameInteractions: 1, localBonusExp: 10 })", context);
        assert.equal(exp, 10 + 10 + 15 + 3 + 8 + 10);
    });
});
