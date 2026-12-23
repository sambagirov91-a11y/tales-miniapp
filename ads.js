// =====================================================================
// РЕКЛАМНЫЕ БАННЕРЫ В СЛАЙДЕРЕ: что показать и что считать показом
//
// Показ — баннер виден хотя бы наполовину, не меньше секунды подряд, картинка загружена, приложение активно и баннер ничем не закрыт.
// Одно появление баннера на экране — один показ: перерисовка слайдера, смена языка или темы нового показа не создают.
// События уходят на сервер в фоне пачками и ничего не задерживают; сервер всё перепроверяет и решает сам, засчитать ли событие.
// Повтор после обрыва связи идёт с тем же номером события, поэтому дублей не бывает.
// Экран (разметка слайдера, открытие ссылки) — в app.js; здесь нет ни текстов, ни стилей.
// =====================================================================
(function (root, factory) {
    var api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.MiniAppAds = api;
})(typeof self !== 'undefined' ? self : this, function () {
    var MIN_RATIO = 0.5;
    var MIN_VISIBLE_MS = 1000;
    var TICK_MS = 200;
    var FLUSH_DELAY_MS = 2000;
    var RETRY_MS = [5000, 15000, 45000, 120000];
    var MAX_BATCH = 10;
    var REFRESH_AFTER_MS = 30 * 60 * 1000;

    function uuid(cryptoObj) {
        if (cryptoObj && typeof cryptoObj.randomUUID === 'function') return cryptoObj.randomUUID();
        var b = cryptoObj.getRandomValues(new Uint8Array(16));
        b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
        var h = Array.prototype.map.call(b, function (x) { return ('0' + x.toString(16)).slice(-2); }).join('');
        return [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20)].join('-');
    }

    // env: request(path, { method, body, keepalive }) → { ok, status, data }; language(), platform, isActive();
    // onLoaded() — список баннеров обновился, onSpent() — на сегодня показов больше нет и баннер ушёл с экрана
    function createAds(env) {
        var win = env.win, doc = win.document;
        var now = env.now || function () { return Date.now(); };
        var sessionId = uuid(win.crypto);
        var ads = [];
        var gapMs = 0, loadedAt = 0, loading = false;
        var observer = null, ticker = null;
        var nodes = new Map();      // узел → { id, ratio }
        var shows = new Map();      // кампания → { since, done, lastAt }: живёт дольше узлов, поэтому перерисовка показа не добавляет
        var queue = [], flushTimer = null;

        var supported = typeof win.IntersectionObserver === 'function' && typeof win.fetch === 'function' && !!win.crypto;
        function find(id) { return ads.find(function (a) { return a.campaign_id === id; }); }
        function showOf(id) {
            if (!shows.has(id)) shows.set(id, { since: null, done: false, lastAt: null });
            return shows.get(id);
        }

        async function load() {
            if (!supported || loading) return;
            loading = true;
            try {
                var res = await env.request('/api/app/ads?sid=' + sessionId, {});
                if (!res.ok || !res.data || !Array.isArray(res.data.ads)) return;
                gapMs = (Number(res.data.gap_seconds) || 0) * 1000;
                ads = res.data.ads;
                loadedAt = now();
                env.onLoaded();
            } catch (e) { /* рекламы не будет, приложению это не мешает */ }
            finally { loading = false; }
        }

        // Слайдер перерисован: следим за новыми узлами. Старого наблюдателя отключаем до удаления узлов — «ушёл с экрана» он не сообщит
        function observe(container) {
            if (observer) observer.disconnect();
            nodes.clear();
            if (!supported || !container) return;
            var found = container.querySelectorAll('[data-ad-campaign]');
            if (!found.length) return;
            observer = new win.IntersectionObserver(function (entries) {
                entries.forEach(function (entry) {
                    var info = nodes.get(entry.target);
                    if (info) info.ratio = entry.isIntersecting ? entry.intersectionRatio : 0;
                });
                tick();
            }, { threshold: [0, 0.25, MIN_RATIO, 0.75, 1] });
            Array.prototype.forEach.call(found, function (node) {
                nodes.set(node, { id: Number(node.getAttribute('data-ad-campaign')), ratio: null });
                observer.observe(node);
            });
        }

        // Баннер не закрыт читалкой, окном тарифов или другим слоем
        function uncovered(node) {
            var r = node.getBoundingClientRect();
            var x = (Math.max(r.left, 0) + Math.min(r.right, win.innerWidth)) / 2;
            var y = (Math.max(r.top, 0) + Math.min(r.bottom, win.innerHeight)) / 2;
            var top = doc.elementFromPoint(x, y);
            return !!top && node.contains(top);
        }
        function imageReady(node) {
            var img = node.querySelector('img');
            return !!img && img.complete && img.naturalWidth > 0;
        }

        function tick() {
            var watching = false, t = now();
            nodes.forEach(function (info, node) {
                if (info.ratio === null) return;                 // наблюдатель ещё не ответил
                var show = showOf(info.id), ad = find(info.id);
                if (info.ratio < MIN_RATIO) {
                    if (show.done && ad && ad.remaining <= 0) win.setTimeout(env.onSpent, 700);   // после анимации слайдера
                    show.since = null; show.done = false;
                    return;
                }
                watching = true;
                if (!env.isActive() || !imageReady(node) || !uncovered(node)) { show.since = null; return; }
                if (show.since === null) show.since = t;
                if (show.done || t - show.since < MIN_VISIBLE_MS) return;
                show.done = true;
                if (!ad || ad.remaining <= 0 || (show.lastAt !== null && t - show.lastAt < gapMs)) return;
                show.lastAt = t;
                ad.remaining -= 1;
                push(ad, 'banner_impression', { visible_ms: t - show.since, ratio: Math.round(info.ratio * 100) / 100, tab_active: true });
                schedule(FLUSH_DELAY_MS);
            });
            if (watching && !ticker) ticker = win.setInterval(tick, TICK_MS);
            if (!watching && ticker) { win.clearInterval(ticker); ticker = null; }
        }

        function push(ad, type, extra) {
            var event = { id: uuid(win.crypto), type: type, token: ad.token };
            for (var k in extra) event[k] = extra[k];
            queue.push({ event: event, at: now(), tries: 0 });
        }
        function schedule(ms) {
            if (flushTimer) return;
            flushTimer = win.setTimeout(function () { flushTimer = null; flush(); }, ms);
        }

        async function flush() {
            if (flushTimer) { win.clearTimeout(flushTimer); flushTimer = null; }
            var batch = queue.splice(0, MAX_BATCH);
            if (!batch.length) return;
            if (queue.length) schedule(0);
            var res;
            try {
                res = await env.request('/api/app/ads/events', {
                    method: 'POST', keepalive: true,      // запрос доживёт, даже если приложение закрывают
                    body: {
                        session_id: sessionId, language: env.language(), platform: env.platform, webdriver: win.navigator.webdriver === true,
                        events: batch.map(function (q) { return Object.assign({ age_ms: Math.max(0, now() - q.at) }, q.event); })
                    }
                });
            } catch (e) { res = { ok: false, status: 0 }; }
            if (res.ok) {
                ((res.data && res.data.results) || []).forEach(function (r) {
                    var ad = r.stop && find(r.campaign_id);
                    if (ad) ad.remaining = 0;
                });
                return;
            }
            if (res.status !== 0 && res.status !== 429 && res.status < 500) return;      // сервер отказал — повтор не поможет
            var again = batch.filter(function (q) { q.tries += 1; return q.tries <= RETRY_MS.length; });
            if (!again.length) return;
            queue = again.concat(queue);
            schedule(RETRY_MS[again[0].tries - 1]);
        }

        function click(id) {
            var ad = find(id);
            if (!ad) return null;
            push(ad, 'banner_click', {});
            flush();
            return ad.target_url;
        }

        doc.addEventListener('visibilitychange', function () {
            if (doc.visibilityState !== 'visible') { tick(); flush(); }
            else { tick(); if (loadedAt && now() - loadedAt > REFRESH_AFTER_MS) load(); }
        });
        win.addEventListener('pagehide', function () { flush(); });

        return {
            load: load, observe: observe, click: click, flush: flush,
            list: function () { return ads.filter(function (a) { return a.remaining > 0; }); },
            isSpent: function (id) { var ad = find(id); return !ad || ad.remaining <= 0; }
        };
    }

    return { createAds: createAds, uuid: uuid, MIN_RATIO: MIN_RATIO, MIN_VISIBLE_MS: MIN_VISIBLE_MS };
});
