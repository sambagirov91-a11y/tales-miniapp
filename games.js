// =====================================================================
// ВКЛАДКА «ИГРЫ» (23.12.2026; три игры, правила и обменник — 27.12.2026)
//
// Сначала выбирают игру («Загадки», «Пазл», «Собери слово»), потом сказку. Проиграть нельзя: ошибка — подсказка и ещё попытка.
// Прошли — звёздочка: одна в день за каждую игру на всю семью. Звёздочки меняют на подарки в обменнике ниже.
// Кому игры доступны, звёздочки, цены и подарки решает сервер (GET /api/app/games, GET …/task, POST …/finish, POST …/exchange);
// здесь только показ. Игры включают и выключают в админке: выключенной нет ни здесь, ни в читалке. Вкладка видна, когда сервер прислал в профиле games.available. Из читалки — кнопка «Поиграть» под сказкой.
// Помощники (api, tr, icon, openTariffs, openGiftPick…) — из app.js.
// =====================================================================
const GAMES = [
    { id: 'quiz', path: '<path d="M9 9a3 3 0 1 1 4.6 2.5c-1 .7-1.6 1.2-1.6 2.5M12 17.6v.1"/><circle cx="12" cy="12" r="9.5"/>' },
    { id: 'puzzle', path: '<path d="M4 8h4.2a2.3 2.3 0 1 1 4.6 0H17v4.2a2.3 2.3 0 1 1 0 4.6V21H4z"/>' },
    { id: 'word', path: '<path d="M3 5h8v8H3zM13 11h8v8h-8zM5.4 11l1.6-4 1.6 4M15.5 17v-4h2.6M15.5 15h2"/>' }
];
const REWARD_ICONS = { gift: 'gift', voiceover: 'headphones', coupon: 'crown', lite: 'tales', pack: 'headphones' };
const PUZZLE_COLS = 3;
const PUZZLE_TRAY = { 6: [4, 2, 3, 0, 5, 1], 9: [7, 2, 3, 8, 0, 5, 1, 6, 4] };   // в каком порядке кусочки лежат под картинкой

let gamesState = null;       // ответ сервера
let gamesFailed = false;
let gamesBusy = false;
let puzzleSize = 6;          // сколько кусочков выбрали в прошлый раз
let gamesSheet = null;       // открытое окно поверх вкладки: { kind: 'rules' | 'lite' | 'link', … }
// Открытый экран игры: { from: 'tab' | 'reader', view: 'menu' | 'pick' | 'play', game, tale, data, result, saveFailed, … }
let gameRun = null;

function gamesAvailable() { return !!(profileData && profileData.games && profileData.games.available); }
const gameName = (id) => tr('games_name_' + id);
const gameGlyph = (game) => `<svg class="game-row__icon" viewBox="0 0 24 24" aria-hidden="true">${game.path}</svg>`;
const enabledGames = () => GAMES.filter(g => !gamesState.games || gamesState.games.includes(g.id));
// «Загадки, пазл и слово из букв» — игры, к которым у сказки есть материал
function gamesList(ids) {
    const names = ids.map(id => tr('games_short_' + id));
    const text = names.length > 1 ? `${names.slice(0, -1).join(', ')} ${tr('games_and')} ${names[names.length - 1]}` : names[0];
    return text.charAt(0).toUpperCase() + text.slice(1);
}
const gamesNoStars = () => gamesState.access === 'demo' || gamesState.access === 'locked';   // без тарифа звёздочки не начисляются
const starIcon = (on = true) => icon('star-fill', on ? 'game-star is-lit' : 'game-star');
const gameButton = (action, label, cls = 'primary-btn') => `<button type="button" class="${cls}" data-game-action="${action}">${escapeHtml(label)}</button>`;

// Профиль загружен: показать или убрать вкладку
function updateGamesTab() {
    const button = el('btnTabGames');
    if (!button) return;
    button.hidden = !gamesAvailable();
    button.parentElement.classList.toggle('has-games', !button.hidden);   // пять вкладок: подписи компактнее
    setText('lblTabProfile', tr(button.hidden ? 'tab_profile' : 'tab_profile_short'));
    if (button.hidden && button.classList.contains('active')) { closeGame(); switchAppTab('home'); }
}

async function loadGames() {
    if (!gamesAvailable()) return;
    renderGames();
    try {
        gamesState = await api('/api/app/games');
        gamesFailed = false;
    } catch (err) {
        console.error('Игры:', err);
        if (err.code === 'GAMES_OFF') { profileData.games.available = false; updateGamesTab(); renderReaderGames(); return; }   // все игры выключили, пока приложение было открыто
        gamesFailed = !gamesState;
    }
    renderGames();
}

// ---------- вкладка ----------
function gameBalanceMarkup(st) {
    const today = st.today.length;
    return `
        <div class="glass-panel game-balance">
            <div class="game-balance__sum">${st.stars} ${starIcon()}</div>
            <p class="game-balance__label">${escapeHtml(tr('games_balance'))}</p>
            ${gamesNoStars() || !st.day_limit ? '' : `
            <div class="game-balance__day" aria-hidden="true">${Array.from({ length: st.day_limit }, (_, i) => starIcon(i < today)).join('')}</div>
            <p class="game-balance__today">${escapeHtml(tr('games_today', { n: today, max: st.day_limit }))}</p>`}
            ${gameButton('rules', tr('games_rules'), 'game-link')}
        </div>`;
}

// Строка игры. tale — игры одной сказки (открыли из читалки), без неё — вся вкладка
function gameRowMarkup(game, tale) {
    const st = gamesState;
    const won = st.today.includes(game.id);
    const ready = tale ? tale.games.includes(game.id) : st.tales.some(t => t.games.includes(game.id));
    const note = !ready ? tr('games_not_ready')
        : won ? tr('games_got_today')
        : tale && tale.stars.includes(game.id) ? tr('games_got_tale')
        : tr('games_about_' + game.id);
    return `
        <button type="button" class="glass-panel game-row" data-game-action="open" data-game="${game.id}"${ready ? '' : ' disabled'}>
            <span class="game-row__glyph">${gameGlyph(game)}</span>
            <span class="game-row__text"><b>${escapeHtml(gameName(game.id))}</b><small>${escapeHtml(note)}</small></span>
            ${gamesNoStars() || !ready ? '' : starIcon(won)}
        </button>`;
}

const rewardPlan = (r) => tariffName(r.plan);
function rewardTexts(r) {
    if (r.id === 'coupon') return [tr('games_reward_coupon', { percent: r.percent, plan: rewardPlan(r) }), tr('games_reward_coupon_sub', { price: formatPrice(r.price), old: formatPrice(r.old_price) })];
    if (r.id === 'lite') return [tr('games_reward_lite', { plan: rewardPlan(r), n: r.amount }), tr(r.can_send ? 'games_reward_lite_sub' : 'games_reward_lite_self')];
    return [tr('games_reward_' + r.id, { n: r.amount }), tr(`games_reward_${r.id}_sub`)];
}

function rewardMarkup(r, stars) {
    const [title, sub] = rewardTexts(r);
    let foot = '', price = `<span class="game-reward__price">${r.stars} ${starIcon()}</span>`;
    if (r.state === 'ready') {
        price = '';
        foot = `<button type="button" class="primary-btn game-reward__btn" data-game-action="exchange" data-reward="${r.id}"${gamesBusy ? ' disabled' : ''}><span>${escapeHtml(tr('games_exchange_for', { n: r.stars }))}</span>${icon('star-fill')}</button>`;
    } else if (r.state === 'collecting') {
        price = '';
        foot = `
            <div class="game-progress__labels"><span>${escapeHtml(tr('games_progress', { n: stars, max: r.stars }))} ${starIcon()}</span><span>${escapeHtml(tr('games_progress_left', { n: r.stars - stars }))}</span></div>
            <div class="game-progress" aria-hidden="true"><i style="width: ${Math.round((stars / r.stars) * 100)}%"></i></div>`;
    } else {
        const note = {
            tariff: () => tr('games_state_tariff'),
            plan: () => tr('games_state_plan'),
            children: () => tr('games_state_children', { plan: rewardPlan(r), n: r.max_children }),
            has_coupon: () => tr('games_state_has_coupon'),
            cooldown: () => tr('games_state_cooldown', { date: formatDayMonth(r.next_at) }),
            month_limit: () => tr('games_state_month_limit')
        }[r.state];
        foot = `<p class="game-reward__note">${escapeHtml(note ? note() : '')}</p>${r.state === 'tariff' ? gameButton('tariffs', tr('games_choose_tariff'), 'game-link game-link--left') : ''}`;
    }
    return `
        <div class="glass-panel game-reward">
            <div class="game-reward__head">
                <span class="game-row__glyph">${icon(REWARD_ICONS[r.id])}</span>
                <span class="game-row__text"><b>${escapeHtml(title)}</b><small>${escapeHtml(sub)}</small></span>
                ${price}
            </div>
            ${foot}
        </div>`;
}

// Купон или «Лайт», которые ждут своего часа
function prizeMarkup(p) {
    let title, sub, button = '';
    if (p.reward === 'coupon') {
        title = tr('games_prize_coupon', { plan: tariffName('start') });
        sub = tr('games_prize_coupon_sub');
        button = gameButton('use-coupon', tr('games_prize_coupon_btn'), 'game-link game-link--left');
    } else {
        title = tr('games_reward_lite', { plan: tariffName('lite'), n: p.days });
        sub = tr({ waiting: 'games_prize_lite_waiting', opened: 'games_prize_lite_opened', link: 'games_prize_lite_link' }[p.status]);
        if (p.link) button = `<button type="button" class="game-link game-link--left" data-game-action="lite-link" data-prize="${escapeHtml(p.id)}">${escapeHtml(tr('games_prize_lite_btn'))}</button>`;
    }
    return `
        <div class="glass-panel game-reward">
            <div class="game-reward__head">
                <span class="game-row__glyph">${icon(REWARD_ICONS[p.reward])}</span>
                <span class="game-row__text"><b>${escapeHtml(title)}</b><small>${escapeHtml(sub)}</small></span>
            </div>
            ${button}
        </div>`;
}

function renderGames() {
    setText('lblTabGames', tr('tab_games'));
    setText('pageTitleGames', tr('tab_games'));
    renderReaderGames();
    const box = el('gamesContent');
    if (!box) return;
    if (gamesFailed) {
        box.innerHTML = `<p class="empty-note">${escapeHtml(tr('error_load'))}</p>${gameButton('reload', tr('btn_retry'))}`;
        return;
    }
    const st = gamesState;
    if (!st) { box.innerHTML = '<div class="loader-container"><div class="spinner"></div></div>'; return; }

    const locked = st.access === 'locked';
    const enabled = enabledGames();
    const notice = gamesNoStars() && enabled.length
        ? `<div class="glass-panel game-notice">${icon(locked ? 'lock' : 'sparkles', 'ic--gold')}<p>${escapeHtml(tr(locked ? 'games_locked' : 'games_demo'))}</p>${gameButton('tariffs', tr('games_choose_tariff'))}</div>` : '';
    const games = locked || !enabled.length ? ''
        : `<h2 class="section-title">${iconText('sparkles', tr('games_choose'))}</h2>${st.tales.length ? enabled.map(g => gameRowMarkup(g)).join('') : `<p class="empty-note">${escapeHtml(tr('games_no_tales'))}</p>`}`;
    box.innerHTML = `
        ${gamesNoStars() && !st.stars ? '' : gameBalanceMarkup(st)}
        ${locked ? notice : games + notice}
        ${st.prizes.length ? `<h2 class="section-title">${iconText('check-star', tr('games_prizes_title'))}</h2>${st.prizes.map(prizeMarkup).join('')}` : ''}
        ${st.rewards.length ? `<h2 class="section-title">${iconText('gift', tr('games_exchange_title'))}</h2>${st.rewards.map(r => rewardMarkup(r, st.stars)).join('')}` : ''}`;
}

// ---------- читалка: «Поиграйте по этой сказке» ----------
const readerGamesTale = () => (gamesAvailable() && gamesState && currentStory && gamesState.access !== 'locked'
    ? gamesState.tales.find(t => String(t.story_id) === String(currentStory.id) && t.games.length) || null : null);
function renderReaderGames() {
    const card = el('readerGames');
    if (!card) return;
    const tale = readerGamesTale();
    card.hidden = !tale;
    if (!tale) { card.innerHTML = ''; return; }
    card.innerHTML = `
        <div class="reader-games__title">${iconText('sparkles', tr('games_reader_title'))}</div>
        <p>${escapeHtml(tr(gamesNoStars() ? 'games_reader_demo' : 'games_reader_text', { games: gamesList(tale.games) }))}</p>
        ${gameButton('reader', tr('games_play'))}`;
}
// Сказку открыли в читалке (app.js → openReader): карточка появляется, когда известно, какие игры к ней готовы
function readerGamesOpened() {
    renderReaderGames();
    if (gamesAvailable()) loadGames();
}

// ---------- экран игры ----------
function showGameScreen(run) {
    gameRun = run;
    show('gameScreen', 'flex');
    document.body.style.overflow = 'hidden';
    showTelegramBack();
}
// Игра с вкладки: одна сказка — сразу игра, несколько — выбор сказки
function openGame(gameId) {
    if (gameRun && gameRun.view === 'menu') { startGame(gameId, gameRun.tale); return; }
    const tales = gamesState ? gamesState.tales.filter(t => t.games.includes(gameId)) : [];
    if (!tales.length) return;
    showGameScreen({ from: 'tab', view: 'pick', game: gameId });
    if (tales.length === 1) startGame(gameId, tales[0]);
    else renderGame();
}
function openReaderGames() {
    const tale = readerGamesTale();
    if (!tale) return;
    const player = document.querySelector('#audio-dynamic-content audio');
    if (player) { try { player.pause(); } catch (e) { /* ничего страшного */ } }
    showGameScreen({ from: 'reader', view: 'menu', tale });
    renderGame();
}
async function startGame(gameId, tale) {
    const run = Object.assign(gameRun, { view: 'play', game: gameId, tale, data: null, taskFailed: false, result: null, saveFailed: false, done: false });
    run.token = {};
    const { token } = run;
    renderGame();
    try {
        const data = await api(`/api/app/games/task?game=${gameId}&story_id=${encodeURIComponent(tale.story_id)}`);
        if (gameRun !== run || run.token !== token) return;
        run.data = data;
        if (gameId === 'quiz') Object.assign(run, { index: 0, wrong: new Set(), solved: false });
        if (gameId === 'word') Object.assign(run, { slots: data.word.tiles.map(() => null), fixed: data.word.tiles.map(() => false), note: '' });
    } catch (err) {
        console.error('Игры, задание:', err);
        if (gameRun !== run || run.token !== token) return;
        if (err.code === 'GAME_OFF' || err.code === 'GAMES_OFF') { closeGame(); showAlert(err.message); return; }
        run.taskFailed = true;
    }
    renderGame();
}
// «Назад»: из игры — к выбору сказки или игры, оттуда — на вкладку или в читалку
function gameBack() {
    if (!gameRun) return;
    const { from, view, game } = gameRun;
    const several = from === 'reader' || gamesState.tales.filter(t => t.games.includes(game)).length > 1;
    if (view !== 'play' || !several || (gamesState.access === 'demo' && gameRun.done)) { closeGame(); return; }
    gameRun.view = from === 'reader' ? 'menu' : 'pick';
    gameRun.token = null;
    renderGame();
}
function closeGame() {
    if (!gameRun) return;
    gameRun = null;
    hide('gameScreen');
    if (!currentStory) {                       // под игрой открыта читалка — прокрутка страницы и «Назад» остаются ей
        document.body.style.overflow = 'auto';
        hideTelegramBack();
    }
    loadGames();
}

function renderGame() {
    if (!gameRun) return;
    const run = gameRun;
    setIconText('gameBackBtn', 'back', tr('tariff_back'));
    setText('gameHeaderTitle', run.view === 'menu' ? tr('tab_games') : gameName(run.game));
    const sum = el('gameHeaderStars');
    if (sum) sum.innerHTML = gamesNoStars() ? '' : `${gamesState.stars} ${starIcon()}`;
    const box = el('gameContent');
    el('gameScreen').scrollTop = 0;
    if (run.view === 'menu') {
        box.innerHTML = `
            <h1 class="game-title">${escapeHtml(tr('games_choose'))}</h1>
            <p class="game-lead">${escapeHtml(taleLine(run.tale))}</p>
            ${GAMES.filter(g => run.tale.games.includes(g.id)).map(g => gameRowMarkup(g, run.tale)).join('')}`;
        return;
    }
    if (run.view === 'pick') { renderTalePick(box); return; }
    if (run.taskFailed) { box.innerHTML = `<p class="empty-note">${escapeHtml(tr('error_load'))}</p>${gameButton('retry', tr('btn_retry'))}`; return; }
    if (!run.data) { box.innerHTML = '<div class="loader-container"><div class="spinner"></div></div>'; return; }
    if (run.game === 'quiz') renderQuiz();
    else if (run.game === 'puzzle') renderPuzzle();
    else renderWord();
}

const taleLine = (tale) => `${tale.title} · ${tale.child_name}`;
function renderTalePick(box) {
    const { game } = gameRun;
    const rows = gamesState.tales.map((t, index) => ({ t, index })).filter(({ t }) => t.games.includes(game)).map(({ t, index }) => {
        const image = safeUrl(t.image_url);
        return `
            <button type="button" class="glass-panel game-row" data-game-action="tale" data-game-index="${index}">
                ${image ? `<img class="game-row__img" src="${escapeHtml(image)}" alt="" loading="lazy">` : `<span class="game-row__glyph">${icon('tales')}</span>`}
                <span class="game-row__text"><b>${escapeHtml(t.title)}</b><small>${escapeHtml(t.child_name)}${t.stars.includes(game) ? ` · ${escapeHtml(tr('games_tale_played'))}` : ''}</small></span>
            </button>`;
    }).join('');
    const lead = gamesState.access === 'demo' ? 'games_pick_demo' : gamesState.today.includes(game) ? 'games_pick_had' : 'games_pick_sub';
    box.innerHTML = `
        <h1 class="game-title">${escapeHtml(tr('games_pick_title'))}</h1>
        <p class="game-lead">${escapeHtml(tr(lead))}</p>
        ${rows}`;
}

// ---------- игра пройдена ----------
async function saveGame() {
    const run = gameRun;
    if (!run) return;
    const { token } = run;
    Object.assign(run, { done: true, saveFailed: false, result: null });
    renderGameFinish();
    try {
        const result = await api('/api/app/games/finish', { method: 'POST', body: { game: run.game, story_id: run.tale.story_id } });
        gamesState.stars = result.stars;
        if (result.star_added) {
            haptic('success');
            if (!gamesState.today.includes(run.game)) gamesState.today.push(run.game);
            if (!run.tale.stars.includes(run.game)) run.tale.stars.push(run.game);
        }
        if (run.token === token) run.result = result;
    } catch (err) {
        console.error('Игры, итог:', err);
        // Сказку удалили или закончился доступ: повторять бесполезно, возвращаемся к списку
        if (gameRun === run && err.status >= 400 && err.status < 500) { closeGame(); showAlert(err.message); return; }
        if (run.token === token) run.saveFailed = true;
    }
    if (gameRun === run && run.token === token) renderGameFinish();
}
// Итог под игрой: звёздочка или почему её нет
function renderGameFinish() {
    const box = el('gameFinish');
    if (!box || !gameRun) return;
    const { result, saveFailed, game, from } = gameRun;
    if (saveFailed) { box.innerHTML = `<div class="game-finish"><p>${escapeHtml(tr('games_save_failed'))}</p>${gameButton('save', tr('btn_retry'))}</div>`; box.scrollIntoView({ block: 'nearest' }); return; }
    if (!result) { box.innerHTML = '<div class="loader-container"><div class="spinner"></div></div>'; return; }
    const sum = el('gameHeaderStars');
    if (sum && !gamesNoStars()) sum.innerHTML = `${gamesState.stars} ${starIcon()}`;
    const demo = result.reason === 'access';
    const text = demo ? tr('games_finish_demo')
        : result.star_added ? (gamesState.today.length >= gamesState.day_limit ? tr('games_finish_all') : tr('games_today', { n: gamesState.today.length, max: gamesState.day_limit }))
        : tr(result.reason === 'tale' ? 'games_finish_tale' : 'games_finish_today');
    const several = gamesState.tales.filter(t => t.games.includes(game)).length > 1;
    box.innerHTML = `
        <div class="game-finish" role="status">
            <div class="game-finish__star${result.star_added ? ' is-fresh' : ''}">${icon(result.star_added ? 'star-fill' : 'sparkles')}</div>
            <h2>${escapeHtml(tr(result.star_added ? 'games_finish_star' : 'games_done_' + game))}</h2>
            <p>${escapeHtml(text)}</p>
            ${demo ? gameButton('tariffs', tr('games_choose_tariff')) : gameButton('games', tr('games_finish_btn'))}
            ${!demo && from === 'tab' && several ? gameButton('other', tr('games_other_tale'), 'game-link') : ''}
        </div>`;
    box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

// ---------- «Загадки» ----------
function renderQuiz() {
    const { data, tale, index, wrong, solved } = gameRun;
    const total = data.questions.length;
    const q = data.questions[index];
    const last = index + 1 === total;
    const options = q.options.map((text, i) => {
        const state = solved && i === q.correct ? ' is-right' : wrong.has(i) ? ' is-wrong' : '';
        return `<button type="button" class="game-option${state}" data-game-action="answer" data-game-index="${i}"${solved || wrong.has(i) ? ' disabled' : ''}>${escapeHtml(text)}</button>`;
    }).join('');
    let feedback = '';
    if (solved) feedback = `<p class="game-feedback is-right">${iconText('check-star', tr('games_right'))}</p>${last ? '' : gameButton('next', tr('games_next'))}`;
    else if (wrong.size) feedback = `<p class="game-feedback"><b>${escapeHtml(tr('games_hint_label'))}</b> ${escapeHtml(q.hint)}</p>`;
    el('gameContent').innerHTML = `
        <div class="game-steps" aria-hidden="true">${data.questions.map((_, i) => `<i class="${i < index || (i === index && solved) ? 'is-done' : i === index ? 'is-now' : ''}"></i>`).join('')}</div>
        <p class="game-lead">${escapeHtml(tr('games_question', { n: index + 1, total }))} · ${escapeHtml(tale.title)}</p>
        <h1 class="game-title">${escapeHtml(q.q)}</h1>
        <div class="game-options">${options}</div>
        <div aria-live="polite">${feedback}</div>
        <div id="gameFinish"></div>`;
}
function answerQuiz(option) {
    if (!gameRun || gameRun.solved) return;
    const { data, index } = gameRun;
    if (option === data.questions[index].correct) { gameRun.solved = true; haptic('success'); }
    else { gameRun.wrong.add(option); haptic('select'); }
    renderQuiz();
    if (gameRun.solved && index + 1 === data.questions.length) saveGame();
}
function nextQuestion() {
    if (!gameRun || !gameRun.solved) return;
    Object.assign(gameRun, { index: gameRun.index + 1, wrong: new Set(), solved: false });
    renderQuiz();
    el('gameScreen').scrollTop = 0;
}

// ---------- «Пазл» ----------
// Край кусочка длиной length: 0 — прямой, 1 — выступ, -1 — выемка
function puzzleSide(length, shape, tab) {
    if (!shape) return [[length, 0]];
    const y = shape * tab, L = length;
    return [[0.36 * L, 0], [0.44 * L, 0, 0.41 * L, 0.25 * y, 0.40 * L, 0.40 * y], [0.36 * L, 0.75 * y, 0.40 * L, y, 0.5 * L, y],
        [0.60 * L, y, 0.64 * L, 0.75 * y, 0.60 * L, 0.40 * y], [0.59 * L, 0.25 * y, 0.56 * L, 0, 0.64 * L, 0], [L, 0]];
}
// Контур кусочка; края по кругу: верхний, правый, нижний, левый
function puzzleOutline(w, h, tab, [top, right, bottom, left]) {
    let d = 'M0 0', at = [0, 0];
    for (const [length, shape, along, out] of [[w, top, [1, 0], [0, -1]], [h, right, [0, 1], [1, 0]], [w, bottom, [-1, 0], [0, 1]], [h, left, [0, -1], [-1, 0]]]) {
        for (const step of puzzleSide(length, shape, tab)) {
            const points = [];
            for (let i = 0; i < step.length; i += 2) {
                points.push((at[0] + step[i] * along[0] + step[i + 1] * out[0]).toFixed(1), (at[1] + step[i] * along[1] + step[i + 1] * out[1]).toFixed(1));
            }
            d += (points.length > 2 ? 'C' : 'L') + points.join(' ');
        }
        at = [at[0] + length * along[0], at[1] + length * along[1]];
    }
    return d + 'Z';
}

function renderPuzzle() {
    const run = gameRun;
    const src = escapeHtml(safeUrl(run.data.image_url));
    run.done = false;
    el('gameContent').innerHTML = `
        <p class="game-lead">${escapeHtml(taleLine(run.tale))}</p>
        <h1 class="game-title" id="puzzleTitle">${escapeHtml(tr('games_puzzle_task'))}</h1>
        <div class="game-size" id="puzzleSizes">${[6, 9].map(n => `<button type="button" data-game-action="size" data-game-index="${n}" aria-pressed="${n === puzzleSize}">${escapeHtml(tr('games_pieces', { n }))}</button>`).join('')}</div>
        <div class="puzzle" id="puzzleStage"><div class="puzzle__board" id="puzzleBoard"><img src="${src}" alt=""></div></div>
        <div id="puzzleFoot">${gameButton('peek', tr('games_puzzle_peek'), 'game-link')}</div>
        <div id="gameFinish"></div>`;

    const stage = el('puzzleStage'), board = el('puzzleBoard');
    board.querySelector('img').onerror = () => { if (gameRun === run && run.view === 'play' && !run.done) { run.taskFailed = true; renderGame(); } };
    const rows = puzzleSize / PUZZLE_COLS;
    const W = stage.clientWidth, H = Math.round(W / 1.5);
    const w = W / PUZZLE_COLS, h = H / rows, tab = 0.2 * Math.min(w, h);
    const small = puzzleSize === 6 ? 0.66 : 0.7;                 // во сколько раз кусочек меньше, пока лежит под картинкой
    const trayRow = (h + 2 * tab) * small + 8;
    board.style.width = W + 'px';
    board.style.height = H + 'px';
    stage.style.height = Math.ceil(H + 18 + trayRow * rows) + 'px';

    const knob = (r, c) => ((r + c) % 2 ? 1 : -1);
    let left = puzzleSize, picked = null;
    const unpick = () => { if (picked) picked.node.classList.remove('is-picked'); picked = null; };

    for (let i = 0; i < puzzleSize; i++) {
        const r = Math.floor(i / PUZZLE_COLS), c = i % PUZZLE_COLS;
        const outline = puzzleOutline(w, h, tab, [r ? -knob(r - 1, c) : 0, c < PUZZLE_COLS - 1 ? -knob(r, c) : 0, r < rows - 1 ? knob(r, c) : 0, c ? knob(r, c - 1) : 0]);
        const place = PUZZLE_TRAY[puzzleSize].indexOf(i);
        const home = [(place % PUZZLE_COLS + 0.5) * w - (w / 2 + tab) * small, H + 18 + Math.floor(place / PUZZLE_COLS) * trayRow, small];
        const goal = [c * w - tab, r * h - tab, 1];
        stage.insertAdjacentHTML('beforeend', `
            <svg class="puzzle__piece" tabindex="0" role="button" aria-label="${escapeHtml(tr('games_piece', { n: place + 1 }))}" width="${w + 2 * tab}" height="${h + 2 * tab}" viewBox="${-tab} ${-tab} ${w + 2 * tab} ${h + 2 * tab}">
                <clipPath id="puzzleClip${i}"><path d="${outline}"/></clipPath>
                <g clip-path="url(#puzzleClip${i})"><image href="${src}" xlink:href="${src}" x="${-c * w}" y="${-r * h}" width="${W}" height="${H}" preserveAspectRatio="xMidYMid slice"/></g>
                <path class="puzzle__edge" d="${outline}"/>
            </svg>`);
        const node = stage.lastElementChild;
        const move = ([x, y, scale]) => { node.style.transform = `translate(${x}px, ${y}px) scale(${scale})`; };
        move(home);
        const settle = () => {
            unpick();
            move(goal);
            node.classList.add('is-placed');
            node.removeAttribute('tabindex');
            stage.insertBefore(node, board.nextSibling);
            haptic('select');
            if (--left) return;
            setTimeout(() => {
                if (gameRun !== run || !stage.isConnected) return;
                stage.classList.add('is-done');
                stage.style.height = H + 'px';
                el('puzzleSizes').remove();
                el('puzzleFoot').remove();
                setText('puzzleTitle', tr('games_done_puzzle'));
                saveGame();
            }, 280);
        };
        const pick = () => { const again = picked && picked.node === node; unpick(); if (!again) { picked = { node, r, c, settle }; node.classList.add('is-picked'); } };

        let drag = null;
        node.onpointerdown = (event) => {
            event.preventDefault();
            try { node.setPointerCapture(event.pointerId); } catch (e) { /* палец уже убрали */ }
            const box = stage.getBoundingClientRect();
            drag = { x: event.clientX, y: event.clientY, box, dx: (event.clientX - box.left - home[0]) / small, dy: (event.clientY - box.top - home[1]) / small, at: null };
        };
        node.onpointermove = (event) => {
            if (!drag || (!drag.at && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 6)) return;
            node.classList.add('is-dragged');
            drag.at = [event.clientX - drag.box.left - drag.dx, event.clientY - drag.box.top - drag.dy, 1];
            move(drag.at);
        };
        node.onpointerup = node.onpointercancel = () => {
            if (!drag) return;
            const { at } = drag;
            drag = null;
            node.classList.remove('is-dragged');
            if (!at) pick();                                                              // просто нажали: дальше — нажать место на картинке
            else if (Math.hypot(at[0] - goal[0], at[1] - goal[1]) < w * 0.42) settle();   // рядом со своим местом — кусочек встаёт сам
            else move(home);
        };
        node.onkeydown = (event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); pick(); } };
    }
    board.onclick = (event) => {
        if (!picked) return;
        const box = board.getBoundingClientRect();
        const c = Math.floor((event.clientX - box.left) / w), r = Math.floor((event.clientY - box.top) / h);
        if (c === picked.c && r === picked.r) picked.settle();
        else unpick();
    };
}
function peekPuzzle() {
    const board = el('puzzleBoard');
    if (!board) return;
    board.classList.add('is-peek');
    setTimeout(() => board.classList.remove('is-peek'), 1500);
}

// ---------- «Собери слово» ----------
// slots — какая плитка стоит на месте буквы, fixed — буква уже верная и не сдвигается
function renderWord() {
    const { data: { word }, tale, slots, fixed, note } = gameRun;
    const { tiles, mix, before, after } = word;
    const solved = slots.every((x, i) => x !== null && tiles[x] === tiles[i]);
    const image = safeUrl(tale.image_url);
    el('gameContent').innerHTML = `
        ${image ? `<img class="game-cover" src="${escapeHtml(image)}" alt="">` : ''}
        <p class="game-lead">${escapeHtml(taleLine(tale))}</p>
        <h1 class="game-title">${escapeHtml(tr('games_word_task'))}</h1>
        <p class="word-text">${escapeHtml(before)}<span class="word-gap${solved ? ' is-right' : ''}">${solved ? escapeHtml(word.word) : ''}</span>${escapeHtml(after)}</p>
        <div class="word-row word-row--slots" style="--n: ${tiles.length}">${slots.map((x, i) => `<button type="button" class="${x === null ? '' : 'is-filled'}${solved || fixed[i] ? ' is-right' : ''}" data-game-action="slot" data-game-index="${i}" aria-label="${escapeHtml(tr('games_letter', { n: i + 1 }))}">${x === null ? '' : escapeHtml(tiles[x])}</button>`).join('')}</div>
        ${solved ? '' : `
        <div class="word-row word-row--tiles" style="--n: ${tiles.length}">${mix.map(x => `<button type="button" class="${slots.includes(x) ? 'is-used' : ''}" data-game-action="tile" data-game-index="${x}">${escapeHtml(tiles[x])}</button>`).join('')}</div>
        <p class="word-note" role="status">${escapeHtml(note)}</p>
        ${gameButton('hint', tr('games_hint'), 'game-link')}`}
        <div id="gameFinish"></div>`;
    return solved;
}
function wordChanged() {
    const run = gameRun;
    if (renderWord()) { saveGame(); return; }
    if (run.slots.includes(null)) return;
    // Все буквы стоят, но не так: верные закрепляются, остальные возвращаются вниз
    const { tiles } = run.data.word;
    const { token } = run;
    haptic('select');
    document.querySelector('.word-row--slots').classList.add('is-shaking');
    run.checking = true;
    setTimeout(() => {
        run.checking = false;
        if (gameRun !== run || run.token !== token) return;
        run.slots.forEach((x, i) => { if (tiles[x] === tiles[i]) run.fixed[i] = true; else run.slots[i] = null; });
        run.note = tr('games_word_almost');
        renderWord();
    }, 650);
}
function wordAction(action, index) {
    const run = gameRun;
    if (!run || run.game !== 'word' || !run.data || run.checking || run.done) return;
    const { slots, fixed } = run;
    const { tiles } = run.data.word;
    if (action === 'tile') {
        const free = slots.indexOf(null);
        if (free < 0 || slots.includes(index)) return;
        slots[free] = index;
    } else if (action === 'slot') {
        if (fixed[index] || slots[index] === null) return;
        slots[index] = null;
    } else {                                                     // подсказка: ставит следующую верную букву
        const at = fixed.indexOf(false);
        slots.forEach((_, i) => { if (!fixed[i]) slots[i] = null; });
        slots[at] = tiles.findIndex((letter, x) => letter === tiles[at] && !slots.includes(x));
        fixed[at] = true;
    }
    run.note = '';
    wordChanged();
}

// ---------- обменник ----------
const rewardById = (id) => (gamesState ? gamesState.rewards.find(r => r.id === id) : null);

async function askExchange(id) {
    const r = rewardById(id);
    if (!r || gamesBusy) return;
    if (id === 'gift') { startGiftForStars(r.stars); return; }                     // выбор сказки и данные ребёнка — окна подарка в app.js
    if (id === 'lite' && r.can_send) { openGamesSheet({ kind: 'lite' }); return; }
    if (await showConfirm(tr('games_confirm', { n: r.stars, name: rewardTexts(r)[0] }))) exchangeStars(r, 'self');
}
async function exchangeStars(r, target) {
    if (gamesBusy) return;
    gamesBusy = true;
    renderGames();
    let result = null;
    try {
        result = await api('/api/app/games/exchange', { method: 'POST', body: { reward: r.id, stars: r.stars, target } });
        haptic('success');
    } catch (err) {
        showAlert(err.message || tr('error_generic'));
    }
    gamesBusy = false;
    await Promise.all([loadGames(), result ? loadProfile().catch(err => console.error('Профиль после обмена:', err)) : null]);   // остаток озвучек, тариф, цена по купону
    if (!result) return;
    if (r.id === 'coupon') openTariffs('games', 'plans', { tariff: r.plan });
    else if (r.id === 'lite' && result.link) openGamesSheet({ kind: 'link', link: result.link, days: r.amount });
    else if (r.id === 'lite') showAlert(result.end ? tr('games_ok_lite', { plan: rewardPlan(r), date: formatDayMonth(result.end) }) : tr('games_ok_lite_wait', { plan: rewardPlan(r) }));
    else showAlert(tr(r.id === 'pack' ? 'games_ok_pack' : 'games_ok_voiceover'));
}

// ---------- окно: правила, «Лайт» себе или другу, ссылка для друга ----------
function openGamesSheet(sheet) {
    gamesSheet = sheet;
    renderGamesSheet();
    el('gamesSheet').hidden = false;
    document.body.classList.add('sheet-open');
    const panel = el('gamesSheet').querySelector('.tariff-sheet__panel');
    panel.scrollTop = 0;
    try { panel.focus({ preventScroll: true }); } catch (e) { /* не страшно */ }
}
function closeGamesSheet() {
    if (!gamesSheet) return;
    gamesSheet = null;
    el('gamesSheet').hidden = true;
    document.body.classList.remove('sheet-open');
}
function renderGamesSheet() {
    const lite = rewardById('lite');
    const plan = tariffName('lite');
    const { kind } = gamesSheet;
    let title, body;
    if (kind === 'rules') {
        title = tr('games_rules_title');
        const rules = [1, gamesState.day_limit === GAMES.length ? 2 : '2_few', 3, 4, 5];   // часть игр выключена — «трёх игр» и «трёх звёздочек» нет
        body = `
            <ul class="game-rules">${rules.map(n => `<li>${starIcon()}<div><b>${escapeHtml(tr(`games_rule_${n}`))}</b><span>${escapeHtml(tr(`games_rule_${n}_text`))}</span></div></li>`).join('')}</ul>
            ${gameButton('sheet-close', tr('games_rules_ok'))}`;
    } else if (kind === 'lite') {
        title = tr('games_reward_lite', { plan, n: lite.amount });
        body = `
            <p class="game-sheet__text">${escapeHtml(tr('games_lite_ask', { n: lite.stars }))}</p>
            ${gameButton('lite-self', tr('games_lite_self'))}
            <p class="game-sheet__note">${escapeHtml(tr('games_lite_self_note'))}</p>
            ${gameButton('lite-friend', tr('games_lite_friend'))}
            <p class="game-sheet__note">${escapeHtml(tr('games_lite_friend_note'))}</p>
            ${gameButton('sheet-close', tr('btn_cancel'), 'game-link')}`;
    } else {
        title = tr('games_link_title');
        body = `
            <p class="game-sheet__text">${escapeHtml(tr('games_link_text', { plan, n: gamesSheet.days }))}</p>
            ${gameButton('link-telegram', tr('gift_send_telegram'))}
            ${gameButton('link-copy', tr('gift_send_copy'), 'game-link')}`;
    }
    setText('gamesSheetTitle', title);
    el('gamesSheetClose').setAttribute('aria-label', tr('first_story_close'));
    el('gamesSheetBody').innerHTML = body;
}
function sendLiteLink(mode) {
    const { link, days } = gamesSheet;
    closeGamesSheet();
    if (mode === 'copy') { copyText(link).then(ok => showAlert(ok ? tr('gift_link_copied') : tr('share_copy_manual') + '\n' + link)); return; }
    const url = 'https://t.me/share/url?url=' + encodeURIComponent(link) + '&text=' + encodeURIComponent(tr('games_link_share', { plan: tariffName('lite'), n: days }));
    try {
        if (tg && tg.openTelegramLink) tg.openTelegramLink(url);
        else window.open(url, '_blank');
    } catch (e) { window.open(url, '_blank'); }
}

document.addEventListener('click', (event) => {
    const node = event.target.closest ? event.target.closest('[data-game-action]') : null;
    if (!node || node.disabled) return;
    const index = Number(node.getAttribute('data-game-index'));
    const action = node.getAttribute('data-game-action');
    switch (action) {
        case 'open': openGame(node.getAttribute('data-game')); break;
        case 'reader': openReaderGames(); break;
        case 'tale': startGame(gameRun.game, gamesState.tales[index]); break;
        case 'retry': startGame(gameRun.game, gameRun.tale); break;
        case 'back': gameBack(); break;
        case 'games': if (gameRun && gameRun.from === 'reader') gameBack(); else closeGame(); break;
        case 'other': gameBack(); break;
        case 'save': saveGame(); break;
        case 'answer': answerQuiz(index); break;
        case 'next': nextQuestion(); break;
        case 'size': if (index !== puzzleSize) { puzzleSize = index; renderPuzzle(); } break;
        case 'peek': peekPuzzle(); break;
        case 'tile': case 'slot': case 'hint': wordAction(action, index); break;
        case 'reload': loadGames(); break;
        case 'exchange': askExchange(node.getAttribute('data-reward')); break;
        case 'use-coupon': openTariffs('games', 'plans', { tariff: 'start' }); break;
        case 'rules': openGamesSheet({ kind: 'rules' }); break;
        case 'sheet-close': closeGamesSheet(); break;
        case 'lite-self': case 'lite-friend': { const r = rewardById('lite'); closeGamesSheet(); if (r) exchangeStars(r, action === 'lite-self' ? 'self' : 'friend'); break; }
        case 'lite-link': {
            const prize = gamesState.prizes.find(p => String(p.id) === node.getAttribute('data-prize'));
            if (prize && prize.link) openGamesSheet({ kind: 'link', link: prize.link, days: prize.days });
            break;
        }
        case 'link-telegram': sendLiteLink('telegram'); break;
        case 'link-copy': sendLiteLink('copy'); break;
        case 'tariffs': closeGame(); openTariffs('games'); break;
    }
});
document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && gamesSheet) closeGamesSheet(); });
