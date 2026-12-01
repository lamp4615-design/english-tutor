// 課文：手動貼上、雲端硬碟匯入、編輯
// ---------- 課文 ----------
$('#addBtn').onclick = async () => {
  const text = $('#newText').value.trim();
  if (!text) { toast('請先貼上課文內容'); return; }
  const btn = $('#addBtn');
  btn.disabled = true; btn.textContent = 'Gemini 整理中…';
  try {
    const items = await extractItems(text, (done, total) => { btn.textContent = progressLabel(done, total); });
    const title = $('#newTitle').value.trim() || '課文 ' + (db.lessons.length + 1);
    db.lessons.push({ id: uid(), title, created: Date.now(), items });
    save();
    $('#newTitle').value = ''; $('#newText').value = '';
    toast(`已整理出 ${items.length} 句，可以開始練習了`);
    renderLessons();
  } catch (e) {
    toast(e.message);
  } finally {
    btn.disabled = false; btn.textContent = '用 Gemini 整理成練習句';
  }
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
      .filter(x => x && x.en && x.zh).map(x => ({ en: String(x.en).trim(), zh: String(x.zh).trim() }));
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
  return joinParts(results).map(x => newItem(x.en, x.zh));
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
const normEn = s => String(s || '').toLowerCase().replace(/[’‘]/g, "'").replace(/[^a-z0-9']+/g, ' ').trim();
// extra：這句從哪裡來（from）、對話當下的情境（scene，之後可以直接出情境反應題）。課文或我的句子裡已經有一樣的英文就不加，回傳 null
function addMine(en, zh, extra = {}) {
  en = String(en || '').trim(); zh = String(zh || '').trim();
  if (!en || !zh || allItems('all').some(it => normEn(it.en) === normEn(en))) return null;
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
  const old = db.lessons.find(x => x.sourceId === id);
  if (old && !confirm(`重新匯入「${old.title}」？\n句子會依檔案內容更新，相同英文句子的練習紀錄會保留。`)) return;
  document.querySelectorAll('[data-import]').forEach(x => x.disabled = true);
  b.textContent = '讀取檔案…';
  try {
    const f = await run('getDriveText', id);
    if (!f.text.trim()) throw new Error('這個檔案是空的');
    b.textContent = 'Gemini 整理中…';
    const items = await extractItems(f.text, (done, total) => { b.textContent = progressLabel(done, total); });
    if (old) {
      // 英文一樣的句子沿用舊的練習紀錄
      const prev = new Map(old.items.map(it => [it.en.toLowerCase(), it]));
      old.items = items.map(it => {
        const p = prev.get(it.en.toLowerCase());
        return p ? { ...p, zh: it.zh } : it;
      });
      old.sourceModified = f.modified;
      toast(`已更新「${old.title}」，共 ${items.length} 句`);
    } else {
      db.lessons.push({ id: uid(), title: f.title, created: Date.now(), items, sourceId: id, sourceModified: f.modified });
      toast(`已匯入「${f.title}」，共 ${items.length} 句`);
    }
    save();
    renderLessons();
  } catch (err) {
    toast(err.message);
  } finally {
    renderDrive();
  }
});
function renderLessons() {
  const list = $('#lessonList');
  if (!db.lessons.length) { list.innerHTML = ''; return; }
  // 重畫時保留展開中的課文（背景同步、改一句之後都會重畫，不要每次都收起來）
  const open = new Set([...list.querySelectorAll('details[open]')].map(d => d.dataset.lesson));
  list.innerHTML = db.lessons.slice().reverse().map(l => {
    const done = l.items.filter(it => it.attempts > 0).length;
    const wrong = l.items.filter(it => it.attempts > 0 && it.last !== 'correct').length;
    return `<details class="card" data-lesson="${l.id}"${open.has(l.id) ? ' open' : ''}>
      <summary class="lesson-head"><span class="t">${esc(l.title)}</span>
        <span class="muted">⭐ ${levelCounts(l.items)[3]}／${l.items.length} 句・練過 ${done}・錯題 ${wrong}</span>${levelBar(l.items)}</summary>
      <div class="overflow" style="margin-top:12px"><table>
        <tr><th>中文</th><th>英文</th><th style="width:70px">紀錄</th><th style="width:40px"></th></tr>
        ${l.items.map(it => `<tr data-item="${it.id}">
          <td><input type="text" data-f="zh" value="${esc(it.zh)}"></td>
          <td><input type="text" data-f="en" value="${esc(it.en)}"></td>
          <td class="muted">${it.attempts ? `${it.correct}/${it.attempts}` : '—'}</td>
          <td><button class="btn small" data-del-item title="刪除">✕</button></td></tr>`).join('')}
      </table></div>
      <div class="actions">
        <button class="btn small" data-add-item>＋ 新增句子</button>
        <button class="btn small" data-rename>改標題</button>
        <button class="btn small" data-reset>清除練習紀錄</button>
        <span class="grow"></span>
        <button class="btn small" data-del-lesson>刪除這篇</button>
      </div></details>`;
  }).join('');
}
function findLesson(el) { return db.lessons.find(l => l.id === el.closest('[data-lesson]').dataset.lesson); }
$('#lessonList').addEventListener('change', e => {
  const f = e.target.dataset.f; if (!f) return;
  const l = findLesson(e.target), it = l.items.find(x => x.id === e.target.closest('[data-item]').dataset.item);
  it[f] = e.target.value.trim();
  if (f === 'en') { delete it.scene; delete it.vary; }   // 英文改了，原本的情境、換句話說可能對不上，下次重新設計
  save(); toast('已更新');
});
$('#lessonList').addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  const l = findLesson(b);
  if (b.hasAttribute('data-del-item')) {
    // 剛整理出來、還沒練過的句子直接刪（整理完常要刪好幾句）；練過的要確認，手機上按錯 ✕ 紀錄就沒了
    const it = l.items.find(x => x.id === b.closest('[data-item]').dataset.item);
    if (it && it.attempts > 0 && !confirm(`刪除「${it.en || it.zh}」？\n這句練過 ${it.attempts} 次，練習紀錄會一起刪掉。`)) return;
    l.items = l.items.filter(x => x !== it);
  } else if (b.hasAttribute('data-add-item')) {
    l.items.push(newItem('', ''));
  } else if (b.hasAttribute('data-rename')) {
    const t = prompt('新標題', l.title); if (!t) return; l.title = t.trim();
  } else if (b.hasAttribute('data-reset')) {
    if (!confirm('清除「' + l.title + '」的練習紀錄？句子會保留。')) return;
    l.items = l.items.map(it => newItem(it.en, it.zh));
  } else if (b.hasAttribute('data-del-lesson')) {
    if (!confirm('刪除「' + l.title + '」和它的練習紀錄？')) return;
    db.lessons = db.lessons.filter(x => x !== l);
  } else return;
  db.lessons.forEach(x => x.items = x.items.filter(it => it.en || it.zh || b.hasAttribute('data-add-item')));
  save();
  renderLessons();
});
