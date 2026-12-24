// 離線測試：用假的 Google 服務載入 Code.gs，檢查後端邏輯
// 執行：node tests/run.js
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
let pass = 0, fail = 0;
function ok(cond, name) {
  if (cond) pass++; else { fail++; console.log('✗ ' + name); }
}
function throws(fn, re, name) {
  try { fn(); ok(false, name + '（應該要丟錯誤）'); }
  catch (e) { ok(re.test(e.message), name + '：' + e.message); }
}

const MIME_DOC = 'application/vnd.google-apps.document';
const MIME_DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

function makeEnv() {
  const props = {};
  const files = {};
  const folders = {};
  const fetches = [];
  let fetchQueue = [];
  let nextId = 1;
  const sleeps = [];

  function fileObj(id) {
    const f = files[id];
    return {
      getId: () => id,
      getName: () => f.name,
      getMimeType: () => f.mime,
      getLastUpdated: () => new Date(f.modified),
      isTrashed: () => !!f.trashed,
      setTrashed: v => { f.trashed = v; },
      setContent: s => { f.content = s; },
      getBlob: () => ({ getDataAsString: () => f.content })
    };
  }
  function folderObj(id) {
    const fo = folders[id];
    const iter = ids => { let i = 0; return { hasNext: () => i < ids.length, next: () => fileObj(ids[i++]) }; };
    return {
      getId: () => id,
      getName: () => fo.name,
      isTrashed: () => !!fo.trashed,
      getFiles: () => iter(fo.files),
      getFilesByName: n => iter(fo.files.filter(f => files[f].name === n && !files[f].trashed)),
      createFile: (name, content, mime) => {
        const fid = 'f' + nextId++;
        files[fid] = { name, content, mime, modified: Date.now() };
        fo.files.push(fid);
        return fileObj(fid);
      }
    };
  }
  const env = {
    PropertiesService: { getScriptProperties: () => ({
      getProperty: k => (k in props ? props[k] : null),
      setProperty: (k, v) => { props[k] = String(v); },
      deleteProperty: k => { delete props[k]; }
    }) },
    DriveApp: {
      getFileById: id => { if (!files[id]) throw new Error('no file'); return fileObj(id); },
      createFile: (name, content, mime) => {
        const id = 'f' + nextId++;
        files[id] = { name, content, mime, modified: Date.now() };
        return fileObj(id);
      },
      getFolderById: id => {
        const fo = folders[id];
        if (!fo) throw new Error('no folder');
        return folderObj(id);
      },
      createFolder: name => {
        const id = 'folder' + nextId++;
        folders[id] = { name, files: [] };
        return folderObj(id);
      }
    },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    ScriptApp: { getOAuthToken: () => 'TOKEN' },
    Utilities: {
      sleep: ms => sleeps.push(ms),
      getUuid: () => require('crypto').randomUUID(),
      DigestAlgorithm: { MD5: 'md5' },
      Charset: { UTF_8: 'utf8', US_ASCII: 'ascii' },
      // 跟真的 Apps Script 一樣：沒指定 UTF-8 時，中文字全部變成「?」再計算（2026-12-24 用雲端的實際檔名確認過）
      // 回傳的是有正負號的位元組
      computeDigest: (alg, s, charset) => [...require('crypto').createHash(alg).update(charset === 'utf8' ? s : s.replace(/[^\x00-\x7f]/g, '?'), 'utf8').digest()].map(b => (b > 127 ? b - 256 : b))
    },
    UrlFetchApp: {
      fetch: (url, opt) => {
        fetches.push({ url, opt: opt || {} });
        const r = fetchQueue.shift();
        if (!r) throw new Error('unexpected fetch ' + url);
        const body = typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
        return { getResponseCode: () => r.code, getContentText: () => body };
      }
    },
    ContentService: {
      MimeType: { JSON: 'json' },
      createTextOutput: s => ({ text: s, setMimeType(m) { this.mime = m; return this; } })
    },
    console: { log() {} }
  };
  env.require = require;
  vm.createContext(env);
  vm.runInContext(fs.readFileSync(path.join(root, 'Code.gs'), 'utf8'), env);
  return { env, props, files, folders, fetches, sleeps, queue: rs => { fetchQueue = rs; } };
}

function geminiReply(obj) {
  return { code: 200, body: { candidates: [{ content: { parts: [{ text: 'thinking', thought: true }, { text: JSON.stringify(obj) }] } }] } };
}

// ---------- API 與通行碼 ----------
{
  const t = makeEnv();
  const call = body => JSON.parse(t.env.doPost({ postData: { contents: JSON.stringify(body) } }).text);
  ok(/運作中/.test(t.env.doGet().text), 'doGet 只回狀態文字，不提供網頁');
  ok(/setupToken/.test(call({ token: 'x', fn: 'loadData' }).error), '還沒設定通行碼時提示執行 setupToken');

  const token = t.env.setupToken();
  ok(/^[0-9a-f]{16}$/.test(token) || token.length === 16, '產生 16 碼通行碼');
  ok(t.props.APP_TOKEN === token, '通行碼存在 Script Properties');

  const bad = call({ token: 'wrong', fn: 'loadData' });
  ok(!bad.ok && /通行碼不正確/.test(bad.error), '通行碼錯誤時拒絕');
  ok(!call({ fn: 'loadData' }).ok, '沒帶通行碼時拒絕');

  const good = call({ token, fn: 'loadData', args: [] });
  ok(good.ok && good.result.rev === 0, '通行碼正確時可以呼叫');
  const saved = call({ token, fn: 'saveData', args: ['{"lessons":[]}', 0] });
  ok(saved.ok && saved.result.ok, '可以帶參數呼叫');

  ['setupToken', 'dataFile_', 'props_', 'doPost', 'constructor', 'toString', '__proto__'].forEach(fn => {
    const r = call({ token, fn });
    ok(!r.ok && /沒有這個功能/.test(r.error), '不能呼叫清單外的函式：' + fn);
  });
  ok(!JSON.parse(t.env.doPost({ postData: { contents: '{壞' } }).text).ok, '壞掉的請求回錯誤而不是當掉');
  ok(!JSON.parse(t.env.doPost({}).text).ok, '沒有內容的請求回錯誤');
  t.queue([{ code: 200, body: 'x' }]);
  const r = t.env.doPost({ postData: { contents: JSON.stringify({ token, fn: 'getDriveText', args: ['nope'] }) } });
  ok(r.mime === 'json', '回應是 JSON 格式');
}

// ---------- 練習資料 ----------
{
  const t = makeEnv();
  const d = t.env.loadData();
  ok(d.rev === 0 && JSON.parse(d.json).lessons.length === 0, '第一次載入會建立空資料檔');
  ok(d.hasKey === false, '沒設金鑰時 hasKey 為 false');
  const id = t.props.DATA_FILE_ID;
  ok(t.files[id].name === '英文家教資料.json', '資料檔名稱正確');

  const r1 = t.env.saveData('{"lessons":[{"id":"a"}]}', 0);
  ok(r1.ok && r1.rev === 1, '版本相符時可以存檔');
  ok(JSON.parse(t.env.loadData().json).lessons[0].id === 'a', '存檔後讀得回來');

  const r2 = t.env.saveData('{"lessons":[]}', 0);
  ok(!r2.ok && r2.rev === 1, '版本過舊時拒絕覆蓋（其他裝置剛存過）');
  ok(JSON.parse(t.env.loadData().json).lessons.length === 1, '被拒絕時資料沒有被蓋掉');

  throws(() => t.env.saveData('{壞掉', 1), /JSON|Unexpected|Expected/, '壞掉的 JSON 不會被存進去');

  t.files[id].trashed = true;
  t.env.loadData();
  ok(t.props.DATA_FILE_ID !== id, '資料檔被丟進垃圾桶時會重建');

  ok(t.env.setApiKey('  KEY123 ') === true && t.props.GEMINI_API_KEY === 'KEY123', '設定金鑰會去掉空白');
  ok(t.env.loadData().hasKey === true, '設好金鑰後 hasKey 為 true');
  ok(t.env.setApiKey('') === false && !('GEMINI_API_KEY' in t.props), '空字串會清除金鑰');
}

// ---------- 雲端硬碟 ----------
{
  const t = makeEnv();
  t.files.d1 = { name: 'Unit 2', mime: MIME_DOC, modified: 2000 };
  t.files.d2 = { name: 'Unit 1.docx', mime: MIME_DOCX, modified: 3000 };
  t.files.p1 = { name: '講義.pdf', mime: 'application/pdf', modified: 1 };
  t.folders.FOLDER1 = { name: '英文課', files: ['d1', 'd2', 'p1'] };

  ok(t.env.folderId_('https://drive.google.com/drive/folders/FOLDER1?usp=sharing') === 'FOLDER1', '從資料夾網址取出 ID');
  ok(t.env.folderId_('https://drive.google.com/drive/u/0/folders/FOLDER1') === 'FOLDER1', '有 /u/0/ 的網址也可以');
  ok(t.env.folderId_('https://drive.google.com/open?id=FOLDER1') === 'FOLDER1', 'open?id= 的網址也可以');
  ok(t.env.folderId_(' FOLDER1 ') === 'FOLDER1', '直接貼 ID 也可以');

  const list = t.env.listDriveFiles('https://drive.google.com/drive/folders/FOLDER1');
  ok(list.folderName === '英文課', '回傳資料夾名稱');
  ok(list.files.length === 2, '只列出 Google 文件和 Word 檔（PDF 略過）');
  ok(list.files[0].name === 'Unit 1.docx' && list.files[0].type === 'docx' && list.files[1].type === 'doc', '依檔名排序並標示類型');
  throws(() => t.env.listDriveFiles('NOPE'), /找不到這個資料夾/, '找不到資料夾時給中文訊息');

  // Google 文件：直接匯出文字
  t.queue([{ code: 200, body: 'Hello. 你好。' }]);
  const g = t.env.getDriveText('d1');
  ok(g.text === 'Hello. 你好。' && g.title === 'Unit 2' && g.modified === 2000, 'Google 文件讀出文字');
  ok(/files\/d1\/export\?mimeType=text\/plain/.test(t.fetches[0].url), 'Google 文件走匯出網址');
  ok(t.fetches[0].opt.headers.Authorization === 'Bearer TOKEN', '帶上授權');

  // Word 檔：先轉成 Google 文件、匯出、再把暫存檔丟垃圾桶
  t.fetches.length = 0;
  t.files.tmp9 = { name: '（暫存）Unit 1.docx', mime: MIME_DOC, modified: 0 };
  t.queue([{ code: 200, body: { id: 'tmp9' } }, { code: 200, body: 'I am fine.' }]);
  const w = t.env.getDriveText('d2');
  ok(w.text === 'I am fine.' && w.title === 'Unit 1', 'Word 檔讀出文字，標題去掉 .docx');
  ok(/files\/d2\/copy/.test(t.fetches[0].url) && JSON.parse(t.fetches[0].opt.payload).mimeType === MIME_DOC, 'Word 檔先轉成 Google 文件');
  ok(/files\/tmp9\/export/.test(t.fetches[1].url), '匯出的是轉好的暫存檔');
  ok(t.files.tmp9.trashed === true, '暫存檔用完丟進垃圾桶');

  // 匯出失敗時，暫存檔也要清掉
  t.files.tmp10 = { name: 'x', mime: MIME_DOC, modified: 0 };
  t.queue([{ code: 200, body: { id: 'tmp10' } }, { code: 500, body: 'boom' }]);
  throws(() => t.env.getDriveText('d2'), /讀取檔案失敗/, '匯出失敗給中文訊息');
  ok(t.files.tmp10.trashed === true, '匯出失敗時暫存檔仍會丟掉');

  t.queue([{ code: 403, body: 'denied' }]);
  throws(() => t.env.getDriveText('d2'), /Word 檔轉換失敗/, '轉換失敗給中文訊息');
  throws(() => t.env.getDriveText('p1'), /只支援/, 'PDF 不支援');
}

// ---------- Gemini ----------
{
  const t = makeEnv();
  throws(() => t.env.gemini('s', 'u', 'm'), /請先到「設定」/, '沒有金鑰時提示去設定');
  t.env.setApiKey('KEY');

  t.queue([geminiReply({ verdict: 'correct' })]);
  const r = t.env.gemini('系統', '使用者', 'gemini-3.5-flash');
  ok(r.verdict === 'correct', '解析 JSON 回應並略過思考內容');
  const f = t.fetches[0];
  ok(/models\/gemini-3\.5-flash:generateContent/.test(f.url), '用指定的模型');
  ok(f.opt.headers['x-goog-api-key'] === 'KEY', '金鑰放在標頭，不在網址');
  ok(!/KEY/.test(f.url), '網址裡沒有金鑰');
  const body = JSON.parse(f.opt.payload);
  ok(body.systemInstruction.parts[0].text === '系統' && body.contents[0].parts[0].text === '使用者', '送出系統指示與題目');
  ok(body.generationConfig.responseMimeType === 'application/json', '要求 JSON 格式');

  ok(body.contents[0].parts.length === 1, '沒有錄音時只送文字');
  ok(body.generationConfig.temperature === 0.2 && !body.generationConfig.thinkingConfig, '舊模型維持原本設定');

  t.fetches.length = 0;
  t.queue([{ code: 503, body: {} }, geminiReply({ ok: true })]);
  t.env.gemini('s', 'u', 'gemini-3.8-flash');
  const c38 = JSON.parse(t.fetches[0].opt.payload).generationConfig, cLite = JSON.parse(t.fetches[1].opt.payload).generationConfig;
  const liteUrl = t.fetches[1].url;
  ok(c38.temperature === undefined && c38.thinkingConfig.thinkingLevel === 'low' && c38.responseMimeType === 'application/json', '3.8 版不送 temperature，思考程度 low');
  ok(/gemini-3\.5-flash-lite:/.test(liteUrl) && cLite.temperature === 0.2 && !cLite.thinkingConfig, '3.8 忙線改用 lite 時，用 lite 的設定');
  t.fetches.length = 0;
  t.queue([{ code: 400, body: { error: { message: 'Invalid JSON payload' } } }, geminiReply({ ok: 38 })]);
  ok(t.env.gemini('s', 'u', 'gemini-3.8-flash').ok === 38 && t.fetches.length === 2 && /gemini-3\.5-flash-lite:/.test(t.fetches[1].url), '3.8 不接受請求（400）時改用 lite，不讓使用者看到錯誤');
  t.fetches.length = 0;
  t.queue([{ code: 400, body: { error: { message: 'API key not valid' } } }]);
  throws(() => t.env.gemini('s', 'u', 'gemini-3.5-flash-lite'), /金鑰或模型名稱有問題/, 'lite 本身 400 時直接回報，不重試');
  ok(t.fetches.length === 1, 'lite 400 只呼叫一次');

  t.fetches.length = 0;
  t.queue([geminiReply({ a: 1 })]);
  t.env.gemini('s', 'u', '');
  ok(/models\/gemini-3\.5-flash-lite:/.test(t.fetches[0].url), '沒指定模型時用預設');

  t.fetches.length = 0;
  t.queue([geminiReply({ heard: 'hi' })]);
  t.env.gemini('s', 'u', 'm', { mime: 'audio/wav', data: 'QUJD' });
  const ap = JSON.parse(t.fetches[0].opt.payload).contents[0].parts;
  ok(ap.length === 2 && ap[1].inlineData.mimeType === 'audio/wav' && ap[1].inlineData.data === 'QUJD', '有錄音時一起送給 Gemini');

  // 503：重試兩次後改用備用模型
  t.fetches.length = 0; t.sleeps.length = 0;
  t.queue([{ code: 503, body: {} }, geminiReply({ ok: true })]);
  ok(t.env.gemini('s', 'u', 'gemini-3.5-flash').ok === true, '忙線時改用備用模型成功');
  ok(t.fetches.length === 2 && /gemini-3\.5-flash-lite:/.test(t.fetches[1].url), '忙線時馬上改用 lite 版');
  ok(t.sleeps.length === 0, '改用備用模型時不空等');

  t.fetches.length = 0; t.sleeps.length = 0;
  t.queue([{ code: 503, body: {} }, geminiReply({ ok: true })]);
  t.env.gemini('s', 'u', 'gemini-3.5-flash-lite');
  ok(t.fetches.length === 2 && /gemini-3\.5-flash-lite:/.test(t.fetches[1].url) && t.sleeps.length === 1, '本身就是 lite 版時等一下再試同一個');

  t.queue([{ code: 503, body: {} }, { code: 503, body: {} }]);
  throws(() => t.env.gemini('s', 'u', 'm'), /忙線/, '一直忙線時給中文訊息');
  t.fetches.length = 0;
  t.queue([{ code: 429, body: { error: { message: 'quota' } } }, { code: 429, body: { error: { message: 'quota' } } }]);
  throws(() => t.env.gemini('s', 'u', 'm'), /超過免費額度/, '429 給額度訊息');
  ok(t.fetches.length === 2 && /gemini-3\.5-flash-lite:/.test(t.fetches[1].url), '429 時先改用 lite（免費額度每個模型分開算）');
  t.fetches.length = 0;
  t.queue([{ code: 429, body: { error: { message: 'quota' } } }, geminiReply({ ok: 'lite' })]);
  ok(t.env.gemini('s', 'u', 'gemini-3.8-flash').ok === 'lite', '3.8 額度用完時改用 lite，不讓使用者看到錯誤');
  t.fetches.length = 0; t.sleeps.length = 0;
  t.queue([{ code: 429, body: { error: { message: 'quota' } } }]);
  throws(() => t.env.gemini('s', 'u', 'gemini-3.5-flash-lite'), /超過免費額度/, 'lite 本身 429 直接回報');
  ok(t.fetches.length === 1 && t.sleeps.length === 0, 'lite 429 不空等重試同一個');
  t.fetches.length = 0;
  t.queue([{ code: 500, body: { error: { message: 'Internal' } } }, geminiReply({ ok: 500 })]);
  ok(t.env.gemini('s', 'u', 'gemini-3.5-flash-lite').ok === 500 && t.fetches.length === 2, '500 暫時錯誤會再試一次');
  t.queue([{ code: 502, body: {} }, { code: 504, body: {} }]);
  throws(() => t.env.gemini('s', 'u', 'm'), /忙線/, '一直 5xx 時給忙線訊息');
  t.queue([{ code: 200, body: { candidates: [{ content: { parts: [{ text: '{"items":[{"en":"I went' }] } }] } }]);
  throws(() => t.env.gemini('s', 'u', 'm'), /回應不完整/, '被截斷的 JSON 給中文訊息');
  t.queue([{ code: 404, body: { error: { message: 'no model' } } }]);
  throws(() => t.env.gemini('s', 'u', 'm'), /模型名稱有問題/, '404 給模型訊息');
  t.queue([{ code: 200, body: { candidates: [{ content: { parts: [] } }] } }]);
  throws(() => t.env.gemini('s', 'u', 'm'), /沒有回應內容/, '空回應給中文訊息');
  t.queue([{ code: 200, body: { candidates: [{ content: { parts: [{ text: '```json\n[1,2]\n```' }] } }] } }]);
  ok(JSON.stringify(t.env.gemini('s', 'u', 'm')) === '[1,2]', '包在 ``` 裡的 JSON 也能解析');
}

// ---------- 語音 ----------
{
  const t = makeEnv();
  throws(() => t.env.tts('hi'), /請先到「設定」/, '沒有金鑰時提示去設定');
  throws(() => t.env.tts('  '), /沒有要唸的句子/, '空句子不呼叫');
  t.env.setApiKey('KEY');
  const audioReply = (mime, data) => ({ code: 200, body: { candidates: [{ content: { parts: [{ inlineData: { mimeType: mime, data } }] } }] } });

  t.fetches.length = 0;
  t.queue([audioReply('audio/L16;codec=pcm;rate=24000', 'UENN')]);
  const a = t.env.tts('I went to the library yesterday.', false);
  ok(a.mime === 'audio/L16;codec=pcm;rate=24000' && a.data === 'UENN', '回傳語音資料和格式');
  const req = JSON.parse(t.fetches[0].opt.payload);
  ok(/gemini-3\.1-flash-tts-preview:/.test(t.fetches[0].url), '用 3.1 版語音模型');
  ok(req.generationConfig.responseModalities[0] === 'AUDIO' && req.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName === 'Kore', '要求語音輸出、指定聲音');
  ok(/naturally/.test(req.contents[0].parts[0].text) && /library yesterday\.$/.test(req.contents[0].parts[0].text), '正常速度：要求自然語調，句子放在最後');
  const folderId = t.props.TTS_FOLDER_ID;
  ok(t.folders[folderId].name === '英文家教語音' && t.folders[folderId].files.length === 1, '存一份到雲端硬碟的語音資料夾');

  t.fetches.length = 0;
  const again = t.env.tts('I went to the library yesterday.', false);
  ok(again.data === 'UENN' && t.fetches.length === 0, '同一句第二次直接用存好的，不呼叫 Gemini');

  t.queue([audioReply('audio/wav', 'U0xPVw==')]);
  const slow = t.env.tts('I went to the library yesterday.', true);
  ok(slow.data === 'U0xPVw==' && /slowly/.test(JSON.parse(t.fetches[0].opt.payload).contents[0].parts[0].text), '慢速是另一份語音');
  ok(t.folders[folderId].files.length === 2, '慢速版也會存起來');

  t.fetches.length = 0;
  t.queue([{ code: 500, body: { error: { message: 'x' } } }, audioReply('audio/wav', 'QkFDS1VQ')]);
  ok(t.env.tts('Hello.', false).data === 'QkFDS1VQ' && /gemini-2\.5-flash-preview-tts:/.test(t.fetches[1].url), '第一個語音模型失敗時改用備用');

  t.queue([{ code: 429, body: {} }, { code: 429, body: {} }]);
  throws(() => t.env.tts('Bye.', false), /額度用完/, '額度用完給中文訊息');
  t.queue([{ code: 200, body: { candidates: [{ content: { parts: [{ text: 'no audio' }] } }] } }]);
  throws(() => t.env.tts('Hey.', false), /語音產生失敗/, '沒有語音內容時給中文訊息');

  t.fetches.length = 0;
  t.queue([audioReply('audio/wav', 'Wkg=')]);
  ok(t.env.tts('我昨天去圖書館。', false, 'zh').data === 'Wkg=' && /Mandarin: 我昨天去圖書館。$/.test(JSON.parse(t.fetches[0].opt.payload).contents[0].parts[0].text), '中文用中文的唸法');
  t.fetches.length = 0;
  t.env.tts('I went to the library yesterday.', false);
  ok(t.fetches.length === 0, '加了中文之後，原本英文的語音快取還是有效');

  // 字數一樣的中文以前會共用同一個語音檔：畫面是「太棒了！」，唸出來卻是「快速開始」
  t.fetches.length = 0;
  t.queue([audioReply('audio/wav', 'RkFTVA=='), audioReply('audio/wav', 'R1JFQVQ=')]);
  t.env.tts('快速開始', false, 'zh');
  ok(t.env.tts('太棒了！', false, 'zh').data === 'R1JFQVQ=' && t.fetches.length === 2, '字數一樣的兩句中文各有自己的語音檔');
  t.queue([audioReply('audio/wav', 'TkVXMQ==')]);
  t.env.tts('太棒了！', false, 'zh', true);
  ok(t.env.tts('快速開始', false, 'zh').data === 'RkFTVA==', '重新產生一句，不會把同字數的另一句換掉');
  ok(t.env.tts('太棒了！', false, 'zh').v === 2 && t.env.tts('I went to the library yesterday.', false).v === 2, '回傳帶版本，網頁認得出是修好的後端');
  const enName = [...require('crypto').createHash('md5').update('Kore|normal|I went to the library yesterday.').digest('hex')].join('') + '.json';
  ok(t.folders[folderId].files.some(f => t.files[f].name === enName), '英文的檔名沒有變，雲端已經存好的英文語音繼續用');

  t.fetches.length = 0;
  t.queue([audioReply('audio/wav', 'UkVET08=')]);
  ok(t.env.tts('I went to the library yesterday.', false, '', true).data === 'UkVET08=' && t.fetches.length === 1, '唸錯時可以強制重新產生，不用存好的');
  t.fetches.length = 0;
  ok(t.env.tts('I went to the library yesterday.', false).data === 'UkVET08=' && t.fetches.length === 0, '重新產生後，快取換成新的語音');

  t.folders[folderId].trashed = true;
  t.queue([audioReply('audio/wav', 'TkVX')]);
  t.env.tts('New.', false);
  ok(t.props.TTS_FOLDER_ID !== folderId, '語音資料夾被刪掉時會重建');
}

// ---------- 網頁 ----------
{
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  // 網頁程式拆在 js/ 底下，依 index.html 的順序接起來檢查
  const srcs = [...html.matchAll(/<script src="(js\/[\w-]+\.js)"><\/script>/g)].map(m => m[1]);
  ok(srcs.length >= 8 && srcs[srcs.length - 1] === 'js/settings.js', '程式檔都有載入，啟動的 settings.js 最後載入');
  const js = srcs.map(f => fs.readFileSync(path.join(root, f), 'utf8')).join('\n');
  srcs.forEach(f => { try { new vm.Script(fs.readFileSync(path.join(root, f), 'utf8')); ok(true); } catch (e) { ok(false, f + ' 語法錯誤：' + e.message); } });
  try { new vm.Script(js); ok(true); } catch (e) { ok(false, '程式接起來後有重複宣告或語法錯誤：' + e.message); }
  ok(!/google\.script\.run/.test(js), '網頁不再用 google.script.run');
  ok(!/generativelanguage/.test(js), '網頁不直接連 Gemini（金鑰留在後端）');
  ok(!/drive\.google\.com\/drive\/folders\/[\w-]{10,}/.test(html), '網頁裡沒有寫死雲端硬碟資料夾（會公開在 GitHub）');
  ok(!/AQ\.|AIza/.test(html.replace('placeholder="AIza...', '')), '網頁裡沒有金鑰');
  const ids = [...js.matchAll(/\$\('#([\w-]+)'\)/g)].map(m => m[1]);
  const missing = [...new Set(ids)].filter(id => !(html + js).includes(`id="${id}"`));
  ok(!missing.length, '網頁用到的元素都存在：' + missing.join(', '));
  const calls = [...js.matchAll(/run\('(\w+)'/g)].map(m => m[1]);
  const t = makeEnv();
  const api = vm.runInContext('API', t.env);
  const notDefined = [...new Set(calls)].filter(fn => typeof api[fn] !== 'function');
  ok(calls.length && !notDefined.length, '網頁呼叫的後端函式都在 API 清單裡：' + notDefined.join(', '));

  // 錄音轉 WAV：把網頁裡的函式拿出來單獨測
  const fnSrc = name => js.match(new RegExp(`function ${name}\\([\\s\\S]*?\\n}`))[0];
  const w = {};
  vm.createContext(w);
  vm.runInContext([fnSrc('resample'), fnSrc('encodeWav'), fnSrc('bytesToBase64')].join('\n') +
    '\nthis.resample = resample; this.encodeWav = encodeWav; this.bytesToBase64 = bytesToBase64; this.btoa = s => Buffer.from(s, "binary").toString("base64");', Object.assign(w, { Buffer }));
  const r48 = w.resample(new Float32Array(48000).fill(0.5), 48000, 16000);
  ok(r48.length === 16000 && Math.abs(r48[100] - 0.5) < 1e-6, '48kHz 轉 16kHz 長度和數值正確');
  const r44 = w.resample(new Float32Array(44100), 44100, 16000);
  ok(r44.length === 16000, '44.1kHz 轉 16kHz 長度正確');
  const same = new Float32Array(10);
  ok(w.resample(same, 16000, 16000) === same, '相同取樣率不轉換');
  const wav = Buffer.from(w.encodeWav(new Float32Array([0, 1, -1, 2]), 16000));
  ok(wav.toString('ascii', 0, 4) === 'RIFF' && wav.toString('ascii', 8, 12) === 'WAVE' && wav.toString('ascii', 36, 40) === 'data', 'WAV 檔頭正確');
  ok(wav.readUInt32LE(24) === 16000 && wav.readUInt16LE(22) === 1 && wav.readUInt16LE(34) === 16, '16kHz 單聲道 16 位元');
  ok(wav.readUInt32LE(40) === 8 && wav.length === 52, '資料長度正確');
  ok(wav.readInt16LE(46) === 32767 && wav.readInt16LE(48) === -32768 && wav.readInt16LE(50) === 32767, '音量超出範圍會被截斷');
  const big = new Uint8Array(100000).map((_, i) => i % 256);
  ok(w.bytesToBase64(big) === Buffer.from(big).toString('base64'), '大檔案轉 base64 正確');

  // 複習排程：題型上限內答對升階；已到上限答對時，到期的句子也要往後排，不能一直留在待複習
  const s = { DAY: 864e5, INTERVALS: [0, 1, 2, 4, 7, 15, 30], save() {} };
  vm.createContext(s);
  vm.runInContext(fnSrc('schedule') + '\nthis.schedule = schedule;', s);
  const now = Date.now();
  const a = { box: 0, due: 0, attempts: 0, correct: 0 };
  s.schedule(a, 'correct', 'x', 1);
  ok(a.box === 1 && a.due >= now + 864e5 - 1000, '聽力答對：0 → 1 階，隔天複習');
  const hi = { box: 4, due: now - 1000, attempts: 5, correct: 4 };
  s.schedule(hi, 'correct', 'x', 1);
  ok(hi.box === 4 && hi.due > now, '已超過題型上限：階段不變，但不再是到期狀態');
  const later = { box: 5, due: now + 10 * 864e5, attempts: 5, correct: 5 };
  s.schedule(later, 'correct', 'x', 1);
  ok(later.due === now + 10 * 864e5 || later.due > now + 9 * 864e5, '還沒到期的句子不會被提早');
  const bad = { box: 4, due: now + 864e5, attempts: 5, correct: 4 };
  s.schedule(bad, 'wrong', 'x', 6);
  ok(bad.box === 0 && bad.due <= Date.now(), '答錯回到第 0 階，馬上再練');
  // 答對但想太久（超過開口目標）：不升級、隔天再練、不算錯題
  const slow = { box: 4, due: now - 1000, attempts: 5, correct: 4, last: 'correct' };
  s.schedule(slow, 'slow', 'x', 6);
  ok(slow.box === 4 && slow.due >= now + 864e5 - 1000 && slow.due < now + 2 * 864e5, '答對但太慢：階段不變，隔天再練');
  ok(slow.last === 'correct' && slow.correct === 5, '答對但太慢：算答對，不會跑進錯題');

  // 說話偵測：模擬麥克風音量，每 50 毫秒一格
  const vsrc = js.match(/const VAD = .*;/)[0] + '\n' + fnSrc('vadStep') + '\nthis.vadStep = vadStep;';
  const v = {}; vm.createContext(v); vm.runInContext(vsrc, v);
  const run = segs => {   // segs：[[毫秒, 音量], ...]，回傳發生的事和時間
    const st = {}, evs = [];
    let t = 0;
    for (const [ms, lv] of segs) for (let k = 0; k < ms; k += 50) { t += 50; const ev = v.vadStep(st, lv, 50, t); if (ev) evs.push([ev, t, st.onset]); }
    return evs;
  };
  const quiet = 0.003, talk = 0.2;
  let evs = run([[1800, quiet], [1500, talk], [700, quiet], [800, talk], [2500, quiet]]);
  ok(evs[0][0] === 'onset' && Math.abs(evs[0][2] - 1850) <= 60, '開口時間抓得到（第 1.8 秒開口）：' + evs[0][2]);
  // 最後一個字在第 4.8 秒說完（1.8＋1.5＋0.7＋0.8）
  ok(evs.length >= 2 && evs[1][0] === 'end' && evs[1][1] >= 4800 + 2000 && evs[1][1] <= 4800 + 2100, '說完安靜 2 秒才停：' + (evs[1] || [])[1]);
  ok(!evs.some(e => e[0] === 'end' && e[1] < 4800), '句子中間停 0.7 秒想字，不會被切掉');
  evs = run([[21000, quiet]]);
  ok(evs[0] && evs[0][0] === 'nospeech' && evs[0][1] === 20000, '20 秒都沒開口就停下來（第一次出現就停）');
  evs = run([[500, quiet], [100, talk], [1000, quiet]]);
  ok(!evs.length, '0.1 秒的雜音（咳嗽、碰到手機）不算開口');
  evs = run([[1000, 0.04], [1000, 0.2], [2100, 0.04]]);
  ok(evs[0] && evs[0][0] === 'onset' && evs[1] && evs[1][0] === 'end', '背景比較吵（例如車上）也分得出說話和安靜');

  // 口說的題型順序：新句子 → 跟讀；練過 → 看中文說英文；熟悉（第 3 階以上）而且有情境 → 情境反應
  const mm = { canRecord: () => true }; vm.createContext(mm);
  vm.runInContext(fnSrc('baseMode') + '\n' + fnSrc('modeFor') + '\nthis.modeFor = modeFor;', mm);
  const scn = { scene: '在咖啡店', goal: '點一杯拿鐵', cue: 'Hi, what can I get you?' };
  ok(mm.modeFor({ attempts: 0, box: 0, en: 'a b c' }, 'oral') === 'shadow', '口說：新句子先跟讀');
  ok(mm.modeFor({ attempts: 2, box: 1, en: 'a b c' }, 'oral') === 'speak', '口說：練過的看中文說英文');
  ok(mm.modeFor({ attempts: 5, box: 3, en: 'a b c', scene: scn }, 'oral') === 'scene', '口說：熟悉的改成情境反應');
  ok(mm.modeFor({ attempts: 5, box: 3, en: 'a b c' }, 'oral') === 'speak', '情境還沒準備好：先用看中文說英文');
  ok(mm.modeFor({ attempts: 0, box: 0, en: 'a b c', scene: scn }, 'scene') === 'scene', '指定情境反應：每句都用情境');
  // 階梯最上面：精熟（第 5 階以上）情境反應和換句話說輪流
  const vry = { en: 'I stayed up late to finish the report.', zh: '我熬夜把報告做完。', pattern: 'stay up late', n: 0 };
  ok(mm.modeFor({ attempts: 7, box: 5, en: 'a b c', scene: scn, vary: vry }, 'oral') === 'vary', '口說：精熟的句子出換句話說');
  ok(mm.modeFor({ attempts: 8, box: 5, en: 'a b c', scene: scn, vary: vry }, 'oral') === 'scene', '口說：精熟的句子下一次換回情境反應（輪流）');
  ok(mm.modeFor({ attempts: 7, box: 4, en: 'a b c', scene: scn, vary: vry }, 'oral') === 'scene', '還沒精熟：不出換句話說');
  ok(mm.modeFor({ attempts: 7, box: 6, en: 'a b c', scene: scn }, 'oral') === 'scene', '換句話說還沒準備好：先用情境反應');
  ok(mm.modeFor({ attempts: 7, box: 6, en: 'a b c' }, 'oral') === 'speak', '換句話說和情境都沒有：看中文說英文');
  ok(mm.modeFor({ attempts: 7, box: 5, en: 'a b c', vary: vry }, 'smart') === 'vary' && mm.modeFor({ attempts: 7, box: 5, en: 'a b c' }, 'smart') === 'speak', '智慧模式：精熟後也會出換句話說，沒準備好就自己說');
  ok(mm.modeFor({ attempts: 0, box: 0, en: 'a b c', vary: vry }, 'vary') === 'vary', '指定換句話說：每句都用');
  mm.canRecord = () => false;
  ok(mm.modeFor({ attempts: 0, box: 0, en: 'a b c' }, 'oral') === 'speak', '不能錄音的瀏覽器：跟讀改成看中文說英文');

  // 換句話說沒說好：原句其實會了，只退回第 3 階（情境反應）、明天再練，不用從頭來
  const v5 = { box: 6, due: now - 1000, attempts: 9, correct: 8 };
  s.schedule(v5, 'wrong', 'x', 6, 3);
  ok(v5.box === 3 && v5.due >= now + 864e5 - 1000 && v5.due < now + 2 * 864e5 && v5.last === 'wrong', '換句話說答錯：退到第 3 階、明天再練、列進錯題');
  const v2 = { box: 2, due: now - 1000, attempts: 3, correct: 2 };
  s.schedule(v2, 'wrong', 'x', 6, 3);
  ok(v2.box === 0, '本來就在第 3 階以下：照一般規則');
  const v6 = { box: 5, due: now - 1000, attempts: 9, correct: 8 };
  s.schedule(v6, 'correct', 'x', 6, 3);
  ok(v6.box === 6, '換句話說答對：照常升級');
}

// ---------- 兩台裝置的資料合併（js/sync.js） ----------
{
  const m = {};
  vm.createContext(m);
  vm.runInContext(fs.readFileSync(path.join(root, 'js/sync.js'), 'utf8') + '\nthis.syncBase = syncBase; this.mergeData = mergeData;', m);
  const clone = o => JSON.parse(JSON.stringify(o));
  const item = (id, en, extra) => Object.assign({ id, en, zh: '中' + id, box: 0, due: 0, attempts: 0, correct: 0, last: null, lastAnswer: '', lastAt: 0 }, extra);
  const start = {
    lessons: [{ id: 'L1', title: 'Unit 1', items: [item('a', 'A.'), item('b', 'B.'), item('c', 'C.')] }, { id: 'L2', title: 'Unit 2', items: [item('d', 'D.')] }],
    settings: { model: 'x', folders: ['f1'] },
    stats: { goal: 10, days: { '2026-11-10': { n: 3, ok: 2, err: { 冠詞: 1 }, car: 0 } }, letters: { '2026-11-09': { text: 'hi', read: false } } }
  };
  const b = m.syncBase(start);
  const local = clone(start), remote = clone(start);
  // 這台：練了 a、今天多 2 句、加了一課 L3、刪掉 L2、改了 b 的中文、看過教練信、改了每日目標
  Object.assign(local.lessons[0].items[0], { box: 1, attempts: 1, correct: 1, last: 'correct', lastAt: 100 });
  local.lessons[0].items[1].zh = '我改的';
  local.lessons.push({ id: 'L3', title: '新課', items: [item('e', 'E.')] });
  local.lessons = local.lessons.filter(l => l.id !== 'L2');
  local.stats.days['2026-11-10'] = { n: 5, ok: 3, err: { 冠詞: 2 }, car: 0 };
  local.stats.letters['2026-11-09'].read = true;
  local.stats.goal = 15;
  // 另一台：練了 c、同一天多 4 句、a 比較早練過一次、刪掉 b 以外沒動、新增句子 f、改了設定
  Object.assign(remote.lessons[0].items[2], { box: 2, attempts: 2, lastAt: 200 });
  Object.assign(remote.lessons[0].items[0], { box: 0, attempts: 1, last: 'wrong', lastAt: 50 });
  remote.lessons[0].items.push(item('f', 'F.'));
  remote.stats.days['2026-11-10'] = { n: 7, ok: 4, err: { 冠詞: 1, 時態: 2 }, car: 0 };
  remote.stats.days['2026-11-11'] = { n: 2, ok: 2, err: {}, car: 600 };
  remote.settings.folders = ['f1', 'f2'];

  const keepA = local.lessons[0].items[0], keepL1 = local.lessons[0];
  const out = m.mergeData(local, remote, b);
  const L1 = out.lessons.find(l => l.id === 'L1'), get = id => L1.items.find(x => x.id === id);
  ok(out === local && L1 === keepL1 && get('a') === keepA, '合併沿用這台的物件（練習中的題目不會跟資料脫鉤）');
  ok(get('a').box === 1 && get('a').last === 'correct', '同一句兩邊都練過：比較新的紀錄贏（這台）');
  ok(get('c').box === 2 && get('c').attempts === 2, '同一句兩邊都練過：比較新的紀錄贏（另一台）');
  ok(get('b').zh === '我改的', '這台改的句子文字保留');
  ok(get('f'), '另一台新增的句子留下');
  ok(out.lessons.some(l => l.id === 'L3'), '這台新增的課文留下');
  ok(!out.lessons.some(l => l.id === 'L2'), '這台刪掉的課文不會被另一台的資料救回來');
  const d10 = out.stats.days['2026-11-10'];
  ok(d10.n === 9 && d10.ok === 5, '同一天兩台都練：句數相加（3＋這台多 2＋另一台多 4）');
  ok(d10.err.冠詞 === 2 && d10.err.時態 === 2, '錯誤次數也相加');
  ok(out.stats.days['2026-11-11'].car === 600 && out.stats.days['2026-11-11'].n === 2, '只有另一台練的那天也留下');
  ok(out.stats.letters['2026-11-09'].read === true, '教練信任一邊看過就算看過');
  ok(out.stats.goal === 15, '這台改的每日目標保留');
  ok(JSON.stringify(out.settings.folders) === '["f1","f2"]', '這台沒改設定：用另一台的');

  // 另一台刪掉這台沒動的課文 → 不留；另一台改了句子文字、這台沒改 → 用另一台的
  const l2 = clone(start), r2 = clone(start);
  r2.lessons = r2.lessons.filter(l => l.id !== 'L2');
  r2.lessons[0].items[1].en = 'Bee.';
  r2.lessons[0].title = 'Unit One';
  m.mergeData(l2, r2, m.syncBase(start));
  ok(!l2.lessons.some(l => l.id === 'L2'), '另一台刪掉的課文不留');
  ok(l2.lessons[0].items[1].en === 'Bee.' && l2.lessons[0].title === 'Unit One', '這台沒改的文字、標題用另一台的');

  // 沒有 base（舊版快取）：不知道哪些是新練的，只取大的，不會重複加
  const l3 = clone(start), r3 = clone(start);
  l3.stats.days['2026-11-10'].n = 6;
  r3.stats.days['2026-11-10'].n = 4;
  m.mergeData(l3, r3, null);
  ok(l3.stats.days['2026-11-10'].n === 6 && l3.lessons.length === 2, '沒有 base 時每項取大的');
  const dd = l3.stats.days['2026-11-10'];
  ok(typeof dd.car === 'number' && dd.err && typeof dd.ok === 'number', '合併後每天的紀錄欄位齊全');

  // 開口時間、情境也要跟著同步
  const l4 = clone(start), r4 = clone(start), b4 = m.syncBase(start);
  l4.stats.days['2026-11-10'].rt = 6.5; l4.stats.days['2026-11-10'].rtn = 3;
  r4.stats.days['2026-11-10'].rt = 2.0; r4.stats.days['2026-11-10'].rtn = 1;
  r4.lessons[0].items[0].scene = { scene: '在咖啡店', goal: '點拿鐵', n: 0 };
  m.mergeData(l4, r4, b4);
  ok(l4.stats.days['2026-11-10'].rtn === 4 && Math.abs(l4.stats.days['2026-11-10'].rt - 8.5) < 1e-9, '兩台的開口時間紀錄相加');
  ok(l4.lessons[0].items[0].scene && l4.lessons[0].items[0].scene.goal === '點拿鐵', '另一台設計的情境同步過來');

  // 匯入備份預設合併、取代要另外按
  const settingsJs = fs.readFileSync(path.join(root, 'js/settings.js'), 'utf8');
  ok(/mergeData\(db, \{ lessons/.test(settingsJs) && /db\.settings = keepSettings/.test(settingsJs), '匯入備份是合併，而且不會蓋掉現在的設定');

  // 前端：衝突時合併，不再整份換掉
  const core = fs.readFileSync(path.join(root, 'js/core.js'), 'utf8');
  ok(/mergeRemote\(await run\('loadData'\)\)/.test(core) && !/applyData\(await run\('loadData'\)\)/.test(core), '存檔衝突時合併雲端資料，不丟掉這台的紀錄');
}

// ---------- 常唸錯的音和字（js/core.js、js/stats.js、js/sync.js） ----------
{
  const statsJs = fs.readFileSync(path.join(root, 'js/stats.js'), 'utf8');
  const coreJs = fs.readFileSync(path.join(root, 'js/core.js'), 'utf8');
  const grab = (src, re) => { const m = src.match(re); if (!m) throw new Error('找不到 ' + re); return m[0]; };
  const P = { list: a => (Array.isArray(a) ? a : []).filter(Boolean) };
  vm.createContext(P);
  vm.runInContext([
    'var db = { stats: { days: {} } };',
    grab(coreJs, /const PRON_CATS = \{[\s\S]*?\n\};/), grab(coreJs, /function pronCat\([\s\S]*?\n}/),
    grab(statsJs, /function dayKey\([\s\S]*?\n}/), grab(statsJs, /function addDays\([\s\S]*?\n}/), grab(statsJs, /function dayStat\([\s\S]*?\n}/),
    grab(statsJs, /const PW_DONE.*/), grab(statsJs, /const wkey = .*/), grab(statsJs, /function logPron\([\s\S]*?\n}/), grab(statsJs, /function trimPw\([\s\S]*?\n}/),
    grab(statsJs, /const pwActive = .*/), grab(statsJs, /const pwDone = .*/), grab(statsJs, /function pronWeak\([\s\S]*?\n}/),
    'this.api = { logPron, trimPw, pronCat, pwActive, pwDone, pronWeak, dayKey, PW_DONE, PW_MAX, PRON_CATS, get db() { return db; }, set db(v) { db = v; } };'
  ].join('\n'), P);
  const A = P.api;
  ok(A.pronCat('th') === 'th' && A.pronCat('TH 音') === 'th' && A.pronCat('字尾子音') === '字尾子音' && A.pronCat('V/F') === 'v/f', '發音類型：照選項或接近的寫法都歸得到類');
  ok(A.pronCat('') === '其他' && A.pronCat('鼻音') === '其他' && A.pronCat(undefined) === '其他', '發音類型：對不上的算「其他」');
  ok(/cat（問題類型，從這些選一個：th、v\/f/.test(coreJs.replace(/\$\{PRON_CAT_NAMES\}/, Object.keys(A.PRON_CATS).join('、'))) && /"kk":"","cat":""/.test(coreJs), '提示詞要 Gemini 標出每個唸錯的字是哪種問題');

  const t0 = new Date(2026, 10, 30, 9).getTime(), key = A.dayKey(t0);
  A.db = { stats: { days: {} } };
  const p1 = { items: [{ word: 'Think,', cat: 'th', kk: '[θɪŋk]', tip: '舌尖放牙齒中間' }, { word: 'good', cat: '多加母音' }, { word: 'think', cat: 'th' }] };
  let fixed = A.logPron(p1, 'I sink this is goo-de.', t0);
  const pw = A.db.stats.pw;
  ok(A.db.stats.days[key].pe.th === 2 && A.db.stats.days[key].pe['多加母音'] === 1, '每天記下各種發音問題的次數');
  ok(pw.think && pw.think.n === 1 && pw.think.w === 'think' && pw.think.kk === '[θɪŋk]' && pw.think.cat === 'th', '唸錯的字記進清單（同一句同一個字只算一次，去掉標點、不分大小寫）');
  ok(!fixed.length, '第一次唸錯：沒有「唸對了」');
  fixed = A.logPron({ items: [] }, 'I think this is good.', t0 + 1000);
  ok(fixed.join('|') === 'think|good' && pw.think.ok === 1 && pw.good.ok === 1, '以前唸錯的字，這次說到又沒被挑出來：算唸對一次：' + fixed.join('|'));
  A.logPron({ items: [] }, 'think', t0 + 2000);
  fixed = A.logPron({ items: [] }, 'Think!', t0 + 3000);
  ok(pw.think.ok === A.PW_DONE && fixed.length === 1, `連續唸對 ${A.PW_DONE} 次：最後一次還會報「唸對了」（畢業那次）`);
  ok(A.pwDone().some(e => e === pw.think) && !A.pwActive().some(e => e === pw.think), '連續唸對夠多次：從常唸錯的字畢業');
  fixed = A.logPron({ items: [] }, 'think', t0 + 4000);
  ok(!fixed.length && pw.think.ok === A.PW_DONE + 1, '已經畢業的字：照樣記，但不再每次都報');
  A.logPron({ items: [{ word: 'think', cat: 'th' }] }, 'I sink so', t0 + 5000);
  ok(pw.think.n === 2 && pw.think.ok === 0 && A.pwActive()[0] === pw.think, '畢業後又唸錯：回到清單、唸錯次數累加、排第一');
  ok(A.logPron(null, 'x', t0).length === 0, '沒有發音分析（打字作答）：不記');

  // 最近兩週最常唸錯的音（不含「其他」）
  A.db = { stats: { days: {} } };
  const today = A.dayKey(Date.now());
  A.db.stats.days[today] = { n: 3, ok: 1, err: {}, car: 0, pe: { th: 2, 其他: 9 } };
  A.db.stats.days['2000-01-01'] = { n: 3, ok: 1, err: {}, car: 0, pe: { 'r/l': 50 } };
  const w = A.pronWeak();
  ok(w.length === 1 && w[0][0] === 'th' && w[0][1] === 2, '弱點只看最近兩週，不列「其他」');

  // 清單太長：先丟改善很久的，再丟最久沒唸錯的
  const big = {};
  for (let i = 0; i < A.PW_MAX + 5; i++) big['w' + i] = { w: 'w' + i, n: 1, ok: i < 3 ? 5 : 0, at: 1000 + i, okAt: i < 3 ? 5000 + i : 0 };
  A.trimPw(big);
  ok(Object.keys(big).length === A.PW_MAX && !big.w0 && !big.w1 && !big.w2 && !big.w3 && !big.w4 && big.w5 && big['w' + (A.PW_MAX + 4)], '清單太長：先丟已改善的，再丟最舊的');

  // 兩台裝置：每天的發音問題相加、常唸錯的字合併
  const m = {}; vm.createContext(m);
  vm.runInContext(fs.readFileSync(path.join(root, 'js/sync.js'), 'utf8') + '\nthis.syncBase = syncBase; this.mergeData = mergeData;', m);
  const d0 = { lessons: [], settings: {}, stats: { days: { '2026-11-30': { n: 2, ok: 1, err: {}, car: 0, pe: { th: 1 } } } } };
  const bb = m.syncBase(d0), L = JSON.parse(JSON.stringify(d0)), R = JSON.parse(JSON.stringify(d0));
  L.stats.days['2026-11-30'].pe = { th: 3, 'r/l': 1 };
  R.stats.days['2026-11-30'].pe = { th: 2 };
  L.stats.pw = { think: { w: 'think', n: 2, ok: 0, at: 500 }, very: { w: 'very', n: 1, ok: 0, at: 100 } };
  R.stats.pw = { think: { w: 'think', n: 1, ok: 2, at: 100, okAt: 900 }, light: { w: 'light', n: 1, ok: 0, at: 50 } };
  m.mergeData(L, R, bb);
  const pe = L.stats.days['2026-11-30'].pe;
  ok(pe.th === 4 && pe['r/l'] === 1, '兩台的發音問題次數相加（1＋這台多 2＋另一台多 1）');
  ok(L.stats.pw.think.ok === 2 && L.stats.pw.think.n === 2 && L.stats.pw.very && L.stats.pw.light, '常唸錯的字：兩邊的都留，同一個字用最近有動靜的那邊、唸錯次數取大的');
  const L2 = { lessons: [], settings: {}, stats: { days: { '2026-11-30': { n: 1, ok: 0, err: {}, car: 0 } } } };
  m.mergeData(L2, { lessons: [], settings: {}, stats: { days: { '2026-11-30': { n: 1, ok: 0, err: {}, car: 0 } } } }, null);
  ok(!('pe' in L2.stats.days['2026-11-30']) && !('pw' in L2.stats), '舊資料沒有發音紀錄：合併後不會多出空欄位');

  // 📝 我的句子：兩台各自建立（id 固定），同步後是同一課、兩邊收的句子都在
  const lessonsJs = fs.readFileSync(path.join(root, 'js/lessons.js'), 'utf8');
  ok(/const MINE_ID = 'mine';/.test(lessonsJs), '我的句子的課文 id 固定');
  const mk = (id, en) => ({ id, en, zh: '中', box: 0, due: 0, attempts: 0, correct: 0, last: null, lastAnswer: '', lastAt: 0 });
  const s0 = { lessons: [], settings: {}, stats: { days: {} } }, b0 = m.syncBase(s0);
  const La = JSON.parse(JSON.stringify(s0)), Rb = JSON.parse(JSON.stringify(s0));
  La.lessons.push({ id: 'mine', title: '📝 我的句子', mine: true, items: [mk('x', "I'd like a latte.")] });
  Rb.lessons.push({ id: 'mine', title: '📝 我的句子', mine: true, items: [mk('y', 'A medium, please.')] });
  m.mergeData(La, Rb, b0);
  ok(La.lessons.length === 1 && La.lessons[0].items.map(i => i.id).sort().join() === 'x,y', '兩台各自收的我的句子：合成同一課，兩邊的句子都在');
}

// ---------- 句子編輯器（js/editor.js）＋句子順序、檢查標記的同步 ----------
{
  const edJs = fs.readFileSync(path.join(root, 'js/editor.js'), 'utf8');
  const grab = re => edJs.match(re)[0];
  const E = { uid: (() => { let n = 0; return () => 'n' + n++; })(), list: a => (Array.isArray(a) ? a : []).filter(Boolean) };
  vm.createContext(E);
  vm.runInContext([grab(/const LONG_WORDS[\s\S]*?\nconst looksTitle = .*/),grab(/function itemFlags\([\s\S]*?\n}/), grab(/function findDups\([\s\S]*?\n}/),
    grab(/const ABBR = .*/), grab(/function splitLocal\([\s\S]*?\n}/), grab(/const joinEn = .*/), grab(/const joinZh = .*/), grab(/const KEEP_META = .*/), grab(/function remake\([\s\S]*?\n}/),
    fs.readFileSync(path.join(root, 'js/lessons.js'), 'utf8').match(/function newItem\([\s\S]*?\n}/)[0],
    'Object.assign(this, { itemFlags, findDups, splitLocal, joinEn, joinZh, remake, enWords });'].join('\n'), E);
  const it = (en, zh, x) => Object.assign({ id: en + '|' + zh, en, zh, attempts: 0 }, x);
  const flags = (en, zh, x, d) => E.itemFlags(it(en, zh, x), d).join('；');
  ok(flags('I stayed up late last night.', '我昨晚很晚睡。') === '', '正常的句子不標');
  ok(/太長/.test(flags('I ' + 'really '.repeat(25) + 'like it.', '我很喜歡。')), '超過 25 個字：標太長');
  ok(/很短/.test(flags('Unit 3', '第三課')) && !flags('Thank you.', '謝謝。'), '兩個字以下、沒有句號：可能是標題；Thank you. 不算');
  ok(/像是標題/.test(flags('Unit 5 At School', '第五課 在學校')) && !flags('Good morning everyone', '大家早') && !flags('I Love You.', '我愛你。'), '沒有句號、大部分大寫開頭：像是標題');
  ok(/半句/.test(flags('When I was young,', '我小時候')) && /半句/.test(flags('and then we went home.', '然後我們回家。')), '逗號結尾、小寫開頭：好像只有半句');
  ok(/英文裡有中文字/.test(flags('Hello 你好.', '你好')) && /中文欄沒有中文/.test(flags('Hello.', 'Hello.')), '中英放反、混在一起');
  ok(/Gemini 翻的/.test(flags('Hello.', '哈囉。', { tr: true })), '中文是 Gemini 翻的：提醒看一下');
  ok(flags('Hello.', '哈囉。', { tr: true, checked: true }) === '' && flags('', '哈囉。', { checked: true }) === '缺英文', '按過「沒問題」就不標；缺字一定標');
  const g1 = { title: 'Unit 1', items: [it('Thank you.', '謝謝。'), it('thank you', '謝了')] }, g2 = { title: 'Unit 2', items: [it('Thank  You!', '感謝')] };
  const d = E.findDups([g1, g2]);
  ok(d.get('thank you|謝了') === '這課前面有一樣的句子' && d.get('Thank  You!|感謝') === '「Unit 1」裡已經有這句' && !d.has('Thank you.|謝謝。'), '重複的句子：同一課、跨課都找得到，第一次出現的不標');
  const sp = E.splitLocal('Hi, Mr. Lee. I am Tom! Nice to meet you.', '李先生你好。我是湯姆！很高興認識你。');
  ok(sp && sp.length === 3 && sp[0].en === 'Hi, Mr. Lee.' && sp[2].zh === '很高興認識你。', '好幾句黏在一起：照句號拆、Mr. 不拆、中英一句對一句');
  ok(E.splitLocal('When I was young, I lived in Taipei with my grandparents.', '我小時候跟祖父母住在台北。') === null, '一句長句：拆不開，交給 Gemini');
  ok(E.splitLocal('A. B.', '甲。') === null, '中英句數對不上：交給 Gemini');
  ok(E.joinEn('When I was young,', ' I lived here.') === 'When I was young, I lived here.' && E.joinZh('我小時候', '住這裡。') === '我小時候，住這裡。' && E.joinZh('你好。', '再見。') === '你好。再見。', '合併：英文空一格、中文缺標點補逗號');
  const old = { id: 'o', en: 'x', zh: 'y', box: 4, attempts: 5, correct: 4, from: 'chat', said: '我', scene: { goal: 'g' } };
  const r = E.remake(old, 'New.', '新。');
  ok(r.id !== 'o' && r.attempts === 0 && r.box === 0 && r.from === 'chat' && r.said === '我' && !r.scene, '拆開、合併後是新句子：新 id、紀錄重來、來源保留、情境重新設計');

  // 同步：句子順序、檢查標記
  const m = {};
  vm.createContext(m);
  vm.runInContext(fs.readFileSync(path.join(root, 'js/sync.js'), 'utf8') + '\nthis.syncBase = syncBase; this.mergeData = mergeData;', m);
  const mk = (id, x) => Object.assign({ id, en: id.toUpperCase() + '.', zh: '中' + id, box: 0, due: 0, attempts: 0, correct: 0, last: null, lastAnswer: '', lastAt: 0 }, x);
  const start = { lessons: [{ id: 'L', title: 'U', items: ['a', 'b', 'c', 'd'].map(id => mk(id)) }], settings: {}, stats: { days: {} } };
  const clone = o => JSON.parse(JSON.stringify(o)), b = m.syncBase(start);
  const order = d => d.lessons[0].items.map(x => x.id).join('');
  // 這台把 d 移到最前面；另一台加了 e、練了 b
  const l1 = clone(start), r1 = clone(start);
  l1.lessons[0].items.unshift(l1.lessons[0].items.pop());
  r1.lessons[0].items.push(mk('e'));
  Object.assign(r1.lessons[0].items[1], { box: 2, attempts: 1, lastAt: 9 });
  m.mergeData(l1, r1, b);
  ok(order(l1) === 'dabce' && l1.lessons[0].items.find(x => x.id === 'b').box === 2, '這台調過順序：照這台的，另一台新加的接在後面、練習紀錄照樣合併');
  // 這台沒動順序、另一台調過：照另一台的
  const l2 = clone(start), r2 = clone(start);
  r2.lessons[0].items.reverse();
  m.mergeData(l2, r2, b);
  ok(order(l2) === 'dcba', '這台沒調順序：照另一台的');
  // 舊版 base 沒有順序：照另一台（跟以前一樣）
  const l3 = clone(start), r3 = clone(start), b3 = clone(b);
  delete b3.lessons.L.order;
  l3.lessons[0].items.reverse();
  m.mergeData(l3, r3, b3);
  ok(order(l3) === 'abcd', '舊版 base 沒有順序：照雲端的');
  // 檢查標記：另一台按了「沒問題」、這台沒動 → 同步過來；這台改了中文 → 用這台的
  const l4 = clone(start), r4 = clone(start);
  l4.lessons[0].items[0].tr = true; r4.lessons[0].items[0].tr = true;
  const b4 = m.syncBase(clone(l4));
  delete r4.lessons[0].items[0].tr; r4.lessons[0].items[0].checked = true;
  l4.lessons[0].items[1].zh = '這台改的'; r4.lessons[0].items[1].checked = true;
  m.mergeData(l4, r4, b4);
  const [x0, x1] = l4.lessons[0].items;
  ok(x0.checked === true && !('tr' in x0), '另一台按了「沒問題」：同步過來，「Gemini 翻的」也拿掉');
  ok(x1.zh === '這台改的' && !x1.checked, '這台改過的句子：用這台的文字和標記');
  ok(m.syncBase({ lessons: [{ id: 'L', items: [mk('a')] }] }).lessons.L.items.a === 'A.\n中a', '沒有標記的句子：base 的字串跟舊版一樣');
  // 這台拆開一句（新的 id 放在中間）：同步後還在原本的位置，不會跑到最後
  const l5 = clone(start), r5 = clone(start);
  l5.lessons[0].items.splice(1, 1, mk('b1'), mk('b2'));
  r5.lessons[0].items.push(mk('e'));
  m.mergeData(l5, r5, b);
  ok(order(l5) === 'ab1b2cde', '這台拆開的句子：同步後留在原本的位置（另一台新加的在最後）：' + order(l5));

  // 課文：順序、暫停、句子在課文之間移動
  const L = (id, ids, x) => Object.assign({ id, title: id, items: ids.map(i => mk(i)) }, x);
  const s6 = { lessons: [L('A', ['a1', 'a2']), L('B', ['b1']), L('C', ['c1'])], settings: {}, stats: { days: {} } }, b6 = m.syncBase(s6);
  const lo = d => d.lessons.map(l => l.id).join('');
  const l6 = clone(s6), r6 = clone(s6);
  l6.lessons.unshift(l6.lessons.pop());   // 這台：C 移到最前面（先學）
  r6.lessons.push(L('D', ['d1']));        // 另一台：加了 D
  m.mergeData(l6, r6, b6);
  ok(lo(l6) === 'CABD', '這台調了課文順序：照這台的，另一台新加的課接在後面：' + lo(l6));
  const l7 = clone(s6), r7 = clone(s6);
  r7.lessons.reverse();
  l7.lessons.splice(1, 0, L('N', ['n1']));   // 這台：在 A 後面另成一課 N
  m.mergeData(l7, r7, b6);
  ok(lo(l7) === 'CBAN', '另一台調了順序：照另一台的；這台另成的一課跟在原本的前一課後面：' + lo(l7));
  const l8 = clone(s6), r8 = clone(s6);
  r8.lessons[1].paused = true;      // 另一台暫停 B
  l8.lessons[2].paused = true;      // 這台暫停 C
  const b8l = clone(s6); b8l.lessons[0].paused = true; const b8 = m.syncBase(b8l), l8b = clone(b8l), r8b = clone(b8l);
  delete r8b.lessons[0].paused;     // 另一台把 A 改回繼續
  m.mergeData(l8, r8, b6);
  m.mergeData(l8b, r8b, b8);
  ok(l8.lessons[1].paused === true && l8.lessons[2].paused === true && !l8.lessons[0].paused, '暫停：兩邊各自暫停的課都暫停');
  ok(!l8b.lessons[0].paused, '另一台改回繼續、這台沒動：繼續');
  // 句子移到別課：另一台把 a2 移到 B，這台同時練了 a2 → 移過去、紀錄是這台的、只出現一次
  const l9 = clone(s6), r9 = clone(s6);
  r9.lessons[1].items.push(r9.lessons[0].items.pop());
  Object.assign(l9.lessons[0].items[1], { box: 3, attempts: 2, lastAt: 50 });
  const keep9 = l9.lessons[0].items[1];
  m.mergeData(l9, r9, b6);
  const where = (d, id) => d.lessons.filter(l => l.items.some(x => x.id === id)).map(l => l.id).join();
  ok(where(l9, 'a2') === 'B' && l9.lessons[1].items[1] === keep9 && keep9.box === 3, '另一台移到別課：跟著移、沿用這台的物件和比較新的紀錄');
  // 這台把 b1 移到 A、另一台練了 b1 → 留在 A、紀錄用另一台比較新的
  const l10 = clone(s6), r10 = clone(s6);
  l10.lessons[0].items.push(l10.lessons[1].items.pop());
  Object.assign(r10.lessons[1].items[0], { box: 2, attempts: 1, lastAt: 70 });
  m.mergeData(l10, r10, b6);
  ok(where(l10, 'b1') === 'A' && l10.lessons[0].items[2].box === 2, '這台移到別課：留在新的課、另一台比較新的紀錄也合進來');
  // 這台把 c1 移到新的一課 N、另一台練了 c1
  const l11 = clone(s6), r11 = clone(s6);
  l11.lessons.push(L('N', [])); l11.lessons[3].items.push(l11.lessons[2].items.pop());
  Object.assign(r11.lessons[2].items[0], { box: 4, attempts: 3, lastAt: 80 });
  m.mergeData(l11, r11, b6);
  ok(where(l11, 'c1') === 'N' && l11.lessons.find(l => l.id === 'N').items[0].box === 4, '移到另成的一課：另一台的紀錄也合進來');
  // 兩邊把同一句移到不同的課：只留一個
  const l12 = clone(s6), r12 = clone(s6);
  l12.lessons[1].items.push(l12.lessons[0].items.pop());
  r12.lessons[2].items.push(r12.lessons[0].items.pop());
  m.mergeData(l12, r12, b6);
  ok(where(l12, 'a2').split(',').length === 1, '兩邊把同一句移到不同的課：只出現一次');
  ok(b6.order === 'A B C' && b6.lessons.A.paused === false, 'base 記下課文順序和暫停');
  const l13 = clone(s6), r13 = clone(s6);
  l13.lessons[0].dropped = ['x']; r13.lessons[0].dropped = ['y'];
  m.mergeData(l13, r13, b6);
  ok(l13.lessons[0].dropped.sort().join() === 'x,y', '刪掉過的檔案句子：兩台的都記著');

  // 重新匯入：只列出變的地方
  const lsJs = fs.readFileSync(path.join(root, 'js/lessons.js'), 'utf8');
  vm.runInContext(lsJs.match(/function importDiff\([\s\S]*?\n}/)[0] + '\nthis.importDiff = importDiff;', E);
  const f = (en, x) => Object.assign({ id: 'f' + en, en, zh: '中' }, x);
  const lessons = [
    { id: 'U', sourceId: 'F', dropped: ['deleted one'], items: [
      f('Hello there.', { src: 'Hello there.' }),
      f('I am Tom!', { src: 'I am Tom.' }),                 // 自己改過英文
      f('Old line.', { src: 'Old line.' }),                 // 檔案裡拿掉了
      f('My own line.', { own: true }),                     // 自己加的
      f('Legacy line.'),                                    // 舊版匯入、沒有 src
      f('Gone legacy.')                                     // 舊版匯入、檔案裡拿掉了
    ] },
    { id: 'V', items: [f('Moved here.', { src: 'Moved here.' })] }   // 移到別課的
  ];
  const fresh = ['Hello there.', 'I am Tom.', 'Legacy line.', 'Moved here.', 'Deleted one.', 'Brand new.', 'Brand new.'].map(en => ({ en, zh: '中' }));
  const d2 = E.importDiff(fresh, lessons, 'F');
  ok(d2.add.map(x => x.en).join('|') === 'Brand new.', '只有真的新的句子要加（重複的算一次）：' + d2.add.map(x => x.en).join('|'));
  ok(d2.same === 4 && d2.dropped === 1, '沒變的（含改過字、移到別課的）4 句不動、之前刪掉的 1 句不加回來');
  ok(d2.gone.map(g => g.id).join() === 'fOld line.,fGone legacy.', '檔案裡沒有了：列出來；自己加的不算：' + d2.gone.map(g => g.id).join());

  // 🏷️ 挑主題練：重複的只留一句（練最多次的那句），順序照第一次出現
  const tpJs = fs.readFileSync(path.join(root, 'js/topic.js'), 'utf8');
  vm.runInContext([tpJs.match(/const dupKey = .*/)[0], tpJs.match(/function groupDups\([\s\S]*?\n}/)[0], 'this.groupDups = groupDups;'].join('\n'), E);
  const w = (id, en, attempts = 0) => ({ id, en, zh: '中', attempts });
  const gs = E.groupDups([w('a', 'Swing the bat.'), w('b', 'bat'), w('c', 'swing the bat', 3), w('d', 'The bat'), w('e', 'Run to first base!'), w('f', 'A bat', 1)]);
  ok(gs.length === 3 && gs.map(g => g.it.id).join() === 'c,f,e', '重複的合併：大小寫、標點、a/an/the 不算，留練最多次的：' + gs.map(g => g.it.id).join());
  ok(gs[0].dups.map(x => x.id).join() === 'a' && gs[1].dups.map(x => x.id).sort().join() === 'b,d', '記下合併掉的是哪幾句（可以從課文刪掉）');
}

// ---------- 🎯 本週要教什麼（js/week.js） ----------
const weekTests = (async () => {
  const read = f => fs.readFileSync(path.join(root, 'js', f), 'utf8');
  const code = read('week.js'), cut = code.indexOf('// 錄音：說要教什麼');
  const mk = (id, en, x) => Object.assign({ id, en, zh: '中' + id, box: 0, due: 0, attempts: 0, correct: 0, lastAt: 0 }, x);
  const els = {}, toasts = [], calls = [];
  const el = () => ({ classList: { toggle() {}, add() {}, remove() {} }, scrollIntoView() {}, value: '', innerHTML: '', textContent: '' });
  let n = 0, reply = () => ({}), drive = {}, badFolder = false;
  const W = {
    console, Date, $: s => els[s] || (els[s] = el()), toast: t => toasts.push(t), esc: s => String(s), save() {}, renderSetup() {}, audioModel: () => 'a', rec: null, car: null, loaded: false,
    WEEK_REC: { label: '🎤' }, uid: () => 'n' + n++, DAY: 864e5,
    db: { lessons: [], settings: { folders: ['F1', 'F2'] }, stats: { days: {} } },
    gemini: async (sys, user, audio) => { calls.push({ sys, user, audio }); return reply(calls.length, user); },
    run: async (fn, a) => {
      if (fn === 'listDriveFiles') { if (badFolder && a === 'F2') throw new Error('x'); return { files: Object.keys(drive).filter(id => drive[id].folder === a).map(id => ({ id, name: drive[id].name })) }; }
      if (drive[a].text == null) throw new Error('讀不到');
      return { title: drive[a].name, text: drive[a].text };
    }
  };
  vm.createContext(W);
  const g = (f, re) => read(f).match(re)[0];
  vm.runInContext([
    g('editor.js', /const hasZh = .*/), g('editor.js', /const enWords = .*/), g('editor.js', /const normEn = .*/),
    g('practice.js', /const list = .*/), g('practice.js', /const activeLessons = .*/), g('practice.js', /const everyItem = .*/), g('practice.js', /function allItems\([\s\S]*?\n}/),
    g('lessons.js', /const findItem = .*/), g('lessons.js', /function newItem\([\s\S]*?\n}/), "const MINE_ID = 'mine';", g('lessons.js', /const mineLesson = .*/),
    g('topic.js', /const dupKey = .*/), g('topic.js', /function groupDups\([\s\S]*?\n}/), g('topic.js', /function topicLocal\([\s\S]*?\n}/), g('topic.js', /const lessonOf = .*/),
    "const goal = () => 10, dayKey = () => 'd', dayStat = () => ({ n: 0 });", g('stats.js', /function todayPlan\([\s\S]*?\n}/),
    code.slice(0, cut),
    'Object.assign(this, { weekRows, weekFind, weekKeep, weekItems, weekCur, todayPlan, findIt: findItem, getPick: () => weekPick, getBusy: () => weekBusy });'
  ].join('\n'), W);

  // 挑句子的規則
  const lines = [mk('a', 'Swing the rope.'), mk('b', 'Line up!'), mk('c', 'Jump with both feet.')];
  const files = [{ name: '第57天', text: '1. **Let’s get into groups of six.** 我們分成六人一組。\n2. Take turns — being the turner. 輪流。\n3. swing the ROPE! 甩繩。\n4. I can do it!' }];
  const best = mk('a2', 'swing the rope', { attempts: 5 });
  const rows = W.weekRows([
    { f: 1, en: 'I can do it!', zh: '我做得到！', who: 'S' }, { n: 1, who: 'T' }, { n: 2, who: 'T' }, { n: 99, who: 'T' },
    { f: 1, en: "Let's get into groups of six.", zh: '我們分成六人一組。', who: 'T' }, { f: 1, en: 'Swing the rope!', zh: '甩繩。', who: 'T' },
    { f: 1, en: 'Make a big circle now.', zh: '圍成大圈。', who: 'T' }, { f: 1, en: 'groups of si', zh: '半個字', who: 'T' }, { f: 1, en: 'Take turns being the turner.', zh: '', who: 'T' }, { f: 3, en: 'I can do it!', zh: 'x' }
  ], lines, files, lines.concat(best));
  ok(rows.map(r => r.it.en).join('|') === "swing the rope|Let's get into groups of six.|I can do it!", '老師口令排前面；重複的、兩個字以下的、教材裡找不到的、沒中文的都不收：' + rows.map(r => r.it.en).join('|'));
  ok(rows[0].it === best && !rows[0].file, '課文已經有的用練最多次的那句，練習紀錄接得下去');
  ok(rows[1].file === '第57天' && rows[1].it.src === "Let's get into groups of six." && rows[1].it.attempts === 0, '教材裡的新句子：記下從哪份來');

  // 整個流程：先看標題、再讀內容；還沒匯入的教材不用先匯入
  W.db.lessons = [
    { id: 'L1', title: '第01天｜跳繩 D1', sourceId: 'done', items: [mk('a', 'Swing the rope.'), mk('c', 'Jump with both feet.', { attempts: 2, due: 1 }), mk('w', 'Rope')] },
    { id: 'L2', title: '樂樂棒球', items: [mk('x', 'Hit the ball hard.', { attempts: 1, due: 5 }), mk('y', 'Run to first base.')] },
    { id: 'L3', title: '專練', drill: true, items: [mk('z', 'Drill this one now.')] }
  ];
  drive = { done: { folder: 'F1', name: '第01天｜跳繩 D1', text: 'x' }, d57: { folder: 'F1', name: '第57天｜長繩 D7', text: files[0].text }, bad: { folder: 'F2', name: '第58天', text: null }, ball: { folder: 'F2', name: '樂樂棒球', text: 'Hit it.' } };
  reply = i => i === 1 ? { said: '', topic: '長繩分組', lessons: [1, 1, 9], files: [1, 2] }
    : { picks: [{ n: 1, who: 'T' }, { f: 1, en: 'Let’s get into groups of six.', zh: '我們分成六人一組。', who: 'T' }, { n: 2, who: 'T' }] };
  await W.weekFind('下週教長繩分組', null);
  ok(calls.length === 2, '只問 Gemini 兩次：' + calls.length);
  ok(/1｜第57天｜長繩 D7/.test(calls[0].user) && !/教材】[\s\S]*第01天/.test(calls[0].user) && !/專練/.test(calls[0].user), '第一次只給標題：匯入過的教材、專練不列');
  ok(/我們分成六人一組/.test(calls[1].user) && /1｜Swing the rope\./.test(calls[1].user) && !/｜Rope｜/.test(calls[1].user) && !/Hit the ball/.test(calls[1].user), '第二次給教材內容和相關課文的句子，只有一個字的、無關的課不給');
  const p = W.getPick();
  ok(p.name === '長繩分組' && p.rows.length === 3 && p.sel.size === 3 && /1 份教材讀不到/.test(p.note), '有一份教材讀不到：照樣挑，並說一聲：' + p.note);
  ok(W.db.lessons.length === 3 && !W.db.stats.week, '還沒確認前不動課文');
  W.weekKeep();
  const nl = W.db.lessons[3];
  ok(nl && nl.title === '🎯 長繩分組' && nl.week && nl.items.length === 1 && !nl.sourceId, '確認後：新句子收進「🎯 長繩分組」，原教材之後仍可整份匯入');
  ok(W.weekItems().map(it => it.id).join() === ['a', nl.items[0].id, 'c'].join(), '本週重點照挑的順序');

  // 今天的練習：本週到期 → 本週新句子 → 其他到期 → 其他新句子
  const q = W.todayPlan();
  ok(q.queue.map(it => it.id).join() === ['c', 'a', nl.items[0].id, 'x', 'w', 'y', 'z'].join() && q.nw === 3, '今天的練習先出本週重點：' + q.queue.map(it => it.id).join());
  W.db.lessons[0].paused = true;
  ok(W.todayPlan().queue[0].id === 'c' && !W.todayPlan().queue.some(it => it.id === 'w'), '課暫停了，自己挑進本週重點的還是會出，其他的不出');
  delete W.db.lessons[0].paused;
  const keepL = W.db.lessons;
  W.db.lessons = [{ id: 'B', title: 'B', items: Array.from({ length: 30 }, (_, i) => mk('q' + i, 'Sentence number ' + i, { attempts: 1, due: i + 1 })) }];
  W.db.stats.week = { name: 'k', ids: Array.from({ length: 15 }, (_, i) => 'q' + (29 - i)), at: 1 };
  const o = W.todayPlan();
  ok(o.queue.every(it => +it.id.slice(1) >= 15) && o.overflow.length === 15 && o.overflow.every(it => +it.id.slice(1) < 15), '待複習太多要往後排時，本週重點的不往後排');
  W.db.stats.week = { off: true, at: 2 };
  ok(W.todayPlan().queue.map(it => it.id).join() === Array.from({ length: 10 }, (_, i) => 'q' + i).join() && W.todayPlan().overflow.length === 20, '沒有本週重點時，跟原本一樣照到期日');
  W.db.lessons = keepL;

  // 車上聽過、還沒說過的先出：本週的還是最前面
  const now = Date.now();
  W.db.stats.week = { name: 'k', ids: ['a', 'c'], at: 3 };
  Object.assign(W.findIt('a'), { heardAt: now - 1000 }); Object.assign(W.findIt('y'), { heardAt: now - 1000 });
  Object.assign(W.findIt('w'), { heardAt: now - 30 * 36e5 }); Object.assign(W.findIt('x'), { heardAt: now - 1000, lastAt: now - 500 });
  const hq = W.todayPlan();
  ok(hq.queue.slice(0, 4).map(it => it.id).join() === 'a,c,y,x' && hq.nh === 2, '本週裡聽過的 → 本週其他 → 車上聽過的 → 其他；聽完已經說過的、超過一天的不算：' + hq.queue.map(it => it.id).join());

  // 🔊 先把本週的語音備好
  const waits = [], made = [], has = new Set();
  let voice = async () => ({});
  Object.assign(W, { loaded: true, window: { caches: 1 }, navigator: {}, setTimeout: (f, ms) => { waits.push(ms / 1000); setImmediate(f); },
    voiceHas: async (t, s, l) => has.has([t, s, l].join()), voiceData: async (t, s, l) => { made.push(t); await voice(t); has.add([t, s, l].join()); return {}; } });
  vm.runInContext(g('car.js', /const carVoices = .*/) + '\n' + g('car.js', /const carReady = .*/) + '\nObject.assign(this, { weekPrep, prepNow: () => prep, prepClear: () => { prep = null; } });', W);
  const line = () => els['#weekPrep'].innerHTML;
  W.navigator = { connection: { type: 'cellular' } };
  await W.weekPrep();
  ok(!made.length && /備好 0 \/ 2 句/.test(line()) && /行動網路/.test(line()) && /data-week-prep/.test(line()), '行動網路：不自動下載，給按鈕自己決定');
  await W.weekPrep(true);
  ok(made.length === 6 && /都備好了/.test(line()), '按了就備：2 句各 3 段（中文、英文、慢速英文）');
  W.prepClear(); W.navigator = {}; made.length = 0;
  await W.weekPrep();
  ok(!made.length && /都備好了/.test(line()), '已經備好的不重做');
  has.clear(); W.prepClear(); W.db.settings.car = { twice: false }; let failN = 1;
  voice = async () => { if (failN-- > 0) throw new Error('今天的語音額度用完了，先改用瀏覽器語音'); };
  await W.weekPrep();
  ok(waits.join() === '60' && /都備好了/.test(line()) && has.size === 4, '一次要太多：休息 1 分鐘再接著備；設定只唸一次就不備慢速');
  has.clear(); W.prepClear(); waits.length = 0; voice = async () => { throw new Error('今天的語音額度用完了，先改用瀏覽器語音'); };
  await W.weekPrep();
  ok(waits.join() === '60' && !W.prepNow().run && /額度暫時用完/.test(line()) && /data-week-prep/.test(line()), '真的用完了：停下來說明，可以晚點再按');
  has.clear(); W.prepClear(); voice = async t => { if (t === '中a') throw new Error('語音產生失敗：x'); };
  await W.weekPrep();
  ok(/備好 1 \/ 2 句/.test(line()) && /有 1 句產生失敗/.test(line()), '有一句一直失敗：跳過它，其他的照備');
  has.clear(); W.prepClear(); voice = async () => { W.car = {}; };
  await W.weekPrep();
  ok(W.prepNow() === null, '開始開車聽：先備的停下來，結束後可以重新接著備');
  W.car = null; delete W.db.settings.car;
  // 打開 App：讀到雲端資料後接著備沒備完的（重畫首頁的時候還沒算載入好）
  has.clear(); W.prepClear(); W.loaded = false; voice = async () => {};
  const run0 = W.run, rt0 = W.renderToday;
  Object.assign(W, { run: async () => ({ rev: 1, hasKey: true }), rev: 1, dirty: false, session: null, hasKey: true, chat: null, tidyLessons: () => false, cacheData() {}, renderToday() {}, refreshTab() {} });
  vm.runInContext(g('settings.js', /async function syncFromServer[\s\S]*?\n\}/) + '\nthis.syncFromServer = syncFromServer;', W);
  await W.syncFromServer(true);
  for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r));
  ok(has.size === 6 && /都備好了/.test(line()), '打開 App 讀到雲端資料後，自動接著備本週的語音');
  Object.assign(W, { run: run0, renderToday: rt0, loaded: false });

  // 出狀況時
  calls.length = 0; toasts.length = 0; badFolder = true;
  reply = () => { throw new Error('超過免費額度'); };
  await W.weekFind('跳繩', null);
  ok(W.getPick() && W.getPick().rows.map(r => r.it.id).join() === 'a,c' && /超過免費額度/.test(W.getPick().note) && /1 個雲端資料夾讀不到/.test(W.getPick().note), 'Gemini 連不上：先列出課文裡找得到的，並說明原因');
  vm.runInContext('weekPick = null', W);
  await W.weekFind('下週教游泳', null);
  ok(!W.getPick() && /超過免費額度/.test(toasts.join()) && W.getBusy() === '', '課文裡也找不到：直接說原因，按鈕恢復');
  toasts.length = 0; reply = () => ({ said: '', topic: '', lessons: [], files: [] });
  await W.weekFind(null, { data: 'x' });
  ok(/沒有聽清楚/.test(toasts.join()) && !W.getPick(), '錄音沒聽清楚：請使用者再說一次');

  // 兩台裝置：比較晚設定的贏；取消不會被舊的蓋回來
  const m = {};
  vm.createContext(m);
  vm.runInContext(read('sync.js') + '\nthis.mergeData = mergeData;', m);
  const d = week => ({ lessons: [], settings: {}, stats: Object.assign({ days: {} }, week && { week }) });
  const merged = (a, b) => m.mergeData(d(a), d(b), null).stats.week;
  ok(merged({ name: '舊', at: 1 }, { name: '新', at: 2 }).name === '新' && merged({ name: '新', at: 2 }, { name: '舊', at: 1 }).name === '新', '本週重點：兩台都設過，用比較晚的');
  ok(merged(null, { name: '新', at: 2 }).name === '新' && merged({ name: '新', at: 2 }, null).name === '新', '本週重點：只有一台有，兩台都會有');
  ok(merged({ off: true, at: 3 }, { name: '舊', at: 1 }).off === true, '取消之後，不會被另一台的舊重點蓋回來');
})().catch(e => ok(false, '本週重點測試出錯：' + e.stack));

// ---------- 🚗 開車聽：語音沒好先跳過、聽完換自己說（js/car.js） ----------
const carTests = (async () => {
  const read = f => fs.readFileSync(path.join(root, 'js', f), 'utf8');
  const els = {}, toasts = [], started = [];
  const el = () => { const c = new Set(); return { c, value: '', innerHTML: '', textContent: '', style: {}, checked: false, classList: { add: x => c.add(x), remove: x => c.delete(x), toggle: (x, on) => on ? c.add(x) : c.delete(x) } }; };
  const $ = s => els[s] || (els[s] = el());
  let timers = [], n = 0;
  const player = { on: {}, src: '', paused: true, ended: false, duration: 12, currentTime: 0, addEventListener(k, f) { this.on[k] = f; }, play() { this.paused = false; return Promise.resolve(); }, pause() { this.paused = true; } };
  const has = new Set();
  let voice = () => Promise.resolve({ data: '', mime: '' });
  const C = {
    console, Date, Math, Map, Set, Promise, Float32Array, $, toast: t => toasts.push(t), save() {}, DAY: 864e5, CAR_ACTIVE_SEC: 600,
    setTimeout: (f, ms) => { timers.push({ f, s: Math.round(ms / 1000) }); }, window: {}, navigator: {}, document: { hidden: false }, voicePlayer: player,
    URL: { createObjectURL: () => 'blob:' + n++, revokeObjectURL() {} }, Blob: function () {}, base64ToBytes: () => new Uint8Array(4), encodeWav: () => new Uint8Array(4), resample: a => a,
    db: { settings: {}, lessons: [] }, dayStat: () => day, dayKey: () => 'd', goal: () => 3, findItem: id => items.find(x => x.id === id), todayType: () => 'oral',
    unlockVoice() {}, startSession: (q, type, intro) => started.push([q.map(x => x.id).join(), type, intro]), endSession: () => started.push('home'), rotate: a => a, pick: () => [],
    voiceData: (t, s, l) => voice(t), voiceHas: async t => has.has(t.slice(1))
  };
  const day = { car: 0, n: 0 };
  const items = ['a', 'b', 'c', 'd', 'e'].map(id => ({ id, zh: '中' + id, en: 'E' + id, attempts: 0, due: 0 }));
  vm.createContext(C);
  vm.runInContext(read('car.js') + '\nObject.assign(this, { startCar, carSayItems, getCar: () => car });', C);
  const tick = async () => { for (let i = 0; i < 12; i++) await new Promise(r => setImmediate(r)); };
  const fire = async s => { const t = timers.filter(x => x.s === s); timers = timers.filter(x => x.s !== s); t.forEach(x => x.f()); await tick(); };
  const start = async (opt = {}) => { timers = []; toasts.length = 0; C.db.settings.car = { think: 3, twice: false, loop: opt.loop !== false }; C.startCar(items.slice()); await tick(); };
  const never = new Promise(() => {}), good = () => Promise.resolve({ data: '', mime: '' });

  // 第一句連線卡住，第三句已經備好
  voice = t => t.endsWith('a') || t.endsWith('b') ? never : good();
  has.clear(); has.add('c');
  $('#carThink').value = '3'; $('#carTwice').value = '0'; $('#carLoop').value = '1';
  await start();
  ok(C.getCar().i === 0 && timers.some(x => x.s === 8), '語音還沒好：先等 8 秒');
  await fire(8);
  ok(C.getCar().i === 2 && player.src.startsWith('blob:') && /先播備好的句子/.test(toasts.join()), '等太久：跳到這台裝置已經備好的句子，繼續播');
  ok(!items[0].heardAt && !items[1].heardAt, '跳過的不算聽過，下次會先出');
  player.ended = true; player.on.pause(); player.on.ended(); player.ended = false; await tick();
  ok(items[2].heardAt > 0 && C.getCar().i === 3 && C.getCar().playing && day.car === 12, '播完接下一句，記下聽過和秒數');

  // 車子熄火、藍牙斷線：手機自己暫停
  ok($('#carSay').c.has('hidden'), '播放中不顯示「換我說」');
  player.paused = true; player.on.pause();
  ok(!C.getCar().playing && !$('#carSay').c.has('hidden') && /換我說這 1 句/.test($('#carSay').textContent), '手機自己停了：畫面變成暫停，出現「換我說」');
  $('#carSay').onclick();
  ok(started.pop().join('|') === 'c|oral|🚗 剛剛車上聽過的' && C.getCar() === null, '按「換我說」：直接練剛剛聽完的句子');

  // 沒有備好的可以跳：再等一下，還是沒有就用瀏覽器語音
  has.clear(); voice = () => never;
  await start(); await fire(8);
  ok(C.getCar().i === 0 && timers.some(x => x.s === 17), '沒有備好的句子可以跳：再多等一下');
  await fire(17);
  ok(/語音等太久了，先用瀏覽器語音/.test($('#carStatus').textContent), '還是沒有：改用瀏覽器語音，不會一直停在準備中');
  $('#carQuit').onclick({ preventDefault() {} });
  ok(started.pop() === 'home', '一句都沒聽完就結束：直接回首頁');

  // 語音失敗（額度用完）
  voice = t => t.endsWith('a') ? Promise.reject(new Error('額度用完')) : good();
  has.add('d'); C.document.hidden = false;
  await start();
  ok(C.getCar().i === 0 && /額度用完/.test($('#carStatus').textContent), '螢幕開著：照原本用瀏覽器語音唸這句');
  $('#carQuit').onclick({ preventDefault() {} }); started.pop();
  C.document.hidden = true;
  await start();
  ok(C.getCar().i === 3, '螢幕關著時瀏覽器語音唸不出來：跳到備好的句子');
  $('#carQuit').onclick({ preventDefault() {} }); started.pop();
  C.document.hidden = false; $('#carLoop').value = '0'; has.clear(); has.add('a'); voice = () => never;
  await start({ loop: false }); C.getCar().i = 1; await fire(8);
  ok(C.getCar().i === 1, '設定播完就停時，不往回跳到前面的句子');
  $('#carQuit').onclick({ preventDefault() {} }); started.pop(); $('#carLoop').value = '1';

  // 結束：接著說
  const later = Date.now() + 864e5;
  Object.assign(items[0], { attempts: 2, due: later }); Object.assign(items[1], { attempts: 1, due: 1 });
  ok(C.carSayItems(items).map(x => x.id).join() === 'b,c,d', '換我說：該複習的、沒練過的先出，不超過每日目標');
  ok(C.carSayItems([items[0]]).length === 1 && C.carSayItems([{ id: '不在了' }]).length === 0, '只聽了已經會的也可以說；課文裡刪掉的不出');
  voice = good; await start();
  for (let i = 0; i < 2; i++) { player.ended = true; player.on.ended(); player.ended = false; await tick(); }
  $('#carQuit').onclick({ preventDefault() {} });
  ok(/聽了 2 句/.test($('#summary').innerHTML) && /換我說這 2 句/.test($('#summary').innerHTML) && !$('#summary').c.has('hidden'), '按結束：先問要不要把剛剛聽的說一遍');
  $('#carSayGo').onclick();
  ok(started.pop()[0] === 'b,a', '說的就是剛剛聽的那幾句');
})().catch(e => ok(false, '開車聽測試出錯：' + e.stack));

// ---------- 長課文分段整理（js/lessons.js） ----------
(async () => {
  const src = fs.readFileSync(path.join(root, 'js/lessons.js'), 'utf8');
  const grab = re => src.match(re)[0];
  const calls = [];
  let failPart = 0, failTimes = 0;
  const L = {
    EXTRACT_PROMPT: 'P', uid: (() => { let n = 0; return () => 'id' + n++; })(), setTimeout: f => f(),
    // 假的 Gemini：把「要整理的內容」每一行當成一句英文
    gemini: async (sys, input) => {
      calls.push(input);
      const main = /【要整理的內容】\n([\s\S]*?)(\n\n【後文|$)/.exec(input);
      const body = main ? main[1] : input;
      const no = +(/^S(\d+)/m.exec(body) || [])[1];
      if (failPart && body.includes('S' + failPart + ' ') && failTimes > 0) { failTimes--; throw new Error('Gemini 目前忙線，請過一下再按一次'); }
      return body.split('\n').filter(Boolean).map(l => ({ en: l.trim(), zh: '中' + no }));
    }
  };
  vm.createContext(L);
  vm.runInContext([grab(/function splitLesson\([\s\S]*?\n}/), grab(/function joinParts\([\s\S]*?\n}/), grab(/async function extractItems\([\s\S]*?\n}/),
    grab(/function newItem\([\s\S]*?\n}/), 'const extractMemo = new Map();',
    'this.splitLesson = splitLesson; this.joinParts = joinParts; this.extractItems = extractItems; this.extractMemo = extractMemo;'].join('\n'), L);

  const short = L.splitLesson('Hello.\n你好。');
  ok(short.length === 1 && short[0].before === '' && short[0].after === '', '短課文不分段');
  const lines = Array.from({ length: 120 }, (_, i) => `S${i} ` + 'word '.repeat(9) + '.');
  const text = lines.join('\n');
  const parts = L.splitLesson(text);
  ok(parts.length >= 3 && parts.every(p => p.main.length <= 2500), '長課文切成幾段，每段不超過 2500 字：' + parts.length + ' 段');
  ok(parts.map(p => p.main).join('\n') === text, '照行切，內容一個字都沒少、順序不變');
  ok(parts[1].before === parts[0].main.slice(-300) && parts[0].after === parts[1].main.slice(0, 300), '每段附上前後文，跨段的中文翻譯找得到');
  const oneLine = L.splitLesson(Array.from({ length: 200 }, (_, i) => `Sentence number ${i} is here.`).join(' '));
  ok(oneLine.length >= 2 && oneLine.every(p => p.main.length <= 2500), '沒有換行的一大段，照句號切開');

  const j = L.joinParts([[{ en: 'A.' }, { en: 'B.' }, { en: 'C.' }], [{ en: 'c' }, { en: 'D.' }, { en: 'D.' }]]);
  ok(j.map(x => x.en).join('|') === 'A.|B.|C.|D.|D.', '段落交界重複的句子略過；同一段裡刻意重複的（對話）保留');
  let threw = '';
  try { L.joinParts([[], []]); } catch (e) { threw = e.message; }
  ok(/沒有找到英文句子/.test(threw), '整份都沒有句子時給中文訊息');

  // 中途一段一直失敗：給第幾段的訊息；再按一次只重做失敗的那段
  calls.length = 0;
  failPart = 40; failTimes = 2;
  const prog = [];
  let err = '';
  try { await L.extractItems(text, (d, t) => prog.push(d + '/' + t)); } catch (e) { err = e.message; }
  const total = parts.length, bad = parts.findIndex(p => p.main.includes('S40 ')) + 1;
  ok(new RegExp(`第 ${bad}／${total} 段整理失敗`).test(err) && /再按一次會接著整理/.test(err), '有一段失敗時說是第幾段、可以再按一次：' + err);
  ok(prog[0] === '0/' + total, '一開始就顯示共幾段');
  const firstCalls = calls.length;
  calls.length = 0;
  const items = await L.extractItems(text);
  ok(calls.length < firstCalls && calls.length >= 1, `再按一次時已經好的段落不重做（第二次呼叫 ${calls.length} 次）`);
  ok(items.length === 120 && items[0].en.startsWith('S0 ') && items[119].en.startsWith('S119 '), '全部 120 句都整理出來，順序正確');
  ok(calls.every(c => /【要整理的內容】/.test(c)), '分段時標出要整理的內容和前後文');
  ok(L.extractMemo.size === 0, '全部成功後清掉暫存，之後重新匯入會重新整理');

  // 暫時錯誤自動再試一次，不用使用者按
  calls.length = 0; failPart = 0;
  failPart = 3; failTimes = 1;
  const again = await L.extractItems(text);
  ok(again.length === 120, '某段第一次忙線，自動再試一次就成功');

  calls.length = 0; failPart = 0;
  await L.extractItems('Hello.\n你好。');
  ok(calls.length === 1 && calls[0] === 'Hello.\n你好。', '短課文照原本的方式送，不加標記');

  // 金鑰問題不重試
  calls.length = 0;
  L.gemini = async () => { calls.push(1); throw new Error('金鑰或模型名稱有問題：bad'); };
  try { await L.extractItems('Hi.'); } catch (e) {}
  ok(calls.length === 1, '金鑰錯誤不重試');
})().catch(e => ok(false, '分段整理測試出錯：' + e.stack)).then(() => voiceTests).then(() => weekTests).then(() => carTests).then(() => finishTests());

// ---------- 句子很多時輪著出（開車聽、練習） ----------
{
  const R = {}; vm.createContext(R);
  vm.runInContext(fs.readFileSync(path.join(root, 'js/practice.js'), 'utf8').match(/function rotate\([\s\S]*?\n}/)[0] + '\nthis.rotate = rotate;', R);
  const q = [{ id: 'a', heardAt: 200 }, { id: 'b', heardAt: 100 }, { id: 'c' }, { id: 'd' }];
  ok(R.rotate(q, 'heardAt').map(x => x.id).join('') === 'cdba', '沒聽過的排前面（照原本順序），聽過的從最久以前開始');
  ok(q.map(x => x.id).join('') === 'abcd', '不改到原本的清單');

  const m = {}; vm.createContext(m);
  vm.runInContext(fs.readFileSync(path.join(root, 'js/sync.js'), 'utf8') + '\nthis.syncBase = syncBase; this.mergeData = mergeData;', m);
  const data = items => ({ lessons: [{ id: 'L', title: 't', items }], settings: {}, stats: { days: {} } });
  const item = (id, heardAt) => Object.assign({ id, en: id, zh: id }, heardAt ? { heardAt } : {});
  const local = data([item('a', 500), item('b'), item('c', 100)]);
  m.mergeData(local, data([item('a', 300), item('b', 400), item('c', 900)]), m.syncBase(data([item('a'), item('b'), item('c')])));
  ok(local.lessons[0].items.map(x => x.heardAt).join() === '500,400,900', '兩台聽到哪裡合併時取比較新的');
}

// ---------- 安裝到手機桌面 ----------
{
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  let m = {};
  try { m = JSON.parse(fs.readFileSync(path.join(root, 'manifest.webmanifest'), 'utf8')); ok(true); }
  catch (e) { ok(false, 'manifest 格式錯誤：' + e.message); }
  ok(m.name && m.short_name && m.display === 'standalone' && m.start_url && m.scope === './', 'manifest 有名稱、獨立視窗、起始網址');
  ok(!/^\//.test(m.start_url) && m.icons.every(i => !/^\//.test(i.src)), '路徑都是相對的（網站在 /english-tutor/ 底下）');
  const png = f => { const b = fs.readFileSync(path.join(root, f)); return b.readUInt32BE(0) === 0x89504e47 ? [b.readUInt32BE(16), b.readUInt32BE(20)] : null; };
  m.icons.forEach(i => { const s = png(i.src); ok(s && i.sizes === `${s[0]}x${s[1]}`, '圖示尺寸正確：' + i.src); });
  ok(m.icons.some(i => i.sizes === '192x192') && m.icons.some(i => i.sizes === '512x512') && m.icons.some(i => i.purpose === 'maskable'), '有 192、512 和遮罩圖示');
  ok(String(png('icons/apple-touch-icon.png')) === '180,180', 'iPhone 圖示 180×180');
  ok(/rel="manifest" href="manifest\.webmanifest"/.test(html) && /rel="apple-touch-icon"/.test(html), '網頁有連到 manifest 和 iPhone 圖示');
  const sw = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
  try { new vm.Script(sw); ok(true); } catch (e) { ok(false, 'sw.js 語法錯誤：' + e.message); }
  const shell = JSON.parse(sw.match(/const SHELL = (\[.*\]);/)[1].replace(/'/g, '"'));
  ok(shell.filter(f => f !== './').every(f => fs.existsSync(path.join(root, f))), 'sw.js 要存的檔案都存在');
  ok([...html.matchAll(/<script src="(js\/[\w-]+\.js)"/g)].every(m => shell.includes('./' + m[1])), '每個程式檔都在 sw.js 的離線清單裡');
  ok(/req\.method !== 'GET'/.test(sw) && /origin !== location\.origin/.test(sw), 'sw.js 不碰後端呼叫');
}

// ---------- 這台裝置存的語音 ----------
// 以前存錯的中文語音要清掉、英文的留著；後端還沒更新時，中文不能存進來
const voiceTests = (async () => {
  const src = fs.readFileSync(path.join(root, 'js/audio.js'), 'utf8');
  const code = src.slice(src.indexOf("const VOICE_STORE"), src.indexOf('// Gemini 回傳 WAV 或原始 PCM'));
  const load = async (entries, reply) => {
    const m = new Map(entries), calls = [];
    const store = { keys: async () => [...m.keys()].map(url => ({ url })), delete: async r => m.delete(r.url), match: async k => m.has(k) ? { json: async () => m.get(k) } : undefined, put: async (k, r) => { m.set(k, r.body); } };
    const V = { location: { origin: 'https://x' }, caches: { open: async () => store }, Response: function (b) { this.body = JSON.parse(b); }, logPerf() {}, run: async (fn, text, slow, lang) => { calls.push(lang + ':' + text); return reply(text); } };
    vm.createContext(V);
    vm.runInContext(code + '\nthis.voiceData = voiceData; this.voiceHas = voiceHas;', V);
    await new Promise(r => setTimeout(r, 0));
    return { V, m, calls };
  };
  const u = (...p) => 'https://x/__voice/' + encodeURIComponent(p.join('|'));
  const old = [[u('zh', 'normal', '太棒了！'), { data: '別句' }], [u('en', 'normal', 'Great!'), { data: 'great' }]];
  const a = await load(old, t => ({ data: t, v: 2 }));
  ok(!a.m.has(u('zh', 'normal', '太棒了！')) && a.m.has(u('en', 'normal', 'Great!')), '打開時清掉以前存錯的中文語音，英文的留著');
  ok((await a.V.voiceData('太棒了！', false, 'zh')).data === '太棒了！' && a.calls.length === 1, '中文重新跟後端拿，不用以前存的');
  ok((await a.V.voiceData('太棒了！', false, 'zh')).data === '太棒了！' && a.calls.length === 1, '拿到對的之後存在這台裝置，第二次不用再拿');
  ok((await a.V.voiceData('Great!', false, '')).data === 'great' && a.calls.length === 1, '英文直接用原本存好的');
  const b = await load([], t => ({ data: t }));
  await b.V.voiceData('太棒了！', false, 'zh'); await b.V.voiceData('Great!', false, '');
  ok(b.m.size === 1 && b.m.has(u('en', 'normal', 'Great!')), '後端還是舊版時，中文語音不存在這台裝置（可能是別句的）');
  // 先備語音和開車聽同時要同一段：只跟後端要一次
  const c = await load([], async t => { await new Promise(r => setTimeout(r, 5)); if (t === 'bad') throw new Error('x'); return { data: t, v: 2 }; });
  await Promise.all([c.V.voiceData('Hi.', false, ''), c.V.voiceData('Hi.', false, ''), c.V.voiceData('Hi.', true, '')]);
  ok(c.calls.length === 2, '同一段語音同時要，只產生一次（慢速是另一段）：' + c.calls.length);
  ok(await c.V.voiceHas('Hi.', false, '') && !await c.V.voiceHas('Hi.', false, 'zh') && !await c.V.voiceHas('Bye.', false, ''), '查得到這段語音有沒有備好');
  await c.V.voiceData('bad', false, '').catch(() => {}); await c.V.voiceData('bad', false, '').catch(() => {});
  ok(c.calls.length === 4, '失敗的不會一直記著，下次再要一次');
})().catch(e => ok(false, '裝置語音測試出錯：' + e.stack));

// 分段整理的測試是非同步的，等它跑完再印結果
function finishTests() {
  console.log(`\n通過 ${pass}／失敗 ${fail}`);
  process.exit(fail ? 1 : 0);
}
