// 設定、備份、安裝到桌面、啟動（要最後載入）
// ---------- 設定與備份 ----------
function renderSettings() {
  const c = getConn();
  $('#apiUrl').value = c.url || '';
  $('#apiToken').value = c.token || '';
  $('#apiKey').value = '';
  $('#apiKey').placeholder = hasKey ? '已設定（要更換才需要重新輸入）' : '尚未設定';
  $('#model').value = db.settings.model || DEFAULT_MODEL;
  $('#audioMode').value = AUDIO_MODELS[db.settings.audioMode] ? db.settings.audioMode : 'detail';
  $('#goal').value = String(goal());
  $('#todayType').value = todayType();
  $('#autoRec').value = autoRec() ? '1' : '0';
  $('#rtTarget').value = String(rtTarget());
  renderPerf();
}
// 口說練習的設定：選了就生效，不用另外按儲存
$('#todayType').onchange = () => { db.settings.todayType = $('#todayType').value; save(); toast('已更新：首頁的今天練習'); };
$('#autoRec').onchange = () => { db.settings.autoRec = $('#autoRec').value === '1'; save(); toast(autoRec() ? '已改成自動錄音' : '已改成手動錄音'); };
$('#rtTarget').onchange = () => { db.settings.rtTarget = +$('#rtTarget').value; save(); toast(rtTarget() ? `開口目標：${rtTarget()} 秒` : '開口時間不限時'); };
const PERF_NAMES = { loadData: '讀取雲端資料（背景）', saveData: '存到雲端（背景，不用等）', tts: '語音（第一次，經過雲端）', 'tts:zh': '中文語音（開車聽）',
  'tts（這台裝置）': '語音（已存在這台裝置）', listDriveFiles: '讀取雲端硬碟資料夾', getDriveText: '讀取課文檔案', setApiKey: '儲存金鑰' };
function perfName(k) {
  if (!k.startsWith('gemini:')) return PERF_NAMES[k] || k;
  const m = k.slice(7);
  return m === AUDIO_MODELS.detail ? `Gemini 錄音分析（${m}）` : `Gemini 批改、出題、對話（${m}）`;
}
function renderPerf() {
  const rows = Object.entries(perf).filter(([, a]) => a.length);
  $('#perfList').innerHTML = rows.length
    ? `<table><tr><th>步驟</th><th>次數</th><th>平均</th><th>最久</th></tr>${rows.map(([k, a]) =>
      `<tr><td>${esc(perfName(k))}</td><td>${a.length}</td><td>${(a.reduce((x, y) => x + y, 0) / a.length / 1000).toFixed(1)} 秒</td><td>${(Math.max(...a) / 1000).toFixed(1)} 秒</td></tr>`).join('')}</table>`
    : '<p class="muted">還沒有紀錄，練習幾題後再回來看。</p>';
}
$('#goal').onchange = () => { db.stats.goal = +$('#goal').value; save(); toast('每日目標已更新'); };
async function saveSettings() {
  const key = $('#apiKey').value.trim();
  if (key) { hasKey = await run('setApiKey', key); $('#apiKey').value = ''; }
  db.settings.model = $('#model').value.trim() || DEFAULT_MODEL;
  db.settings.audioMode = $('#audioMode').value;
  save();
  renderSettings();
}
$('#saveSettings').onclick = async () => {
  try { await saveSettings(); toast('已儲存'); } catch (e) { toast(e.message); }
};
$('#testBtn').onclick = async () => {
  const btn = $('#testBtn'); btn.disabled = true; btn.textContent = '測試中…';
  try {
    await saveSettings();
    await gemini('只輸出 JSON。', '回傳 {"ok":true}');
    toast('連線成功！可以開始使用了');
  } catch (e) { toast(e.message); }
  finally { btn.disabled = false; btn.textContent = '測試連線'; }
};
$('#exportBtn').onclick = () => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(db, null, 1)], { type: 'application/json' }));
  a.download = '英文家教備份-' + new Date().toISOString().slice(0, 10) + '.json';
  a.click();
  // iPhone Safari 下載要一點時間，馬上收回網址會下載失敗
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
};
// 匯入備份預設「合併」：目前的資料都留著，不會因為匯入舊備份就把新練的蓋掉
// 「整份取代」是還原用的，另外一個按鈕，而且要再確認一次
let importReplace = false;
$('#importBtn').onclick = () => { importReplace = false; $('#importFile').click(); };
$('#replaceBtn').onclick = () => { importReplace = true; $('#importFile').click(); };
$('#importFile').onchange = async e => {
  const file = e.target.files[0]; e.target.value = '';
  if (!file) return;
  try {
    let d;
    try { d = JSON.parse(await file.text()); } catch (x) { throw new Error('這不是英文家教的備份檔（要選 .json 檔）'); }
    if (!d || !Array.isArray(d.lessons)) throw new Error('這不是英文家教的備份檔');
    const lessons = d.lessons.filter(l => l && Array.isArray(l.items));
    lessons.forEach(l => { if (!l.id) l.id = uid(); l.items.forEach(it => { if (!it.id) it.id = uid(); }); });
    const n = lessons.length, sentences = lessons.reduce((s, l) => s + l.items.length, 0);
    if (importReplace) {
      if (!confirm(`用備份（${n} 篇課文、${sentences} 句）取代目前全部的課文和練習紀錄？\n\n目前的資料會被蓋掉。不確定的話，先按「取消」，再按「匯出備份」留一份。`)) return;
      db.lessons = lessons;
      if (d.stats && d.stats.days) db.stats = d.stats;
      save(); toast(`已用備份取代：${n} 篇課文`);
      return;
    }
    if (!confirm(`把備份的 ${n} 篇課文（${sentences} 句）合併進來？\n\n目前的課文和練習紀錄都會留著；同一句兩邊都練過，用比較新的紀錄。`)) return;
    const keepSettings = db.settings, keepGoal = db.stats.goal, before = db.lessons.length;
    mergeData(db, { lessons, settings: {}, stats: d.stats || {} }, null);
    db.settings = keepSettings;   // 舊備份的設定（例如舊的模型名稱）不要蓋掉現在的
    if (keepGoal !== undefined) db.stats.goal = keepGoal;
    save();
    const added = db.lessons.length - before;
    toast(added ? `合併完成：新增 ${added} 篇課文，原本的都還在` : '合併完成：備份裡的課文原本就有了，已更新練習紀錄');
  } catch (err) { toast('匯入失敗：' + err.message); }
};

$('#connectBtn').onclick = async () => {
  const url = $('#apiUrl').value.trim(), token = $('#apiToken').value.trim();
  if (!/^https:\/\/script\.google(usercontent)?\.com\/.+/.test(url)) { toast('後端網址要是 https://script.google.com/macros/s/.../exec'); return; }
  if (!token) { toast('請輸入通行碼'); return; }
  setConn({ url, token });
  const btn = $('#connectBtn'); btn.disabled = true; btn.textContent = '連線中…';
  if (await connect()) toast('連線成功');
  btn.disabled = false; btn.textContent = '連線';
};

// 讀取雲端資料；還沒讀到之前不存檔，避免空資料蓋掉雲端
// 打開 App：這台裝置有上次的資料就先顯示，馬上能用；雲端的資料在背景讀，有更新再換上
async function connect() {
  const cached = readCache();
  if (cached) { applyData(Object.assign({ base: null }, cached)); startUI(); }
  else $('#loading').classList.remove('hidden');
  return syncFromServer(!!cached);
}
function startUI() {
  $('#loading').classList.add('hidden');
  $('#folderUrls').value = (db.settings.folders || []).join('\n');
  driveGroups = null;
  showTab(hasKey ? 'practice' : 'settings');
}
async function syncFromServer(quick) {
  let d;
  try {
    d = await run('loadData');
  } catch (e) {
    $('#loading').classList.add('hidden');
    if (quick) {
      toast('暫時連不到雲端，先用這台裝置上次的資料，稍後會自動同步');
      setTimeout(() => syncFromServer(true), 15000);
      return true;
    }
    showTab('settings');
    toast(e.message);
    return false;
  }
  if (!quick) {
    dirty = false;
    applyData(d);
    startUI();
  } else if (d.rev !== rev) {
    // 雲端比這台裝置新（別的裝置練過）：合併，這台剛練的也留著；練習中的題目不受影響
    mergeRemote(d);
    if (!session && !car && !chat) refreshTab();
  } else hasKey = d.hasKey;
  loaded = true;
  if (tidyLessons()) dirty = true;   // 舊版留下的一次一課的專練，合成一種一課
  cacheData();
  if (dirty) save();
  else if (!session) renderToday();   // 讀到雲端後才能寫教練信
  weekPrep();   // 本週的語音沒備完的接著備（上面重畫首頁時還沒算載入好，要在這裡叫）
  return true;
}

// ---------- 安裝到手機桌面 ----------
const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
let installPrompt = null;
function renderInstall() {
  $('#installCard').classList.toggle('hidden', standalone());
  $('#installActions').classList.toggle('hidden', !installPrompt);
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  $('#installHow').textContent = installPrompt ? '按下面的「安裝」，桌面就會出現英文家教的圖示。'
    : ios ? '用 Safari 打開這個網頁，按下方的「分享」按鈕（方框加向上箭頭），往下找「加入主畫面」，再按「加入」。'
    : '打開瀏覽器右上角的選單（⋮），選「安裝應用程式」或「加到主畫面」。';
}
addEventListener('beforeinstallprompt', e => { e.preventDefault(); installPrompt = e; renderInstall(); });
addEventListener('appinstalled', () => { installPrompt = null; renderInstall(); toast('已安裝，之後可以從桌面圖示打開'); });
$('#installBtn').onclick = async () => {
  if (!installPrompt) return;
  installPrompt.prompt();
  await installPrompt.userChoice;
  installPrompt = null;
  renderInstall();
};
renderInstall();
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});

if (getConn().token) connect();
else { $('#loading').classList.add('hidden'); showTab('settings'); }
