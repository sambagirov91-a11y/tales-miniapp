// =====================================================================
// СКАЗКИ ШЕХЕРЕЗАДЫ — MINI APP
// Все данные идут через наш сервер (API_BASE) с подписью Telegram initData.
// Напрямую в Supabase мини-апп больше не ходит: так никто не сможет
// выдать себе подписку или прочитать чужие данные.
// =====================================================================
const API_BASE = 'https://scheherezade.uz';
// Бот поддержки (тот же, что в кнопках бота и на сайте)
const SUPPORT_BOT_URL = 'https://t.me/ScheherezadeSupport_bot';
// Фраза запуска навыка — одна на всё приложение (Алиса понимает только русский)
const ALICE_SKILL_PHRASE = '«Алиса, запусти навык Сказки Шехерезады»';

const tg = window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;
const initData = tg ? (tg.initData || '') : '';
if (tg) {
    try { tg.ready(); tg.expand(); } catch (e) { /* старые клиенты Telegram */ }
    // iPhone без кнопки «Домой»: нижние углы экрана скруглены, и крайние вкладки нижнего меню заходили на скругление (style.css → .ios-round)
    if (tg.platform === 'ios' && Math.max(screen.width, screen.height) >= 780) document.documentElement.classList.add('ios-round');
}
// Словари (на случай, если файл языка не загрузился, — пустые объекты)
const i18n_app = {
    ru: window.langRU || {},
    uz: window.langUZ || {},
    en: window.langEN || {}
};
let currentLang = detectInitialLang();
let allChildren = [];
let userStories = [];
let userExists = false;
let profileData = null;          // ответ /api/app/me
let maxChildren = 5;
let clockOffsetMs = 0;           // поправка на неверные часы телефона (по времени сервера)
let configUrls = { privacy_url: '', offer_url: '', about_url: '', promo_image_url: '', promo_link_url: '' };
let banners = [];
let promoTimerInterval = null;
let awaitingPayment = false;
let paymentSnapshot = null;
let currentStory = null;
// =====================================================================
// ВСПОМОГАТЕЛЬНОЕ
// =====================================================================
function detectInitialLang() {
    // Язык, выбранный в боте на первом экране (кнопка мини-аппа открывается с ?lang=uz), важнее языка Telegram:
    // у человека без аккаунта в базе языка ещё нет (17.11.2026)
    try {
        const fromUrl = String(new URLSearchParams(window.location.search).get('lang') || '').toLowerCase();
        if (['ru', 'uz', 'en'].includes(fromUrl)) return fromUrl;
    } catch (e) { /* без адреса — по языку Telegram */ }
    const code = String(tg && tg.initDataUnsafe && tg.initDataUnsafe.user ? tg.initDataUnsafe.user.language_code || '' : '').toLowerCase();
    if (code.startsWith('uz')) return 'uz';
    if (code.startsWith('en')) return 'en';
    return 'ru';
}
// Перевод с подстановкой: tr('tariff_extra_voiceover', { price: '14 500 сум' })
// Во сколько приходит вечерняя сказка: выбор родителя; сервер не прислал — 21:00
function taleTime() { return (profileData && profileData.user && profileData.user.tale_time) || '21:00'; }
// Ближайшая сказка словами: «сегодня в 21:00», «завтра в 20:30», «совсем скоро» (время прошло, а сказка ещё в пути).
// Пусто — сказка не придёт: доступа нет или он кончится раньше неё. Когда ждать, считает сервер (next_tale_at); часы — по Ташкенту.
const TASHKENT_MS = 5 * 3600 * 1000;
const TALE_LATE_MS = 80 * 60 * 1000;
function taleNext() {
    const now = Date.now();
    const at = profileData ? profileData.next_tale_at : undefined;
    if (at === null) return '';
    if (at === undefined) {   // сервер ещё не присылает — по времени из профиля
        const clock = new Date(now + TASHKENT_MS).toISOString().slice(11, 16);
        return clock < taleTimeToday() ? tr('tale_next_today', { time: taleTimeToday() }) : tr('tale_next_tomorrow', { time: taleTime() });
    }
    const ms = Date.parse(at);
    if (ms <= now && now - ms < TALE_LATE_MS) return tr('tale_next_soon');
    if (ms <= now) return tr('tale_next_tomorrow', { time: taleTime() });
    const local = (t) => new Date(t + TASHKENT_MS).toISOString();
    return tr(local(ms).slice(0, 10) === local(now).slice(0, 10) ? 'tale_next_today' : 'tale_next_tomorrow', { time: local(ms).slice(11, 16) });
}
// Текст и следом — когда ждать следующую сказку; ждать нечего — только текст
function withTaleNext(key, lineKey = 'tale_next_line') {
    return tr(key) + (taleNext() ? ' ' + tr(lineKey) : '');
}
// Сегодня может быть другое время: выбор поменяли вечером, и новое действует с завтра
function taleTimeToday() { return (profileData && profileData.user && profileData.user.tale_time_today) || taleTime(); }
function tr(key, vars) {
    const dict = i18n_app[currentLang] || {};
    let text = dict[key] !== undefined ? dict[key] : (i18n_app.ru[key] !== undefined ? i18n_app.ru[key] : '');
    // Время вечерней сказки семьи (его выбирают в профиле): {tale_time} — обычное, {tale_next} — когда ближайшая сказка
    if (text.indexOf('{tale_') !== -1) text = text.split('{tale_time}').join(taleTime()).split('{tale_next}').join(taleNext());
    if (vars) {
        Object.keys(vars).forEach(name => { text = text.split('{' + name + '}').join(vars[name]); });
    }
    return text;
}
function escapeHtml(value) {
    return String(value === null || value === undefined ? '' : value).replace(/[&<>"']/g, ch => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[ch]));
}
function safeUrl(value) {
    const url = String(value || '').trim();
    return /^https?:\/\//i.test(url) ? url : '';
}
function el(id) { return document.getElementById(id); }
function setText(id, text) { const node = el(id); if (node) node.innerText = text; }
// Иконки интерфейса — свои, в стиле «Шахерезады»: SVG-спрайт встроен в index.html (символы #i-…), без запросов к сети.
// Размер — 1em (растёт вместе с шрифтом контейнера), цвет — цвет текста (currentColor).
function icon(name, cls) {
    return `<svg class="ic${cls ? ' ' + cls : ''}" aria-hidden="true" focusable="false"><use href="#i-${name}" xlink:href="#i-${name}"></use></svg>`;
}
// Иконка + подпись (подпись экранируется)
function iconText(name, text, cls) { return icon(name, cls) + `<span>${escapeHtml(text)}</span>`; }
function setIconText(id, name, text) { const node = el(id); if (node) node.innerHTML = iconText(name, text); }
function setPlaceholder(id, text) { const node = el(id); if (node) node.placeholder = text; }
function show(id, display) { const node = el(id); if (node) node.style.display = display || 'block'; }
function hide(id) { const node = el(id); if (node) node.style.display = 'none'; }

function localeTag() {
    return currentLang === 'en' ? 'en-GB' : (currentLang === 'uz' ? 'uz-UZ' : 'ru-RU');
}
function formatPrice(tiyin) {
    const sum = Math.round(Number(tiyin) / 100);
    const number = new Intl.NumberFormat(currentLang === 'en' ? 'en-GB' : 'ru-RU').format(sum);
    return `${number} ${tr('currency')}`;
}
function formatDate(iso, options) {
    try {
        const text = new Date(iso).toLocaleDateString(localeTag(), options || { day: 'numeric', month: 'long', year: 'numeric' });
        // В русском формате дата заканчивается на «г.», а в наших фразах после даты уже стоит точка
        return options ? text : text.replace(/\s?г\.$/, '');
    } catch (e) {
        return new Date(iso).toLocaleDateString('ru-RU', options);
    }
}
// «2 января» / «2-yanvar» / «2 January» по ташкентскому времени. Узбекские месяцы — свои: не у каждого телефона есть их названия («M01 2»)
const UZ_MONTHS = ['yanvar', 'fevral', 'mart', 'aprel', 'may', 'iyun', 'iyul', 'avgust', 'sentyabr', 'oktyabr', 'noyabr', 'dekabr'];
function formatDayMonth(iso) {
    const ms = new Date(iso).getTime();
    if (!Number.isFinite(ms)) return '';
    if (currentLang === 'uz') {
        const d = new Date(ms + TASHKENT_MS);
        return `${d.getUTCDate()}-${UZ_MONTHS[d.getUTCMonth()]}`;
    }
    return formatDate(iso, { day: 'numeric', month: 'long', timeZone: 'Asia/Tashkent' });
}
function serverNow() { return Date.now() + clockOffsetMs; }
function showAlert(message, always) {
    // Окно обязательного принятия документов открыто: сообщения от фоновых запросов за ним не нужны (always — важное, например «не сохранилось»)
    if (typeof termsForced !== 'undefined' && termsForced && !always) return;
    try {
        if (tg && tg.showAlert) { tg.showAlert(message); return; }
    } catch (e) { /* например, уже открыт другой попап */ }
    alert(message);
}
function showConfirm(message) {
    return new Promise(resolve => {
        try {
            if (tg && tg.showConfirm) { tg.showConfirm(message, ok => resolve(!!ok)); return; }
        } catch (e) { /* fallback ниже */ }
        resolve(window.confirm(message));
    });
}
function openLink(url) {
    const link = safeUrl(url);
    if (!link) return;
    if (tg && tg.openLink) tg.openLink(link);
    else window.open(link, '_blank');
}
// ---------------------------------------------------------------------
// СПОСОБ ОПЛАТЫ (12.12.2026): сервер в ответе на любую ссылку оплаты (тариф, озвучка, пакет, подарок) присылает
// urls { payme, click } и providers — ссылки на одну и ту же сумму. Больше одной — окно «Выберите способ оплаты»;
// одна (Click на сервере не подключён) или старый сервер (только url) — сразу Payme, как раньше.
// Оплату ждём одинаково: после возврата в приложение статус перепроверяется, какая бы система ни была выбрана.
// ---------------------------------------------------------------------
const PAY_PROVIDERS = ['payme', 'click'];
let payMethodState = null;   // { urls, amount } — пока окно открыто
function paymentUrls(data) {
    const urls = {};
    const given = data && data.urls && typeof data.urls === 'object' ? data.urls : {};
    PAY_PROVIDERS.forEach(p => { const u = safeUrl(given[p]); if (u) urls[p] = u; });
    if (!urls.payme && safeUrl(data && data.url)) urls.payme = safeUrl(data.url);
    return urls;
}
function openPayment(data) {
    const urls = paymentUrls(data);
    const list = Object.keys(urls);
    const sheet = el('payMethodSheet');
    if (list.length < 2 || !sheet) { openLink(urls[list[0]] || (data && data.url)); return; }
    payMethodState = { urls, amount: Number(data.amount) || 0 };
    renderPayMethodSheet();
    sheet.hidden = false;
    document.body.classList.add('sheet-open');
    const panel = sheet.querySelector('.tariff-sheet__panel');
    if (panel) { try { panel.focus({ preventScroll: true }); } catch (e) { /* не страшно */ } }
    haptic('select');
}
function renderPayMethodSheet() {
    if (!payMethodState) return;
    setText('payMethodTitle', tr('pay_choose_title'));
    setText('payMethodSum', payMethodState.amount ? tr('pay_choose_sum', { price: formatPrice(payMethodState.amount) }) : '');
    setText('payMethodCancel', tr('pay_choose_cancel'));
    const close = el('payMethodClose');
    if (close) close.setAttribute('aria-label', tr('report_close'));
    document.querySelectorAll('#payMethodSheet [data-pay-provider]').forEach(btn => {
        btn.hidden = !payMethodState.urls[btn.getAttribute('data-pay-provider')];
    });
}
function closePayMethodSheet() {
    const sheet = el('payMethodSheet');
    if (sheet) sheet.hidden = true;
    payMethodState = null;
    // Под окном может оставаться открытым другое (окно тарифов) — тогда прокрутку страницы не возвращаем
    const otherOpen = Array.from(document.querySelectorAll('.tariff-sheet')).some(s => s.id !== 'payMethodSheet' && !s.hidden);
    if (!otherOpen) document.body.classList.remove('sheet-open');
}
document.addEventListener('click', (event) => {
    const node = event.target.closest('[data-pay-action]');
    if (!node) return;
    const action = node.getAttribute('data-pay-action');
    if (action === 'close') { closePayMethodSheet(); return; }
    if (action === 'pick' && payMethodState) {
        const url = payMethodState.urls[node.getAttribute('data-pay-provider')];
        closePayMethodSheet();
        if (url) openLink(url);
    }
});
document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && payMethodState) closePayMethodSheet(); });

// Ссылка из настроек на языке человека. Документы (политика, оферта) загружаются в админке по языкам:
// сервер отдаёт offer_url_ru / offer_url_uz / offer_url_en (и privacy_url_…); нет нужного языка — русский, затем старый ключ без языка.
function configLinkUrl(key) {
    const lang = ['ru', 'uz', 'en'].includes(currentLang) ? currentLang : 'ru';
    return configUrls[key + '_' + lang] || configUrls[key + '_ru'] || configUrls[key] || '';
}
// Ссылки из настроек (политика, оферта, баннер) — через data-атрибуты, без JS в разметке
document.addEventListener('click', (event) => {
    const configLink = event.target.closest('[data-config-link]');
    if (configLink) {
        event.preventDefault();
        openLink(configLinkUrl(configLink.getAttribute('data-config-link')));
        return;
    }
    const directLink = event.target.closest('[data-open-link]');
    if (directLink) {
        event.preventDefault();
        openLink(directLink.getAttribute('data-open-link'));
    }
});
// =====================================================================
// ЗАПРОСЫ К СЕРВЕРУ
// =====================================================================
class ApiError extends Error {
    constructor(message, status, code) {
        super(message);
        this.status = status;
        this.code = code;
        this.data = null;
    }
}
const ERROR_TEXT_KEYS = {
    NO_INIT_DATA: 'error_session',
    ACCOUNT_BLOCKED: 'error_blocked',
    CHILDREN_LIMIT: 'alert_children_limit',
    TARIFF_CHILDREN_LIMIT: 'error_tariff_children',
    CHILD_NAME_REQUIRED: 'alert_enter_child_name',
    PARENT_NAME_REQUIRED: 'alert_enter_parent_name',
    PARENT_ROLE_AGE: 'alert_parent_role_age',
    TERMS_REQUIRED: 'alert_accept_terms',
    TERMS_UPDATE_REQUIRED: 'termsRequiredError',
    LOCKED: 'paywall_text',
    MONTH_LIMIT: 'games_state_month_limit',
    NOT_ENOUGH_STARS: 'games_err_stars',
    PRICE_CHANGED: 'games_err_price',
    REWARD_OFF: 'games_err_off',
    GAME_OFF: 'games_err_game_off',
    GAMES_OFF: 'games_err_game_off',
    HAS_COUPON: 'games_state_has_coupon',
    COOLDOWN: 'games_err_cooldown',
    GIFT_FAILED: 'games_err_gift',
    GAMES_LOCKED: 'games_state_tariff',
    ALICE_CODE_NOT_FOUND: 'alice_code_not_found',
    NO_VOICEOVERS: 'audio_no_voiceovers',
    AUDIO_BUSY: 'audio_busy',
    AUDIO_FAILED: 'audio_error',
    AUDIO_QUEUED: 'audio_queued_desc',
    ACCOUNT_DELETED: 'account_deleted_error',
    RESTORE_TOO_LATE: 'account_restore_too_late',
    FIRST_STORY_DONE: 'first_story_err_done',
    NO_CHILDREN: 'first_story_need_child',
    NO_STORY: 'first_story_err_none',
    TOO_MANY: 'report_too_many',
    TOO_LONG: 'report_too_long',
    EMPTY_FRAGMENT: 'report_hint',
    NO_PLOT: 'gift_err_noplot',
    NO_TEMPLATE: 'gift_err_noplot',
    LANGUAGE_UNAVAILABLE: 'gift_err_lang',
    BAD_STATUS: 'gift_err_status',
    NAME_PURGED: 'gift_err_purged',
    BAD_EMAIL: 'email_err_bad',
    EMAIL_LIMIT: 'email_err_limit',
    EMAIL_LATER: 'email_err_later',
    EMAIL_FAILED: 'email_err_failed',
    EMAIL_OFF: 'email_err_failed',
    NETWORK: 'error_network'
};
async function api(path, options) {
    const method = (options && options.method) || 'GET';
    const body = options ? options.body : undefined;
    const headers = { 'X-Telegram-Init-Data': initData };
    if (body !== undefined) headers['Content-Type'] = 'application/json';

    async function tryFetch(base) {
        const url = (base ? String(base).replace(/\/$/, '') : '') + path;
        try {
            const res = await fetch(url, {
                method,
                headers,
                body: body !== undefined ? JSON.stringify(body) : undefined,
                credentials: 'same-origin'
            });
            return res;
        } catch (e) {
            return { ok: false, status: 0, _fetchError: e };
        }
    }

    let response = await tryFetch(API_BASE);

    if ((!response.ok && (response.status === 0 || response.status === 404 || response.status === 410)) && !path.startsWith('http')) {
        console.warn('API_BASE failed or returned 404; retrying relative path:', API_BASE + path);
        response = await tryFetch('');
    }

    let data = null;
    try { data = await response.json(); } catch (e) { /* не JSON */ }

    if (!response.ok || (data && data.success === false)) {
        const code = (data && data.code) || ('HTTP_' + (response.status || 0));
        const key = ERROR_TEXT_KEYS[code];
        const message = key ? tr(key, { max: maxChildren }) : tr('error_generic');
        const apiError = new ApiError(message, response.status, code);
        apiError.data = data || null;
        if (code === 'TERMS_UPDATE_REQUIRED') onTermsRequired();   // включили обязательное принятие, пока приложение было открыто: показываем окно
        throw apiError;
    }

    return data || {};
}
// ====================================================================
// ЭКРАНЫ: загрузка / «откройте в Telegram» / ошибка / анкета / приложение
// =====================================================================
function showScreen(name) {
    ['appLoader', 'openInTelegram', 'appError', 'accountDeleted', 'parentModal', 'mainAppContent'].forEach(hide);
    if (name === 'loading') show('appLoader', 'flex');
    if (name === 'openInTelegram') show('openInTelegram', 'flex');
    if (name === 'error') show('appError', 'flex');
    if (name === 'deleted') show('accountDeleted', 'flex');
    if (name === 'parent') show('parentModal');
    if (name === 'main') show('mainAppContent');
}
function showLoadError(err) {
    // Заблокированному админом: вместо «Повторить» — кнопка «Служба поддержки» (бот поддержки)
    const blocked = !!(err && err.code === 'ACCOUNT_BLOCKED');
    let text = tr('error_load');
    if (blocked) text = tr('error_blocked');
    else if (err && err.code === 'NO_INIT_DATA') text = tr('error_session');
    setText('appErrorText', text);
    setIconText('appErrorSupport', 'support', tr('btn_support'));
    if (blocked) { hide('appErrorRetry'); show('appErrorSupport', 'inline-block'); }
    else { show('appErrorRetry', 'inline-block'); hide('appErrorSupport'); }
    showScreen('error');
}
async function boot() {
    applyTheme();
    applyLanguage();

    if (!initData) {
        showScreen('openInTelegram');
        return;
    }
    showScreen('loading');
    loadAppConfig();
    if (ads) ads.load();

    try {
        await loadProfile();
    } catch (err) {
        console.error('Ошибка загрузки профиля:', err);
        showLoadError(err);
        return;
    }
    if (isAccountDeleted()) return; // экран «Аккаунт удалён» уже показан (loadProfile)
    // Если бот передал демо-сказку, после настройки профиля автоматически привязываем её
    // к совпадающему профилю ребёнка и запускаем штатную озвучку.
    const claimedDemo = await claimPendingSiteDemo();
    if (claimedDemo && claimedDemo.storyId) {
        const nextUrl = new URL(window.location.href);
        nextUrl.searchParams.set('story_id', claimedDemo.storyId);
        window.history.replaceState({}, '', nextUrl.toString());
    }
    const params = new URLSearchParams(window.location.search);
    const storyId = params.get('story_id');
    const profileReady = !!(profileData && profileData.user && profileData.user.profile_complete);
    // Вечернее сообщение семье с несколькими детьми: кнопка «Поделиться» передаёт сказки вечера (share_pick=id1,id2,…),
    // сначала спрашиваем, чьей сказкой поделиться. Сообщение «Тариф закончился» и напоминания об окончании
    // открывают сразу окно тарифов (open=tariffs). С 10.12.2026 такая кнопка несёт ещё метку сообщения (src) и личный
    // номер напоминания (rid): с ними уходят события «открыл тарифы» и «нажал Оплатить» и запрос ссылки на оплату.
    // «Озвучить сказку» в напоминании о продлении открывает список сказок (open=stories).
    // Параметры убираем, чтобы при перезагрузке окна не открывались снова.
    const sharePick = (params.get('share_pick') || '').split(',').map(s => s.trim()).filter(Boolean);
    const openParam = params.get('open');
    const srcParam = params.get('src') || '';
    const ridParam = params.get('rid') || '';
    const tariffParam = params.get('tariff') || '';      // какой тариф выделить в окне (бот предложил конкретный)
    if (sharePick.length || openParam || srcParam || ridParam || tariffParam) {
        const cleanUrl = new URL(window.location.href);
        cleanUrl.searchParams.delete('share_pick');
        cleanUrl.searchParams.delete('open');
        cleanUrl.searchParams.delete('src');
        cleanUrl.searchParams.delete('rid');
        cleanUrl.searchParams.delete('tariff');
        window.history.replaceState({}, '', cleanUrl.toString());
    }
    if (REMINDER_RID_RE.test(ridParam)) offerRid = ridParam;
    if (openParam === 'tariffs' && profileReady) {
        openTariffs(BOT_OFFER_SOURCES.includes(srcParam) ? srcParam : 'bot', null, { tariff: tariffParam });
    } else if (openParam === 'stories' && profileReady) {
        switchAppTab('stories');
    } else if (openParam === 'gifts' && profileReady) {
        switchAppTab('stories');
        setGiftView('gifts');
    } else if (sharePick.length && profileReady) {
        switchAppTab('stories');
        openSharePickSheet(sharePick);
    } else if (storyId && profileReady) {
        switchAppTab('stories');
        // Кнопка «Поделиться» под сказкой в боте открывает читалку сразу с окном «Поделиться» (share=1).
        // Параметр убираем, чтобы при перезагрузке окно не открывалось снова.
        const wantShare = params.get('share') === '1';
        if (wantShare) {
            const cleanUrl = new URL(window.location.href);
            cleanUrl.searchParams.delete('share');
            window.history.replaceState({}, '', cleanUrl.toString());
        }
        openReader(storyId, { share: wantShare });
    } else {
        openChildrenIfEmpty();
        maybeShowTaleOffer();      // сказку дочитали в прошлый раз и сразу закрыли приложение
    }
    subscribeReturnFromPayment();
}
async function retryBoot() {
    await boot();
}
// =====================================================================
// ТЕМА
// =====================================================================
function applyTheme() {
    if (localStorage.getItem('samba_theme') === 'light') document.body.classList.add('light-theme');
    updateThemeButton();
}

function updateThemeButton() {
    const light = document.body.classList.contains('light-theme');
    setIconText('themeToggleBtn', light ? 'sun' : 'moon', light ? tr('theme_day') : tr('theme_night'));
}

function toggleMiniAppTheme() {
    document.body.classList.toggle('light-theme');
    const isLight = document.body.classList.contains('light-theme');
    try { localStorage.setItem('samba_theme', isLight ? 'light' : 'dark'); } catch (e) { /* приватный режим */ }
    updateThemeButton();
}
// =====================================================================
// ПРОФИЛЬ
// =====================================================================
async function loadProfile() {
    const data = await api('/api/app/me');
    profileData = data;
    userExists = !!data.user;
    allChildren = data.children || [];
    maxChildren = (data.limits && data.limits.max_children) || 5;
    if (data.server_time) clockOffsetMs = new Date(data.server_time).getTime() - Date.now();

    if (data.user && data.user.bot_language) currentLang = data.user.bot_language;
    const langSelector = el('appLangSelector');
    if (langSelector) langSelector.value = currentLang;

    applyLanguage();

    // Аккаунт удалён по просьбе пользователя: только срок и кнопка «Восстановить аккаунт»
    if (isAccountDeleted()) {
        renderAccountDeleted();
        return;
    }

    if (!data.user || !data.user.profile_complete) {
        renderStartForm();
        showScreen('parent');
    } else if (!startBusy) {     // анкета ещё отправляется: её экран остаётся, пока не готовы первые сказки (start-form.js)
        showScreen('main');
    }

    updateStatusUI();
    updateAliceUI(!!(data.user && data.user.alice_connected));
    renderChildren();
    renderParentCard();
    renderTariffCard();
    renderFirstStory();
    if (typeof updateGamesTab === 'function') updateGamesTab();   // вкладка «Игры» — games.js; без него приложение работает как раньше
    loadStoryGift();
    maybeShowTermsModal();
}
// Привязка сказки, созданной на сайте. Токен не нужен: сервер связывает pending-сессию
// с Telegram ID из проверенного initData и разрешает только принадлежащие пользователю профили.
let siteDemoClaimChecked = false;
async function claimPendingSiteDemo() {
    if (siteDemoClaimChecked || !initData || !profileData || !profileData.user ||
        !profileData.user.profile_complete || !Array.isArray(allChildren)) return null;
    siteDemoClaimChecked = true;
    let hadMismatch = false;
    let mismatchSessionId = null;
    const childrenToTry = allChildren.length ? allChildren : [null];
    for (const child of childrenToTry) {
        try {
            const result = await api('/api/site-story-demo/claim', {
                method: 'POST',
                body: child ? { childId: child.id } : {}
            });
            if (result && result.success && result.story_id) {
                const statusKey = result.voiceover_status === 'no_balance'
                    ? 'site_demo_no_voiceovers'
                    : result.voiceover_status === 'retry_needed'
                        ? 'site_demo_audio_retry'
                        : 'site_demo_audio_queued';
                showAlert(result.voiceover_status === 'not_requested' ? tr('site_demo_saved') : tr(statusKey));
                return { storyId: result.story_id, status: result.voiceover_status };
            }
        } catch (err) {
            if (err && err.code === 'DEMO_NOT_FOUND') return null;
            if (err && err.code === 'CHILDREN_LIMIT') {
                const max = Number(err.data && err.data.max_children) || maxChildren;
                const current = Number(err.data && err.data.current_children);
                const currentText = Number.isFinite(current) ? current : allChildren.length;
                showAlert(tr('site_demo_children_limit', { max, count: currentText }));
                return null;
            }
            if (err && err.code === 'CHILD_MISMATCH') {
                hadMismatch = true;
                mismatchSessionId = (err.data && err.data.demo_session_id) || mismatchSessionId;
                continue;
            }
            if (err && err.code === 'ALREADY_CLAIMED') return null;
            console.error('Не удалось привязать сказку с сайта:', err);
            return null;
        }
    }
    if (hadMismatch) {
        // Не показываем модальное предупреждение при каждом открытии Mini App для одной и той же старой демо-сказки.
        const mismatchKey = mismatchSessionId ? 'site_demo_mismatch_notified_' + mismatchSessionId : null;
        let alreadyNotified = false;
        if (mismatchKey) {
            try { alreadyNotified = localStorage.getItem(mismatchKey) === '1'; } catch (_) {}
        }
        if (!alreadyNotified) {
            if (mismatchKey) {
                try { localStorage.setItem(mismatchKey, '1'); } catch (_) {}
            }
            showAlert(tr('site_demo_profile_mismatch'));
        }
    }
    return null;
}

// Если Mini App остался открытым, а пользователь переключился в бот и вернулся, проверяем ожидающую сказку ещё раз.
document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState !== 'visible' || !initData || !profileData ||
        !profileData.user || !profileData.user.profile_complete || !allChildren.length) return;
    siteDemoClaimChecked = false;
    const claimedDemo = await claimPendingSiteDemo();
    if (claimedDemo && claimedDemo.storyId) {
        const nextUrl = new URL(window.location.href);
        nextUrl.searchParams.set('story_id', claimedDemo.storyId);
        window.history.replaceState({}, '', nextUrl.toString());
        switchAppTab('stories');
        await openReader(claimedDemo.storyId);
    }
});

// =====================================================================
// АККАУНТ УДАЛЁН (кнопка «Удалить мои данные аккаунта» в боте)
// 10 дней аккаунт можно восстановить — здесь или в боте; потом данные удаляются навсегда.
// =====================================================================
function isAccountDeleted() {
    return !!(profileData && profileData.account && profileData.account.deleted);
}

function formatRestoreDate(value) {
    const locale = currentLang === 'uz' ? 'uz-Latn-UZ' : currentLang === 'en' ? 'en-GB' : 'ru-RU';
    try {
        return new Date(value).toLocaleDateString(locale, { day: 'numeric', month: 'long', timeZone: 'Asia/Tashkent' });
    } catch (e) {
        return String(value || '').slice(0, 10);
    }
}

function renderAccountDeleted() {
    setText('accountDeletedTitle', tr('account_deleted_title'));
    setText('accountDeletedText', tr('account_deleted_text', { date: formatRestoreDate(profileData.account.purge_after) }));
    const button = el('accountRestoreBtn');
    if (button) { button.innerHTML = iconText('restore', tr('account_restore_btn')); button.disabled = false; }
    showScreen('deleted');
}

async function restoreAccount() {
    const button = el('accountRestoreBtn');
    if (button) { button.innerText = tr('account_restoring'); button.disabled = true; }
    try {
        await api('/api/app/restore-account', { method: 'POST', body: {} });
        await boot();
    } catch (err) {
        console.error(err);
        showAlert(err.message || tr('error_generic'));
        if (button) { button.innerHTML = iconText('restore', tr('account_restore_btn')); button.disabled = false; }
    }
}

// =====================================================================
// ОБНОВЛЁННЫЕ ДОКУМЕНТЫ: просьба согласиться заново (мягкая или обязательная)
// Сервер (GET /api/app/me → terms) присылает reconsent: true, когда оферту или политику обновили, а человек согласился с прежней
// редакцией, и новые PDF уже загружены. Что показать, решает владелец в админке (Настройки → «Уведомление об изменении документов»):
//   • terms.notice — тексты окна на трёх языках (с подставленными датами) и даты документов словами; пустой текст для языка — стандартный
//     текст из словаря;
//   • terms.required — обязательное принятие: кнопки «Напомнить позже» нет, окно закрыть нельзя, всё остальное в приложении недоступно
//     (и закрыто на сервере: остальные запросы отвечают TERMS_UPDATE_REQUIRED), пока человек не нажмёт «Принимаю».
// Без terms.required окно мягкое: сказки, подписка и оплата работают как раньше, «Напомнить позже» прячет окно на 3 дня
// (в браузере; нет хранилища — до следующего открытия).
// =====================================================================
const TERMS_SNOOZE_MS = 3 * 24 * 60 * 60 * 1000;
const TERMS_RECHECK_GAP_MS = 10 * 1000;
let termsPromptShown = false;
let termsForced = false;          // открыто окно обязательного принятия
let termsRechecking = false;
let termsRecheckedAt = 0;
function termsSnoozed() {
    try {
        const until = Number(localStorage.getItem('samba_terms_snooze_until') || 0);
        return until > Date.now();
    } catch (e) { return false; /* приватный режим: просто покажем */ }
}
// Пока окно обязательное, всё, что за ним, недоступно и для клавиатуры, и для программ экрана
function setTermsInert(on) {
    const main = el('mainAppContent');
    if (!main) return;
    if (on) { main.setAttribute('inert', ''); main.setAttribute('aria-hidden', 'true'); }
    else { main.removeAttribute('inert'); main.removeAttribute('aria-hidden'); }
}
function maybeShowTermsModal() {
    const terms = profileData && profileData.terms;
    if (!terms || !terms.reconsent) return;
    const forced = terms.required === true;
    if (termsPromptShown || (!forced && termsSnoozed())) return;   // обязательное окно отсрочкой не прячется
    const changed = Array.isArray(terms.changed) ? terms.changed : [];
    const both = changed.includes('offer') && changed.includes('privacy');
    const docsKey = both ? 'termsDocsBoth' : (changed.includes('privacy') ? 'termsDocsPrivacy' : 'termsDocsOffer');
    // Текст, который владелец написал в админке (по языкам, с подставленными датами); пусто — стандартный текст
    const notice = terms.notice && typeof terms.notice === 'object' ? terms.notice : null;
    const customText = notice && notice.text && typeof notice.text[currentLang] === 'string' ? notice.text[currentLang].trim() : '';
    const docDate = (doc) => {
        const byLang = notice && notice.date && typeof notice.date === 'object' ? notice.date[doc] : null;
        return byLang && typeof byLang[currentLang] === 'string' ? byLang[currentLang] : '';
    };
    setText('termsModalTitle', tr('termsModalTitle'));
    setText('termsModalText', customText || tr('termsModalText', { docs: tr(docsKey) }));
    setText('termsAcceptBtn', tr('termsAcceptBtn'));
    setText('termsLaterBtn', tr('termsLaterBtn'));
    // Ссылки на новые документы на языке человека, с датами (обработчик data-config-link выше берёт их из настроек)
    const links = [];
    const addLink = (doc, configKey, labelKey) => {
        if (!changed.includes(doc)) return;
        const date = docDate(doc);
        links.push(`<a href="#" data-config-link="${configKey}" style="color:#c4b5fd;">${escapeHtml(tr(labelKey))}</a>${date ? `<span style="color:#94a3b8;"> · ${escapeHtml(date)}</span>` : ''}`);
    };
    addLink('offer', 'offer_url', 'footer_offer');
    addLink('privacy', 'privacy_url', 'footer_privacy');
    const box = el('termsModalLinks');
    if (box) box.innerHTML = links.map(link => `<div>${link}</div>`).join('');
    termsForced = forced;
    if (forced) hide('termsLaterBtn'); else show('termsLaterBtn', 'block');
    setTermsInert(forced);
    termsPromptShown = true;
    show('termsModal', 'flex');
}
function snoozeTerms() {
    if (termsForced) return;      // обязательное принятие: отложить нельзя
    try { localStorage.setItem('samba_terms_snooze_until', String(Date.now() + TERMS_SNOOZE_MS)); } catch (e) { /* без хранилища — до следующего открытия */ }
    hide('termsModal');
}
async function acceptTerms() {
    const button = el('termsAcceptBtn');
    if (button) button.disabled = true;
    try {
        await api('/api/app/accept-terms', { method: 'POST', body: { accepted: true } });
        const wasForced = termsForced;
        if (profileData) profileData.terms = { reconsent: false, changed: [] };
        try { localStorage.removeItem('samba_terms_snooze_until'); } catch (e) { /* не страшно */ }
        termsForced = false;
        termsPromptShown = false;        // если владелец обновит документы ещё раз, пока приложение открыто, окно покажется снова
        setTermsInert(false);
        hide('termsModal');
        if (wasForced) loadStoryGift();  // пока окно было открыто, этот запрос сервер не пропускал — подгружаем то, что не успело
    } catch (err) {
        console.error(err);
        showAlert(tr('termsError'), true);
    } finally {
        if (button) button.disabled = false;
    }
}
// Сервер ответил «примите обновлённые документы» (TERMS_UPDATE_REQUIRED), а окна на экране нет — например, обязательное принятие
// включили, пока приложение было открыто: заново читаем профиль, чтобы показать окно. Не чаще раза в 10 секунд.
function onTermsRequired() {
    if (termsForced || termsRechecking || Date.now() - termsRecheckedAt < TERMS_RECHECK_GAP_MS) return;
    termsRechecking = true;
    termsRecheckedAt = Date.now();
    termsPromptShown = false;
    loadProfile().catch(err => console.error(err)).finally(() => { termsRechecking = false; });
}
window.acceptTerms = acceptTerms;
window.snoozeTerms = snoozeTerms;

// Анкета новичка — в start-form.js. Заголовок поля на её экране: иконка остаётся, меняется только текст в span
function setRegLabel(id, text) { const node = document.querySelector('#' + id + ' span'); if (node) node.innerText = text; }
// =====================================================================
// ЯЗЫК И ТЕКСТЫ ИНТЕРФЕЙСА
// =====================================================================
async function changeAppLanguage(newLang) {
    currentLang = newLang;
    applyLanguage();
    renderBanners();
    renderStoriesList();

    if (!userExists) return;
    try {
        await api('/api/app/language', { method: 'POST', body: { language: newLang } });
    } catch (err) {
        console.error('Не удалось сохранить язык:', err);
        showAlert(err.message || tr('error_generic'));
    }
}
// Из каких времён можно выбрать; сервер выбора не поддерживает — пусто
function taleTimes() {
    return (profileData && profileData.user && profileData.user.tale_time && profileData.tale_times) || [];
}
// Строка «Время сказки» в настройках профиля: 20:00–22:00, одно время на всю семью (сервер — tale_time.js).
// Кнопка открывает своё окно выбора (openTaleTimeSheet): системный список на каждом телефоне выглядит по-своему.
function renderTaleTime() {
    const row = el('taleTimeRow');
    if (!row) return;
    row.style.display = taleTimes().length ? '' : 'none';
    if (!taleTimes().length) return;
    setText('lblTaleTime', tr('lbl_tale_time'));
    setText('taleTimeValue', taleTime());
    setText('taleTimeHint', tr(taleTimeToday() !== taleTime() ? 'tale_time_tomorrow' : 'tale_time_hint'));
}
// Сохраняет время и обновляет все тексты, где оно стоит; ошибка — предупреждение, прежнее время остаётся
async function changeTaleTime(time) {
    try {
        const saved = await api('/api/app/tale-time', { method: 'POST', body: { time } });
        profileData.user.tale_time = saved.tale_time;
        profileData.user.tale_time_today = saved.tale_time_today;
        profileData.next_tale_at = saved.next_tale_at;
        applyLanguage();       // время стоит и в других текстах: главная, тарифы, первая сказка
        renderStoriesList();
    } catch (err) {
        console.error('Не удалось сохранить время сказки:', err);
        showAlert(err.message || tr('error_generic'));
    }
}
// Кнопки со временами: общие для окна из «Настроек» и окна после добавления первого ребёнка
let taleTimeSaving = '';             // время, которое сейчас сохраняется
function taleTimeButtons() {
    const chosen = taleTimeSaving || taleTime();
    return taleTimes().map(t => `<button type="button" class="time-pick__btn" role="radio" aria-checked="${t === chosen}" data-tale-time="${escapeHtml(t)}"${taleTimeSaving ? ' disabled' : ''}>${escapeHtml(t)}</button>`).join('');
}
async function pickTaleTime(time) {
    if (taleTimeSaving || time === taleTime()) return;
    taleTimeSaving = time;
    renderTaleTimePickers();
    await changeTaleTime(time);
    taleTimeSaving = '';
    renderTaleTimePickers();
}
function renderTaleTimePickers() {
    if (taleTimeSheetOpen) renderTaleTimeSheet();
    if (firstStoryPromptOpen) renderFirstStoryPrompt();
    if (taleOfferOpen) renderTaleOffer();
}

// ---------- Окно «Время сказки» из «Настроек»: время сохраняется по нажатию, под временами — когда ждать сказку ----------
let taleTimeSheetOpen = false;
// Когда ждать сказку при выбранном времени: ближайшая; сегодня ещё старое время, а новое с завтра; сказки не придёт
function taleTimeSheetNote() {
    if (!allChildren.length) return tr('empty_today_nokids');
    const next = taleNext();
    if (!next) return tr('tale_time_pick_none');
    const today = taleTimeToday();
    if (today !== taleTime() && next === tr('tale_next_today', { time: today })) return tr('tale_time_tonight', { time: today, next: taleTime() });
    return tr('tale_time_sheet_next');
}
function renderTaleTimeSheet() {
    const list = el('taleTimeSheetList');
    if (!list) return;
    setText('taleTimeSheetTitle', tr('tale_time_pick_title'));
    setText('taleTimeSheetSub', tr('tale_time_hint'));
    setText('taleTimeSheetDone', tr('tale_time_pick_done'));
    list.innerHTML = taleTimeButtons();
    if (!taleTimeSaving) setText('taleTimeSheetNote', taleTimeSheetNote());
}
function openTaleTimeSheet() {
    const sheet = el('taleTimeSheet');
    if (!sheet || !taleTimes().length) return;
    taleTimeSheetOpen = true;
    renderTaleTimeSheet();
    const close = el('taleTimeSheetClose');
    if (close) close.setAttribute('aria-label', tr('first_story_close'));
    sheet.hidden = false;
    document.body.classList.add('sheet-open');
    showTelegramBack();
    const panel = sheet.querySelector('.tariff-sheet__panel');
    if (panel) { panel.scrollTop = 0; try { panel.focus({ preventScroll: true }); } catch (e) { /* не страшно */ } }
}
function closeTaleTimeSheet() {
    if (!taleTimeSheetOpen) return;
    taleTimeSheetOpen = false;
    const sheet = el('taleTimeSheet');
    if (sheet) sheet.hidden = true;
    document.body.classList.remove('sheet-open');
    hideTelegramBack();
    const button = el('taleTimeBtn');
    if (button) { try { button.focus({ preventScroll: true }); } catch (e) { /* не страшно */ } }
}
document.addEventListener('click', (event) => {
    const time = event.target.closest('[data-tale-time]');
    if (time) pickTaleTime(time.getAttribute('data-tale-time'));
    else if (event.target.closest('[data-tale-time-close]')) closeTaleTimeSheet();
});
document.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeTaleTimeSheet(); });

// ---------- «Ваша почта» (28.12.2026): необязательный адрес для новостей, акций и скидок ----------
// Отметка о согласии никогда не стоит заранее; без неё «Сохранить» не нажать. Сервер (family_email.js) присылает profileData.email:
// { address, status, suggested }; status: none — не указана, pending — ждёт подтверждения из письма, on — письма приходят, off — отписался.
// null — почта на сервере не подключена, строки нет. Письма о вечерней сказке это окно не меняет.
let mailSheetOpen = false;
let mailForm = null;                 // { address, consent } — человек вписывает адрес; null — показываем то, что сохранено
let mailBusy = false;
let mailNote = '';                   // строка под кнопкой: ошибка или «Письмо отправлено»
const mailInfo = () => (profileData && profileData.email) || null;
function renderMailRow() {
    const row = el('mailRow'), info = mailInfo();
    if (!row) return;
    row.style.display = info ? '' : 'none';
    if (!info) return;
    setText('lblMail', tr('lbl_email'));
    setText('mailHint', info.status === 'none' ? tr('email_hint') : info.status === 'pending' ? tr('email_hint_pending') : info.status === 'off' ? tr('email_hint_off') : info.address);
    setText('mailBtn', tr(info.status === 'none' ? 'email_add' : info.status === 'pending' ? 'email_open' : 'email_edit'));
}
function renderMailSheet() {
    const body = el('mailSheetBody'), info = mailInfo();
    if (!body || !info) return;
    const off = mailBusy ? ' disabled' : '';
    const main = (action, key, disabled) => `<button class="first-story__btn" type="button" data-mail-action="${action}"${disabled || off}>${escapeHtml(tr(key))}</button>`;
    const link = (action, key) => `<button class="mail-link" type="button" data-mail-action="${action}"${off}>${escapeHtml(tr(key))}</button>`;
    const note = `<p id="mailNote" class="mail-note mail-note--msg" role="status">${escapeHtml(mailNote)}</p>`;
    let title = 'email_title', sub = 'email_sub';
    if (mailForm) {
        body.innerHTML = `
            <label for="mailInput">${escapeHtml(tr('email_field'))}</label>
            <input type="email" id="mailInput" inputmode="email" autocomplete="email" autocapitalize="none" spellcheck="false" maxlength="254" placeholder="name@gmail.com" value="${escapeHtml(mailForm.address)}"${off}>
            <label class="mail-consent"><input type="checkbox" id="mailConsent"${mailForm.consent ? ' checked' : ''}${off}><span class="mail-consent__box"></span><span>${escapeHtml(tr('email_consent'))}</span></label>
            <p class="mail-note">${tr('email_note')}</p>
            ${main('save', mailBusy ? 'saving' : 'email_save', mailFormReady() ? '' : ' disabled')}${note}`;
    } else if (info.status === 'pending') {
        title = 'email_confirm_title'; sub = 'email_confirm_sub';
        body.innerHTML = `${main('close', 'email_confirm_ok')}<div class="mail-links">${link('resend', 'email_resend')}${link('edit', 'email_other')}</div>${note}<div class="mail-links">${link('remove', 'email_remove')}</div>`;
    } else {
        const on = info.status === 'on';
        sub = on ? 'email_on_sub' : 'email_off_sub';
        body.innerHTML = `<div class="mail-state">${escapeHtml(info.address)}</div>${main('edit', on ? 'email_edit' : 'email_again')}<div class="mail-links">${on ? link('unsubscribe', 'email_unsubscribe') : ''}${link('remove', 'email_remove')}</div>${note}`;
    }
    setText('mailSheetTitle', tr(title));
    setText('mailSheetSub', tr(sub, { email: info.address }));
}
const mailFormReady = () => !!mailForm && mailForm.consent && /^\S+@\S+\.\S{2,}$/.test(mailForm.address.trim());
function openMailSheet() {
    const sheet = el('mailSheet'), info = mailInfo();
    if (!sheet || !info) return;
    mailNote = '';
    mailForm = info.status === 'none' ? { address: info.suggested || '', consent: false } : null;
    mailSheetOpen = true;
    renderMailSheet();
    const close = el('mailSheetClose');
    if (close) close.setAttribute('aria-label', tr('first_story_close'));
    sheet.hidden = false;
    document.body.classList.add('sheet-open');
    showTelegramBack();
    const panel = sheet.querySelector('.tariff-sheet__panel');
    if (panel) { panel.scrollTop = 0; try { panel.focus({ preventScroll: true }); } catch (e) { /* не страшно */ } }
}
function closeMailSheet() {
    if (!mailSheetOpen) return;
    mailSheetOpen = false;
    const sheet = el('mailSheet');
    if (sheet) sheet.hidden = true;
    document.body.classList.remove('sheet-open');
    hideTelegramBack();
    const button = el('mailBtn');
    if (button) { try { button.focus({ preventScroll: true }); } catch (e) { /* не страшно */ } }
}
// Запрос к серверу: ответ всегда приносит новое состояние почты
async function mailRequest(path, options, doneKey) {
    if (mailBusy) return;
    mailBusy = true;
    mailNote = '';
    renderMailSheet();
    try {
        const data = await api('/api/app/email' + path, options);
        profileData.email = { suggested: '', ...data.email };
        mailForm = null;
        mailNote = doneKey ? tr(doneKey) : '';
        if (data.email.status === 'none') closeMailSheet();
    } catch (err) {
        console.error('Почта:', err);
        mailNote = err.message || tr('error_generic');
        // Адрес сохранён, но письмо не ушло: дальше — «Отправить ещё раз»
        if (err.data && err.data.email) { profileData.email = { suggested: '', ...err.data.email }; mailForm = null; }
    }
    mailBusy = false;
    renderMailRow();
    if (mailSheetOpen) renderMailSheet();
}
document.addEventListener('click', (event) => {
    const node = event.target.closest('[data-mail-action]');
    if (!node) return;
    const action = node.getAttribute('data-mail-action'), info = mailInfo();
    if (action === 'close') closeMailSheet();
    else if (action === 'save' && mailFormReady()) mailRequest('', { method: 'POST', body: { email: mailForm.address.trim(), consent: mailForm.consent } });
    else if (action === 'edit') { mailForm = { address: info.address, consent: false }; mailNote = ''; renderMailSheet(); }
    else if (action === 'resend') mailRequest('/resend', { method: 'POST', body: {} }, 'email_resent');
    else if (action === 'unsubscribe') mailRequest('/unsubscribe', { method: 'POST', body: {} });
    else if (action === 'remove') mailRequest('', { method: 'DELETE' });
});
function onMailInput(event) {
    if (!mailForm || (event.target.id !== 'mailInput' && event.target.id !== 'mailConsent')) return;
    mailForm = { address: el('mailInput').value, consent: el('mailConsent').checked };
    const button = document.querySelector('#mailSheetBody [data-mail-action="save"]');
    if (button) button.disabled = !mailFormReady();
    if (mailNote) { mailNote = ''; setText('mailNote', ''); }
}
document.addEventListener('input', onMailInput);
document.addEventListener('change', onMailInput);
document.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeMailSheet(); });
// Подтвердили адрес в почте и вернулись в приложение: узнаём новое состояние
document.addEventListener('visibilitychange', async () => {
    const info = mailInfo();
    if (document.visibilityState !== 'visible' || !info || info.status !== 'pending' || mailBusy) return;
    try {
        const data = await api('/api/app/me');
        if (!data.email || mailBusy) return;
        profileData.email = data.email;
        renderMailRow();
        if (mailSheetOpen && !mailForm) renderMailSheet();
    } catch (e) { /* проверим при следующем возвращении */ }
});
function applyLanguage() {
    document.documentElement.lang = currentLang;

    setText('lblTabHome', tr('tab_home'));
    setText('lblTabKids', tr('tab_kids'));
    setText('lblTabStories', tr('tab_stories'));
    setText('lblTabProfile', tr('tab_profile'));
    setText('pageTitleHome', tr('page_title_home'));
    setText('pageTitleKids', tr('page_title_kids'));
    setText('pageTitleStories', tr('page_title_stories'));
    setText('pageTitleProfile', tr('page_title_profile'));

    setText('appLoaderText', tr('loading'));
    setText('openInTelegramTitle', tr('open_in_telegram_title'));
    setText('openInTelegramText', tr('open_in_telegram_text'));
    setText('appErrorRetry', tr('btn_retry'));

    setIconText('lblParentCard', 'profile', tr('lbl_parent_card'));
    setIconText('lblTariffCard', 'crown', tr('lbl_tariff_card'));
    setIconText('lblSettingsCard', 'settings', tr('lbl_settings_card'));
    setIconText('kidsFormBackBtn', 'back', tr('tariff_back'));
    setText('kidsFormCancelBtn', tr('btn_cancel'));

    renderTaleTime();
    renderMailRow();
    setText('lblAppLang', tr('lbl_app_lang'));
    setText('lblAppTheme', tr('lbl_app_theme'));
    updateThemeButton();
    setText('textAliceBtn', tr('textAliceBtn'));
    setText('aliceModalTitle', tr('aliceModalTitle'));
    setText('aliceModalSub', tr('aliceModalSub', { phrase: ALICE_SKILL_PHRASE }));
    setText('aliceSubmitBtn', tr('aliceSubmitBtn'));
    setText('aliceCancelBtn', tr('aliceCancelBtn'));
    setText('aliceSuccessTitle', tr('aliceSuccessTitle'));
    setText('aliceSuccessText', tr('aliceSuccessText'));
    setText('aliceSuccessPhrase', ALICE_SKILL_PHRASE);
    renderStartForm();
    const privacyText = el('textPrivacy');
    if (privacyText) privacyText.innerHTML = tr('textPrivacy');
    const offerText = el('textOffer');
    if (offerText) offerText.innerHTML = tr('textOffer');
    setIconText('lblChildren', 'kids', tr('lbl_children'));
    setIconText('lblNewStories', 'sparkles', tr('lbl_new_stories'));
    setIconText('lblArchiveStories', 'tales', tr('lbl_archive_stories'));
    setText('paywallText', tr('paywall_text'));
    setText('readerHeaderTitle', tr('reader_header'));
    setIconText('readerBackBtn', 'back', tr('tariff_back'));
    const promoCta = el('readerPromoCta');
    if (promoCta) promoCta.innerHTML = iconText('sparkles', tr('reader_promo_cta')) + icon('sparkles');
    applyReportTexts();
    applyShareTexts();
    applyPackTexts();
    renderPayMethodSheet();
    applyGiftTexts();
    setIconText('readerSupportBtn', 'support', tr('support_btn'));
    setText('feedbackRatingTitle', tr('feedback_rating_title'));
    setText('feedbackCommentTitle', tr('feedback_comment_title'));
    setPlaceholder('story-comment', tr('feedback_placeholder'));
    const sendButton = el('submit-comment-btn');
    if (sendButton && !sendButton.disabled) sendButton.innerText = tr('feedback_send');

    if (profileData) updateStatusUI();
    renderChildren();
    renderParentCard();
    renderTariffCard();
    refreshKidsFormTexts();
    renderFirstStory();
    if (typeof renderGames === 'function') { updateGamesTab(); renderGames(); }
    renderFooterAndPromo();
    renderStoriesPromo();
}
function renderFooterAndPromo() {
    const footer = el('footerLinks');
    if (!footer) return;

    let html = '';
    const promoImage = safeUrl(configUrls.promo_image_url);
    const promoLink = safeUrl(configUrls.promo_link_url);
    if (promoImage && promoLink) {
        html += `
            <a href="#" data-config-link="promo_link_url" class="footer-promo">
                <img src="${escapeHtml(promoImage)}" alt="Promo">
            </a>`;
    }
    html += `
        <a href="#" data-config-link="privacy_url">${escapeHtml(tr('footer_privacy'))}</a>
        <a href="#" data-config-link="offer_url">${escapeHtml(tr('footer_offer'))}</a>
        <a href="#" data-config-link="about_url">${escapeHtml(tr('footer_about'))}</a>`;
    footer.innerHTML = html;
}
// Тот же рекламный баннер — внизу вкладки «Сказки» (без ссылок футера)
function renderStoriesPromo() {
    const box = el('storiesPromo');
    if (!box) return;
    const promoImage = safeUrl(configUrls.promo_image_url);
    const promoLink = safeUrl(configUrls.promo_link_url);
    box.innerHTML = (promoImage && promoLink)
        ? `<a href="#" data-config-link="promo_link_url" class="footer-promo"><img src="${escapeHtml(promoImage)}" alt="Promo"></a>`
        : '';
}
// =====================================================================
// НАСТРОЙКИ И СЛАЙДЕР БАННЕРОВ
// =====================================================================
async function loadAppConfig() {
    try {
        const data = await api('/api/app/config');
        banners = data.banners || [];
        Object.assign(configUrls, data.settings || {});
        renderBanners();
        applyLanguage();
    } catch (err) {
        console.error('Не удалось загрузить баннеры и ссылки:', err);
    }
}
// Один набор баннеров показываем в двух каруселях: на «Главной» и во вкладке «Сказки»
const BANNER_SLIDERS = [['storiesSliderContainer', 'storiesSliderTrack']];   // слайдер только на вкладке «Сказки» (с главной убран 17.11.2026)
function renderBanners() {
    if (window.sliderIntervalId) {
        clearInterval(window.sliderIntervalId);
        window.sliderIntervalId = null;
    }
    const tracks = [];
    const slides = slidesWithAds();
    BANNER_SLIDERS.forEach(([containerId, trackId]) => {
        const container = el(containerId);
        const track = el(trackId);
        if (!track || !container) return;
        if (!slides.length) { container.style.display = 'none'; return; }

        container.style.display = 'block';
        track.style.transform = 'translateX(0)';
        track.innerHTML = slides.map(b => {
            const title = (currentLang === 'uz' && b.title_uz) ? b.title_uz : ((currentLang === 'en' && b.title_en) ? b.title_en : b.title);
            if (b.campaign_id) return adSlideHtml(b, title);
            return `
                <div class="slide">
                    <img src="${escapeHtml(safeUrl(b.image_url))}" class="slide-bg" loading="lazy" alt="">
                    <div class="slide-title">${escapeHtml(title)}</div>
                </div>`;
        }).join('');
        tracks.push(track);
        if (ads) ads.observe(track);
    });

    if (slides.length > 1 && tracks.length) {
        window.sliderIntervalId = setInterval(() => {
            tracks.forEach(track => {
                track.style.transition = 'transform 0.5s ease-in-out';
                track.style.transform = 'translateX(-100%)';
            });
            setTimeout(() => {
                tracks.forEach(track => {
                    track.style.transition = 'none';
                    track.appendChild(track.firstElementChild);
                    track.style.transform = 'translateX(0)';
                });
            }, 500);
        }, 5000);
    }
}
// ---------------------------------------------------------------------
// РЕКЛАМА В СЛАЙДЕРЕ: баннеры рекламных кампаний стоят среди обычных по своему «порядку» (при равном — раньше).
// Когда считать показ, что и как отправлять — ads.js. Файл не загрузился или рекламы нет — слайдер работает как раньше.
// ---------------------------------------------------------------------
const ads = window.MiniAppAds && initData ? window.MiniAppAds.createAds({
    win: window,
    platform: (tg && tg.platform) || '',
    language: () => currentLang,
    isActive: () => document.visibilityState === 'visible' && !(tg && tg.isActive === false),
    // Своя отправка, не api(): ошибки рекламы не показываем и на экраны приложения не влияем
    request: async (path, { method = 'GET', body, keepalive = false }) => {
        const headers = { 'X-Telegram-Init-Data': initData };
        if (body !== undefined) headers['Content-Type'] = 'application/json';
        const res = await fetch(API_BASE + path, { method, headers, keepalive, body: body !== undefined ? JSON.stringify(body) : undefined });
        return { ok: res.ok, status: res.status, data: await res.json().catch(() => null) };
    },
    onLoaded: () => renderBanners(),
    onSpent: () => dropSpentAds()
}) : null;
function slidesWithAds() {
    const own = ads ? ads.list().filter(a => safeUrl(a.image_url) && safeUrl(a.target_url)) : [];
    return own.concat(banners).sort((a, b) => (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0));
}
function adSlideHtml(ad, title) {
    return `
        <a href="#" class="slide slide--ad" data-ad-campaign="${Number(ad.campaign_id)}" aria-label="${escapeHtml(tr('ad_label') + (title ? ': ' + title : ''))}">
            <img src="${escapeHtml(safeUrl(ad.image_url))}" class="slide-bg" alt="">
            <span class="slide-ad-mark">${escapeHtml(tr('ad_label'))}</span>
            ${title ? `<div class="slide-title">${escapeHtml(title)}</div>` : ''}
        </a>`;
}
// Показы на сегодня закончились: убираем баннер, когда его уже не видно, чтобы слайдер не дёрнулся
function dropSpentAds() {
    BANNER_SLIDERS.forEach(([containerId, trackId]) => {
        const track = el(trackId);
        if (!track || !ads) return;
        const onScreen = track.offsetParent !== null ? track.firstElementChild : null;
        track.querySelectorAll('[data-ad-campaign]').forEach(node => {
            if (node !== onScreen && ads.isSpent(Number(node.getAttribute('data-ad-campaign')))) node.remove();
        });
        if (!track.children.length) el(containerId).style.display = 'none';
        if (track.children.length < 2 && window.sliderIntervalId) { clearInterval(window.sliderIntervalId); window.sliderIntervalId = null; }
    });
}
document.addEventListener('click', (event) => {
    const node = event.target.closest('[data-ad-campaign]');
    if (!node || !ads) return;
    event.preventDefault();
    const url = safeUrl(ads.click(Number(node.getAttribute('data-ad-campaign'))));
    if (!url) return;
    // Канал, бот или пост Telegram открываем внутри Telegram, остальное — как обычные ссылки
    if (/^https:\/\/(t|telegram)\.me\//i.test(url) && tg && tg.openTelegramLink) {
        try { tg.openTelegramLink(url); return; } catch (e) { /* старый клиент — откроем обычной ссылкой */ }
    }
    openLink(url);
});
// =====================================================================
// СТАТУС ПОДПИСКИ, ТАРИФЫ И ТАЙМЕР АКЦИИ
// Цены, лимиты и дедлайн акции решает сервер — здесь только показ.
// =====================================================================
const TARIFF_POPULAR = 'baby';                    // на этой карточке бейдж «Популярный»
const TARIFF_RECOMMENDED = 'start';               // этот тариф выделен при открытии окна и предлагается после сказки (решение владельца 26.12.2026)
let tariffSheetOpen = false;
let tariffTimerInterval = null;
let payingTariff = false;

// Название тарифа: как его назвал владелец в админке (приходит с сервером), запасное — словарь (старый сервер) и сам код
function tariffName(id) {
    const pick = (names) => (names && typeof names === 'object' ? (names[currentLang] || names.ru) : '') || '';
    const t = profileData && profileData.tariffs;
    if (t) {
        const item = (t.items || []).find(i => i.id === id);
        const fromItem = item ? pick(item.name) : '';
        if (fromItem) return fromItem;
        const fromMap = t.names ? pick(t.names[id]) : '';   // тариф снят с продажи, но у человека он оплачен
        if (fromMap) return fromMap;
    }
    return tr('tariff_' + id + '_name') || id;
}
// Короткое описание под названием: из каталога, а если владелец его не заполнил — из словаря (для «Старт», «Мой малыш», «Кидс»)
function tariffTag(item) {
    const d = item && item.description;
    const fromServer = d && typeof d === 'object' ? (d[currentLang] || d.ru || '') : '';
    return fromServer || tr('tariff_' + item.id + '_tag') || '';
}
// Срок оплаты в окне тарифов (сервер присылает items[].terms, когда в админке включены сроки 3 / 6 месяцев)
let tariffTermMonths = 1;
// Сроки, которые есть у всех карточек сразу; меньше двух — выбор срока не нужен
function tariffAvailableTerms(items) {
    if (!items.length || !items.every(i => Array.isArray(i.terms) && i.terms.length > 1)) return [];
    const sets = items.map(i => i.terms.map(x => Number(x.months)));
    const common = sets[0].filter(m => sets.every(set => set.includes(m)));
    return common.length > 1 && common.includes(1) ? common.slice().sort((a, b) => a - b) : [];
}
function termOf(item, months) {
    return months > 1 && item && Array.isArray(item.terms) ? (item.terms.find(x => Number(x.months) === months) || null) : null;
}
function renderTariffTerms(items, monthsList) {
    const box = el('tariffTerms');
    if (!box) return;
    if (!monthsList.length) { box.style.display = 'none'; box.innerHTML = ''; return; }
    box.setAttribute('aria-label', tr('tariff_terms_title'));
    box.innerHTML = monthsList.map(m => {
        const term = (items[0].terms || []).find(x => Number(x.months) === m);
        const save = term && Number(term.discount_percent) > 0
            ? `<span class="tariff-term__save">${escapeHtml(tr('tariff_term_save', { p: term.discount_percent }))}</span>` : '';
        const on = m === tariffTermMonths;
        return `<button class="tariff-term${on ? ' is-active' : ''}" type="button" role="radio" aria-checked="${on}" data-tariff-action="term" data-term-months="${m}"><span>${escapeHtml(tr('tariff_term_label', { n: m }))}</span>${save}</button>`;
    }).join('');
    box.style.display = 'grid';
}

// Обратный отсчёт: каждую секунду paint('чч:мм:сс'), по окончании — onEnd(). Возвращает таймер.
function runCountdown(deadlineMs, paint, onEnd) {
    const tick = () => {
        const diff = deadlineMs - serverNow();
        if (diff <= 0) { clearInterval(timer); onEnd(); return; }
        const h = String(Math.floor(diff / 3600000)).padStart(2, '0');
        const m = String(Math.floor(diff / 60000) % 60).padStart(2, '0');
        const s = String(Math.floor(diff / 1000) % 60).padStart(2, '0');
        paint(`${h}:${m}:${s}`);
    };
    const timer = setInterval(tick, 1000);
    tick();
    return timer;
}
// Акция закончилась — перечитываем профиль (не чаще раза в 10 секунд), цены вернутся к обычным
function reloadProfileAfterPromo() {
    if (Date.now() - (window.lastPromoReload || 0) > 10000) {
        window.lastPromoReload = Date.now();
        loadProfile().catch(err => console.error(err));
    }
}

// Слово по числу: ключ_категория (one / few / many / other); нет такого — _other, затем _many.
// В {n} подставляется число, остальное — в vars.
function trPlural(base, n, vars) {
    let category = 'other';
    try { category = new Intl.PluralRules(currentLang === 'uz' ? 'uz' : currentLang).select(Number(n)); } catch (e) { /* остаётся other */ }
    for (const key of [base + '_' + category, base + '_other', base + '_many']) {
        const text = tr(key, Object.assign({ n }, vars || {}));
        if (text) return text;
    }
    return '';
}

const DAY_MS = 86400000;
// Сколько дней осталось и сколько всего — для главной. Пробный период: «всего» даёт сервер (7), у оплаченного — по датам.
function homeDaysInfo(access) {
    const end = access.endDate ? new Date(access.endDate).getTime() : NaN;
    if (!Number.isFinite(end)) return null;
    const start = access.startDate ? new Date(access.startDate).getTime() : NaN;
    const left = Math.max(0, Math.ceil((end - serverNow()) / DAY_MS));
    const allowances = (profileData && profileData.allowances) || {};
    let total = null;
    if (access.isTrial && Number(allowances.trial_days) > 0) total = Number(allowances.trial_days);
    else if (Number.isFinite(start)) total = Math.round((end - start) / DAY_MS);
    if (total !== null) total = Math.max(total, left, 1);
    return { left, total, startDate: Number.isFinite(start) ? access.startDate : null, endDate: access.endDate };
}

function updateStatusUI() {
    const section = el('statusSection');
    if (!section) return;

    if (promoTimerInterval) { clearInterval(promoTimerInterval); promoTimerInterval = null; }
    hide('promoTimerContainer');

    if (!profileData || !profileData.user) {
        section.style.display = 'none';
        hide('renewBtn'); hide('homeVoiceInfo');
        const inc = el('homeIncluded'); if (inc) inc.innerHTML = '';
        return;
    }
    section.style.display = '';

    const access = profileData.access || {};
    const payment = profileData.payment || {};
    const currentId = profileData.tariffs ? profileData.tariffs.current : null;
    const days = access.hasAccess ? homeDaysInfo(access) : null;

    const badge = el('statusBadge');
    if (badge) {
        badge.className = `status-badge ${access.hasAccess ? (access.isTrial ? 'trial' : 'active') : 'inactive'}`;
        if (!access.hasAccess) badge.innerHTML = iconText('cross-star', tr('home_badge_ended'));
        else if (access.isTrial) badge.innerHTML = iconText('hourglass', tr('status_trial'));
        else badge.innerHTML = iconText('check-star', currentId ? tr('status_active_tariff', { name: tariffName(currentId) }) : tr('status_active'));
    }

    // Крупная строка, пояснение под ней, полоса прогресса и две даты
    let big = '', sub = '';
    const bar = el('homeBar'), dates = el('homeDates');
    if (bar) bar.style.display = 'none';
    if (dates) dates.style.display = 'none';
    if (access.hasAccess && days) {
        big = trPlural('home_hero_left', days.left);
        if (days.total) sub = trPlural(access.isTrial ? 'home_of_trial' : 'home_of_paid', days.total);
        if (days.total && bar) {
            const elapsed = Math.min(100, Math.max(0, Math.round(100 * (days.total - days.left) / days.total)));
            bar.className = 'home-bar' + (access.isTrial ? '' : ' home-bar--ok');
            el('homeBarFill').style.width = elapsed + '%';
            bar.style.display = 'block';
        }
        if (dates) {
            const startTile = days.startDate ? `<div><small>${escapeHtml(tr('home_dates_start'))}</small><b>${escapeHtml(formatDate(days.startDate))}</b></div>` : '';
            const endTile = `<div><small>${escapeHtml(tr(access.isTrial ? 'home_dates_trial_end' : 'home_dates_paid_end'))}</small><b>${escapeHtml(formatDate(days.endDate))}</b></div>`;
            dates.className = 'home-dates' + (startTile ? '' : ' home-dates--one');
            dates.innerHTML = startTile + endTile;
            dates.style.display = 'grid';
        }
    } else if (access.hasAccess) {
        big = currentId ? tr('status_active_tariff', { name: tariffName(currentId) }) : tr('status_active');
    } else {
        big = tr('home_paused');
        sub = tr('home_paused_text');
    }
    setText('homeHeroBig', big);
    setText('statusText', sub);

    renderHomeIncluded();
    renderHomeVoiceInfo();

    // Акция (триал, первые 48 часов) приносит свою кнопку; иначе — общая «Выбрать тариф» / «Сменить тариф»
    let promoShown = false;
    if (payment.promo_active && payment.promo_deadline) {
        promoShown = startPromoTimer(new Date(payment.promo_deadline).getTime(), payment.keeps_trial_days);
    }
    const button = el('renewBtn');
    if (button) {
        button.disabled = false;
        if (promoShown) { button.style.display = 'none'; }
        else {
            button.style.display = 'block';
            button.innerText = tr(access.hasAccess && !access.isTrial && currentId ? 'btn_change_tariff' : 'btn_pick_tariff');
        }
    }

    setText('paywallBtn', tr('paywall_btn'));
    if (tariffSheetOpen) renderTariffSheet();
}

// «Что входит» в пробный период / тариф и сколько осталось: дни, озвучки, дети. Пока сервер не прислал цифру — строку без неё.
function renderHomeIncluded() {
    const box = el('homeIncluded');
    if (!box) return;
    const access = (profileData && profileData.access) || {};
    if (!profileData || !profileData.user || !access.hasAccess) { box.innerHTML = ''; return; }
    const trial = !!access.isTrial;
    const days = homeDaysInfo(access);
    const allowances = profileData.allowances || {};
    const plan = ((profileData.tariffs && profileData.tariffs.items) || []).find(i => i.id === (profileData.tariffs && profileData.tariffs.current)) || null;
    const left = allowances.voiceovers_left;   // null / undefined — сервер не прислал

    const rows = [];
    rows.push({
        icon: 'tales', title: tr('home_row_tales'),
        sub: trial || !days ? tr('home_row_tales_sub') : tr('home_row_tales_until', { date: formatDate(days.endDate) }),
        val: days ? tr('home_val_left', { n: days.left }) : '', of: days && days.total ? trPlural('home_of_days', days.total) : ''
    });

    // Озвучки: в триале — сколько даёт пробный период, на тарифе — сколько в месяц
    const voTotal = trial ? Number(allowances.trial_voiceovers) : (plan ? Number(plan.voiceovers) : NaN);
    let voSub;
    // Пул пробника (29.11.2026): каждую вечернюю сказку пробного периода можно озвучить без лимита — счётчик не показываем
    const dailyTrialVo = trial && !!allowances.trial_daily_voiceover;
    if (dailyTrialVo) voSub = tr('home_vo_trial_daily_sub');
    else if (trial) voSub = Number.isFinite(voTotal) && voTotal > 0 ? trPlural('home_vo_trial_sub', voTotal) : tr('tariff_voiceovers_none');
    else if (plan) voSub = plan.voiceovers === 1 ? tr('tariff_voiceovers_one') : plan.voiceovers > 0 ? tr('tariff_voiceovers_n', { n: plan.voiceovers }) : tr('tariff_voiceovers_none');
    else voSub = '';
    const hasLeft = !dailyTrialVo && left !== null && left !== undefined && Number.isFinite(Number(left));
    rows.push({
        icon: 'headphones', title: tr(trial ? 'home_row_vo' : 'home_row_vo_paid'), sub: voSub,
        val: hasLeft ? tr('home_val_left', { n: Number(left) }) : '',
        of: hasLeft && Number.isFinite(voTotal) && voTotal > 0 && Number(left) <= voTotal ? tr('home_val_of', { n: voTotal }) : '',
        zero: hasLeft && Number(left) === 0
    });

    rows.push({
        icon: 'kids', title: tr('home_row_kids'),
        sub: trial ? tr('home_row_kids_trial', { n: maxChildren }) : (plan ? tr('home_row_kids_plan', { name: tariffName(plan.id) }) : ''),
        val: tr('home_val_added', { n: allChildren.length }), of: tr('home_val_of', { n: maxChildren })
    });

    const list = rows.map(r => `
        <div class="home-row">
            <span class="home-row__icon" aria-hidden="true">${icon(r.icon)}</span>
            <div class="home-row__text">${escapeHtml(r.title)}${r.sub ? `<small>${escapeHtml(r.sub)}</small>` : ''}</div>
            ${r.val ? `<div class="home-row__val${r.zero ? ' is-zero' : ''}">${escapeHtml(r.val)}${r.of ? `<small>${escapeHtml(r.of)}</small>` : ''}</div>` : ''}
        </div>`).join('');
    box.innerHTML = `
        <h2 class="home-h">${iconText('sparkles', tr(trial ? 'home_inc_title_trial' : 'home_inc_title_paid'))}</h2>
        <div class="glass-panel home-list">${list}</div>`;
}

// Про дополнительные озвучки: цена приходит с сервера
function renderHomeVoiceInfo() {
    const box = el('homeVoiceInfo');
    if (!box) return;
    const amount = profileData && profileData.tariffs ? profileData.tariffs.extra_voiceover_amount : null;
    if (!amount) { box.style.display = 'none'; box.innerHTML = ''; return; }
    const text = escapeHtml(tr('home_vo_info_text', { price: '\u0000' })).replace('\u0000', `<b>${escapeHtml(formatPrice(amount))}</b>`);
    box.innerHTML = `
        <span class="home-row__icon" aria-hidden="true">${icon('headphones')}</span>
        <div><div class="home-info__title">${escapeHtml(tr('home_vo_info_title'))}</div><p>${text}</p></div>`;
    box.style.display = 'flex';
}
// Таймер акции на странице профиля: показываем только пока акция действует (триал, первые 48 часов)
function startPromoTimer(deadlineMs, keepsTrialDays) {
    const promoItem = ((profileData.tariffs && profileData.tariffs.items) || []).find(i => i.promo_amount && !i.coupon);
    if (!promoItem) return false;
    setIconText('promoTimerTitle', 'flame', tr('timer_title', {
        name: tariffName(promoItem.id),
        promo_price: formatPrice(promoItem.promo_amount),
        price: formatPrice(promoItem.price_amount)
    }));
    setText('promoTimerCta', tr('timer_cta'));
    const note = el('promoTimerNote');
    if (note) {
        note.innerText = keepsTrialDays ? tr('promo_keeps_trial') : '';
        note.style.display = keepsTrialDays ? 'block' : 'none';
    }
    show('promoTimerContainer');
    promoTimerInterval = runCountdown(deadlineMs,
        text => setText('promoTimerCountdown', text),
        () => { promoTimerInterval = null; hide('promoTimerContainer'); reloadProfileAfterPromo(); });
    return true;
}

// ---------------------------------------------------------------------
// АНАЛИТИКА МИНИ-ПРИЛОЖЕНИЯ: три события уходят на сервер (POST /api/app/event) с подписью Telegram.
// Без ожидания и без сообщений об ошибках — приложению аналитика не мешает. Что принимать, сервер решает сам.
// ---------------------------------------------------------------------
// Метки сообщений бота с кнопкой «Тарифы» (src) и личный номер напоминания (rid; 10.12.2026). Номер живёт до закрытия
// приложения и уходит с событиями окна тарифов и с запросом ссылки на оплату — так сервер видит, какое сообщение сработало.
// pay_money — «Сейчас нет денег» на вопрос «Что помешало?» после незавершённой оплаты: кнопка ведёт на тариф дешевле (26.12.2026).
const BOT_OFFER_SOURCES = ['renew_d2', 'renew_d1', 'renew_d0', 'trial_d2', 'trial_d1', 'trial_d0', 'ended', 'pay_money', 'pay_remind'];
const REMINDER_RID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
let offerRid = null;
const withOfferRid = (body) => (offerRid ? { ...body, rid: offerRid } : body);
function trackAppEvent(body) {
    if (!initData || !body) return;
    try { api('/api/app/event', { method: 'POST', body }).catch(() => {}); } catch (e) { /* аналитика не должна ломать экран */ }
}
// Состояние доступа человека для событий: пробный период, оплаченная подписка, закончился доступ
function planStateForEvent() {
    const access = (profileData && profileData.access) || {};
    if (access.hasAccess) return access.isTrial ? 'trial' : 'active';
    return profileData && profileData.user ? 'expired' : 'none';
}

// ---------------------------------------------------------------------
// ОКНО ВЫБОРА ТАРИФА
// ---------------------------------------------------------------------
// source — откуда открыли окно (для аналитики): paywall, profile, promo, children_limit; из бота — bot или метка сообщения (BOT_OFFER_SOURCES)
// tab — 'audio': сразу вкладка «Аудио лимиты» (зелёная кнопка читалки); она есть только при оплаченном тарифе
let tariffTab = 'plans';              // открытая вкладка окна: 'plans' — тарифы, 'audio' — аудио лимиты
let tariffAudioLoading = false;       // идёт запрос цен и пакетов для вкладки «Аудио лимиты»
let voiceoverBalanceKnown = false;    // баланс озвучек хотя бы раз пришёл с сервера (иначе число не показываем)
let buyingVoiceoverOffer = false;
// Выбор в окне (03.12.2026): нажатие на карточку только выделяет её, платят кнопкой внизу окна (renderTariffBuyBar)
let tariffSelectedId = null;          // выбранный тариф (id из каталога); null — выбрать по умолчанию
let tariffAudioPick = null;           // выбранная покупка на вкладке «Аудио лимиты»: 'single' или 'pack:<id>'
// Вкладка «Аудио лимиты» — только при оплаченном тарифе (в том числе прежняя подписка); пробный период и «доступ закончился» — нет
function tariffAudioAllowed() {
    const access = (profileData && profileData.access) || {};
    return !!(access.hasAccess && !access.isTrial);
}
// Системная кнопка «Назад» Telegram: общий обработчик на читалку и окно тарифов (окно может быть открыто поверх читалки —
// тогда «Назад» закрывает только его). Обработчик вешается один раз, дальше кнопку только показываем и прячем.
let telegramBackBound = false;
function onTelegramBack() {
    if (taleTimeSheetOpen) closeTaleTimeSheet();
    else if (mailSheetOpen) closeMailSheet();
    else if (tariffSheetOpen) closeTariffs();
    else if (typeof gameRun !== 'undefined' && gameRun) gameBack();       // игра может быть открыта поверх читалки
    else if (taleOfferOpen) closeTaleOffer();
    else if (currentStory) closeReader();
}
function showTelegramBack() {
    try {
        if (!tg || !tg.BackButton) return;
        if (!telegramBackBound) { tg.BackButton.onClick(onTelegramBack); telegramBackBound = true; }
        tg.BackButton.show();
    } catch (e) { /* старые клиенты */ }
}
function hideTelegramBack() {
    try { if (tg && tg.BackButton) tg.BackButton.hide(); } catch (e) { /* старые клиенты */ }
}
// Тарифы окна. tariffMinKids — показать только те, где детей помещается не меньше (кнопка «Добавить ещё ребёнка»); 0 — все.
let tariffMinKids = 0;
function tariffsForKids(count) {
    const items = (profileData && profileData.tariffs && profileData.tariffs.items) || [];
    return items.filter(i => Number(i.max_children) >= count);
}
function tariffItems() {
    const fit = tariffMinKids ? tariffsForKids(tariffMinKids) : [];
    return fit.length ? fit : profileData.tariffs.items;
}
// opts.minKids — см. tariffMinKids; opts.tariff — какой тариф выделить сразу
function openTariffs(source, tab, opts = {}) {
    if (!userExists || !profileData || !profileData.tariffs) return;
    tariffMinKids = Math.max(0, Math.floor(Number(opts.minKids) || 0));
    tariffTab = tab === 'audio' && tariffAudioAllowed() && el('tariffPaneAudio') ? 'audio' : 'plans';
    // Событие «увидел предложение подписки» — только когда человек попал на тарифы, а не сразу на покупку озвучек
    if (tariffTab === 'plans') trackAppEvent(withOfferRid({ event_name: 'subscription_offer_viewed', source: typeof source === 'string' ? source : 'other', plan_state: planStateForEvent() }));
    tariffSheetOpen = true;
    tariffTermMonths = 1;
    const asked = profileData.tariffs.items.find(i => i.id === opts.tariff);
    tariffSelectedId = asked && asked.state !== 'blocked_children' ? asked.id : null;
    tariffAudioPick = null;
    renderTariffSheet();
    const sheet = el('tariffSheet');
    if (!sheet) return;
    sheet.hidden = false;
    document.body.classList.add('sheet-open');
    showTelegramBack();
    const body = el('tariffSheetBody');
    if (body) body.scrollTop = 0;
    const panel = sheet.querySelector('.tariff-sheet__panel');
    if (panel) { try { panel.focus({ preventScroll: true }); } catch (e) { /* не страшно */ } }
    if (tariffAudioAllowed()) loadTariffAudio();
}
function closeTariffs() {
    tariffSheetOpen = false;
    if (tariffTimerInterval) { clearInterval(tariffTimerInterval); tariffTimerInterval = null; }
    const sheet = el('tariffSheet');
    if (sheet) sheet.hidden = true;
    if (!taleOfferOpen) document.body.classList.remove('sheet-open');
    if (!currentStory && !taleOfferOpen) hideTelegramBack();       // читалка под окном открыта — «Назад» остаётся ей
}
// Переключение вкладок окна
function setTariffTab(tab) {
    const next = tab === 'audio' && tariffAudioAllowed() ? 'audio' : 'plans';
    if (next === tariffTab) return;
    tariffTab = next;
    renderTariffSheet();
    const body = el('tariffSheetBody');
    if (body) body.scrollTop = 0;
    haptic('select');
}
// Цены и пакеты для вкладки «Аудио лимиты» приходят в check-balance; читалка запрашивает их сама, а окно тарифов
// открывают и из профиля, и со вкладки «Дети» — поэтому при открытии запрашиваем заново
function loadTariffAudio() {
    if (tariffAudioLoading) return;
    tariffAudioLoading = true;
    renderTariffAudio();
    refreshVoiceoverBalance().then(() => {
        tariffAudioLoading = false;
        if (tariffSheetOpen) renderTariffAudio();
    });
}
// Что продаётся на вкладке: одна озвучка (pack: null) и все пакеты
function tariffAudioOffers() {
    const offers = [];
    if (voiceoverAmount > 0) offers.push({ pack: null, count: 1, amount: voiceoverAmount });
    voiceoverPacks.forEach(pack => offers.push({ pack, count: pack.count, amount: pack.amount }));
    return offers;
}
// Ключ покупки: одна озвучка — 'single', пакет — 'pack:<id>' (у старого сервера без id — по количеству)
function audioOfferKey(offer) { return offer.pack ? 'pack:' + (offer.pack.id || offer.count) : 'single'; }
function audioOfferName(offer) { return trPlural('audio_offer_name', offer.count); }
// Что выделено на вкладке: выбор человека, а по умолчанию — главный пакет из админки (флажок «главный»), затем первый пакет
function selectedAudioOffer() {
    const offers = tariffAudioOffers();
    if (!offers.length) return null;
    let found = offers.find(o => audioOfferKey(o) === tariffAudioPick);
    if (!found) {
        found = offers.find(o => o.pack && o.pack.main) || offers.find(o => o.pack) || offers[0];
        tariffAudioPick = audioOfferKey(found);
    }
    return found;
}
function renderTariffAudio() {
    const list = el('tariffAudioList');
    if (!list) return;
    setText('tariffAudioTitle', tr('audio_tab_title'));
    setText('tariffAudioSub', tr('audio_tab_sub'));
    const balance = el('tariffAudioBalance');
    if (balance) {
        balance.innerHTML = voiceoverBalanceKnown
            ? `<span>${escapeHtml(tr('audio_tab_balance_label'))}</span><strong>${escapeHtml(String(voiceoversLeft))}</strong>` : '';
        balance.hidden = !voiceoverBalanceKnown;
    }
    const offers = tariffAudioOffers();
    if (!offers.length) {
        list.innerHTML = `<p class="audio-offers__empty">${escapeHtml(tr(tariffAudioLoading ? 'audio_tab_loading' : 'audio_tab_empty'))}</p>`;
        if (tariffTab === 'audio') renderTariffBuyBar();
        return;
    }
    const chosen = selectedAudioOffer();
    const single = voiceoverAmount > 0 ? voiceoverAmount : 0;           // цена одной озвучки для этого человека (с сервера)
    const unitOf = (offer) => offer.pack ? offer.pack.unit_amount : offer.amount;
    // «Самая низкая цена за штуку» — пакету с самой дешёвой озвучкой, если он дешевле разовой покупки
    const packs = offers.filter(o => o.pack);
    let best = packs.length ? packs.reduce((a, b) => (unitOf(b) < unitOf(a) ? b : a)) : null;
    if (best && single && unitOf(best) >= single) best = null;
    list.setAttribute('aria-label', tr('audio_tab_title'));
    list.innerHTML = offers.map((offer) => {
        const key = audioOfferKey(offer);
        const on = !!chosen && key === audioOfferKey(chosen);
        const isBest = offer === best;
        const saving = offer.pack && single ? single * offer.count - offer.amount : 0;   // сколько дешевле, чем покупать по одной
        let sub = tr('audio_offer_sub_single');
        if (offer.pack) sub = isBest && packs.length > 1 ? tr('audio_offer_sub_best') : (saving > 0 ? tr('audio_offer_sub_cheaper') : tr('audio_offer_sub_pack'));
        return `
        <button class="audio-offer${on ? ' is-selected' : ''}" type="button" role="radio" aria-checked="${on}" data-tariff-action="select-audio" data-offer-key="${escapeHtml(key)}">
            ${isBest ? `<span class="tariff-badge tariff-badge--best">${escapeHtml(tr('audio_offer_best'))}</span>` : ''}
            <span class="audio-offer__info">
                <span class="audio-offer__name">${escapeHtml(audioOfferName(offer))}</span>
                <span class="audio-offer__sub">${escapeHtml(sub)}</span>
                <span class="audio-offer__unit${isBest ? ' is-best' : ''}">${escapeHtml(tr('audio_offer_unit', { price: formatPrice(unitOf(offer)) }))}</span>
                ${saving > 0 ? `<span class="audio-offer__saving">${escapeHtml(tr('audio_offer_saving', { price: formatPrice(saving) }))}</span>` : ''}
            </span>
            <span class="audio-offer__side">
                <span class="audio-offer__price">${escapeHtml(formatPrice(offer.amount))}</span>
                <span class="audio-offer__radio" aria-hidden="true"></span>
            </span>
        </button>`;
    }).join('');
    if (tariffTab === 'audio') renderTariffBuyBar();
}
// Покупка с вкладки «Аудио лимиты»: ссылку Payme даёт сервер; оплату открываем, только если сумма в ответе совпала
// с той, что на кнопке (как в окне пакета). После возврата из Payme баланс проверяет общий checkVoiceoverPayment.
async function buyVoiceoverOffer(index, button) {
    const offer = tariffAudioOffers()[index];
    if (!offer || buyingVoiceoverOffer || !tariffAudioAllowed()) return;
    buyingVoiceoverOffer = true;
    const label = button ? button.innerHTML : '';
    if (button) { button.disabled = true; button.innerHTML = packBuyContent(tr('audio_pay_opening'), 'hourglass'); }
    try {
        const body = { language: currentLang };
        if (offer.pack) { if (offer.pack.id) body.pack_id = offer.pack.id; else body.pack = true; }
        const data = await api('/api/user/voiceover-payment-link', { method: 'POST', body });
        if (!data.url || Number(data.amount) !== offer.amount) throw new Error(tr(offer.pack ? 'pack_error' : 'error_generic'));
        awaitingVoiceoverPayment = { balanceBefore: voiceoversLeft };
        openPayment(data);
    } catch (err) {
        console.error(err);
        showAlert(err.message || tr('error_generic'));
    } finally {
        buyingVoiceoverOffer = false;
        if (button && button.isConnected) { button.disabled = false; button.innerHTML = label; }
    }
}
// Старое имя функции: на случай, если Telegram показал закэшированный index.html
function initiatePayment() { openTariffs(); }

// Какой тариф выделен при открытии окна: действующий → «Старт» → с акцией → «Популярный» → первый, который можно выбрать.
// До 26.12.2026 первым шёл тариф с акцией: новичку сразу выделялся самый дешёвый, хотя покупали чаще «Старт».
function defaultTariffId(items) {
    const pick = (test) => { const found = items.find(test); return found ? found.id : null; };
    const open = (i) => i.state !== 'blocked_children';
    return pick(i => i.state === 'current')
        || pick(i => open(i) && i.id === TARIFF_RECOMMENDED)
        || pick(i => open(i) && i.promo_amount !== null && i.promo_amount !== undefined)
        || pick(i => open(i) && i.id === TARIFF_POPULAR)
        || pick(open)
        || (items[0] ? items[0].id : null);
}
function selectedTariff(items) {
    if (!items.some(i => i.id === tariffSelectedId)) tariffSelectedId = defaultTariffId(items);
    return items.find(i => i.id === tariffSelectedId) || null;
}
// Цена тарифа на выбранный срок: несколько месяцев (акции на них нет) → акция → обычная цена
function tariffPriceOf(item, months) {
    const term = termOf(item, months || 1);
    const promo = !term && item.promo_amount !== null && item.promo_amount !== undefined;
    return { term, promo, amount: term ? term.amount : (promo ? item.promo_amount : item.price_amount) };
}
function tariffCardMarkup(item, context) {
    const id = escapeHtml(item.id);
    const { term, promo, amount } = tariffPriceOf(item, context.months);
    const current = item.state === 'current';
    const blocked = item.state === 'blocked_children';
    const selected = item.id === context.selectedId;

    // Три колонки: подпись сверху, значение жирным — дети, сказка каждый вечер, озвучки в месяц (цена доп. озвучки — под карточками)
    const features = [
        [tr('tariff_lbl_kids'), item.max_children === 1 ? tr('tariff_children_one') : tr('tariff_children_many', { n: item.max_children })],
        [tr('tariff_lbl_tales'), tr('tariff_val_tales')],
        [tr('tariff_lbl_voice'), item.voiceovers > 0 ? tr('tariff_val_voice', { n: item.voiceovers }) : tr('tariff_val_voice_none')]
    ].map(([label, value]) => `<span class="tariff-feature">${escapeHtml(label)}<b>${escapeHtml(value)}</b></span>`).join('');

    // Бейдж: «Ваш тариф» важнее акции, акция важнее «Популярного»
    const badge = current ? `<span class="tariff-badge tariff-badge--current">${escapeHtml(tr('tariff_badge_current'))}</span>`
        : (item.coupon && promo ? `<span class="tariff-badge tariff-badge--popular">${iconText('star-fill', tr('tariff_badge_coupon'))}</span>`
        : promo ? `<span class="tariff-badge tariff-badge--promo">${iconText('flame', tr('tariff_badge_promo'))}</span>`
        : (item.id === TARIFF_POPULAR ? `<span class="tariff-badge tariff-badge--popular">${escapeHtml(tr('tariff_badge_popular'))}</span>` : ''));

    const oldAmount = promo ? item.price_amount : (term && Number(term.discount_percent) > 0 ? item.price_amount * term.months : null);
    const per = term ? tr('tariff_per_term', { n: term.months }) : tr('tariff_per_period');
    const perMonth = term && term.monthly_amount ? `<span class="tariff-price__per">${escapeHtml(tr('tariff_per_month_equiv', { price: formatPrice(term.monthly_amount) }))}</span>` : '';
    const tag = tariffTag(item);
    const promoLine = item.coupon && promo ? `
            <span class="tariff-promo tariff-promo--coupon"><span>${escapeHtml(tr('tariff_coupon_line'))}</span></span>` : promo ? `
            <span class="tariff-promo">
                <span>${escapeHtml(tr('tariff_promo_first'))}</span>
                <span class="tariff-promo__left">${escapeHtml(tr('tariff_promo_left'))} <b id="tariffPromoCountdown">--:--:--</b></span>
            </span>` : '';
    const hint = blocked ? `<span class="tariff-card__hint">${escapeHtml(tr('tariff_blocked', { count: context.t.children_count, max: item.max_children }))}</span>` : '';

    return `
        <button class="tariff-card tariff-card--${id}${selected ? ' is-selected' : ''}${current ? ' is-current' : ''}${blocked ? ' is-blocked' : ''}${promo ? ' has-promo' : ''}" type="button" role="radio" aria-checked="${selected}" data-tariff-action="select" data-tariff-id="${id}">
            ${badge}
            <span class="tariff-card__head">
                <span class="tariff-card__title">
                    <span class="tariff-card__name">${escapeHtml(tariffName(item.id))}</span>
                    ${tag ? `<span class="tariff-card__tag">${escapeHtml(tag)}</span>` : ''}
                </span>
                <span class="tariff-price">
                    ${oldAmount ? `<span class="tariff-price__old">${escapeHtml(formatPrice(oldAmount))}</span>` : ''}
                    <span class="tariff-price__num">${escapeHtml(formatPrice(amount))}</span>
                    <span class="tariff-price__per">${escapeHtml(per)}</span>
                    ${perMonth}
                </span>
                <span class="tariff-card__radio" aria-hidden="true"></span>
            </span>
            <span class="tariff-features">${features}</span>${promoLine}${hint}
        </button>`;
}
// Строка внизу окна: что выбрано и кнопка. Тарифы — «Оплатить / Продлить / Перейти», а если детей больше, чем позволяет
// выбранный тариф, — «К профилям»; вкладка «Аудио лимиты» — «Купить» выбранную озвучку или пакет
function renderTariffBuyBar() {
    const bar = el('tariffBuyBar');
    const button = el('tariffBuyBtn');
    if (!bar || !button || !profileData || !profileData.tariffs) return;
    let label = '';
    let value = ['', ''];               // [название, цена]: длинное название сокращается многоточием, цена видна всегда
    let text = '';
    let ghost = false;
    if (tariffTab === 'audio') {
        const offer = selectedAudioOffer();
        if (offer) {
            label = tr('tariff_bar_choice');
            value = [audioOfferName(offer), formatPrice(offer.amount)];
            text = tr('tariff_bar_buy');
        }
    } else {
        const t = profileData.tariffs;
        const item = selectedTariff(tariffItems());
        if (item) {
            const access = profileData.access || {};
            const switching = !!(access.hasAccess && !access.isTrial && !t.legacy);
            label = tr('tariff_bar_plan');
            value = [tariffName(item.id), formatPrice(tariffPriceOf(item, tariffTermMonths).amount)];
            if (item.state === 'blocked_children') { text = tr('tariff_bar_children'); ghost = true; }
            else if (item.state === 'current') text = tr('tariff_bar_renew');
            else text = tr(switching ? 'tariff_bar_switch' : 'tariff_bar_pay');
        }
    }
    bar.hidden = !text;
    if (!text) return;
    setText('tariffBuyLabel', label);
    const valueNode = el('tariffBuyValue');
    if (valueNode) valueNode.innerHTML = `<span class="tariff-buybar__name">${escapeHtml(value[0])}</span><span class="tariff-buybar__price"> · ${escapeHtml(value[1])}</span>`;
    if (!button.disabled) button.textContent = text;
    button.classList.toggle('tariff-buybar__btn--ghost', ghost);
}
// Выделить карточку без перерисовки окна (таймер акции в карточке продолжает идти)
function markSelected(box, attr, value) {
    if (!box) return;
    box.querySelectorAll(`[${attr}]`).forEach((node) => {
        const on = node.getAttribute(attr) === value;
        node.classList.toggle('is-selected', on);
        node.setAttribute('aria-checked', String(on));
    });
}
function selectTariff(id) {
    if (!id || id === tariffSelectedId) return;
    tariffSelectedId = id;
    markSelected(el('tariffCards'), 'data-tariff-id', id);
    renderTariffBuyBar();
    haptic('select');
}
function selectAudioOffer(key) {
    if (!key || key === tariffAudioPick) return;
    tariffAudioPick = key;
    markSelected(el('tariffAudioList'), 'data-offer-key', key);
    renderTariffBuyBar();
    haptic('select');
}
// Кнопка внизу окна: оплатить выбранный тариф (или перейти к профилям детей) / купить выбранные озвучки
function buyFromBar(button) {
    if (tariffTab === 'audio') {
        const chosen = selectedAudioOffer();
        const index = chosen ? tariffAudioOffers().findIndex(o => audioOfferKey(o) === audioOfferKey(chosen)) : -1;
        if (index >= 0) Promise.resolve(buyVoiceoverOffer(index, button)).then(renderTariffBuyBar);
        return;
    }
    const item = profileData && profileData.tariffs ? selectedTariff(tariffItems()) : null;
    if (!item) return;
    if (item.state === 'blocked_children') { closeTariffs(); showChildrenSection(); return; }
    Promise.resolve(payForTariff(item.id, button)).then(renderTariffBuyBar);
}
function renderTariffSheet() {
    const sheet = el('tariffSheet');
    if (!sheet || !profileData || !profileData.tariffs) return;
    const t = profileData.tariffs;
    const access = profileData.access || {};
    const payment = profileData.payment || {};
    const activeSub = !!(access.hasAccess && !access.isTrial);
    const switching = activeSub && !t.legacy;       // есть действующий тариф: смена начинается сразу

    const cards = el('tariffCards');
    // Порядок карточек задаёт админка (вкладка «Тарифы», поле «Порядок»): сервер присылает тарифы уже по нему, здесь ничего не переставляем
    const items = tariffItems();
    const termList = tariffAvailableTerms(items);
    if (!termList.includes(tariffTermMonths)) tariffTermMonths = 1;
    renderTariffTerms(items, termList);

    setText('tariffSheetTitle', tr(activeSub ? 'tariff_sheet_title_change' : 'tariff_sheet_title_choose'));
    setText('tariffSheetSub', items.length < t.items.length ? tr('tariff_sheet_sub_kids', { n: tariffMinKids })
        : tr(tariffTermMonths > 1 ? 'tariff_sheet_sub_term' : 'tariff_sheet_sub', { n: tariffTermMonths }));
    const closeBtn = el('tariffSheetClose');
    if (closeBtn) closeBtn.setAttribute('aria-label', tr('tariff_sheet_close'));
    setText('tariffSheetBackLabel', tr('tariff_back'));
    // Вкладки — только при оплаченном тарифе; иначе в окне одни тарифы, как раньше
    const withAudio = tariffAudioAllowed();
    if (!withAudio) tariffTab = 'plans';
    const tabs = el('tariffTabs');
    if (tabs) tabs.style.display = withAudio ? 'grid' : 'none';
    [['plans', 'tariffTabPlans', 'tariffPanePlans', 'tariff_tab_plans'], ['audio', 'tariffTabAudio', 'tariffPaneAudio', 'tariff_tab_audio']].forEach(([name, tabId, paneId, key]) => {
        const on = tariffTab === name;
        const tab = el(tabId);
        if (tab) { tab.textContent = tr(key); tab.classList.toggle('is-active', on); tab.setAttribute('aria-selected', String(on)); }
        const pane = el(paneId);
        if (pane) pane.hidden = !on;
    });
    sheet.setAttribute('aria-labelledby', tariffTab === 'audio' ? 'tariffAudioTitle' : 'tariffSheetTitle');
    renderTariffAudio();

    let note = '';
    if (activeSub && t.legacy) note = tr('tariff_note_legacy', { date: formatDate(access.endDate) });
    else if (switching) note = tr('tariff_note_change');
    else if (access.hasAccess && access.isTrial) note = tr('tariff_note_trial');
    const noteNode = el('tariffNote');
    if (noteNode) { noteNode.textContent = note; noteNode.style.display = note ? 'block' : 'none'; }

    const chosen = selectedTariff(items);
    if (cards) {
        cards.setAttribute('aria-label', tr(activeSub ? 'tariff_sheet_title_change' : 'tariff_sheet_title_choose'));
        cards.innerHTML = items.map(item => tariffCardMarkup(item, { t, switching, months: tariffTermMonths, selectedId: chosen ? chosen.id : null })).join('');
    }
    renderTariffBuyBar();
    // Цена доп. озвучки — одной строкой под карточками, если она одинакова на всех тарифах
    const extra = items.map(i => i.extra_voiceover_amount);
    const foot = el('tariffFoot');
    if (foot) {
        const same = extra.length > 0 && extra.every(v => v !== null && v !== undefined && v === extra[0]);
        foot.textContent = same ? tr('tariff_foot_extra', { price: formatPrice(extra[0]) }) : '';
        foot.style.display = same ? 'block' : 'none';
    }

    if (tariffTimerInterval) { clearInterval(tariffTimerInterval); tariffTimerInterval = null; }
    if (tariffTermMonths === 1 && payment.promo_active && payment.promo_deadline && t.items.some(i => i.promo_amount && !i.coupon)) {
        tariffTimerInterval = runCountdown(new Date(payment.promo_deadline).getTime(),
            text => { const node = el('tariffPromoCountdown'); if (node) node.textContent = text; },
            () => { tariffTimerInterval = null; reloadProfileAfterPromo(); });
    }
}
// Кнопки окна: закрыть, вкладки, срок, выбор карточки, кнопка оплаты внизу, переход к профилям детей
document.addEventListener('click', (event) => {
    const node = event.target.closest('[data-tariff-action]');
    if (!node) return;
    const action = node.getAttribute('data-tariff-action');
    if (action === 'close') closeTariffs();
    else if (action === 'open') openTariffs(node.getAttribute('data-tariff-source') || 'other', null, { minKids: node.getAttribute('data-tariff-kids') });
    else if (action === 'select') selectTariff(node.getAttribute('data-tariff-id'));
    else if (action === 'select-audio') selectAudioOffer(node.getAttribute('data-offer-key'));
    else if (action === 'buy') buyFromBar(node);
    else if (action === 'tab') setTariffTab(node.getAttribute('data-tariff-tab'));
    else if (action === 'term') {
        const months = Math.floor(Number(node.getAttribute('data-term-months')));
        if (months >= 1 && months !== tariffTermMonths) { tariffTermMonths = months; renderTariffSheet(); haptic('select'); }
    }
    else if (action === 'children') {
        closeTariffs();
        showChildrenSection();
    }
});
document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && tariffSheetOpen) closeTariffs(); });

// =====================================================================
// ОПЛАТА: ссылку собирает сервер (тариф и цену выбирает он же)
// =====================================================================
async function payForTariff(tariffId, button) {
    if (!userExists || payingTariff || !profileData || !profileData.tariffs) return;
    const t = profileData.tariffs;
    const item = t.items.find(i => i.id === tariffId);
    if (!item || item.state === 'blocked_children') return;
    const term = termOf(item, tariffTermMonths);                 // null — оплата на месяц
    // Нажали «Выбрать / Продлить» — ещё до вопроса про смену тарифа и до ссылки Payme
    trackAppEvent(withOfferRid({ event_name: 'subscription_cta_clicked', tariff_key: tariffId, plan_state: planStateForEvent() }));

    // Смена тарифа посреди оплаченного периода: остаток прежнего не сохраняется — спрашиваем
    const access = profileData.access || {};
    if (item.state !== 'current' && access.hasAccess && !access.isTrial && !t.legacy) {
        const ok = await showConfirm(tr('tariff_change_confirm', { name: tariffName(item.id), date: formatDate(access.endDate) }));
        if (!ok) return;
    }

    payingTariff = true;
    const label = button ? button.innerHTML : '';
    if (button) { button.disabled = true; button.innerText = tr('payment_opening'); }
    try {
        const body = withOfferRid({ tariff: tariffId, language: currentLang });
        if (term) body.months = term.months;
        const data = await api('/api/app/payment-link', { method: 'POST', body });
        // Сервер должен выставить именно выбранный срок: если сумма другая (например, сервер ещё старой версии), оплату не открываем,
        // чтобы человек не заплатил за месяц, думая, что берёт несколько
        if (term && (Number(data.months) !== term.months || Number(data.amount) !== Number(term.amount) || !data.url)) throw new Error(tr('tariff_term_error'));
        paymentSnapshot = {
            status: profileData.user.subscription_status,
            endDate: access.endDate || null,
            tariff: t.current || null
        };
        awaitingPayment = true;
        openPayment(data);
    } catch (err) {
        console.error(err);
        showAlert(err.message || tr('error_generic'));
    } finally {
        payingTariff = false;
        if (button && button.isConnected) { button.disabled = false; button.innerHTML = label; }
    }
}
function subscribeReturnFromPayment() {
    if (window.paymentReturnBound) return;
    window.paymentReturnBound = true;

    const onReturn = () => {
        if (awaitingPayment) checkPaymentResult(true);
        if (awaitingVoiceoverPayment) checkVoiceoverPayment(true);
        checkGiftPaymentReturn();
    };
    try { if (tg && tg.onEvent) tg.onEvent('activated', onReturn); } catch (e) { /* старые клиенты */ }
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') onReturn();
    });
}
async function checkPaymentResult(retryOnce) {
    try {
        await loadProfile();
        const access = profileData.access || {};
        const currentId = profileData.tariffs ? profileData.tariffs.current : null;
        const paid = profileData.user && profileData.user.subscription_status === 'active' &&
            (!paymentSnapshot || paymentSnapshot.status !== 'active' || access.endDate !== paymentSnapshot.endDate ||
                currentId !== paymentSnapshot.tariff);
        if (paid) {
            awaitingPayment = false;
            paymentSnapshot = null;
            closeTaleOffer();
            closeTariffs();
            loadUserStories();   // закрытые сказки архива открываются сразу после оплаты
            const date = formatDate(access.endDate);
            showAlert(currentId ? tr('payment_success_tariff', { name: tariffName(currentId), date }) : tr('payment_success', { date }));
        } else if (retryOnce) {
            setTimeout(() => checkPaymentResult(false), 5000);
        }
    } catch (err) {
        console.error('Не удалось обновить статус после оплаты:', err);
    }
}
// =====================================================================
// ДЕТИ (вкладка «Дети»)
// Блок 1 — сводка: сколько детей можно добавить по тарифу, кто уже добавлен, кнопка «Добавить ребёнка»
// (мест нет: в пробном — «Все добавлены», тариф ради продолжения сказок и отдельно — место для ещё одного ребёнка;
// с оплаченным тарифом — «Обновить тариф», только тарифы, где детей больше; больше мест нет ни в одном тарифе — кнопки нет).
// Блок 2 — карточки детей: имя, пол, язык сказок, «Изменить», «Удалить».
// Добавление и правка — на отдельном экране kidsFormScreen (ниже).
// =====================================================================
const TALE_LANGS = [['ru', '🇷🇺 Русский'], ['uz', "🇺🇿 O'zbekcha"], ['en', '🇬🇧 English']];

function languageBadge(language) {
    return language === 'ru' ? '🇷🇺 RU' : (language === 'uz' ? '🇺🇿 UZ' : '🇬🇧 EN');
}
function genderLabel(gender) {
    return tr(gender === 'M' ? 'btn_boy' : 'btn_girl');
}
// «Лайт» и «MAX»; «A», «Б» и «В»
function joinWords(list) {
    return list.length < 2 ? (list[0] || '') : list.slice(0, -1).join(', ') + ' ' + tr('word_and') + ' ' + list[list.length - 1];
}
function renderKidsSummary() {
    const box = el('kidsSummary');
    if (!box) return;
    if (!userExists) { box.innerHTML = ''; box.style.display = 'none'; return; }
    box.style.display = 'block';

    const count = allChildren.length;
    const max = maxChildren;
    const free = Math.max(0, max - count);
    const access = (profileData && profileData.access) || {};

    let text;
    let button = '';
    if (free > 0) {
        if (max === 1) text = tr('kids_info_one');
        else if (!count) text = tr('kids_info_empty', { max });
        else text = tr('kids_info_free', { max, count, free });
        button = `<button class="primary-btn" type="button" onclick="openKidsForm()">${iconText('plus', tr('kids_btn_add'))}</button>`;
    } else {
        const bigger = tariffsForKids(count + 1);      // тарифы, где помещается ещё один ребёнок
        const more = (cls, label) => `<button class="${cls}" type="button" data-tariff-action="open" data-tariff-source="children_limit" data-tariff-kids="${count + 1}">${escapeHtml(tr(label))}</button>`;
        const pick = `<button class="primary-btn" type="button" data-tariff-action="open" data-tariff-source="children_limit">${escapeHtml(tr('btn_pick_tariff'))}</button>`;
        if (access.hasAccess && access.isTrial) {
            // Раньше здесь было «максимум, обновите тариф», хотя «Старт» и «Кидс» тоже на троих: предлагаем то, что тариф даёт на деле
            text = tr('kids_info_trial_full', { max, date: formatDayMonth(access.endDate) });
            if (bigger.length) text += ' ' + tr('kids_info_trial_more', { names: joinWords(bigger.map(i => `«${tariffName(i.id)}»`)) });
            button = pick + (bigger.length ? more('kids-summary__more', 'kids_btn_more') : '');
        } else if (access.hasAccess) {
            text = tr(bigger.length ? 'kids_info_full' : 'kids_info_top', { max });
            button = bigger.length ? more('primary-btn', 'kids_btn_upgrade') : '';
        } else {
            text = tr('kids_info_ended', { max });
            button = pick;
        }
    }

    const names = count
        ? `<ul class="kids-summary__list">${allChildren.map(child =>
            `<li><span class="kids-summary__name">${escapeHtml(child.name)}</span><span class="kids-summary__gender">${escapeHtml(genderLabel(child.gender))}</span></li>`).join('')}</ul>`
        : '';

    box.innerHTML = `
        <div class="kids-summary__count">${escapeHtml(tr('kids_summary_count', { count, max }))}</div>
        <p class="kids-summary__text">${escapeHtml(text)}</p>
        ${names}
        ${button}`;
}
function renderChildren() {
    renderKidsSummary();
    renderHomeIncluded();
    const container = el('childrenList');
    if (!container) return;

    if (!allChildren.length) {
        container.innerHTML = `<p class="empty-note">${escapeHtml(tr('no_profiles'))}</p>`;
        return;
    }
    container.innerHTML = allChildren.map(child => `
        <div class="child-card kid-card">
            <div class="child-info">
                <span class="child-name">${escapeHtml(child.name)}</span>
                <span class="child-details">${escapeHtml(genderLabel(child.gender))} · ${languageBadge(child.language)}</span>
            </div>
            <div class="kid-card__actions">
                <button class="kid-btn" type="button" data-id="${escapeHtml(child.id)}" onclick="openKidsForm(this.dataset.id)">${iconText('edit', tr('kids_btn_edit'))}</button>
                <button class="kid-btn kid-btn--danger" type="button" data-id="${escapeHtml(child.id)}" onclick="deleteChild(this.dataset.id)">${iconText('trash', tr('kids_btn_delete'))}</button>
            </div>
        </div>`).join('');
}
async function deleteChild(id) {
    // Окно Telegram вмещает не больше 256 символов — длинное имя укорачиваем
    const child = allChildren.find(c => String(c.id) === String(id));
    const name = child && child.name ? String(child.name).slice(0, 40) : '';
    if (!(await showConfirm(tr('confirm_delete_child', { name })))) return;
    try {
        await api(`/api/app/children/${encodeURIComponent(id)}`, { method: 'DELETE' });
        await loadProfile();
    } catch (err) {
        console.error(err);
        showAlert(err.message || tr('error_generic'));
    }
}
// =====================================================================
// ЭКРАН «ДОБАВИТЬ ДЕТЕЙ» / «ИЗМЕНИТЬ ДАННЫЕ РЕБЁНКА»
// Добавление: сначала одна строка «Ребёнок №N». Ещё строку добавляет кнопка «Добавить ещё ребёнка» (пока есть свободные
// места тарифа), лишнюю строку можно убрать. Пустые строки пропускаются. Правка: одна строка с данными ребёнка.
// Имя — в алфавите языка сказок (name-script.js): у каждой строки своя защита поля и свой выбор языка.
// Одно поле — одно имя: перечисление («Тимур и Ясмина», «Солиха, Ирода») не принимаем, на 3 слова и больше переспрашиваем.
// =====================================================================
let kidsForm = null;             // { mode: 'add' | 'edit', childId, rows: [{ number, node, guard, sepTyped }], busy }

function nameHintText(taleLang) {
    return tr(taleLang === 'uz' ? 'name_hint_lat_uz' : taleLang === 'en' ? 'name_hint_lat_en' : 'name_hint_cyr');
}
// Сколько детей ещё можно добавить по тарифу (строк в форме добавления — не больше)
function kidsFormFree() {
    return Math.max(0, maxChildren - allChildren.length);
}
// Можно ли в форме добавить ещё строку
function kidsFormCanAddRow() {
    return !!kidsForm && kidsForm.mode === 'add' && kidsForm.rows.length < kidsFormFree();
}
// «В одном поле — одно имя» + совет про кнопку «Добавить ещё ребёнка», если места ещё есть
function oneNameText() {
    return tr('kids_form_one_name') + (kidsFormCanAddRow() ? ' ' + tr('kids_form_add_separately') : '');
}
function kidRowMarkup(number, child, removable) {
    const lang = child ? child.language : currentLang;
    const gender = child ? child.gender : '';
    const remove = removable
        ? `<button type="button" class="kid-row__remove" data-tr="kids_form_remove_row" data-tr-icon="close" onclick="removeKidRow(this)">${iconText('close', tr('kids_form_remove_row'))}</button>`
        : '';
    return `
        <div class="kid-row glass-panel" data-kid-row="${number}">
            <div class="kid-row__head">
                <h3 class="kid-row__title" data-kid-number="${number}">${escapeHtml(tr('kids_row_title', { n: number }))}</h3>
                ${remove}
            </div>
            <label data-tr="label_name">${escapeHtml(tr('label_name'))}</label>
            <input type="text" class="kid-row__name" data-tr-placeholder="placeholder_name" placeholder="${escapeHtml(tr('placeholder_name'))}" autocomplete="off" maxlength="40" value="${escapeHtml(child ? child.name : '')}">
            <p class="kid-row__warn" hidden></p>
            <label data-tr="label_gender">${escapeHtml(tr('label_gender'))}</label>
            <div class="radio-group kid-row__gender">
                <div class="radio-label${gender === 'F' ? ' selected' : ''}" data-kid-gender="F" data-tr="btn_girl" data-tr-icon="girl" role="button" tabindex="0">${iconText('girl', tr('btn_girl'))}</div>
                <div class="radio-label${gender === 'M' ? ' selected' : ''}" data-kid-gender="M" data-tr="btn_boy" data-tr-icon="boy" role="button" tabindex="0">${iconText('boy', tr('btn_boy'))}</div>
            </div>
            <label data-tr="label_lang">${escapeHtml(tr('label_lang'))}</label>
            <select class="kid-row__lang">
                ${TALE_LANGS.map(([code, title]) => `<option value="${code}"${code === lang ? ' selected' : ''}>${escapeHtml(title)}</option>`).join('')}
            </select>
        </div>`;
}
function refreshKidsFormTexts() {
    if (!kidsForm) return;
    const edit = kidsForm.mode === 'edit';
    setText('kidsFormTitle', tr(edit ? 'kids_form_title_edit' : 'kids_form_title_add'));
    if (!kidsForm.busy) setText('kidsFormSaveBtn', tr(edit ? 'btn_save_edit' : 'kids_form_btn_add'));
    const info = el('kidsFormInfo');
    if (info) {
        const free = kidsFormFree();
        if (edit) info.innerText = tr('kids_form_info_edit');
        else if (maxChildren === 1) info.innerText = tr('kids_info_one');
        else info.innerText = tr(free === 1 ? 'kids_form_info_last' : 'kids_form_info', { max: maxChildren, free });
    }
    const addRowBtn = el('kidsFormAddRowBtn');
    if (addRowBtn) {
        addRowBtn.style.display = kidsFormCanAddRow() ? 'block' : 'none';
        addRowBtn.disabled = !!kidsForm.busy;
        addRowBtn.innerHTML = iconText('plus', tr('kids_form_add_row'));
    }
    const screen = el('kidsFormScreen');
    if (!screen) return;
    screen.querySelectorAll('[data-tr]').forEach(node => {
        const name = node.getAttribute('data-tr-icon');   // подпись с иконкой спрайта
        if (name) node.innerHTML = iconText(name, tr(node.getAttribute('data-tr')));
        else node.innerText = tr(node.getAttribute('data-tr'));
    });
    screen.querySelectorAll('[data-tr-placeholder]').forEach(node => { node.placeholder = tr(node.getAttribute('data-tr-placeholder')); });
    screen.querySelectorAll('[data-kid-number]').forEach(node => { node.innerText = tr('kids_row_title', { n: node.getAttribute('data-kid-number') }); });
    kidsForm.rows.forEach(row => {
        if (row.guard) row.guard.refresh();
        updateKidRowWarn(row);
    });
}
// Подсказка «одно поле — одно имя» под полем имени: видна, пока в поле перечислены несколько детей
function kidRowSeveral(row) {
    const input = row.node.querySelector('.kid-row__name');
    const select = row.node.querySelector('.kid-row__lang');
    const value = input ? input.value : '';
    if (!value.trim() || !window.NameScript || !NameScript.severalNames) return false;
    const several = NameScript.severalNames(value, select ? select.value : currentLang);
    // Запятую и «/» поле стирает сразу (name-script.js), поэтому помним, что их вводили: «Тимур, Ясмина» → «Тимур Ясмина»
    return several.joined || (row.sepTyped && several.words >= 2);
}
function updateKidRowWarn(row) {
    const warn = row.node.querySelector('.kid-row__warn');
    if (!warn) return;
    const input = row.node.querySelector('.kid-row__name');
    if (row.sepTyped && input && !input.value.trim()) row.sepTyped = false;   // поле очистили — начинаем заново
    const show = kidRowSeveral(row);
    warn.hidden = !show;
    if (show) warn.innerText = oneNameText();
}
// Защита поля имени и подсказки для строки формы
function bindKidRow(node, child) {
    const input = node.querySelector('.kid-row__name');
    const select = node.querySelector('.kid-row__lang');
    let guard = null;
    if (window.NameScript && input && select) {
        guard = NameScript.bind(input, {
            getLang: () => select.value,
            uiLang: () => currentLang,
            t: (key, params) => tr('name_' + key, params)
        });
        select.addEventListener('change', () => guard.recheck());
        if (child) guard.recheck();   // старое имя в чужом алфавите: подсказка и кнопка перевода, текст не трогаем
    }
    const row = { number: Number(node.getAttribute('data-kid-row')), node, guard, sepTyped: false };
    if (input) {
        // Знаки перечисления ловим до того, как поле их сотрёт
        input.addEventListener('beforeinput', (event) => {
            if (event && typeof event.data === 'string' && /[,;\/&+|\\\n]/.test(event.data)) row.sepTyped = true;
        });
        input.addEventListener('input', () => updateKidRowWarn(row));
    }
    if (select) select.addEventListener('change', () => updateKidRowWarn(row));
    return row;
}
// Номера строк «Ребёнок №N» по порядку (после удаления строки)
function renumberKidRows() {
    if (!kidsForm || kidsForm.mode !== 'add') return;
    kidsForm.rows.forEach((row, i) => {
        row.number = allChildren.length + i + 1;
        row.node.setAttribute('data-kid-row', String(row.number));
        const title = row.node.querySelector('[data-kid-number]');
        if (title) title.setAttribute('data-kid-number', String(row.number));
    });
}
function openKidsForm(editId) {
    if (!userExists) return;
    const box = el('kidsFormRows');
    const screen = el('kidsFormScreen');
    if (!box || !screen) return;

    let number;
    let child = null;
    if (editId !== undefined && editId !== null) {
        const index = allChildren.findIndex(c => String(c.id) === String(editId));
        if (index < 0) return;
        child = allChildren[index];
        number = index + 1;
    } else {
        if (allChildren.length >= maxChildren) { renderKidsSummary(); return; }
        number = allChildren.length + 1;      // сначала — один ребёнок; ещё — кнопкой «Добавить ещё ребёнка»
    }

    box.innerHTML = kidRowMarkup(number, child, false);
    kidsForm = { mode: child ? 'edit' : 'add', childId: child ? child.id : null, rows: [], busy: false };
    box.querySelectorAll('[data-kid-row]').forEach(node => { kidsForm.rows.push(bindKidRow(node, child)); });
    refreshKidsFormTexts();
    screen.style.display = 'flex';
    screen.scrollTop = 0;
}
// «Добавить ещё ребёнка»: новая пустая строка внизу формы
function addKidRow() {
    if (!kidsFormCanAddRow() || kidsForm.busy) return;
    const box = el('kidsFormRows');
    if (!box) return;
    const number = allChildren.length + kidsForm.rows.length + 1;
    box.insertAdjacentHTML('beforeend', kidRowMarkup(number, null, true));
    const node = box.lastElementChild;
    kidsForm.rows.push(bindKidRow(node, null));
    refreshKidsFormTexts();
    haptic('select');
    try { node.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) { /* старый WebView */ }
    const input = node.querySelector('.kid-row__name');
    if (input) setTimeout(() => { try { input.focus(); } catch (e) { /* ignore */ } }, 350);
}
// «Убрать»: удаляет добавленную строку (первую строку убрать нельзя)
function removeKidRow(button) {
    if (!kidsForm || kidsForm.busy || kidsForm.mode !== 'add') return;
    const node = button && button.closest ? button.closest('[data-kid-row]') : null;
    const index = node ? kidsForm.rows.findIndex(row => row.node === node) : -1;
    if (index <= 0) return;
    kidsForm.rows.splice(index, 1);
    node.remove();
    renumberKidRows();
    refreshKidsFormTexts();
}
function closeKidsForm() {
    if (kidsForm && kidsForm.busy) return;
    kidsForm = null;
    hide('kidsFormScreen');
    const box = el('kidsFormRows');
    if (box) box.innerHTML = '';
}
// Выбор пола в строке (нажатие и клавиатура)
function pickKidGender(node) {
    const group = node.parentNode;
    if (!group) return;
    group.querySelectorAll('[data-kid-gender]').forEach(item => item.classList.toggle('selected', item === node));
}
document.addEventListener('click', (event) => {
    const node = event.target.closest ? event.target.closest('[data-kid-gender]') : null;
    if (node) pickKidGender(node);
});
document.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const node = event.target && event.target.matches && event.target.matches('[data-kid-gender]') ? event.target : null;
    if (node) { event.preventDefault(); pickKidGender(node); }
});
// Читает строки формы. Возвращает { items } или { error } (текст для окна)
function collectKidsForm() {
    const items = [];
    for (const row of kidsForm.rows) {
        const input = row.node.querySelector('.kid-row__name');
        const select = row.node.querySelector('.kid-row__lang');
        const picked = row.node.querySelector('[data-kid-gender].selected');
        let name = input ? input.value.trim() : '';
        const language = select ? select.value : currentLang;
        if (!name) {
            if (kidsForm.mode === 'edit') return { error: tr('alert_enter_child_name') };
            continue;            // пустая строка — это место просто не заполняли
        }
        if (!picked) return { error: tr('kids_form_gender', { n: row.number }) };
        const gender = picked.getAttribute('data-kid-gender');
        // Имя — в алфавите языка сказок. Старое имя при правке только пола не трогаем (так же решает и сервер)
        const original = kidsForm.mode === 'edit' ? allChildren.find(c => String(c.id) === String(kidsForm.childId)) : null;
        const nameUnchanged = original && original.name === name && original.language === language;
        let manyWords = false;
        if (!nameUnchanged && window.NameScript) {
            // Одно поле — одно имя: «Тимур и Ясмина», «Солиха, Ирода» — это несколько детей
            if (kidRowSeveral(row)) {
                updateKidRowWarn(row);
                return { error: oneNameText() };
            }
            const checked = NameScript.check(name, language);
            if (checked.foreign) {
                if (row.guard) row.guard.recheck();
                return { error: nameHintText(language) };
            }
            if (!checked.text) return { error: tr('alert_enter_child_name') };
            name = checked.text;
            manyWords = !!NameScript.severalNames && NameScript.severalNames(name, language).words >= 3;
        }
        items.push({ name, gender, language, manyWords });
    }
    if (!items.length) return { error: tr('kids_form_empty') };
    return { items };
}
async function submitKidsForm() {
    if (!kidsForm || kidsForm.busy) return;
    const collected = collectKidsForm();
    if (collected.error) return showAlert(collected.error);
    // Имя из 3 слов и больше: двойные имена бывают, но чаще так пишут нескольких детей — переспрашиваем
    for (const item of collected.items) {
        if (!item.manyWords) continue;
        const question = tr('kids_form_confirm_words', { name: item.name.slice(0, 40) })
            + (kidsFormCanAddRow() ? ' ' + tr('kids_form_add_separately') : '');
        if (!(await showConfirm(question))) return;
        if (!kidsForm || kidsForm.busy) return;
    }
    collected.items = collected.items.map(({ name, gender, language }) => ({ name, gender, language }));

    const edit = kidsForm.mode === 'edit';
    const hadNoChildren = !allChildren.length;
    const button = el('kidsFormSaveBtn');
    kidsForm.busy = true;
    if (button) { button.disabled = true; button.innerText = tr('saving'); }

    let saved = 0;
    let failure = null;
    try {
        for (const body of collected.items) {
            if (edit) await api(`/api/app/children/${encodeURIComponent(kidsForm.childId)}`, { method: 'PATCH', body });
            else await api('/api/app/children', { method: 'POST', body });
            saved += 1;
        }
    } catch (err) {
        console.error(err);
        failure = err;
    }
    kidsForm.busy = false;
    if (button) button.disabled = false;

    if (failure && !saved) {
        refreshKidsFormTexts();
        const failedLang = collected.items[0].language;
        if (failure.code === 'CHILD_NAME_SEVERAL') return showAlert(oneNameText());
        return showAlert(failure.code === 'CHILD_NAME_SCRIPT' ? nameHintText(failedLang) : (failure.message || tr('error_generic')));
    }

    closeKidsForm();
    try {
        await loadProfile();
    } catch (err) {
        console.error(err);
    }
    switchAppTab('kids');
    if (failure) {
        // Часть детей сохранилась, на следующем сервер ответил ошибкой
        showAlert(tr('kids_form_partial', { saved }) + ' ' + (failure.message || tr('error_generic')));
        return;
    }
    if (edit) return;
    // Пользователь мог добавить ребёнка уже после первого открытия Mini App.
    siteDemoClaimChecked = false;
    const claimedDemo = await claimPendingSiteDemo();
    if (claimedDemo && claimedDemo.storyId) {
        const nextUrl = new URL(window.location.href);
        nextUrl.searchParams.set('story_id', claimedDemo.storyId);
        window.history.replaceState({}, '', nextUrl.toString());
        switchAppTab('stories');
        await openReader(claimedDemo.storyId);
    } else if (hadNoChildren) {
        // Карточка «Первая сказка» появляется на вкладке «Дети», и не все родители её замечают — зовём окном
        offerFirstStoryAfterFirstChild();
    }
}
// =====================================================================
// МОЙ ПРОФИЛЬ: данные родителя из анкеты (можно изменить) и действующий тариф
// =====================================================================
const PARENT_ROLES = [['Мама', 'roleMother'], ['Папа', 'roleFather'], ['Бабушка', 'roleGrandma'], ['Дедушка', 'roleGrandpa'], ['Няня', 'roleNanny']];
let parentEditing = false;
let parentSaving = false;

// В базе роль хранится по-русски («Мама»); показываем на языке интерфейса. Своя роль («Тётя») — как ввели
function roleLabel(value) {
    const known = PARENT_ROLES.find(([role]) => role === value);
    return known ? tr(known[1]) : String(value || '');
}
function infoRow(label, value) {
    return `<div class="info-row"><span class="info-row__label">${escapeHtml(label)}</span><span class="info-row__value">${escapeHtml(value)}</span></div>`;
}
function renderParentCard() {
    const box = el('parentCard');
    if (!box) return;
    const user = profileData && profileData.user;
    if (!user || !user.profile_complete) { box.innerHTML = ''; return; }

    if (!parentEditing) {
        box.innerHTML = `
            ${infoRow(tr('parent_name'), user.parent_name || '—')}
            ${infoRow(tr('parent_age'), user.parent_age ? String(user.parent_age) : '—')}
            ${infoRow(tr('parent_role'), roleLabel(user.parent_role) || '—')}
            <button class="kid-btn info-card__btn" type="button" onclick="startParentEdit()">${iconText('edit', tr('kids_btn_edit'))}</button>`;
        return;
    }
    // Роль не указана (короткая анкета) — пустой пункт «—», а не «Другое» с пустым полем
    const known = !user.parent_role || PARENT_ROLES.some(([role]) => role === user.parent_role);
    const options = (user.parent_role ? '' : '<option value="" selected>—</option>') + PARENT_ROLES.map(([role, key]) =>
        `<option value="${role}"${role === user.parent_role ? ' selected' : ''}>${escapeHtml(tr(key))}</option>`).join('') +
        `<option value="Другое"${known ? '' : ' selected'}>${escapeHtml(tr('roleOther'))}</option>`;
    box.innerHTML = `
        <label for="editParentName">${escapeHtml(tr('labelParentName'))}</label>
        <input type="text" id="editParentName" maxlength="60" autocomplete="off" value="${escapeHtml(user.parent_name || '')}">
        <label for="editParentAge">${escapeHtml(tr('labelParentAge'))}</label>
        <input type="number" id="editParentAge" inputmode="numeric" min="10" max="100" value="${escapeHtml(user.parent_age || '')}">
        <label for="editParentRole">${escapeHtml(tr('labelParentRole'))}</label>
        <select id="editParentRole" onchange="toggleEditCustomRole(this.value)">${options}</select>
        <input type="text" id="editParentCustomRole" maxlength="40" placeholder="${escapeHtml(tr('customRolePlaceholder'))}" value="${escapeHtml(known ? '' : (user.parent_role || ''))}" style="display: ${known ? 'none' : 'block'};">
        <button class="primary-btn" id="editParentSave" type="button" onclick="saveParentEdit()"${parentSaving ? ' disabled' : ''}>${escapeHtml(tr(parentSaving ? 'saving' : 'btn_save_edit'))}</button>
        <button class="cancel-edit" type="button" onclick="cancelParentEdit()" style="display: block;">${escapeHtml(tr('btn_cancel'))}</button>`;
}
function startParentEdit() { parentEditing = true; renderParentCard(); }
function cancelParentEdit() { if (parentSaving) return; parentEditing = false; renderParentCard(); }
function toggleEditCustomRole(value) {
    const input = el('editParentCustomRole');
    if (input) input.style.display = value === 'Другое' ? 'block' : 'none';
}
async function saveParentEdit() {
    if (parentSaving) return;
    const parentName = (el('editParentName') ? el('editParentName').value : '').trim();
    let role = el('editParentRole') ? el('editParentRole').value : '';
    if (role === 'Другое') role = (el('editParentCustomRole') ? el('editParentCustomRole').value : '').trim();
    const age = parseInt(el('editParentAge') ? el('editParentAge').value : '', 10);

    if (!parentName) return showAlert(tr('alert_enter_parent_name'));
    if (!role || isNaN(age) || age < 10 || age > 100) return showAlert(tr('alert_parent_role_age'));

    const button = el('editParentSave');
    parentSaving = true;
    if (button) { button.disabled = true; button.innerText = tr('saving'); }
    try {
        await api('/api/app/parent', { method: 'PATCH', body: { parentName, role, age } });
        parentSaving = false;
        parentEditing = false;
        await loadProfile();
    } catch (err) {
        console.error(err);
        parentSaving = false;
        if (button) { button.disabled = false; button.innerText = tr('btn_save_edit'); }
        showAlert(err.message || tr('error_generic'));
    }
}
// Действующий тариф: название, дата начала и дата окончания
function renderTariffCard() {
    const box = el('tariffCard');
    if (!box) return;
    if (!profileData || !profileData.user) { box.innerHTML = ''; return; }
    const access = profileData.access || {};
    const currentId = profileData.tariffs ? profileData.tariffs.current : null;

    if (!access.hasAccess) {
        box.innerHTML = `
            ${infoRow(tr('tariff_card_name'), tr('tariff_card_none'))}
            <p class="info-card__note">${escapeHtml(tr('tariff_card_none_text'))}</p>
            <button class="primary-btn" type="button" onclick="openTariffs('profile')">${escapeHtml(tr('btn_pick_tariff'))}</button>`;
        return;
    }
    const name = access.isTrial ? tr('tariff_card_trial') : (currentId ? `«${tariffName(currentId)}»` : tr('tariff_card_legacy'));
    box.innerHTML = `
        ${infoRow(tr('tariff_card_name'), name)}
        ${access.startDate ? infoRow(tr('tariff_card_start'), formatDate(access.startDate)) : ''}
        ${access.endDate ? infoRow(tr('tariff_card_end'), formatDate(access.endDate)) : ''}`;
}
// =====================================================================
// ПЕРВАЯ СКАЗКА СРАЗУ (пробный период)
// Карточка с кнопкой «Получить первую сказку сейчас» — на «Главной» и во вкладке «Дети».
// Один ребёнок в профиле — сказка уходит сразу; несколько — спрашиваем «Для кого прислать сказку?».
// Нет детей — отправляем добавлять профиль. Показываем, пока сервер говорит first_story.available.
// Вечерняя сказка приходит как обычно, в своё время.
// =====================================================================
let firstStoryBusy = false;
let firstStoryResult = null;     // { storyId, childName, childNameGen, sent } — после успешной отправки
let firstStorySheetOpen = false;

function firstStoryState() {
    if (firstStoryResult) return 'done';
    if (firstStoryBusy) return 'busy';
    return profileData && profileData.first_story && profileData.first_story.available ? 'ready' : 'hidden';
}
function firstStoryMarkup(state) {
    if (state === 'done') {
        // По-русски «Сказка для Тимура» — родительный падеж даёт сервер; на других языках имя остаётся как есть
        const name = escapeHtml(currentLang === 'ru' && firstStoryResult.childNameGen ? firstStoryResult.childNameGen : firstStoryResult.childName);
        const text = tr(firstStoryResult.sent ? 'first_story_done_text' : 'first_story_done_unsent', { name });
        return `
        <div class="first-story first-story--done" data-first-story-state="done">
            <div class="first-story__head"><span class="first-story__icon" aria-hidden="true">${icon('check-star', 'ic--ok')}</span><span class="first-story__title">${escapeHtml(tr('first_story_done_title'))}</span></div>
            <p class="first-story__text">${text}</p>
            <button type="button" class="first-story__btn" data-first-story-action="read">${escapeHtml(tr('first_story_read_btn'))}</button>
        </div>`;
    }
    const busy = state === 'busy';
    return `
        <div class="first-story" data-first-story-state="${state}">
            <div class="first-story__head"><span class="first-story__icon" aria-hidden="true">${icon('moon', 'ic--gold')}</span><span class="first-story__title">${escapeHtml(tr('first_story_title'))}</span></div>
            <p class="first-story__text">${escapeHtml(withTaleNext('first_story_text'))}</p>
            <button type="button" class="first-story__btn" data-first-story-action="start"${busy ? ' disabled aria-busy="true"' : ''}>${busy ? '<span class="first-story__spin" aria-hidden="true"></span>' + escapeHtml(tr('first_story_sending')) : escapeHtml(tr('first_story_btn'))}</button>
        </div>`;
}
function renderFirstStory() {
    const state = firstStoryState();
    document.querySelectorAll('[data-first-story-slot]').forEach(slot => {
        const inProfile = slot.getAttribute('data-first-story-slot') === 'kids';
        // Под профилями детей кнопка нужна, когда уже есть кого выбирать. Итог «Сказка отправлена» показываем в обоих местах:
        // нажали на вкладке «Дети» — ответ должен появиться там же (вкладки открыты по одной, дубля на экране нет)
        const hidden = state === 'hidden' || (inProfile && !allChildren.length);
        if (hidden) {
            slot.style.display = 'none';
            slot.innerHTML = '';
            slot.removeAttribute('data-rendered');
            return;
        }
        const html = firstStoryMarkup(state);
        slot.style.display = 'block';
        if (slot.getAttribute('data-rendered') !== html) {      // не перерисовываем то же самое: иначе теряется фокус кнопки
            slot.innerHTML = html;
            slot.setAttribute('data-rendered', html);
        }
    });
}
function startFirstStory() {
    if (firstStoryBusy || !userExists) return;
    if (!allChildren.length) {
        showAlert(tr('first_story_need_child'));
        showChildrenSection();
        return;
    }
    if (allChildren.length === 1) {
        sendFirstStory(allChildren[0].id);
        return;
    }
    openFirstStorySheet();
}
function openFirstStorySheet() {
    const sheet = el('firstStorySheet');
    if (!sheet) return;
    setText('firstStorySheetTitle', tr('first_story_pick_title'));
    setText('firstStorySheetSub', tr('first_story_pick_sub'));
    const close = el('firstStorySheetClose');
    if (close) close.setAttribute('aria-label', tr('first_story_close'));
    const list = el('firstStoryChoices');
    if (list) {
        list.innerHTML = allChildren.map(child => `
            <button type="button" class="first-story-choice" data-first-story-action="pick" data-child-id="${escapeHtml(child.id)}">
                <span class="first-story-choice__name"><span>${escapeHtml(child.name)}</span>${icon(child.gender === 'M' ? 'boy' : 'girl')}</span>
                <span class="first-story-choice__meta">${languageBadge(child.language)}</span>
            </button>`).join('');
    }
    firstStorySheetOpen = true;
    sheet.hidden = false;
    document.body.classList.add('sheet-open');
    const panel = sheet.querySelector('.tariff-sheet__panel');
    if (panel) { panel.scrollTop = 0; try { panel.focus({ preventScroll: true }); } catch (e) { /* не страшно */ } }
}
function closeFirstStorySheet() {
    firstStorySheetOpen = false;
    const sheet = el('firstStorySheet');
    if (sheet) sheet.hidden = true;
    if (!tariffSheetOpen) document.body.classList.remove('sheet-open');
}
async function sendFirstStory(childId) {
    if (firstStoryBusy) return;
    firstStoryBusy = true;
    closeFirstStorySheet();
    renderFirstStory();
    try {
        const data = await api('/api/app/first-story', { method: 'POST', body: { childId } });
        firstStoryResult = { storyId: data.story_id, childName: data.child_name || '', childNameGen: data.child_name_genitive || '', sent: data.sent !== false };
        if (profileData) profileData.first_story = { available: false };
    } catch (err) {
        console.error(err);
        // Сказка уже выдана — кнопка больше не нужна
        if (err.code === 'FIRST_STORY_DONE' && profileData) profileData.first_story = { available: false };
        showAlert(err.message || tr('error_generic'));
    } finally {
        firstStoryBusy = false;
        renderFirstStory();
    }
}
function readFirstStory() {
    if (!firstStoryResult) return;
    switchAppTab('stories');
    openReader(firstStoryResult.storyId);
}
// --- Окно после добавления ПЕРВОГО ребёнка: время вечерней сказки и первая сказка сразу ---
// Новый родитель добавляет профиль и остаётся у формы, а карточка «Первая сказка» возникает выше неё. Чтобы её не пропустили,
// показываем окно с предложением. «Получить» — как кнопка в карточке (один ребёнок — сказка уходит сразу);
// «Позже» — закрываем окно и прокручиваем к карточке. Окно показывается один раз за сеанс.
// Здесь же спрашиваем, когда присылать вечернюю сказку (решение владельца 24.12.2026): в «Настройках» новичок выбор не найдёт.
// Первой сказки сразу нет или детей добавили несколько — в окне только время и кнопка «Готово».
let firstStoryPromptOpen = false;
let firstStoryPromptShown = false;
let firstStoryPromptTale = false;    // предлагать ли в окне первую сказку
let firstStoryPromptAfterTale = false;   // новичок уже прочитал первую сказку: в окне только время следующих (start-form.js)
function offerFirstStoryAfterFirstChild() {
    if (firstStoryPromptShown || firstStoryBusy || firstStoryResult || !userExists || !allChildren.length) return;
    firstStoryPromptTale = allChildren.length === 1 && !!(profileData && profileData.first_story && profileData.first_story.available);
    if (!firstStoryPromptTale && !taleTimes().length) return;
    openFirstStoryPrompt();
}
function renderFirstStoryPrompt() {
    setText('firstStoryPromptTitle', tr(firstStoryPromptAfterTale ? 'start_time_title' : allChildren.length > 1 ? 'first_story_prompt_title_many' : 'first_story_prompt_title'));
    setText('firstStoryPromptText', firstStoryPromptAfterTale ? (taleNext() ? tr('tale_next_first') : '') : firstStoryPromptTale ? withTaleNext('first_story_prompt_text')
        : (taleNext() ? withTaleNext('tale_time_pick_only', 'tale_next_first') : tr('tale_time_pick_none')));
    setText('firstStoryPromptGo', tr('first_story_btn'));
    setText('firstStoryPromptLater', tr('first_story_prompt_later'));
    setText('firstStoryPromptDone', tr('tale_time_pick_done'));
    ['firstStoryPromptGo', 'firstStoryPromptLater'].forEach(id => { if (el(id)) el(id).hidden = !firstStoryPromptTale; });
    if (el('firstStoryPromptDone')) el('firstStoryPromptDone').hidden = firstStoryPromptTale;
    const pick = el('taleTimePick');
    const list = el('taleTimePickList');
    if (!pick || !list) return;
    pick.hidden = !taleTimes().length;
    if (pick.hidden) return;
    setText('taleTimePickTitle', tr('tale_time_pick_title'));
    setText('taleTimePickNote', tr(!taleTimeSaving && taleTimeToday() !== taleTime() ? 'tale_time_tomorrow' : 'tale_time_pick_note'));
    list.innerHTML = taleTimeButtons();
}
function openFirstStoryPrompt() {
    const sheet = el('firstStoryPrompt');
    if (!sheet) return;
    firstStoryPromptShown = true;
    renderFirstStoryPrompt();
    const close = el('firstStoryPromptClose');
    if (close) close.setAttribute('aria-label', tr('first_story_close'));
    firstStoryPromptOpen = true;
    sheet.hidden = false;
    document.body.classList.add('sheet-open');
    const panel = sheet.querySelector('.tariff-sheet__panel');
    if (panel) { panel.scrollTop = 0; try { panel.focus({ preventScroll: true }); } catch (e) { /* не страшно */ } }
}
function closeFirstStoryPrompt() {
    firstStoryPromptOpen = false;
    const sheet = el('firstStoryPrompt');
    if (sheet) sheet.hidden = true;
    if (!tariffSheetOpen && !firstStorySheetOpen) document.body.classList.remove('sheet-open');
    if (firstStoryPromptAfterTale) {
        firstStoryPromptAfterTale = false;
        maybeShowTaleOffer();        // сказку дочитали до конца — предложение тарифа, как после любой первой сказки
    }
}
// «Позже»: показываем, где лежит кнопка, — прокручиваем к карточке «Первая сказка» под профилями детей
function revealFirstStoryCard() {
    const slot = document.querySelector('[data-first-story-slot="kids"]');
    if (!slot || slot.style.display === 'none') return;
    slot.scrollIntoView({ behavior: 'smooth', block: 'center' });
}
document.addEventListener('click', (event) => {
    const node = event.target.closest('[data-first-story-action]');
    if (!node) return;
    const action = node.getAttribute('data-first-story-action');
    if (action === 'start') startFirstStory();
    else if (action === 'pick') sendFirstStory(node.getAttribute('data-child-id'));
    else if (action === 'read') readFirstStory();
    else if (action === 'close') closeFirstStorySheet();
    else if (action === 'prompt-go') { closeFirstStoryPrompt(); startFirstStory(); }
    else if (action === 'prompt-later') { closeFirstStoryPrompt(); revealFirstStoryCard(); }
});

// =====================================================================
// ПРЕДЛОЖЕНИЕ ТАРИФА ПОСЛЕ СКАЗКИ (решение владельца 26.12.2026)
// В пробном периоде тарифы сам почти никто не открывает, а платят в первый час. Поэтому, когда семья дочитала сказку до конца
// или дослушала озвучку, один раз показываем короткое окно: что даёт тариф, сколько стоит, что бесплатные дни не сгорят,
// и кнопка «Пока попробую бесплатно». Предлагаем «Старт» (не подходит по числу детей — тот, что выделен в окне тарифов).
// Окно появляется, когда читалку закрыли; закрыли сразу всё приложение — при следующем открытии.
// Состояние — в localStorage: due — сказку дочитали, окно ещё не показали; done — показали (больше не показываем).
// =====================================================================
const TALE_OFFER_KEY = 'samba_tale_offer';
const TALE_READ_MIN_MS = 20 * 1000;      // быстрее не прочитать: пролистали сказку, а не дочитали
let taleOfferOpen = false;
let taleOfferState = null;               // запасная память, если хранилище недоступно
let taleWatch = null;                    // открытая сказка: { openedAt } — следим, дошли ли до конца

function getTaleOfferState() {
    if (taleOfferState) return taleOfferState;
    try { return localStorage.getItem(TALE_OFFER_KEY); } catch (e) { return null; }
}
function setTaleOfferState(value) {
    taleOfferState = value;
    try { localStorage.setItem(TALE_OFFER_KEY, value); } catch (e) { /* приватный режим: до закрытия приложения помним в памяти */ }
}
function taleOfferAllowed() {
    const access = (profileData && profileData.access) || {};
    return !!(userExists && access.hasAccess && access.isTrial && profileData.tariffs && allChildren.length && getTaleOfferState() !== 'done');
}
// Подарок сказки от другой семьи не считаем: он не из пробного периода
function startTaleOfferWatch(story) {
    taleWatch = story && !story.gift && taleOfferAllowed() ? { openedAt: Date.now() } : null;
}
// Конец текста показался на экране, и сказка открыта не меньше 20 секунд — дочитали
function noteTaleRead() {
    if (!taleWatch || Date.now() - taleWatch.openedAt < TALE_READ_MIN_MS) return;
    const text = el('readerText');
    if (!text || !text.offsetHeight || text.getBoundingClientRect().bottom > window.innerHeight + 40) return;
    taleWatch = null;
    setTaleOfferState('due');
}
// Озвучка доиграла до конца: телефон мог лежать рядом, поэтому ждём, пока читалку закроют
function noteTaleHeard() {
    if (!taleWatch) return;
    taleWatch = null;
    setTaleOfferState('due');
}
// Тариф для предложения: тот же, что выделен в окне тарифов
function taleOfferTariff() {
    const items = profileData.tariffs.items || [];
    const item = items.find(i => i.id === defaultTariffId(items));
    return item && item.state !== 'blocked_children' ? item : null;
}
function maybeShowTaleOffer() {
    if (getTaleOfferState() !== 'due' || !taleOfferAllowed() || taleOfferOpen || currentStory || !taleOfferTariff()) return;
    if (document.body.classList.contains('sheet-open')) return;      // открыто другое окно (документы, время сказки) — в следующий раз
    const sheet = el('taleOfferSheet');
    if (!sheet) return;
    setTaleOfferState('done');
    trackAppEvent({ event_name: 'subscription_offer_viewed', source: 'first_story', plan_state: planStateForEvent() });
    taleOfferOpen = true;
    renderTaleOffer();
    sheet.hidden = false;
    document.body.classList.add('sheet-open');
    showTelegramBack();
    const panel = sheet.querySelector('.tariff-sheet__panel');
    if (panel) { panel.scrollTop = 0; try { panel.focus({ preventScroll: true }); } catch (e) { /* не страшно */ } }
}
function renderTaleOffer() {
    const item = profileData && profileData.tariffs ? taleOfferTariff() : null;
    if (!item) return;
    const access = profileData.access || {};
    const name = tariffName(item.id);
    const { promo, amount } = tariffPriceOf(item, 1);
    const one = allChildren.length === 1;
    const next = taleNext();
    setText('taleOfferTitle', tr('tale_offer_title'));
    setText('taleOfferText', [
        next ? tr(one ? 'tale_offer_next_one' : 'tale_offer_next_many', { name: one ? allChildren[0].name : '' }) : '',
        tr('tale_offer_text', { date: formatDayMonth(access.endDate) })
    ].filter(Boolean).join(' '));
    const card = el('taleOfferCard');
    if (card) {
        const points = [
            item.max_children === 1 ? tr('tale_offer_point_tales_one') : tr('tale_offer_point_tales', { n: item.max_children }),
            item.voiceovers > 0 ? trPlural('tale_offer_point_voice', item.voiceovers) : '',
            tr('tale_offer_point_days')
        ].filter(Boolean);
        card.innerHTML = `
            <div class="tale-offer__head">
                <span class="tale-offer__name">${escapeHtml(tr('tale_offer_plan', { name }))}</span>
                <span class="tale-offer__price"><b>${escapeHtml(formatPrice(amount))}</b> ${escapeHtml(tr(promo ? 'tariff_promo_first' : 'tariff_per_period'))}</span>
            </div>
            <ul class="tale-offer__points">${points.map(p => `<li>${icon('check-star')}<span>${escapeHtml(p)}</span></li>`).join('')}</ul>`;
    }
    setText('taleOfferGo', tr('tale_offer_go', { name }));
    // «Другие тарифы от …» — самая низкая цена среди остальных, которые можно выбрать
    const others = profileData.tariffs.items.filter(i => i.id !== item.id && i.state !== 'blocked_children');
    const all = el('taleOfferAll');
    if (all) {
        all.hidden = !others.length;
        if (others.length) all.textContent = tr('tale_offer_all', { price: formatPrice(Math.min(...others.map(i => tariffPriceOf(i, 1).amount))) });
    }
    setText('taleOfferLater', tr('tale_offer_later'));
    const close = el('taleOfferClose');
    if (close) close.setAttribute('aria-label', tr('first_story_close'));
}
function closeTaleOffer() {
    if (!taleOfferOpen) return;
    taleOfferOpen = false;
    const sheet = el('taleOfferSheet');
    if (sheet) sheet.hidden = true;
    if (!tariffSheetOpen) document.body.classList.remove('sheet-open');
    if (!tariffSheetOpen && !currentStory) hideTelegramBack();
}
document.addEventListener('click', (event) => {
    const node = event.target.closest('[data-tale-offer]');
    if (!node) return;
    const action = node.getAttribute('data-tale-offer');
    if (action === 'later') closeTaleOffer();
    else if (action === 'all') { closeTaleOffer(); openTariffs('first_story'); }
    else if (action === 'go') {
        // Окно остаётся под выбором «Payme / Click»: передумал платить — видит то же предложение
        const item = taleOfferTariff();
        if (item) { tariffTermMonths = 1; payForTariff(item.id, node); }
    }
});
document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && taleOfferOpen && !tariffSheetOpen && !payMethodState) closeTaleOffer(); });
// Прокрутка читалки: дошли ли до конца сказки (проверяем не чаще, чем браузер рисует кадры)
(function watchReaderScroll() {
    const screen = el('readerScreen');
    if (!screen) return;
    let queued = false;
    screen.addEventListener('scroll', () => {
        if (queued || !taleWatch) return;
        queued = true;
        requestAnimationFrame(() => { queued = false; noteTaleRead(); });
    }, { passive: true });
})();

// =====================================================================
// ПОДАРОК ЗА СТОРИС (до 30.11.2026)
// Сервер говорит состояние: available / waiting / pending_tale / received (остальное — скрыто).
// Карточку с кодом и приём скриншота делает главный бот; здесь только вход и состояние.
// =====================================================================
let storyGiftState = 'hidden';
let storyGiftBusy = false;

async function loadStoryGift() {
    if (!userExists) { storyGiftState = 'hidden'; renderStoryGift(); return; }
    try {
        const data = await api('/api/app/story-gift');
        storyGiftState = data && data.state ? data.state : 'hidden';
    } catch (err) {
        storyGiftState = 'hidden';      // акция недоступна — карточка просто не показывается
    }
    renderStoryGift();
}
function storyGiftMarkup() {
    const st = storyGiftState;
    if (st === 'received') {
        return `<div class="first-story first-story--gift first-story--done"><div class="first-story__head"><span class="first-story__icon" aria-hidden="true">${icon('check-star', 'ic--ok')}</span><span class="first-story__title">${escapeHtml(tr('sg_done_title'))}</span></div><p class="first-story__text">${escapeHtml(tr('sg_done_text'))}</p></div>`;
    }
    if (st === 'waiting' || st === 'pending_tale') {
        const text = st === 'pending_tale' ? tr('sg_pending_text') : tr('sg_wait_text');
        return `<div class="first-story first-story--gift"><div class="first-story__head"><span class="first-story__icon" aria-hidden="true">${icon('moon', 'ic--gold')}</span><span class="first-story__title">${escapeHtml(tr('sg_wait_title'))}</span></div><p class="first-story__text">${escapeHtml(text)}</p></div>`;
    }
    const busy = storyGiftBusy;
    return `<div class="first-story first-story--gift"><div class="first-story__head"><span class="first-story__icon" aria-hidden="true">${icon('moon', 'ic--gold')}</span><span class="first-story__title">${escapeHtml(tr('sg_title'))}</span></div><p class="first-story__text">${escapeHtml(tr('sg_text'))}</p><button type="button" class="first-story__btn" data-story-gift-action="start"${busy ? ' disabled aria-busy="true"' : ''}>${escapeHtml(busy ? tr('sg_sending') : tr('sg_btn'))}</button></div>`;
}
function renderStoryGift() {
    const visible = ['available', 'waiting', 'pending_tale', 'received'].includes(storyGiftState);
    document.querySelectorAll('[data-story-gift-slot]').forEach(slot => {
        if (!visible) { slot.style.display = 'none'; slot.innerHTML = ''; slot.removeAttribute('data-rendered'); return; }
        const html = storyGiftMarkup();
        slot.style.display = 'block';
        if (slot.getAttribute('data-rendered') !== html) { slot.innerHTML = html; slot.setAttribute('data-rendered', html); }
    });
}
async function startStoryGift() {
    if (storyGiftBusy) return;
    storyGiftBusy = true;
    renderStoryGift();
    try {
        await api('/api/app/story-gift/start', { method: 'POST', body: {} });
        storyGiftState = 'waiting';
        showAlert(tr('sg_sent'));
    } catch (err) {
        console.error(err);
        showAlert(tr('sg_err'));
    } finally {
        storyGiftBusy = false;
        renderStoryGift();
    }
}
document.addEventListener('click', (event) => {
    const node = event.target.closest('[data-story-gift-action]');
    if (node && node.getAttribute('data-story-gift-action') === 'start') startStoryGift();
});
document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (firstStoryPromptOpen) { closeFirstStoryPrompt(); revealFirstStoryCard(); }
    else if (firstStorySheetOpen) closeFirstStorySheet();
});

// =====================================================================
// НАВИГАЦИЯ
// =====================================================================
const APP_TABS = {
    home: ['tabHome', 'btnTabHome'],
    kids: ['tabKids', 'btnTabKids'],
    stories: ['tabStories', 'btnTabStories'],
    games: ['tabGames', 'btnTabGames'],
    profile: ['tabProfile', 'btnTabProfile']
};
function switchAppTab(tabId) {
    const [pageId, buttonId] = APP_TABS[tabId] || APP_TABS.home;
    document.querySelectorAll('.tab-page').forEach(node => node.classList.remove('active'));
    document.querySelectorAll('.tab-item').forEach(node => node.classList.remove('active'));
    if (el(pageId)) el(pageId).classList.add('active');
    if (el(buttonId)) el(buttonId).classList.add('active');
    if (tabId === 'games' && typeof loadGames === 'function') loadGames();
    if (tabId === 'stories') { loadUserStories(); if (giftState.view === 'gifts') loadGifts(); }
    window.scrollTo(0, 0);
}
// Профили детей живут во вкладке «Дети»: открываем её
function showChildrenSection() {
    closeKidsForm();
    switchAppTab('kids');
}
// Новому пользователю без детей сразу открываем раздел, где их добавляют
function openChildrenIfEmpty() {
    if (!userExists || !profileData || !profileData.user || !profileData.user.profile_complete) return;
    if (!allChildren.length) showChildrenSection();
}
// =====================================================================
// СКАЗКИ И АРХИВ (закрытые сказки сервер отдаёт без текста)
// =====================================================================
function applyStories(data) {
    userStories = data.stories || [];
    if (profileData && data.next_tale_at !== undefined) profileData.next_tale_at = data.next_tale_at;
    renderStoriesList();
}
async function loadUserStories() {
    if (!userExists) return;
    try {
        const data = await api('/api/app/stories');
        applyStories(data);
    } catch (err) {
        console.error('Ошибка загрузки сказок:', err);
    }
}
function renderStoriesList() {
    const todayContainer = el('todayStoriesList');
    const archiveContainer = el('archiveStoriesList');
    const paywall = el('paywallOverlay');
    if (!todayContainer || !archiveContainer || !paywall) return;

    const today = userStories.filter(st => st.is_today);
    const archive = userStories.filter(st => !st.is_today);
    updateGiftPromo();

    todayContainer.innerHTML = today.length
        ? today.map(createStoryCard).join('')
        : `<p class="empty-note">${escapeHtml(tr(!allChildren.length ? 'empty_today_nokids' : taleNext() ? 'empty_today' : 'empty_today_none'))}</p>`;

    if (!archive.length) {
        archiveContainer.innerHTML = `<p class="empty-note">${escapeHtml(tr('empty_archive'))}</p>`;
        paywall.style.display = 'none';
        return;
    }
    archiveContainer.innerHTML = archive.map(createStoryCard).join('');
    paywall.style.display = archive.some(st => st.locked) ? 'flex' : 'none';
}
function createStoryCard(st) {
    const date = formatDate(st.created_at, { day: 'numeric', month: 'short' });
    const childName = st.child_name ? ` (${escapeHtml(st.child_name)})` : '';
    return `
        <div class="story-card${st.locked ? ' locked' : ''}" data-id="${escapeHtml(st.id)}" onclick="openReader(this.dataset.id)">
            <div>
                <div class="story-title">${escapeHtml(st.title)}${childName}</div>
                <div class="story-date">${escapeHtml(date)}${st.locked ? ' · ' + escapeHtml(tr('story_locked')) : ''}${st.gift ? `<span class="gift-badge">${escapeHtml(st.gift.from ? tr('gift_card_badge', { from: st.gift.from }) : tr('gift_card_badge_anon'))}</span>` : ''}</div>
                ${st.locked ? '' : `<button type="button" class="gift-inline gift-more" onclick="event.stopPropagation(); openGiftSheet(this.closest('.story-card').dataset.id)">${iconText('gift', tr('gift_more'))}</button>`}
            </div>
            <div class="story-icon">${icon(st.locked ? 'lock' : 'tales')}</div>
        </div>`;
}
async function openReader(storyId, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const listed = userStories.find(s => String(s.id) === String(storyId));
    if (listed && listed.locked) {
        showAlert(tr('paywall_text'));
        return;
    }
    let story;
    try {
        const data = await api(`/api/app/stories/${encodeURIComponent(storyId)}`);
        story = data.story;
    } catch (err) {
        console.error(err);
        showAlert(err.message || tr('error_generic'));
        return;
    }
    currentStory = story;
    startTaleOfferWatch(story);
    setText('readerTitle', story.title || '');
    const image = el('readerImg');
    if (image) {
        const src = safeUrl(story.image_url);
        image.src = src;
        image.style.display = src ? 'block' : 'none';
    }
    const text = el('readerText');
    if (text) {
        text.innerHTML = readerTextHtml(story.ready_text);
    }
    const promoLink = el('readerPromoLink');
    const promoImage = el('readerPromoImg');
    if (promoLink && promoImage) {
        const link = safeUrl(story.promo_link_url);
        const img = safeUrl(story.promo_image_url);
        if (link && img) {
            promoLink.setAttribute('data-open-link', link);
            promoImage.src = img;
            promoLink.style.display = 'block';
        } else {
            promoLink.removeAttribute('data-open-link');
            promoLink.style.display = 'none';
        }
    }
    const screen = el('readerScreen');
    if (screen) {
        screen.style.display = 'flex';
        screen.scrollTop = 0;
        document.body.style.overflow = 'hidden';
    }
    try {
        showTelegramBack();
    } catch (e) { /* старые клиенты */ }

    renderFeedbackBlocks(story);
    applyGiftReader(story);
    if (typeof readerGamesOpened === 'function') readerGamesOpened();   // «Поиграйте по этой сказке» — games.js
    if (opts.share && !(story.gift && !story.gift.placed)) openShareSheet();
    setAudioLoading();
    await loadAudioInterface();
}
function closeReader() {
    noteTaleRead();    // текст короткий и поместился на экран без прокрутки (до того, как очистим читалку)
    stopReaderAudio(); // иначе озвучка продолжает играть за закрытой сказкой
    closeReportSheet();
    closeShareSheet();
    closePackSheet();
    closeGiftSheet();
    closeGiftSend();
    exitReportMode();
    const closedId = currentStory ? currentStory.id : null;
    hide('readerScreen');
    document.body.style.overflow = 'auto';
    if (el('readerImg')) el('readerImg').src = '';
    if (el('readerText')) el('readerText').innerHTML = '';
    currentStory = null;
    if (!tariffSheetOpen) hideTelegramBack();
    if (startAfterReader(closedId)) return;      // первая сказка новичка: список «Сказки готовы!» или вопрос о времени (start-form.js)
    maybeShowTaleOffer();
}
// =====================================================================
// ОШИБКИ В ТЕКСТЕ («Нашли ошибку?»)
// Кнопка в шапке читалки и под текстом. Нажали — предложения становятся нажимаемыми,
// а внизу появляется подсказка. Родитель нажимает предложение (или выделяет слова пальцем),
// видит фразу, по желанию пишет, что не так, и отправляет. Сервер проверяет, что сказка его,
// сохраняет жалобу (таблица story_error_reports) и пишет админу в бот поддержки.
// =====================================================================
// Конец предложения: знак препинания, пробел и заглавная буква (или реплика «— Заглавная»).
// «— Привет! — сказал он.» не режется: после «!» идёт тире и строчная буква.
// Без lookbehind: старые iOS его не понимают.
const SENTENCE_END = /[.!?…]+["»”)]*\s+(?=[«"„(]?[A-ZА-ЯЁЎҚҒҲ0-9]|—\s?[A-ZА-ЯЁЎҚҒҲ])/g;
function splitSentences(paragraph) {
    const parts = [];
    let start = 0;
    let match;
    SENTENCE_END.lastIndex = 0;
    while ((match = SENTENCE_END.exec(paragraph)) !== null) {
        const end = match.index + match[0].length;
        parts.push(paragraph.slice(start, end));
        start = end;
    }
    if (start < paragraph.length) parts.push(paragraph.slice(start));
    return parts;
}
function sentencesHtml(paragraph) {
    return splitSentences(paragraph).map(part => `<span class="sent">${escapeHtml(part)}</span>`).join('');
}
// Текст сказки по абзацам. Пара «Поделиться» + «Подарить» встаёт и внутрь текста — после первого абзаца,
// где набралось SHARE_INLINE_AFTER знаков, если после неё остаётся ещё заметная часть сказки
// (иначе рядом и так пара в конце). Подпись кнопок — в data-label и рисуется CSS (::after),
// поэтому при выделении текста пальцем («Нашли ошибку?») она не попадает в выделенную фразу.
const SHARE_INLINE_AFTER = 200;
const SHARE_INLINE_MIN_REST = 300;
function shareInlineIndex(paragraphs) {
    let total = 0;
    for (let i = 0; i < paragraphs.length - 1; i++) {
        total += paragraphs[i].trim().length;
        if (total < SHARE_INLINE_AFTER) continue;
        const rest = paragraphs.slice(i + 1).reduce((sum, p) => sum + p.trim().length, 0);
        return rest >= SHARE_INLINE_MIN_REST ? i : -1;
    }
    return -1;
}
function shareInlineHtml() {
    const share = escapeHtml(tr('share_btn'));
    const gift = escapeHtml(tr('gift_btn'));
    return `<div class="share-inline">`
        + `<button type="button" class="share-btn share-btn--inline" data-share-action="open" data-label="${share}" aria-label="${share}">${icon('share')}</button>`
        + `<button type="button" class="share-btn gift-btn share-btn--inline reader-gift-inline" data-gift-action="open" data-label="${gift}" aria-label="${gift}">${icon('gift')}</button>`
        + `</div>`;
}
function readerTextHtml(rawText) {
    const paragraphs = String(rawText || '').split('\n').filter(p => p.trim());
    const shareAfter = shareInlineIndex(paragraphs);
    return paragraphs.map((p, i) => `<p>${sentencesHtml(p)}</p>` + (i === shareAfter ? shareInlineHtml() : '')).join('');
}

const REPORT_FRAGMENT_MAX = 1000;
const reportState = { marking: false, open: false, sending: false, fragment: '', selection: '', selectionAt: 0 };

function applyReportTexts() {
    setText('readerReportBtn', tr('report_btn'));
    setIconText('readerReportEndBtn', 'edit', tr('report_end_btn'));
    setText('reportHintTitle', tr('report_hint'));
    setText('reportHintSub', tr('report_hint_sub'));
    setText('reportUseSelectionBtn', tr('report_use_selection'));
    setText('reportCancelBtn', tr('report_cancel'));
    setText('reportSheetTitle', tr('report_title'));
    setText('reportSheetSub', tr('report_sub'));
    setText('reportFragmentLabel', tr('report_fragment_label'));
    setText('reportCommentLabel', tr('report_comment_label'));
    setPlaceholder('reportComment', tr('report_comment_placeholder'));
    setText('reportOtherBtn', tr('report_other'));
    const close = el('reportSheetClose');
    if (close) close.setAttribute('aria-label', tr('report_close'));
    const send = el('reportSendBtn');
    if (send && !reportState.sending) send.innerText = tr('report_send');
}

function haptic(kind) {
    try {
        if (!tg || !tg.HapticFeedback) return;
        if (kind === 'select') tg.HapticFeedback.selectionChanged();
        else tg.HapticFeedback.notificationOccurred(kind);
    } catch (e) { /* старые клиенты */ }
}

// Выделенный пальцем текст внутри сказки (пусто — если выделения нет или оно вне текста)
function readerSelectionText() {
    const selection = window.getSelection ? window.getSelection() : null;
    const container = el('readerText');
    if (!selection || selection.isCollapsed || !selection.rangeCount || !container) return '';
    if (!container.contains(selection.getRangeAt(0).commonAncestorContainer)) return '';
    return selection.toString().replace(/\s+/g, ' ').trim();
}
function updateUseSelectionButton() {
    const button = el('reportUseSelectionBtn');
    if (button) button.hidden = !(reportState.marking && readerSelectionText().length >= 2);
}
// На телефоне нажатие на кнопку снимает выделение раньше, чем срабатывает клик, — запоминаем его заранее
document.addEventListener('selectionchange', () => {
    const text = readerSelectionText();
    if (text) { reportState.selection = text; reportState.selectionAt = Date.now(); }
    updateUseSelectionButton();
});

function clearPicked() {
    document.querySelectorAll('#readerText .sent.is-picked').forEach(node => node.classList.remove('is-picked'));
}
function enterReportMode() {
    reportState.marking = true;
    const screen = el('readerScreen');
    if (screen) screen.classList.add('is-marking');
    const hint = el('reportHint');
    if (hint) hint.hidden = false;
    updateUseSelectionButton();
    haptic('select');
}
function exitReportMode() {
    reportState.marking = false;
    const screen = el('readerScreen');
    if (screen) screen.classList.remove('is-marking');
    const hint = el('reportHint');
    if (hint) hint.hidden = true;
    clearPicked();
}
function startErrorReport() {
    if (!currentStory) return;
    // Родитель уже выделил слова и нажал кнопку — сразу к отправке
    const selected = readerSelectionText() || (Date.now() - reportState.selectionAt < 5000 ? reportState.selection : '');
    if (selected.length >= 2) { openReportSheet(selected); return; }
    enterReportMode();
}
function openReportSheet(fragment) {
    if (fragment.length > REPORT_FRAGMENT_MAX) { showAlert(tr('report_too_long')); return; }
    reportState.fragment = fragment;
    reportState.selection = '';
    reportState.selectionAt = 0;
    const hint = el('reportHint');
    if (hint) hint.hidden = true;
    setText('reportFragment', fragment);
    const comment = el('reportComment');
    if (comment) comment.value = '';
    const send = el('reportSendBtn');
    if (send) { send.disabled = false; send.innerText = tr('report_send'); }
    const sheet = el('reportSheet');
    if (!sheet) return;
    sheet.hidden = false;
    reportState.open = true;
    document.body.classList.add('sheet-open');
    try { window.getSelection().removeAllRanges(); } catch (e) { /* не страшно */ }
}
function closeReportSheet() {
    const sheet = el('reportSheet');
    if (sheet) sheet.hidden = true;
    reportState.open = false;
    document.body.classList.remove('sheet-open');
}
async function sendErrorReport() {
    if (!currentStory || !reportState.fragment || reportState.sending) return;
    const send = el('reportSendBtn');
    reportState.sending = true;
    if (send) { send.disabled = true; send.innerText = tr('report_sending'); }
    try {
        await api(`/api/app/stories/${encodeURIComponent(currentStory.id)}/error-report`, {
            method: 'POST',
            body: { fragment: reportState.fragment, comment: (el('reportComment') || {}).value || '', language: currentLang }
        });
        closeReportSheet();
        exitReportMode();
        haptic('success');
        showAlert(tr('report_thanks'));
    } catch (err) {
        console.error('Ошибка отправки сообщения об ошибке:', err);
        haptic('error');
        showAlert(err.message || tr('error_generic'));
    } finally {
        reportState.sending = false;
        if (send && send.isConnected) { send.disabled = false; send.innerText = tr('report_send'); }
    }
}
document.addEventListener('click', (event) => {
    const action = event.target.closest('[data-report-action]');
    if (action) {
        const name = action.getAttribute('data-report-action');
        if (name === 'start') startErrorReport();
        else if (name === 'cancel') exitReportMode();
        else if (name === 'use-selection') { const text = readerSelectionText() || reportState.selection; if (text) openReportSheet(text); }
        else if (name === 'close') { closeReportSheet(); exitReportMode(); }
        else if (name === 'other') { closeReportSheet(); clearPicked(); enterReportMode(); }
        else if (name === 'send') sendErrorReport();
        return;
    }
    // В режиме выбора нажатие на предложение отмечает его
    if (!reportState.marking || reportState.open) return;
    const sentence = event.target.closest('#readerText .sent');
    if (!sentence) return;
    if (readerSelectionText()) return; // родитель выделяет слова — не мешаем
    clearPicked();
    sentence.classList.add('is-picked');
    haptic('select');
    const fragment = sentence.textContent.replace(/\s+/g, ' ').trim();
    if (fragment.length >= 2) openReportSheet(fragment);
});
document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (reportState.open) { closeReportSheet(); exitReportMode(); } else if (reportState.marking) exitReportMode();
});

// =====================================================================
// ПОДЕЛИТЬСЯ СКАЗКОЙ
// Кнопка под текстом сказки открывает окно с двумя вариантами:
//   • «Отправить в Telegram» — стандартное окно Telegram «выбрать чат» с карточкой сказки
//     (WebApp.shareMessage, Telegram 8.0+); в старых версиях — t.me/share/url со ссылкой;
//   • «Поделиться ссылкой» — системное «Поделиться» телефона (WhatsApp, Instagram…) или копирование.
// Ссылку и карточку сервер готовит, когда окно открывается: тогда нажатие сразу вызывает
// shareMessage / navigator.share — иначе телефон может не разрешить окно после ожидания сети.
// Ссылка ведёт на страницу сказки scheherezade.uz/s/<код>; «Перестать делиться» отключает её.
// =====================================================================
const shareState = { open: false, loading: false, data: null, storyId: null, wasShared: false };

function canNativeShare() {
    try { return !!(navigator.share && (!navigator.canShare || navigator.canShare({ url: 'https://scheherezade.uz/' }))); } catch (e) { return false; }
}
function canTelegramCard() {
    try { return !!(tg && typeof tg.shareMessage === 'function' && (!tg.isVersionAtLeast || tg.isVersionAtLeast('8.0'))); } catch (e) { return false; }
}
function applyShareTexts() {
    setIconText('readerShareBtn', 'share', tr('share_btn'));
    document.querySelectorAll('.share-btn--inline[data-share-action]').forEach((button) => {
        button.setAttribute('data-label', tr('share_btn'));
        button.setAttribute('aria-label', tr('share_btn'));
    });
    setText('shareSheetTitle', tr('share_title'));
    setText('shareNote', tr('share_note'));
    setText('shareStopBtn', tr('share_stop'));
    const close = el('shareSheetClose');
    if (close) close.setAttribute('aria-label', tr('report_close'));
    updateShareButtons();
}
function updateShareButtons() {
    const telegram = el('shareTelegramBtn');
    const link = el('shareLinkBtn');
    const ready = !!shareState.data && !shareState.loading;
    if (telegram) { telegram.innerHTML = shareState.loading ? escapeHtml(tr('share_loading')) : iconText('send', tr('share_telegram')); telegram.disabled = !ready; }
    if (link) { link.innerHTML = iconText('link', canNativeShare() ? tr('share_link') : tr('share_copy')); link.disabled = !ready; }
    const stop = el('shareStopBtn');
    if (stop) stop.hidden = !shareState.wasShared;
}
async function openShareSheet() {
    if (!currentStory) return;
    const sheet = el('shareSheet');
    if (!sheet) return;
    const storyId = currentStory.id;
    shareState.open = true;
    shareState.storyId = storyId;
    shareState.wasShared = !!currentStory.shared;
    shareState.data = null;
    shareState.loading = true;
    setText('shareSheetSub', tr('share_sub', { name: currentStory.child_name || '' }));
    updateShareButtons();
    sheet.hidden = false;
    document.body.classList.add('sheet-open');
    haptic('select');
    try {
        const data = await api(`/api/app/stories/${encodeURIComponent(storyId)}/share`, { method: 'POST', body: {} });
        if (!shareState.open || shareState.storyId !== storyId) return; // окно уже закрыли
        shareState.data = data;
    } catch (err) {
        console.error('Поделиться сказкой: ссылка не получена:', err);
        closeShareSheet();
        showAlert(err.message || tr('error_generic'));
        return;
    } finally {
        if (shareState.storyId === storyId) { shareState.loading = false; updateShareButtons(); }
    }
}
// ---------------------------------------------------------------------
// ОКНО «ЧЬЕЙ СКАЗКОЙ ПОДЕЛИТЬСЯ?» (вечернее сообщение семье с несколькими детьми)
// ---------------------------------------------------------------------
// Выбор открывает читалку этой сказки сразу с окном «Поделиться» — как кнопка под сказкой у семьи с одним ребёнком.
let sharePickOpen = false;
async function openSharePickSheet(storyIds) {
    const sheet = el('sharePickSheet');
    if (!sheet) return;
    try {
        const data = await api('/api/app/stories');
        applyStories(data);
    } catch (err) {
        console.error('Чьей сказкой поделиться: сказки не загрузились:', err);
    }
    const wanted = storyIds.map(String);
    const stories = wanted.map(id => userStories.find(s => String(s.id) === id)).filter(st => st && !st.locked);
    if (!stories.length) return;
    if (stories.length === 1) { openReader(stories[0].id, { share: true }); return; }
    setText('sharePickTitle', tr('share_pick_title'));
    setText('sharePickSub', tr('share_pick_sub'));
    const close = el('sharePickClose');
    if (close) close.setAttribute('aria-label', tr('first_story_close'));
    const list = el('sharePickChoices');
    if (list) {
        list.innerHTML = stories.map(st => `
            <button type="button" class="first-story-choice" data-share-pick="${escapeHtml(st.id)}">
                <span class="first-story-choice__name"><span>${escapeHtml(st.child_name || '')}</span></span>
                <span class="first-story-choice__meta">${escapeHtml(st.title || '')}</span>
            </button>`).join('');
    }
    sharePickOpen = true;
    sheet.hidden = false;
    document.body.classList.add('sheet-open');
    haptic('select');
}
function closeSharePickSheet() {
    sharePickOpen = false;
    const sheet = el('sharePickSheet');
    if (sheet) sheet.hidden = true;
    if (!tariffSheetOpen && !shareState.open) document.body.classList.remove('sheet-open');
}
document.addEventListener('click', (event) => {
    const pick = event.target.closest('[data-share-pick]');
    if (pick) { const id = pick.getAttribute('data-share-pick'); closeSharePickSheet(); openReader(id, { share: true }); return; }
    if (event.target.closest('[data-share-pick-action="close"]')) closeSharePickSheet();
});
document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && sharePickOpen) closeSharePickSheet();
});
function closeShareSheet() {
    const sheet = el('shareSheet');
    if (sheet) sheet.hidden = true;
    if (shareState.open) document.body.classList.remove('sheet-open');
    shareState.open = false;
    shareState.data = null;
    shareState.loading = false;
}
function markShared() {
    if (currentStory && String(currentStory.id) === String(shareState.storyId)) currentStory.shared = true;
}
// «Отправили»: сообщаем серверу, что сказкой поделились (счётчик «Поделились» в админке).
// Фоном: если не дошло — родителю это не мешает.
function reportShareSent(storyId, channel) {
    if (!storyId) return;
    api(`/api/app/stories/${encodeURIComponent(storyId)}/share/sent`, { method: 'POST', body: { channel } })
        .catch((err) => console.warn('Поделиться сказкой: отметка «отправили» не записана:', err));
}
function shareViaTelegramLink(data) {
    const link = 'https://t.me/share/url?url=' + encodeURIComponent(data.url_telegram) + '&text=' + encodeURIComponent(data.share_text || '');
    try {
        if (tg && tg.openTelegramLink) { tg.openTelegramLink(link); return; }
    } catch (e) { /* ниже — обычное окно */ }
    window.open(link, '_blank');
}
function shareToTelegram() {
    const data = shareState.data;
    if (!data) return;
    const storyId = shareState.storyId;
    markShared();
    if (data.prepared_message_id && canTelegramCard()) {
        try {
            tg.shareMessage(data.prepared_message_id, (sent) => {
                if (sent) { haptic('success'); reportShareSent(storyId, 'telegram'); closeShareSheet(); }
            });
            return;
        } catch (err) {
            console.warn('shareMessage недоступен, делимся ссылкой:', err);
        }
    }
    // Старый Telegram: открываем выбор чата; дошло ли сообщение, он не сообщает — считаем отправкой
    shareViaTelegramLink(data);
    reportShareSent(storyId, 'telegram');
    closeShareSheet();
}
function copyText(text) {
    try {
        if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text).then(() => true, () => legacyCopy(text));
    } catch (e) { /* ниже — запасной способ */ }
    return Promise.resolve(legacyCopy(text));
}
function legacyCopy(text) {
    try {
        const area = document.createElement('textarea');
        area.value = text;
        area.setAttribute('readonly', '');
        area.style.position = 'fixed'; area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        const ok = document.execCommand('copy');
        area.remove();
        return ok;
    } catch (e) {
        return false;
    }
}
function shareAsLink() {
    const data = shareState.data;
    if (!data) return;
    const storyId = shareState.storyId;
    markShared();
    if (canNativeShare()) {
        // navigator.share вызываем сразу по нажатию: ссылка уже готова
        navigator.share({ title: (currentStory && currentStory.title) || '', text: data.share_text || '', url: data.url_link })
            .then(() => { haptic('success'); reportShareSent(storyId, 'link'); closeShareSheet(); })
            .catch((err) => { if (!err || err.name !== 'AbortError') copyAndTell(data.url_link, storyId); });
        return;
    }
    copyAndTell(data.url_link, storyId);
}
function copyAndTell(url, storyId) {
    copyText(url).then((ok) => {
        if (ok) reportShareSent(storyId, 'copy');
        closeShareSheet();
        showAlert(ok ? tr('share_copied') : tr('share_copy_manual') + '\n' + url);
    });
}
async function stopSharing() {
    if (!currentStory) return;
    if (!(await showConfirm(tr('share_stop_confirm')))) return;
    try {
        await api(`/api/app/stories/${encodeURIComponent(currentStory.id)}/share`, { method: 'DELETE' });
        currentStory.shared = false;
        closeShareSheet();
        showAlert(tr('share_stopped'));
    } catch (err) {
        console.error('Не удалось отключить ссылку:', err);
        showAlert(err.message || tr('error_generic'));
    }
}
document.addEventListener('click', (event) => {
    const action = event.target.closest('[data-share-action]');
    if (!action) return;
    const name = action.getAttribute('data-share-action');
    if (name === 'open') openShareSheet();
    else if (name === 'close') closeShareSheet();
    else if (name === 'telegram') shareToTelegram();
    else if (name === 'link') shareAsLink();
    else if (name === 'stop') stopSharing();
});
document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && shareState.open) closeShareSheet();
});

// =====================================================================
// СЛУЖБА ПОДДЕРЖКИ: кнопка в читалке открывает чат с ботом поддержки
// =====================================================================
function openSupport() {
    try {
        if (tg && tg.openTelegramLink) { tg.openTelegramLink(SUPPORT_BOT_URL); return; }
    } catch (e) { /* ниже — обычная ссылка */ }
    window.open(SUPPORT_BOT_URL, '_blank');
}
document.addEventListener('click', (event) => {
    if (event.target.closest('[data-support-action="open"]')) openSupport();
});

// =====================================================================
// ОТЗЫВЫ
// =====================================================================
// Оценка: звёзды остаются на экране и после ответа — нажал не ту, нажми другую (23.12.2026).
// Раньше первое нажатие закрывало оценку навсегда, и довольные родители оставляли случайную единицу.
function renderRatingBlock(story) {
    const rating = Math.min(5, Number(story.rating) || 0);
    paintStars(rating);
    const ratingThanks = el('rating-thanks');
    if (!ratingThanks) return;
    ratingThanks.style.display = rating ? 'block' : 'none';
    if (rating) {
        ratingThanks.innerHTML = `${escapeHtml(tr('feedback_your_rating'))} ${rating}/5`
            + `<span class="rating-hint">${escapeHtml(tr('feedback_rating_change'))}</span>`
            + `<button type="button" class="gift-inline" data-gift-action="open">${iconText('gift', tr('gift_btn_after_rating'))}</button>`;
    }
}
function paintStars(rating) {
    document.querySelectorAll('#stars-container span').forEach(s =>
        s.classList.toggle('active', Number(s.getAttribute('data-value')) <= rating));
}
function renderFeedbackBlocks(story) {
    show('rating-block');
    show('comment-block');
    renderRatingBlock(story);
    const input = el('story-comment');
    const button = el('submit-comment-btn');
    const commentThanks = el('comment-thanks');
    if (story.user_comment) {
        if (input) input.style.display = 'none';
        if (button) button.style.display = 'none';
        if (commentThanks) {
            commentThanks.style.display = 'block';
            commentThanks.innerHTML = `<span class="feedback-own">${escapeHtml(tr('feedback_your_comment'))} «${escapeHtml(story.user_comment)}»</span>`;
        }
    } else {
        if (input) { input.style.display = 'block'; input.value = ''; }
        if (button) { button.style.display = 'block'; button.disabled = false; button.innerText = tr('feedback_send'); }
        if (commentThanks) commentThanks.style.display = 'none';
    }
}
function rememberFeedback(storyId, patch) {
    [currentStory, userStories.find(s => String(s.id) === String(storyId))].forEach(st => {
        if (st && String(st.id) === String(storyId)) Object.assign(st, patch);
    });
}
async function sendFeedbackData(rating, comment, storyId = currentStory && currentStory.id) {
    if (!storyId) return false;
    try {
        await api('/api/save-feedback', {
            method: 'POST',
            body: { story_id: storyId, rating, comment }
        });
        return true;
    } catch (err) {
        console.error('Ошибка отправки отзыва:', err);
        showAlert(err.message || tr('error_generic'));
        return false;
    }
}
// Оценки уходят по одной: пока одна отправляется, запоминаем последнее нажатие и шлём его следом —
// иначе при быстрой правке «1 → 5» на сервер последней могла бы прийти единица.
const ratingQueue = new Map();   // id сказки → { saved: последняя сохранённая оценка, wanted: что выбрал родитель }
async function saveRating(story, rating) {
    const storyId = String(story.id);
    const running = ratingQueue.get(storyId);
    if (running) { running.wanted = rating; rememberRating(story, rating); return; }
    const state = { saved: story.rating || null, wanted: rating };
    ratingQueue.set(storyId, state);
    rememberRating(story, rating);
    try {
        while (state.wanted !== state.saved) {
            const next = state.wanted;
            if (await sendFeedbackData(next, null, story.id)) { state.saved = next; continue; }
            if (state.wanted === next) state.wanted = state.saved;   // не сохранилось — возвращаем прежнюю оценку
        }
    } finally {
        ratingQueue.delete(storyId);
    }
    rememberRating(story, state.saved);
}
function rememberRating(story, rating) {
    story.rating = rating;
    rememberFeedback(story.id, { rating });
    if (currentStory && String(currentStory.id) === String(story.id)) renderRatingBlock(currentStory);
}
document.addEventListener('click', (event) => {
    const star = event.target.closest('#stars-container span');
    if (!star || !currentStory) return;
    const rating = Number(star.getAttribute('data-value'));
    if (rating !== currentStory.rating) saveRating(currentStory, rating);
});

window.sendComment = async function () {
    const input = el('story-comment');
    if (!input || !currentStory) return;

    const comment = input.value.trim();
    if (!comment) return showAlert(tr('feedback_empty'));

    const button = el('submit-comment-btn');
    if (button) { button.disabled = true; button.innerText = tr('feedback_sending'); }

    const storyId = currentStory.id;
    const ok = await sendFeedbackData(null, comment);
    if (!ok) {
        if (button) { button.disabled = false; button.innerText = tr('feedback_send'); }
        return;
    }
    rememberFeedback(storyId, { user_comment: comment });
    if (currentStory && String(currentStory.id) === String(storyId)) renderFeedbackBlocks(currentStory);
};
// =====================================================================
// ПОДАРИТЬ СКАЗКУ (22.11.2026)
// Отправитель: в читалке «Подарить эту сказку другому ребёнку» → форма (имя, пол, язык, «От кого», пожелание) →
// «Всё верно?» с ценой → оплата Payme → в «Подарки → Я подарил» подарок «готовится» → «готов» → «Отправить подарок»
// (Telegram или ссылка). Получатель: «Подарки → Подарили мне» — читать сказку и, если места в профилях не нашлось,
// «Добавить <имя> в дети». Всё считает и хранит сервер (/api/app/gifts*, tale_gifts_api.js); здесь — только экраны.
// Цена приходит с сервера (в тийинах), в тексты и код не вписывается.
// =====================================================================
const GIFT_POLL_MS = 5000;                   // пока подарок готовится, раз в 5 секунд спрашиваем статус
const GIFT_POLL_MAX_MS = 20 * 60 * 1000;     // оплату ждём не дольше 20 минут (дальше подарок виден в списке сам)
const GIFT_MESSAGE_MAX = 120;
const giftState = { sent: [], received: [], loaded: false, loading: false, view: 'archive', part: null, seen: {} };
const giftSheetState = { open: false, step: 'form', storyId: null, languages: [], price: 0, busy: false, draft: null };
const giftSendState = { open: false, giftId: null, busy: false };
const giftPickState = { open: false };
let giftPending = null;                      // { id, name, since } — оплата открыта, подарок ещё не оплачен
let giftPollTimer = null;
let awaitingGiftPayment = false;             // Payme открыт, ждём возвращения в приложение
let giftNameRow = null;                      // защита поля имени (name-script.js), навешивается один раз

// Текст на языке подарка (получатель читает его на языке сказки, а не интерфейса отправителя)
function trIn(lang, key, vars) {
    const dict = i18n_app[lang] || i18n_app.ru;
    let text = dict[key] !== undefined ? dict[key] : (i18n_app.ru[key] !== undefined ? i18n_app.ru[key] : '');
    if (vars) Object.keys(vars).forEach(name => { text = text.split('{' + name + '}').join(vars[name]); });
    return text;
}
function taleLangTitle(code) {
    const found = TALE_LANGS.find(item => item[0] === code);
    return found ? found[1] : code;
}
function giftDaysLeft(iso) {
    const left = Math.ceil((new Date(iso).getTime() - serverNow()) / DAY_MS);
    return Math.max(1, left || 1);
}
function giftTabActive() {
    const page = el('tabStories');
    return !!page && page.classList.contains('active');
}

// ---------- Тексты ----------
function applyGiftTexts() {
    setText('giftSegArchive', tr('gift_seg_archive'));
    setIconText('giftSegGifts', 'gift', tr('gift_seg_gifts'));
    setText('giftPartReceived', tr('gift_part_received'));
    setText('giftPartSent', tr('gift_part_sent'));
    setIconText('readerGiftBtn', 'gift', tr('gift_btn'));
    document.querySelectorAll('.reader-gift-inline').forEach((button) => {
        button.setAttribute('data-label', tr('gift_btn'));
        button.setAttribute('aria-label', tr('gift_btn'));
    });
    setText('giftSheetTitle', tr('gift_title'));
    setText('giftPromoTitle', tr('gift_promo_title'));
    setText('giftPromoSub', tr('gift_promo_sub'));
    setText('giftPickTitle', tr('gift_pick_title'));
    setText('giftPickSub', tr('gift_pick_sub'));
    updateGiftPromo();
    setText('giftLblName', tr('gift_lbl_name'));
    setText('giftLblGender', tr('label_gender'));
    setIconText('giftGenderF', 'girl', tr('btn_girl'));
    setIconText('giftGenderM', 'boy', tr('btn_boy'));
    setText('giftLblLang', tr('gift_lbl_lang'));
    setText('giftLblFrom', tr('gift_lbl_from'));
    setText('giftLblMsg', tr('gift_lbl_msg'));
    setPlaceholder('giftName', tr('placeholder_name'));
    setPlaceholder('giftFrom', tr('gift_ph_from'));
    setPlaceholder('giftMsg', tr('gift_ph_msg'));
    setText('giftNextBtn', tr('gift_next'));
    setText('giftEditBtn', tr('gift_edit'));
    setText('giftSendTitle', tr('gift_send_title'));
    setText('giftSendNote', tr('gift_send_note'));
    ['giftSheetClose', 'giftSendClose', 'giftPickClose'].forEach(id => { const node = el(id); if (node) node.setAttribute('aria-label', tr('report_close')); });
    updateGiftSheetTexts();
    updateGiftSendButtons();
    if (giftState.loaded) renderGifts();
}
function updateGiftSheetTexts() {
    const confirm = giftSheetState.step === 'confirm';
    setText('giftSheetTitle', tr(confirm ? 'gift_confirm_title' : 'gift_title'));
    setText('giftSheetSub', tr(confirm ? (giftSheetState.stars ? 'games_gift_sub' : 'gift_confirm_sub') : 'gift_sub'));
    const pay = el('giftPayBtn');
    const stars = giftSheetState.stars;                          // подарок за звёздочки из обменника (games.js), а не за деньги
    if (pay && !giftSheetState.busy) pay.innerHTML = `<span class="audio-btn__icon">${icon(stars ? 'star-fill' : 'card')}</span><span>${escapeHtml(stars ? tr('games_exchange_for', { n: stars }) : tr('gift_pay'))}</span>`;
    setText('giftConfirmTotalLabel', tr(stars ? 'games_gift_total' : 'gift_confirm_total'));
    setText('giftConfirmTotal', stars ? tr('games_gift_stars', { n: stars }) : formatPrice(giftSheetState.price));
    setText('giftConfirmNote', tr(stars ? 'games_gift_note' : 'gift_confirm_note'));
}
function updateGiftSendButtons() {
    const telegram = el('giftSendTelegramBtn');
    const link = el('giftSendLinkBtn');
    if (telegram) telegram.innerHTML = iconText('send', tr('gift_send_telegram'));
    if (link) link.innerHTML = iconText('link', canNativeShare() ? tr('gift_send_link') : tr('gift_send_copy'));
}

// ---------- Переключатели «Архив | Подарки» и «Подарили мне | Я подарил» ----------
function setGiftView(view) {
    giftState.view = view === 'gifts' ? 'gifts' : 'archive';
    const gifts = giftState.view === 'gifts';
    const archive = el('storiesArchiveView');
    if (archive) archive.style.display = gifts ? 'none' : '';
    if (el('giftsView')) el('giftsView').style.display = gifts ? 'block' : 'none';
    [['giftSegArchive', !gifts], ['giftSegGifts', gifts]].forEach(([id, on]) => {
        const node = el(id);
        if (!node) return;
        node.classList.toggle('active', on);
        node.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    if (gifts) loadGifts();
    else stopGiftPoll();
}
function setGiftPart(part) {
    giftState.part = part === 'sent' ? 'sent' : 'received';
    const sent = giftState.part === 'sent';
    if (el('giftsReceivedList')) el('giftsReceivedList').style.display = sent ? 'none' : '';
    if (el('giftsSentList')) el('giftsSentList').style.display = sent ? '' : 'none';
    [['giftPartReceived', !sent], ['giftPartSent', sent]].forEach(([id, on]) => {
        const node = el(id);
        if (!node) return;
        node.classList.toggle('active', on);
        node.setAttribute('aria-selected', on ? 'true' : 'false');
    });
}

// ---------- Список подарков ----------
async function loadGifts() {
    if (!userExists || giftState.loading) return;
    giftState.loading = true;
    try {
        await checkGiftPending();
        const data = await api('/api/app/gifts');
        const sent = data.sent || [];
        // Подарок был «готовится», стал «готов» — говорим об этом, пока человек смотрит на экран
        const ready = sent.filter(g => g.status === 'ready' && giftState.seen[g.id] === 'preparing');
        giftState.seen = {};
        sent.forEach(g => { giftState.seen[g.id] = g.status; });
        giftState.sent = sent;
        giftState.received = data.received || [];
        giftState.loaded = true;
        if (giftState.part === null) giftState.part = giftState.received.length || !sent.length ? 'received' : 'sent';
        renderGifts();
        if (ready.length) { haptic('success'); showAlert(tr('gift_ready_alert', { name: ready[0].child_name || '' })); }
    } catch (err) {
        console.error('Ошибка загрузки подарков:', err);
    } finally {
        giftState.loading = false;
        scheduleGiftPoll();
    }
}
// Оплату подарка ждём по самому подарку: «ждёт оплату» → «готовится» (тогда он уже в общем списке)
async function checkGiftPending() {
    if (!giftPending) return;
    if (Date.now() - giftPending.since > GIFT_POLL_MAX_MS) { giftPending = null; return; }
    try {
        const info = await api('/api/app/gifts/' + encodeURIComponent(giftPending.id));
        if (info.status !== 'awaiting_payment') giftPending = null;
    } catch (err) {
        if (err && (err.status === 404 || err.status === 410)) giftPending = null;
    }
}
function giftNeedsPoll() {
    return !!giftPending || giftState.sent.some(g => g.status === 'preparing');
}
function stopGiftPoll() {
    if (giftPollTimer) { clearTimeout(giftPollTimer); giftPollTimer = null; }
}
function scheduleGiftPoll() {
    stopGiftPoll();
    if (giftState.view !== 'gifts' || !giftTabActive() || !giftNeedsPoll()) return;
    giftPollTimer = setTimeout(() => { giftPollTimer = null; loadGifts(); }, GIFT_POLL_MS);
}
function giftReceivedCard(g) {
    const from = g.sender_label ? tr('gift_recv_from', { from: g.sender_label }) : tr('gift_recv_anon');
    const date = g.claimed_at ? formatDate(g.claimed_at, { day: 'numeric', month: 'short' }) : '';
    const forLine = g.child_name ? tr('gift_for', { name: g.child_name }) : '';
    const read = g.story_id
        ? `<button type="button" class="gift-card__btn gift-card__btn--main" data-gift-action="read" data-story-id="${escapeHtml(g.story_id)}">${iconText('tales', tr('gift_read'))}</button>`
        : '';
    const more = g.story_id
        ? `<button type="button" class="gift-card__btn" data-gift-action="more" data-story-id="${escapeHtml(g.story_id)}">${iconText('gift', tr('gift_more'))}</button>`
        : '';
    const add = g.needs_child
        ? `<button type="button" class="gift-card__btn" data-gift-action="add-child" data-gift-id="${escapeHtml(g.id)}">${iconText('plus', tr('gift_add_child', { name: g.child_name || '' }))}</button>`
        : '';
    const note = g.needs_child ? `<p class="gift-card__note">${escapeHtml(tr('gift_recv_noplace'))}</p>` : '';
    return `<div class="story-card gift-card glass-panel">
        <p class="gift-card__title">${escapeHtml(g.title || tr('gift_recv_anon'))}</p>
        <p class="gift-card__meta">${escapeHtml([from, date].filter(Boolean).join(' · '))}</p>
        ${forLine ? `<p class="gift-card__meta">${escapeHtml(forLine)}</p>` : ''}
        ${note}
        <div class="gift-card__actions">${read}${add}${more}</div>
    </div>`;
}
function giftMoreButton(storyId) {
    return storyId
        ? `<button type="button" class="gift-card__btn" data-gift-action="more" data-story-id="${escapeHtml(storyId)}">${iconText('gift', tr('gift_more'))}</button>`
        : '';
}
function giftSentCard(g) {
    const date = g.created_at ? formatDate(g.created_at, { day: 'numeric', month: 'short' }) : '';
    const meta = [taleLangTitle(g.language), date].filter(Boolean).join(' · ');
    let status = '';
    let actions = '';
    if (g.status === 'preparing') {
        status = `<p class="gift-card__status gift-card__status--wait">${escapeHtml(tr('gift_st_preparing'))}</p>`;
    } else if (g.status === 'ready') {
        status = `<p class="gift-card__status">${escapeHtml(tr('gift_st_ready'))}</p>`;
        if (g.expires_at) status += `<p class="gift-card__note">${escapeHtml(trPlural('gift_days_left', giftDaysLeft(g.expires_at)))}</p>`;
        actions = `<button type="button" class="gift-card__btn gift-card__btn--main" data-gift-action="send" data-gift-id="${escapeHtml(g.id)}">${iconText('gift', tr('gift_send_btn'))}</button>`;
    } else if (g.status === 'claimed') {
        status = `<p class="gift-card__status">${escapeHtml(tr('gift_st_claimed', { date: g.claimed_at ? formatDate(g.claimed_at) : '' }))}</p>`;
        actions = giftMoreButton(g.source_story_id);
    } else if (g.status === 'expired') {
        status = `<p class="gift-card__status">${escapeHtml(tr('gift_st_expired'))}</p>`;
        actions = giftMoreButton(g.source_story_id);
    } else if (g.status === 'refunded') {
        status = `<p class="gift-card__status">${escapeHtml(tr('gift_st_refunded'))}</p>`;
    }
    return `<div class="story-card gift-card glass-panel">
        <p class="gift-card__title">${escapeHtml(g.child_name ? tr('gift_for', { name: g.child_name }) : (g.title || ''))}</p>
        <p class="gift-card__meta">${escapeHtml(meta)}</p>
        ${status}
        ${actions ? `<div class="gift-card__actions">${actions}</div>` : ''}
    </div>`;
}
function renderGifts() {
    const received = el('giftsReceivedList');
    const sent = el('giftsSentList');
    if (!received || !sent) return;
    received.innerHTML = giftState.received.length
        ? giftState.received.map(giftReceivedCard).join('')
        : `<p class="empty-note">${escapeHtml(tr('gift_empty_received'))}</p>`;
    const pending = giftPending
        ? `<div class="story-card gift-card glass-panel">
            <p class="gift-card__title">${escapeHtml(tr('gift_for', { name: giftPending.name }))}</p>
            <p class="gift-card__status gift-card__status--wait">${escapeHtml(tr('gift_wait_title'))}</p>
            <p class="gift-card__note">${escapeHtml(tr('gift_wait_text', { name: giftPending.name }))}</p>
        </div>`
        : '';
    sent.innerHTML = pending + (giftState.sent.length
        ? giftState.sent.map(giftSentCard).join('')
        : (pending ? '' : `<p class="empty-note">${escapeHtml(tr('gift_empty_sent'))}</p>`));
    setGiftPart(giftState.part || 'received');
}

// ---------- Получатель: «Читать» и «Добавить <имя> в дети» ----------
async function addGiftChild(giftId, button) {
    if (!giftId || (button && button.disabled)) return;
    const gift = giftState.received.find(g => String(g.id) === String(giftId));
    if (button) button.disabled = true;
    try {
        await api(`/api/app/gifts/${encodeURIComponent(giftId)}/add-child`, { method: 'POST', body: {} });
        await loadProfile();
        await loadUserStories();
        await loadGifts();
        showAlert(tr('gift_added', { name: gift && gift.child_name ? gift.child_name : '' }));
    } catch (err) {
        console.error(err);
        showAlert(err.message || tr('error_generic'));
    } finally {
        if (button && button.isConnected) button.disabled = false;
    }
}

// ---------- Отправитель: форма и подтверждение ----------
function giftBindNameRow() {
    if (giftNameRow || !el('giftStepForm')) return;
    giftNameRow = bindKidRow(el('giftStepForm'), null);
}
function setGiftStep(step) {
    giftSheetState.step = step;
    if (el('giftStepForm')) el('giftStepForm').hidden = step !== 'form';
    if (el('giftStepConfirm')) el('giftStepConfirm').hidden = step !== 'confirm';
    updateGiftSheetTexts();
    const panel = document.querySelector('#giftSheet .tariff-sheet__panel');
    if (panel) panel.scrollTop = 0;
}
// Читалка → «Подарить…»: спрашиваем сервер, можно ли подарить эту сказку и на каких языках
// Без аргумента — сказка, открытая в читалке; со сказкой — из списка («Подарить ещё», выбор сказки). Подаренную сказку тоже можно подарить дальше.
async function openGiftSheet(forStoryId, stars) {
    const fromReader = !forStoryId;
    const storyId = forStoryId || (currentStory && currentStory.id);
    if (!storyId || giftSheetState.open || giftSheetState.busy) return;
    giftSheetState.busy = true;
    const buttons = document.querySelectorAll('#readerGiftBtn, .gift-inline, .reader-gift-inline');
    buttons.forEach(node => { node.disabled = true; });
    let options;
    try {
        options = await api(`/api/app/gifts/options?story_id=${encodeURIComponent(storyId)}`);
    } catch (err) {
        console.error(err);
        showAlert(err.message || tr('gift_err_options'));
        return;
    } finally {
        giftSheetState.busy = false;
        buttons.forEach(node => { if (node.isConnected) node.disabled = false; });
    }
    if (fromReader && (!currentStory || String(currentStory.id) !== String(storyId))) return;   // пока ждали, сказку закрыли
    const languages = TALE_LANGS.filter(item => (options.languages || []).includes(item[0]));
    if (!languages.length) { showAlert(tr('gift_err_lang')); return; }
    giftSheetState.storyId = storyId;
    giftSheetState.languages = languages.map(item => item[0]);
    giftSheetState.price = Number(options.price) || 0;
    giftSheetState.stars = Number(stars) || 0;
    giftSheetState.draft = null;

    giftBindNameRow();
    const select = el('giftLang');
    if (select) {
        select.innerHTML = languages.map(([code, title]) => `<option value="${code}">${escapeHtml(title)}</option>`).join('');
        select.value = giftSheetState.languages.includes(currentLang) ? currentLang : giftSheetState.languages[0];
        select.dispatchEvent(new Event('change'));
    }
    if (el('giftName')) el('giftName').value = '';
    if (el('giftNameWarn')) el('giftNameWarn').hidden = true;
    if (giftNameRow) giftNameRow.sepTyped = false;
    document.querySelectorAll('#giftGender [data-kid-gender]').forEach(node => node.classList.remove('selected'));
    if (el('giftFrom')) el('giftFrom').value = (profileData && profileData.user && profileData.user.parent_name) || '';
    if (el('giftMsg')) el('giftMsg').value = '';
    giftSheetState.open = true;
    setGiftStep('form');
    el('giftSheet').hidden = false;
    document.body.classList.add('sheet-open');
    haptic('select');
}
function closeGiftSheet() {
    const sheet = el('giftSheet');
    if (sheet) sheet.hidden = true;
    if (giftSheetState.open) document.body.classList.remove('sheet-open');
    giftSheetState.open = false;
    giftSheetState.busy = false;
    giftSheetState.draft = null;
}
// Шаг 1 → шаг 2: проверяем имя так же, как при добавлении ребёнка, и показываем «Всё верно?»
function giftToConfirm() {
    if (!giftSheetState.open) return;
    const input = el('giftName');
    const select = el('giftLang');
    const picked = document.querySelector('#giftGender [data-kid-gender].selected');
    const language = select ? select.value : currentLang;
    let name = input ? input.value.trim() : '';
    if (!name) return showAlert(tr('alert_enter_child_name'));
    if (!picked) return showAlert(tr('gift_err_gender'));
    if (window.NameScript) {
        if (giftNameRow && kidRowSeveral(giftNameRow)) { updateKidRowWarn(giftNameRow); return showAlert(oneNameText()); }
        const checked = NameScript.check(name, language);
        if (checked.foreign) { if (giftNameRow && giftNameRow.guard) giftNameRow.guard.recheck(); return showAlert(nameHintText(language)); }
        if (!checked.text) return showAlert(tr('alert_enter_child_name'));
        name = checked.text;
    }
    const gender = picked.getAttribute('data-kid-gender');
    const from = (el('giftFrom') ? el('giftFrom').value : '').trim()
        || (profileData && profileData.user && profileData.user.parent_name) || '';
    const message = (el('giftMsg') ? el('giftMsg').value : '').trim().slice(0, GIFT_MESSAGE_MAX);
    giftSheetState.draft = { name, gender, language, from, message };

    setText('giftConfirmWho', tr('gift_confirm_who', { name, gender: tr(gender === 'F' ? 'gift_g_f' : 'gift_g_m'), lang: taleLangTitle(language) }));
    setText('giftConfirmFrom', from ? tr('gift_confirm_from', { from }) : '');
    if (el('giftConfirmFrom')) el('giftConfirmFrom').hidden = !from;
    setText('giftConfirmMsg', message ? tr('gift_confirm_msg', { msg: message }) : '');
    if (el('giftConfirmMsg')) el('giftConfirmMsg').hidden = !message;
    setGiftStep('confirm');
}
// «Оформить подарок»: сервер создаёт подарок и выдаёт ссылку Payme; сумма должна совпасть с показанной
async function payForGift() {
    if (giftSheetState.stars) { giftForStars(); return; }
    const draft = giftSheetState.draft;
    const pay = el('giftPayBtn');
    if (!draft || giftSheetState.busy) return;
    giftSheetState.busy = true;
    if (pay) { pay.disabled = true; pay.innerHTML = `<span class="audio-btn__icon">${icon('hourglass')}</span><span>${escapeHtml(tr('gift_opening'))}</span>`; }
    try {
        const data = await api('/api/app/gifts', {
            method: 'POST',
            body: {
                storyId: giftSheetState.storyId, childName: draft.name, gender: draft.gender, language: draft.language,
                senderLabel: draft.from, message: draft.message, uiLanguage: currentLang
            }
        });
        if (!data.url || Number(data.amount) !== giftSheetState.price) throw new Error(tr('gift_err_options'));
        giftPending = { id: data.gift_id, name: draft.name, since: Date.now() };
        awaitingGiftPayment = true;
        closeGiftSheet();
        closeReader();
        switchAppTab('stories');
        giftState.part = 'sent';
        setGiftView('gifts');
        renderGifts();
        openPayment(data);
    } catch (err) {
        console.error(err);
        giftSheetState.busy = false;
        if (err && err.code === 'CHILD_NAME_SEVERAL') showAlert(oneNameText());
        else if (err && err.code === 'CHILD_NAME_SCRIPT') showAlert(nameHintText(draft.language));
        else showAlert(err.message || tr('error_generic'));
    } finally {
        giftSheetState.busy = false;
        if (pay && pay.isConnected) { pay.disabled = false; updateGiftSheetTexts(); }
    }
}
// Обменник на вкладке «Игры» → «Сказка в подарок»: выбор сказки и те же окна, но вместо оплаты — звёздочки
async function startGiftForStars(stars) {
    if (!userStories.length) await loadUserStories();
    openGiftPick(stars);
}
async function giftForStars() {
    const { draft, storyId, stars } = giftSheetState;
    if (!draft || giftSheetState.busy) return;
    const pay = el('giftPayBtn');
    giftSheetState.busy = true;
    if (pay) { pay.disabled = true; pay.innerHTML = `<span class="audio-btn__icon">${icon('hourglass')}</span><span>${escapeHtml(tr('games_gift_busy'))}</span>`; }
    try {
        await api('/api/app/games/exchange', {
            method: 'POST',
            body: { reward: 'gift', stars, gift: { storyId, childName: draft.name, gender: draft.gender, language: draft.language, senderLabel: draft.from, message: draft.message } }
        });
        haptic('success');
        closeGiftSheet();
        switchAppTab('stories');
        giftState.part = 'sent';
        setGiftView('gifts');
        renderGifts();
        showAlert(tr('games_ok_gift', { name: draft.name }));
    } catch (err) {
        console.error(err);
        if (err && err.code === 'CHILD_NAME_SEVERAL') showAlert(oneNameText());
        else if (err && err.code === 'CHILD_NAME_SCRIPT') showAlert(nameHintText(draft.language));
        else showAlert(err.message || tr('error_generic'));
    } finally {
        giftSheetState.busy = false;
        if (pay) { pay.disabled = false; updateGiftSheetTexts(); }
    }
}
// Вернулись из Payme: смотрим, оплачен ли подарок
function checkGiftPaymentReturn() {
    if (!awaitingGiftPayment && !giftPending) return;
    awaitingGiftPayment = false;
    if (giftState.view === 'gifts') loadGifts();
}

// ---------- «Подарить сказку другому ребёнку» на вкладке «Сказки»: выбор сказки ----------
function updateGiftPromo() {
    const box = el('giftPromo');
    if (box) box.hidden = !userExists;
}
function giftPickable() {
    return userStories.filter(st => !st.locked);
}
function openGiftPick(stars) {
    if (giftPickState.open || giftSheetState.open) return;
    giftPickState.stars = Number(stars) || 0;
    const stories = giftPickable();
    if (!stories.length) { showAlert(tr('gift_pick_empty')); return; }
    const list = el('giftPickList');
    if (list) {
        list.innerHTML = stories.map(st => {
            const date = formatDate(st.created_at, { day: 'numeric', month: 'short' });
            const meta = [st.child_name, date].filter(Boolean).join(' · ');
            return `<button type="button" class="gift-pick-item" data-gift-action="pick-story" data-story-id="${escapeHtml(st.id)}">
                <span class="gift-pick-item__title">${escapeHtml(st.title)}</span>
                <span class="gift-pick-item__meta">${escapeHtml(meta)}</span>
            </button>`;
        }).join('');
    }
    giftPickState.open = true;
    el('giftPickSheet').hidden = false;
    document.body.classList.add('sheet-open');
    haptic('select');
}
function closeGiftPick() {
    const sheet = el('giftPickSheet');
    if (sheet) sheet.hidden = true;
    if (giftPickState.open) document.body.classList.remove('sheet-open');
    giftPickState.open = false;
}
// Выбрали сказку: закрываем список и открываем форму подарка для неё
function giftPickStory(storyId) {
    closeGiftPick();
    openGiftSheet(storyId, giftPickState.stars);
}

// ---------- Отправитель: «Отправить подарок» ----------
function openGiftSend(giftId) {
    const gift = giftState.sent.find(g => String(g.id) === String(giftId));
    if (!gift || !gift.link) return;
    giftSendState.open = true;
    giftSendState.giftId = gift.id;
    giftSendState.busy = false;
    setText('giftSendSub', tr('gift_send_sub', { name: gift.child_name || '' }));
    updateGiftSendButtons();
    el('giftSendSheet').hidden = false;
    document.body.classList.add('sheet-open');
    haptic('select');
}
function closeGiftSend() {
    const sheet = el('giftSendSheet');
    if (sheet) sheet.hidden = true;
    if (giftSendState.open) document.body.classList.remove('sheet-open');
    giftSendState.open = false;
    giftSendState.giftId = null;
}
function giftShare(mode) {
    const gift = giftState.sent.find(g => String(g.id) === String(giftSendState.giftId));
    if (!gift || !gift.link) return;
    // Для аналитики: «Отправить» нажато. Ссылка уже у нас, ответ ждать не нужно
    api(`/api/app/gifts/${encodeURIComponent(gift.id)}/shared`, { method: 'POST', body: {} }).catch(() => {});
    const text = trIn(gift.language, 'gift_share_text', { name: gift.child_name || '' });
    if (mode === 'telegram') {
        const link = 'https://t.me/share/url?url=' + encodeURIComponent(gift.link) + '&text=' + encodeURIComponent(text);
        try {
            if (tg && tg.openTelegramLink) tg.openTelegramLink(link);
            else window.open(link, '_blank');
        } catch (e) { window.open(link, '_blank'); }
        closeGiftSend();
        return;
    }
    if (canNativeShare()) {
        navigator.share({ text, url: gift.link })
            .then(() => { haptic('success'); closeGiftSend(); })
            .catch((err) => { if (!err || err.name !== 'AbortError') giftCopyLink(gift.link); });
        return;
    }
    giftCopyLink(gift.link);
}
function giftCopyLink(url) {
    copyText(url).then((ok) => {
        closeGiftSend();
        showAlert(ok ? tr('gift_link_copied') : tr('share_copy_manual') + '\n' + url);
    });
}

// ---------- Читалка: подарок или обычная сказка ----------
// Подаренная сказка ещё не в профиле ребёнка («Подарили мне»): оценить, поделиться и пожаловаться на неё пока нельзя —
// эти действия сервер принимает только для сказок своих детей. Подарить её дальше («Подарить ещё») можно в любом случае.
function applyGiftReader(story) {
    const gift = story && story.gift ? story.gift : null;
    const unplaced = !!(gift && !gift.placed);
    const from = el('readerGiftFrom');
    if (from) {
        from.hidden = !gift;
        if (gift) from.innerText = gift.from ? tr('gift_reader_from', { from: gift.from }) : tr('gift_reader_anon');
    }
    ['readerShareBtn', 'readerReportEndBtn', 'readerReportBtn'].forEach(id => {
        const node = el(id);
        if (node) node.style.display = unplaced ? 'none' : '';
    });
    // «Поделиться» после первого абзаца — так же, как в конце: неразмещённый подарок не делится
    document.querySelectorAll('#readerText .share-btn--inline[data-share-action]').forEach(node => { node.style.display = unplaced ? 'none' : ''; });
    if (unplaced) { hide('rating-block'); hide('comment-block'); }
}
document.addEventListener('click', (event) => {
    const target = event.target;
    if (!target || !target.closest) return;
    const view = target.closest('[data-gift-view]');
    if (view) { setGiftView(view.getAttribute('data-gift-view')); haptic('select'); return; }
    const part = target.closest('[data-gift-part]');
    if (part) { setGiftPart(part.getAttribute('data-gift-part')); haptic('select'); return; }
    const node = target.closest('[data-gift-action]');
    if (!node) return;
    const action = node.getAttribute('data-gift-action');
    if (action === 'open') openGiftSheet();
    else if (action === 'more') { const id = node.getAttribute('data-story-id'); if (id) openGiftSheet(id); }
    else if (action === 'pick') openGiftPick();
    else if (action === 'pick-close') closeGiftPick();
    else if (action === 'pick-story') giftPickStory(node.getAttribute('data-story-id'));
    else if (action === 'close') closeGiftSheet();
    else if (action === 'next') giftToConfirm();
    else if (action === 'back') setGiftStep('form');
    else if (action === 'pay') payForGift();
    else if (action === 'read') { const id = node.getAttribute('data-story-id'); if (id) openReader(id); }
    else if (action === 'add-child') addGiftChild(node.getAttribute('data-gift-id'), node);
    else if (action === 'send') openGiftSend(node.getAttribute('data-gift-id'));
    else if (action === 'send-close') closeGiftSend();
    else if (action === 'send-telegram') giftShare('telegram');
    else if (action === 'send-link') giftShare('link');
});
document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (giftSendState.open) closeGiftSend();
    else if (giftSheetState.open) closeGiftSheet();
    else if (giftPickState.open) closeGiftPick();
});

// =====================================================================
// ЯНДЕКС АЛИСА
// =====================================================================
function openAliceModal() {
    const input = el('aliceCodeInput');
    if (input) input.value = '';
    show('aliceModal', 'flex');
}
function closeAliceModal() {
    hide('aliceModal');
}
window.updateAliceUI = updateAliceUI;
function updateAliceUI(connected) {
    if (connected) { hide('alice-disconnected-state'); show('alice-connected-state'); }
    else { show('alice-disconnected-state'); hide('alice-connected-state'); }
}
async function submitAliceCode() {
    const input = el('aliceCodeInput');
    const code = (input ? input.value : '').replace(/\D/g, '');
    if (code.length !== 4) return showAlert(tr('alice_enter_4_digits'));

    const button = el('aliceSubmitBtn');
    if (button) { button.disabled = true; button.innerText = '...'; }

    try {
        await api('/api/bind-alice', { method: 'POST', body: { code } });
        closeAliceModal();
        updateAliceUI(true);
        if (profileData && profileData.user) profileData.user.alice_connected = true;
        showAlert('🎉 ' + tr('aliceAlertSuccess'));
    } catch (err) {
        showAlert('❌ ' + (err.message || tr('error_generic')));
    } finally {
        if (button) { button.disabled = false; button.innerText = tr('aliceSubmitBtn'); }
    }
}
// =====================================================================
// ОЗВУЧКА СКАЗКИ (аудиоспектакль)
// Баланс и цену отдаёт сервер, пользователь определяется по подписи initData.
// Оплата — через Payme (та же ссылка, что и у подписки, но на сумму одной озвучки).
// Внешний вид — в style.css (блок «ОЗВУЧКА СКАЗКИ»).
// =====================================================================
let voiceoversLeft = 0;
let voiceoverAmount = 0;              // цена одной озвучки в тийинах (приходит с сервера)
let voiceoverPack = null;             // главный пакет озвучек { id, count, unit_amount, amount, main } в тийинах (с сервера); null — сервер пакета не предлагает
let voiceoverPacks = [];              // все пакеты, которые продаются сейчас (в окне покупки их выбирают, когда пакетов несколько)
let selectedPackId = null;            // какой пакет выбран в окне покупки
let awaitingVoiceoverPayment = null;  // { balanceBefore } — пока пользователь платит в Payme
let audioPlaybackRate = 1;            // скорость плеера помним, пока открыто приложение

const AUDIO_RATES = [1, 1.25, 1.5, 0.75];
const AUDIO_SKIP_SECONDS = 15;
const AUDIO_ICONS = {
    play: '<svg class="audio-icon audio-icon--play" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.6v12.8a1 1 0 0 0 1.52.85l10.4-6.4a1 1 0 0 0 0-1.7L9.52 4.75A1 1 0 0 0 8 5.6z"/></svg>',
    pause: '<svg class="audio-icon audio-icon--pause" viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="5" width="4.2" height="14" rx="1.3"/><rect x="13.8" y="5" width="4.2" height="14" rx="1.3"/></svg>',
    back: '<svg class="audio-icon audio-icon--skip" viewBox="0 0 24 24" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/></g><text x="12" y="15.2" text-anchor="middle" font-size="7.5" font-weight="700" fill="currentColor">15</text></svg>',
    forward: '<svg class="audio-icon audio-icon--skip" viewBox="0 0 24 24" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></g><text x="12" y="15.2" text-anchor="middle" font-size="7.5" font-weight="700" fill="currentColor">15</text></svg>'
};

async function refreshVoiceoverBalance() {
    try {
        const data = await api('/api/user/check-balance', { method: 'POST', body: {} });
        voiceoversLeft = Number(data.voiceovers_left || 0);
        if (data.voiceover_amount) voiceoverAmount = Number(data.voiceover_amount);
        voiceoverPacks = parseVoiceoverPacks(data);
        voiceoverPack = voiceoverPacks.find(p => p.main) || voiceoverPacks[0] || null;
        voiceoverBalanceKnown = true;
        return true;
    } catch (err) {
        console.error('Не удалось получить баланс озвучек', err);
        return false;
    }
}

function isCurrentStory(storyId) {
    return !!currentStory && String(currentStory.id) === String(storyId);
}

function audioContainer() {
    return el('audio-dynamic-content');
}

function formatAudioTime(seconds) {
    const total = Math.max(0, Math.floor(Number(seconds) || 0));
    return Math.floor(total / 60) + ':' + String(total % 60).padStart(2, '0');
}

function formatAudioRate(rate) {
    return rate + '×';
}

function setAudioLoading() {
    const container = audioContainer();
    if (!container) return;
    container.innerHTML = `
        <div class="audio-card audio-card--loading" role="status">
            <span class="audio-spinner" aria-hidden="true"></span>
            <span class="audio-card__desc">${escapeHtml(tr('audio_loading'))}</span>
        </div>
    `;
}

// Загружает статус озвучки текущей сказки: готовое аудио, кнопка «Озвучить» или кнопка оплаты
async function loadAudioInterface() {
    const story = currentStory;
    if (!story) return;

    // Озвучка уже в очереди или создаётся — показываем это и ждём, вместо кнопки «Озвучить»
    const vo = story.voiceover;
    if (!story.audio_url && vo && (vo.status === 'queued' || vo.status === 'processing')) {
        renderAudioQueued(story.id);
        startVoiceoverPolling(story.id);
        return;
    }
    // У готовой озвучки баланс не нужен — лишний запрос не делаем
    if (!story.audio_url) {
        const ok = await refreshVoiceoverBalance();
        if (!isCurrentStory(story.id)) return; // пока ждали, закрыли или открыли другую сказку
        if (!ok) { renderAudioLoadError(story.id); return; }
    }
    updateAudioInterface(story.id, story.audio_url, voiceoversLeft);
}

// =====================================================================
// ОЧЕРЕДЬ ОЗВУЧЕК: «Озвучить» ставит сказку в очередь, сервер отвечает сразу.
// Пока сказка открыта, раз в 5 секунд спрашиваем статус; готово — показываем плеер.
// Можно закрыть приложение: когда озвучка будет готова, бот пришлёт сообщение.
// =====================================================================
const VOICEOVER_POLL_MS = 5000;
let voiceoverPoll = null; // { storyId, timer }

function renderAudioQueued(storyId) {
    const container = audioContainer();
    if (!container) return;
    // Одна карточка и для «в очереди», и для «озвучивается»: место в очереди и время ожидания не показываем
    container.innerHTML = `
        <div class="audio-card audio-card--loading" role="status" data-story-id="${escapeHtml(storyId)}">
            ${audioHeader(icon('hourglass'), tr('audio_processing_title'), tr('audio_queued_desc'))}
            <span class="audio-spinner" aria-hidden="true"></span>
        </div>
    `;
}

function stopVoiceoverPolling() {
    if (voiceoverPoll) clearTimeout(voiceoverPoll.timer);
    voiceoverPoll = null;
}

function startVoiceoverPolling(storyId) {
    stopVoiceoverPolling();
    const poll = { storyId: String(storyId), timer: null };
    voiceoverPoll = poll;
    const step = async () => {
        if (voiceoverPoll !== poll || !isCurrentStory(storyId)) return;
        try {
            const data = await api(`/api/user/voiceover-status?story_id=${encodeURIComponent(storyId)}`);
            if (voiceoverPoll !== poll || !isCurrentStory(storyId)) return;
            if (data.voiceoversLeft !== undefined) voiceoversLeft = Number(data.voiceoversLeft) || 0;
            if (data.status === 'done' && data.audioUrl) {
                stopVoiceoverPolling();
                rememberFeedback(storyId, { audio_url: data.audioUrl, voiceover: { status: 'done' } });
                updateAudioInterface(storyId, data.audioUrl, voiceoversLeft);
                return;
            }
            if (data.status === 'failed' || data.status === 'none') {
                stopVoiceoverPolling();
                rememberFeedback(storyId, { voiceover: { status: data.status } });
                if (data.status === 'failed') showAlert(tr('audio_error'));
                updateAudioInterface(storyId, null, voiceoversLeft);
                return;
            }
            renderAudioQueued(storyId);
        } catch (err) {
            console.error('Не удалось узнать статус озвучки', err); // попробуем ещё раз
        }
        if (voiceoverPoll === poll) poll.timer = setTimeout(step, VOICEOVER_POLL_MS);
    };
    poll.timer = setTimeout(step, VOICEOVER_POLL_MS);
}

function renderAudioLoadError(storyId) {
    const container = audioContainer();
    if (!container) return;
    container.innerHTML = `
        <div class="audio-card audio-card--error">
            ${audioHeader(icon('warning'), tr('audio_load_error'))}
            <button class="audio-btn audio-btn--ghost" type="button" data-audio-action="retry" data-story-id="${escapeHtml(storyId)}">
                <span>${escapeHtml(tr('audio_retry'))}</span>
            </button>
        </div>
    `;
}

// Верхняя строка карточки: значок, заголовок, пояснение и (необязательно) плашка справа
function audioHeader(icon, title, desc, chip) {
    return `
        <div class="audio-card__header">
            <span class="audio-card__icon" aria-hidden="true">${icon}</span>
            <div class="audio-card__text">
                <div class="audio-card__title">${escapeHtml(title)}</div>
                ${desc ? `<div class="audio-card__desc">${escapeHtml(desc)}</div>` : ''}
            </div>
            ${chip ? `<span class="audio-card__chip">${escapeHtml(chip)}</span>` : ''}
        </div>
    `;
}

function audioPlayerMarkup(url, storyId) {
    const label = (key) => escapeHtml(tr(key));
    return `
        <div class="audio-player" data-audio-player data-story-id="${escapeHtml(storyId || '')}">
            <audio preload="metadata" src="${escapeHtml(url)}"></audio>
            <div class="audio-player__seek">
                <input class="audio-player__range" type="range" min="0" max="1000" step="1" value="0" data-player-seek aria-label="${label('audio_seek')}">
                <div class="audio-player__times">
                    <span data-player-current>0:00</span>
                    <button class="audio-player__speed" type="button" data-player-action="speed" aria-label="${label('audio_speed')}">${formatAudioRate(audioPlaybackRate)}</button>
                    <span data-player-duration>–:––</span>
                </div>
            </div>
            <div class="audio-player__controls">
                <button class="audio-player__skip" type="button" data-player-action="back" aria-label="${label('audio_back')}">${AUDIO_ICONS.back}</button>
                <button class="audio-player__play" type="button" data-player-action="toggle" aria-label="${label('audio_play')}">${AUDIO_ICONS.play}${AUDIO_ICONS.pause}</button>
                <button class="audio-player__skip" type="button" data-player-action="forward" aria-label="${label('audio_forward')}">${AUDIO_ICONS.forward}</button>
            </div>
            <p class="audio-player__error" role="alert">${label('audio_load_failed')}</p>
        </div>
    `;
}

// Подключает к нарисованному плееру настоящий <audio>: время, перемотка, состояние кнопки
function bindAudioPlayer(root) {
    const player = root.querySelector('[data-audio-player]');
    if (!player) return;
    const audio = player.querySelector('audio');
    const seek = player.querySelector('[data-player-seek]');
    const current = player.querySelector('[data-player-current]');
    const duration = player.querySelector('[data-player-duration]');
    const playButton = player.querySelector('[data-player-action="toggle"]');
    // Первый запуск этой сказки в плеере — событие аналитики (сервер оставляет одно на человека, сказку и день)
    const analyticsStoryId = player.getAttribute('data-story-id');
    let playCounted = false;
    audio.addEventListener('play', () => {
        if (playCounted || !analyticsStoryId) return;
        playCounted = true;
        trackAppEvent({ event_name: 'audio_played', story_id: analyticsStoryId });
    });
    if (!audio || !seek || !current || !duration || !playButton) return;

    let scrubbing = false; // пользователь тянет ползунок — не двигаем его сами
    audio.defaultPlaybackRate = audioPlaybackRate;
    audio.playbackRate = audioPlaybackRate;

    const hasDuration = () => Number.isFinite(audio.duration) && audio.duration > 0;
    const paint = () => {
        if (!scrubbing) seek.value = hasDuration() ? Math.round(audio.currentTime / audio.duration * 1000) : 0;
        seek.style.setProperty('--progress', (seek.value / 10) + '%');
        current.textContent = formatAudioTime(scrubbing && hasDuration() ? seek.value / 1000 * audio.duration : audio.currentTime);
        duration.textContent = hasDuration() ? formatAudioTime(audio.duration) : '–:––';
    };
    const setPlaying = (playing) => {
        player.classList.toggle('is-playing', playing);
        playButton.setAttribute('aria-label', tr(playing ? 'audio_pause' : 'audio_play'));
    };

    ['loadedmetadata', 'durationchange', 'timeupdate', 'seeked'].forEach(name => audio.addEventListener(name, paint));
    audio.addEventListener('play', () => setPlaying(true));
    audio.addEventListener('pause', () => setPlaying(false));
    audio.addEventListener('ended', () => { setPlaying(false); audio.currentTime = 0; paint(); noteTaleHeard(); });
    audio.addEventListener('waiting', () => player.classList.add('is-buffering'));
    ['playing', 'canplay'].forEach(name => audio.addEventListener(name, () => player.classList.remove('is-buffering')));
    // Озвучка открывается по временной ссылке (сервер выдаёт её на 6 часов). Если ссылка устарела
    // (приложение долго было открыто), один раз берём у сервера свежую и продолжаем с того же места;
    // не вышло — показываем ошибку, как раньше.
    let refreshed = false;
    audio.addEventListener('canplay', () => { refreshed = false; });
    audio.addEventListener('error', async () => {
        const storyId = player.getAttribute('data-story-id');
        if (!refreshed && storyId) {
            refreshed = true;
            const wasPlaying = player.classList.contains('is-playing');
            const resumeAt = audio.currentTime || 0;
            player.classList.add('is-buffering');
            try {
                const data = await api(`/api/user/voiceover-status?story_id=${encodeURIComponent(storyId)}`);
                const fresh = data && data.status === 'done' ? safeUrl(data.audioUrl) : '';
                if (fresh && player.isConnected) {
                    rememberFeedback(storyId, { audio_url: fresh });
                    player.classList.remove('is-error');
                    audio.src = fresh;
                    if (resumeAt > 0) {
                        audio.addEventListener('loadedmetadata', () => {
                            try { audio.currentTime = resumeAt; } catch (e) { /* перемотка недоступна */ }
                        }, { once: true });
                    }
                    audio.load();
                    if (wasPlaying) {
                        const started = audio.play();
                        if (started && started.catch) started.catch(err => console.error('Не удалось запустить аудио', err));
                    }
                    return;
                }
            } catch (err) {
                console.error('Не удалось обновить ссылку на озвучку', err);
            }
        }
        player.classList.remove('is-buffering');
        player.classList.add('is-error');
        setPlaying(false);
    });

    seek.addEventListener('input', () => { scrubbing = true; paint(); });
    seek.addEventListener('change', () => {
        if (hasDuration()) audio.currentTime = seek.value / 1000 * audio.duration;
        scrubbing = false;
        paint();
    });
    paint();
}

// Кнопки плеера: пауза/пуск, ±15 секунд, скорость
function handlePlayerAction(button) {
    const player = button.closest('[data-audio-player]');
    const audio = player && player.querySelector('audio');
    if (!audio) return;

    const action = button.getAttribute('data-player-action');
    if (action === 'toggle') {
        if (audio.paused) {
            const started = audio.play();
            if (started && started.catch) started.catch(err => console.error('Не удалось запустить аудио', err));
        } else {
            audio.pause();
        }
    } else if (action === 'back') {
        audio.currentTime = Math.max(0, audio.currentTime - AUDIO_SKIP_SECONDS);
    } else if (action === 'forward') {
        const end = Number.isFinite(audio.duration) ? audio.duration : Infinity;
        audio.currentTime = Math.min(end, audio.currentTime + AUDIO_SKIP_SECONDS);
    } else if (action === 'speed') {
        audioPlaybackRate = AUDIO_RATES[(AUDIO_RATES.indexOf(audioPlaybackRate) + 1) % AUDIO_RATES.length];
        audio.defaultPlaybackRate = audioPlaybackRate;
        audio.playbackRate = audioPlaybackRate;
        button.textContent = formatAudioRate(audioPlaybackRate);
    }
}

function updateAudioInterface(storyId, audioUrl, left) {
    const container = audioContainer();
    if (!container) return;
    const id = escapeHtml(storyId);

    const url = safeUrl(audioUrl);
    if (url) {
        container.innerHTML = `
            <div class="audio-card audio-card--ready">
                ${audioHeader(icon('headphones'), tr('audio_ready'), tr('audio_ready_desc'))}
                ${audioPlayerMarkup(url, storyId)}
            </div>
        `;
        bindAudioPlayer(container);
        return;
    }

    if (left > 0) {
        container.innerHTML = `
            <div class="audio-card audio-card--free">
                ${audioHeader(icon('mic'), tr('audio_gen_title'), tr('audio_gen_desc'), tr('audio_left_chip', { left }))}
                <button id="btn-gen-audio" class="audio-btn audio-btn--primary" type="button" data-audio-action="generate" data-story-id="${id}">
                    <span class="audio-btn__icon">${icon('mic')}</span>
                    <span>${escapeHtml(tr('audio_gen_btn'))}</span>
                </button>
            </div>
        `;
        return;
    }

    // Доступ закончился (пробный период истёк или тариф не продлён): озвучку не продаём, предлагаем тариф (02.12.2026).
    // В пробном периоде и при оплаченном тарифе — покупка, как раньше.
    const accessNow = profileData && profileData.access;
    if (accessNow && !accessNow.hasAccess) {
        container.innerHTML = `
            <div class="audio-card audio-card--paid">
                ${audioHeader(icon('lock'), tr('audio_limit_title'), tr('audio_noaccess_desc'))}
                <div class="audio-card__actions">
                    <button class="audio-btn audio-btn--secondary" type="button" data-tariff-action="open" data-tariff-source="paywall">
                        <span class="audio-btn__icon">${icon('crown')}</span>
                        <span>${escapeHtml(tr('btn_pick_tariff'))}</span>
                    </button>
                </div>
            </div>
        `;
        return;
    }

    const buyLabel = voiceoverAmount
        ? tr('audio_buy_btn', { price: formatPrice(voiceoverAmount) })
        : tr('audio_buy_btn_plain');
    // Тариф без включённых озвучек (сейчас таких нет: с 11.11.2026 в «Старте» 1 озвучка в месяц) — это не «закончились», а «оплатите одну»
    const tariffInfo = profileData && profileData.tariffs;
    const currentPlan = tariffInfo && Array.isArray(tariffInfo.items) ? tariffInfo.items.find((t) => t.id === tariffInfo.current) : null;
    const startPlan = !!(currentPlan && Number(currentPlan.voiceovers) === 0);
    container.innerHTML = `
        <div class="audio-card audio-card--paid">
            ${startPlan
                ? audioHeader(icon('mic'), tr('audio_pay_title'), tr('audio_pay_desc'))
                : audioHeader(icon('lock'), tr('audio_limit_title'), tr('audio_limit_desc'))}
            <div class="audio-card__actions">
                <button id="btn-buy-audio" class="audio-btn audio-btn--secondary" type="button" data-audio-action="buy" data-story-id="${id}">
                    <span class="audio-btn__icon">${icon('card')}</span>
                    <span>${escapeHtml(buyLabel)}</span>
                </button>
                ${voiceoverPack ? `
                <button id="btn-buy-pack" class="audio-btn audio-btn--green" type="button" data-audio-action="pack" data-story-id="${id}">
                    <span class="audio-btn__icon">${icon('card')}</span>
                    <span>${escapeHtml(tr('audio_pack_btn', { price: formatPrice(voiceoverPack.unit_amount) }))}</span>
                </button>` : ''}
            </div>
        </div>
    `;
}

async function requestAudioGeneration(storyId) {
    const btn = el('btn-gen-audio');
    if (!btn || btn.disabled) return;

    btn.innerHTML = `<span class="audio-btn__icon">${icon('hourglass')}</span><span>${escapeHtml(tr('audio_gen_progress'))}</span>`;
    btn.disabled = true;
    btn.classList.add('is-loading');

    try {
        // async: сервер ставит озвучку в очередь и отвечает сразу (старый вариант ждал ~70 секунд)
        const data = await api('/api/user/generate-audio', { method: 'POST', body: { plod_id: storyId, async: true } });
        if (data.voiceoversLeft !== undefined) voiceoversLeft = Number(data.voiceoversLeft) || 0;
        if (data.audioUrl) {
            rememberFeedback(storyId, { audio_url: data.audioUrl, voiceover: { status: 'done' } });
            if (isCurrentStory(storyId)) updateAudioInterface(storyId, data.audioUrl, voiceoversLeft);
            return;
        }
        rememberFeedback(storyId, { voiceover: { status: data.status || 'queued' } });
        if (isCurrentStory(storyId)) {
            renderAudioQueued(storyId);
            startVoiceoverPolling(storyId);
        }
    } catch (err) {
        console.error(err);
        if (err.code === 'NO_VOICEOVERS') {
            // Баланс на сервере меньше, чем показывал экран — показываем кнопку оплаты
            voiceoversLeft = 0;
            if (isCurrentStory(storyId)) updateAudioInterface(storyId, null, 0);
            return;
        }
        showAlert(err.message || tr('audio_error'));
        if (btn.isConnected) {
            btn.innerHTML = `<span class="audio-btn__icon">${icon('mic')}</span><span>${escapeHtml(tr('audio_gen_retry'))}</span>`;
            btn.disabled = false;
            btn.classList.remove('is-loading');
        }
    }
}

// Оплата одной озвучки: ссылку на Payme собирает сервер. Когда пользователь вернётся
// из Payme, checkVoiceoverPayment() увидит новый баланс (см. subscribeReturnFromPayment).
async function buyAudioGeneration(storyId) {
    const btn = el('btn-buy-audio');
    if (btn) {
        if (btn.disabled) return;
        btn.dataset.label = btn.innerHTML;
        btn.innerHTML = `<span class="audio-btn__icon">${icon('hourglass')}</span><span>${escapeHtml(tr('audio_pay_opening'))}</span>`;
        btn.disabled = true;
    }

    try {
        const data = await api('/api/user/voiceover-payment-link', { method: 'POST', body: { language: currentLang } });
        awaitingVoiceoverPayment = { balanceBefore: voiceoversLeft };
        openPayment(data);
    } catch (err) {
        console.error(err);
        showAlert(err.message || tr('error_generic'));
    } finally {
        if (btn && btn.isConnected) {
            btn.innerHTML = btn.dataset.label || btn.innerHTML;
            btn.disabled = false;
        }
    }
}

// ---------------------------------------------------------------------
// ПАКЕТ ОЗВУЧЕК (21.11.2026): зелёная кнопка «Озвучить за 6 990» в карточке «Озвучки закончились» открывает окно
// «Приобрести 5 лимитов озвучки» (каждый по 6 990, общая сумма 34 950) с кнопками «Купить» и «Отмена».
// «Купить» просит у сервера ссылку Payme на сумму пакета (pack: true) и открывает её; после оплаты сервер начисляет все озвучки пакета,
// а checkVoiceoverPayment() замечает новый баланс — как и при оплате одной озвучки. Количество и цены приходят с сервера.
// ---------------------------------------------------------------------
let packSheetOpen = false;

// Пакет из ответа сервера: числа > 0, иначе пакета нет (старый сервер его не присылает — зелёной кнопки не будет)
function parseVoiceoverPack(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const count = Math.floor(Number(raw.count));
    const unit = Number(raw.unit_amount);
    const amount = Number(raw.amount);
    if (!(count > 1) || !(unit > 0) || !(amount > 0)) return null;
    return { id: typeof raw.id === 'string' && raw.id ? raw.id : null, count, unit_amount: unit, amount, main: !!raw.main };
}
// Все пакеты из ответа check-balance: список voiceover_packs, а если сервер старый и присылает только главный — он один
function parseVoiceoverPacks(data) {
    const list = Array.isArray(data && data.voiceover_packs) ? data.voiceover_packs.map(parseVoiceoverPack).filter(Boolean) : [];
    if (list.length) return list;
    const single = parseVoiceoverPack(data && data.voiceover_pack);
    return single ? [{ ...single, main: true }] : [];
}
// Пакет, который выбран в окне покупки (по умолчанию главный)
function currentPack() {
    return voiceoverPacks.find(p => p.id !== null && p.id === selectedPackId) || voiceoverPack;
}
function packBuyContent(label, iconName) {
    return `<span class="audio-btn__icon">${icon(iconName)}</span><span>${escapeHtml(label)}</span>`;
}
// Несколько пакетов: список для выбора (у каждого количество, цена одной и общая сумма); один пакет — списка нет
function renderPackChoices() {
    const box = el('packChoices');
    if (!box) return;
    if (voiceoverPacks.length < 2) { box.style.display = 'none'; box.innerHTML = ''; return; }
    const chosen = currentPack();
    box.setAttribute('aria-label', tr('pack_choose'));
    box.innerHTML = voiceoverPacks.map((p, index) => {
        const on = !!chosen && (p.id !== null ? p.id === chosen.id : p === chosen);
        return `<button class="pack-choice${on ? ' is-active' : ''}" type="button" role="radio" aria-checked="${on}" data-pack-action="select" data-pack-index="${index}">
            <span><span class="pack-choice__name">${escapeHtml(trPlural('pack_name', p.count))}</span><span class="pack-choice__each">${escapeHtml(tr('pack_each', { price: formatPrice(p.unit_amount) }))}</span></span>
            <span class="pack-choice__total">${escapeHtml(formatPrice(p.amount))}</span>
        </button>`;
    }).join('');
    box.style.display = 'flex';
}
function renderPackSheet() {
    const pack = currentPack();
    if (!pack) return;
    renderPackChoices();
    setText('packSheetTitle', voiceoverPacks.length > 1 ? tr('pack_choose') : trPlural('pack_title', pack.count));
    setText('packSheetName', trPlural('pack_name', pack.count));
    setText('packSheetEach', tr('pack_each', { price: formatPrice(pack.unit_amount) }));
    setText('packSheetTotalLabel', tr('pack_total'));
    setText('packSheetTotal', formatPrice(pack.amount));
    const buy = el('packBuyBtn');
    if (buy && !buy.disabled) buy.innerHTML = packBuyContent(tr('pack_buy'), 'card');
    setText('packCancelBtn', tr('pack_cancel'));
    const close = el('packSheetClose');
    if (close) close.setAttribute('aria-label', tr('report_close'));
}
function applyPackTexts() {
    if (packSheetOpen) renderPackSheet();
}
function openPackSheet() {
    const sheet = el('packSheet');
    if (!sheet || !voiceoverPack) return;
    selectedPackId = voiceoverPack.id;     // сначала выбран главный пакет
    renderPackSheet();
    packSheetOpen = true;
    sheet.hidden = false;
    document.body.classList.add('sheet-open');
    const panel = sheet.querySelector('.tariff-sheet__panel');
    if (panel) { panel.scrollTop = 0; try { panel.focus({ preventScroll: true }); } catch (e) { /* не страшно */ } }
    haptic('select');
}
function closePackSheet() {
    const sheet = el('packSheet');
    if (sheet) sheet.hidden = true;
    if (packSheetOpen) document.body.classList.remove('sheet-open');
    packSheetOpen = false;
}
async function buyVoiceoverPack() {
    const pack = currentPack();
    const buy = el('packBuyBtn');
    const cancel = el('packCancelBtn');
    if (!pack || !buy || buy.disabled) return;
    buy.disabled = true;
    if (cancel) cancel.disabled = true;
    buy.innerHTML = packBuyContent(tr('audio_pay_opening'), 'hourglass');
    try {
        // Пакет с кодом — по коду (их может быть несколько); без кода (старый сервер) — главный
        const data = await api('/api/user/voiceover-payment-link', { method: 'POST', body: pack.id ? { language: currentLang, pack_id: pack.id } : { language: currentLang, pack: true } });
        // Сервер должен выставить именно пакет: если сумма другая (например, сервер ещё старой версии), оплату не открываем,
        // чтобы человек не заплатил за одну озвучку, думая, что берёт пять
        if (Number(data.amount) !== pack.amount || !data.url) throw new Error(tr('pack_error'));
        awaitingVoiceoverPayment = { balanceBefore: voiceoversLeft };
        closePackSheet();
        openPayment(data);
    } catch (err) {
        console.error(err);
        showAlert(err.message || tr('error_generic'));
    } finally {
        if (buy.isConnected) {
            buy.disabled = false;
            buy.innerHTML = packBuyContent(tr('pack_buy'), 'card');
        }
        if (cancel && cancel.isConnected) cancel.disabled = false;
    }
}
// Кнопки окна: закрыть (крестик, подложка, «Отмена») и «Купить»
document.addEventListener('click', (event) => {
    const node = event.target.closest('[data-pack-action]');
    if (!node) return;
    const name = node.getAttribute('data-pack-action');
    if (name === 'close') closePackSheet();
    else if (name === 'buy') buyVoiceoverPack();
    else if (name === 'select') {
        const chosen = voiceoverPacks[Math.floor(Number(node.getAttribute('data-pack-index')))];
        if (chosen) { selectedPackId = chosen.id; renderPackSheet(); haptic('select'); }
    }
});
document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && packSheetOpen) closePackSheet(); });

async function checkVoiceoverPayment(retryOnce) {
    const pending = awaitingVoiceoverPayment;
    if (!pending) return;

    const ok = await refreshVoiceoverBalance();
    if (ok && voiceoversLeft > pending.balanceBefore) {
        awaitingVoiceoverPayment = null;
        if (currentStory) updateAudioInterface(currentStory.id, currentStory.audio_url, voiceoversLeft);
        if (tariffSheetOpen) renderTariffAudio();
        // Купили из читалки — подсказываем нажать «Озвучить»; из окна тарифов без открытой сказки — что озвучки на счёте
        showAlert(tr(currentStory ? 'audio_pay_success' : 'audio_tab_pay_success'));
    } else if (retryOnce) {
        // Payme мог ещё не прислать подтверждение — проверим ещё раз через несколько секунд
        setTimeout(() => checkVoiceoverPayment(false), 5000);
    }
}

// Кнопки озвучки и плеера рисуются из JS, поэтому слушаем клики на уровне документа (без onclick в разметке)
document.addEventListener('click', (event) => {
    const playerButton = event.target.closest('[data-player-action]');
    if (playerButton) { handlePlayerAction(playerButton); return; }

    const button = event.target.closest('[data-audio-action]');
    if (!button) return;
    const storyId = button.getAttribute('data-story-id');
    const action = button.getAttribute('data-audio-action');
    if (action === 'generate') requestAudioGeneration(storyId);
    else if (action === 'buy') buyAudioGeneration(storyId);
    else if (action === 'pack') { if (tariffAudioAllowed()) openTariffs('other', 'audio'); else openPackSheet(); }
    else if (action === 'retry') { setAudioLoading(); loadAudioInterface(); }
});

function stopReaderAudio() {
    stopVoiceoverPolling();
    const container = audioContainer();
    const player = container ? container.querySelector('audio') : null;
    if (player) { try { player.pause(); } catch (e) { /* ничего страшного */ } }
    if (container) container.innerHTML = '';
}
// =====================
// ======= СТАРТ =======
// =====================
boot();
