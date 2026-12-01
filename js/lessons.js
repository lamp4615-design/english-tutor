// 課文：手動貼上、雲端硬碟匯入（都先進預覽，看過再收）、課文清單
// ---------- 手動貼上 ----------
$('#addBtn').onclick = async () => {
  const text = $('#newText').value.trim();
  if (!text) { toast('請先貼上課文內容'); return; }
  if (!keepDraftOk()) return;
  const btn = $('#addBtn');
  btn.disabled = true; btn.textContent = 'Gemini 整理中…';
  try {
    const items = await extractItems(text, (done, total) => { btn.textContent = progressLabel(done, total); });
    openDraft({ title: $('#newTitle').value.trim() || '課文 ' + (db.lessons.length + 1), items, from: 'paste' });
  } catch (e) {
    toast(e.message);
  } finally {
    btn.disabled = false; btn.textContent = '用 Gemini 整理成練習句';
  }
};

// ---------- 📋 匯入前的預覽 ----------
// Gemini 整理好的句子先放這裡：看過、改過、取消勾選不要的，再收進課文（新的一課、或加到某一課後面；很長的可以分成好幾課）
// 存在這台裝置（不同步）：手機切出去 App 被關掉，回來預覽還在，不用重等 Gemini
// draft＝{ title, items, from: 'paste'|'drive', source: { id, modified }, target: 'new'|課文 id, per: 每課幾句（0＝不分） }
const DRAFT_KEY = 'english-tutor.draft';
let draft = null;
function saveDraft() {
  try {
    if (draft) localStorage.setItem(DRAFT_KEY, JSON.stringify(Object.assign({}, draft, { sel: [...edState(DRAFT).sel] })));
    else localStorage.removeItem(DRAFT_KEY);
  } catch (e) {}
}
(function readDraft() {
  try {
    const d = JSON.parse(localStorage.getItem(DRAFT_KEY));
    if (!d || !Array.isArray(d.items)) return;
    edState(DRAFT).sel = new Set(d.sel || []);
    delete d.sel;
    draft = d;
    $('nav button[data-tab="lessons"]').classList.add('navdot');
  } catch (e) {}
})();
const draftDups = () => findDups(db.lessons.concat(draft ? [{ title: '這次匯入', items: draft.items }] : []));
function keepDraftOk() {
  return !draft || confirm(`「${draft.title}」整理好的句子還沒收進課文，要換成這次的嗎？`);
}
function openDraft(d) {
  draft = Object.assign({ target: 'new', per: 0 }, d);
  const u = edState(DRAFT), dups = draftDups();
  // 預設全收；跟現有課文重複的、這次裡面重複的先不勾
  u.sel = new Set(draft.items.filter(it => !dups.has(it.id)).map(it => it.id));
  u.filter = 'all'; u.more = null;
  saveDraft();
  showTab('lessons');
  renderDraft();
  $('#draftCard').scrollIntoView({ block: 'start' });
}
const draftKeep = () => draft.items.filter(it => edState(DRAFT).sel.has(it.id) && it.en && it.zh);
function renderDraft() {
  const card = $('#draftCard');
  card.classList.toggle('hidden', !draft);
  $('nav button[data-tab="lessons"]').classList.toggle('navdot', !!draft);   // 有還沒收的預覽：「課文」旁邊一個點，打開 App 時看得到
  if (!draft) { card.querySelector('.ed-block').innerHTML = ''; return; }
  if (loaded && draft.target !== 'new' && !db.lessons.some(l => l.id === draft.target)) draft.target = 'new';   // 要加進去的那課被刪了
  const dups = draftDups(), keep = draftKeep().length, n = draft.items.length, up = draft.update;
  const nflag = draft.items.filter(it => itemFlags(it, dups).length).length, ndup = draft.items.filter(it => dups.has(it.id)).length;
  const name = esc(draft.source && draft.source.name || draft.title);
  $('#draftInfo').innerHTML = up
    // 重新匯入：只列出檔案裡多出來的句子；已經有的不動（改過的字、練習紀錄都保留）
    ? `「${name}」有更新。<br>🆕 新的句子 <b>${n}</b> 句${nflag ? `（<span class="flag">⚠️ ${nflag} 句要看一下</span>）` : ''}・沒變的 ${up.same} 句不動（你改過的字、練習紀錄都保留）` +
      (up.dropped ? `・你之前刪掉的 ${up.dropped} 句不會再加回來` : '') + '。'
    : `${draft.from === 'drive' ? `從「${name}」` : ''}整理出 <b>${n}</b> 句` +
      (nflag ? `，<span class="flag">⚠️ ${nflag} 句要看一下</span>` : '，看起來都沒問題') + (ndup ? `（其中 ${ndup} 句課文裡已經有，先沒勾）` : '') +
      '。不要的句子取消勾選，要改的直接點字改。';
  // 檔案裡已經沒有的句子：預設留著，勾了才刪
  const gone = up ? up.gone.filter(g => findItem(g.id)) : [];
  $('#draftGone').classList.toggle('hidden', !gone.length);
  $('#draftGone').innerHTML = !gone.length ? '' : `<h3 class="sub">🗑 檔案裡已經沒有的 ${gone.length} 句</h3><p class="muted">勾選的會從課文刪掉；不勾就留著繼續練。</p>` +
    gone.map(g => { const it = findItem(g.id); return `<label class="gone"><input type="checkbox" data-gone="${g.id}"${up.goneSel.includes(g.id) ? ' checked' : ''}>
      <span><span class="e">${esc(it.en)}</span><span class="muted">${esc(it.zh)}${it.attempts ? `・練過 ${it.attempts} 次` : ''}</span></span></label>`; }).join('');
  if (document.activeElement !== $('#draftTitle')) $('#draftTitle').value = draft.title;
  $('#draftTarget').innerHTML = '<option value="new">新的一課</option>' +
    db.lessons.filter(l => !l.drill).map(l => `<option value="${l.id}">加到「${esc(l.title)}」後面</option>`).join('');
  $('#draftTarget').value = draft.target;
  const isNew = draft.target === 'new';
  $('#draftTitleBox').classList.toggle('hidden', !isNew);
  // 句子很多：可以分成每幾句一課，一課練得完比較有成就感，也比較好挑著練
  const pers = [15, 20, 30].filter(p => keep > p);
  $('#draftPerRow').classList.toggle('hidden', !isNew || !pers.length);
  if (!pers.includes(+draft.per)) draft.per = 0;
  $('#draftPer').innerHTML = `<option value="0">全部放在同一課（${keep} 句）</option>` +
    pers.map(p => `<option value="${p}">每 ${p} 句一課（共 ${Math.ceil(keep / p)} 課）</option>`).join('');
  $('#draftPer').value = String(draft.per || 0);
  const del = gone.filter(g => up.goneSel.includes(g.id)).length;
  $('#draftSave').textContent = [keep && `收進課文（${keep} 句）`, del && `刪掉 ${del} 句`].filter(Boolean).join('、') || (up ? '完成更新' : '還沒勾選句子');
  $('#draftSave').disabled = !keep && !up;
  const blk = card.querySelector('.ed-block');
  blk.innerHTML = n || !up ? edBlock(DRAFT, dups) : '';
  fitAll(blk);
}
const findItem = id => { for (const l of db.lessons) { const it = l.items.find(x => x.id === id); if (it) return it; } return null; };
$('#draftGone').addEventListener('change', e => {
  const b = e.target.closest('[data-gone]'); if (!b || !draft || !draft.update) return;
  const s = new Set(draft.update.goneSel);
  if (b.checked) s.add(b.dataset.gone); else s.delete(b.dataset.gone);
  draft.update.goneSel = [...s];
  saveDraft(); renderDraft();
});

// ---------- 重新匯入：跟檔案比，只列出變的地方 ----------
// fresh＝這次從檔案整理出來的句子；lessons＝整份課文；sourceId＝這個檔案
// - 課文裡已經有的（比英文，或匯入時檔案原本的英文 src：自己改過字也認得出來）：不動
// - 之前刪掉、拆開、合併掉的（dropped）：不再加回來
// - 其他的是新的句子；這個檔案匯入的課裡，檔案已經沒有的句子另外列出來（自己加的、改出來的 own 不算）
function importDiff(fresh, lessons, sourceId) {
  const known = new Set(), dropped = new Set();
  lessons.forEach(l => {
    (l.dropped || []).forEach(k => dropped.add(k));
    l.items.forEach(it => { known.add(normEn(it.en)); if (it.src) known.add(normEn(it.src)); });
  });
  const add = [], seen = new Set();
  let same = 0, wasDropped = 0;
  fresh.forEach(it => {
    const k = normEn(it.en);
    if (!k || seen.has(k)) return;
    seen.add(k);
    if (known.has(k)) same++;
    else if (dropped.has(k)) wasDropped++;
    else add.push(it);
  });
  const fileItem = it => it.src || (!it.own && !it.from);   // 舊版匯入的句子沒有 src：自己加的（own）、我的句子（from）以外都算檔案來的
  const gone = lessons.filter(l => l.sourceId === sourceId)
    .flatMap(l => l.items.filter(it => fileItem(it) && !seen.has(normEn(it.src || it.en))).map(it => ({ id: it.id, lessonId: l.id })));
  return { add, gone, same, dropped: wasDropped };
}
$('#draftTitle').addEventListener('input', () => { if (draft) { draft.title = $('#draftTitle').value; saveDraft(); } });
$('#draftTarget').onchange = () => { draft.target = $('#draftTarget').value; saveDraft(); renderDraft(); };
$('#draftPer').onchange = () => { draft.per = +$('#draftPer').value; saveDraft(); renderDraft(); };
$('#draftCancel').onclick = () => {
  if (!confirm('不要這次整理的句子了？')) return;
  draft = null; saveDraft(); renderDraft();
};
let openNext = null;   // 收進課文後，課文清單裡直接打開這一課
$('#draftSave').onclick = () => {
  const keep = draftKeep(), up = draft.update;
  if (!keep.length && !up) return;
  const title = (draft.title || '').trim() || '課文 ' + (db.lessons.length + 1);
  const src = draft.source ? { sourceId: draft.source.id, sourceModified: draft.source.modified } : {};
  // 沒勾的句子、預覽裡刪掉拆掉的：從檔案來的就記下來，重新匯入時不再問
  const skipped = draft.source ? draft.items.filter(it => !keep.includes(it)).map(it => normEn(it.src || it.en)).concat(draft.dropped || []) : [];
  const msgs = [];
  let msg, firstNew = null;
  if (up) {
    const del = up.gone.filter(g => up.goneSel.includes(g.id));
    del.forEach(g => {
      const l = db.lessons.find(x => x.id === g.lessonId), it = l && l.items.find(x => x.id === g.id);
      if (!it) return;
      forget(l.id, [it]);
      l.items = l.items.filter(x => x !== it);
    });
    if (del.length) msgs.push(`刪掉 ${del.length} 句`);
    // 舊版匯入的句子補上 src：之後自己改了英文，重新匯入也認得出來
    const freshKeys = new Set(up.keys || []);
    db.lessons.filter(l => l.sourceId === src.sourceId).forEach(l => {
      l.sourceModified = src.sourceModified;
      l.items.forEach(it => { if (!it.src && !it.own && !it.from && freshKeys.has(normEn(it.en))) it.src = it.en; });
    });
  }
  if (!keep.length) msg = '已更新「' + title + '」' + (msgs.length ? '，' + msgs.join('、') : '');
  else if (draft.target === 'new') {
    const per = +draft.per || keep.length, parts = [];
    for (let i = 0; i < keep.length; i += per) parts.push(keep.slice(i, i + per));
    const ls = parts.map((items, i) => Object.assign({ id: uid(), title: parts.length > 1 ? `${title}（${i + 1}）` : title, created: Date.now(), items }, src));
    db.lessons.push(...ls);
    openNext = firstNew = ls[0].id;
    msg = parts.length > 1 ? `已收進 ${parts.length} 課「${title}」，共 ${keep.length} 句` : `已收進「${title}」，共 ${keep.length} 句`;
  } else {
    const l = db.lessons.find(x => x.id === draft.target);
    l.items.push(...keep);
    if (src.sourceId && !l.sourceId) Object.assign(l, src);
    openNext = firstNew = l.id;
    msg = `已加到「${l.title}」，多了 ${keep.length} 句` + (msgs.length ? '，' + msgs.join('、') : '');
  }
  // 沒收的句子記在這個檔案的課（重新匯入時才查得到）
  const holder = db.lessons.find(l => src.sourceId && l.sourceId === src.sourceId) || db.lessons.find(l => l.id === firstNew);
  if (skipped.length && holder) holder.dropped = [...new Set((holder.dropped || []).concat(skipped))].slice(-DROP_MAX);
  save();
  if (draft.from === 'paste') { $('#newTitle').value = ''; $('#newText').value = ''; }
  draft = null; saveDraft();
  renderDraft();
  renderLessons();
  renderDrive();
  toast(keep.length ? msg + '，可以開始練習了' : msg);
  const d = document.querySelector(`[data-lesson="${openNext}"]`);
  if (d) d.scrollIntoView({ block: 'start' });
  openNext = null;
};
// 長課文分段：一次送太長，Gemini 要很久（Apps Script 等約一分鐘就斷線）、回應也容易被截斷
// 照行切，一段約 size 字；超過 size 的一行再照句號切。每段附上前後各 ctx 字，英文和中文剛好被切開時也找得到翻譯
function splitLesson(text, size = 2500, ctx = 300) {
  const pieces = [];
  text.split('\n').forEach(line => {
    if (line.length <= size) pieces.push(line);
    else (line.match(/[^.!?。！？]+[.!?。！？]*\s*/g) || [line]).forEach(s => pieces.push(s));
  });
  const mains = [];
  let cur = '';
  pieces.forEach(p => {
    if (cur.trim() && cur.length + p.length + 1 > size) { mains.push(cur); cur = ''; }
    cur += (cur ? '\n' : '') + p;
  });
  if (cur.trim()) mains.push(cur);
  return mains.map((main, i) => ({ main, before: i ? mains[i - 1].slice(-ctx) : '', after: i < mains.length - 1 ? mains[i + 1].slice(0, ctx) : '' }));
}
const progressLabel = (done, total) => total > 1 ? `Gemini 整理中…（${done}/${total} 段）` : 'Gemini 整理中…';
// 整理好的段落先記著：中途哪一段失敗，再按一次時已經好的段落直接用，不用重等、也不耗額度
const extractMemo = new Map();
async function extractItems(text, onProgress) {
  const parts = splitLesson(text), total = parts.length;
  const keyOf = p => p.before + '\u0000' + p.main + '\u0000' + p.after;
  const tag = (label, s) => s ? `【${label}，只用來找對應的中文，不要從這裡抽句子】\n${s}\n\n` : '';
  const one = async p => {
    const key = keyOf(p);
    if (extractMemo.has(key)) return extractMemo.get(key);
    const input = total === 1 ? p.main : `${tag('前文', p.before)}【要整理的內容】\n${p.main}\n\n${tag('後文', p.after)}`.trim();
    let arr;
    try { arr = await gemini(EXTRACT_PROMPT, input); }
    catch (e) {
      // 金鑰、模型名稱錯了再試也沒用；忙線或太頻繁就等一下再試一次
      if (/金鑰|模型名稱/.test(e.message)) throw e;
      await new Promise(r => setTimeout(r, /額度|頻繁/.test(e.message) ? 8000 : 2000));
      arr = await gemini(EXTRACT_PROMPT, input);
    }
    const out = (Array.isArray(arr) ? arr : (arr && arr.items) || [])
      .filter(x => x && x.en && x.zh).map(x => ({ en: String(x.en).trim(), zh: String(x.zh).trim(), tr: x.tr === true }));
    extractMemo.set(key, out);
    return out;
  };
  // 同時整理兩段：比一段一段快，又不會一下子打太多次 Gemini（免費額度有每分鐘上限）
  const results = new Array(total);
  let next = 0, done = 0, stop = false;
  if (onProgress) onProgress(0, total);
  // 有一段失敗就停：例如額度用完，後面幾段也只會失敗，再打下去只是浪費額度
  const worker = async () => {
    while (next < total && !stop) {
      const i = next++;
      try { results[i] = await one(parts[i]); }
      catch (e) { stop = true; throw new Error(total > 1 ? `第 ${i + 1}／${total} 段整理失敗：${e.message}。再按一次會接著整理，已經好的段落不用重做` : e.message); }
      done++;
      if (onProgress) onProgress(done, total);
    }
  };
  await Promise.all([worker(), worker()]);
  parts.forEach(p => extractMemo.delete(keyOf(p)));   // 全部成功就清掉：之後重新匯入同一份，是想重新整理
  // tr：課文裡沒有中文、Gemini 自己翻的，預覽和課文裡會提醒看一下
  return joinParts(results).map(x => Object.assign(newItem(x.en, x.zh), x.tr ? { tr: true } : {}));
}
// 段落交界：Gemini 偶爾會把前後文的句子也抽出來；一段開頭的前 3 句跟上一段最後 3 句一樣的就略過
function joinParts(results) {
  const norm = s => s.toLowerCase().replace(/[^a-z0-9']+/g, ' ').trim();
  const out = [];
  results.forEach(arr => {
    const tail = out.slice(-3).map(y => norm(y.en));
    arr.forEach((x, j) => { if (!(j < 3 && tail.includes(norm(x.en)))) out.push(x); });
  });
  if (!out.length) throw new Error('沒有找到英文句子，請確認內容');
  return out;
}
function newItem(en, zh) {
  return { id: uid(), en, zh, box: 0, due: 0, attempts: 0, correct: 0, last: null, lastAnswer: '', lastAt: 0 };
}

// ---------- 📝 我的句子 ----------
// 自己想說、卻說不出來或說錯的話（情境對話裡說錯的、看了提示才說得出來的、🙋 我想說…、收藏的說法），收在同一課，跟課文一樣進複習排程
// 這一課的 id 固定：兩台裝置各自建立時，同步會合成同一課，不會變成兩課
const MINE_ID = 'mine';
const mineLesson = () => db.lessons.find(l => l.id === MINE_ID);
// extra：這句從哪裡來（from）、對話當下的情境（scene，之後可以直接出情境反應題）。課文或我的句子裡已經有一樣的英文就不加，回傳 null
function addMine(en, zh, extra = {}) {
  en = String(en || '').trim(); zh = String(zh || '').trim();
  if (!en || !zh || everyItem().some(it => normEn(it.en) === normEn(en))) return null;
  let l = mineLesson();
  if (!l) { l = { id: MINE_ID, title: '📝 我的句子', created: Date.now(), mine: true, items: [] }; db.lessons.push(l); }
  const it = Object.assign(newItem(en, zh), extra, { added: Date.now() });
  l.items.push(it);
  save();
  return it;
}

// ---------- 雲端硬碟匯入 ----------
function folderList() {
  return $('#folderUrls').value.split('\n').map(s => s.trim()).filter(Boolean);
}
$('#listBtn').onclick = loadFolders;
async function loadFolders() {
  const urls = folderList();
  if (!urls.length) { toast('請先貼上資料夾網址'); return; }
  if (JSON.stringify(db.settings.folders) !== JSON.stringify(urls)) { db.settings.folders = urls; save(); }
  const btn = $('#listBtn');
  btn.disabled = true; btn.textContent = '讀取中…';
  $('#driveList').innerHTML = '<p class="muted">讀取雲端硬碟中…</p>';
  driveGroups = await Promise.all(urls.map(u => run('listDriveFiles', u).catch(e => ({ folderName: u, files: [], error: e.message }))));
  btn.disabled = false; btn.textContent = '重新讀取資料夾';
  renderDrive();
}
function renderDrive() {
  if (!driveGroups) return;
  $('#driveList').innerHTML = driveGroups.map(g => {
    const head = `<p style="margin:14px 0 4px"><b>📁 ${esc(g.folderName)}</b> <span class="muted">${g.error ? '' : g.files.length + ' 個檔案'}</span></p>`;
    if (g.error) return head + `<p class="muted">⚠️ ${esc(g.error)}</p>`;
    if (!g.files.length) return head + '<p class="muted">這個資料夾裡沒有 Google 文件或 Word 檔。</p>';
    return head + g.files.map(f => {
      const l = db.lessons.find(x => x.sourceId === f.id);
      const status = !l ? '' : f.modified > (l.sourceModified || 0)
        ? '<span class="badge new">檔案有更新</span>' : '<span class="badge">已匯入</span>';
      return `<div class="file" data-file="${f.id}">
        <span class="n">${f.type === 'doc' ? '📄' : '📘'} ${esc(f.name)}</span>${status}
        <button class="btn small" data-import>${l ? '重新匯入' : '匯入'}</button></div>`;
    }).join('');
  }).join('');
}
$('#driveList').addEventListener('click', async e => {
  const b = e.target.closest('[data-import]'); if (!b) return;
  const id = b.closest('[data-file]').dataset.file;
  const olds = db.lessons.filter(x => x.sourceId === id), old = olds[olds.length - 1];
  if (!keepDraftOk()) return;
  document.querySelectorAll('[data-import]').forEach(x => x.disabled = true);
  b.textContent = '讀取檔案…';
  try {
    const f = await run('getDriveText', id);
    if (!f.text.trim()) throw new Error('這個檔案是空的');
    b.textContent = 'Gemini 整理中…';
    const items = await extractItems(f.text, (done, total) => { b.textContent = progressLabel(done, total); });
    items.forEach(it => { it.src = it.en; });   // 檔案裡原本的英文：之後改了字，重新匯入也認得出來
    const source = { id, modified: f.modified, name: f.title };
    if (!old) { openDraft({ title: f.title, items, from: 'drive', source }); return; }
    // 重新匯入：只看變的地方，已經在課文裡的句子（和改過的字、練習紀錄）都不動
    const diff = importDiff(items, db.lessons, id);
    if (!diff.add.length && !diff.gone.length) {
      olds.forEach(l => { l.sourceModified = f.modified; });
      save();
      toast(`「${old.title}」跟檔案一樣，沒有新的句子` + (diff.dropped ? `（你之前刪掉的 ${diff.dropped} 句沒有加回來）` : ''));
      return;
    }
    openDraft({ title: old.title, items: diff.add, from: 'drive', source, target: old.id,
      update: { gone: diff.gone, goneSel: [], same: diff.same, dropped: diff.dropped, keys: items.map(it => normEn(it.en)) } });
  } catch (err) {
    toast(err.message);
  } finally {
    renderDrive();
  }
});
// 課文清單：分三區（📝 我的句子、📚 課文照學習順序、🎯 專練收在一起），每一課收起來只看統計；打開才畫句子（js/editor.js 的編輯器）
let drillsOpen = false;
function renderLessons() {
  const list = $('#lessonList');
  $('#lessonSearchBox').classList.toggle('hidden', !db.lessons.length);
  if (!db.lessons.length) { list.innerHTML = ''; $('#pasteCard').open = true; return; }   // 還沒有課文：貼上的框直接打開；有課文了就收起來，課文清單比較近
  // 重畫時保留展開中的課文（背景同步、改一句之後都會重畫，不要每次都收起來）
  const open = new Set([...list.querySelectorAll('details[open]')].map(d => d.dataset.lesson).concat(openNext || []));
  const dups = findDups(db.lessons), g = lessonGroups();
  if (openNext && g.drills.some(l => l.id === openNext)) drillsOpen = true;
  // 找句子：只列出有找到的課，全部打開（還是同一套編輯器，找到就能直接改、刪、移）
  if (edQuery.trim()) {
    const hit = l => l.items.filter(edMatch).length;
    const found = db.lessons.filter(hit), n = found.reduce((s, l) => s + hit(l), 0);
    $('#lessonSearchInfo').textContent = n ? `找到 ${n} 句（${found.length} 課）` : '沒有找到，換個字試試';
    list.innerHTML = found.map(l => lessonCard(l, true, dups, null)).join('');
    fitAll(list);
    return;
  }
  $('#lessonSearchInfo').textContent = '';
  const card = (l, i, arr) => lessonCard(l, open.has(l.id), dups, l.drill || l.id === MINE_ID ? null : [i, arr.length]);
  list.innerHTML = g.mine.map(card).join('') +
    (g.main.length ? `<h3 class="sec-h">📚 課文 <span class="muted">上面的先學：新句子照這個順序排進每天的練習</span></h3>` + g.main.map(card).join('') : '') +
    (g.drills.length ? `<details class="drills" data-sec="drills"${drillsOpen ? ' open' : ''}><summary class="sec-h">🎯 專練 <span class="muted">${g.drills.length} 種・${g.drills.reduce((s, l) => s + l.items.length, 0)} 句</span></summary>${g.drills.map(card).join('')}</details>` : '');
  fitAll(list);
}
// pos＝[第幾課, 共幾課]（課文區才有，可以調學習順序）
function lessonCard(l, isOpen, dups, pos) {
  const done = l.items.filter(it => it.attempts > 0).length;
  const wrong = l.items.filter(it => it.attempts > 0 && it.last !== 'correct').length;
  const nflag = l.items.filter(it => itemFlags(it, dups).length).length;
  const others = db.lessons.filter(x => x !== l && !x.drill);
  const btn = (act, label, dis) => `<button class="btn small" data-lesson-act="${act}"${dis ? ' disabled' : ''}>${label}</button>`;
  return `<details class="card${l.paused ? ' paused' : ''}" data-lesson="${l.id}"${isOpen ? ' open' : ''}>
    <summary class="lesson-head"><span class="t">${pos ? `<span class="no">${pos[0] + 1}</span>` : ''}${esc(l.title)}${l.paused ? ' <span class="badge">⏸ 暫停中</span>' : ''}</span>
      <span class="muted">⭐ ${levelCounts(l.items)[3]}／${l.items.length} 句・練過 ${done}・錯題 ${wrong}${nflag ? `・<span class="flag">⚠️ ${nflag} 句要檢查</span>` : ''}</span>${levelBar(l.items)}</summary>
    ${l.paused ? '<p class="muted pause-note">暫停中：不排進每天的練習；要練的話在「練習」的課文選單選這課。</p>' : ''}
    <div class="ed-block" data-list="${l.id}">${isOpen ? edBlock(l.id, dups) : ''}</div>
    <div class="actions lesson-acts">
      ${pos ? btn('up', '↑ 早點學', !pos[0]) + btn('down', '↓ 晚點學', pos[0] === pos[1] - 1) : ''}
      ${btn('pause', l.paused ? '▶ 繼續學' : '⏸ 暫停')}
      ${btn('rename', '改標題')}
      ${others.length && l.id !== MINE_ID ? `<select class="small-sel" data-lesson-act="merge" aria-label="整課併到別課"><option value="">整課併到…</option>${others.map(x => `<option value="${x.id}">${esc(x.title)}</option>`).join('')}</select>` : ''}
      ${btn('reset', '清除練習紀錄')}
      <span class="grow"></span>
      ${btn('del', '刪除這課')}
    </div></details>`;
}
$('#lessonSearch').addEventListener('input', () => { edQuery = $('#lessonSearch').value; renderLessons(); });
function findLesson(el) { return db.lessons.find(l => l.id === el.closest('[data-lesson]').dataset.lesson); }
// 打開一課才畫它的句子（課文多、句子多時不用一次全畫）
$('#lessonList').addEventListener('toggle', e => {
  const d = e.target;
  if (d.dataset && d.dataset.sec === 'drills') { drillsOpen = d.open; return; }
  if (!d.matches || !d.matches('details[data-lesson]') || !d.open) return;
  // 重畫清單時，本來就開著的課文也會收到 toggle（晚一點才到）：已經畫好的不要再畫一次，打到一半的游標才不會不見
  const blk = d.querySelector('.ed-block');
  if (blk.querySelector('.ed-rows')) return;
  blk.innerHTML = edBlock(d.dataset.lesson, findDups(db.lessons));
  fitAll(blk);
}, true);
$('#lessonList').addEventListener('click', e => {
  const b = e.target.closest('button[data-lesson-act]'); if (!b) return;
  const l = findLesson(b), act = b.dataset.lessonAct;
  if (act === 'up' || act === 'down') {
    // 跟課文區的上一課／下一課交換（中間可能隔著我的句子、專練）
    const main = lessonGroups().main, k = main.indexOf(l), other = main[act === 'up' ? k - 1 : k + 1];
    if (!other) return;
    const i = db.lessons.indexOf(l), j = db.lessons.indexOf(other);
    [db.lessons[i], db.lessons[j]] = [db.lessons[j], db.lessons[i]];
  } else if (act === 'pause') {
    if (l.paused) delete l.paused; else l.paused = true;
    toast(l.paused ? `「${l.title}」暫停了，不會排進每天的練習` : `「${l.title}」繼續排進每天的練習`);
  } else if (act === 'rename') {
    const t = prompt('新標題', l.title); if (!t || !t.trim()) return; l.title = t.trim();
  } else if (act === 'reset') {
    if (!confirm('清除「' + l.title + '」的練習紀錄？句子會保留。')) return;
    // 新的 id（另一台同步時也會清掉）；句子的來源、檢查標記都留著
    const KEEP = KEEP_META.concat(['src', 'own', 'checked', 'tr', 'scene']);
    l.items = l.items.map(it => { const n = newItem(it.en, it.zh); KEEP.forEach(f => { if (it[f] !== undefined) n[f] = it[f]; }); return n; });
  } else if (act === 'del') {
    if (!confirm('刪除「' + l.title + '」和它的練習紀錄？')) return;
    db.lessons = db.lessons.filter(x => x !== l);
  } else return;
  save();
  renderLessons();
});
// 整課併到別課：句子（連練習紀錄）接到那課後面，這課拿掉
$('#lessonList').addEventListener('change', e => {
  const s = e.target.closest('select[data-lesson-act="merge"]'); if (!s || !s.value) return;
  const l = findLesson(s), to = db.lessons.find(x => x.id === s.value);
  if (!to || !confirm(`把「${l.title}」的 ${l.items.length} 句併到「${to.title}」後面？\n練習紀錄會跟著過去，「${l.title}」這課會拿掉。`)) { s.value = ''; return; }
  to.items.push(...l.items);
  if (l.sourceId && !to.sourceId) Object.assign(to, { sourceId: l.sourceId, sourceModified: l.sourceModified });
  db.lessons = db.lessons.filter(x => x !== l);
  save();
  openNext = to.id; renderLessons(); openNext = null;
  toast(`已併到「${to.title}」`);
});

// 專練：同一種的放在同一課（舊版每次專練都是新的一課）。打開 App、同步之後整理一次
// 合成最早那課（兩台各自整理，結果一樣），標題拿掉日期
function tidyLessons() {
  let changed = false;
  const first = new Map();
  db.lessons = db.lessons.filter(l => {
    if (!l.drill) return true;
    const t = l.title.replace(/（\d+\/\d+）$/, '');
    if (t !== l.title) { l.title = t; changed = true; }
    const f = first.get(l.drill);
    if (!f) { first.set(l.drill, l); return true; }
    f.items.push(...l.items);
    if (l.note) f.note = l.note;
    changed = true;
    return false;
  });
  return changed;
}
