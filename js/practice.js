// 練習流程：選題、作答、批改結果、練習結果
// ---------- 練習設定 ----------
// ⏸ 暫停的課不排進每天的練習、「全部課文」也不含；在下拉選單特別選它還是可以練
const activeLessons = () => db.lessons.filter(l => !l.paused);
function allItems(lessonId) {
  if (lessonId === 'topic') return topicItems();   // 🏷️ 挑主題練（js/topic.js）
  if (lessonId === 'week') return weekItems();     // 🎯 本週重點（js/week.js）
  const ls = lessonId === 'all' ? activeLessons() : db.lessons.filter(l => l.id === lessonId);
  return ls.flatMap(l => l.items).filter(it => it.en && it.zh);
}
// 每一句（含暫停的課）：查有沒有收過、算熟練度用
const everyItem = () => db.lessons.flatMap(l => l.items).filter(it => it.en && it.zh);
// 課文分三區：📝 我的句子、課文（照學習順序，上面的先學）、專練
function lessonGroups() {
  return { mine: db.lessons.filter(l => l.id === MINE_ID), main: db.lessons.filter(l => l.id !== MINE_ID && !l.drill), drills: db.lessons.filter(l => l.drill) };
}
function pick(mode, lessonId) {
  const items = allItems(lessonId), now = Date.now();
  if (mode === 'all') return items.slice();
  if (mode === 'wrong') return items.filter(it => it.attempts > 0 && it.last !== 'correct');
  const reviews = items.filter(it => it.attempts > 0 && it.due <= now).sort((a, b) => a.due - b.due);
  const fresh = items.filter(it => it.attempts === 0);
  return reviews.concat(fresh);
}
// 輪著出：沒碰過的排前面（照原本順序），都碰過了就從最久以前的開始。句子很多、一次只練一部分時，下次接著後面的
// field：開車聽看 heardAt（聽完的時間），練習看 lastAt（作答的時間）
function rotate(items, field) {
  return items.slice().sort((a, b) => (a[field] || 0) - (b[field] || 0));
}
function renderSetup() {
  if (session) return;
  renderToday();
  renderWeek();
  const has = db.lessons.length > 0;
  $('#noLesson').classList.toggle('hidden', has);
  $('#setupForm').classList.toggle('hidden', !has);
  if (!has) return;
  const sel = $('#selLesson'), prev = sel.value, g = lessonGroups();
  const opt = l => `<option value="${l.id}">${l.paused ? '⏸ ' : ''}${esc(l.title)}</option>`;
  const tn = topicItems().length, wn = weekItems().length;
  sel.innerHTML = (db.lessons.length > 1 ? `<option value="all">全部課文${db.lessons.some(l => l.paused) ? '（暫停的除外）' : ''}</option>` : '') +
    (wn ? `<option value="week">🎯 本週：${esc(weekCur().name)}（${wn} 句）</option>` : '') +
    (tn ? `<option value="topic">🏷️ 主題：${esc(topicStore.cur.name)}（${tn} 句）</option>` : '') +
    g.mine.concat(g.main).map(opt).join('') + (g.drills.length ? `<optgroup label="🎯 專練">${g.drills.map(opt).join('')}</optgroup>` : '');
  if ([...sel.options].some(o => o.value === prev)) sel.value = prev;
  // 剛打開 App、剛設好本週重點、另一台換了：先選本週重點（之後照你手動選的）。取消了就回到待複習
  const wk = wn ? weekCur().at : 0;
  if (wk !== weekSelected) {
    if (wn) sel.value = 'week';
    $('#selMode').value = wn ? 'all' : 'due';
    weekSelected = wk;
  }
  // 題型下拉選單：打開 App 時換成上次用的（之後在這次打開期間就照你手動選的）
  const ty = db.settings.selType;
  renderTopic();
  if (!typeRestored && ty && [...$('#selType').options].some(o => o.value === ty)) { $('#selType').value = ty; typeRestored = true; }
  // 題數也一樣
  const cnt = db.settings.selCount;
  if (!countRestored && cnt && [...$('#selCount').options].some(o => o.value === cnt)) { $('#selCount').value = cnt; countRestored = true; }
  updateCounts();
}
let typeRestored = false, countRestored = false;
function updateCounts() {
  const id = $('#selLesson').value;
  const items = allItems(id);
  const now = Date.now();
  const fresh = items.filter(it => it.attempts === 0).length;
  const due = items.filter(it => it.attempts > 0 && it.due <= now).length;
  const wrong = items.filter(it => it.attempts > 0 && it.last !== 'correct').length;
  const heard = items.filter(it => it.heardAt).length;
  $('#counts').textContent = `待複習 ${due} 題、新句子 ${fresh} 題、錯題 ${wrong} 題，共 ${items.length} 句` + (heard ? `（開車聽過 ${heard} 句）` : '');
}
$('#selLesson').onchange = updateCounts;
$('#selCount').onchange = () => { db.settings.selCount = $('#selCount').value; countRestored = true; save(); };
$('#startBtn').onclick = () => {
  let q = pick($('#selMode').value, $('#selLesson').value);
  if ($('#selMode').value !== 'due') q = rotate(q, 'lastAt');   // 待複習本來就照到期日輪
  const n = +$('#selCount').value;
  if (n) q = q.slice(0, n);
  if (!q.length) { toast($('#selMode').value === 'wrong' ? '沒有錯題，太棒了！' : '目前沒有要複習的題目，可以改選「全部依序」'); return; }
  const id = $('#selLesson').value;
  startSession(q, $('#selType').value, id === 'topic' ? `🏷️ ${topicStore.cur.name}` : id === 'week' ? `🎯 ${weekCur().name}` : '');
  db.settings.selType = $('#selType').value;   // 記住上次選的題型
  save();
};

// ---------- 作答 ----------
// type：smart＝依熟練度自動選題型；oral＝口說（跟讀 → 看中文說英文 → 情境反應）；或指定一種題型
// intro：每題上方的提醒（弱點專練的規則）
async function startSession(queue, type = 'smart', intro = '') {
  unlockVoice();   // 在按鈕的點擊裡先解鎖播放器，聽力題、情境題的對方才能自動唸
  wakeAudio();     // 同樣要在點擊裡叫醒，才量得到開口時間、說完自動送出
  const s = session = { queue, i: 0, results: [], before: snapshot(), type, intro };
  $('#letterCard').classList.add('hidden');
  $('#home').classList.add('hidden');
  $('#summary').classList.add('hidden');
  $('#quiz').classList.remove('hidden');
  // 情境反應、換句話說要先請 Gemini 準備（整批一次，存在句子裡，下次直接用）；兩種同時準備
  const uniq = a => [...new Set(a)];
  const needS = uniq(queue.filter(it => wantsScene(it, type) && sceneStale(it)));
  const needV = uniq(queue.filter(it => wantsVary(it, type) && varyStale(it)));
  if (needS.length || needV.length) {
    showPreparing(needV.length ? 'Gemini 正在準備題目（情境、換句話說）…' : 'Gemini 正在設計生活情境…', needV.length && !needS.length ? MODES.vary : MODES.scene);
    await Promise.all([
      needS.length && makeScenes(needS).catch(e => toast('情境準備失敗，這次先用看中文說英文：' + e.message)),
      needV.length && makeVaries(needV).catch(e => toast('換句話說準備失敗，這次先用別的題型：' + e.message))
    ]);
    if (session !== s) return;
  }
  showQuestion();
}
function showPreparing(text, m = MODES.scene) {
  $('#progText').textContent = '準備中…';
  $('#progBar').style.width = '0%';
  ['#qIntro', '#qZh', '#qHint', '#rtBox', '#result', '#nextActions', '#askActions', '#answer'].forEach(s => $(s).classList.add('hidden'));
  $('#qMode').textContent = `${m.icon} ${m.name}`;
  $('#qPrompt').textContent = text;
  $('#modeArea').innerHTML = '';
}
function current() { return session.queue[session.i]; }
const rtTarget = () => db.settings.rtTarget == null ? 5 : +db.settings.rtTarget;
const todayType = () => db.settings.todayType || 'oral';
// 用說的題型：會量開口時間、說完自動送出
const VOICE_MODES = ['speak', 'scene', 'vary'];
function showQuestion() {
  const it = current(), n = session.queue.length;
  cancelRecording();
  wakeAudio();
  if (session.recUrl) { URL.revokeObjectURL(session.recUrl); session.recUrl = null; }
  session.hints = 0; session.answered = false; session.afterVoice = false;
  session.shownAt = performance.now(); session.onsetAt = null;
  const mode = session.mode = modeFor(it, session.type), m = MODES[mode];
  $('#progText').textContent = `第 ${session.i + 1} 題 / 共 ${n} 題`;
  $('#progBar').style.width = (session.i / n * 100) + '%';
  $('#qIntro').textContent = session.intro;
  $('#qIntro').classList.toggle('hidden', !session.intro);
  $('#qMode').textContent = `${m.icon} ${m.name}`;
  $('#qPrompt').textContent = m.prompt;
  $('#qZh').textContent = it.zh;
  $('#qZh').classList.toggle('hidden', mode === 'listen' || mode === 'scene');   // 聽力題的中文就是答案；情境題不給翻譯
  $('#qHint').classList.add('hidden');
  $('#modeArea').innerHTML = '';
  $('#answer').value = ''; $('#answer').disabled = false;
  // 用說的題型：打字框和「送出」先收起來，只留一個「⌨️ 打字」，要打字時再按
  const typing = session.typing || !canRecord(), voice = VOICE_MODES.includes(mode) && !typing;
  const ui = voice ? m.ui.filter(k => k !== 'answer' && k !== 'submit').concat('type') : m.ui;
  Object.entries({ answer: '#answer', mic: '#micBtn', hint: '#hintBtn', submit: '#submitBtn', type: '#typeBtn' })
    .forEach(([k, sel]) => $(sel).classList.toggle('hidden', !ui.includes(k)));
  $('#micBtn').classList.toggle('primary', mode === 'shadow' || voice);   // 只能或主要用說的，錄音鈕放大
  $('#result').classList.add('hidden');
  $('#askActions').classList.remove('hidden');
  $('#nextActions').classList.add('hidden');
  setBusy(false);
  if (voice) startRtClock(); else hideRtClock();
  m.show(it);
  preloadNext();
}
// ---------- 開口時間（臨場反應） ----------
// 題目出現（情境題是對方說完）到你開口的秒數。超過目標變成橘色，但不擋你，說出來就好
function startRtClock() {
  stopRtClock();
  const t = rtTarget(), box = $('#rtBox');
  box.classList.toggle('hidden', !t);   // 目標設「不限時」：不顯示計時，但照樣記錄
  box.classList.remove('over');
  $('#rtFill').style.width = '0%';
  $('#rtText').textContent = '';
  if (!t) return;
  const s = session;
  s.rtTimer = setInterval(() => {
    if (session !== s) { clearInterval(s.rtTimer); return; }
    if (s.afterVoice) { $('#rtText').textContent = '聽對方說…'; return; }
    const sec = ((s.onsetAt != null ? s.onsetAt : performance.now()) - s.shownAt) / 1000;
    $('#rtFill').style.width = Math.min(sec / t, 1) * 100 + '%';
    box.classList.toggle('over', sec > t);
    $('#rtText').textContent = s.onsetAt != null ? `開口 ${sec.toFixed(1)} 秒` : `${sec.toFixed(1)} 秒`;
    if (s.onsetAt != null) stopRtClock();
  }, 100);
}
function stopRtClock() { if (session && session.rtTimer) { clearInterval(session.rtTimer); session.rtTimer = null; } }
function hideRtClock() { stopRtClock(); $('#rtBox').classList.add('hidden'); }
// 對方的話（情境題）、標準發音（跟讀）播完：從這一刻開始算反應時間，自動開始錄音
voicePlayer.addEventListener('ended', () => {
  const s = session;
  if (!s || s.answered || !s.afterVoice || rec) return;
  s.afterVoice = false;
  s.shownAt = performance.now(); s.onsetAt = null;
  if (autoRec()) setTimeout(() => { if (session === s && !s.answered && !rec) startRecording(PRACTICE_REC); }, 250);
});
$('#typeBtn').onclick = () => {
  cancelRecording();
  session.typing = true;   // 這一輪之後的題目都用打字，下一輪再回到用說的
  hideRtClock();
  ['#answer', '#submitBtn'].forEach(s => $(s).classList.remove('hidden'));
  $('#typeBtn').classList.add('hidden');
  $('#micBtn').classList.remove('primary');
  $('#answer').focus();
};
function setBusy(b, label) {
  ['#submitBtn', '#hintBtn', '#skipBtn', '#micBtn', '#typeBtn'].forEach(s => $(s).disabled = b);
  $('#answer').disabled = b;
  $('#submitBtn').textContent = b ? (label || 'Gemini 批改中…') : (session && MODES[session.mode].submitLabel) || '送出';
}
$('#hintBtn').onclick = () => {
  const m = MODES[session.mode];
  if (m.hint) { m.hint(current()); return; }
  const words = target(current(), session.mode).en.split(/\s+/);
  session.hints = Math.min(session.hints + 1, words.length);
  $('#qHint').textContent = '提示：' + words.slice(0, session.hints).join(' ') + (session.hints < words.length ? ' …' : '');
  $('#qHint').classList.remove('hidden');
  // 已經在打字的話，看完提示接著打；還沒打字（可能要用說的）就不要叫出鍵盤
  if ($('#answer').value) $('#answer').focus(); else autoFocus($('#answer'));
};
// 手機上自動把游標放進輸入框會跳出鍵盤，蓋住題目和 🎤 錄音鈕；所以只有用滑鼠的電腦才自動放，手機要打字自己點一下
function autoFocus(el) { if (matchMedia('(pointer: fine)').matches) el.focus(); }
$('#skipBtn').onclick = () => { cancelRecording(); finish('', { verdict: 'wrong', errors: [], corrected: '', note: '已跳過，這題會列入錯題。' }); };
$('#submitBtn').onclick = () => { const m = MODES[session.mode]; if (m.submit) m.submit(current()); else submit(); };
$('#answer').addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    e.stopPropagation();   // 和原句一樣時 submit() 馬上就判完，不能讓同一個 Enter 再跳到「下一題」
    submit();
  }
});
document.addEventListener('keydown', e => {
  const a = document.activeElement;
  if (e.key !== 'Enter' || !session || !session.answered || a === $('#answer')) return;
  // 在修改句子的框裡按 Enter：存起來，不是跳下一題
  if (a && a.closest && a.closest('.fix-box')) { if (a.matches('[data-fixf]') && !e.isComposing) { e.preventDefault(); fixAction($('#result [data-fix-save]')); } return; }
  e.preventDefault(); next();
});

async function submit() {
  if (!session || session.answered) return;
  const ans = $('#answer').value.trim();
  if (!ans) { toast('請先輸入英文，或按 🎤 錄音'); return; }
  const it = current(), t = target(it, session.mode);
  // 和課文原句（換句話說是參考說法）一模一樣（不看大小寫、標點）就不用等 Gemini
  const norm = s => s.toLowerCase().replace(/[’‘]/g, "'").replace(/[^a-z0-9' ]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (norm(ans) === norm(t.en)) {
    finish(ans, { verdict: 'correct', good: session.mode === 'vary' ? '和參考說法一模一樣，句型套得很好！' : '和課文原句一模一樣，完全正確！', errors: [], corrected: '', natural: [], note: '' });
    return;
  }
  setBusy(true);
  try {
    const r = session.mode === 'scene'
      ? await gemini(SCENE_GRADE_PROMPT, sceneInput(it) + `\n學生的英文：${ans}`)
      : await gemini(GRADE_PROMPT, `中文：${t.zh}\n課文原句：${t.en}\n學生的英文：${ans}`);
    if (!VERDICT[r.verdict]) r.verdict = 'partial';
    finish(ans, r);
  } catch (e) {
    setBusy(false);
    toast(e.message);
  }
}

function finish(ans, r) {
  const it = current();
  session.answered = true;
  session.afterVoice = false;
  hideRtClock();
  const usedHint = session.hints > 0 && r.verdict === 'correct';
  const prevLevel = level(it);
  // 開口時間：只算用說的看中文說英文、情境反應（跟讀是照著唸，不算）
  const t = rtTarget();
  r.rt = VOICE_MODES.includes(session.mode) && r.audio && session.onsetAt != null ? Math.round((session.onsetAt - session.shownAt) / 100) / 10 : null;
  r.slow = r.rt != null && !!t && r.rt > t && r.verdict === 'correct' && !usedHint;
  r.mode = session.mode;
  if (ans) logAnswer(r);   // 跳過的不算進今天的量
  if (r.audio && r.pronunciation) r.fixed = logPron(r.pronunciation, ans);   // 記下唸錯的音和字；以前唸錯過、這次唸對的也記
  schedule(it, usedHint ? 'partial' : r.slow ? 'slow' : r.verdict, ans, MODES[session.mode].cap, MODES[session.mode].floor);
  const tg = target(it, session.mode);
  session.results.push({ item: it, answer: ans, r, prevLevel, mode: session.mode, en: tg.en, zh: tg.zh });
  $('#modeArea').querySelectorAll('.opt, .chip, input').forEach(x => x.disabled = true);
  $('#qZh').classList.remove('hidden');
  renderResult(it, ans, r, usedHint);
  $('#answer').disabled = true;
  $('#askActions').classList.add('hidden');
  $('#nextActions').classList.remove('hidden');
  // 用說的作答之後，可以看著正確說法馬上再說一次
  $('#againBtn').classList.toggle('hidden', !(r.audio && canRecord()));
  $('#againBtn').disabled = false;
  $('#againBtn').textContent = AGAIN_REC.label;
  $('#nextBtn').textContent = session.i + 1 < session.queue.length ? '下一題 →' : '看結果';
  $('#nextBtn').focus();
}

// cap：這種題型答對最多升到第幾階。簡單的題型（聽力、重組、克漏字、跟讀）升不到「精熟」，要自己說得出來才算真的會
// slow：答對了，但超過開口目標才說出來。不升級，明天再練一次，練到看到就能馬上說
// floor：沒說好時最多退到第幾階（換句話說：原句其實會了，退回情境反應那一階、明天再練）
function schedule(it, verdict, ans, cap = INTERVALS.length - 1, floor) {
  const now = Date.now();
  it.attempts++;
  if (verdict === 'slow') {
    it.correct++;
    it.due = now + INTERVALS[1] * DAY;
  } else if (verdict === 'correct') {
    it.correct++;
    // 已經到這種題型的上限：階段不升，但至少隔這種題型的間隔再出現（不然到期的句子答對了還是一直留在待複習）
    if (it.box < cap) { it.box++; it.due = now + INTERVALS[it.box] * DAY; }
    else it.due = Math.max(it.due || 0, now + INTERVALS[cap] * DAY);
  } else if (floor != null && it.box > floor) {
    it.box = floor;
    it.due = now + INTERVALS[1] * DAY;
  } else {
    it.box = verdict === 'partial' ? 1 : 0;
    it.due = now + INTERVALS[it.box] * DAY;
  }
  it.last = verdict === 'slow' ? 'correct' : verdict;
  it.lastAnswer = ans;
  it.lastAt = now;
  save();
}

// lite 模型偶爾會用韓文、日文拼「聽起來像」，這種就不顯示
const FOREIGN_SCRIPT = /[가-힯぀-ヿ一-鿿]/;
const PRON_DETAIL = { accuracy: '單字發音', fluency: '流暢度', intonation: '語調', rhythm: '重音節奏' };
const list = a => (Array.isArray(a) ? a : []).filter(Boolean);
function stars(n) { const s = clampScore(n); return '★'.repeat(s) + '☆'.repeat(5 - s); }
function sayBtns(text, withSlow) {
  return `<button class="speak" title="真人語調朗讀" data-say="${esc(text)}">🔊</button>` +
    (withSlow ? `<button class="speak" title="慢速朗讀" data-say="${esc(text)}" data-slow="1">🐢</button>` : '');
}

function renderResult(it, ans, r, usedHint, again) {
  const scene = session.mode === 'scene', vary = session.mode === 'vary', t = target(it, session.mode);
  const errs = list(r.errors).map(e => `
    <div class="err"><span class="tag">${esc(e.type || '錯誤')}</span>
      ${e.wrong ? `<del>${esc(e.wrong)}</del> → ` : ''}<ins>${esc(e.fix)}</ins>
      <div>${esc(e.explain)}</div>
      ${e.rule ? `<div class="muted">📌 ${esc(e.rule)}</div>` : ''}
      ${e.example ? `<div class="muted">例：${esc(e.example)} ${sayBtns(e.example)}</div>` : ''}</div>`).join('');
  const showCorrected = r.corrected && r.corrected.trim() !== ans.trim();
  const natural = list(r.natural).filter(s => s.trim() !== t.en.trim());
  $('#result').innerHTML = `
    ${again ? '<div class="again-tag">🔁 再說一次的結果（練習用，不影響複習排程）</div>' : ''}
    <span class="verdict v-${r.verdict}">${VERDICT[r.verdict]}</span>
    ${r.rt != null ? `<span class="rt-tag${r.slow ? ' slow' : ''}">⏱ ${r.rt.toFixed(1)} 秒開口</span>` : ''}
    ${usedHint ? '<span class="muted">（有用提示，下次會提早複習）</span>' : ''}
    ${r.slow ? `<div class="slow-note">答對了！不過想了 ${r.rt.toFixed(1)} 秒才開口（目標 ${rtTarget()} 秒），這句先不升級，明天再練，練到一看到就能說。</div>` : ''}
    ${r.good ? `<div class="good">👍 ${esc(r.good)}</div>` : ''}
    ${fixedLine(r.fixed)}
    ${ans ? `<div class="line"><b>${r.audio ? 'Gemini 聽到' : '你的回答'}</b>${esc(ans)}</div>` : ''}
    ${r.audio && session.recUrl ? `<div class="line"><b>你的錄音</b></div><audio controls src="${session.recUrl}"></audio>` : ''}
    ${r.tone ? `<div class="line"><b>語氣</b>${esc(r.tone)}</div>` : ''}
    ${errs}
    ${showCorrected ? `<div class="line"><b>修正後</b><ins>${esc(r.corrected)}</ins> ${sayBtns(r.corrected)}</div>` : ''}
    ${vary ? `<div class="line"><b>參考說法</b>${esc(t.en)} ${sayBtns(t.en, true)}</div>
      <div class="line muted"><b>課文原句</b>${esc(it.en)}${t.pattern ? `（句型：${esc(t.pattern)}）` : ''}</div>`
    : `<div class="line"><b>${scene ? '課文的說法' : '課文原句'}</b>${esc(it.en)} ${sayBtns(it.en, true)}</div>`}
    ${natural.length ? `<div class="line"><b>更自然的說法</b>${natural.map(s => `<div>${esc(s)} ${sayBtns(s)}${keepBtn(s)}</div>`).join('')}</div>` : ''}
    ${r.note ? `<div class="line muted">💡 ${esc(r.note)}</div>` : ''}
    ${renderPron(r.pronunciation, t)}
    ${list(r.practice).length ? `<div class="sec"><h3>📝 練習建議</h3><ol>${list(r.practice).map(s => `<li>${esc(s)}</li>`).join('')}</ol></div>` : ''}
    <div class="fix-line"><button class="linkbtn" data-fix>✏️ 課文這句的中文或英文有問題？直接改</button></div>
    <div class="fix-box hidden"></div>`;
  $('#result').classList.remove('hidden');
}

// ---------- 練習中直接修課文的句子 ----------
// 練到一半才發現中文翻得怪、英文是半句：在結果這裡改，不用跑去課文裡找；改好下次就用新的
function fixBox(it) {
  const l = db.lessons.find(x => x.items.includes(it));
  return `<div class="muted">「${esc(l ? l.title : '')}」的這句：</div>
    <textarea class="ed e-zh boxed" data-fixf="zh" rows="${rowsFor(it.zh, 18)}">${esc(it.zh)}</textarea>
    <textarea class="ed e-en boxed" data-fixf="en" rows="${rowsFor(it.en, 34)}" spellcheck="false">${esc(it.en)}</textarea>
    <div class="actions"><button class="btn small primary" data-fix-save>存</button><button class="btn small" data-fix-cancel>取消</button>
      <span class="grow"></span><button class="btn small" data-fix-drop>🗑 這句不要練了</button></div>`;
}
function fixAction(b) {
  const it = current(), box = $('#result .fix-box');
  if (b.hasAttribute('data-fix')) { box.innerHTML = fixBox(it); box.classList.remove('hidden'); b.parentNode.classList.add('hidden'); fitAll(box); box.querySelector('textarea').focus(); return; }
  if (b.hasAttribute('data-fix-cancel')) { box.classList.add('hidden'); $('#result .fix-line').classList.remove('hidden'); return; }
  const l = db.lessons.find(x => x.items.includes(it));
  if (b.hasAttribute('data-fix-drop')) {
    if (!l || !confirm(`把「${it.en}」從「${l.title}」拿掉，不再練？`)) return;
    forget(l.id, [it]);
    l.items = l.items.filter(x => x !== it);
    session.queue = session.queue.filter((x, k) => k <= session.i || x !== it);   // 這次後面如果還有這句，也跳過
    save();
    box.innerHTML = `<div class="good">✓ 已從「${esc(l.title)}」拿掉，之後不會再練這句</div>`;
    $('#nextBtn').textContent = session.i + 1 < session.queue.length ? '下一題 →' : '看結果';
    return;
  }
  const en = box.querySelector('[data-fixf="en"]').value.trim(), zh = box.querySelector('[data-fixf="zh"]').value.trim();
  if (!en || !zh) { toast('中文、英文都要填'); return; }
  if (en !== it.en) { delete it.scene; delete it.vary; }   // 英文改了，情境、換句話說重新設計
  it.en = en; it.zh = zh;
  delete it.tr; it.checked = true;   // 自己看過、改過了，課文裡不用再標要檢查
  // 這次練習的總結也用改好的句子（換句話說的題目是另一句，不用改）
  const last = session.results[session.results.length - 1];
  if (last && last.item === it && last.mode !== 'vary') { last.en = en; last.zh = zh; }
  save();
  box.innerHTML = `<div class="good">✓ 改好了：${esc(zh)}／${esc(en)}，之後練習用新的句子</div>`;
}

// 以前唸錯過的字這次唸對了；連續唸對到 PW_DONE 次的，從常錯清單畢業
function fixedLine(fixed) {
  const f = list(fixed);
  if (!f.length) return '';
  const grads = f.filter(w => (pwGet(w) || {}).ok === PW_DONE);
  return `<div class="good">✅ 以前唸錯過的 ${f.map(w => `<b>${esc(w)}</b>`).join('、')}，這次唸對了` +
    (grads.length ? `；${grads.map(esc).join('、')} 已經連續唸對 ${PW_DONE} 次，從常唸錯的字畢業 🎓` : '') + '</div>';
}
function renderPron(p, it) {
  if (!p) return '';
  const d = p.detail || {};
  const stress = p.stress || {};
  return `<div class="sec pron">
    <h3>🗣️ 發音 <span class="stars">${stars(p.score)}</span></h3>
    ${Object.keys(PRON_DETAIL).some(k => d[k]) ? `<div class="subs">${Object.entries(PRON_DETAIL).map(([k, name]) =>
      `<div><span>${name}</span><span class="stars">${stars(d[k])}</span></div>`).join('')}</div>` : ''}
    ${stress.marked ? `<div class="line"><b>重音</b><span class="marked">${esc(stress.marked)}</span> ${sayBtns(it.en, true)}
      ${stress.comment ? `<div class="muted">${esc(stress.comment)}</div>` : ''}</div>` : ''}
    ${p.intonation ? `<div class="line"><b>語調</b>${esc(p.intonation)}</div>` : ''}
    ${list(p.linking).length ? `<div class="line"><b>連音</b>${list(p.linking).map(x =>
      `<div>🔗 ${esc(x.phrase)} → <b class="w">${esc(x.how)}</b><span class="muted">${esc(x.comment)}</span></div>`).join('')}</div>` : ''}
    ${list(p.items).map(x => { const e = pwGet(x.word); return `<div class="word">
      <div>🔸 <b class="w">${esc(x.word)}</b>${x.kk ? `<span class="kk">${esc(x.kk)}</span>` : ''} ${x.word ? sayBtns(x.word, true) : ''}
        ${pronCat(x.cat) !== '其他' ? `<span class="ptag">${esc(pronCat(x.cat))}</span>` : ''}${e && e.n >= 2 ? `<span class="muted">（第 ${e.n} 次唸錯）</span>` : ''}</div>
      ${x.heard_as && !FOREIGN_SCRIPT.test(x.heard_as) ? `<div class="muted">聽起來像：${esc(x.heard_as)}</div>` : ''}
      <div>${esc(x.issue)}</div>
      ${x.tip ? `<div class="muted">👉 ${esc(x.tip)}</div>` : ''}</div>`; }).join('')}
    ${p.comment ? `<div class="muted" style="margin-top:8px">${esc(p.comment)}</div>` : ''}
  </div>`;
}
function clampScore(n) { return Math.max(1, Math.min(5, Math.round(Number(n) || 3))); }
// 「更自然的說法」想學起來：收進「📝 我的句子」（中文、情境跟這一題一樣），之後每天練
const keepBtn = en => everyItem().some(it => normEn(it.en) === normEn(en)) ? ' <span class="saved-tag">✓ 已收</span>'
  : ` <button class="btn small keep" data-keep="${esc(en)}" title="收進「我的句子」，之後每天練">＋ 收進我的句子</button>`;
$('#result').addEventListener('click', e => {
  const b = e.target.closest('[data-say]');
  if (b) { playVoice(b, b.dataset.say, !!b.dataset.slow); return; }
  const f = e.target.closest('[data-fix], [data-fix-save], [data-fix-cancel], [data-fix-drop]');
  if (f && session) { fixAction(f); return; }
  const k = e.target.closest('[data-keep]');
  if (!k || !session) return;
  const it = current(), vary = session.mode === 'vary';
  const added = addMine(k.dataset.keep, target(it, session.mode).zh, { from: 'natural', scene: !vary && it.scene && it.scene.goal ? Object.assign({}, it.scene, { n: 0 }) : undefined });
  k.outerHTML = '<span class="saved-tag">✓ 已收</span>';
  if (added) toast('已收進「我的句子」，之後每天的練習會出現');
});
$('#nextBtn').onclick = next;
function next() {
  if (!session) return;
  session.i++;
  if (session.i < session.queue.length) showQuestion(); else showSummary();
}
$('#quitBtn').onclick = e => { e.preventDefault(); cancelRecording(); stopRtClock(); if (session.results.length) showSummary(); else endSession(); };

function showSummary() {
  const res = session.results, n = res.length;
  const ok = res.filter(x => x.r.verdict === 'correct').length;
  const tally = {};
  res.forEach(x => (x.r.errors || []).forEach(e => { const t = e.type || '其他'; tally[t] = (tally[t] || 0) + 1; }));
  const top = Object.entries(tally).sort((a, b) => b[1] - a[1]).slice(0, 3);
  const ptally = {};
  res.forEach(x => list(x.r.pronunciation && x.r.pronunciation.items).forEach(p => { const c = pronCat(p.cat); if (c !== '其他') ptally[c] = (ptally[c] || 0) + 1; }));
  const ptop = Object.entries(ptally).sort((a, b) => b[1] - a[1]).slice(0, 3);
  // 答錯的、還有答對但想太久的，都列進「要再加強」，重練時一起練
  const missed = res.filter(x => x.r.verdict !== 'correct' || x.r.slow);
  const slowN = missed.filter(x => x.r.slow).length;
  const spoken = res.filter(x => x.r.pronunciation);
  const timed = res.filter(x => x.r.rt != null);
  const byMode = Object.keys(MODES).map(k => [k, res.filter(x => x.mode === k).length]).filter(x => x[1]);
  const pronAvg = spoken.length ? (spoken.reduce((s, x) => s + clampScore(x.r.pronunciation.score), 0) / spoken.length).toFixed(1) : '';
  const rtAvg = timed.length ? (timed.reduce((s, x) => s + x.r.rt, 0) / timed.length).toFixed(1) : '';
  $('#summary').innerHTML = `
    <h2>練習結果</h2>
    <div class="cheer">${cheers(session).map(c => `<div>${esc(c)}</div>`).join('')}</div>
    <div class="stat">
      <div><span class="muted">答對率</span><strong>${n ? Math.round(ok / n * 100) : 0}%</strong></div>
      <div><span class="muted">完全正確</span><strong>${ok} / ${n}</strong></div>
      ${pronAvg ? `<div><span class="muted">發音平均</span><strong>${pronAvg} / 5</strong></div>` : ''}
      ${rtAvg ? `<div><span class="muted">平均開口</span><strong>${rtAvg} 秒</strong></div>` : ''}
    </div>
    ${byMode.length > 1 ? `<p class="muted">這次練了：${byMode.map(([k, c]) => `${MODES[k].icon} ${MODES[k].name} ${c}`).join('・')}</p>` : ''}
    ${top.length ? `<p><b>最常犯的錯誤：</b>${top.map(([t, c]) => `${esc(t)}（${c} 次）`).join('、')}</p>` : ''}
    ${ptop.length ? `<p><b>發音要注意：</b>${ptop.map(([t, c]) => `${esc(t)}（${c} 次）`).join('、')} <span class="muted">到「進度」的 🎯 專練可以針對這個音跟讀</span></p>` : ''}
    ${missed.length ? `<h2>要再加強的句子</h2><div class="overflow"><table>
      <tr><th>中文</th><th>正確英文</th><th>你的回答</th></tr>
      ${missed.map(x => `<tr><td>${esc(x.zh)}</td><td>${esc(x.en)}${x.mode === 'vary' ? ` <span class="muted">🔄</span>` : ''}</td><td>${esc(x.answer || '（跳過）')}${x.r.slow ? ` <span class="muted">⏱ 想了 ${x.r.rt.toFixed(1)} 秒</span>` : ''}</td></tr>`).join('')}
    </table></div>` : '<p>全部答對，太厲害了！</p>'}
    <div class="actions">
      ${missed.length ? `<button class="btn primary" id="retryBtn">${slowN ? '重練錯題和想比較久的' : '重練這次的錯題'}</button>` : ''}
      <button class="btn" id="homeBtn">回到首頁</button>
    </div>`;
  $('#quiz').classList.add('hidden');
  $('#summary').classList.remove('hidden');
  const missedItems = missed.map(x => x.item);
  const { type, intro } = session;
  if (missed.length) $('#retryBtn').onclick = () => { const q = missedItems.filter(it => findItem(it.id)); if (q.length) startSession(q, type, intro); else endSession(); };   // 練習中拿掉的句子不再練
  $('#homeBtn').onclick = endSession;
}
function endSession() {
  cancelRecording();
  stopRtClock();
  session = null;
  $('#quiz').classList.add('hidden');
  $('#summary').classList.add('hidden');
  $('#home').classList.remove('hidden');
  renderSetup();
}
