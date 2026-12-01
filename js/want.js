// 🙋 我想說…：生活中想說卻不會說的話，用中文說出來（或打字），Gemini 給自然的英文說法，收進「📝 我的句子」
// 收的時候連情境一起存：之後熟了，情境反應題考的就是你自己遇到的那個情境
const WANT_PROMPT = `你是英文家教，學生是台灣的成人學習者。學生在生活中遇到一個情況，想用英文說一句話但不會說，他會用中文告訴你想說什麼（可能是錄音，也可能是打字，有時會順便說情境）。
請：
- said：有錄音時，逐字寫下你聽到的中文（繁體中文）；打字時照抄。完全聽不到中文就留空字串，其他欄位也留空。
- scene：一句繁體中文，這句話是在什麼情境說的（學生有說就照他說的；沒說就推想最常見的情境）。
- who：對方是誰（繁體中文）；沒有對方（留言、自言自語）就留空。
- cue：對方可能先說的一句簡短英文，讓學生很自然地接這句話；沒有對方或不需要就留空。
- goal：一句繁體中文，學生想表達什麼（描述目的，不要逐字翻譯）。
- options：2 個英文說法，都要是母語人士在這個情境真的會說的自然口語，第一個最常用：en、zh（這句英文的繁體中文意思）、note（一句繁體中文，語氣或什麼時候用，例如「比較客氣，對主管說」）。
- 句子要短（15 個英文字以內），台灣學生說得出來；學生想說的有好幾件事，只挑最主要的那一句。
只輸出 JSON：{"said":"","scene":"","who":"","cue":"","goal":"","options":[{"en":"","zh":"","note":""}]}`;

let want = null;   // { busy, r, saved: [item|null] }
const WANT_REC = { btn: '#wantMic', label: '🎤 用中文說', lock: ['#wantType', '#wantSend', '#wantText'], get auto() { return autoRec(); },
  onBlob: async b => {
    try { wantAsk(null, { mime: 'audio/wav', data: await blobToWavBase64(b) }); } catch (e) { toast(e.message); }
  } };
$('#wantMic').onclick = () => {
  if (rec) { stopRecording(); return; }
  if (want && want.busy) return;
  unlockVoice(); wakeAudio(); voicePlayer.pause();
  startRecording(WANT_REC);
};
$('#wantType').onclick = () => {
  if (rec) cancelRecording();
  ['#wantText', '#wantSend'].forEach(s => $(s).classList.remove('hidden'));
  $('#wantType').classList.add('hidden');
  $('#wantMic').classList.remove('primary');
  $('#wantText').focus();
};
$('#wantSend').onclick = () => {
  const t = $('#wantText').value.trim();
  if (!t) { toast('請先輸入想說的中文'); return; }
  unlockVoice();
  wantAsk(t, null);
};
$('#wantText').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('#wantSend').click(); } });

function wantBusy(b) {
  want = want || {};
  want.busy = b;
  ['#wantMic', '#wantSend', '#wantType', '#wantText'].forEach(s => $(s).disabled = b);
  if (!rec) $('#wantMic').textContent = b ? 'Gemini 想說法中…' : WANT_REC.label;
  $('#wantSend').textContent = b ? 'Gemini 想說法中…' : '問 Gemini';
}
async function wantAsk(text, audio) {
  if (want && want.busy) return;
  wantBusy(true);
  try {
    const r = await gemini(WANT_PROMPT, text ? `學生打字：${text}` : '學生的錄音如下（中文）。', audio, audio ? audioModel() : null);
    const opts = list(r.options).filter(o => o && o.en).slice(0, 2).map(o => ({ en: String(o.en).trim(), zh: String(o.zh || '').trim(), note: String(o.note || '').trim() }));
    if (!String(r.said || '').trim() || !opts.length) { toast(audio ? '沒有聽清楚，請再說一次' : 'Gemini 沒有給出說法，請換個說法再試'); return; }
    want.r = { said: String(r.said).trim(), scene: String(r.scene || '').trim(), who: String(r.who || '').trim(), cue: String(r.cue || '').trim(), goal: String(r.goal || '').trim(), opts };
    // 最常用的說法直接收；另一個說法要的話再按
    want.saved = opts.map(() => null);
    want.had = opts.map(() => false);
    keepWant(0);
    $('#wantText').value = '';
    renderSetup();   // 原本沒有課文的話，首頁的今日任務現在有句子可以練了
    renderWant();
  } catch (e) {
    toast(e.message);
  } finally {
    wantBusy(false);
  }
}
// 收進我的句子：題目的中文用這句英文的意思；情境用學生說的那個情境
// 課文或我的句子裡本來就有：不重複收，指向原本那句（馬上練的時候練那句），畫面上說「本來就有」
function keepWant(i) {
  const w = want.r, o = w.opts[i];
  const added = addMine(o.en, o.zh || w.goal, { from: 'want', said: w.said, note: o.note, scene: w.goal ? { scene: w.scene, who: w.who, cue: w.cue, goal: w.goal, n: 0 } : undefined });
  want.had[i] = !added;
  want.saved[i] = added || allItems('all').find(it => normEn(it.en) === normEn(o.en)) || null;
}
function renderWant() {
  const w = want && want.r;
  $('#wantResult').classList.toggle('hidden', !w);
  if (!w) return;
  $('#wantResult').innerHTML = `
    <div class="line"><b>你想說</b>${esc(w.said)}</div>
    ${w.scene ? `<div class="line"><b>情境</b>${esc(w.scene)}${w.who ? `（對${esc(w.who)}說）` : ''}</div>` : ''}
    ${w.opts.map((o, i) => `<div class="want-opt">
      <div><b class="w">${esc(o.en)}</b> ${sayBtns(o.en, true)}</div>
      <div class="muted">${o.note ? `<span class="ptag">${esc(o.note)}</span>` : ''}${esc(o.zh)}</div>
      ${want.saved[i] ? `<div class="saved-tag">✓ ${want.had[i] ? '你的句子裡本來就有這句' : '已收進「我的句子」'}</div>` : `<button class="btn small" data-keep-want="${i}">＋ 也收這句</button>`}</div>`).join('')}
    <div class="actions"><button class="btn primary" id="wantPractice">🗣️ 馬上練：跟讀 → 自己說</button><button class="btn" id="wantClose">收起來</button></div>`;
  $('#wantPractice').onclick = () => {
    const items = want.saved.filter(Boolean);
    if (!items.length) return;
    want.r = null; renderWant();
    // 同一句排兩次：第一次是新句子 → 跟讀；跟讀完就有練過 → 第二次看中文自己說
    startSession(items.flatMap(it => [it, it]), 'oral');
  };
  $('#wantClose').onclick = () => { want.r = null; renderWant(); };
}
$('#wantResult').addEventListener('click', e => {
  const s = e.target.closest('[data-say]');
  if (s) { playVoice(s, s.dataset.say, !!s.dataset.slow); return; }
  const k = e.target.closest('[data-keep-want]');
  if (k && want && want.r) { keepWant(+k.dataset.keepWant); renderWant(); }
});
