// 句子編輯器：課文裡的句子、匯入前的預覽（js/lessons.js 的 draft）共用同一套
// - 中文、英文上下排，手機上也好改；🔊 聽英文
// - 自動標出要檢查的句子（太長、很短、重複、中文是 Gemini 翻的…），按「✓ 沒問題」就不再標
// - ⋯ 裡可以拆開、跟下一句合併、上下移、刪除；☑ 選取可以一次刪好幾句
// 一份清單用 key 分辨：課文 id，或 DRAFT（匯入前的預覽）
const DRAFT = 'draft';
const LONG_WORDS = 25;
const hasZh = s => /[㐀-鿿]/.test(s || '');
const enWords = s => (String(s || '').match(/[A-Za-z0-9]+(?:['’][A-Za-z]+)*/g) || []).length;
const normEn = s => String(s || '').toLowerCase().replace(/[’‘]/g, "'").replace(/[^a-z0-9']+/g, ' ').trim();
// 沒有句號、大部分的字大寫開頭（Unit 5 At School）：多半是標題
const looksTitle = en => { const w = String(en).match(/[A-Za-z]+/g) || []; return !/[.!?]["')\]]?$/.test(en) && w.length >= 2 && w.filter(x => /^[A-Z]/.test(x)).length / w.length >= 0.6; };

// 要檢查的地方。缺字一定標；其他的按過「✓ 沒問題」（checked）就不再標
function itemFlags(it, dups) {
  const en = String(it.en || '').trim(), zh = String(it.zh || '').trim();
  if (!en || !zh) return [!en && !zh ? '空白的句子' : !en ? '缺英文' : '缺中文'];
  if (it.checked) return [];
  const f = [], n = enWords(en);
  if (hasZh(en)) f.push('英文裡有中文字');
  if (!hasZh(zh)) f.push('中文欄沒有中文');
  if (n > LONG_WORDS) f.push(`${n} 個字，太長了，可以拆開`);
  else if (n <= 2 && !/[.!?]["')\]]?$/.test(en)) f.push('很短，是標題或單字嗎？');
  else if (looksTitle(en)) f.push('像是標題，不是句子？');
  else if (/[,;:\-–—]$/.test(en) || /^[a-z]/.test(en)) f.push('好像只有半句，可以跟前後句合併');
  if (it.tr) f.push('中文是 Gemini 翻的，看一下對不對');
  const d = dups && dups.get(it.id);
  if (d) f.push(d);
  return f;
}
// 重複的句子：英文跟前面一樣的（同一課前面、或排在前面的課）。groups＝[{ title, items }]，回傳 Map(句子 id → 說明)
function findDups(groups) {
  const seen = new Map(), out = new Map();
  groups.forEach(g => g.items.forEach(it => {
    const k = normEn(it.en);
    if (!k) return;
    const s = seen.get(k);
    if (s) out.set(it.id, s === g ? '這課前面有一樣的句子' : `「${s.title}」裡已經有這句`);
    else seen.set(k, g);
  }));
  return out;
}

// ---------- 拆開、合併 ----------
const SPLIT_PROMPT = `學生要練「看中文、說英文」，這一句太長，一口氣說不完。請拆成 2～4 句比較短、可以單獨說出口的完整英文句子，並配上對應的繁體中文。
規則：
- 盡量用原本的字；拆開後少了主詞或連接詞時才補上，讓每一句都完整、自然。
- 中文要跟拆開後的英文一句一句對應。
- 本來就不長、拆了反而不自然的，只回傳一句（原句）。
只輸出 JSON：{"items":[{"en":"","zh":""}]}`;
const ABBR = /\b(Mr|Mrs|Ms|Dr|St|Jr|Sr|vs|etc|No|e\.g|i\.e|a\.m|p\.m)\.$/i;
// 本來就是好幾句黏在一起、中文的句數也對得上：直接照句號拆，不用問 Gemini
function splitLocal(en, zh) {
  const es = [];
  String(en || '').trim().split(/(?<=[.!?]["')\]]?)\s+(?=["'(]?[A-Z0-9])/).forEach(p => {
    if (es.length && ABBR.test(es[es.length - 1])) es[es.length - 1] += ' ' + p; else es.push(p);
  });
  const zs = (String(zh || '').match(/[^。！？!?]+[。！？!?]*/g) || []).map(s => s.trim()).filter(Boolean);
  return es.length > 1 && es.length === zs.length ? es.map((e, i) => ({ en: e.trim(), zh: zs[i] })) : null;
}
async function splitParts(en, zh) {
  const local = splitLocal(en, zh);
  if (local) return local;
  const r = await gemini(SPLIT_PROMPT, `英文：${en}\n中文：${zh}`);
  return list(Array.isArray(r) ? r : r && r.items).filter(x => x.en && x.zh).map(x => ({ en: String(x.en).trim(), zh: String(x.zh).trim() }));
}
const joinEn = (a, b) => String(a || '').trim() + ' ' + String(b || '').trim();
const joinZh = (a, b) => { a = String(a || '').trim(); return a + (!a || /[，。！？、；：,.!?;:]$/.test(a) ? '' : '，') + String(b || '').trim(); };
// 拆開、合併後是新的句子（新的 id，練習紀錄從頭開始；同步時另一台也會把舊的那幾句拿掉）。來源這些說明沿用
// own：自己改出來的句子，重新匯入時不會被當成「檔案裡已經沒有了」
const KEEP_META = ['from', 'said', 'note', 'added'];
function remake(it, en, zh) {
  const n = newItem(en, zh);
  KEEP_META.forEach(f => { if (it[f] !== undefined) n[f] = it[f]; });
  n.own = true;
  return n;
}
// 從檔案匯入的句子（src＝檔案裡原本的英文）被刪掉、拆開、合併掉：記在這課的 dropped，重新匯入時不會再加回來
const DROP_MAX = 500;
function forget(key, items) {
  const ks = items.filter(it => it.src).map(it => normEn(it.src));
  const holder = key === DRAFT ? draft : db.lessons.find(l => l.id === key);
  if (!ks.length || !holder) return;
  holder.dropped = [...new Set((holder.dropped || []).concat(ks))].slice(-DROP_MAX);
}
function confirmReset(items, verb) {
  const n = items.filter(x => x.attempts > 0).length;
  return !n || confirm(`${verb}後是新的句子，其中 ${n} 句練過，練習紀錄會重新開始。要${verb}嗎？`);
}
function confirmDrop(items) {
  const n = items.filter(x => x.attempts > 0).length;
  if (items.length === 1) return !n || confirm(`刪除「${items[0].en || items[0].zh}」？\n這句練過 ${items[0].attempts} 次，練習紀錄會一起刪掉。`);
  return confirm(`刪除選取的 ${items.length} 句？` + (n ? `\n其中 ${n} 句練過，練習紀錄會一起刪掉。` : ''));
}

// ---------- 畫面 ----------
const edUi = {};   // key → { filter, sel: 勾選的句子 id, more: 打開 ⋯ 的句子 id, selecting, focus }
const edState = key => edUi[key] || (edUi[key] = { filter: 'all', sel: new Set(), more: null, selecting: false, focus: null });
function edSrc(key) {
  if (key === DRAFT) return draft && { items: draft.items, set: a => { draft.items = a; }, commit: saveDraft, draft: true };
  const l = db.lessons.find(x => x.id === key);
  return l && { items: l.items, set: a => { l.items = a; }, commit: save, lesson: l };
}
const ED_FILTERS = [
  ['all', '全部', () => true],
  ['flag', '⚠️ 要檢查', (it, f) => f.length > 0],
  ['wrong', '❌ 錯題', it => it.attempts > 0 && it.last !== 'correct'],
  ['new', '🆕 沒練過', it => !it.attempts]
];
const rowsFor = (s, perLine) => Math.max(1, Math.ceil(String(s || '').length / perLine));
// 🔍 找句子（課文頁上方）：中文或英文有這幾個字的句子
let edQuery = '';
function edMatch(it) {
  const q = edQuery.trim();
  if (!q) return true;
  if (String(it.zh || '').includes(q) || String(it.en || '').toLowerCase().includes(q.toLowerCase())) return true;
  const loose = s => normEn(s).replace(/'/g, '');   // 標點、大小寫、撇號不同也找得到（id like → I'd like）
  return !hasZh(q) && !!loose(q) && loose(it.en).includes(loose(q));
}
// dups：findDups 的結果（整份資料一起算，才找得到跨課的重複）
function edBlock(key, dups) {
  const s = edSrc(key);
  if (!s) return '';
  const u = edState(key), items = s.items;
  const flags = new Map(items.map(it => [it.id, itemFlags(it, dups)]));
  const filters = ED_FILTERS.filter(f => !s.draft || f[0] === 'all' || f[0] === 'flag');
  const counts = filters.map(([, , fn]) => items.filter(it => fn(it, flags.get(it.id))).length);
  // 篩選出來的句子都處理完了（例如要檢查的都改好了），回到全部
  if (!filters.some(([k], i) => k === u.filter && (k === 'all' || counts[i]))) u.filter = 'all';
  const fn = ED_FILTERS.find(f => f[0] === u.filter)[2];
  const shown = items.filter(it => fn(it, flags.get(it.id)) && (s.draft || edMatch(it)));
  const selecting = s.draft || u.selecting;
  const nsel = items.filter(it => u.sel.has(it.id)).length;
  // 篩選鈕：有句子才顯示；錯題、沒練過剛好是全部的話按了也一樣，不顯示（要檢查的一定顯示，提醒還有幾句）
  const tools = `<div class="ed-tools">${filters.map(([k, name], i) => k === 'all' || (counts[i] && (k === 'flag' || counts[i] < items.length) || u.filter === k)
      ? `<button class="chip-f${u.filter === k ? ' on' : ''}" data-ed="filter" data-v="${k}">${name} ${counts[i]}</button>` : '').join('')}
    <span class="grow"></span>${s.draft ? '' : `<button class="btn small" data-ed="selecting">${u.selecting ? '完成' : '☑ 選取'}</button>`}</div>`;
  const batch = !selecting ? '' : `<div class="batch"><label><input type="checkbox" data-ed="all"${shown.length && shown.every(it => u.sel.has(it.id)) ? ' checked' : ''}> 全選</label>
    <span class="muted">${s.draft ? `勾選的 ${nsel} 句會收進課文` : `已選 ${nsel} 句`}</span><span class="grow"></span>
    ${s.draft ? '' : `<select class="small-sel" data-ed="move"${nsel ? '' : ' disabled'} aria-label="移到別課"><option value="">📦 移到…</option><option value="${NEW_LESSON}">＋ 另成新的一課</option>` +
      db.lessons.filter(l => l !== s.lesson && !l.drill).map(l => `<option value="${l.id}">${esc(l.title)}</option>`).join('') + '</select>' +
      `<button class="btn small" data-ed="del-sel"${nsel ? '' : ' disabled'}>🗑 刪除</button>`}</div>`;
  const rows = shown.map(it => edRow(it, flags.get(it.id), selecting, u.sel.has(it.id), u.more === it.id)).join('');
  return tools + batch + `<div class="ed-rows">${rows || '<p class="muted">沒有句子</p>'}</div>` +
    `<div class="actions"><button class="btn small" data-ed="add">＋ 新增句子</button></div>`;
}
function edRow(it, flags, selecting, checked, more) {
  const rec = it.attempts ? `<span><i class="dot lv${level(it)}"></i>練過 ${it.correct}/${it.attempts}</span>` : '';
  const meta = rec + flags.map(f => `<span class="flag">⚠️ ${esc(f)}</span>`).join('') +
    (flags.length && it.en && it.zh ? '<button class="linkbtn" data-ed="ok">✓ 沒問題</button>' : '');
  return `<div class="it${flags.length ? ' flagged' : ''}${selecting && !checked ? ' off' : ''}" data-item="${it.id}">
    ${selecting ? `<input type="checkbox" class="sel" data-ed="sel"${checked ? ' checked' : ''} aria-label="選取這句">` : ''}
    <div class="it-main">
      <textarea class="ed e-zh" data-f="zh" rows="${rowsFor(it.zh, 18)}" placeholder="中文">${esc(it.zh)}</textarea>
      <textarea class="ed e-en" data-f="en" rows="${rowsFor(it.en, 34)}" placeholder="English" spellcheck="false">${esc(it.en)}</textarea>
      ${meta ? `<div class="it-meta">${meta}</div>` : ''}
    </div>
    <div class="it-side">${it.en ? `<button class="speak" data-say="${esc(it.en)}" title="聽英文">🔊</button>` : ''}<button class="speak" data-ed="more" title="拆開、合併、移動、刪除" aria-expanded="${more}">⋯</button></div>
    ${more ? `<div class="it-more"><button class="btn small" data-ed="split">✂️ 拆開</button><button class="btn small" data-ed="merge">⤵ 跟下一句合併</button>
      <button class="btn small" data-ed="up">↑ 上移</button><button class="btn small" data-ed="down">↓ 下移</button>
      <span class="grow"></span><button class="btn small" data-ed="del">🗑 刪除</button></div>` : ''}
  </div>`;
}
// 不支援 field-sizing 的瀏覽器：輸入框跟著內容長高
const FIELD_SIZING = typeof CSS !== 'undefined' && CSS.supports && CSS.supports('field-sizing', 'content');
function fitEd(t) { if (FIELD_SIZING || !t.offsetParent) return; t.style.height = 'auto'; t.style.height = t.scrollHeight + 2 + 'px'; }
function fitAll(el) { if (!FIELD_SIZING && el) el.querySelectorAll('textarea.ed').forEach(fitEd); }
// 重畫：課文的清單連標題的統計一起重畫；預覽重畫整個預覽
function edRender(key) {
  if (key === DRAFT) renderDraft(); else renderLessons();
  const u = edState(key), blk = document.querySelector(`.ed-block[data-list="${key}"]`);
  fitAll(blk);
  if (u.focus && blk) {
    const t = blk.querySelector(`[data-item="${u.focus}"] textarea`);
    u.focus = null;
    if (t) { t.focus(); t.scrollIntoView({ block: 'center' }); }
  }
}

// ---------- 改字 ----------
function edEdit(key, id, f, v) {
  const s = edSrc(key), it = s && s.items.find(x => x.id === id);
  if (!it || (it[f] || '') === v.trim()) return;
  it[f] = v.trim();
  if (f === 'en') { delete it.scene; delete it.vary; }   // 英文改了，原本的情境、換句話說可能對不上，下次重新設計
  if (f === 'zh') delete it.tr;                          // 自己看過、改過中文，不用再提醒是 Gemini 翻的
  s.commit();
  if (!s.draft) toast('已存');
  edRefreshRow(key, id);
}
// 只重畫這一句（標記可能變了），游標還在這句的話放回原位，不打斷打字
function edRefreshRow(key, id) {
  const row = document.querySelector(`.ed-block[data-list="${key}"] [data-item="${id}"]`), s = edSrc(key);
  const it = s && s.items.find(x => x.id === id);
  if (!row || !it) return;
  const a = document.activeElement, f = a && row.contains(a) && a.dataset.f, pos = f && [a.selectionStart, a.selectionEnd];
  const u = edState(key), dups = key === DRAFT ? draftDups() : findDups(db.lessons);
  const tmp = document.createElement('div');
  tmp.innerHTML = edRow(it, itemFlags(it, dups), s.draft || u.selecting, u.sel.has(it.id), u.more === it.id);
  const nr = tmp.firstElementChild;
  row.replaceWith(nr);
  fitAll(nr);
  if (f) { const t = nr.querySelector(`[data-f="${f}"]`); t.focus(); t.setSelectionRange(pos[0], pos[1]); }
}

// ---------- 按鈕 ----------
async function edAction(key, act, btn) {
  const s = edSrc(key);
  if (!s) return;
  const u = edState(key), items = s.items;
  const row = btn.closest('[data-item]'), id = row && row.dataset.item;
  const i = items.findIndex(x => x.id === id), it = items[i];
  if (act === 'filter') { u.filter = btn.dataset.v; u.more = null; }
  else if (act === 'selecting') { u.selecting = !u.selecting; u.sel.clear(); u.more = null; }
  else if (act === 'more') u.more = u.more === id ? null : id;
  else if (act === 'add') {
    // 已經有一句空白的就直接填那句，不要一直多出空白句
    const empty = items.find(x => !x.en && !x.zh);
    const n = empty || Object.assign(newItem('', ''), { own: true });
    if (!empty) items.push(n);
    u.filter = 'all'; u.focus = n.id;
  } else if (act === 'del-sel') {
    const pick = items.filter(x => u.sel.has(x.id));
    if (!pick.length || !confirmDrop(pick)) return;
    forget(key, pick);
    s.set(items.filter(x => !u.sel.has(x.id)));
    u.sel.clear();
    s.commit();
    toast(`已刪除 ${pick.length} 句`);
  } else {
    if (!it) return;
    if (act === 'ok') { it.checked = true; delete it.tr; }
    else if (act === 'up' || act === 'down') {
      const j = act === 'up' ? i - 1 : i + 1;
      if (j < 0 || j >= items.length) return;
      [items[i], items[j]] = [items[j], items[i]];
    } else if (act === 'del') {
      if (!s.draft && !confirmDrop([it])) return;
      forget(key, [it]);
      s.set(items.filter(x => x !== it));
      u.more = null;
    } else if (act === 'merge') {
      const nx = items[i + 1];
      if (!nx) { toast('這是最後一句，沒有下一句可以合併'); return; }
      if (!confirmReset([it, nx], '合併')) return;
      const m = remake(it, joinEn(it.en, nx.en), joinZh(it.zh, nx.zh));
      if (u.sel.has(it.id) || u.sel.has(nx.id)) u.sel.add(m.id);
      forget(key, [it, nx]);
      s.set(items.slice(0, i).concat([m], items.slice(i + 2)));
      u.more = null;
    } else if (act === 'split') {
      btn.disabled = true; btn.textContent = '拆開中…';
      let parts;
      try { parts = await splitParts(it.en, it.zh); }
      catch (e) { toast(e.message); btn.disabled = false; btn.textContent = '✂️ 拆開'; return; }
      // 等 Gemini 的時候清單可能變了（同步、其他操作），重新找這句的位置
      const cur = edSrc(key), k = cur ? cur.items.indexOf(it) : -1;
      if (k < 0) return;
      if (parts.length < 2) { toast('Gemini 覺得這句不用拆；想拆的話可以直接改字，再用「＋ 新增句子」'); btn.disabled = false; btn.textContent = '✂️ 拆開'; return; }
      if (!confirmReset([it], '拆開')) { btn.disabled = false; btn.textContent = '✂️ 拆開'; return; }
      const news = parts.map(p => remake(it, p.en, p.zh));
      if (u.sel.has(it.id)) news.forEach(n => u.sel.add(n.id));
      forget(key, [it]);
      cur.set(cur.items.slice(0, k).concat(news, cur.items.slice(k + 1)));
      u.more = null;
      toast(`拆成 ${news.length} 句`);
      cur.commit();
      edRender(key);
      return;
    } else return;
    s.commit();
  }
  // 沒填字的空白句：不是剛按「＋ 新增句子」要填的那句就拿掉
  const now = edSrc(key);
  if (now && now.items.some(x => !x.en && !x.zh && x.id !== u.focus)) { now.set(now.items.filter(x => x.en || x.zh || x.id === u.focus)); now.commit(); }
  edRender(key);
}
// 選取的句子移到別課（連練習紀錄、同一個 id，同步時另一台也會跟著移），或另成新的一課（放在這課後面）
const NEW_LESSON = '__new';
function edMove(key, to, sel) {
  const s = edSrc(key), u = edState(key);
  const pick = s ? s.items.filter(x => u.sel.has(x.id)) : [];
  if (!pick.length || !to) return;
  let dest;
  if (to === NEW_LESSON) {
    const t = prompt(`選的 ${pick.length} 句另成一課，標題：`, s.lesson.title + '（2）');
    if (!t || !t.trim()) { sel.value = ''; return; }
    dest = { id: uid(), title: t.trim(), created: Date.now(), items: [] };
    db.lessons.splice(db.lessons.indexOf(s.lesson) + 1, 0, dest);
  } else dest = db.lessons.find(l => l.id === to);
  if (!dest) return;
  s.set(s.items.filter(x => !u.sel.has(x.id)));
  dest.items.push(...pick);
  u.sel.clear(); u.selecting = false;
  save();
  openNext = dest.id; edRender(key); openNext = null;
  toast(`已把 ${pick.length} 句移到「${dest.title}」`);
}
function edToggleSel(key, box) {
  const s = edSrc(key), u = edState(key);
  if (!s) return;
  if (box.dataset.ed === 'all') {
    const shown = [...document.querySelectorAll(`.ed-block[data-list="${key}"] .ed-rows [data-item]`)].map(r => r.dataset.item);
    shown.forEach(id => box.checked ? u.sel.add(id) : u.sel.delete(id));
  } else {
    const id = box.closest('[data-item]').dataset.item;
    box.checked ? u.sel.add(id) : u.sel.delete(id);
  }
  if (s.draft) saveDraft();
  edRender(key);
}

document.addEventListener('click', e => {
  const blk = e.target.closest('.ed-block');
  if (!blk) return;
  const say = e.target.closest('[data-say]');
  if (say) { playVoice(say, say.dataset.say); return; }
  const b = e.target.closest('[data-ed]');
  if (b && b.type !== 'checkbox') edAction(blk.dataset.list, b.dataset.ed, b);
});
document.addEventListener('change', e => {
  const blk = e.target.closest('.ed-block');
  if (!blk) return;
  if (e.target.matches('[data-ed="sel"], [data-ed="all"]')) { edToggleSel(blk.dataset.list, e.target); return; }
  if (e.target.matches('[data-ed="move"]')) { edMove(blk.dataset.list, e.target.value, e.target); return; }
  const f = e.target.dataset.f, row = e.target.closest('[data-item]');
  if (f && row) edEdit(blk.dataset.list, row.dataset.item, f, e.target.value);
});
document.addEventListener('input', e => { if (e.target.matches && e.target.matches('textarea.ed')) fitEd(e.target); });
