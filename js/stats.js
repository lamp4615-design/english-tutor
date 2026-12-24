// 每天的紀錄、連續天數、熟練度、今日任務、練習日曆、鼓勵
// ---------- 每天的紀錄、連續天數、熟練度 ----------
// stats.days['2026-11-03'] = { n 練了幾句, ok 完全正確, err {錯誤類型: 次數}, car 開車聽秒數, pr／prn 發音總分／次數 }
// 連續天數不另外存，每次從 days 算，手機和電腦一定一致
const CAR_ACTIVE_SEC = 600;
const LEVELS = [['🌱', '新句子'], ['🌿', '學習中'], ['🌳', '熟悉'], ['⭐', '精熟']];
function dayKey(t) {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function keyTime(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d).getTime();
}
function addDays(key, n) {
  const [y, m, d] = key.split('-').map(Number);
  return dayKey(new Date(y, m - 1, d + n));
}
// 每週從星期一算起，補休以週為單位
function weekKey(key) {
  return addDays(key, -((new Date(keyTime(key)).getDay() + 6) % 7));
}
function dayStat(key, create) {
  const days = db.stats.days;
  if (!days[key] && create) days[key] = { n: 0, ok: 0, err: {}, car: 0 };
  return days[key] || { n: 0, ok: 0, err: {}, car: 0 };
}
const isActive = s => s.n > 0 || s.car >= CAR_ACTIVE_SEC;

// 從最早有紀錄的那天往後走：有練就 +1；沒練的那天，那週補休還在就用掉，否則歸零。今天還沒練不算斷
function streakInfo(today = dayKey(Date.now())) {
  const keys = Object.keys(db.stats.days).filter(k => isActive(db.stats.days[k])).sort();
  const res = { current: 0, best: 0, rest: {}, restLeft: 1 };
  if (!keys.length) return res;
  let run = 0;
  for (let k = keys[0]; k < today; k = addDays(k, 1)) {
    if (isActive(dayStat(k))) run++;
    else if (run && !res.rest[weekKey(k)]) res.rest[weekKey(k)] = k;
    else run = 0;
    res.best = Math.max(res.best, run);
  }
  if (isActive(dayStat(today))) run++;
  res.current = run;
  res.best = Math.max(res.best, run);
  res.restLeft = res.rest[weekKey(today)] ? 0 : 1;
  return res;
}
function level(it) {
  if (!it.attempts) return 0;
  return it.box >= 5 ? 3 : it.box >= 3 ? 2 : 1;
}
function levelCounts(items) {
  const c = [0, 0, 0, 0];
  items.forEach(it => c[level(it)]++);
  return c;
}
function levelBar(items) {
  const c = levelCounts(items), n = items.length || 1;
  return `<div class="lbar">${[1, 2, 3].map(l => `<i class="lv${l}" style="width:${c[l] / n * 100}%"></i>`).join('')}</div>`;
}
function logAnswer(r) {
  const s = dayStat(dayKey(Date.now()), true);
  s.n++;
  if (r.verdict === 'correct') s.ok++;
  list(r.errors).forEach(e => { const t = e.type || '其他'; s.err[t] = (s.err[t] || 0) + 1; });
  // 發音分數：pr＝總分、prn＝次數，給「進度」畫趨勢
  if (r.pronunciation) { s.pr = (s.pr || 0) + clampScore(r.pronunciation.score); s.prn = (s.prn || 0) + 1; }
  // 開口時間：rt＝總秒數、rtn＝次數，給「進度」畫反應速度的趨勢
  if (r.rt != null) { s.rt = Math.round(((s.rt || 0) + r.rt) * 10) / 10; s.rtn = (s.rtn || 0) + 1; }
  // 換句話說：vn＝練了幾句、vok＝說對幾句（套用句型的能力，給教練信用）
  if (r.mode === 'vary') { s.vn = (s.vn || 0) + 1; if (r.verdict === 'correct') s.vok = (s.vok || 0) + 1; }
  if (r.mode === 'chat') s.cn = (s.cn || 0) + 1;   // 情境對話說了幾句
}
function goal() { return +db.stats.goal || 10; }

// ---------- 常唸錯的音和字 ----------
// 每天 pe＝{問題類型: 次數}（每 10 句錄音錯幾次，給「進度」畫趨勢、挑專練）
// db.stats.pw＝常唸錯的字 { 字: { w 原本的寫法, n 唸錯幾次, ok 之後連續唸對幾次, at 最後唸錯, okAt 最後唸對, cat, kk, tip } }
// 唸錯過的字，之後在錄音裡說到、又沒被挑出來，就算唸對一次；連續唸對 PW_DONE 次算改善了（再唸錯會回到清單）
const PW_DONE = 3, PW_MAX = 150;
const wkey = w => String(w || '').toLowerCase().replace(/[’‘]/g, "'").replace(/^[^a-z']+|[^a-z']+$/g, '');
// p＝Gemini 的 pronunciation；heard＝Gemini 聽到的句子。回傳這次唸對的「以前唸錯過、還沒改善」的字
// day＝false：只記字，不記進每天的次數（情境對話只挑明顯唸錯的字、沒有發音分數，算進「每 10 句錄音」會不準）
function logPron(p, heard, now = Date.now(), day = true) {
  if (!p) return [];
  const s = dayStat(dayKey(now), true), pw = db.stats.pw || (db.stats.pw = {}), bad = new Set();
  list(p.items).forEach(x => {
    const k = wkey(x.word);
    if (!k) return;
    const cat = pronCat(x.cat);
    if (day) { s.pe = s.pe || {}; s.pe[cat] = (s.pe[cat] || 0) + 1; }
    if (bad.has(k)) return;
    bad.add(k);
    const e = pw[k] || (pw[k] = { w: k === 'i' ? 'I' : k, n: 0, ok: 0 });
    Object.assign(e, { n: e.n + 1, ok: 0, at: now, cat });
    if (x.kk) e.kk = String(x.kk);
    if (x.tip) e.tip = String(x.tip);
  });
  const fixed = [];
  new Set(String(heard || '').split(/\s+/).map(wkey)).forEach(k => {
    const e = pw[k];
    if (!e || bad.has(k)) return;
    if ((e.ok || 0) < PW_DONE) fixed.push(e.w || k);
    e.ok = (e.ok || 0) + 1;
    e.okAt = now;
  });
  trimPw(pw);
  return fixed;
}
// 清單太長時，先丟掉改善很久的字，再丟最久沒唸錯的
function trimPw(pw) {
  const ks = Object.keys(pw);
  if (ks.length <= PW_MAX) return;
  const done = k => (pw[k].ok || 0) >= PW_DONE ? 0 : 1, last = k => Math.max(pw[k].at || 0, pw[k].okAt || 0);
  ks.sort((a, b) => done(a) - done(b) || last(a) - last(b))
    .slice(0, ks.length - PW_MAX).forEach(k => delete pw[k]);
}
const pwActive = () => Object.values(db.stats.pw || {}).filter(e => (e.ok || 0) < PW_DONE).sort((a, b) => b.n - a.n || (b.at || 0) - (a.at || 0));
const pwDone = () => Object.values(db.stats.pw || {}).filter(e => (e.ok || 0) >= PW_DONE);
const pwGet = w => (db.stats.pw || {})[wkey(w)];
// 最近 days 天，各種發音問題的次數（不含「其他」，太籠統沒辦法專練）
function pronWeak(days = 14) {
  const t = {}, today = dayKey(Date.now());
  for (let i = 0; i < days; i++) Object.entries(dayStat(addDays(today, -i)).pe || {}).forEach(([k, c]) => { if (k !== '其他') t[k] = (t[k] || 0) + c; });
  return Object.entries(t).sort((a, b) => b[1] - a[1]);
}

// ---------- 今日任務 ----------
// 待複習太多（超過目標兩倍）時，今天只排目標的量，其他的平均分到之後幾天，不讓人一打開就有壓力
// 🎯 本週重點（js/week.js）的句子排最前面：到期的、還沒練過的都先出，練完才輪到其他的（暫停的課裡的也算，是自己挑的）
function todayPlan() {
  const now = Date.now(), week = weekItems(), inWeek = new Set(week.map(it => it.id));
  const items = allItems('all').filter(it => !inWeek.has(it.id));
  const dueOf = a => a.filter(it => it.attempts > 0 && it.due <= now).sort((x, y) => x.due - y.due);
  const weekDue = dueOf(week), restDue = dueOf(items), due = weekDue.concat(restDue);
  // 新句子：「我的句子」（自己想說的話）排在課文前面
  const mine = new Set(((mineLesson() || {}).items || []).map(it => it.id));
  const weekFresh = week.filter(it => it.attempts === 0);
  const restFresh = items.filter(it => it.attempts === 0).sort((a, b) => mine.has(b.id) - mine.has(a.id));
  const done = dayStat(dayKey(now)).n;
  const left = Math.max(goal() - done, 0);
  const size = left || 5;
  // 🚗 這一天內車上聽過、聽完還沒說過的，在本週重點和其他句子裡都排前面：趁還記得，聽的和說的是同一批
  const heard = it => it.heardAt > now - DAY && it.heardAt > (it.lastAt || 0);
  const rank = it => (inWeek.has(it.id) ? 0 : 2) + (heard(it) ? 0 : 1);
  const queue = weekDue.concat(weekFresh, restDue, restFresh).sort((a, b) => rank(a) - rank(b)).slice(0, size);
  const stay = new Set(week.concat(queue));   // 本週的、今天要練的不往後排
  return { due, fresh: weekFresh.concat(restFresh), done, left, queue, nw: queue.filter(it => inWeek.has(it.id)).length, nh: queue.filter(heard).length,
    overflow: due.length > goal() * 2 ? due.slice(goal()).filter(it => !stay.has(it)) : [] };
}
function lastActiveBefore(today) {
  const keys = Object.keys(db.stats.days).filter(k => k < today && isActive(db.stats.days[k])).sort();
  return keys[keys.length - 1];
}
function renderToday() {
  const has = db.lessons.some(l => l.items.length);
  $('#today').classList.toggle('hidden', !has);
  $('#calCard').classList.toggle('hidden', !has);
  if (!has) return;
  const p = todayPlan(), g = goal(), st = streakInfo();
  const pct = Math.min(p.done / g, 1), C = 2 * Math.PI * 34;
  $('#ringFg').setAttribute('stroke-dasharray', C.toFixed(1));
  $('#ringFg').setAttribute('stroke-dashoffset', (C * (1 - pct)).toFixed(1));
  $('#ringFg').closest('svg').classList.toggle('done', pct >= 1);
  $('#todayN').textContent = p.left ? `今天 ${p.done} / ${g} 句` : '今天的目標完成了 🎉';
  const nr = p.queue.filter(it => it.attempts > 0).length, nf = p.queue.length - nr;
  const mine = new Set(((mineLesson() || {}).items || []).map(it => it.id)), nm = p.queue.filter(it => mine.has(it.id)).length;
  $('#todayPlan').textContent = !p.queue.length ? '所有句子都練過了，可以到「課文」加新的，或用「🙋 我想說…」收自己想說的話'
    : (p.left ? '接下來：' : '想多練的話：') + [nr && `複習 ${nr} 句`, nf && `新句子 ${nf} 句`].filter(Boolean).join('＋') +
      (p.nw || p.nh || nm ? `（其中 ${[p.nw && `🎯 本週重點 ${p.nw} 句`, p.nh && `🚗 車上聽過的 ${p.nh} 句`, nm && `📝 我的句子 ${nm} 句`].filter(Boolean).join('、')}）` : '') + `，約 ${Math.max(1, Math.round(p.queue.length * 0.7))} 分鐘`;
  $('#streak').innerHTML = `<b>🔥 ${st.current}</b>連續天數${st.restLeft ? '' : '<br>本週補休已用'}`;
  $('#todayBtn').textContent = p.left ? '開始今天的練習' : '再多練 5 句';
  $('#todayBtn').disabled = !p.queue.length;
  const today = dayKey(Date.now()), last = lastActiveBefore(today);
  const away = last ? Math.round((keyTime(today) - keyTime(last)) / DAY) : 0;
  const msgs = [];
  if (away >= 3 && !p.done) msgs.push(`歡迎回來！隔了 ${away - 1} 天沒關係，今天練一點點就好。`);
  if (p.overflow.length) msgs.push(`待複習有 ${p.due.length} 句，今天先練 ${g} 句，其他的會平均排到接下來幾天，不用一次補完。`);
  $('#welcome').innerHTML = msgs.map(esc).join('<br>');
  $('#welcome').classList.toggle('hidden', !msgs.length);
  const c = levelCounts(everyItem());
  $('#levels').innerHTML = LEVELS.map(([icon, name], i) => `<span>${icon} ${name} ${c[i]}</span>`).join('');
  renderCalendar(st);
  renderFocus();
  ensureLetter();
}
$('#todayBtn').onclick = () => {
  const p = todayPlan();
  if (!p.queue.length) return;
  // 多出來的待複習分散到之後幾天，每天最多一個目標的量
  if (p.overflow.length) {
    const today = dayKey(Date.now());
    p.overflow.forEach((it, i) => { it.due = keyTime(addDays(today, 1 + Math.floor(i / goal()))); });
    save();
  }
  startSession(p.queue, todayType());
};

// 最近 12 週，一欄一週（星期一在最上面）
function renderCalendar(st) {
  const today = dayKey(Date.now()), start = addDays(weekKey(today), -7 * 11);
  const rest = new Set(Object.values(st.rest));
  let html = '', total = 0;
  for (let k = start, i = 0; i < 84; k = addDays(k, 1), i++) {
    const s = dayStat(k), n = s.n, on = isActive(s);
    if (on) total++;
    const c = n >= 20 ? 4 : n >= 10 ? 3 : n >= 5 ? 2 : on ? 1 : 0;
    const cls = k > today ? 'future' : rest.has(k) ? 'rest' : 'c' + c;
    const what = [n && `${n} 句`, s.car >= 60 && `開車聽 ${Math.round(s.car / 60)} 分`].filter(Boolean).join('、') || (rest.has(k) ? '補休' : '沒練');
    html += `<i class="${cls}${k === today ? ' today' : ''}" title="${+k.slice(5, 7)}/${+k.slice(8)}：${what}"></i>`;
  }
  $('#cal').innerHTML = html;
  $('#calNote').textContent = `近 12 週練了 ${total} 天・最長連續 ${st.best} 天`;
}

// 練習結束時，找出值得鼓勵的地方（只跟自己比）
function snapshot() {
  const days = db.stats.days, today = dayKey(Date.now());
  return {
    n: dayStat(today).n,
    streak: streakInfo().current,
    best: Math.max(0, ...Object.keys(days).filter(k => k !== today).map(k => days[k].n || 0))
  };
}
function cheers(sess) {
  const res = sess.results, out = [], b = sess.before;
  const today = dayKey(Date.now()), st = streakInfo(), s = dayStat(today);
  if (b.n < goal() && s.n >= goal()) out.push(`🎯 今天的目標 ${goal()} 句達成了！`);
  if (st.current > b.streak) out.push(st.current > 1 ? `🔥 連續第 ${st.current} 天，繼續保持！` : '🔥 今天開始新的連續紀錄！');
  if (st.current > b.streak && st.current === st.best && st.current > 2) out.push('🏆 這是你最長的連續紀錄！');
  const ups = res.filter(x => level(x.item) > x.prevLevel);
  const top = ups.filter(x => level(x.item) >= 2).length;
  if (ups.length) out.push(`🌳 ${ups.length} 句升級了${top ? `，其中 ${top} 句已經熟悉或精熟` : ''}`);
  if (b.best > 0 && s.n > b.best && b.n <= b.best) out.push(`📈 今天練了 ${s.n} 句，是你練最多的一天！`);
  // 過去 7 天最常錯的類型，這次一次都沒錯
  const past = {};
  for (let i = 1; i <= 7; i++) Object.entries(dayStat(addDays(today, -i)).err || {}).forEach(([t, c]) => past[t] = (past[t] || 0) + c);
  const worst = Object.entries(past).sort((x, y) => y[1] - x[1])[0];
  if (worst && worst[1] >= 3 && res.length >= 3 && !res.some(x => list(x.r.errors).some(e => (e.type || '其他') === worst[0])))
    out.push(`👏 這週最常錯的「${worst[0]}」（${worst[1]} 次），這次一次都沒錯！`);
  // 開口變快了：跟過去 7 天的平均比（只跟自己比，至少要有幾次紀錄才比）
  const timed = res.filter(x => x.r && x.r.rt != null);
  if (timed.length >= 3) {
    let ps = 0, pn = 0;
    for (let i = 1; i <= 7; i++) { const d = dayStat(addDays(today, -i)); ps += d.rt || 0; pn += d.rtn || 0; }
    const avg = timed.reduce((x, y) => x + y.r.rt, 0) / timed.length;
    if (pn >= 5 && avg <= ps / pn - 0.3) out.push(`⚡ 這次平均 ${avg.toFixed(1)} 秒就開口，比最近一週快了 ${(ps / pn - avg).toFixed(1)} 秒！`);
  }
  // 以前唸錯過的字，這次說到又唸對了
  const fixedW = [...new Set(res.flatMap(x => (x.r && x.r.fixed) || []))];
  if (fixedW.length) out.push(`🗣️ 以前唸錯過的 ${fixedW.slice(0, 4).join('、')}${fixedW.length > 4 ? ` 等 ${fixedW.length} 個字` : ''}，這次唸對了！`);
  if (!out.length) out.push(`💪 完成 ${res.length} 句，每一句都在累積。`);
  return out;
}
