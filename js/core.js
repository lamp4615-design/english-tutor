// 共用：常數、連線後端、存檔、Gemini 提示詞、分頁
const $ = s => document.querySelector(s);
const DAY = 864e5;
const INTERVALS = [0, 1, 2, 4, 7, 15, 30];
const VERDICT = { correct: '完全正確', partial: '意思對，但有錯', wrong: '意思不對' };
// lite 版批改約 1～2 秒；完整版常忙線，要重試很久
const DEFAULT_MODEL = 'gemini-3.5-flash-lite';
const OLD_DEFAULT_MODELS = ['gemini-3.5-flash', 'gemini-flash-latest'];
const DEFAULT_API_URL = 'https://script.google.com/macros/s/AKfycbxHlvAinyEKuBxo2rwCAnjzetTUu9JFrPw9Wtrp9wAPpFpsRVtKWjiqhyI_VL5QTfUV/exec';
const CONN_KEY = 'english-tutor.conn';
const DATA_KEY = 'english-tutor.data';   // 上次的資料存在這台裝置，打開時先用，不用等雲端
const MAX_REC_SEC = 30;

let db = { lessons: [], settings: {}, stats: { days: {} } };
let rev = 0, hasKey = false, loaded = false;
let session = null;   // { queue, i, results, hints, answered, recUrl }
let rec = null;       // { recorder, stream, timer }
let driveGroups = null;   // [{ folderName, files, error }]，null 代表還沒讀過

// 後端網址和通行碼只記在這個瀏覽器
function getConn() {
  let c = {};
  try { c = JSON.parse(localStorage.getItem(CONN_KEY)) || {}; } catch (e) {}
  return { url: c.url || DEFAULT_API_URL, token: c.token || '' };
}
function setConn(c) {
  try { localStorage.setItem(CONN_KEY, JSON.stringify(c)); } catch (e) { toast('這個瀏覽器無法記住設定'); }
}

// 呼叫 Code.gs 的函式。Content-Type 用 text/plain，才不會被瀏覽器擋（CORS 預檢）
// 記錄每種呼叫花了多久（設定頁的「等待時間」），找出哪一步最慢
const perf = {};
function logPerf(name, ms) {
  const a = perf[name] || (perf[name] = []);
  a.push(ms);
  if (a.length > 20) a.shift();
}
async function run(fn, ...args) {
  const t0 = performance.now();
  const r = await callBackend(fn, args);
  logPerf(fn === 'gemini' ? 'gemini:' + args[2] : fn === 'tts' && args[2] === 'zh' ? 'tts:zh' : fn, performance.now() - t0);
  return r;
}
async function callBackend(fn, args) {
  const { url, token } = getConn();
  if (!url || !token) throw new Error('請先到「設定」填寫後端網址和通行碼');
  const slow = e => { if (e.name === 'TimeoutError') throw new Error('連線太慢，語音沒有載完'); };
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ token, fn, args }),
      // 訊號差時連線可能一直掛著：語音等 1 分鐘就放棄，之後再要一次。存檔不能這樣做：雲端可能其實存好了，重存會重複計算
      signal: fn === 'tts' && window.AbortSignal && AbortSignal.timeout ? AbortSignal.timeout(60000) : undefined
    });
  } catch (e) {
    slow(e);
    throw new Error('連不到後端，請檢查網路，或確認 Apps Script 部署的存取權是「任何人」');
  }
  let d;
  try { d = await res.json(); }
  catch (e) { slow(e); throw new Error('後端回應格式不對，請確認後端網址是結尾 /exec 的網址，且存取權是「任何人」'); }
  if (!d.ok) throw new Error(d.error);
  return d.result;
}

function parseData(json) {
  const parsed = JSON.parse(json || '{}');
  const d = { lessons: Array.isArray(parsed.lessons) ? parsed.lessons : [], settings: parsed.settings || {}, stats: parsed.stats || {} };
  if (!d.stats.days) d.stats.days = {};
  if (!d.settings.model || OLD_DEFAULT_MODELS.includes(d.settings.model)) d.settings.model = DEFAULT_MODEL;
  return d;
}
// base：上次跟雲端同步時資料的摘要（js/sync.js），合併時用來分辨「這台多練的」和「另一台改的」
// 從雲端讀來的資料，base 就是它自己；從這台裝置快取讀的，用快取裡存的 base（舊版快取沒有＝null）
let base = null;
function applyData(d) {
  db = parseData(d.json);
  base = 'base' in d ? d.base : syncBase(db);
  rev = d.rev; hasKey = d.hasKey;
}
// 雲端有別的裝置存過的新版本：合併進目前的 db，不換掉 db 物件，練習中的題目才不會跟資料脫鉤
function mergeRemote(d) {
  const remote = parseData(d.json);
  mergeData(db, remote, base);
  base = syncBase(remote);
  rev = d.rev; hasKey = d.hasKey;
}

function cacheData() {
  try { localStorage.setItem(DATA_KEY, JSON.stringify({ json: JSON.stringify(db), rev, hasKey, base })); } catch (e) {}
}
function readCache() {
  try { const c = JSON.parse(localStorage.getItem(DATA_KEY)); return c && c.json ? c : null; } catch (e) { return null; }
}

// 存檔：等使用者停下來 0.6 秒再一次寫進雲端；同時間只送一筆
// 還沒跟雲端同步好之前（先用這台裝置上次的資料時）只記下「有改過」，同步好再一起存
let saveTimer = null, retryTimer = null, saving = false, dirty = false, failed = false;
function save() {
  dirty = true;
  cacheData();
  if (!loaded) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 600);
}
async function flush() {
  if (saving || !dirty) return;
  saving = true; dirty = false; failed = false;
  try {
    const sent = JSON.stringify(db);
    const r = await run('saveData', sent, rev);
    if (r.ok) { rev = r.rev; base = syncBase(JSON.parse(sent)); cacheData(); }
    else {
      // 其他裝置剛存過：把雲端的新資料合併進來，再存回去（這台剛練的紀錄不會被丟掉）
      mergeRemote(await run('loadData'));
      dirty = true;
      cacheData();
      if (!session && !car && !chat) refreshTab();
    }
  } catch (e) {
    // 失敗時只排一次 5 秒後重試；不能走 save()，否則離線時每 0.6 秒就重試一次，重試還會越疊越多
    dirty = true;
    failed = true;
    toast('雲端儲存失敗，稍後會再試：' + e.message);
    clearTimeout(retryTimer);
    retryTimer = setTimeout(flush, 5000);
  } finally {
    saving = false;
    if (dirty && !failed) save();
  }
}
window.addEventListener('beforeunload', e => { if (dirty || saving) { e.preventDefault(); e.returnValue = ''; } });
function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
function esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
let toastTimer;
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 3500);
}

// ---------- Gemini ----------
function gemini(system, user, audio, model) {
  if (!hasKey) return Promise.reject(new Error('請先到「設定」輸入 Gemini API 金鑰'));
  return run('gemini', system, user, model || db.settings.model || DEFAULT_MODEL, audio || null);
}
// 錄音分析：仔細＝3.8 Flash（聽得出語調平淡等細節）；快速＝lite 版（約 3 秒）。3.8 忙線時後端會自動改用 lite
const AUDIO_MODELS = { detail: 'gemini-3.8-flash', fast: DEFAULT_MODEL };
function audioModel() { return AUDIO_MODELS[db.settings.audioMode] || AUDIO_MODELS.detail; }

const EXTRACT_PROMPT = `你會收到一篇雙語（英文＋中文）課程內容。請抽出適合做「看中文、說英文」練習的英文句子，並配上對應的中文。
規則：
- 以完整句子為單位；超過 25 個字的長句可依子句切開。
- 標題、頁碼、說明文字可略過；有意義的片語可保留。
- 英文保持原文，不要改寫。
- 有對應中文就用課文的中文，tr 給 false；課文裡沒有這句的中文，請翻成自然的繁體中文，tr 給 true（學生會再檢查你翻的）。
- 依課文順序。
- 長課文會分段送來：內容如果標成【前文】【要整理的內容】【後文】，只從【要整理的內容】抽句子；前文、後文只用來找對應的中文翻譯。
只輸出 JSON 陣列：[{"en":"...","zh":"...","tr":false}]`;

const GRADE_RULES = `- 標準是「意思正確，而且英文文法正確、自然」，不要求跟課文原句一模一樣。學生的說法若也正確自然，verdict 給 correct，並在 note 說明跟原句的差別。
- 忽略大小寫和句尾標點。
- verdict：correct＝意思正確且沒有文法錯誤；partial＝意思大致對，但有文法、用字錯誤或漏掉部分內容；wrong＝意思不對或幾乎沒答。
- errors：逐一列出錯誤。type 從這些選一個：文法、時態、用字、拼字、冠詞、介系詞、單複數、語序、漏字、意思錯誤、其他。wrong＝學生說錯的片段，fix＝修正後的片段，explain＝用繁體中文說明為什麼錯，rule＝一句話的文法規則（台灣學生好記的說法），example＝另一個套用同規則的英文例句。
- corrected：保留學生原本的說法，只改掉錯的地方後的完整句子。全對就和學生答案相同。
- natural：1～2 個母語人士在日常對話中更常用的說法（跟課文原句、corrected 都不同的才列，沒有就給空陣列）。
- good：一句繁體中文，具體說出學生這次做對的地方（例如時態用對、單字選得好、句型完整），讓他知道哪些已經會了；幾乎沒答就留空。
- note：一兩句繁體中文總評，語氣像鼓勵人的家教。`;

const GRADE_JSON = `"verdict":"correct|partial|wrong","good":"","errors":[{"type":"","wrong":"","fix":"","explain":"","rule":"","example":""}],"corrected":"","natural":[""],"note":""`;

const GRADE_PROMPT = `你是英文家教，學生是台灣的成人學習者。學生看中文，用英文寫出意思。請批改學生的英文，給具體、可以照著改的回饋。
規則：
${GRADE_RULES}
- 學生可能用手機鍵盤語音輸入，若明顯是語音辨識的同音字問題，在 note 提醒即可，不算錯。
只輸出 JSON：{${GRADE_JSON}}`;

// 發音問題的類型：固定幾種，才能每天累計、看趨勢、針對最常錯的音專練。tip＝台灣學生好懂的發音方法（專練時放在題目上方）
const PRON_CATS = {
  'th': '舌尖輕放在上下門牙中間吹氣（think 不出聲、this 要出聲），不要發成 s、z 或 d。',
  'v/f': '上排門牙輕碰下唇再送氣；v 喉嚨要震動，不要發成 b。',
  'r/l': 'r 舌頭往後捲、不碰上顎，嘴唇微圓；l 舌尖頂住上排門牙後面。',
  '字尾子音': '字尾的 t、d、s、k 要輕輕發出來，不要吞掉；下一個字是母音開頭時直接連過去。',
  '長短母音': 'i 嘴角往兩邊拉、拉長（seat）；ɪ 短而放鬆（sit）。u 嘟嘴拉長（pool）；ʊ 短而放鬆（pull）。',
  'æ/ɛ': 'æ 嘴巴張大、下巴往下拉（bad）；ɛ 嘴巴半開（bed）。',
  '多加母音': '子音結尾不要多加「ㄜ」，例如 good 不是 goo-de、like 不是 lai-ke。',
  '重音位置': '重音節唸得又長又大聲，其他音節輕輕帶過。',
  '其他': ''
};
const PRON_CAT_NAMES = Object.keys(PRON_CATS).join('、');
// Gemini 偶爾不照選項寫（例如寫「TH 音」）：對得上的就歸類，對不上算「其他」
function pronCat(c) {
  const s = String(c || '').toLowerCase().replace(/\s/g, '');
  return Object.keys(PRON_CATS).find(k => s === k.toLowerCase()) || Object.keys(PRON_CATS).find(k => k !== '其他' && s.includes(k.toLowerCase())) || '其他';
}

// 發音評分規則：看中文說英文、跟讀共用
const PRON_RULES = `- score：整體 1～5（5＝清楚自然，3＝聽得懂但有明顯口音或錯誤，1＝很難聽懂）。
- detail：四個分項各 1～5 分：accuracy（單字發音準確）、fluency（流暢度：停頓、卡住、重複）、intonation（語調起伏）、rhythm（重音與節奏）。
- items：逐字檢查，列出每一個唸不準的字：word、heard_as（聽起來像什麼，只能用英文字母拼法或 KK 音標）、issue（哪裡不對：母音、子音、字尾子音沒發、多加母音、重音位置等）、tip（具體怎麼調整嘴型、舌位或發音）、kk（正確 KK 音標）、cat（問題類型，從這些選一個：${PRON_CAT_NAMES}）。台灣學生常見問題要特別注意：th 發成 s/z、v 發成 b/f、字尾 d/t/s 吞掉、r/l 不分、長短母音不分（i/ɪ、u/ʊ）、æ 和 ɛ 不分、在子音後多加「ㄜ」。沒有問題就給空陣列。
- stress：marked＝把課文原句改寫成標出重音的版本，重讀的音節用全大寫，例如 "I WENT to the LIbrary YESterday."；comment＝學生的重音跟這個差在哪。
- intonation：這句應有的語調（例如直述句結尾下降、Yes/No 問句結尾上升），以及學生實際的語調哪裡不同。語調平淡、每個字一樣重也要指出來。
- linking：這句裡母語人士會連在一起唸的地方：phrase（原文）、how（實際唸法，例如 "wen-tə"）、comment（學生有沒有連起來）。沒有就給空陣列。
- comment：一句總評。`;
const PRON_JSON = `"pronunciation":{"score":3,"detail":{"accuracy":3,"fluency":3,"intonation":3,"rhythm":3},"items":[{"word":"","heard_as":"","issue":"","tip":"","kk":"","cat":""}],"stress":{"marked":"","comment":""},"intonation":"","linking":[{"phrase":"","how":"","comment":""}],"comment":""}`;
const PRACTICE_RULE = `practice：2～3 個具體的練習步驟，每個是一句繁體中文的行動指示，針對這次最需要改的問題，可以提到按「🐢 慢速」跟讀（例如：「先按 🐢 慢速跟讀三次，特別注意 library 的 br 要連在一起」）。`;

const AUDIO_PROMPT = `你是專業的英語口說教練，學生是台灣的成人學習者，母語是中文。學生看中文，用說的說出英文，你會收到他的錄音。請仔細聽，給具體、可以照著練的回饋。

步驟：
1. heard：逐字寫下你聽到的英文。講錯、唸錯的地方照實寫，不要幫他修正；聽不清楚的字寫成 (?)。完全聽不到英文就留空字串。

2. 用 heard 批改文法和用字：
${GRADE_RULES}

3. pronunciation（說明全部用繁體中文，音標用 KK 音標，不要出現中文、英文以外的文字）：
${PRON_RULES}

4. ${PRACTICE_RULE}

只輸出 JSON：
{"heard":"",${GRADE_JSON},${PRON_JSON},"practice":[""]}`;

// 跟讀：學生聽完標準發音，看著英文唸一次，只評發音
const SHADOW_PROMPT = `你是專業的英語口說教練，學生是台灣的成人學習者，母語是中文。學生在練「跟讀」：先聽標準發音，再看著英文句子唸一次。你會收到他的錄音。這次只評發音，不評文法。請仔細聽，給具體、可以照著練的回饋。

步驟：
1. heard：逐字寫下你聽到的英文。唸錯的地方照實寫，不要幫他修正；聽不清楚的字寫成 (?)。完全聽不到英文就留空字串。

2. good：一句繁體中文，具體說出這次唸得好的地方（例如某個字的音很準、語調自然、節奏穩），讓他知道哪些已經會了。

3. pronunciation（說明全部用繁體中文，音標用 KK 音標，不要出現中文、英文以外的文字）：
${PRON_RULES}

4. ${PRACTICE_RULE}

只輸出 JSON：
{"heard":"","good":"",${PRON_JSON},"practice":[""]}`;

// ---------- 情境反應 ----------
// 把課文句子變成生活情境題：看到情境（有時對方先說一句），自己判斷當下該說什麼
const SCENE_PROMPT = `你是英文家教，要幫台灣的成人學生把課文句子變成「生活情境題」：學生看到一個情境，要自己判斷當下該說什麼英文。你會收到幾個英文句子（附中文和 id），請替每一句設計一個真實生活中會遇到的情境，讓這句英文剛好是很自然的一句話。
規則：
- scene：一句繁體中文，說出在哪裡、發生什麼事（例如「你在公司茶水間，同事看你一臉沒睡飽」）。不要出現這句英文的翻譯。
- who：對方是誰（繁體中文，例如「同事」）；沒有對方（留言、自言自語）就留空。
- cue：對方先說的一句英文，日常、簡短，讓學生很自然地接這句話；沒有對方就留空。
- goal：一句繁體中文，說出學生「想表達什麼」，描述目的就好，不要逐字翻譯課文句子（例如課文是 "I stayed up late last night."，goal 寫「解釋你昨晚很晚才睡」）。
- 情境要多樣：工作、購物、餐廳、交通、朋友、家人、旅行、看醫生等，不要每句都一樣。
- 用 id 對應收到的句子，每一句都要有。
只輸出 JSON：{"items":[{"id":"","scene":"","who":"","cue":"","goal":""}]}`;

const SCENE_RULES = `情境題另外的規則（和上面不同時，以這裡為準）：
- 標準是「在這個情境說得通、有達到學生想表達的意思、英文自然」，不用跟課文的參考說法一樣。換個說法但合適，verdict 給 correct，並在 note 說明跟參考說法的差別。上面規則裡的「課文原句」就是課文的參考說法。
- verdict：correct＝說得通、意思有到、沒有文法錯誤；partial＝意思有到，但有文法、用字錯誤，或語氣不太合適；wrong＝答非所問、沒有達到想表達的意思，或幾乎沒答。
- tone：一句繁體中文，說這樣說在這個情境的語氣合不合適（例如剛好、太直接、太正式、不夠禮貌），不合適時說可以怎麼調整。
- natural：1～2 個母語人士在這個情境最可能說的話（跟參考說法、corrected 都不同的才列）。`;

const SCENE_AUDIO_PROMPT = `你是專業的英語口說教練，學生是台灣的成人學習者，母語是中文。這是「情境反應」練習：學生看到一個生活情境（有時對方先說了一句英文），要自己判斷當下該說什麼，用說的回答。你會收到情境、學生想表達的意思、課文的參考說法，以及學生的錄音。請仔細聽，給具體、可以照著練的回饋。

步驟：
1. heard：逐字寫下你聽到的英文。講錯、唸錯的地方照實寫，不要幫他修正；聽不清楚的字寫成 (?)。完全聽不到英文就留空字串。

2. 用 heard 批改：
${GRADE_RULES}
${SCENE_RULES}

3. pronunciation（說明全部用繁體中文，音標用 KK 音標，不要出現中文、英文以外的文字）：
${PRON_RULES}

4. ${PRACTICE_RULE}

只輸出 JSON：
{"heard":"",${GRADE_JSON},"tone":"",${PRON_JSON},"practice":[""]}`;

const SCENE_GRADE_PROMPT = `你是英文家教，學生是台灣的成人學習者。這是「情境反應」練習：學生看到一個生活情境，要自己判斷當下該說什麼英文，這次用打字回答。請批改，給具體、可以照著改的回饋。
規則：
${GRADE_RULES}
${SCENE_RULES}
只輸出 JSON：{${GRADE_JSON},"tone":""}`;

// ---------- 分頁 ----------
document.querySelectorAll('nav button').forEach(b => b.onclick = () => showTab(b.dataset.tab));
function showTab(name) {
  document.querySelectorAll('nav button').forEach(b => b.classList.toggle('on', b.dataset.tab === name));
  ['practice', 'progress', 'lessons', 'settings'].forEach(t => $('#tab-' + t).classList.toggle('hidden', t !== name));
  if (name === 'practice') renderSetup();
  if (name === 'progress') renderProgress();
  if (name === 'lessons') { renderDraft(); renderLessons(); if (loaded && !driveGroups && folderList().length) loadFolders(); }
  if (name === 'settings') renderSettings();
}
// 背景同步完重畫目前的分頁。使用者正在填東西時不重畫，免得打到一半的字被清掉：
// 游標在輸入框、下拉選單裡，或在設定頁（那裡的欄位都是自己填的，合併不會改到）
function refreshTab() {
  const tab = (document.querySelector('nav button.on') || {}).dataset.tab || 'practice';
  const a = document.activeElement;
  if (tab === 'settings' || (a && a.matches && a.matches('input, textarea, select') && a.closest('#tab-' + tab))) return;
  showTab(tab);
}
