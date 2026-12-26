// =====================================================================
// КОРОТКАЯ АНКЕТА НОВИЧКА (26.12.2026)
//
// Один экран до первой сказки: сколько детей → у каждого имя и пол в одной строке → язык сказок → два согласия.
// Число детей спрашиваем первым, чтобы имена всех детей не вписывали в одно поле. Имя родителя сервер берёт из Telegram,
// кем он приходится ребёнку и возраст можно добавить позже в «Моём профиле».
// После кнопки: анкета → профили детей → первая сказка каждому ребёнку. Один ребёнок — сразу читалка, несколько — список
// «Сказки готовы!». Время вечерней сказки спрашиваем, когда человек закрыл первую сказку.
// Помощники (api, tr, el, icon, loadProfile, openReader…) — из app.js; файл подключается до него.
// =====================================================================
const START_MAX_KIDS = 5;          // больше кнопок в ряд не ставим, даже если тариф позволит
const START_SPLIT_DELAY_MS = 250;  // подсказка не должна сдвинуть кнопку, на которую человек уже нажимает
// Двойные имена, которые пишут через пробел: «Мухаммад Али», «Абу Бакр». Подсказку «это двое детей?» для них не показываем
const START_DOUBLE_NAMES = ['мухаммад', 'мухаммед', 'муҳаммад', 'магомед', 'абу', 'умму', 'нур', 'анна', 'muhammad', 'muhammed', 'mohammed', 'muxammad', 'abu', 'ummu', 'nur', 'anna'];
const START_JOIN_WORDS = ['и', 'ва', 'va', 'and', 'hamda'];

let startCount = 0;                // 0 — ещё не выбрали
let startLang = null;              // язык сказок; null — как язык приложения
let startRows = [];                // [{ node, guard, gender, sepTyped, oneName }]
let startBusy = false;             // анкета отправляется: экран не переключаем, пока сказки не готовы (loadProfile)
let startStories = null;           // сказки для списка «Сказки готовы!»
let startAskTime = false;          // закроют сказку — спросить время вечерней сказки

function startMaxKids() { return Math.max(1, Math.min(START_MAX_KIDS, maxChildren || 1)); }
function startTaleLang() { return startLang || currentLang; }
// Обещать ли первую сказку сразу: вернувшийся после удаления аккаунта мог её уже получить
function startPromisesTale() { return !(profileData && profileData.first_story && profileData.first_story.on_signup === false); }

function startKidMarkup(n) {
    const gender = (code, name, key) => `<button type="button" class="reg-role start-gender" data-start-gender="${code}" aria-pressed="false">${icon(name)}<span>${escapeHtml(tr(key))}</span></button>`;
    return `
        <div class="start-kid" data-start-kid="${n}">
            <div class="start-kid__line">
                <div class="start-kid__name"><input type="text" class="reg-input" maxlength="40" autocomplete="off" autocapitalize="words" enterkeyhint="done"></div>
                ${gender('F', 'girl', 'btn_girl')}${gender('M', 'boy', 'btn_boy')}
            </div>
            <div class="start-split" role="status" hidden></div>
        </div>`;
}
function bindStartRow(node) {
    const input = node.querySelector('input');
    const row = { node, input, gender: '', sepTyped: false, oneName: '', byLang: {}, guard: null, timer: null };
    if (window.NameScript) {
        row.guard = NameScript.bind(input, { getLang: startTaleLang, uiLang: () => currentLang, t: (key, params) => tr('name_' + key, params) });
        // Подсказке об алфавите в узком поле тесно: переносим её под всю строку
        const hint = node.querySelector('.name-script-box');
        if (hint) node.insertBefore(hint, node.querySelector('.start-split'));
    }
    // Запятую и «/» поле сразу стирает (name-script.js), поэтому запоминаем, что их вводили
    input.addEventListener('beforeinput', (event) => {
        if (event && typeof event.data === 'string' && /[,;\/&+|\\\n]/.test(event.data)) row.sepTyped = true;
    });
    input.addEventListener('input', () => {
        if (!input.value.trim()) row.sepTyped = false;
        row.byLang = {};
        if (!startSplitNames(row)) hideStartSplit(row);
    });
    input.addEventListener('blur', () => {
        clearTimeout(row.timer);
        row.timer = setTimeout(() => renderStartSplit(row), START_SPLIT_DELAY_MS);
    });
    input.addEventListener('keydown', (event) => { if (event.key === 'Enter') input.blur(); });
    return row;
}

// ---------------------------------------------------------------- два имени в одном поле
// Имена, если в поле похоже на нескольких детей: { names, sure }; sure — перечислили через запятую или «и», одно имя тут быть не может
function startSplitNames(row) {
    const value = row.input.value.trim();
    if (!value || !window.NameScript) return null;
    const several = NameScript.severalNames(value, startTaleLang());
    const names = value.split(/[\s,;\/&+|\\]+/).filter(word => word && !START_JOIN_WORDS.includes(word.toLowerCase()));
    if (names.length < 2) return null;
    const sure = several.joined || row.sepTyped;
    if (!sure && (row.oneName === value || names.some(word => START_DOUBLE_NAMES.includes(word.toLowerCase())))) return null;
    return { names, sure };
}
function hideStartSplit(row) {
    const box = row.node.querySelector('.start-split');
    if (box) { box.hidden = true; box.innerHTML = ''; }
}
// Возвращает true, если вопрос показан (на него нужно ответить до отправки)
function renderStartSplit(row) {
    const box = row.node.querySelector('.start-split');
    const found = startSplitNames(row);
    if (!box || !found || startBusy || startMaxKids() < 2) { hideStartSplit(row); return false; }
    const names = found.names.slice(0, startMaxKids()).map(name => `<b>${escapeHtml(name)}</b>`);
    const list = names.length > 1 ? names.slice(0, -1).join(', ') + ' ' + escapeHtml(tr('start_and')) + ' ' + names[names.length - 1] : names[0];
    box.innerHTML = `
        <p>${escapeHtml(tr('start_split_text')).replace('{names}', list)}</p>
        <div class="start-split__btns">
            <button type="button" data-start-split="yes">${escapeHtml(tr('start_split_yes'))}</button>
            ${found.sure ? '' : `<button type="button" class="start-split__no" data-start-split="no">${escapeHtml(tr('start_split_no'))}</button>`}
        </div>`;
    box.hidden = false;
    return true;
}
// «Да, разделить»: первое имя остаётся, следующие — в свободные строки; не хватает строк — увеличиваем число детей
function splitStartRow(row) {
    const found = startSplitNames(row);
    if (!found) return hideStartSplit(row);
    const rest = found.names.slice(1);
    setStartName(row, found.names[0]);
    for (const name of rest) {
        let free = startRows.slice(0, startCount).find(r => r !== row && !r.input.value.trim());
        if (!free) {
            if (startCount >= startMaxKids()) break;
            setStartCount(startCount + 1);
            free = startRows[startCount - 1];
        }
        setStartName(free, name);
    }
}
// Сменили язык сказок: имя сразу переписываем нужным алфавитом («Амина» → «Amina»), человек видит результат и может поправить.
// Прежнее написание помним: вернёт язык — вернётся и оно
function convertStartName(row, from, to) {
    const value = row.input.value.trim();
    if (!value || from === to || !window.NameScript || !NameScript.hasForeign(value, to)) return;
    row.byLang[from] = value;
    const next = row.byLang[to] || NameScript.transliterate(value, to);
    if (next) row.input.value = next;
    if (row.oneName === value) row.oneName = row.input.value;
    if (row.guard) row.guard.recheck();
}
function setStartName(row, name) {
    row.input.value = name;
    row.sepTyped = false;
    row.oneName = '';
    row.byLang = {};
    if (row.guard) row.guard.recheck();
    hideStartSplit(row);
}

// ---------------------------------------------------------------- экран
function setStartCount(count) {
    startCount = count;
    const box = el('startKids');
    if (!box) return;
    while (startRows.length < count) {
        box.insertAdjacentHTML('beforeend', startKidMarkup(startRows.length + 1));
        startRows.push(bindStartRow(box.lastElementChild));
    }
    renderStartForm();
}
// Тексты и выбранные кнопки; введённые имена не трогаем
function renderStartForm() {
    const promise = startPromisesTale();
    setText('modalTitle', tr('start_title'));
    setText('modalSub', tr(promise ? 'start_sub' : 'modalSub'));
    setRegLabel('labelStartCount', tr('start_count'));
    setRegLabel('labelStartLang', tr('label_lang'));

    const counts = el('startCount');
    if (counts) {
        counts.innerHTML = Array.from({ length: startMaxKids() }, (_, i) => i + 1).map(n =>
            `<button type="button" class="reg-role start-pick${n === startCount ? ' is-on' : ''}" data-start-count="${n}" aria-pressed="${n === startCount}">${n}</button>`).join('');
        counts.style.gridTemplateColumns = `repeat(${startMaxKids()}, 1fr)`;
    }
    const langs = el('startLang');
    if (langs) {
        const order = ['uz', 'ru', 'en'];
        const titles = { uz: "O'zbekcha", ru: 'Русский', en: 'English' };
        langs.innerHTML = order.map(code =>
            `<button type="button" class="reg-role start-pick${code === startTaleLang() ? ' is-on' : ''}" data-start-lang="${code}" aria-pressed="${code === startTaleLang()}">${titles[code]}</button>`).join('');
    }
    startRows.forEach((row, i) => {
        row.node.hidden = i >= startCount;
        const placeholder = tr(startCount > 1 ? 'start_name_n' : 'start_name', { n: i + 1 });
        row.input.placeholder = placeholder;
        row.input.setAttribute('aria-label', placeholder);
        row.node.querySelectorAll('[data-start-gender]').forEach(button => {
            const on = button.getAttribute('data-start-gender') === row.gender;
            button.classList.toggle('is-on', on);
            button.setAttribute('aria-pressed', String(on));
            button.querySelector('span').innerText = tr(button.getAttribute('data-start-gender') === 'F' ? 'btn_girl' : 'btn_boy');
        });
        if (row.guard) row.guard.refresh();
    });
    setText('startBtnText', startBusy ? tr('start_busy') : !promise ? tr('start_btn_continue') : tr(startCount > 1 ? 'start_btn_many' : 'start_btn_one'));
    toggleStartBtn();
}
function toggleStartBtn() {
    const button = el('startBtn');
    if (button) button.disabled = startBusy || !(el('cbPrivacy') && el('cbPrivacy').checked && el('cbOffer') && el('cbOffer').checked);
}
document.addEventListener('click', (event) => {
    const node = event.target.closest ? event.target.closest('[data-start-count],[data-start-lang],[data-start-gender],[data-start-split],[data-start-action]') : null;
    if (!node) return;
    const action = node.getAttribute('data-start-action');
    if (action === 'read') { readStartStory(node.getAttribute('data-story-id')); return; }
    if (action === 'home') { finishStart(); return; }
    if (startBusy) return;
    haptic('select');
    if (node.hasAttribute('data-start-count')) {
        const first = !startCount;
        setStartCount(Number(node.getAttribute('data-start-count')));
        if (first && startRows[0]) startRows[0].input.focus();
    } else if (node.hasAttribute('data-start-lang')) {
        const before = startTaleLang();
        startLang = node.getAttribute('data-start-lang');
        startRows.forEach(row => convertStartName(row, before, startLang));
        renderStartForm();
    } else {
        const row = startRows.find(r => r.node.contains(node));
        if (!row) return;
        if (node.hasAttribute('data-start-gender')) { row.gender = node.getAttribute('data-start-gender'); renderStartForm(); }
        else if (node.getAttribute('data-start-split') === 'yes') splitStartRow(row);
        else { row.oneName = row.input.value.trim(); hideStartSplit(row); }
    }
});

// ---------------------------------------------------------------- отправка
// Читает строки: { items } или { error } (текст для окна) или { ask: row } (нужно ответить на вопрос под строкой)
function collectStartForm() {
    if (!startCount) return { error: tr('start_alert_count') };
    const items = [];
    const language = startTaleLang();
    for (const [i, row] of startRows.slice(0, startCount).entries()) {
        let name = row.input.value.trim();
        if (!name) return { error: startCount > 1 ? tr('start_alert_name_n', { n: i + 1 }) : tr('alert_enter_child_name'), focus: row };
        if (renderStartSplit(row)) return { ask: row };
        if (window.NameScript) {
            const checked = NameScript.check(name, language);
            if (checked.foreign) {
                if (row.guard) row.guard.recheck();
                return { error: nameHintText(language) };
            }
            if (!checked.text) return { error: tr('alert_enter_child_name'), focus: row };
            name = checked.text;
        }
        if (!row.gender) return { error: tr('start_alert_gender', { name: name.slice(0, 40) }) };
        items.push({ name, gender: row.gender, language });
    }
    return { items };
}
// Дети, которых ещё нет в профиле: повтор после обрыва связи и ребёнок из подарка сказки не должны задвоиться
function startMissingKids(items) {
    const left = allChildren.slice();
    return items.filter(item => {
        const at = left.findIndex(child => child.gender === item.gender && child.language === item.language
            && (window.NameScript ? NameScript.sameName(child.name, item.name) : child.name === item.name));
        if (at < 0) return true;
        left.splice(at, 1);
        return false;
    });
}
async function submitStartForm() {
    if (startBusy) return;
    const collected = collectStartForm();
    if (collected.ask) {
        const node = collected.ask.node;
        try { node.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) { /* старый WebView */ }
        return;
    }
    if (collected.error) {
        showAlert(collected.error);
        if (collected.focus) collected.focus.input.focus();
        return;
    }
    if (!el('cbPrivacy').checked || !el('cbOffer').checked) return showAlert(tr('alert_accept_terms'));

    startBusy = true;
    renderStartForm();
    let saved;
    let limited = false;
    try {
        saved = await api('/api/app/parent', { method: 'POST', body: { short: true, agreedPrivacy: true, agreedOffer: true, language: currentLang } });
        await loadProfile();
        for (const body of startMissingKids(collected.items)) {
            if (allChildren.length >= maxChildren) { limited = true; break; }
            const added = await api('/api/app/children', { method: 'POST', body });
            allChildren = allChildren.concat(added && added.child ? [added.child] : [body]);
        }
    } catch (err) {
        // Анкета остаётся на экране: нажмут ещё раз — уже сохранённое не задвоится
        console.error(err);
        startBusy = false;
        renderStartForm();
        showAlert(err.code === 'CHILD_NAME_SCRIPT' ? nameHintText(startTaleLang()) : (err.message || tr('error_generic')));
        return;
    }

    // Сказка с сайта ждала профиль ребёнка — открываем её; первые сказки сразу тогда не нужны (сервер их и не предложит)
    let demo = null;
    let stories = [];
    let sent = true;
    try {
        siteDemoClaimChecked = false;
        demo = await claimPendingSiteDemo();
        if (!demo && profileData.first_story && profileData.first_story.available) {
            const given = await api('/api/app/first-story', { method: 'POST', body: { all: true } });
            stories = given.stories || [];
            sent = given.sent !== false;
        }
    } catch (err) {
        console.error(err);           // сказка не ушла: в приложении останется карточка «Первая сказка»
    }
    startBusy = false;
    try {
        await loadProfile();          // теперь показывает приложение
    } catch (err) {
        console.error(err);
        showLoadError(err);
        return;
    }
    renderStartForm();
    if (limited) showAlert(tr('start_limit', { max: maxChildren }));

    if (demo && demo.storyId) {
        switchAppTab('stories');
        startAskTime = true;
        await openReader(demo.storyId);
    } else if (saved && Array.isArray(saved.gifts) && saved.gifts.length) {
        // Пришёл по ссылке подарка: сначала показываем подаренную сказку, его собственные уже во вкладке «Сказки»
        switchAppTab('stories');
        giftState.part = 'received';
        setGiftView('gifts');
    } else if (stories.length) {
        if (stories.length === 1) {
            const story = stories[0];
            firstStoryResult = { storyId: story.story_id, childName: story.child_name, childNameGen: story.child_name_genitive, sent };
            renderFirstStory();
            startAskTime = true;
            switchAppTab('home');
            await openReader(story.story_id);
            if (!currentStory) startAskTime = false;     // сказка не открылась — карточка «Читать сейчас» на главной
        } else {
            startStories = { items: stories, sent, read: new Set() };
            renderStartReady();
        }
    } else {
        // Первой сказки нет (уже получал раньше) или она не ушла: показываем детей и прежнее окно
        switchAppTab('kids');
        offerFirstStoryAfterFirstChild();
    }
}
window.submitStartForm = submitStartForm;

// ---------------------------------------------------------------- «Сказки готовы!»
function renderStartReady() {
    const screen = el('startReady');
    if (!screen) return;
    if (!startStories) { screen.style.display = 'none'; return; }
    setText('startReadyTitle', tr('start_ready_title'));
    setText('startReadyText', tr('start_ready_text') + (taleNext() ? ' ' + tr('start_ready_next') : ''));
    setText('startReadyNote', startStories.sent ? '' : tr('start_ready_unsent'));
    setText('startReadyHome', tr('start_ready_home'));
    const list = el('startReadyList');
    if (list) {
        list.innerHTML = startStories.items.map(story => {
            const name = currentLang === 'ru' && story.child_name_genitive ? story.child_name_genitive : story.child_name;
            const read = startStories.read.has(String(story.story_id));
            return `
            <button type="button" class="start-tale${read ? ' is-read' : ''}" data-start-action="read" data-story-id="${escapeHtml(story.story_id)}">
                ${icon(read ? 'check-star' : 'tales')}
                <span class="start-tale__text"><b>${escapeHtml(tr('start_ready_for', { name }))}</b><small>${escapeHtml(story.title || '')}</small></span>
                <span class="start-tale__btn">${escapeHtml(tr('start_ready_read'))}</span>
            </button>`;
        }).join('');
    }
    screen.style.display = 'block';
}
async function readStartStory(storyId) {
    if (!startStories || !storyId) return;
    hide('startReady');                            // список лежит поверх читалки
    await openReader(storyId);
    if (!currentStory) renderStartReady();         // не открылась (связь) — возвращаем список
}
// «На главную»: дальше обычное приложение, но сначала — вопрос о времени вечерней сказки
function finishStart() {
    startStories = null;
    hide('startReady');
    switchAppTab('home');
    askStartTime();
}
function askStartTime() {
    startAskTime = false;
    firstStoryPromptTale = false;
    if (firstStoryPromptShown || !taleTimes().length) { maybeShowTaleOffer(); return; }
    firstStoryPromptAfterTale = true;
    openFirstStoryPrompt();
}
// Читалку закрыли (app.js, closeReader). true — что показать дальше, решили здесь
function startAfterReader(storyId) {
    if (startStories) {
        if (storyId) startStories.read.add(String(storyId));
        renderStartReady();
        return true;
    }
    if (startAskTime) { askStartTime(); return true; }
    return false;
}
