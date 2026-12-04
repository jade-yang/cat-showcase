/**
 * 分享海报生成模块
 * 使用 Canvas 绘制猫咪专属海报，支持下载 PNG 和复制分享链接
 */

// ===== 海报配置 =====
var POSTER_WIDTH = 600;
var POSTER_HEIGHT = 960;
var POSTER_BG_START = '#FFF5F2';
var POSTER_BG_END = '#FFE8E0';
var POSTER_PRIMARY = '#FF6B81';
var POSTER_ACCENT = '#FFA07A';
var POSTER_TEXT = '#4A4A4A';
var POSTER_TEXT_LIGHT = '#7A7A7A';
var POSTER_WHITE = '#FFFFFF';
var POSTER_CARD_BG = 'rgba(255, 255, 255, 0.88)';
var currentPosterCat = null;
var currentPosterTemplate = 'polaroid';
var posterRenderToken = 0;

var POSTER_THEMES = {
    polaroid: {
        bgStart: '#FFF5F2', bgMid: '#FFF8F5', bgEnd: '#FFE8E0',
        primary: '#FF6B81', accent: '#FFA07A', text: '#4A4A4A', textLight: '#7A7A7A',
        card: 'rgba(255, 255, 255, 0.88)', header: '猫咪图鉴', imageRadius: 10
    },
    magazine: {
        bgStart: '#F6EFE7', bgMid: '#FBF7F1', bgEnd: '#EADFD2',
        primary: '#D95D4F', accent: '#FF9E6D', text: '#28241F', textLight: '#6E6259',
        card: 'rgba(255, 255, 255, 0.74)', header: 'MEOW! 猫咪志', imageRadius: 0
    },
    sticker: {
        bgStart: '#FFF0F0', bgMid: '#FFF5F2', bgEnd: '#FFF3D9',
        primary: '#FF6B81', accent: '#FFA07A', text: '#5A3A44', textLight: '#9A6C78',
        card: 'rgba(255, 255, 255, 0.8)', header: '喵喵手账', imageRadius: 30
    }
};

// ===== 弹窗控制 =====

/**
 * 打开海报预览弹窗
 */
function openPosterModal(cat) {
    if (typeof updateCatGrowth === 'function') {
        updateCatGrowth(cat);
    }

    currentPosterCat = cat;
    var overlay = document.getElementById('posterModalOverlay');
    var loadingEl = document.getElementById('posterLoading');
    var canvas = document.getElementById('posterCanvas');
    var actions = document.getElementById('posterActions');

    overlay.classList.add('active');
    loadingEl.style.display = 'flex';
    canvas.style.display = 'none';
    if (actions) actions.style.display = 'none';
    document.body.style.overflow = 'hidden';
    updatePosterTemplateButtons();

    setTimeout(function () {
        generatePosterCanvas(cat, function (success) {
            if (currentPosterCat !== cat) return;
            loadingEl.style.display = 'none';
            canvas.style.display = 'block';
            if (actions) actions.style.display = 'flex';
        });
    }, 100);
}

function setPosterTemplate(template) {
    if (!POSTER_THEMES[template]) return;
    currentPosterTemplate = template;
    updatePosterTemplateButtons();
    if (!currentPosterCat) return;
    var loadingEl = document.getElementById('posterLoading');
    var canvas = document.getElementById('posterCanvas');
    var actions = document.getElementById('posterActions');
    if (loadingEl) loadingEl.style.display = 'flex';
    if (canvas) canvas.style.display = 'none';
    if (actions) actions.style.display = 'none';
    generatePosterCanvas(currentPosterCat, function () {
        if (loadingEl) loadingEl.style.display = 'none';
        if (canvas) canvas.style.display = 'block';
        if (actions) actions.style.display = 'flex';
    });
}

function updatePosterTemplateButtons() {
    var buttons = document.querySelectorAll('.poster-template-btn');
    buttons.forEach(function (button) {
        var active = button.dataset.template === currentPosterTemplate;
        button.classList.toggle('active', active);
        button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
}

/**
 * 关闭海报预览弹窗
 */
function closePosterModal() {
    var overlay = document.getElementById('posterModalOverlay');
    overlay.classList.remove('active');
    document.body.style.overflow = '';
}

// ===== Canvas 海报绘制 =====

/**
 * 绘制海报主函数
 */
function generatePosterCanvas(cat, callback) {
    var canvas = document.getElementById('posterCanvas');
    var ctx = canvas.getContext('2d');
    var token = ++posterRenderToken;

    canvas.width = POSTER_WIDTH;
    canvas.height = POSTER_HEIGHT;
    drawPosterBackground(ctx);
    drawPosterDecorations(ctx);
    drawPosterHeader(ctx);

    loadAndDrawCatImage(ctx, cat, function () {
        if (token !== posterRenderToken) return;
        drawPosterCatInfo(ctx, cat);
        drawPosterGrowth(ctx, cat);
        drawPosterFooter(ctx, cat);
        if (typeof callback === 'function') callback(true);
    });
}

function getPosterTheme() {
    return POSTER_THEMES[currentPosterTemplate] || POSTER_THEMES.polaroid;
}

/**
 * 绘制海报背景
 */
function drawPosterBackground(ctx) {
    var theme = getPosterTheme();
    var gradient = ctx.createLinearGradient(0, 0, 0, POSTER_HEIGHT);
    gradient.addColorStop(0, theme.bgStart);
    gradient.addColorStop(0.5, theme.bgMid);
    gradient.addColorStop(1, theme.bgEnd);
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, POSTER_WIDTH, POSTER_HEIGHT);

    if (currentPosterTemplate === 'magazine') {
        ctx.save();
        ctx.globalAlpha = 0.12;
        ctx.fillStyle = theme.primary;
        ctx.fillRect(34, 0, 2, POSTER_HEIGHT);
        ctx.fillRect(POSTER_WIDTH - 36, 0, 2, POSTER_HEIGHT);
        ctx.restore();
    }
}

/**
 * 绘制装饰元素（猫爪、耳朵轮廓）
 */
function drawPosterDecorations(ctx) {
    var theme = getPosterTheme();
    ctx.save();
    ctx.globalAlpha = 0.13;
    ctx.fillStyle = theme.primary;

    if (currentPosterTemplate === 'magazine') {
        ctx.font = 'bold 82px Georgia, serif';
        ctx.translate(28, 610);
        ctx.rotate(-Math.PI / 2);
        ctx.fillText('THE CAT COLLECTION', 0, 0);
    } else if (currentPosterTemplate === 'sticker') {
        var stickers = [
            { x: 42, y: 118, text: '🎀', size: 34, r: -0.2 },
            { x: 530, y: 150, text: '✨', size: 38, r: 0.18 },
            { x: 55, y: 610, text: '💗', size: 34, r: -0.16 },
            { x: 520, y: ' + 650 + ', text: '🐾', size: 36, r: 0.22 }
        ];
        stickers.forEach(function (item) {
            ctx.save();
            ctx.translate(item.x, item.y);
            ctx.rotate(item.r);
            ctx.font = item.size + 'px serif';
            ctx.fillText(item.text, -item.size / 2, item.size / 2);
            ctx.restore();
        });
    } else {
        var paws = [
            { x: 30, y: 30, r: 0 },
            { x: POSTER_WIDTH - 30, y: 30, r: 0.3 },
            { x: 30, y: POSTER_HEIGHT - 30, r: -0.3 },
            { x: POSTER_WIDTH - 30, y: POSTER_HEIGHT - 30, r: 0.5 }
        ];
        ctx.font = '28px serif';
        paws.forEach(function (p) {
            ctx.save();
            ctx.translate(p.x, p.y);
            ctx.rotate(p.r);
            ctx.fillText('🐾', -16, 10);
            ctx.restore();
        });
    }

    ctx.globalAlpha = 0.07;
    ctx.font = '20px serif';
    for (var i = 0; i < 8; i++) {
        var fx = 60 + i * 70;
        var fy = POSTER_HEIGHT - 18 + Math.sin(i * 0.8) * 6;
        ctx.fillText('🐟', fx, fy);
    }
    ctx.restore();
}

/**
 * 绘制海报头部标题
 */
function drawPosterHeader(ctx) {
    var theme = getPosterTheme();
    ctx.fillStyle = currentPosterTemplate === 'magazine' ? 'rgba(40, 36, 31, 0.06)' : 'rgba(255, 155, 155, 0.1)';
    ctx.fillRect(0, 0, POSTER_WIDTH, 80);
    ctx.fillStyle = theme.text;
    ctx.textAlign = 'center';

    if (currentPosterTemplate === 'magazine') {
        ctx.font = 'bold 40px Georgia, "Noto Sans SC", serif';
        ctx.fillText('MEOW!', POSTER_WIDTH / 2, 47);
        ctx.font = '11px "Noto Sans SC", "Microsoft YaHei", sans-serif';
        ctx.fillText('CAT COLLECTION  /  SPECIAL ISSUE', POSTER_WIDTH / 2, 66);
    } else if (currentPosterTemplate === 'sticker') {
        ctx.font = 'bold 29px "Noto Sans SC", "Microsoft YaHei", sans-serif';
        ctx.fillText('🎀 ' + theme.header + ' 🎀', POSTER_WIDTH / 2, 52);
    } else {
        ctx.font = 'bold 28px "Noto Sans SC", "Microsoft YaHei", sans-serif';
        ctx.fillText('🐱  ' + theme.header, POSTER_WIDTH / 2, 52);
    }

    ctx.strokeStyle = theme.primary;
    ctx.lineWidth = 2;
    ctx.globalAlpha = 0.4;
    ctx.beginPath();
    ctx.moveTo(POSTER_WIDTH / 2 - 80, 72);
    ctx.lineTo(POSTER_WIDTH / 2 + 80, 72);
    ctx.stroke();
    ctx.globalAlpha = 1;
}

/**
 * 加载猫咪图片并绘制到 Canvas
 */
function loadAndDrawCatImage(ctx, cat, callback) {
    var img = new Image();
    img.crossOrigin = 'anonymous';
    var theme = getPosterTheme();
    var isMagazine = currentPosterTemplate === 'magazine';
    var imgX = isMagazine ? 50 : 80;
    var imgY = 100;
    var imgW = isMagazine ? POSTER_WIDTH - 100 : POSTER_WIDTH - 160;
    var imgH = 340;
    var imgRadius = theme.imageRadius;
    var finished = false;

    function finishWithPlaceholder() {
        if (finished) return;
        finished = true;
        clearTimeout(timeout);
        drawPlaceholderImage(ctx, imgX, imgY, imgW, imgH, imgRadius, cat);
        callback();
    }

    img.onload = function () {
        if (finished) return;
        finished = true;
        clearTimeout(timeout);
        try {
            ctx.save();
            if (currentPosterTemplate === 'sticker') {
                ctx.translate(POSTER_WIDTH / 2, imgY + imgH / 2);
                ctx.rotate(-0.018);
                ctx.translate(-POSTER_WIDTH / 2, -(imgY + imgH / 2));
            }
            if (currentPosterTemplate === 'polaroid') {
                ctx.shadowColor = 'rgba(90, 50, 45, 0.16)';
                ctx.shadowBlur = 22;
                ctx.shadowOffsetY = 10;
                ctx.fillStyle = '#FFFFFF';
                roundRect(ctx, imgX - 12, imgY - 12, imgW + 24, imgH + 48, 5);
                ctx.fill();
                ctx.shadowColor = 'transparent';
            } else if (currentPosterTemplate === 'sticker') {
                ctx.shadowColor = 'rgba(90, 50, 45, 0.14)';
                ctx.shadowBlur = 20;
                ctx.shadowOffsetY = 8;
                ctx.fillStyle = '#FFFFFF';
                roundRect(ctx, imgX - 9, imgY - 9, imgW + 18, imgH + 18, imgRadius + 8);
                ctx.fill();
                ctx.shadowColor = 'transparent';
            }
            roundRect(ctx, imgX, imgY, imgW, imgH, imgRadius);
            ctx.clip();
            ctx.drawImage(img, imgX, imgY, imgW, imgH);
            ctx.restore();

            ctx.save();
            roundRect(ctx, imgX, imgY + imgH - 60, imgW, 60, 0);
            ctx.clip();
            var overlayGrad = ctx.createLinearGradient(0, imgY + imgH - 60, 0, imgY + imgH);
            overlayGrad.addColorStop(0, 'rgba(255, 255, 255, 0)');
            overlayGrad.addColorStop(1, currentPosterTemplate === 'magazine' ? 'rgba(40, 36, 31, 0.28)' : 'rgba(255, 245, 240, 0.72)');
            ctx.fillStyle = overlayGrad;
            ctx.fillRect(imgX, imgY + imgH - 60, imgW, 60);
            ctx.restore();
            callback();
        } catch (e) {
            drawPlaceholderImage(ctx, imgX, imgY, imgW, imgH, imgRadius, cat);
            callback();
        }
    };

    img.onerror = finishWithPlaceholder;
    var timeout = setTimeout(function () {
        if (!finished) {
            img.src = '';
            finishWithPlaceholder();
        }
    }, 5000);
    img.src = cat.img || '';
}

/**
 * 绘制占位图片（当猫咪图片加载失败时）
 */
function drawPlaceholderImage(ctx, x, y, w, h, radius, cat) {
    // 占位背景
    var grad = ctx.createLinearGradient(x, y, x + w, y + h);
    grad.addColorStop(0, '#FFD4D4');
    grad.addColorStop(1, '#FFE0D0');
    ctx.fillStyle = grad;
    ctx.save();
    roundRect(ctx, x, y, w, h, radius);
    ctx.fill();
    ctx.restore();

    // 占位图标
    ctx.fillStyle = '#FF9B9B';
    ctx.font = '60px serif';
    ctx.textAlign = 'center';
    ctx.fillText('🐱', x + w / 2, y + h / 2 - 10);

    // 占位文字
    ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
    ctx.font = 'bold 22px "Noto Sans SC", "Microsoft YaHei", sans-serif';
    ctx.fillText(cat.name || '猫咪', x + w / 2, y + h / 2 + 50);
}

/**
 * 绘制猫咪信息区域
 */
function drawPosterCatInfo(ctx, cat) {
    var theme = getPosterTheme();
    var startY = 480;
    var paddingX = 60;
    var cardY = startY - 24;
    var cardH = 176;

    ctx.save();
    if (currentPosterTemplate === 'sticker') {
        ctx.setLineDash([7, 6]);
        ctx.strokeStyle = 'rgba(255, 107, 129, 0.42)';
        ctx.lineWidth = 2;
    }
    ctx.fillStyle = theme.card;
    roundRect(ctx, paddingX - 20, cardY, POSTER_WIDTH - (paddingX - 20) * 2, cardH, currentPosterTemplate === 'magazine' ? 4 : 20);
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    ctx.fillStyle = theme.text;
    ctx.textAlign = 'left';
    ctx.font = currentPosterTemplate === 'magazine' ? 'bold 40px Georgia, "Noto Sans SC", serif' : 'bold 31px "Noto Sans SC", "Microsoft YaHei", sans-serif';
    ctx.fillText(cat.name, paddingX, startY + 14);

    if (currentPosterTemplate === 'magazine') {
        ctx.textAlign = 'right';
        ctx.fillStyle = theme.primary;
        ctx.font = 'bold 12px "Noto Sans SC", "Microsoft YaHei", sans-serif';
        ctx.fillText('COVER CAT', POSTER_WIDTH - paddingX, startY + 10);
        ctx.textAlign = 'left';
    }

    ctx.fillStyle = theme.accent;
    ctx.font = '17px "Noto Sans SC", "Microsoft YaHei", sans-serif';
    ctx.fillText(cat.breed + '  ·  ' + (cat.ageLabel || (cat.age === 0 ? '神秘' : cat.age + '岁')), paddingX, startY + 45);

    ctx.fillStyle = theme.textLight;
    ctx.font = '15px "Noto Sans SC", "Microsoft YaHei", sans-serif';
    ctx.fillText('🎾 最爱：' + (cat.favorite || '神秘玩具'), paddingX, startY + 73);

    var tags = cat.traits || [];
    var tagX = paddingX;
    var tagY = startY + 108;
    tags.forEach(function (trait) {
        ctx.font = '14px "Noto Sans SC", "Microsoft YaHei", sans-serif';
        var tagW = ctx.measureText(trait).width + 28;
        if (tagX + tagW > POSTER_WIDTH - paddingX) {
            tagX = paddingX;
            tagY += 34;
        }
        ctx.fillStyle = currentPosterTemplate === 'magazine' ? 'rgba(217, 93, 79, 0.12)' : 'rgba(255, 240, 236, 0.92)';
        ctx.save();
        roundRect(ctx, tagX, tagY - 18, tagW, 29, 15);
        ctx.fill();
        ctx.restore();
        ctx.fillStyle = theme.primary;
        ctx.fillText(trait, tagX + 14, tagY + 2);
        tagX += tagW + 9;
    });
}

/**
 * 绘制成长信息区域
 */
function drawPosterGrowth(ctx, cat) {
    var theme = getPosterTheme();
    var startY = 700;
    var paddingX = 60;
    var cardW = POSTER_WIDTH - (paddingX - 20) * 2;

    if (typeof updateCatGrowth === 'function') updateCatGrowth(cat);
    var exp = cat.exp || 0;
    var levelInfo = typeof getGrowthLevel === 'function' ? getGrowthLevel(exp) : { level: 1, title: '新手萌猫', emoji: '🌱' };
    var progress = typeof getGrowthProgress === 'function' ? getGrowthProgress(exp, levelInfo) : 0;

    ctx.fillStyle = theme.card;
    ctx.save();
    roundRect(ctx, paddingX - 20, startY - 15, cardW, 115, currentPosterTemplate === 'magazine' ? 4 : 18);
    ctx.fill();
    ctx.restore();

    ctx.fillStyle = theme.text;
    ctx.font = 'bold 18px "Noto Sans SC", "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText('📊 成长状态', paddingX, startY + 12);

    var badgeX = paddingX;
    var badgeY = startY + 32;
    var badgeW = 142;
    var badgeH = 32;
    var badgeGrad = ctx.createLinearGradient(badgeX, badgeY, badgeX + badgeW, badgeY);
    badgeGrad.addColorStop(0, theme.accent);
    badgeGrad.addColorStop(1, theme.primary);
    ctx.fillStyle = badgeGrad;
    ctx.save();
    roundRect(ctx, badgeX, badgeY, badgeW, badgeH, 16);
    ctx.fill();
    ctx.restore();

    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'bold 14px "Noto Sans SC", "Microsoft YaHei", sans-serif';
    ctx.fillText(levelInfo.emoji + ' Lv.' + levelInfo.level + ' ' + levelInfo.title, badgeX + 11, badgeY + 21);

    ctx.fillStyle = theme.text;
    ctx.font = '15px "Noto Sans SC", "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'right';
    var nextExpHint = levelInfo.level < 6 ? '  |  距下一级 ' + (levelInfo.maxExp - exp + 1) + ' EXP' : '  |  已满级';
    ctx.fillText(exp + ' EXP' + nextExpHint, POSTER_WIDTH - paddingX, badgeY + 21);

    var barX = paddingX;
    var barY = badgeY + badgeH + 14;
    var barW = cardW - 40;
    var barH = 14;
    ctx.fillStyle = 'rgba(255, 155, 155, 0.18)';
    ctx.save();
    roundRect(ctx, barX, barY, barW, barH, 7);
    ctx.fill();
    ctx.restore();

    var fillGrad = ctx.createLinearGradient(barX, 0, barX + barW, 0);
    fillGrad.addColorStop(0, theme.accent);
    fillGrad.addColorStop(1, theme.primary);
    ctx.fillStyle = fillGrad;
    ctx.save();
    roundRect(ctx, barX, barY, Math.max(barH, barW * progress / 100), barH, 7);
    ctx.fill();
    ctx.restore();

    ctx.fillStyle = theme.textLight;
    ctx.font = '13px "Noto Sans SC", "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(progress + '%', POSTER_WIDTH / 2, barY + barH + 16);
}

/**
 * 绘制页脚
 */
function getPosterShareUrl(cat) {
    return window.location.origin + window.location.pathname + '?cat=' + encodeURIComponent(cat.id);
}

function drawPosterFooter(ctx, cat) {
    var theme = getPosterTheme();
    var footerY = POSTER_HEIGHT - 110;
    ctx.fillStyle = currentPosterTemplate === 'magazine' ? 'rgba(40, 36, 31, 0.07)' : 'rgba(255, 155, 155, 0.08)';
    ctx.fillRect(0, footerY, POSTER_WIDTH, 110);

    ctx.textAlign = 'left';
    ctx.fillStyle = theme.primary;
    ctx.font = 'bold 18px "Noto Sans SC", "Microsoft YaHei", sans-serif';
    ctx.fillText('🐾 发现每一只猫的独特可爱', 42, footerY + 36);
    ctx.fillStyle = theme.textLight;
    ctx.font = '13px "Noto Sans SC", "Microsoft YaHei", sans-serif';
    ctx.fillText('猫咪图鉴 · 把可爱分享给朋友', 42, footerY + 60);
    ctx.fillStyle = theme.accent;
    ctx.font = 'bold 12px "Noto Sans SC", "Microsoft YaHei", sans-serif';
    ctx.fillText('扫码吸猫 →', 42, footerY + 84);

    var qr = generateQRMatrix(getPosterShareUrl(cat));
    if (qr) {
        drawQRCode(ctx, qr, 476, footerY + 10, 90, theme.text);
    } else {
        ctx.fillStyle = theme.card;
        roundRect(ctx, 476, footerY + 10, 90, 90, 10);
        ctx.fill();
        ctx.fillStyle = theme.textLight;
        ctx.textAlign = 'center';
        ctx.font = '12px "Noto Sans SC", "Microsoft YaHei", sans-serif';
        ctx.fillText('猫咪图鉴', 521, footerY + 52);
        ctx.fillText('cat-showcase', 521, footerY + 72);
    }
}

// ===== 轻量二维码生成（Byte 模式，L 级纠错，Version 1-9） =====

var QR_VERSION_INFO = [
    { version: 1, data: 19, total: 26, ecc: 7, blocks: 1 },
    { version: 2, data: 34, total: 44, ecc: 10, blocks: 1 },
    { version: 3, data: 55, total: 70, ecc: 15, blocks: 1 },
    { version: 4, data: 80, total: 100, ecc: 20, blocks: 1 },
    { version: 5, data: 108, total: 134, ecc: 26, blocks: 1 },
    { version: 6, data: 136, total: 172, ecc: 18, blocks: 2 },
    { version: 7, data: 156, total: 196, ecc: 20, blocks: 2 },
    { version: 8, data: 194, total: 242, ecc: 24, blocks: 2 },
    { version: 9, data: 232, total: 292, ecc: 30, blocks: 2 }
];

function qrUtf8Bytes(text) {
    if (typeof TextEncoder !== 'undefined') return Array.from(new TextEncoder().encode(text));
    var encoded = unescape(encodeURIComponent(String(text)));
    var bytes = [];
    for (var i = 0; i < encoded.length; i++) bytes.push(encoded.charCodeAt(i));
    return bytes;
}

function qrAppendBits(bits, value, length) {
    for (var i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1);
}

function qrGaloisMultiply(x, y) {
    var result = 0;
    for (var i = 7; i >= 0; i--) {
        result = (result << 1) ^ ((result >>> 7) * 0x11D);
        result ^= ((y >>> i) & 1) * x;
    }
    return result & 0xFF;
}

function qrGeneratorPolynomial(degree) {
    var result = new Array(degree).fill(0);
    result[degree - 1] = 1;
    var root = 1;
    for (var i = 0; i < degree; i++) {
        for (var j = 0; j < result.length; j++) {
            result[j] = qrGaloisMultiply(result[j], root);
            if (j + 1 < result.length) result[j] ^= result[j + 1];
        }
        root = qrGaloisMultiply(root, 2);
    }
    return result;
}

function qrReedSolomon(data, degree) {
    var generator = qrGeneratorPolynomial(degree);
    var remainder = new Array(degree).fill(0);
    data.forEach(function (byte) {
        var factor = byte ^ remainder.shift();
        remainder.push(0);
        for (var i = 0; i < degree; i++) remainder[i] ^= qrGaloisMultiply(generator[i], factor);
    });
    return remainder;
}

function qrCreateCodewords(text) {
    var bytes = qrUtf8Bytes(text);
    var info = QR_VERSION_INFO.find(function (item) { return bytes.length <= item.data - 2; });
    if (!info) return null;

    var bits = [];
    qrAppendBits(bits, 4, 4);
    qrAppendBits(bits, bytes.length, 8);
    bytes.forEach(function (byte) { qrAppendBits(bits, byte, 8); });
    qrAppendBits(bits, 0, Math.min(4, info.data * 8 - bits.length));
    while (bits.length % 8 !== 0) bits.push(0);

    var dataCodewords = [];
    for (var i = 0; i < bits.length; i += 8) {
        var value = 0;
        for (var j = 0; j < 8; j++) value = (value << 1) | bits[i + j];
        dataCodewords.push(value);
    }
    var pad = 0xEC;
    while (dataCodewords.length < info.data) {
        dataCodewords.push(pad);
        pad = pad === 0xEC ? 0x11 : 0xEC;
    }

    var blockSize = Math.floor(info.data / info.blocks);
    var dataBlocks = [];
    var eccBlocks = [];
    for (var b = 0; b < info.blocks; b++) {
        var block = dataCodewords.slice(b * blockSize, (b + 1) * blockSize);
        dataBlocks.push(block);
        eccBlocks.push(qrReedSolomon(block, info.ecc));
    }

    var codewords = [];
    for (var column = 0; column < blockSize; column++) {
        dataBlocks.forEach(function (block) { if (column < block.length) codewords.push(block[column]); });
    }
    for (var eccColumn = 0; eccColumn < info.ecc; eccColumn++) {
        eccBlocks.forEach(function (block) { codewords.push(block[eccColumn]); });
    }
    return { info: info, codewords: codewords };
}

function qrCreateMatrix(text) {
    var code = qrCreateCodewords(text);
    if (!code) return null;
    var version = code.info.version;
    var size = 21 + (version - 1) * 4;
    var modules = Array.from({ length: size }, function () { return new Array(size).fill(false); });
    var isFunction = Array.from({ length: size }, function () { return new Array(size).fill(false); });

    function setFunction(x, y, value) {
        if (x < 0 || y < 0 || x >= size || y >= size) return;
        modules[y][x] = value;
        isFunction[y][x] = true;
    }

    function drawFinder(centerX, centerY) {
        for (var dy = -4; dy <= 4; dy++) {
            for (var dx = -4; dx <= 4; dx++) {
                var distance = Math.max(Math.abs(dx), Math.abs(dy));
                setFunction(centerX + dx, centerY + dy, distance !== 2 && distance !== 4);
            }
        }
    }
    drawFinder(3, 3);
    drawFinder(size - 4, 3);
    drawFinder(3, size - 4);

    var alignCount = version === 1 ? 0 : Math.floor(version / 7) + 2;
    if (alignCount > 0) {
        var step = version === 32 ? 26 : Math.ceil((version * 4 + 4) / (alignCount * 2 - 2)) * 2;
        var centers = [6];
        for (var a = 0; a < alignCount - 2; a++) centers.push(size - 7 - step * (alignCount - 2 - a));
        centers.push(size - 7);
        centers.forEach(function (centerY) {
            centers.forEach(function (centerX) {
                if (isFunction[centerY][centerX]) return;
                for (var dy = -2; dy <= 2; dy++) {
                    for (var dx = -2; dx <= 2; dx++) {
                        setFunction(centerX + dx, centerY + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
                    }
                }
            });
        });
    }

    for (var timing = 0; timing < size; timing++) {
        if (!isFunction[timing][6]) setFunction(6, timing, timing % 2 === 0);
        if (!isFunction[6][timing]) setFunction(timing, 6, timing % 2 === 0);
    }

    var formatData = 1 << 3;
    var formatRemainder = formatData;
    for (var f = 0; f < 10; f++) formatRemainder = (formatRemainder << 1) ^ ((formatRemainder >>> 9) * 0x537);
    var formatBits = ((formatData << 10) | formatRemainder) ^ 0x5412;
    function formatBit(index) { return ((formatBits >>> index) & 1) !== 0; }
    for (var fi = 0; fi <= 5; fi++) setFunction(8, fi, formatBit(fi));
    setFunction(8, 7, formatBit(6));
    setFunction(8, 8, formatBit(7));
    setFunction(7, 8, formatBit(8));
    for (var fj = 9; fj < 15; fj++) setFunction(14 - fj, 8, formatBit(fj));
    for (var fk = 0; fk < 8; fk++) setFunction(size - 1 - fk, 8, formatBit(fk));
    for (var fl = 8; fl < 15; fl++) setFunction(8, size - 15 + fl, formatBit(fl));
    setFunction(8, size - 8, true);

    if (version >= 7) {
        var versionRemainder = version;
        for (var v = 0; v < 12; v++) versionRemainder = (versionRemainder << 1) ^ ((versionRemainder >>> 11) * 0x1F25);
        var versionBits = (version << 12) | versionRemainder;
        for (var vi = 0; vi < 18; vi++) {
            var bit = ((versionBits >>> vi) & 1) !== 0;
            var versionA = size - 11 + vi % 3;
            var versionB = Math.floor(vi / 3);
            setFunction(versionA, versionB, bit);
            setFunction(versionB, versionA, bit);
        }
    }

    var bitIndex = 0;
    for (var right = size - 1; right >= 1; right -= 2) {
        if (right === 6) right = 5;
        for (var vert = 0; vert < size; vert++) {
            var upward = ((right + 1) & 2) === 0;
            var y = upward ? size - 1 - vert : vert;
            for (var j = 0; j < 2; j++) {
                var x = right - j;
                if (isFunction[y][x]) continue;
                var dark = false;
                if (bitIndex < code.codewords.length * 8) {
                    dark = ((code.codewords[bitIndex >>> 3] >>> (7 - (bitIndex & 7))) & 1) !== 0;
                }
                modules[y][x] = dark;
                bitIndex++;
            }
        }
    }

    for (var my = 0; my < size; my++) {
        for (var mx = 0; mx < size; mx++) {
            if (!isFunction[my][mx] && (mx + my) % 2 === 0) modules[my][mx] = !modules[my][mx];
        }
    }
    return { size: size, modules: modules, version: version, isFunction: isFunction };
}

function generateQRMatrix(text) {
    return qrCreateMatrix(text);
}

function drawQRCode(ctx, qr, x, y, boxSize, color) {
    var scale = Math.max(1, Math.floor(boxSize / (qr.size + 8)));
    var drawnSize = (qr.size + 8) * scale;
    var offsetX = x + (boxSize - drawnSize) / 2;
    var offsetY = y + (boxSize - drawnSize) / 2;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(x, y, boxSize, boxSize);
    ctx.fillStyle = color || '#3A2A2A';
    for (var row = 0; row < qr.size; row++) {
        for (var column = 0; column < qr.size; column++) {
            if (qr.modules[row][column]) ctx.fillRect(offsetX + (column + 4) * scale, offsetY + (row + 4) * scale, scale, scale);
        }
    }
}

// ===== 工具函数 =====

/**
 * 绘制圆角矩形路径
 */
function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.arcTo(x + w, y, x + w, y + r, r);
    ctx.lineTo(x + w, y + h - r);
    ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
    ctx.lineTo(x + r, y + h);
    ctx.arcTo(x, y + h, x, y + h - r, r);
    ctx.lineTo(x, y + r);
    ctx.arcTo(x, y, x + r, y, r);
    ctx.closePath();
}

// ===== 下载和分享 =====

/**
 * 下载海报为 PNG
 */
function downloadPoster() {
    var canvas = document.getElementById('posterCanvas');
    if (!canvas) return;

    function completeDownload(url) {
        try {
            var link = document.createElement('a');
            link.download = '猫咪海报_' + new Date().toISOString().slice(0, 10) + '.png';
            link.href = url;
            link.style.display = 'none';
            document.body.appendChild(link);
            link.click();
            link.remove();
            if (currentPosterCat && typeof registerPosterInteraction === 'function') {
                registerPosterInteraction(currentPosterCat);
            }
            if (typeof showToast === 'function') showToast('海报已保存！🐱', 'success');
        } catch (e) {
            if (typeof showToast === 'function') showToast('下载失败，请重试', 'error');
        }
    }

    if (canvas.toBlob) {
        canvas.toBlob(function (blob) {
            if (!blob) {
                if (typeof showToast === 'function') showToast('下载失败，请重试', 'error');
                return;
            }
            var url = URL.createObjectURL(blob);
            completeDownload(url);
            setTimeout(function () { URL.revokeObjectURL(url); }, 30000);
        }, 'image/png');
    } else {
        completeDownload(canvas.toDataURL('image/png'));
    }
}

/**
 * 复制分享链接
 */
function copyPosterShareLink() {
    var shareUrl = window.location.origin + window.location.pathname;

    // 尝试复制海报图片到剪贴板
    var canvas = document.getElementById('posterCanvas');
    if (canvas && canvas.toBlob && navigator.clipboard && typeof ClipboardItem !== 'undefined') {
        canvas.toBlob(function (blob) {
            try {
                var item = new ClipboardItem({ 'image/png': blob });
                navigator.clipboard.write([item]).then(function () {
                    if (typeof showToast === 'function') {
                        showToast('海报图片已复制到剪贴板！📋', 'success');
                    }
                }).catch(function () {
                    fallbackCopyLink(shareUrl);
                });
            } catch (e) {
                fallbackCopyLink(shareUrl);
            }
        }, 'image/png');
    } else {
        fallbackCopyLink(shareUrl);
    }
}

/**
 * 降级方案：复制文字链接
 */
function fallbackCopyLink(shareUrl) {
    navigator.clipboard.writeText('来看看猫咪图鉴！🐱 ' + shareUrl).then(function () {
        if (typeof showToast === 'function') {
            showToast('分享链接已复制！📋', 'success');
        }
    }).catch(function () {
        if (typeof showToast === 'function') {
            showToast('复制失败，请手动分享', 'error');
        }
    });
}

// ===== 初始化海报弹窗事件 =====

function initPosterModal() {
    var overlay = document.getElementById('posterModalOverlay');
    var closeBtn = document.getElementById('posterModalClose');
    var downloadBtn = document.getElementById('posterDownloadBtn');
    var copyBtn = document.getElementById('posterCopyBtn');

    if (closeBtn) {
        closeBtn.addEventListener('click', closePosterModal);
    }

    if (overlay) {
        overlay.addEventListener('click', function (e) {
            if (e.target.id === 'posterModalOverlay') {
                closePosterModal();
            }
        });
    }

    if (downloadBtn) {
        downloadBtn.addEventListener('click', downloadPoster);
    }

    if (copyBtn) {
        copyBtn.addEventListener('click', copyPosterShareLink);
    }

    var templateButtons = document.querySelectorAll('.poster-template-btn');
    templateButtons.forEach(function (button) {
        button.addEventListener('click', function () {
            setPosterTemplate(button.dataset.template);
        });
    });

    // ESC 关闭
    document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && overlay && overlay.classList.contains('active')) {
            closePosterModal();
        }
    });
}
