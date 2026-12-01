// 進度：這週和上週、發音趨勢、錯誤類型變化、弱點專練、每週教練信

// ---------- 每週加總 ----------
function weekSum(wk) {
  const out = { n: 0, ok: 0, err: {}, pe: {}, pr: 0, prn: 0, active: 0, car: 0, rt: 0, rtn: 0, cn: 0, vn: 0, vok: 0 };
  for (let i = 0; i < 7; i++) {
    const s = dayStat(addDays(wk, i));
    out.n += s.n; out.ok += s.ok; out.pr += s.pr || 0; out.prn += s.prn || 0; out.car += s.car || 0;
    out.rt += s.rt || 0; out.rtn += s.rtn || 0; out.cn += s.cn || 0; out.vn += s.vn || 0; out.vok += s.vok || 0;
    if (isActive(s)) out.active++;
    Object.entries(s.err || {}).forEach(([t, c]) => out.err[t] = (out.err[t] || 0) + c);
    Object.entries(s.pe || {}).forEach(([t, c]) => out.pe[t] = (out.pe[t] || 0) + c);
  }
  return out;
}
const thisWeek = () => weekKey(dayKey(Date.now()));
const md = k => `${+k.slice(5, 7)}/${+k.slice(8)}`;
// 太籠統、沒辦法專練的類型不列
const VAGUE = ['其他', '意思錯誤', '漏字'];

function renderProgress() {
  renderTiles();
  renderRtChart();
  renderPronChart();
  renderPronWeak();
  renderErrTrend();
  renderDrills();
  renderLetterList();
}

// ---------- 這週和上週 ----------
// 少練不用紅色：退步只用灰色，不讓人有罪惡感
function renderTiles() {
  const wk = thisWeek(), a = weekSum(wk), b = weekSum(addDays(wk, -7));
  const rate = s => s.n ? Math.round(s.ok / s.n * 100) : null;
  const delta = (x, y, unit = '') => {
    if (x == null || y == null) return '<span class="delta flat">　</span>';
    const d = x - y;
    return d > 0 ? `<span class="delta up">比上週 +${d}${unit}</span>` : d < 0 ? `<span class="delta flat">比上週 ${d}${unit}</span>` : '<span class="delta flat">和上週一樣</span>';
  };
  const tile = (lab, val, dl) => `<div class="tile"><div class="lab">${lab}</div><div class="val">${val}</div>${dl}</div>`;
  // 開口時間越短越好：快了用綠色，慢了只用灰色
  const rtAvg = s => s.rtn ? Math.round(s.rt / s.rtn * 10) / 10 : null;
  const ra = rtAvg(a), rb = rtAvg(b);
  const rtDelta = ra == null || rb == null ? '<span class="delta flat">　</span>'
    : ra < rb ? `<span class="delta up">比上週快 ${(rb - ra).toFixed(1)} 秒</span>`
    : ra > rb ? `<span class="delta flat">比上週慢 ${(ra - rb).toFixed(1)} 秒</span>` : '<span class="delta flat">和上週一樣</span>';
  $('#weekTiles').innerHTML =
    tile('練習句數', a.n, delta(a.n, b.n)) +
    tile('完全正確', rate(a) == null ? '—' : rate(a) + '%', delta(rate(a), rate(b), ' 點')) +
    tile('平均開口', ra == null ? '—' : `${ra.toFixed(1)}<span class="muted" style="font-size:15px"> 秒</span>`, rtDelta) +
    tile('有練的天數', `${a.active}<span class="muted" style="font-size:15px"> / 7</span>`, delta(a.active, b.active, ' 天'));
}

// ---------- 趨勢折線圖（單一系列，不用圖例） ----------
// pts＝[{ k 日期, v 值, n 次數 }]；lo～hi＝縱軸範圍；mark＝畫一條虛線（例如開口目標）
function lineChart(pts, { lo, hi, step, unit, label, col, countCol, mark, markLabel }) {
  const first = pts[0], last = pts[pts.length - 1];
  const W = 340, H = 150, L = 26, R = 40, T = 10, B = 22;
  const t0 = keyTime(first.k), t1 = keyTime(last.k);
  const x = k => L + (keyTime(k) - t0) / (t1 - t0) * (W - L - R);
  const y = v => T + (hi - v) / (hi - lo) * (H - T - B);
  let svg = '';
  for (let v = lo; v <= hi + 1e-9; v += step) svg += `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text class="axis" x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${v}</text>`;
  if (mark != null && mark > lo && mark <= hi) svg += `<line class="mark" x1="${L}" x2="${W - R}" y1="${y(mark)}" y2="${y(mark)}"/><text class="axis" x="${W - R + 4}" y="${y(mark) + 4}">${markLabel}</text>`;
  svg += `<text class="axis" x="${L}" y="${H - 4}">${md(first.k)}</text><text class="axis" x="${W - R}" y="${H - 4}" text-anchor="end">${md(last.k)}</text>`;
  svg += `<path class="ln" d="${pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.k).toFixed(1)},${y(p.v).toFixed(1)}`).join('')}"/>`;
  // 每個點：看不見的大範圍（好按）＋實際的點；滑過或聚焦時顯示日期和數值
  svg += pts.map(p => `<circle class="hit" cx="${x(p.k)}" cy="${y(p.v)}" r="12" tabindex="0"><title>${md(p.k)}：平均 ${p.v.toFixed(1)}${unit}（${p.n} 句）</title></circle><circle class="dot" cx="${x(p.k)}" cy="${y(p.v)}" r="4"/>`).join('');
  svg += `<text class="endlab" x="${x(last.k) + 8}" y="${y(last.v) + 4}">${last.v.toFixed(1)}</text>`;
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${label}，從 ${first.v.toFixed(1)} 到 ${last.v.toFixed(1)}">${svg}</svg>` +
    `<details class="tview"><summary>看數字</summary><table><tr><th>日期</th><th>${col}</th><th>${countCol}</th></tr>${pts.map(p => `<tr><td>${md(p.k)}</td><td>${p.v.toFixed(1)}</td><td>${p.n}</td></tr>`).join('')}</table></details>`;
}
// 最近 30 天每天的平均：sum／cnt 是 days 裡的欄位名稱
function dailyAvg(sum, cnt) {
  const today = dayKey(Date.now()), pts = [];
  for (let i = 29; i >= 0; i--) {
    const k = addDays(today, -i), s = dayStat(k);
    if (s[cnt]) pts.push({ k, v: s[sum] / s[cnt], n: s[cnt] });
  }
  return pts;
}
function renderPronChart() {
  const pts = dailyAvg('pr', 'prn');
  if (pts.length < 2) {
    $('#pronNote').textContent = '有 2 天以上用說的練習（看中文說英文、情境反應、跟讀），這裡就會畫出最近 30 天的發音分數。';
    $('#pronChart').innerHTML = '';
    return;
  }
  const first = pts[0], last = pts[pts.length - 1];
  $('#pronNote').textContent = `最近 30 天有錄音的日子，每天的平均分數（1～5 分）。${md(first.k)} 是 ${first.v.toFixed(1)} 分，${md(last.k)} 是 ${last.v.toFixed(1)} 分。`;
  $('#pronChart').innerHTML = lineChart(pts, { lo: 1, hi: 5, step: 1, unit: ' 分', label: '最近 30 天發音分數', col: '平均分數', countCol: '錄了幾句' });
}
// 開口時間：看到題目（情境題是對方說完）到開口幾秒，越低越快
function renderRtChart() {
  const pts = dailyAvg('rt', 'rtn');
  if (pts.length < 2) {
    $('#rtNote').textContent = '用說的練「看中文說英文」或「情境反應」2 天以上，這裡就會畫出你每天平均幾秒開口，看反應有沒有越來越快。';
    $('#rtChart').innerHTML = '';
    return;
  }
  const first = pts[0], last = pts[pts.length - 1], t = rtTarget();
  const hi = Math.max(4, Math.ceil(Math.max(...pts.map(p => p.v), t || 0)));
  $('#rtNote').textContent = `最近 30 天每天的平均開口時間，越低代表越快開口。${md(first.k)} 是 ${first.v.toFixed(1)} 秒，${md(last.k)} 是 ${last.v.toFixed(1)} 秒。` + (t ? `虛線是目標 ${t} 秒。` : '');
  $('#rtChart').innerHTML = lineChart(pts, { lo: 0, hi, step: hi <= 6 ? 1 : 2, unit: ' 秒', label: '最近 30 天平均開口時間', col: '平均開口（秒）', countCol: '說了幾句', mark: t || null, markLabel: '目標' });
}

// ---------- 錯誤類型的變化：每種一排小長條（最近 6 週，這週用主色） ----------
// field＝每週加總裡的類型欄位（err 文法、pe 發音），per＝分母（n 練習句數、prn 錄音句數），skip＝太籠統不列的類型
function errRates(field = 'err', per = 'n', skip = VAGUE) {
  const wk = thisWeek(), weeks = [];
  for (let i = 5; i >= 0; i--) { const k = addDays(wk, -7 * i); weeks.push({ k, s: weekSum(k) }); }
  const total = {};
  weeks.forEach(w => Object.entries(w.s[field]).forEach(([t, c]) => total[t] = (total[t] || 0) + c));
  const types = Object.keys(total).filter(t => !skip.includes(t)).sort((a, b) => total[b] - total[a]).slice(0, 5);
  return { weeks, types: types.map(t => ({ t, r: weeks.map(w => w.s[per] ? (w.s[field][t] || 0) / w.s[per] * 10 : null) })) };
}
function colPath(x, y, w, h, r) {
  if (h <= 0) return '';
  r = Math.min(r, h, w / 2);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}
function renderErrTrend() {
  const { weeks, types } = errRates();
  $('#errTrend').innerHTML = types.length ? trendHtml(weeks, types) : '<p class="muted">練習幾天後，這裡會顯示你常錯的類型有沒有越來越少。</p>';
}
function trendHtml(weeks, types) {
  const max = Math.max(...types.flatMap(x => x.r.filter(v => v != null)), 0.1);
  const f = v => v == null ? '—' : v.toFixed(1);
  return types.map(({ t, r }) => {
    const now = r[5], prev = r[4];
    let note = `這週 ${f(now)}`;
    if (now != null && prev != null) note += now < prev ? `，上週 ${f(prev)} <span class="up">↓ 變少了</span>` : now > prev ? `，上週 ${f(prev)} <span class="flat">↑</span>` : `，和上週一樣`;
    const cols = r.map((v, i) => v == null ? '' : `<path class="col${i === 5 ? ' now' : ''}" d="${colPath(i * 16, 40 - v / max * 38, 12, v / max * 38, 4)}"><title>${md(weeks[i].k)} 那週：每 10 句 ${f(v)} 次</title></path>`).join('');
    return `<div class="etrend"><span class="t">${esc(t)}</span><svg class="chart" viewBox="0 0 94 40" role="img" aria-label="${esc(t)}最近 6 週">${cols}</svg><span class="v">${note}</span></div>`;
  }).join('') +
    `<details class="tview"><summary>看數字</summary><div class="overflow"><table><tr><th>類型</th>${weeks.map(w => `<th>${md(w.k)}週</th>`).join('')}</tr>` +
    types.map(({ t, r }) => `<tr><td>${esc(t)}</td>${r.map(v => `<td>${f(v)}</td>`).join('')}</tr>`).join('') + '</table></div></details>';
}

// ---------- 🎯 弱點專練 ----------
const DRILL_PROMPT = `你是英文家教，學生是台灣的成人學習者。學生最近常犯某一類錯誤，請出 5 句新的練習句，讓他用「看中文、說英文」練這個規則。
規則：
- 每一句都一定要用到這個規則，而且是學生容易錯的用法。
- 句子要是日常生活會說的話，6～14 個英文字，難度和用字接近學生的課文（下面會附上課文句子），但不要跟課文一樣。
- zh：自然的繁體中文。
- rule：一兩句繁體中文，說明這個規則，台灣學生好記的說法，可以附一個簡短例子。
只輸出 JSON：{"rule":"","items":[{"en":"","zh":""}]}`;

// 發音專練：針對一種常唸錯的音，出 5 句短句，用跟讀練（聽標準發音 → 跟著唸 → 逐字回饋）
const PRON_DRILL_PROMPT = `你是英文發音教練，學生是台灣的成人學習者。學生最近常唸錯某一種音，請出 5 句新的短句讓他跟讀練習這個音。
規則：
- 每一句都要有 2 個以上含這個音的字，而且是日常生活會說的話，5～10 個英文字。
- 下面如果附了學生唸錯過的字，盡量用進句子裡（至少 3 句用到）。
- zh：自然的繁體中文。
- rule：一兩句繁體中文，說明這個音怎麼發（嘴型、舌位），台灣學生好懂的說法。
只輸出 JSON：{"rule":"","items":[{"en":"","zh":""}]}`;

function weakList() {
  const t = {}, today = dayKey(Date.now());
  for (let i = 0; i < 14; i++) Object.entries(dayStat(addDays(today, -i)).err || {}).forEach(([k, c]) => t[k] = (t[k] || 0) + c);
  return Object.entries(t).filter(([k]) => !VAGUE.includes(k)).sort((a, b) => b[1] - a[1]).slice(0, 4);
}
function renderDrills() {
  const w = weakList(), p = pronWeak().slice(0, 3);
  const row = (label, note, attr, key, btn) => `<div class="drill"><span class="t"><b>${esc(label)}</b> <span class="muted">${note}</span></span><button class="btn small primary" ${attr}="${esc(key)}">${btn}</button></div>`;
  $('#drillList').innerHTML = w.length || p.length
    ? w.map(([t, c]) => row(t, `最近兩週錯 ${c} 次`, 'data-drill', t, '說 5 句')).join('') +
      p.map(([t, c]) => row(`🗣️ ${t} 的音`, `最近兩週唸錯 ${c} 次`, 'data-pdrill', t, '跟讀 5 句')).join('')
    : '<p class="muted">最近兩週還沒有明顯的弱點。多練幾天，這裡會列出最常錯的類型和最常唸錯的音。</p>';
}
$('#drillList').addEventListener('click', e => {
  const b = e.target.closest('[data-drill], [data-pdrill]'); if (!b) return;
  startDrill(b.dataset.drill ? 'grammar' : 'pron', b.dataset.drill || b.dataset.pdrill, b);
});
// kind：grammar＝文法類型，看中文說英文；pron＝發音類型，跟讀。btn＝按下去的按鈕（顯示「出題中」）
// 出的題存成一課，之後跟其他句子一樣進複習排程
async function startDrill(kind, type, btn) {
  document.querySelectorAll('[data-drill], [data-pdrill], [data-focus]').forEach(x => x.disabled = true);
  if (btn) btn.textContent = 'Gemini 出題中…';
  unlockVoice();
  wakeAudio();
  try {
    let r;
    if (kind === 'pron') {
      const words = pwActive().filter(e => e.cat === type).slice(0, 8).map(e => e.w);
      r = await gemini(PRON_DRILL_PROMPT, `要練的音：${type}（${PRON_CATS[type] || ''}）\n學生唸錯過的字：${words.join(', ') || '（沒有）'}`);
    } else {
      const sample = shuffle(allItems('all')).slice(0, 15).map(it => it.en).join('\n');
      r = await gemini(DRILL_PROMPT, `要練的錯誤類型：${type}\n學生課文裡的句子（參考難度和用字）：\n${sample}`);
    }
    const items = list(r.items).filter(x => x.en && x.zh).map(x => newItem(String(x.en).trim(), String(x.zh).trim()));
    if (!items.length) throw new Error('Gemini 沒有出題，請再按一次');
    const rule = String(r.rule || '').trim() || (kind === 'pron' ? PRON_CATS[type] || '' : '');
    // 同一種專練放在同一課（課文清單的「🎯 專練」區），不會練一次就多一課
    const key = kind === 'pron' ? 'pron:' + type : type, same = db.lessons.find(l => l.drill === key);
    if (same) { same.items.push(...items); same.note = rule; }
    else db.lessons.push({ id: uid(), title: kind === 'pron' ? `🗣️ 發音專練：${type}` : `🎯 弱點專練：${type}`, created: Date.now(), drill: key, note: rule, items });
    save();
    showTab('practice');
    startSession(items, kind === 'pron' ? 'shadow' : 'speak', rule ? `📌 ${type}：${rule}` : '');
  } catch (err) {
    toast(err.message);
  } finally {
    renderDrills();
    renderFocus();
  }
}

// ---------- 🗣️ 常唸錯的音和字 ----------
function renderPronWeak() {
  const { weeks, types } = errRates('pe', 'prn', ['其他']);
  const act = pwActive(), done = pwDone();
  const words = act.slice(0, 10).map(e => `<div class="word">
      <div><b class="w">${esc(e.w)}</b>${e.kk ? `<span class="kk">${esc(e.kk)}</span>` : ''} ${sayBtns(e.w, true)}
        ${e.cat && e.cat !== '其他' ? `<span class="ptag">${esc(e.cat)}</span>` : ''}<span class="muted">唸錯 ${e.n} 次${e.ok ? `・之後唸對 ${e.ok} 次` : ''}</span></div>
      ${e.tip ? `<div class="muted">👉 ${esc(e.tip)}</div>` : ''}</div>`).join('');
  $('#pronWeak').innerHTML =
    (types.length ? `<p class="muted">每 10 句錄音唸錯幾次，最近 6 週；藍色是這週。</p>${trendHtml(weeks, types)}` : '') +
    (act.length ? `<h3 class="sub">常唸錯的字</h3>${words}` : '') +
    (done.length ? `<p class="good">🎓 已經改善 ${done.length} 個字（之後連續唸對 ${PW_DONE} 次）：${done.slice(0, 12).map(e => esc(e.w)).join('、')}${done.length > 12 ? '…' : ''}</p>` : '') +
    (!types.length && !act.length ? '<p class="muted">用說的練習幾次之後，這裡會列出你最常唸錯的音和字，唸對了也會記下來。</p>' : '');
}
$('#pronWeak').addEventListener('click', e => { const b = e.target.closest('[data-say]'); if (b) playVoice(b, b.dataset.say, !!b.dataset.slow); });

// ---------- 📬 每週教練信 ----------
// 每週第一次打開 App 時，根據上週的紀錄寫一封；上週完全沒練就不寫（不催人）
const LETTER_PROMPT = `你是學生的英文家教，學生是台灣的成人，下班後自己練英文。每週一你會根據他上週的練習紀錄寫一封短信給他。
規則：
- 3～5 句繁體中文，像真人家教寫的私人短信，溫暖、具體，不要列點、不要說教。
- 先具體肯定他做到的事，要引用數字（例如練了幾天、哪種錯誤變少、哪個音唸錯變少、哪些字改善了、發音分數進步、開口變快幾秒）。只跟他自己以前比。
- 再給「這週一個重點」，要小、做得到，跟他最常錯的類型、最常唸錯的音或開口速度有關。
- 上週練得少也不要責備，只說一個很小的目標。
- 最後一句簡短的鼓勵。
- action：從資料裡「可以選的行動」挑一個最能練到這週重點的，照抄它的 id。
只輸出 JSON：{"letter":"","focus":"這週重點（一句話）","action":""}`;

// 這週重點可以直接按的行動：文法專練、發音專練、情境對話、我想說、每天的練習
function focusActions() {
  return [
    ...weakList().slice(0, 2).map(([t]) => ({ id: 'drill:' + t, 說明: `說 5 句練「${t}」` })),
    ...pronWeak().slice(0, 2).map(([t]) => ({ id: 'pron:' + t, 說明: `跟讀 5 句練 ${t} 的音` })),
    { id: 'chat', 說明: '情境對話，練臨場反應' },
    { id: 'want', 說明: '用「我想說…」把生活中說不出來的話收進來練' },
    { id: 'today', 說明: '每天的練習（複習＋新句子）' }
  ];
}
const FOCUS_BTN = { drill: '說 5 句', pron: '跟讀 5 句', chat: '💬 對話', want: '🙋 我想說' };
const focusKind = a => String(a || '').split(':')[0];
function runFocus(a, btn) {
  const kind = focusKind(a), key = String(a || '').slice(kind.length + 1);
  if (kind === 'drill' || kind === 'pron') startDrill(kind === 'pron' ? 'pron' : 'grammar', key, btn);
  else if (kind === 'chat') $('#chatBtn').click();
  else if (kind === 'want') { $('#wantCard').scrollIntoView({ behavior: 'smooth', block: 'center' }); $('#wantMic').focus(); }
  else $('#todayBtn').click();
}
// 首頁今日任務卡上的「這週重點」：教練信看完也一直留著，一鍵照著練
function renderFocus() {
  const l = (db.stats.letters || {})[thisWeek()];
  const show = !!(l && l.focus);
  $('#focus').classList.toggle('hidden', !show);
  if (!show) return;
  const label = FOCUS_BTN[focusKind(l.action)];
  $('#focus').innerHTML = `<span class="t">🎯 這週重點：${esc(l.focus)}</span>` + (label ? `<button class="btn small primary" data-focus>${label}</button>` : '');
}
document.addEventListener('click', e => {
  const b = e.target.closest('[data-focus]');
  if (!b || b.disabled) return;
  const l = (db.stats.letters || {})[thisWeek()];
  if (!l) return;
  if (b.id === 'letterGo' && !l.read) { l.read = true; save(); renderLetter(); }
  runFocus(l.action, b.id === 'letterGo' ? null : b);
});

function letterData() {
  const wk = thisWeek(), a = weekSum(addDays(wk, -7)), b = weekSum(addDays(wk, -14)), st = streakInfo();
  const top = (m, skip = VAGUE) => Object.entries(m).filter(([k]) => !skip.includes(k)).sort((x, y) => y[1] - x[1]).slice(0, 3);
  const c = levelCounts(everyItem());
  const t0 = keyTime(addDays(wk, -7)), t1 = keyTime(wk);
  const mine = ((mineLesson() || {}).items || []).filter(it => it.added >= t0 && it.added < t1);
  return {
    上週其他: { 情境對話說了幾句: a.cn, 換句話說: { 練了: a.vn, 說對: a.vok }, 收進我的句子: mine.map(it => it.en).slice(0, 5), 收進我的句子幾句: mine.length },
    可以選的行動: focusActions(),
    上週: { 有練天數: a.active, 練習句數: a.n, 完全正確: a.ok, 常錯類型: top(a.err), 發音平均: a.prn ? +(a.pr / a.prn).toFixed(1) : null,
      常唸錯的音: top(a.pe, ['其他']), 錄音句數: a.prn, 平均開口秒數: a.rtn ? +(a.rt / a.rtn).toFixed(1) : null, 開車聽分鐘: Math.round(a.car / 60),
      改善的字: pwDone().filter(e => e.okAt >= t0 && e.okAt < t1).map(e => e.w) },
    上上週: { 有練天數: b.active, 練習句數: b.n, 完全正確: b.ok, 常錯類型: top(b.err), 發音平均: b.prn ? +(b.pr / b.prn).toFixed(1) : null,
      常唸錯的音: top(b.pe, ['其他']), 錄音句數: b.prn, 平均開口秒數: b.rtn ? +(b.rt / b.rtn).toFixed(1) : null },
    目前常唸錯的字: pwActive().slice(0, 5).map(e => e.w),
    學生的目標: '主要用說的練習，想練到看到情境就能馬上用英文開口（臨場反應）',
    連續天數: st.current, 最長連續: st.best, 每日目標: goal(),
    熟練度: { 新句子: c[0], 學習中: c[1], 熟悉: c[2], 精熟: c[3] }
  };
}
let letterBusy = false;
async function ensureLetter() {
  if (letterBusy || !loaded || !hasKey) return;
  const wk = thisWeek(), letters = db.stats.letters || (db.stats.letters = {});
  if (letters[wk] || !weekSum(addDays(wk, -7)).active) return;
  letterBusy = true;
  try {
    const data = letterData(), ids = data.可以選的行動.map(x => x.id);
    const r = await gemini(LETTER_PROMPT, JSON.stringify(data));
    if (r.letter && !letters[wk]) {
      // 行動要是清單裡的；Gemini 亂寫的就改成每天的練習
      const action = ids.includes(String(r.action || '')) ? String(r.action) : 'today';
      letters[wk] = { text: String(r.letter).trim(), focus: String(r.focus || '').trim(), action, at: Date.now(), read: false };
      save();
      renderLetter();
      renderFocus();
    }
  } catch (e) {
    // 寫信失敗不打擾，下次打開再試
  } finally {
    letterBusy = false;
  }
}
const letterHtml = l => `<p style="margin:4px 0">${esc(l.text)}</p>${l.focus ? `<p class="good" style="margin:6px 0 0">🎯 這週重點：${esc(l.focus)}</p>` : ''}`;
function renderLetter() {
  const l = (db.stats.letters || {})[thisWeek()];
  $('#letterCard').classList.toggle('hidden', !l || l.read || !!session);
  if (l) $('#letterText').innerHTML = letterHtml(l);
  $('#letterGo').classList.toggle('hidden', !(l && l.focus && FOCUS_BTN[focusKind(l.action)]));
  $('#letterGo').disabled = false;
}
$('#letterDone').onclick = () => {
  const l = (db.stats.letters || {})[thisWeek()];
  if (l) { l.read = true; save(); }
  renderLetter();
};
function renderLetterList() {
  const ls = Object.entries(db.stats.letters || {}).sort((a, b) => b[0].localeCompare(a[0])).slice(0, 8);
  $('#letterList').innerHTML = ls.length
    ? ls.map(([wk, l]) => `<div class="letter-item"><div class="d">${md(wk)} 那週</div>${letterHtml(l)}</div>`).join('')
    : '<p class="muted">每週第一次打開 App 時，Gemini 會根據你上週的練習寫一封短信，告訴你進步在哪、這週練什麼。上週有練才會寫。</p>';
}
