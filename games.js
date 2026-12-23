// =====================================================================
// ВКЛАДКА «ИГРЫ»: «Загадки Шахерезады» (23.12.2026)
//
// Три вопроса по последней сказке каждого ребёнка. Ошибка — подсказка и ещё попытка, проиграть нельзя.
// Прошли — звезда (одна в день на семью), семь звёзд меняются на озвучку. Кому игра доступна, часы игры, звёзды и приз
// решает сервер (GET /api/app/games, POST …/finish, POST …/claim); здесь только показ.
// Вкладка видна, когда сервер прислал в профиле games.available. Помощники (api, tr, icon, openTariffs…) — из app.js.
// =====================================================================
const GAME_SKY = [[18, 34], [58, 22], [94, 36], [130, 48], [140, 84], [196, 92], [206, 50]];   // семь звёзд Большой Медведицы
const GAME_SKY_LINES = [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [6, 3]];

let gamesState = null;       // ответ сервера
let gamesFailed = false;
let gamesBusy = false;
let gameRun = null;          // открытая игра: { tale, index, wrong: Set, solved, result, saveFailed }

function gamesAvailable() { return !!(profileData && profileData.games && profileData.games.available); }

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
        gamesFailed = !gamesState;
    }
    renderGames();
}

// Созвездие: горит столько звёзд, сколько собрано; fresh — последняя только что зажглась
function gameSkyMarkup(stars, fresh) {
    const lines = GAME_SKY_LINES.map(([a, b]) => {
        const lit = a < stars && b < stars;
        return `<line x1="${GAME_SKY[a][0]}" y1="${GAME_SKY[a][1]}" x2="${GAME_SKY[b][0]}" y2="${GAME_SKY[b][1]}"${lit ? ' class="is-lit"' : ''}/>`;
    }).join('');
    const dots = GAME_SKY.map(([x, y], i) => `<use href="#i-star-fill" xlink:href="#i-star-fill" x="${x - 11}" y="${y - 11}" width="22" height="22" class="${i < stars ? 'is-lit' : ''}${fresh && i === stars - 1 ? ' is-fresh' : ''}"/>`).join('');
    return `<svg class="game-sky" viewBox="0 0 224 112" role="img" aria-label="${escapeHtml(tr('games_stars', { n: stars, goal: GAME_SKY.length }))}">${lines}${dots}</svg>`;
}

function gamePrizeMarkup(st) {
    const button = (action, label) => `<button type="button" class="primary-btn game-prize__btn" data-game-action="${action}"${gamesBusy ? ' disabled' : ''}>${escapeHtml(label)}</button>`;
    let note = tr('games_prize_collecting'), action = '';
    if (st.prize === 'ready') { note = tr('games_prize_ready'); action = button('claim', tr('games_claim')); }
    else if (st.prize === 'tariff') { note = tr('games_prize_tariff'); action = button('tariffs', tr('games_choose_tariff')); }
    else if (st.prize === 'month_limit') note = tr('games_prize_month');
    else if (st.access === 'trial') note = tr('games_prize_trial');
    return `
        <div class="glass-panel game-prize">
            ${gameSkyMarkup(st.stars)}
            <div class="game-prize__count">${escapeHtml(tr('games_stars', { n: st.stars, goal: st.goal }))}</div>
            <p class="game-prize__note">${escapeHtml(note)}</p>
            ${action}
        </div>`;
}

function gameTaleMarkup(tale, index, st) {
    const image = safeUrl(tale.image_url);
    const playable = Array.isArray(tale.questions);
    let foot;
    if (!tale.ready) foot = `<p class="game-tale__note">${escapeHtml(tr('games_not_ready'))}</p>`;
    else if (!playable) foot = '';
    else foot = `<button type="button" class="${tale.done ? 'game-tale__again' : 'primary-btn game-tale__play'}" data-game-action="play" data-game-index="${index}">${escapeHtml(tr(tale.done ? 'games_again' : 'games_play'))}</button>`;
    return `
        <div class="glass-panel game-tale">
            ${image ? `<img class="game-tale__img" src="${escapeHtml(image)}" alt="" loading="lazy">` : ''}
            <div class="game-tale__body">
                <div class="game-tale__title">${escapeHtml(tale.title)}</div>
                <div class="game-tale__child">${escapeHtml(tale.child_name)}${tale.done ? ` · <span class="game-tale__done">${iconText('check-star', tr('games_done'))}</span>` : ''}</div>
                ${foot}
            </div>
        </div>`;
}

function renderGames() {
    setText('lblTabGames', tr('tab_games'));
    setText('pageTitleGames', tr('tab_games'));
    const box = el('gamesContent');
    if (!box) return;
    if (gamesFailed) {
        box.innerHTML = `<p class="empty-note">${escapeHtml(tr('error_load'))}</p><button type="button" class="primary-btn" data-game-action="reload">${escapeHtml(tr('btn_retry'))}</button>`;
        return;
    }
    const st = gamesState;
    if (!st) { box.innerHTML = '<div class="loader-container"><div class="spinner"></div></div>'; return; }

    const demo = st.access === 'demo' || st.access === 'locked';
    let notice = '';
    if (st.access === 'locked') {
        notice = `<div class="glass-panel game-notice">${icon('lock', 'ic--gold')}<p>${escapeHtml(tr('games_locked'))}</p><button type="button" class="primary-btn" data-game-action="tariffs">${escapeHtml(tr('games_choose_tariff'))}</button></div>`;
    } else if (!st.open) {
        notice = `<div class="glass-panel game-notice">${icon('moon', 'ic--gold')}<p>${escapeHtml(tr('games_closed', { from: st.open_hour, to: st.close_hour }))}</p></div>`;
    }
    const tales = st.tales.length ? st.tales.map((t, i) => gameTaleMarkup(t, i, st)).join('') : `<p class="empty-note">${escapeHtml(tr('games_no_tales'))}</p>`;
    box.innerHTML = `
        ${demo ? '' : gamePrizeMarkup(st)}
        <h2 class="section-title">${iconText('sparkles', tr('games_quiz_title'))}</h2>
        <p class="game-intro">${escapeHtml(tr(st.access === 'demo' ? 'games_quiz_demo' : 'games_quiz_sub'))}</p>
        ${notice}
        ${st.access === 'locked' ? '' : tales}`;
}

// ---------- игра ----------
function openGame(index) {
    const tale = gamesState && gamesState.tales[index];
    if (!tale || !Array.isArray(tale.questions)) return;
    gameRun = { tale, index: 0, wrong: new Set(), solved: false, result: null, saveFailed: false };
    show('gameScreen', 'flex');
    document.body.style.overflow = 'hidden';
    showTelegramBack();
    renderGame();
}
function closeGame() {
    if (!gameRun) return;
    const finished = gameRun.result || gameRun.saveFailed;
    gameRun = null;
    hide('gameScreen');
    document.body.style.overflow = 'auto';
    hideTelegramBack();
    if (finished) loadGames();
}

function renderGame() {
    if (!gameRun) return;
    setIconText('gameBackBtn', 'back', tr('tariff_back'));
    setText('gameHeaderTitle', tr('games_quiz_title'));
    const box = el('gameContent');
    const { tale, index, wrong, solved, result, saveFailed } = gameRun;
    const total = tale.questions.length;

    if (index >= total) {
        const button = (action, label) => `<button type="button" class="primary-btn" data-game-action="${action}">${escapeHtml(label)}</button>`;
        if (saveFailed) { box.innerHTML = `<div class="game-finish"><h1>${escapeHtml(tr('games_finish_title'))}</h1><p>${escapeHtml(tr('games_save_failed'))}</p>${button('save', tr('btn_retry'))}</div>`; return; }
        if (!result) { box.innerHTML = '<div class="loader-container"><div class="spinner"></div></div>'; return; }
        const demo = gamesState.access === 'demo';
        const title = result.star_added ? tr('games_finish_star') : tr('games_finish_title');
        let text = tr('games_finish_no_star');
        if (demo) text = tr('games_finish_demo');
        else if (result.stars >= gamesState.goal) text = tr('games_finish_all');
        else if (result.star_added) text = tr('games_finish_next');
        box.innerHTML = `
            <div class="game-finish">
                ${demo ? icon('sparkles', 'ic--gold game-finish__icon') : gameSkyMarkup(Math.min(result.stars, gamesState.goal), result.star_added)}
                <h1>${escapeHtml(title)}</h1>
                <p>${escapeHtml(text)}</p>
                ${demo ? button('tariffs', tr('games_choose_tariff')) : button('close', tr('games_finish_btn'))}
            </div>`;
        return;
    }

    const q = tale.questions[index];
    const options = q.options.map((text, i) => {
        const state = solved && i === q.correct ? ' is-right' : wrong.has(i) ? ' is-wrong' : '';
        return `<button type="button" class="game-option${state}" data-game-action="answer" data-game-index="${i}"${solved || wrong.has(i) ? ' disabled' : ''}>${escapeHtml(text)}</button>`;
    }).join('');
    let feedback = '';
    if (solved) feedback = `<p class="game-feedback is-right">${iconText('check-star', tr('games_right'))}</p><button type="button" class="primary-btn" data-game-action="next">${escapeHtml(tr(index + 1 < total ? 'games_next' : 'games_finish_quiz'))}</button>`;
    else if (wrong.size) feedback = `<p class="game-feedback"><b>${escapeHtml(tr('games_hint'))}</b> ${escapeHtml(q.hint)}</p>`;
    box.innerHTML = `
        <div class="game-steps" aria-hidden="true">${tale.questions.map((_, i) => `<i class="${i < index || (i === index && solved) ? 'is-done' : i === index ? 'is-now' : ''}"></i>`).join('')}</div>
        <p class="game-step-text">${escapeHtml(tr('games_question', { n: index + 1, total }))} · ${escapeHtml(tale.title)}</p>
        <h1 class="game-question">${escapeHtml(q.q)}</h1>
        <div class="game-options">${options}</div>
        <div aria-live="polite">${feedback}</div>`;
}

function answerGame(option) {
    if (!gameRun || gameRun.solved) return;
    if (option === gameRun.tale.questions[gameRun.index].correct) { gameRun.solved = true; haptic('success'); }
    else { gameRun.wrong.add(option); haptic('select'); }
    renderGame();
}
function nextQuestion() {
    if (!gameRun || !gameRun.solved) return;
    Object.assign(gameRun, { index: gameRun.index + 1, wrong: new Set(), solved: false });
    if (gameRun.index >= gameRun.tale.questions.length) saveGame();
    else { renderGame(); el('gameScreen').scrollTop = 0; }
}
async function saveGame() {
    const run = gameRun;
    if (!run) return;
    run.saveFailed = false;
    renderGame();
    try {
        run.result = await api('/api/app/games/finish', { method: 'POST', body: { story_id: run.tale.story_id } });
        if (run.result.star_added) haptic('success');
    } catch (err) {
        console.error('Игры, итог:', err);
        run.saveFailed = true;
        // Время вышло или пришла новая сказка: повторять бесполезно, возвращаемся к списку
        if (gameRun === run && err.status >= 400 && err.status < 500) { closeGame(); showAlert(err.message); return; }
    }
    if (gameRun === run) renderGame();
}

async function claimGamePrize() {
    if (gamesBusy) return;
    gamesBusy = true;
    renderGames();
    try {
        await api('/api/app/games/claim', { method: 'POST', body: {} });
        haptic('success');
        showAlert(tr('games_claimed'));
        loadProfile().catch(err => console.error('Профиль после приза:', err));   // остаток озвучек на «Главной»
    } catch (err) {
        showAlert(err.message || tr('error_generic'));
    }
    gamesBusy = false;
    await loadGames();
}

document.addEventListener('click', (event) => {
    const node = event.target.closest ? event.target.closest('[data-game-action]') : null;
    if (!node || node.disabled) return;
    const index = Number(node.getAttribute('data-game-index'));
    switch (node.getAttribute('data-game-action')) {
        case 'play': openGame(index); break;
        case 'answer': answerGame(index); break;
        case 'next': nextQuestion(); break;
        case 'save': saveGame(); break;
        case 'close': closeGame(); break;
        case 'claim': claimGamePrize(); break;
        case 'reload': loadGames(); break;
        case 'tariffs': closeGame(); openTariffs('games'); break;
    }
});
