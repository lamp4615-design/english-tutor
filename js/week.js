// 🎯 本週要教什麼：說（或打）一句，例如「下週教跳繩基本跳」，挑出約 15 句當「本週重點」
// 1. 先只看標題：從課文和雲端資料夾裡還沒匯入的教材，找出相關的幾課、幾份（不用先匯入）
// 2. 再讀那幾份的內容，跟課文裡的句子一起挑：老師口令優先，重複的、只有一兩個字的不要
// 3. 看過、勾選後才算數。還沒匯入的句子收進「🎯 主題名稱」這一課；其他句子都留著，只是排在後面
// 今天的練習（js/stats.js）、開車聽、情境對話都先用這些句子
// 存在 db.stats.week（跟著同步）：{ name, ids, at: 最後改的時間, since: 哪天開始的 }；不用了＝{ off: true, at }
const WEEK_N = 15, WEEK_MAX = 20, WEEK_LESSONS = 8, WEEK_FILES = 4, WEEK_LINES = 300, WEEK_TEXT = 12000, WEEK_OLD = 10;
const WEEK_FIND_PROMPT = `你是英文家教。學生接下來要用英文教一堂課（多半是台灣國小的雙語體育課），會告訴你要教什麼（可能是中文錄音，也可能是打字）。另外給你兩份清單，每行「編號｜標題」：「課文」是他已經有的，「教材」是雲端還沒匯入的檔案。
請：
- said：有錄音時，逐字寫下聽到的中文（繁體中文）；打字時照抄。聽不清楚就留空字串，其他給空陣列。
- topic：整理成簡短的主題名稱（2～10 個字，例如「跳繩基本跳」「長繩分組」），去掉「下週要教」這類的話。
- lessons：跟這堂課有關的課文編號，最有關的排前面，最多 ${WEEK_LESSONS} 個。
- files：跟這堂課有關的教材編號，最有關的排前面，最多 ${WEEK_FILES} 個。課程地圖、使用說明、課程規劃不要選。
- 只挑清單裡有的編號；同一種運動但教的是別的動作，排在後面；沒有關係的不要硬選。
只輸出 JSON：{"said":"","topic":"","lessons":[1],"files":[1]}`;
const WEEK_PICK_PROMPT = `你是英文家教。學生是老師，接下來要用英文教一堂課。給你主題、他課文裡的句子（每行「編號｜英文｜中文」），和幾份教材的內容。
請挑出這堂課最用得到的 ${WEEK_MAX} 句（真的沒那麼多就少一點），最重要的排前面：
- 老師在課堂上直接說的話優先（集合、安全、示範動作、練習口令、糾正、稱讚、分組、收操），約 16 句；學生會說的話約 4 句。
- 要跟這個主題有關，照順序涵蓋一堂課的流程，不要都集中在同一種。
- 挑短的、說得出口的完整句子（15 個英文字以內）。單字、標題、只有一兩個字的不要；意思差不多的只留一句。
- 課文裡有的：n 給編號，其他欄位留空，不要重抄。
- 只有教材裡有的：f 給第幾份教材，en 照教材原文一字不改（不要自己造句、不要合併），zh 給教材裡的繁體中文；教材沒有中文就自己翻，並把 tr 設成 true。
- who：老師說的給 "T"，學生說的給 "S"。
只輸出 JSON：{"picks":[{"n":0,"f":0,"en":"","zh":"","tr":false,"who":"T"}]}`;

let weekPick = null;     // 正在挑的：{ name, said, rows: [{ it, file, who }], sel: Set(句子 id), note, edit }
let weekBusy = '';       // 正在做哪一步（顯示在按鈕上）
let weekAsking = false;  // 已經有本週重點、正要換主題
let weekSelected = 0;    // 自選練習的選單已經切到哪一次設定的本週重點

const weekCur = () => { const w = db.stats.week; return w && !w.off && Array.isArray(w.ids) ? w : null; };
// 本週重點現在還在的句子（課文裡刪掉的就不算）
const weekItems = () => weekCur() ? weekCur().ids.map(findItem).filter(it => it && it.en && it.zh) : [];
const weekShort = en => enWords(en) <= 2;

// Gemini 挑的 → 候選句子。lines：給它看的課文句子；files：教材 [{ name, text }]；all：目前全部的句子
// 教材的句子要在那份文件裡真的找得到才收（不收 Gemini 自己造的）；課文已經有的就用課文那句，練習紀錄才會接下去
function weekRows(picks, lines, files, all) {
  const have = new Map(groupDups(all).map(g => [dupKey(g.it.en), g.it]));
  const texts = files.map(f => ` ${normEn(f.text)} `), seen = new Set(), rows = [];
  picks.forEach(p => {
    let it = lines[Number(p.n) - 1], file = '';
    if (it) it = have.get(dupKey(it.en)) || it;
    else {
      const k = Number(p.f) - 1, en = String(p.en || '').trim(), zh = String(p.zh || '').trim();
      if (!files[k] || !normEn(en) || !zh || !texts[k].includes(` ${normEn(en)} `)) return;
      it = have.get(dupKey(en));
      if (!it) { it = Object.assign(newItem(en, zh), { src: en }, p.tr === true ? { tr: true } : {}); file = files[k].name; }
    }
    const key = dupKey(it.en);
    if (seen.has(key) || weekShort(it.en)) return;
    seen.add(key);
    rows.push({ it, file, who: p.who === 'S' ? 'S' : 'T' });
  });
  return rows.filter(r => r.who === 'T').concat(rows.filter(r => r.who === 'S')).slice(0, WEEK_MAX);
}

// 雲端資料夾裡還沒匯入的檔案。有資料夾讀不到也繼續，用讀得到的挑，另外說一聲
async function weekFiles() {
  const urls = db.settings.folders || [];
  const gs = await Promise.all(urls.map(u => run('listDriveFiles', u).catch(() => null)));
  const done = new Set(db.lessons.map(l => l.sourceId).filter(Boolean));
  return { files: gs.filter(Boolean).flatMap(g => g.files).filter(f => !done.has(f.id)), missed: gs.filter(g => !g).length };
}

async function weekFind(text, audio) {
  if (weekBusy) return;
  weekSetBusy('看有哪些教材…');
  const all = everyItem(), notes = [];
  let name = text || '', said = text || '', lines = [];
  try {
    const { files, missed } = await weekFiles();
    if (missed) notes.push(`有 ${missed} 個雲端資料夾讀不到，這次沒有從那裡挑`);
    const lessons = db.lessons.filter(l => !l.drill && l.items.some(it => it.en && it.zh));
    if (!lessons.length && !files.length) { toast(missed ? '雲端資料夾讀不到，也還沒有課文，請稍後再試' : '還沒有課文，也沒有設定雲端資料夾，請先到「課文」設定'); return; }
    weekSetBusy('找相關的教材…');
    const titles = (label, a, key) => `【${label}】\n` + (a.map((x, i) => `${i + 1}｜${x[key]}`).join('\n') || '（沒有）');
    const r = await gemini(WEEK_FIND_PROMPT, `${audio ? '學生的錄音如下（中文）。' : `學生要教的：${text}`}\n\n${titles('課文', lessons, 'title')}\n\n${titles('教材', files, 'name')}`,
      audio || null, audio ? audioModel() : null);
    if (audio) said = String(r.said || '').trim();
    if (!said) { toast('沒有聽清楚，請再說一次要教什麼'); return; }
    name = String(r.topic || '').trim() || said;
    const at = (a, ns, max) => [...new Set(list(ns).map(n => a[Number(n) - 1]).filter(Boolean))].slice(0, max);
    const useL = at(lessons, r.lessons, WEEK_LESSONS), useF = at(files, r.files, WEEK_FILES);
    // 選到的課，加上別課裡直接有這幾個字的
    const pool = new Set(topicLocal(name, all).concat(useL.flatMap(l => l.items).filter(it => it.en && it.zh)));
    lines = groupDups([...pool]).map(g => g.it).filter(it => !weekShort(it.en)).slice(0, WEEK_LINES);
    if (useF.length) weekSetBusy(`讀 ${useF.length} 份教材…`);
    const docs = (await Promise.all(useF.map(f => run('getDriveText', f.id).then(d => ({ name: f.name, text: String(d.text || '').slice(0, WEEK_TEXT) }), () => null)))).filter(d => d && d.text.trim());
    if (docs.length < useF.length) notes.push(`有 ${useF.length - docs.length} 份教材讀不到，這次沒有從那裡挑`);
    if (!lines.length && !docs.length) { toast(`找不到跟「${name}」有關的課文或教材，換個說法再試`); return; }
    weekSetBusy('挑句子…');
    const p = await gemini(WEEK_PICK_PROMPT, `主題：${name}\n\n【課文裡的句子】\n${lines.map((it, i) => `${i + 1}｜${it.en}｜${it.zh}`).join('\n') || '（沒有）'}` +
      docs.map((d, i) => `\n\n【教材 ${i + 1}：${d.name}】\n${d.text}`).join(''));
    const rows = weekRows(list(p.picks), lines, docs, all);
    if (!rows.length) { toast(`沒有挑到適合「${name}」的句子，換個說法再試`); return; }
    openWeekPick(name, audio ? said : '', rows, notes);
  } catch (e) {
    // Gemini 連不上、額度用完：先用課文裡找得到的，不讓使用者白等
    const hit = lines.length ? lines : groupDups(topicLocal(name, all)).map(g => g.it).filter(it => !weekShort(it.en));
    if (!hit.length) { toast(e.message); return; }
    openWeekPick(name, audio ? said : '', hit.slice(0, WEEK_MAX).map(it => ({ it, file: '', who: '' })), notes.concat(`Gemini 沒有挑成功（${e.message}），先照課文順序列出來`));
  } finally {
    weekSetBusy('');
  }
}
function openWeekPick(name, said, rows, notes) {
  weekPick = { name, said, rows, note: notes.join('；'), sel: new Set(rows.slice(0, WEEK_N).map(r => r.it.id)) };
  renderWeek();
  $('#weekCard').scrollIntoView({ block: 'start' });
}
// 確認：還沒匯入的句子收進「🎯 主題」這一課，全部勾選的變成本週重點
function weekKeep() {
  const p = weekPick, rows = p.rows.filter(r => p.sel.has(r.it.id));
  if (!rows.length) return;
  const have = new Map(groupDups(everyItem()).map(g => [dupKey(g.it.en), g.it])), add = [];
  const ids = rows.map(r => {
    if (findItem(r.it.id)) return r.it.id;
    const h = have.get(dupKey(r.it.en));   // 挑的時候另一台剛好同步進來一樣的句子
    if (h) return h.id;
    add.push(r.it);
    return r.it.id;
  });
  if (add.length) {
    const title = '🎯 ' + p.name;
    let l = db.lessons.find(x => x.week && x.title === title);
    if (!l) { l = { id: uid(), title, created: Date.now(), week: true, items: [] }; db.lessons.push(l); }
    l.items.push(...add);
  }
  const now = Date.now(), old = weekCur();
  db.stats.week = { name: p.name, ids: [...new Set(ids)], at: now, since: p.edit && old ? old.since || old.at : now };
  weekPick = null; weekAsking = false;
  $('#weekText').value = '';
  save();
  renderSetup();
  $('#weekCard').scrollIntoView({ block: 'center' });
  toast(`本週重點「${p.name}」${rows.length} 句，開車聽和今天的練習都先用這些`);
}

function weekSetBusy(s) {
  weekBusy = s;
  ['#weekMic', '#weekSend', '#weekType', '#weekText'].forEach(x => $(x).disabled = !!s);
  if (!rec) $('#weekMic').textContent = s || WEEK_REC.label;
}
function renderWeek() {
  const w = weekCur(), its = weekItems(), on = its.length > 0, p = weekPick;
  $('#weekNow').classList.toggle('hidden', !on || !!p);
  $('#weekAsk').classList.toggle('hidden', !!p || (on && !weekAsking));
  if (on) {
    const days = Math.floor((Date.now() - (w.since || w.at)) / DAY), n = f => its.filter(f).length;
    $('#weekNow').innerHTML = `<div><b class="w">${esc(w.name)}</b>（${its.length} 句）</div>
      <div class="muted">練過 ${n(it => it.attempts > 0)} 句・開車聽過 ${n(it => it.heardAt)} 句。今天的練習會先出這些。</div>
      <div class="muted" id="weekPrep"></div>
      ${days >= WEEK_OLD && !weekAsking ? `<div class="muted">這是 ${days} 天前選的，教完了就按「換主題」。</div>` : ''}
      <div class="actions"><button class="btn primary" data-week-car>🚗 開車聽這 ${its.length} 句</button><span class="grow"></span>
        <button class="btn small" data-week-edit>看句子</button>${weekAsking ? '<button class="btn small" data-week-back>不換了</button>' : '<button class="btn small" data-week-change>換主題</button>'}
        <button class="btn small" data-week-off>✕ 不用了</button></div>`;
    showPrep();
    weekPrep();
  }
  const box = $('#weekBox');
  box.classList.toggle('hidden', !p);
  if (!p) { box.innerHTML = ''; return; }
  const nsel = p.rows.filter(r => p.sel.has(r.it.id)).length, nnew = p.rows.filter(r => r.file).length;
  box.innerHTML = `<h3 class="sub">🎯 ${esc(p.name)}</h3>
    <p class="muted">${p.said && p.said !== p.name ? `聽到：「${esc(p.said)}」・` : ''}${p.edit ? '不想練的取消勾選。' : `挑了 ${p.rows.length} 句${nnew ? `，其中 ${nnew} 句來自還沒匯入的教材` : ''}。${p.rows.length > WEEK_N ? `先勾前 ${WEEK_N} 句，後面的是備選。` : ''}`}</p>
    ${p.note ? `<p class="muted">⚠️ ${esc(p.note)}。</p>` : ''}
    ${p.rows.map(r => { const l = lessonOf(r.it), on = p.sel.has(r.it.id);
      return `<label class="gone tp${on ? '' : ' off'}"><input type="checkbox" data-week-sel="${r.it.id}"${on ? ' checked' : ''}>
        <span class="grow"><span class="e">${esc(r.it.en)}</span><span class="muted">${esc(r.it.zh)}・${r.who === 'S' ? '學生說・' : ''}${r.file ? '☁️ ' + esc(r.file) : esc(l ? l.title : '')}${r.it.attempts ? `・練過 ${r.it.attempts} 次` : ''}</span>
        ${r.file && r.it.tr ? '<span class="flag">中文是 Gemini 翻的，看一下對不對</span>' : ''}</span>
        <button class="speak" data-say="${esc(r.it.en)}" title="聽英文">🔊</button></label>`; }).join('')}
    <div class="actions draft-go"><button class="btn primary" data-week-ok${nsel ? '' : ' disabled'}>✓ 本週就練這 ${nsel} 句</button><span class="grow"></span><button class="btn" data-week-cancel>取消</button></div>`;
}

// ---------- 🔊 先把本週的語音備好 ----------
// 選好本週重點、打開 App 時在背景一句一句備，存在這台裝置，車上訊號差也能播。已經備好的不會重做
// 知道是用行動網路時先不自動備（約 4 MB），讓使用者自己按。開始開車聽就停（車上會自己載），結束後再接著備
let prep = null;   // 這次打開 App 備的狀況：{ key, total, ready, run, note }
const prepWait = sec => new Promise(r => setTimeout(r, sec * 1000));
async function weekPrep(force) {
  const its = weekItems(), twice = (db.settings.car || {}).twice !== false;
  if (!its.length || !loaded || car || !('caches' in window)) return;
  const key = JSON.stringify([twice, its.map(it => [it.zh, it.en])]);
  if (prep && prep.key === key && (prep.run || !force)) return;
  const p = prep = { key, total: 0, ready: 0, run: true, note: '' }, alive = () => prep === p && !car;
  try {
    const todo = [];
    for (const it of its) { if (await carReady(it, twice)) p.ready++; else todo.push(it); }
    p.total = its.length;
    const net = navigator.connection || {};
    if (todo.length && !force && (net.type === 'cellular' || net.saveData)) { p.note = '現在是行動網路，先不自動下載'; return; }
    let bad = 0;
    for (const it of todo) {
      for (let again = false; alive(); again = true) {
        showPrep();
        try { await Promise.all(carVoices(it, twice).map(a => voiceData(...a))); p.ready++; p.note = ''; break; }
        catch (e) {
          const quota = /額度/.test(e.message);
          if (again) {
            if (/語音產生失敗/.test(e.message)) { bad++; p.note = ''; break; }   // 只有這句不行：先跳過，備其他的
            p.note = quota ? '語音額度暫時用完了，晚點再接著備' : e.message;
            return;
          }
          // 後端分不出是「一分鐘內太多次」還是「今天用完了」：先休息一下再試一次
          p.note = quota ? '產生得太快，休息 1 分鐘再繼續' : '連線不穩，等一下再試';
          showPrep();
          await prepWait(quota ? 60 : 5);
        }
      }
      if (!alive()) return;
    }
    if (bad) p.note = `有 ${bad} 句產生失敗`;
  } finally {
    p.run = false;
    if (prep === p) { if (car) prep = null; else showPrep(); }
  }
}
function showPrep() {
  const el = $('#weekPrep'), p = prep;
  if (!el) return;
  el.innerHTML = !p || !p.total ? '' : p.ready >= p.total ? '🔊 語音都備好了，車上訊號差也能聽。'
    : `🔊 語音備好 ${p.ready} / ${p.total} 句${p.run ? '，備完前請先不要關掉 App' : ''}${p.note ? `（${esc(p.note)}）` : ''}` + (p.run ? '' : ' <button class="btn small" data-week-prep>現在備好</button>');
}

// 錄音：說要教什麼（中文）
const WEEK_REC = { btn: '#weekMic', label: '🎤 說要教什麼', lock: ['#weekType', '#weekSend', '#weekText'], get auto() { return autoRec(); },
  onBlob: async b => {
    try { weekFind(null, { mime: 'audio/wav', data: await blobToWavBase64(b) }); } catch (e) { toast(e.message); }
  } };
$('#weekMic').onclick = () => {
  if (rec) { stopRecording(); return; }
  if (weekBusy) return;
  unlockVoice(); wakeAudio(); voicePlayer.pause();
  startRecording(WEEK_REC);
};
$('#weekType').onclick = () => {
  if (rec) cancelRecording();
  ['#weekText', '#weekSend'].forEach(s => $(s).classList.remove('hidden'));
  $('#weekType').classList.add('hidden');
  $('#weekText').focus();
};
$('#weekSend').onclick = () => {
  const t = $('#weekText').value.trim();
  if (!t) { toast('請先輸入要教什麼，例如：下週教跳繩基本跳'); return; }
  weekFind(t, null);
};
$('#weekText').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); $('#weekSend').click(); } });

$('#weekCard').addEventListener('click', e => {
  const say = e.target.closest('[data-say]');
  if (say) { e.preventDefault(); playVoice(say, say.dataset.say); return; }
  const b = e.target.closest('button');
  if (!b || weekBusy) return;
  const on = k => b.hasAttribute('data-week-' + k);
  if (on('ok')) weekKeep();
  else if (on('cancel')) { weekPick = null; renderWeek(); }
  else if (on('prep')) weekPrep(true);
  else if (on('car')) startCar(rotate(weekItems(), 'heardAt'));
  else if (on('change') || on('back')) { if (rec) cancelRecording(); weekAsking = on('change'); renderWeek(); }
  else if (on('edit')) {
    const its = weekItems();
    weekPick = { name: weekCur().name, said: '', note: '', edit: true, rows: its.map(it => ({ it, file: '', who: '' })), sel: new Set(its.map(it => it.id)) };
    renderWeek();
  } else if (on('off')) {
    if (!confirm(`不用「${weekCur().name}」當本週重點了？\n句子和練習紀錄都會留在課文裡。`)) return;
    db.stats.week = { off: true, at: Date.now() };   // 留著時間：另一台同步時才知道是後來取消的
    weekAsking = false;
    save();
    renderSetup();
  }
});
$('#weekBox').addEventListener('change', e => {
  const id = e.target.dataset.weekSel;
  if (!id || !weekPick) return;
  e.target.checked ? weekPick.sel.add(id) : weekPick.sel.delete(id);
  renderWeek();
});
