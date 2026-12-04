(function (global) {
    'use strict';

    const STORAGE_KEY = 'catPlayStateV1';
    const STAMPS = [
        { id: 'love', emoji: '💕', label: '想吸一口' },
        { id: 'good', emoji: '🐾', label: '乖巧认证' },
        { id: 'fish', emoji: '🐟', label: '小鱼干拿好' },
        { id: 'sleepy', emoji: '💤', label: '睡觉萌神' },
        { id: 'beauty', emoji: '✨', label: '颜值暴击' }
    ];
    const ACHIEVEMENTS = [
        { id: 'yarn-apprentice', emoji: '🧶', name: '毛线球学徒', description: '抓到毛线球 ≥ 5 次', target: 5 },
        { id: 'yarn-master', emoji: '👑', name: '毛线球大师', description: '抓到毛线球 ≥ 15 次', target: 15 },
        { id: 'cat-lover', emoji: '💕', name: '博爱吸猫官', description: '收藏猫咪覆盖 ≥ 3 种性格标签', target: 3 },
        { id: 'gold-feeder', emoji: '🐟', name: '金牌投喂员', description: '累计投喂小鱼干 ≥ 5 次', target: 5 }
    ];

    let state = createDefaultState();
    let storage = null;
    let achievementQueue = [];
    let activeAchievementTimer = null;

    function getVisibleCatList() {
        return typeof global.getVisibleCats === 'function' ? global.getVisibleCats() : (getVisibleCatList());
    }

    function createDefaultState() {
        return {
            version: 1,
            fishCount: 3,
            extraExp: {},
            interactions: {},
            pkVotes: {},
            pkTally: {},
            collected: [],
            feedCount: 0,
            stickers: {},
            achievements: {},
            lastTest: null
        };
    }

    function asRecord(value) {
        return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    }

    function safeCount(value) {
        const number = Number(value);
        return Number.isFinite(number) && number >= 0 ? Math.floor(number) : 0;
    }

    function normalizeState(raw) {
        const source = asRecord(raw);
        const extraExp = {};
        Object.entries(asRecord(source.extraExp)).forEach(([catId, value]) => {
            if (catId) extraExp[catId] = safeCount(value);
        });

        const interactions = {};
        Object.entries(asRecord(source.interactions)).forEach(([catId, value]) => {
            if (catId) interactions[catId] = safeCount(value);
        });

        const pkVotes = {};
        Object.entries(asRecord(source.pkVotes)).forEach(([matchId, catId]) => {
            if (matchId && typeof catId === 'string') pkVotes[matchId] = catId;
        });

        const pkTally = {};
        Object.entries(asRecord(source.pkTally)).forEach(([catId, value]) => {
            if (catId) pkTally[catId] = safeCount(value);
        });

        const collected = Array.from(new Set(
            (Array.isArray(source.collected) ? source.collected : [])
                .filter(catId => typeof catId === 'string' && catId)
        ));

        const stickers = {};
        Object.entries(asRecord(source.stickers)).forEach(([catId, values]) => {
            if (!catId) return;
            stickers[catId] = {};
            Object.entries(asRecord(values)).forEach(([stampId, value]) => {
                stickers[catId][stampId] = safeCount(value);
            });
        });

        const achievements = {};
        Object.entries(asRecord(source.achievements)).forEach(([id, value]) => {
            if (value) achievements[id] = asRecord(value);
        });

        let lastTest = null;
        if (source.lastTest && typeof source.lastTest.catId === 'string') {
            lastTest = {
                catId: source.lastTest.catId,
                answers: Array.isArray(source.lastTest.answers) ? source.lastTest.answers.map(String) : [],
                matchScore: Math.min(100, Math.max(0, safeCount(source.lastTest.matchScore))),
                testedAt: typeof source.lastTest.testedAt === 'string' ? source.lastTest.testedAt : ''
            };
        }

        return {
            version: 1,
            fishCount: safeCount(source.fishCount ?? 3),
            extraExp,
            interactions,
            pkVotes,
            pkTally,
            collected,
            feedCount: safeCount(source.feedCount),
            stickers,
            achievements,
            lastTest
        };
    }

    function resolveStorage(candidate) {
        if (candidate !== undefined) return candidate;
        try {
            return global.localStorage || null;
        } catch (error) {
            return null;
        }
    }

    function loadState(candidate) {
        storage = resolveStorage(candidate);
        if (!storage) return createDefaultState();
        try {
            const saved = storage.getItem(STORAGE_KEY);
            return saved ? normalizeState(JSON.parse(saved)) : createDefaultState();
        } catch (error) {
            return createDefaultState();
        }
    }

    function persist() {
        if (!storage) return false;
        try {
            storage.setItem(STORAGE_KEY, JSON.stringify(state));
            return true;
        } catch (error) {
            return false;
        }
    }

    function init(candidate) {
        state = loadState(candidate);
        return state;
    }

    function getState() {
        return state;
    }

    function getBonusExp(catId) {
        return safeCount(state.extraExp[catId]);
    }

    function getInteractionCount(catId) {
        return safeCount(state.interactions[catId]);
    }

    function getCollectedIds() {
        return state.collected.slice();
    }

    function getCollectedCount() {
        return state.collected.length;
    }

    function markCollected(catId) {
        if (!catId || state.collected.includes(catId)) return false;
        state.collected.push(catId);
        persist();
        return true;
    }

    function recordInteraction(catId, exp) {
        if (!catId) return null;
        state.interactions[catId] = getInteractionCount(catId) + 1;
        state.extraExp[catId] = getBonusExp(catId) + Math.max(0, safeCount(exp));
        markCollected(catId);
        persist();
        return {
            interactions: getInteractionCount(catId),
            bonusExp: getBonusExp(catId),
            collectedCount: getCollectedCount()
        };
    }

    function getPkVote(matchId) {
        return state.pkVotes[matchId] || null;
    }

    function getPkTally(catId) {
        return safeCount(state.pkTally[catId]);
    }

    function castPkVote(matchId, catId) {
        if (!matchId || !catId || state.pkVotes[matchId]) return null;
        state.pkVotes[matchId] = catId;
        state.pkTally[catId] = getPkTally(catId) + 1;
        const interaction = recordInteraction(catId, 5);
        return {
            matchId,
            catId,
            tally: getPkTally(catId),
            interaction
        };
    }

    function addFish(amount) {
        state.fishCount += Math.max(0, safeCount(amount));
        persist();
        updateFishWallet();
        return state.fishCount;
    }

    function spendFish() {
        if (state.fishCount < 1) return false;
        state.fishCount -= 1;
        persist();
        updateFishWallet();
        return true;
    }

    function recordFeed(catId, exp) {
        state.feedCount += 1;
        state.extraExp[catId] = getBonusExp(catId) + Math.max(0, safeCount(exp));
        persist();
        return state.feedCount;
    }

    function getStampCounts(catId) {
        return asRecord(state.stickers[catId]);
    }

    function addStamp(catId, stampId) {
        if (!STAMPS.some(stamp => stamp.id === stampId)) return 0;
        const counts = getStampCounts(catId);
        counts[stampId] = safeCount(counts[stampId]) + 1;
        state.stickers[catId] = counts;
        persist();
        return counts[stampId];
    }

    function getYarnScore(candidate) {
        if (typeof candidate === 'number') return safeCount(candidate);
        if (!storage) return 0;
        try {
            return safeCount(storage.getItem('yarnScore'));
        } catch (error) {
            return 0;
        }
    }

    function getFavoriteTraitCount(cats, favorites) {
        const catList = Array.isArray(cats) ? cats : (getVisibleCatList());
        const favoriteIds = Array.isArray(favorites) ? favorites : (global.userFavorites || []);
        const traits = new Set();
        catList.forEach(cat => {
            if (!favoriteIds.includes(cat.id)) return;
            (Array.isArray(cat.traits) ? cat.traits : []).forEach(trait => traits.add(String(trait)));
        });
        return traits.size;
    }

    function getAchievementProgress(id, context) {
        const options = context || {};
        if (id === 'yarn-apprentice' || id === 'yarn-master') return getYarnScore(options.yarnScore);
        if (id === 'cat-lover') return getFavoriteTraitCount(options.cats, options.favorites);
        if (id === 'gold-feeder') return state.feedCount;
        return 0;
    }

    function checkAchievements(context) {
        const newlyUnlocked = [];
        ACHIEVEMENTS.forEach(achievement => {
            if (state.achievements[achievement.id]) return;
            if (getAchievementProgress(achievement.id, context) < achievement.target) return;
            state.achievements[achievement.id] = { unlockedAt: new Date().toISOString() };
            newlyUnlocked.push(achievement);
        });
        if (newlyUnlocked.length) {
            persist();
            if (typeof document !== 'undefined') {
                renderAchievements();
                newlyUnlocked.forEach(achievement => achievementQueue.push(achievement));
                showNextAchievement();
            }
        }
        return newlyUnlocked;
    }

    function escapeText(value) {
        return String(value ?? '').replace(/[&<>"']/g, character => ({
            '&': '&amp;',
            '<': '&lt;',
            '>': '&gt;',
            '"': '&quot;',
            "'": '&#039;'
        })[character]);
    }

    function updateFishWallet() {
        if (typeof document === 'undefined') return;
        const count = document.getElementById('fishCount');
        const wallet = document.getElementById('fishWallet');
        if (count) count.textContent = String(state.fishCount);
        if (wallet) wallet.classList.toggle('is-empty', state.fishCount === 0);
    }

    function createFeedParticles(position) {
        if (typeof document === 'undefined') return;
        const container = document.getElementById('easterEggParticles');
        if (!container) return;
        const x = Number(position && position.x) || window.innerWidth / 2;
        const y = Number(position && position.y) || window.innerHeight / 2;
        const symbols = ['💗', '🐾', '✨', '💖', '🐟'];
        const total = 5 + Math.floor(Math.random() * 4);

        for (let index = 0; index < total; index += 1) {
            const particle = document.createElement('div');
            particle.className = 'particle feed-particle';
            particle.textContent = symbols[Math.floor(Math.random() * symbols.length)];
            particle.style.left = x + 'px';
            particle.style.top = y + 'px';
            particle.style.setProperty('--feed-x', (Math.random() * 120 - 60) + 'px');
            particle.style.setProperty('--feed-y', (-70 - Math.random() * 90) + 'px');
            particle.style.animationDelay = (index * 0.035) + 's';
            container.appendChild(particle);
            setTimeout(() => particle.remove(), 1200);
        }
    }

    function feedCat(cat, position) {
        if (!cat || !cat.id) return false;
        if (!spendFish()) {
            if (typeof showToast === 'function') showToast('小鱼干用完啦，去右下角抓毛线球吧~', 'info');
            return false;
        }

        const oldLevel = cat.growthLevel || cat.level || 1;
        recordFeed(cat.id, 10);
        cat.localBonusExp = getBonusExp(cat.id);
        if (typeof updateCatGrowth === 'function') updateCatGrowth(cat);
        if (typeof saveGrowthData === 'function') saveGrowthData();
        if (typeof syncGlobalState === 'function') syncGlobalState();

        createFeedParticles(position);
        if (typeof refreshCatCard === 'function') refreshCatCard(cat);
        if (typeof renderDashboard === 'function') renderDashboard();
        if (typeof renderRanking === 'function') renderRanking();
        if (typeof renderAdminTable === 'function') renderAdminTable();
        if (typeof updateFooterStats === 'function') updateFooterStats();

        const newLevel = cat.growthLevel || cat.level || 1;
        if (newLevel > oldLevel && typeof triggerLevelUpAnimation === 'function') {
            triggerLevelUpAnimation(cat, oldLevel, newLevel);
        } else if (typeof showToast === 'function') {
            showToast(cat.name + ' 吃到了小鱼干，获得 +10 EXP！', 'success');
        }
        checkAchievements({ yarnScore: getYarnScore() });
        return true;
    }

    function applyBonuses() {
        const cats = getVisibleCatList();
        cats.forEach(cat => {
            cat.localBonusExp = getBonusExp(cat.id);
            cat.localInteractions = getInteractionCount(cat.id);
            if (typeof updateCatGrowth === 'function') updateCatGrowth(cat);
        });
        if (typeof saveGrowthData === 'function') saveGrowthData();
        if (typeof syncGlobalState === 'function') syncGlobalState();
        checkAchievements({ cats, favorites: global.userFavorites, yarnScore: getYarnScore() });
    }

    function onYarnCaught(score) {
        addFish(1);
        checkAchievements({ yarnScore: score });
        if (typeof updateFooterStats === 'function') updateFooterStats();
    }

    function renderAchievements() {
        if (typeof document === 'undefined') return;
        const container = document.getElementById('achievementBadges');
        if (!container) return;
        const context = { cats: getVisibleCatList(), favorites: global.userFavorites, yarnScore: getYarnScore() };
        container.innerHTML = ACHIEVEMENTS.map(achievement => {
            const unlocked = !!state.achievements[achievement.id];
            const progress = Math.min(achievement.target, getAchievementProgress(achievement.id, context));
            const status = unlocked ? '已解锁' : '进度 ' + progress + '/' + achievement.target;
            return '<div class="achievement-badge ' + (unlocked ? 'unlocked' : 'locked') + '"' +
                ' aria-label="' + escapeText(achievement.name + '，' + status) + '">' +
                '<span class="achievement-emoji" aria-hidden="true">' + achievement.emoji + '</span>' +
                '<span class="achievement-copy"><strong>' + escapeText(achievement.name) + '</strong>' +
                '<small>' + escapeText(unlocked ? '已解锁 · ' + achievement.description : achievement.description) + '</small></span>' +
                '<span class="achievement-lock" aria-hidden="true">' + (unlocked ? '✓' : '🔒') + '</span>' +
                '</div>';
        }).join('');
    }

    function showNextAchievement() {
        if (typeof document === 'undefined' || activeAchievementTimer || achievementQueue.length === 0) return;
        const achievement = achievementQueue.shift();
        let popup = document.getElementById('achievementPopup');
        if (!popup) {
            popup = document.createElement('div');
            popup.id = 'achievementPopup';
            popup.className = 'achievement-popup';
            popup.setAttribute('role', 'status');
            popup.setAttribute('aria-live', 'polite');
            document.body.appendChild(popup);
        }
        const peekEmoji = ['🐱', '😸', '😻', '🐈', '🐾'][Math.floor(Math.random() * 5)];
        popup.innerHTML = '<div class="achievement-popup-card">' +
            '<button type="button" class="achievement-popup-close" aria-label="关闭成就提示">×</button>' +
            '<div class="achievement-peek" aria-hidden="true">' + peekEmoji + '</div>' +
            '<span class="achievement-popup-kicker">🎉 新成就解锁</span>' +
            '<h3>' + escapeText(achievement.emoji + ' ' + achievement.name) + '</h3>' +
            '<p>' + escapeText(achievement.description) + '</p>' +
            '</div>';
        popup.classList.add('show');
        popup.querySelector('.achievement-popup-close').addEventListener('click', closeAchievementPopup);

        activeAchievementTimer = setTimeout(closeAchievementPopup, 3600);
    }

    function closeAchievementPopup() {
        const popup = document.getElementById('achievementPopup');
        if (popup) popup.classList.remove('show');
        clearTimeout(activeAchievementTimer);
        activeAchievementTimer = setTimeout(() => {
            activeAchievementTimer = null;
            showNextAchievement();
        }, 350);
    }

    const SOUL_QUESTIONS = [
        {
            id: 'interaction',
            title: '你最偏爱的互动方式？',
            options: [
                { id: 'clingy', label: '粘人贴贴', emoji: '🫂', keywords: ['粘人', '撒娇', '温柔', '贴心'], comment: '它的贴贴雷达全天在线，最适合把温柔留给你。' },
                { id: 'quiet', label: '安静陪伴', emoji: '🌙', keywords: ['安静', '温顺', '爱睡觉', '治愈'], comment: '它不吵不闹，却总能在你身边安静地发光。' },
                { id: 'playful', label: '活泼玩耍', emoji: '🎾', keywords: ['活泼', '精力充沛', '开心果', '冒险'], comment: '它的快乐会传染，和你在一起永远有新玩法。' }
            ]
        },
        {
            id: 'rhythm',
            title: '你们最合拍的日常节奏？',
            options: [
                { id: 'sleepy', label: '爱睡觉', emoji: '💤', keywords: ['爱睡觉', '安静', '慢悠悠', '温顺'], comment: '一起晒太阳、打盹儿，就是它想象中最完美的日子。' },
                { id: 'energetic', label: '精力充沛', emoji: '⚡', keywords: ['活泼', '精力充沛', '永动', '精力'], comment: '它的小宇宙能量满满，随时准备陪你出发。' },
                { id: 'curious', label: '好奇探索', emoji: '🔭', keywords: ['好奇', '聪明', '冒险', '灵性'], comment: '世界对它来说是大玩具，和你一起发现惊喜最有趣。' }
            ]
        },
        {
            id: 'contrast',
            title: '哪种反差萌最戳你？',
            options: [
                { id: 'foodie', label: '贪吃干饭', emoji: '🐟', keywords: ['贪吃', '小吃货', '精明', '快乐'], comment: '干饭时认真得像在修行，吃饱后又变成你的小棉花糖。' },
                { id: 'shy', label: '有点小胆小', emoji: '🫣', keywords: ['胆小', '温柔', '安静', '粘人'], comment: '它小心翼翼靠近的样子，反而让人想把所有偏爱都给它。' },
                { id: 'aloof', label: '傲娇高冷', emoji: '👑', keywords: ['高冷', '贵族', '优雅', '独立'], comment: '表面爱答不理，其实偷偷把你放进了心里最重要的位置。' }
            ]
        }
    ];

    function scoreCat(cat, answers) {
        const selected = Array.isArray(answers) ? answers : [];
        const traits = Array.isArray(cat && cat.traits) ? cat.traits.map(String) : [];
        let score = 0;
        SOUL_QUESTIONS.forEach((question, questionIndex) => {
            const option = question.options.find(item => item.id === selected[questionIndex]);
            if (!option) return;
            option.keywords.forEach(keyword => {
                if (traits.some(trait => trait.includes(keyword) || keyword.includes(trait))) score += 1;
            });
        });
        return score;
    }

    function findSoulCat(cats, answers, random) {
        const list = Array.isArray(cats) ? cats : [];
        if (list.length === 0) return null;
        const rng = typeof random === 'function' ? random : Math.random;
        let bestScore = -1;
        let matches = [];
        list.forEach(cat => {
            const score = scoreCat(cat, answers);
            if (score > bestScore) {
                bestScore = score;
                matches = [cat];
            } else if (score === bestScore) {
                matches.push(cat);
            }
        });
        return { cat: matches[Math.floor(rng() * matches.length)], score: bestScore };
    }

    function getMatchPercent(score) {
        return Math.min(98, 62 + Math.max(0, safeCount(score)) * 12);
    }

    function getSoulComment(cat, answers) {
        const traits = Array.isArray(cat.traits) ? cat.traits.map(String) : [];
        for (let index = 0; index < SOUL_QUESTIONS.length; index += 1) {
            const question = SOUL_QUESTIONS[index];
            const option = question.options.find(item => item.id === answers[index]);
            if (option && option.keywords.some(keyword => traits.some(trait => trait.includes(keyword)))) {
                return option.comment;
            }
        }
        return '你们的气质悄悄对上了，它也许就是今天与你最有缘分的那只猫。';
    }

    function calculateRadar(cat) {
        const traits = Array.isArray(cat && cat.traits) ? cat.traits.map(String) : [];
        const likes = safeCount(cat && cat.likes);
        const favorites = safeCount(cat && cat.favorites);
        const exp = safeCount(cat && cat.exp);
        const favorite = String(cat && cat.favorite || '');
        const has = keywords => keywords.some(keyword => traits.some(trait => trait.includes(keyword)));
        const shared = Math.min(16, Math.round(likes / 8 + favorites * 2 + exp / 90));
        const clamp = value => Math.max(0, Math.min(100, Math.round(value)));

        return [
            { label: '粘人度', value: clamp(24 + (has(['粘人', '撒娇', '贴心', '温柔']) ? 34 : 0) + (has(['安静']) ? 10 : 0) + shared) },
            { label: '活力值', value: clamp(22 + (has(['活泼', '精力充沛', '精力', '永动']) ? 38 : 0) + (has(['爱睡觉']) ? 8 : 0) + shared) },
            { label: '好奇心', value: clamp(20 + (has(['好奇', '聪明', '冒险', '灵性']) ? 40 : 0) + (has(['活泼']) ? 12 : 0) + shared) },
            { label: '贪吃度', value: clamp(18 + (has(['贪吃', '小吃货', '精明']) ? 36 : 0) + (/鱼|干|罐|零食|冻干/.test(favorite) ? 18 : 0) + shared) },
            { label: '人气值', value: clamp(12 + likes * 1.7 + favorites * 4 + exp * 0.08) }
        ];
    }

    function renderRadarSVG(cat) {
        const dimensions = calculateRadar(cat);
        const centerX = 170;
        const centerY = 142;
        const radius = 88;
        const pointAt = (index, distance) => {
            const angle = (-90 + index * 72) * Math.PI / 180;
            return [centerX + Math.cos(angle) * distance, centerY + Math.sin(angle) * distance];
        };
        const points = dimensions.map((dimension, index) => pointAt(index, radius * dimension.value / 100));
        const polygon = points.map(point => point.map(value => value.toFixed(1)).join(',')).join(' ');
        const grid = [0.25, 0.5, 0.75, 1].map(scale => {
            return dimensions.map((dimension, index) => pointAt(index, radius * scale).map(value => value.toFixed(1)).join(',')).join(' ');
        }).join(' ');
        const axes = dimensions.map((dimension, index) => {
            const end = pointAt(index, radius);
            return '<line x1="' + centerX + '" y1="' + centerY + '" x2="' + end[0].toFixed(1) + '" y2="' + end[1].toFixed(1) + '" class="radar-axis"/>';
        }).join('');
        const labels = dimensions.map((dimension, index) => {
            const label = pointAt(index, 119);
            const anchor = index === 0 ? 'middle' : index === 1 || index === 2 ? 'start' : 'end';
            const valueY = label[1] + (index === 0 ? 17 : 4);
            return '<text x="' + label[0].toFixed(1) + '" y="' + label[1].toFixed(1) + '" text-anchor="' + anchor + '" class="radar-label">' + dimension.label + '</text>' +
                '<text x="' + label[0].toFixed(1) + '" y="' + valueY.toFixed(1) + '" text-anchor="' + anchor + '" class="radar-value">' + dimension.value + '</text>';
        }).join('');
        const dots = points.map(point => '<circle cx="' + point[0].toFixed(1) + '" cy="' + point[1].toFixed(1) + '" r="3.5" class="radar-dot"/>').join('');

        return '<svg class="radar-chart" viewBox="0 0 340 300" role="img" aria-label="' + escapeText(cat.name) + '的五维萌力雷达图">' +
            '<polygon points="' + grid + '" class="radar-grid"/>' + axes +
            '<polygon points="' + polygon + '" class="radar-shape" fill="rgba(255, 107, 129, 0.25)" stroke="#FF6B81"/>' + dots + labels +
            '</svg>';
    }

    function renderStampSection(cat) {
        const counts = getStampCounts(cat.id);
        return '<div class="modal-section stamp-section">' +
            '<h3 class="modal-section-title">🐾 云吸猫印章</h3>' +
            '<p class="stamp-hint">免打字，盖一枚今天的小偏爱。</p>' +
            '<div class="stamp-buttons" id="stampButtons">' +
            STAMPS.map(stamp => '<button type="button" class="stamp-btn" data-stamp-id="' + stamp.id + '">' +
                '<span>' + stamp.emoji + ' ' + escapeText(stamp.label) + '</span>' +
                '<span class="stamp-count">' + safeCount(counts[stamp.id]) + '</span>' +
                '</button>').join('') +
            '</div></div>';
    }

    function bindStampEvents(cat) {
        const container = document.getElementById('stampButtons');
        if (!container) return;
        container.querySelectorAll('.stamp-btn').forEach(button => {
            button.addEventListener('click', () => {
                const stamp = STAMPS.find(item => item.id === button.dataset.stampId);
                if (!stamp) return;
                const count = addStamp(cat.id, stamp.id);
                button.querySelector('.stamp-count').textContent = String(count);
                button.classList.remove('stamp-pop');
                void button.offsetWidth;
                button.classList.add('stamp-pop');
                if (typeof showToast === 'function') {
                    showToast('🐾 你给「' + cat.name + '」盖了一个“' + stamp.label + '”印章！', 'success');
                }
            });
        });
    }

    function refreshDetailInsights(cat) {
        if (typeof document === 'undefined' || !cat) return;
        const radar = document.getElementById('catRadar');
        const stamps = document.getElementById('catStamps');
        if (radar) radar.innerHTML = renderRadarSVG(cat);
        if (stamps) stamps.innerHTML = renderStampSection(cat);
        if (stamps) bindStampEvents(cat);
    }

    let soulMode = 'random';
    let quizAnswers = [];
    let quizIndex = 0;

    function openSoulModal(mode) {
        if (typeof document === 'undefined') return;
        soulMode = mode === 'quiz' ? 'quiz' : 'random';
        quizAnswers = [];
        quizIndex = 0;
        renderSoulModal();
        const overlay = document.getElementById('soulCatModal');
        if (overlay) overlay.classList.add('active');
        document.body.style.overflow = 'hidden';
    }

    function closeSoulModal() {
        const overlay = document.getElementById('soulCatModal');
        if (overlay) overlay.classList.remove('active');
        if (!document.getElementById('modalOverlay')?.classList.contains('active')) {
            document.body.style.overflow = '';
        }
    }

    function renderSoulModal() {
        const body = document.getElementById('soulModalBody');
        if (!body) return;
        body.innerHTML = '<div class="soul-header">' +
            '<span class="soul-kicker">✨ 今日灵魂猫猫</span>' +
            '<h2 id="soulModalTitle">谁来和你共享今天？</h2>' +
            '<p>抽一张幸运卡，或回答 3 个问题找到性格最合的猫猫。</p>' +
            '</div>' +
            '<div class="soul-tabs" role="tablist" aria-label="灵魂猫猫模式">' +
            '<button type="button" role="tab" data-soul-mode="random" class="soul-tab ' + (soulMode === 'random' ? 'active' : '') + '" aria-selected="' + (soulMode === 'random') + '">🎲 直接随机抽卡</button>' +
            '<button type="button" role="tab" data-soul-mode="quiz" class="soul-tab ' + (soulMode === 'quiz' ? 'active' : '') + '" aria-selected="' + (soulMode === 'quiz') + '">🔮 测测我的灵魂猫猫 <small>3 题</small></button>' +
            '</div><div id="soulContent" class="soul-content"></div>';

        body.querySelectorAll('.soul-tab').forEach(button => {
            button.addEventListener('click', () => {
                const nextMode = button.dataset.soulMode;
                if (nextMode === soulMode) return;
                soulMode = nextMode;
                quizAnswers = [];
                quizIndex = 0;
                renderSoulModal();
            });
        });

        if (soulMode === 'random') {
            renderRandomSoulCat();
        } else if (state.lastTest) {
            renderQuizIntro();
        } else {
            renderQuizQuestion();
        }
    }

    function renderRandomSoulCat() {
        const content = document.getElementById('soulContent');
        const cats = getVisibleCatList();
        if (!content) return;
        if (cats.length === 0) {
            content.innerHTML = '<div class="soul-empty">猫咪们还在赶来的路上，请稍后再试～</div>';
            return;
        }
        const cat = cats[Math.floor(Math.random() * cats.length)];
        content.innerHTML = renderSoulResult(cat, null, '今天的随机缘分已经落在这只猫猫身上，去认识一下它吧。', false);
        bindSoulResult(cat);
    }

    function renderSoulResult(cat, matchPercent, comment, isQuiz) {
        const levelInfo = typeof getGrowthLevel === 'function' ? getGrowthLevel(cat.exp || 0) : { level: cat.growthLevel || 1, title: cat.growthTitle || cat.title || '新手萌猫', emoji: cat.growthEmoji || '🐾' };
        const tags = (Array.isArray(cat.traits) ? cat.traits : []).map(trait => '<span class="modal-tag">' + escapeText(trait) + '</span>').join('');
        const favorited = typeof isFavorited === 'function' && isFavorited(cat.id);
        return '<article class="soul-result-card">' +
            '<div class="soul-result-image-wrap">' +
            '<img class="soul-result-image" src="' + escapeText(cat.img) + '" alt="' + escapeText(cat.name) + '" data-fallback-src="' + escapeText('https://placehold.co/600x360/FFE8E8/FF9B9B?text=' + encodeURIComponent(cat.name || 'Cat')) + '">' +
            '<span class="soul-match-badge">' + (isQuiz ? '💘 ' + matchPercent + '% 契合' : '🎲 今日幸运推荐') + '</span>' +
            '</div>' +
            '<div class="soul-result-body">' +
            '<div class="soul-result-heading"><h3>' + escapeText(cat.name) + '</h3><span class="level-badge">' + levelInfo.emoji + ' Lv.' + levelInfo.level + ' ' + escapeText(levelInfo.title) + '</span></div>' +
            '<p class="soul-result-breed">' + escapeText(cat.breed) + ' · ' + escapeText(cat.ageLabel || (cat.age === 0 ? '神秘' : cat.age + '岁')) + '</p>' +
            '<div class="modal-tags soul-result-tags">' + tags + '</div>' +
            '<p class="soul-comment">“' + escapeText(comment) + '”</p>' +
            '<div class="soul-result-actions">' +
            '<button type="button" class="soul-action primary" id="soulFavoriteBtn"><span>' + (favorited ? '❤️' : '🤍') + '</span> ' + (favorited ? '已收藏' : '收藏它') + '</button>' +
            '<button type="button" class="soul-action" id="soulRetryBtn">🔄 ' + (isQuiz ? '重新测试' : '再抽一次') + '</button>' +
            '<button type="button" class="soul-action" id="soulGalleryBtn">👀 去图鉴看看</button>' +
            '</div></div></article>';
    }

    function bindSoulResult(cat) {
        const favoriteButton = document.getElementById('soulFavoriteBtn');
        if (favoriteButton) {
            favoriteButton.addEventListener('click', async () => {
                if (typeof toggleFavorite !== 'function') return;
                await toggleFavorite(cat.id, favoriteButton, null);
                const favorited = typeof isFavorited === 'function' && isFavorited(cat.id);
                favoriteButton.classList.toggle('favorited', favorited);
                favoriteButton.innerHTML = '<span>' + (favorited ? '❤️' : '🤍') + '</span> ' + (favorited ? '已收藏' : '收藏它');
                if (typeof checkAchievements === 'function') checkAchievements({ cats: getVisibleCatList(), favorites: global.userFavorites });
            });
        }
        const retryButton = document.getElementById('soulRetryBtn');
        if (retryButton) {
            retryButton.addEventListener('click', () => {
                if (soulMode === 'random') {
                    renderRandomSoulCat();
                } else {
                    quizAnswers = [];
                    quizIndex = 0;
                    renderQuizQuestion();
                }
            });
        }
        const galleryButton = document.getElementById('soulGalleryBtn');
        if (galleryButton) galleryButton.addEventListener('click', () => revealCatCard(cat.id));
    }

    function revealCatCard(catId) {
        closeSoulModal();
        if (typeof currentFilter !== 'undefined') currentFilter = 'all';
        if (typeof currentSearch !== 'undefined') currentSearch = '';
        if (typeof currentSort !== 'undefined') currentSort = 'default';
        const searchInput = document.getElementById('searchInput');
        const clearButton = document.getElementById('clearSearch');
        const sortSelect = document.getElementById('sortSelect');
        if (searchInput) searchInput.value = '';
        if (clearButton) clearButton.style.display = 'none';
        if (sortSelect) sortSelect.value = 'default';
        document.querySelectorAll('.filter-btn').forEach(button => button.classList.toggle('active', button.dataset.filter === 'all'));
        if (typeof renderCats === 'function') renderCats();
        setTimeout(() => {
            const card = document.getElementById('cat-card-' + catId);
            if (!card) return;
            card.scrollIntoView({ behavior: 'smooth', block: 'center' });
            card.classList.add('highlight');
            setTimeout(() => card.classList.remove('highlight'), 3000);
        }, 80);
    }

    function renderQuizIntro() {
        const content = document.getElementById('soulContent');
        const lastCat = (getVisibleCatList()).find(cat => cat.id === state.lastTest?.catId);
        if (!content) return;
        content.innerHTML = '<div class="soul-quiz-intro">' +
            '<div class="soul-quiz-orb" aria-hidden="true">🔮</div>' +
            '<h3>3 个问题，遇见性格最合的猫猫</h3>' +
            '<p>没有标准答案，跟着第一直觉选就好。</p>' +
            (lastCat ? '<div class="last-test-card"><span>上次灵魂猫猫</span><strong>' + escapeText(lastCat.name) + '</strong><small>' + state.lastTest.matchScore + '% 契合</small></div>' : '') +
            '<div class="soul-intro-actions">' +
            '<button type="button" class="soul-action primary" id="startSoulQuizBtn">开始 3 题测试</button>' +
            (lastCat ? '<button type="button" class="soul-action" id="viewLastSoulResultBtn">查看上次结果</button>' : '') +
            '</div></div>';
        document.getElementById('startSoulQuizBtn').addEventListener('click', () => {
            quizAnswers = [];
            quizIndex = 0;
            renderQuizQuestion();
        });
        const viewLastButton = document.getElementById('viewLastSoulResultBtn');
        if (viewLastButton && lastCat) {
            viewLastButton.addEventListener('click', () => {
                content.innerHTML = renderSoulResult(lastCat, state.lastTest.matchScore, getSoulComment(lastCat, state.lastTest.answers), true);
                bindSoulResult(lastCat);
            });
        }
    }

    function renderQuizQuestion() {
        const content = document.getElementById('soulContent');
        if (!content) return;
        if (quizIndex >= SOUL_QUESTIONS.length) {
            finishSoulQuiz();
            return;
        }
        const question = SOUL_QUESTIONS[quizIndex];
        const progress = Math.round((quizIndex / SOUL_QUESTIONS.length) * 100);
        content.innerHTML = '<div class="soul-quiz">' +
            '<div class="soul-quiz-progress"><span>第 ' + (quizIndex + 1) + ' / ' + SOUL_QUESTIONS.length + ' 题</span><strong>' + progress + '%</strong></div>' +
            '<div class="soul-progress-track"><span style="width:' + progress + '%"></span></div>' +
            '<h3>' + escapeText(question.title) + '</h3>' +
            '<div class="soul-options">' +
            question.options.map(option => '<button type="button" class="soul-option" data-option-id="' + option.id + '">' +
                '<span class="soul-option-emoji" aria-hidden="true">' + option.emoji + '</span>' +
                '<span>' + escapeText(option.label) + '</span><span class="soul-option-arrow">→</span>' +
                '</button>').join('') +
            '</div></div>';

        content.querySelectorAll('.soul-option').forEach(button => {
            button.addEventListener('click', () => {
                content.querySelectorAll('.soul-option').forEach(option => option.disabled = true);
                button.classList.add('selected');
                quizAnswers[quizIndex] = button.dataset.optionId;
                quizIndex += 1;
                setTimeout(renderQuizQuestion, 180);
            });
        });
    }

    function finishSoulQuiz() {
        const result = findSoulCat(getVisibleCatList(), quizAnswers);
        const content = document.getElementById('soulContent');
        if (!result || !result.cat || !content) {
            content.innerHTML = '<div class="soul-empty">暂时没有可匹配的猫咪，先随机抽一张吧～</div>';
            return;
        }
        const matchPercent = getMatchPercent(result.score);
        state.lastTest = {
            catId: result.cat.id,
            answers: quizAnswers.slice(),
            matchPercent,
            matchScore: matchPercent,
            testedAt: new Date().toISOString()
        };
        persist();
        content.innerHTML = renderSoulResult(result.cat, matchPercent, getSoulComment(result.cat, quizAnswers), true);
        bindSoulResult(result.cat);
    }

    function setupSoulModal() {
        const overlay = document.getElementById('soulCatModal');
        const closeButton = document.getElementById('soulModalClose');
        if (!overlay) return;
        if (closeButton) closeButton.addEventListener('click', closeSoulModal);
        overlay.addEventListener('click', event => {
            if (event.target === overlay) closeSoulModal();
        });
    }

    global.CatPlay = {
        STORAGE_KEY,
        STAMPS,
        ACHIEVEMENTS,
        SOUL_QUESTIONS,
        init,
        getState,
        createDefaultState,
        normalizeState,
        getBonusExp,
        getInteractionCount,
        getCollectedIds,
        getCollectedCount,
        markCollected,
        recordInteraction,
        getPkVote,
        getPkTally,
        castPkVote,
        addFish,
        spendFish,
        recordFeed,
        getStampCounts,
        addStamp,
        getYarnScore,
        getFavoriteTraitCount,
        getAchievementProgress,
        checkAchievements,
        updateFishWallet,
        feedCat,
        applyBonuses,
        onYarnCaught,
        renderAchievements,
        scoreCat,
        findSoulCat,
        getMatchPercent,
        getSoulComment,
        calculateRadar,
        renderRadarSVG,
        renderStampSection,
        bindStampEvents,
        refreshDetailInsights,
        openSoulModal,
        closeSoulModal,
        setupSoulModal,
        revealCatCard
    };

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = global.CatPlay;
    }
})(typeof window !== 'undefined' ? window : globalThis);
