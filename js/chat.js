// 💬 情境對話：Gemini 用課文的句子設計一個情境、扮演對方，學生用英文回應，每句都有即時回饋
// 口說為主：對方說完就自動開始聽（自動錄音開著時）、量開口時間、說完安靜 2 秒自動送出；要打字按「⌨️ 打字」
// 卡住時按「💡 可以這樣回」看一句可以說的；說錯的、看了提示才說得出來的句子，連同當下的情境收進「📝 我的句子」
const CHAT_TURNS = 6;
let chat = null;   // { lesson, scene, them, me, log: [{ who, en, zh, fb, rt, pron, fixed, saved }], turns, busy, showZh, before, hint, hinted, shownAt, onsetAt, waitVoice, typing, saved }

const SUGGEST_RULE = `suggest：學生接下來可以怎麼回的一句簡單、自然的英文（用得到課文句子更好）；suggest_zh：這句的繁體中文；suggest_goal：一句繁體中文，說這句想表達什麼（描述目的，不要逐字翻譯，例如「答應對方，並問幾點見面」）。`;

const CHAT_START_PROMPT = `你是英文家教，要和台灣的成人學生做英文情境對話練習。你會收到一課的英文句子，請設計一個日常情境，讓學生在對話中有機會用到這些句子。
規則：
- scene：一句繁體中文，說明情境（例如「你在餐廳點餐，服務生來問你要點什麼」）。
- them：你扮演的角色（繁體中文，例如「服務生」）；me：學生的角色（繁體中文）。
- opening：你扮演的角色說的第一句英文，簡單自然、一兩句，結尾要讓學生有話可以回。opening_zh：這句的繁體中文。
- ${SUGGEST_RULE}
只輸出 JSON：{"scene":"","them":"","me":"","opening":"","opening_zh":"","suggest":"","suggest_zh":"","suggest_goal":""}`;

const CHAT_TURN_PROMPT = `你在和台灣的成人學生做英文情境對話練習。你會收到：情境、你的角色、學生的角色、課文句子、目前為止的對話，以及學生這一次說的話（打字或錄音）。
請做兩件事：
1. 批改學生這一句：
- heard：有錄音時，逐字寫下你聽到的英文（唸錯的照實寫）；打字時留空字串。完全聽不到英文時 heard 留空、其他欄位也留空。
- ok：意思清楚、文法正確、在這個情境自然，就給 true。小地方不自然但沒錯也算 true。
- 不是 true 時：fix＝保留學生原意、修正後的句子；fix_zh＝fix 的繁體中文；goal＝一句繁體中文，說學生這句想表達什麼（描述目的，不要逐字翻譯，例如「婉拒對方的提議，說你今天很累」）；type＝錯誤類型，從這些選一個：文法、時態、用字、拼字、冠詞、介系詞、單複數、語序、漏字、意思錯誤、其他；tip＝一句繁體中文說明。
- good：一句繁體中文，具體說出這句做得好的地方（例如用對了課文的句型）。
- pron：有錄音時，列出唸得明顯不準、會影響對方聽懂的字，最多 3 個：word、cat（問題類型，從這些選一個：${PRON_CAT_NAMES}）、tip（一句繁體中文，怎麼唸）。沒有或打字時給空陣列。
2. 繼續對話：
- reply：你的角色接下來說的英文，自然、簡短（一兩句），要回應學生說的內容（就算學生有錯，也照他想表達的意思回應），並讓他有機會用到課文的句子。reply_zh：這句的繁體中文。
- ${SUGGEST_RULE}
- 學生已經說到第 ${CHAT_TURNS} 句時，用 reply 自然地結束對話（例如道謝、道別），end 給 true，suggest 留空；其他時候 end 給 false。
只輸出 JSON：{"heard":"","ok":true,"fix":"","fix_zh":"","goal":"","type":"","tip":"","good":"","pron":[{"word":"","cat":"","tip":""}],"reply":"","reply_zh":"","suggest":"","suggest_zh":"","suggest_goal":"","end":false}`;

$('#chatBtn').onclick = async () => {
  const id = $('#selLesson').value;
  const pool = (id === 'topic' ? [{ title: '主題：' + topicStore.cur.name, items: topicItems() }] : id === 'week' ? [{ title: '主題：' + weekCur().name, items: weekItems() }] : id === 'all' ? activeLessons() : db.lessons.filter(l => l.id === id)).filter(l => l.items.length);
  if (!pool.length) { toast('請先到「課文」加一篇課文'); return; }
  const lesson = pool[Math.floor(Math.random() * pool.length)];
  unlockVoice();
  wakeAudio();   // 要在點擊裡叫醒，才量得到開口時間、說完自動送出
  chat = { lesson, log: [], turns: 0, busy: true, showZh: false, before: snapshot(), typing: !canRecord(), saved: [] };
  $('#home').classList.add('hidden');
  $('#summary').classList.add('hidden');
  $('#chat').classList.remove('hidden');
  $('#chatEnd').classList.add('hidden');
  $('#chatInput').classList.remove('hidden');
  $('#chatScene').textContent = 'Gemini 正在設計情境…';
  $('#chatLog').innerHTML = '';
  renderChatInput();
  renderChatProg();
  try {
    const r = await gemini(CHAT_START_PROMPT, `課文「${lesson.title}」的句子：\n${lesson.items.map(it => it.en).join('\n')}`);
    if (!chat || chat.lesson !== lesson) return;
    Object.assign(chat, { scene: r.scene || '', them: r.them || '對方', me: r.me || '你', busy: false });
    renderChatProg();
    $('#chatScene').textContent = `${chat.scene}（Gemini 演${chat.them}，你是${chat.me}）`;
    addThem(r.opening, r.opening_zh, r);
  } catch (e) {
    toast(e.message);
    closeChat();
  }
};

function renderChatProg() {
  $('#chatProg').textContent = `💬 情境對話・第 ${Math.min(chat.turns + 1, CHAT_TURNS)} / ${CHAT_TURNS} 句`;
  ['#chatSend', '#chatMic', '#chatText', '#chatHint', '#chatType'].forEach(s => $(s).disabled = chat.busy);
  $('#chatSend').textContent = chat.busy ? 'Gemini 回應中…' : '送出';
  if (chat.busy && !rec) $('#chatMic').textContent = 'Gemini 回應中…';
  else if (!rec) $('#chatMic').textContent = CHAT_REC.label;
  $('#chatHint').classList.toggle('hidden', !chat.hint || chat.hinted);
}
// 用說的（預設）：打字框收起來，錄音鈕放大；按「⌨️ 打字」才打開（這次對話之後都用打字）
function renderChatInput() {
  const t = chat.typing;
  ['#chatText', '#chatSend'].forEach(s => $(s).classList.toggle('hidden', !t));
  $('#chatType').classList.toggle('hidden', t);
  $('#chatMic').classList.toggle('primary', !t);
}
$('#chatType').onclick = () => {
  if (rec) cancelRecording();
  chat.typing = true;
  hideChatClock();
  renderChatInput();
  $('#chatText').focus();
};

// 對方說的話：hint＝Gemini 一起給的「可以這樣回」
function addThem(en, zh, hint) {
  const c = chat;
  c.log.push({ who: 'them', en: String(en || ''), zh: String(zh || '') });
  c.hint = hint && hint.suggest ? { en: String(hint.suggest), zh: String(hint.suggest_zh || ''), goal: String(hint.suggest_goal || '') } : null;
  c.hinted = false;
  c.shownAt = null; c.onsetAt = null;
  $('#chatHintBox').classList.add('hidden');
  renderChatLog();
  renderChatProg();
  // 對方說完才開始聽、開始算開口時間（像真的對話）；語音失敗時改用瀏覽器語音，就自己按 🎤
  c.waitVoice = true;
  playVoice(null, en);
}
voicePlayer.addEventListener('ended', () => {
  const c = chat;
  if (!c || !c.waitVoice || c.busy || rec || car) return;
  c.waitVoice = false;
  c.shownAt = performance.now(); c.onsetAt = null;
  if (c.typing) return;
  startChatClock();
  if (autoRec() && canRecord()) setTimeout(() => { if (chat === c && !c.busy && !rec && !c.typing) startRecording(CHAT_REC); }, 250);
});

// ---------- 開口時間（對方說完到你開口） ----------
function startChatClock() {
  hideChatClock();
  const t = rtTarget(), c = chat;
  if (!t) return;
  $('#chatRtBox').classList.remove('hidden', 'over');
  c.rtTimer = setInterval(() => {
    if (chat !== c || c.shownAt == null) { clearInterval(c.rtTimer); return; }
    const sec = ((c.onsetAt != null ? c.onsetAt : performance.now()) - c.shownAt) / 1000;
    $('#chatRtFill').style.width = Math.min(sec / t, 1) * 100 + '%';
    $('#chatRtBox').classList.toggle('over', sec > t);
    $('#chatRtText').textContent = c.onsetAt != null ? `開口 ${sec.toFixed(1)} 秒` : `${sec.toFixed(1)} 秒`;
    if (c.onsetAt != null) clearInterval(c.rtTimer);
  }, 100);
}
function hideChatClock() {
  if (chat && chat.rtTimer) clearInterval(chat.rtTimer);
  $('#chatRtBox').classList.add('hidden');
  $('#chatRtFill').style.width = '0%';
  $('#chatRtText').textContent = '';
}

// ---------- 💡 可以這樣回 ----------
$('#chatHint').onclick = () => {
  const c = chat, h = c && c.hint;
  if (!h) return;
  c.hinted = true;
  $('#chatHintBox').innerHTML = `💡 可以這樣回：<b>${esc(h.en)}</b> ${sayBtns(h.en, true)}${h.zh ? `<div class="muted">${esc(h.zh)}</div>` : ''}<div class="muted">照著說也可以，換成自己的話更好。</div>`;
  $('#chatHintBox').classList.remove('hidden');
  renderChatProg();
};
$('#chatHintBox').addEventListener('click', e => { const b = e.target.closest('[data-say]'); if (b) playVoice(b, b.dataset.say, !!b.dataset.slow); });

function renderChatLog() {
  $('#chatLog').innerHTML = chat.log.map(m => m.who === 'them'
    ? `<div class="msg them"><div class="b">${esc(m.en)} <button class="speak" data-say="${esc(m.en)}" title="再聽一次">🔊</button><button class="speak" data-say="${esc(m.en)}" data-slow="1" title="慢速">🐢</button></div>` +
      `${chat.showZh && m.zh ? `<div class="zh2">${esc(m.zh)}</div>` : ''}</div>`
    : `<div class="msg me"><div class="b">${esc(m.en)}</div>${m.fb ? `<div class="fb">${m.fb.ok
      ? `👍 ${esc(m.fb.good || '說得很好')}`
      : `<span class="muted">更好的說法：</span><ins>${esc(m.fb.fix)}</ins> ${sayBtns(m.fb.fix)}<div class="muted">${esc(m.fb.tip)}</div>`}` +
      (m.rt != null ? `<div><span class="rt-tag${rtTarget() && m.rt > rtTarget() ? ' slow' : ''}" style="margin:0">⏱ ${m.rt.toFixed(1)} 秒開口</span>${m.hinted ? '<span class="muted">・有看提示</span>' : ''}</div>` : m.hinted ? '<div class="muted">有看提示</div>' : '') +
      list(m.pron).map(p => `<div>🗣️ <b>${esc(p.word)}</b> ${sayBtns(p.word, true)}${pronCat(p.cat) !== '其他' ? `<span class="ptag">${esc(pronCat(p.cat))}</span>` : ''}<span class="muted">${esc(p.tip)}</span></div>`).join('') +
      (list(m.fixed).length ? `<div class="good" style="margin:0">✅ 以前唸錯過的 ${m.fixed.map(esc).join('、')}，這次唸對了</div>` : '') +
      (m.saved ? `<div class="saved-tag">📝 已收進「我的句子」：${esc(m.saved.en)}</div>` : '') +
      '</div>' : ''}</div>`).join('');
  const last = $('#chatLog').lastElementChild;
  if (last && last.scrollIntoView) last.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}
$('#chatLog').addEventListener('click', e => { const b = e.target.closest('[data-say]'); if (b) playVoice(b, b.dataset.say, !!b.dataset.slow); });
$('#chatZh').onclick = () => { chat.showZh = !chat.showZh; $('#chatZh').textContent = chat.showZh ? '隱藏中文' : '看中文'; renderChatLog(); };
$('#chatSend').onclick = () => {
  const t = $('#chatText').value.trim();
  if (!t) { toast('請先輸入英文，或按 🎤 錄音'); return; }
  chatTurn(t, null);
};
$('#chatText').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('#chatSend').click(); } });
const CHAT_REC = { btn: '#chatMic', label: '🎤 錄音', lock: ['#chatSend', '#chatText', '#chatZh', '#chatType'], get auto() { return autoRec(); },
  onOnset: at => { if (chat && chat.onsetAt == null && chat.shownAt != null) chat.onsetAt = at; },
  onBlob: async b => {
    try { chatTurn(null, { mime: 'audio/wav', data: await blobToWavBase64(b) }); } catch (e) { toast(e.message); }
  } };
$('#chatMic').onclick = () => { if (rec) stopRecording(); else if (!chat.busy) { wakeAudio(); voicePlayer.pause(); startRecording(CHAT_REC); } };

async function chatTurn(text, audio) {
  if (!chat || chat.busy) return;
  const c = chat;
  c.busy = true;
  c.waitVoice = false;
  if (c.rtTimer) clearInterval(c.rtTimer);
  // 開口時間：只算用說的、而且量得到「對方說完」那一刻的
  const rt = audio && c.onsetAt != null && c.shownAt != null ? Math.round((c.onsetAt - c.shownAt) / 100) / 10 : null;
  const prevThem = [...c.log].reverse().find(m => m.who === 'them');
  const me = { who: 'me', en: text || '🎤 …', rt, hinted: c.hinted };
  c.log.push(me);
  renderChatLog(); renderChatProg();
  try {
    const input = {
      情境: c.scene, 你的角色: c.them, 學生的角色: c.me,
      課文句子: c.lesson.items.map(it => it.en),
      目前的對話: c.log.slice(0, -1).map(m => `${m.who === 'them' ? c.them : c.me}：${m.en}`),
      學生這是第幾句: c.turns + 1,
      學生這一句: text || '（錄音如下）'
    };
    const r = await gemini(CHAT_TURN_PROMPT, JSON.stringify(input), audio, audio ? audioModel() : null);
    if (chat !== c) return;
    if (audio) {
      const heard = String(r.heard || '').trim();
      if (!heard) {
        c.log.pop(); renderChatLog(); toast('沒有聽到英文，請再說一次');
        c.shownAt = performance.now(); c.onsetAt = null;   // 再說一次：從現在重新算
        return;
      }
      me.en = heard;
    }
    me.fb = { ok: r.ok !== false || !r.fix, fix: String(r.fix || ''), tip: String(r.tip || ''), good: String(r.good || ''), type: r.type || '其他' };
    if (audio) {
      me.pron = list(r.pron).filter(p => p && p.word).slice(0, 3);
      me.fixed = logPron({ items: me.pron }, me.en, Date.now(), false);
    }
    // 說錯的句子、看了提示才說得出來的句子，收進「我的句子」；情境用這段對話的，之後可以直接出情境反應題
    const sceneOf = goal => ({ scene: c.scene, who: c.them, cue: prevThem ? prevThem.en : '', goal, n: 0 });
    if (!me.fb.ok && me.fb.fix) me.saved = addMine(me.fb.fix, r.fix_zh || r.goal, { from: 'chat', scene: sceneOf(String(r.goal || r.fix_zh || '').trim()) });
    else if (me.hinted && c.hint) me.saved = addMine(c.hint.en, c.hint.zh || c.hint.goal, { from: 'chat', scene: sceneOf(c.hint.goal || c.hint.zh) });
    if (me.saved) c.saved.push(me.saved);
    c.turns++;
    // 看了提示才說對的算部分對，跟練習的「提示」一樣
    const verdict = me.fb.ok && !me.hinted ? 'correct' : 'partial';
    logAnswer({ verdict, errors: me.fb.ok ? [] : [{ type: me.fb.type }], rt, mode: 'chat' });
    save();
    $('#chatText').value = '';
    hideChatClock();
    c.busy = false;
    if (r.reply) addThem(r.reply, r.reply_zh, r.end ? null : r); else renderChatLog();
    if (r.end || c.turns >= CHAT_TURNS) endChat();
  } catch (e) {
    if (chat === c) { c.log.pop(); renderChatLog(); }
    toast(e.message);
  } finally {
    if (chat === c) { c.busy = false; renderChatProg(); }
  }
}

function endChat() {
  const c = chat, mine = c.log.filter(m => m.who === 'me' && m.fb);
  c.waitVoice = false;
  if (rec) cancelRecording();
  hideChatClock();
  const good = mine.filter(m => m.fb.ok && !m.hinted).length, fixes = mine.filter(m => !m.fb.ok);
  const timed = mine.filter(m => m.rt != null);
  // 借用練習結果的鼓勵（連續天數、目標達成、常錯類型這次沒錯、開口變快、唸對以前唸錯的字）
  const lines = cheers({ before: c.before, results: mine.map(m => ({ item: {}, prevLevel: 0, r: { errors: m.fb.ok ? [] : [{ type: m.fb.type }], rt: m.rt, fixed: m.fixed } })) });
  const head = [good ? `💬 對話了 ${mine.length} 句，其中 ${good} 句一次就說得很好！` : `💬 對話了 ${mine.length} 句，說不順的地方都記下來了，下次會更順。`];
  if (timed.length) head.push(`⏱ 平均 ${(timed.reduce((s, m) => s + m.rt, 0) / timed.length).toFixed(1)} 秒就開口`);
  $('#chatInput').classList.add('hidden');
  $('#chatEnd').classList.remove('hidden');
  $('#chatEnd').innerHTML = `<div class="cheer" style="margin-top:14px">${head.concat(lines.filter(l => !/^💪/.test(l))).map(l => `<div>${esc(l)}</div>`).join('')}</div>` +
    (fixes.length ? `<h2>可以說得更好的句子</h2>${fixes.map(m => `<div class="err"><del>${esc(m.en)}</del> → <ins>${esc(m.fb.fix)}</ins> ${sayBtns(m.fb.fix)}<div class="muted">${esc(m.fb.tip)}</div></div>`).join('')}` : '') +
    (c.saved.length ? `<div class="sec"><b>📝 收進「我的句子」${c.saved.length} 句</b>，之後每天的練習會先出現（先跟讀，熟了就用這段對話的情境考你）：` +
      `<ul style="margin:6px 0 0;padding-left:20px">${c.saved.map(it => `<li>${esc(it.en)} ${sayBtns(it.en)}</li>`).join('')}</ul></div>` : '') +
    `<div class="actions"><button class="btn primary" id="chatAgain">換個情境再聊</button><button class="btn" id="chatHome">回到首頁</button></div>`;
  $('#chatAgain').onclick = () => { closeChat(); $('#chatBtn').click(); };
  $('#chatHome').onclick = closeChat;
}
$('#chatEnd').addEventListener('click', e => { const b = e.target.closest('[data-say]'); if (b) playVoice(b, b.dataset.say, !!b.dataset.slow); });
$('#chatQuit').onclick = e => {
  e.preventDefault();
  if (rec) cancelRecording();
  if (chat && chat.turns && $('#chatEnd').classList.contains('hidden')) endChat(); else closeChat();
};
function closeChat() {
  if (rec) cancelRecording();
  if (chat) { chat.waitVoice = false; hideChatClock(); }
  chat = null;
  voicePlayer.pause();
  $('#chat').classList.add('hidden');
  $('#home').classList.remove('hidden');
  renderSetup();
}
