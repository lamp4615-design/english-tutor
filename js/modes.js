// 多元題型：聽音選意思、句子重組、克漏字、跟讀、看中文說英文，以及依熟練度自動選題型的智慧模式
// 每種題型：ui＝要顯示的共用按鈕、cap＝答對最多升到第幾階、show＝出題、submit／hint＝自己處理送出和提示（沒有就用看中文說英文的）
const MODES = {
  listen: { icon: '👂', name: '聽音選意思', prompt: '聽英文，選出正確的中文意思', ui: [], cap: 1, show: showListen },
  order: { icon: '🧩', name: '句子重組', prompt: '看中文，把英文字卡排回正確順序', ui: ['submit'], cap: 2, show: showOrder, submit: checkOrder, submitLabel: '檢查' },
  cloze: { icon: '✏️', name: '克漏字', prompt: '看中文，填入空格裡的英文', ui: ['hint', 'submit'], cap: 3, show: showCloze, submit: checkCloze, hint: clozeHint, submitLabel: '檢查' },
  shadow: { icon: '🗣️', name: '跟讀', prompt: '聽完跟著唸出來', ui: ['mic'], cap: 3, show: showShadow },
  speak: { icon: '💬', name: '看中文說英文', prompt: '請用英文說出：', ui: ['answer', 'mic', 'hint', 'submit'], cap: INTERVALS.length - 1, show: showSpeak },
  scene: { icon: '🎭', name: '情境反應', prompt: '在這個情境，你會怎麼說？', ui: ['answer', 'mic', 'hint', 'submit'], cap: INTERVALS.length - 1, show: showScene },
  // floor：沒說好時退到第幾階就好（原句其實會了，只是還不會套用，不用從頭來）
  vary: { icon: '🔄', name: '換句話說', prompt: '用同一個句型，說說看：', ui: ['answer', 'mic', 'hint', 'submit'], cap: INTERVALS.length - 1, floor: 3, show: showVary }
};

// 智慧模式的難度階梯：新句子或剛答錯 → 聽 → 排 → 填空／跟讀輪流 → 自己說 → 精熟後自己說和換句話說輪流
// 口說（oral）：全部用說的。新句子先跟讀一次 → 看中文說英文 → 熟悉了（第 3 階以上）改成情境反應，練在生活裡用得出來
// → 精熟了（第 5 階以上）情境反應和換句話說輪流，練到同一個句型能套在別的事情上
function baseMode(it, type) {
  const b = it.box || 0;
  if (type === 'smart') return b === 0 ? 'listen' : b === 1 ? 'order' : b === 2 ? (canRecord() && it.attempts % 2 ? 'shadow' : 'cloze') : b >= 5 && it.attempts % 2 ? 'vary' : 'speak';
  if (type === 'oral') return !it.attempts ? 'shadow' : b >= 5 ? (it.attempts % 2 ? 'vary' : 'scene') : b >= 3 ? 'scene' : 'speak';
  return type;
}
function modeFor(it, type) {
  let m = baseMode(it, type);
  // 這一句做不了這種題型時，換下一種
  if (m === 'vary' && !(it.vary && it.vary.en && it.vary.zh)) m = type === 'smart' ? 'speak' : 'scene';
  if (m === 'scene' && !(it.scene && it.scene.goal)) m = 'speak';
  if (m === 'listen' && !distractors(it, 1).length) m = 'order';
  if (m === 'order' && words(it.en).length < 3) m = 'cloze';
  if (m === 'cloze' && !blankCandidates(words(it.en)).length) m = 'speak';
  if (m === 'shadow' && !canRecord()) m = 'speak';
  return m;
}
const canRecord = () => !!(navigator.mediaDevices && window.MediaRecorder);
const words = en => en.trim().split(/\s+/).filter(Boolean);
// 比對用：去掉前後標點、統一撇號、不分大小寫
const core = w => w.replace(/[’‘]/g, "'").replace(/^[^\w']+|[^\w']+$/g, '').toLowerCase();
function shuffle(a) {
  const r = a.slice();
  for (let i = r.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [r[i], r[j]] = [r[j], r[i]]; }
  return r;
}
function sayRow(text) {
  return `<div class="say-row"><button class="btn" data-say="${esc(text)}" id="sayNormal">🔊 再聽一次</button>` +
    `<button class="btn" data-say="${esc(text)}" data-slow="1">🐢 慢速</button></div>`;
}
$('#modeArea').addEventListener('click', e => { const b = e.target.closest('[data-say]'); if (b) playVoice(b, b.dataset.say, !!b.dataset.slow); });
// 後面 3 題如果要聽，先把語音準備好，輪到時不用等
function preloadNext() {
  session.queue.slice(session.i + 1, session.i + 4).forEach(nx => {
    const m = modeFor(nx, session.type);
    if (['listen', 'shadow'].includes(m)) loadVoice(nx.en).catch(() => {});
    if (m === 'scene' && nx.scene.cue) loadVoice(nx.scene.cue).catch(() => {});
  });
}
// 這一題要說出的英文和題目的中文：換句話說是新句子，其他題型是課文句子
const target = (it, mode) => mode === 'vary' && it.vary ? it.vary : it;

// ---------- 👂 聽音選意思 ----------
// 錯的選項優先從同一課挑，意思比較接近，才不會一看就知道
function distractors(it, k) {
  const own = db.lessons.find(l => l.items.includes(it));
  const others = db.lessons.filter(l => l !== own).flatMap(l => l.items);
  const seen = new Set([it.zh]), out = [];
  for (const x of shuffle(own ? own.items : []).concat(shuffle(others))) {
    if (out.length >= k) break;
    if (x.zh && x.en && !seen.has(x.zh)) { seen.add(x.zh); out.push(x.zh); }
  }
  return out;
}
function showListen(it) {
  const opts = shuffle([it.zh, ...distractors(it, 3)]);
  $('#modeArea').innerHTML = sayRow(it.en) +
    `<div class="opts">${opts.map(o => `<button class="btn opt" data-opt="${esc(o)}">${esc(o)}</button>`).join('')}</div>`;
  playVoice($('#sayNormal'), it.en);
}
$('#modeArea').addEventListener('click', e => {
  const b = e.target.closest('[data-opt]');
  if (!b || !session || session.answered) return;
  const it = current(), right = b.dataset.opt === it.zh;
  document.querySelectorAll('[data-opt]').forEach(x => x.classList.toggle('right', x.dataset.opt === it.zh));
  if (!right) b.classList.add('picked-wrong');
  finish(b.dataset.opt, { verdict: right ? 'correct' : 'wrong', errors: [], note: right ? '' : `正確的意思是「${it.zh}」。再聽一次原句，注意關鍵字。` });
});

// ---------- 🧩 句子重組 ----------
function showOrder(it) {
  const w = words(it.en);
  let pool = shuffle(w.map((_, i) => i));
  for (let k = 0; k < 10 && pool.every((v, i) => core(w[v]) === core(w[i])); k++) pool = shuffle(pool);   // 不要剛好排好
  session.order = { w, pool, picked: [] };
  renderOrder();
}
function renderOrder() {
  const o = session.order;
  const chip = (i, where) => `<button class="chip" data-chip="${i}" data-where="${where}">${esc(o.w[i])}</button>`;
  $('#modeArea').innerHTML = `<div class="chips ans">${o.picked.map(i => chip(i, 'ans')).join('')}</div>` +
    `<div class="chips">${o.pool.map(i => chip(i, 'pool')).join('')}</div>`;
}
$('#modeArea').addEventListener('click', e => {
  const b = e.target.closest('[data-chip]');
  if (!b || !session || session.answered || session.mode !== 'order') return;
  const o = session.order, i = +b.dataset.chip;
  const [from, to] = b.dataset.where === 'pool' ? [o.pool, o.picked] : [o.picked, o.pool];
  from.splice(from.indexOf(i), 1);
  to.push(i);
  renderOrder();
});
function checkOrder(it) {
  if (session.answered) return;
  const o = session.order;
  if (o.pool.length) { toast(`還有 ${o.pool.length} 張字卡沒排`); return; }
  const ans = o.picked.map(i => o.w[i]).join(' ');
  const got = o.picked.map(i => core(o.w[i])), want = o.w.map(core);
  const same = got.filter((x, i) => x === want[i]).length;
  const verdict = same === want.length ? 'correct' : same >= want.length * 0.6 ? 'partial' : 'wrong';
  finish(ans, {
    verdict,
    errors: verdict === 'correct' ? [] : [{ type: '語序', wrong: ans, fix: it.en, explain: '對照下面的課文原句，看看哪幾個字的位置不同。' }],
    note: verdict === 'correct' ? '' : '英文的語序常常跟中文不一樣，多唸幾次原句，順序會變成直覺。'
  });
}

// ---------- ✏️ 克漏字 ----------
const PREPS = ['in', 'on', 'at', 'to', 'for', 'with', 'from', 'of', 'by', 'about', 'into', 'over', 'under', 'after', 'before', 'during', 'between', 'through', 'around'];
const ARTICLES = ['a', 'an', 'the'];
const STOP = ['i', 'you', 'he', 'she', 'it', 'we', 'they', 'is', 'am', 'are', 'was', 'were', 'be', 'and', 'or', 'but', 'my', 'your', 'his', 'her', 'its', 'our', 'their', 'this', 'that', 'do', 'does', 'did', 'not'];
function blankCandidates(w) {
  return w.map((x, i) => i).filter(i => /^[a-z']+$/.test(core(w[i])));
}
// 這兩週最常錯的是介系詞或冠詞，就優先挖那種字
function weakType() {
  const t = {}, today = dayKey(Date.now());
  for (let i = 0; i < 14; i++) Object.entries(dayStat(addDays(today, -i)).err || {}).forEach(([k, c]) => t[k] = (t[k] || 0) + c);
  return ['介系詞', '冠詞'].filter(k => t[k]).sort((a, b) => t[b] - t[a])[0];
}
const wordType = c => PREPS.includes(c) ? '介系詞' : ARTICLES.includes(c) ? '冠詞' : '用字';
// 一句挖一個空，9 個字以上挖兩個；兩個空不相鄰
function pickBlanks(w) {
  const cand = blankCandidates(w), weak = weakType();
  const focus = cand.filter(i => weak && wordType(core(w[i])) === weak);
  const content = cand.filter(i => core(w[i]).length >= 3 && !STOP.includes(core(w[i])) && !PREPS.includes(core(w[i])))
    .sort((a, b) => core(w[b]).length - core(w[a]).length);
  const out = [];
  const add = from => { for (const i of shuffle(from.slice(0, 3))) if (!out.some(j => Math.abs(j - i) < 2)) { out.push(i); return; } };
  add(focus.length ? focus : content.length ? content : cand);
  if (w.length >= 9) add(content.length ? content : cand);
  return out.sort((a, b) => a - b);
}
function showCloze(it) {
  const w = words(it.en), blanks = pickBlanks(w);
  session.cloze = { w, blanks };
  $('#modeArea').innerHTML = '<div class="cloze">' + w.map((x, i) => {
    if (!blanks.includes(i)) return esc(x);
    const m = x.match(/^([^\w'’]*)(.*?)([^\w'’]*)$/);
    return `${esc(m[1])}<input data-blank="${i}" size="${Math.max(3, core(x).length)}" autocomplete="off" autocapitalize="off" spellcheck="false">${esc(m[3])}`;
  }).join(' ') + '</div>';
  const first = $('#modeArea input');
  if (first) first.focus();
}
function clozeHint() {
  const c = session.cloze;
  session.hints++;
  c.blanks.forEach(i => { $(`[data-blank="${i}"]`).placeholder = core(c.w[i]).slice(0, session.hints); });
  $('#modeArea input').focus();
}
$('#modeArea').addEventListener('keydown', e => {
  if (!e.target.matches('[data-blank]') || e.key !== 'Enter' || e.isComposing) return;
  e.preventDefault(); e.stopPropagation();   // 不要讓 Enter 同時觸發「下一題」
  const inputs = [...document.querySelectorAll('[data-blank]')], k = inputs.indexOf(e.target);
  if (k < inputs.length - 1 && !inputs[k + 1].value) inputs[k + 1].focus(); else checkCloze(current());
});
function checkCloze(it) {
  if (session.answered) return;
  const c = session.cloze, inp = i => $(`[data-blank="${i}"]`);
  if (!c.blanks.some(i => inp(i).value.trim())) { toast('請先填入英文'); return; }
  const errors = [];
  let right = 0;
  c.blanks.forEach(i => {
    const want = core(c.w[i]), ok = core(inp(i).value) === want;
    inp(i).classList.add(ok ? 'ok' : 'no');
    if (ok) right++;
    else errors.push({ type: wordType(want), wrong: inp(i).value.trim() || '（空白）', fix: want, explain: `這裡要填「${want}」。` });
  });
  const ans = c.w.map((x, i) => c.blanks.includes(i) ? (inp(i).value.trim() || '___') : x).join(' ');
  finish(ans, { verdict: right === c.blanks.length ? 'correct' : right ? 'partial' : 'wrong', errors });
}

// ---------- 🗣️ 跟讀 ----------
// 標準發音播完就自動開始錄音（自動錄音開著時），聽完直接跟著唸
function showShadow(it) {
  $('#modeArea').innerHTML = `<div class="shadow-en">${esc(it.en)}</div>` + sayRow(it.en);
  session.afterVoice = autoRec() && canRecord();
  playVoice($('#sayNormal'), it.en);
}

// ---------- 💬 看中文說英文 ----------
// 用說的（預設）：題目一出現就開始聽，不用按；要打字的話按「⌨️ 打字」
function showSpeak() {
  if (session.typing || !canRecord()) { autoFocus($('#answer')); return; }
  if (autoRec()) { voicePlayer.pause(); startRecording(PRACTICE_REC); }
}

// ---------- 🎭 情境反應 ----------
// 不給中文句子，給一個生活情境（有時對方先說一句），自己判斷當下該說什麼。課文句子當參考說法，換個說法合適也算對
// 情境存在句子的 scene 裡：{ scene 在哪裡發生什麼事, who 對方是誰, cue 對方先說的英文, goal 你想表達的意思, n 用過幾次 }
function showScene(it) {
  const sc = it.scene;
  sc.n = (sc.n || 0) + 1;
  $('#modeArea').innerHTML = `<div class="scene"><div class="where">📍 ${esc(sc.scene)}</div>` +
    (sc.cue ? `<div class="cue">🧑 ${esc(sc.who || '對方')}：<b>${esc(sc.cue)}</b> <button class="speak" data-say="${esc(sc.cue)}" title="再聽一次">🔊</button></div>` : '') +
    `<div class="goal">💭 你想：${esc(sc.goal)}</div></div>`;
  if (session.typing || !canRecord()) { autoFocus($('#answer')); return; }
  voicePlayer.pause();
  // 對方先說話：唸完才開始錄音、才開始算反應時間（像真的對話）；沒有對方就直接開始
  if (sc.cue) { session.afterVoice = true; playVoice(null, sc.cue); }
  else if (autoRec()) startRecording(PRACTICE_REC);
}
const wantsScene = (it, type) => baseMode(it, type) === 'scene';
// 還沒有情境、或同一個情境已經用了 2 次：重新設計（一直同一個情境，練到最後是在背情境）
const sceneStale = it => !(it.scene && it.scene.goal) || (it.scene.n || 0) >= 2;
function sceneInput(it) {
  const sc = it.scene || {};
  return `情境：${sc.scene || ''}\n${sc.cue ? `對方（${sc.who || '對方'}）先說：${sc.cue}\n` : ''}學生想表達的意思：${sc.goal || ''}\n課文的參考說法：${it.en}`;
}
// ---------- 🔄 換句話說 ----------
// 精熟的句子：保留原句最值得學的句型，換掉人、事、時、地，說一件新的事。看得到句型提示和新的中文，看不到原句
// 新句子存在 it.vary：{ en, zh, pattern 句型提示, n 用過幾次 }；同一個用 2 次就換新的（練的是套用，不是背新句子）
const VARY_PROMPT = `你是英文家教，要幫台灣的成人學生練「套用句型」：他已經能說出課文句子，現在要能用同一個句型說新的內容。你會收到幾個英文句子（附中文和 id），請替每一句寫一個新句子。
規則：
- 保留原句最值得學的句型或片語，換掉人、事、時、地等內容，變成另一件日常生活會說的事。
- en：新的英文句子，長度和難度跟原句差不多；zh：自然的繁體中文。
- pattern：簡短的句型提示，讓學生知道要套哪個句型（例如 "stay up late"、"Could I get ___, please?"）。
- 意思不能跟原句一樣，也不要只換一個字。
- 用 id 對應收到的句子，每一句都要有。
只輸出 JSON：{"items":[{"id":"","en":"","zh":"","pattern":""}]}`;
function showVary(it) {
  const v = it.vary;
  v.n = (v.n || 0) + 1;
  $('#qZh').textContent = v.zh;
  $('#modeArea').innerHTML = v.pattern ? `<div class="scene"><div>🔁 要套用的句型：<b>${esc(v.pattern)}</b></div></div>` : '';
  if (session.typing || !canRecord()) { autoFocus($('#answer')); return; }
  if (autoRec()) { voicePlayer.pause(); startRecording(PRACTICE_REC); }
}
const wantsVary = (it, type) => baseMode(it, type) === 'vary';
const varyStale = it => !(it.vary && it.vary.en && it.vary.zh) || (it.vary.n || 0) >= 2;
async function makeVaries(items) {
  for (let i = 0; i < items.length; i += 15) {
    const part = items.slice(i, i + 15);
    const r = await gemini(VARY_PROMPT, JSON.stringify(part.map(it => ({ id: it.id, en: it.en, zh: it.zh }))));
    const byId = new Map(list(r && r.items).filter(x => x && x.id && x.en && x.zh).map(x => [String(x.id), x]));
    part.forEach(it => {
      const x = byId.get(it.id);
      if (x && normEn(x.en) !== normEn(it.en)) it.vary = { en: String(x.en).trim(), zh: String(x.zh).trim(), pattern: String(x.pattern || '').trim(), n: 0 };
    });
  }
  save();
}

// 一次請 Gemini 設計 15 句的情境；失敗的句子這次就用看中文說英文
async function makeScenes(items) {
  for (let i = 0; i < items.length; i += 15) {
    const part = items.slice(i, i + 15);
    const r = await gemini(SCENE_PROMPT, JSON.stringify(part.map(it => ({ id: it.id, en: it.en, zh: it.zh }))));
    const byId = new Map(list(r && r.items).filter(x => x && x.id && x.scene && x.goal).map(x => [String(x.id), x]));
    part.forEach(it => {
      const x = byId.get(it.id);
      if (x) it.scene = { scene: String(x.scene).trim(), who: String(x.who || '').trim(), cue: String(x.cue || '').trim(), goal: String(x.goal).trim(), n: 0 };
    });
  }
  save();
}
