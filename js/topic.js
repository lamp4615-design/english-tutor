// 🏷️ 挑主題練（自選練習）：說（或打）想練的主題，例如「樂樂棒球」
// Gemini 從所有課文（含暫停的課、專練）挑出跟主題有關的句子；課文標題、句子裡有這個字的一定算
// 重複的句子（英文一樣，大小寫、標點、開頭的 a/an/the 不算）只留一句：留練得最多的那句；也可以一鍵從課文刪掉重複的
// 勾選好的句子變成「課文」選單裡的「🏷️ 主題」，開始、開車聽、情境對話都用這些句子
// 存在這台裝置（english-tutor.topic）：{ cur: { name, ids }, recent: [{ name, ids, at }] }
const TOPIC_KEY = 'english-tutor.topic', TOPIC_RECENT = 6, TOPIC_BATCH = 300;
const TOPIC_PROMPT = `你是英文家教。學生想針對一個主題練英文，會告訴你主題（可能是中文錄音，也可能是打字），另外給你他課文裡的句子清單，每行「編號｜英文｜中文｜課文標題」。
請：
- said：有錄音時，逐字寫下聽到的中文（繁體中文）；打字時照抄。聽不清楚就留空字串、ids 給空陣列。
- topic：整理成簡短的主題名稱（2～8 個字，例如「樂樂棒球」「餐廳點餐」），去掉「我想練」這類的話。
- ids：挑出跟這個主題有關、在這個主題的情境裡用得到的句子編號。寬鬆一點：這個情境裡會說到的話（例如上課指令、規則、器材、動作、稱讚鼓勵的話）都算；課文標題跟主題有關的句子通常都算。只挑清單裡有的編號。
只輸出 JSON：{"said":"","topic":"","ids":[1]}`;

let topicStore = { cur: null, recent: [] };
try { topicStore = Object.assign(topicStore, JSON.parse(localStorage.getItem(TOPIC_KEY)) || {}); } catch (e) {}
const saveTopic = () => { try { localStorage.setItem(TOPIC_KEY, JSON.stringify(topicStore)); } catch (e) {} };
let topicPick = null;   // 正在挑的：{ name, said, groups: [{ it, dups: [] }], sel: Set(句子 id) }
let topicBusy = false;

// 選好的主題現在還在的句子（課文裡刪掉的就不算）
const topicItems = () => topicStore.cur ? topicStore.cur.ids.map(findItem).filter(it => it && it.en && it.zh) : [];
const dupKey = en => normEn(en).replace(/^(a|an|the) /, '');
// 同一句只留一句：練最多次的那句（紀錄最完整）；順序照第一次出現的位置
function groupDups(items) {
  const m = new Map();
  items.forEach(it => { const k = dupKey(it.en), g = m.get(k); if (g) g.push(it); else m.set(k, [it]); });
  return [...m.values()].map(arr => {
    const keep = arr.reduce((a, b) => (b.attempts || 0) > (a.attempts || 0) ? b : a);
    return { it: keep, dups: arr.filter(x => x !== keep) };
  });
}
// 課文標題、句子裡直接有主題這幾個字的：不用 Gemini 也算
function topicLocal(name, items) {
  const q = String(name || '').trim();
  if (!q) return [];
  const ql = q.toLowerCase(), qn = hasZh(q) ? '' : normEn(q);
  return items.filter(it => {
    const l = lessonOf(it);
    return (l && l.title.toLowerCase().includes(ql)) || String(it.zh).includes(q) || String(it.en).toLowerCase().includes(ql) || (qn && normEn(it.en).includes(qn));
  });
}
const lessonOf = it => db.lessons.find(l => l.items.includes(it));

// 找句子：句子多的話分批問（每批 300 句）；錄音只跟第一批一起送，之後用聽到的主題
async function topicFind(text, audio) {
  const all = db.lessons.flatMap(l => l.items).filter(it => it.en && it.zh);
  if (!all.length) { toast('還沒有課文，先到「課文」加一些句子'); return; }
  topicSetBusy(true);
  try {
    let name = text || '', said = text || '';
    const ids = new Set();
    for (let i = 0; i < all.length; i += TOPIC_BATCH) {
      const part = all.slice(i, i + TOPIC_BATCH);
      const lines = part.map((it, k) => `${k + 1}｜${it.en}｜${it.zh}｜${(lessonOf(it) || {}).title || ''}`).join('\n');
      const first = i === 0 && audio;
      const r = await gemini(TOPIC_PROMPT, (first ? '學生的錄音如下（中文）。' : `學生想練的主題：${name}`) + `\n\n句子清單：\n${lines}`, first ? audio : null, first ? audioModel() : null);
      if (first) {
        said = String(r.said || '').trim();
        name = String(r.topic || said).trim();
        if (!said) { toast('沒有聽清楚，請再說一次想練的主題'); return; }
      } else if (i === 0 && r.topic) name = String(r.topic).trim();
      list(r.ids).forEach(n => { const it = part[Number(n) - 1]; if (it) ids.add(it.id); });
    }
    // 字面找得到的也算：Gemini 整理好的主題名稱，和打字時你打的字（例如打 latte，主題變成「點咖啡」）
    topicLocal(name, all).concat(text && text !== name ? topicLocal(text, all) : []).forEach(it => ids.add(it.id));
    if (!ids.size) { toast(`課文裡找不到跟「${name}」有關的句子，可以先到「課文」加一篇`); return; }
    openTopicPick(name, said, all.filter(it => ids.has(it.id)));
  } catch (e) {
    // Gemini 連不上：先用字面找得到的
    const name = text || '', hit = topicLocal(name, all);
    if (hit.length) { toast('Gemini 暫時連不上，先列出標題或句子裡有「' + name + '」的'); openTopicPick(name, name, hit); }
    else toast(e.message);
  } finally {
    topicSetBusy(false);
  }
}
function openTopicPick(name, said, items) {
  const groups = groupDups(items);
  topicPick = { name, said, groups, sel: new Set(groups.map(g => g.it.id)) };
  renderTopic();
  $('#topicBox').scrollIntoView({ block: 'start' });
}
// 最近的主題：直接用上次挑好的（不用再等 Gemini）；課文有新句子的話可以按「重新找」
// selIds：上次勾的句子（改選時保留上次的勾選；沒給就全勾）
function openRecent(name, selIds) {
  const r = topicStore.recent.find(x => x.name === name);
  const all = (r ? r.ids : selIds || []).map(findItem).filter(it => it && it.en && it.zh);
  if (!all.length) { topicFind(name, null); return; }
  const groups = groupDups(all), was = selIds && new Set(selIds);
  // 重複的那組上次勾的可能是另一句（練習次數變了，留的那句換了）：一組裡有任何一句勾過就算勾
  const sel = new Set(groups.filter(g => !was || [g.it].concat(g.dups).some(x => was.has(x.id))).map(g => g.it.id));
  topicPick = { name, said: name, groups, sel, recent: true };
  renderTopic();
}

function topicSetBusy(b) {
  topicBusy = b;
  ['#topicMic', '#topicSend', '#topicType', '#topicText'].forEach(s => $(s).disabled = b);
  document.querySelectorAll('#topicChips button').forEach(x => x.disabled = b);
  if (!rec) $('#topicMic').textContent = b ? 'Gemini 找句子中…' : TOPIC_REC.label;
  $('#topicSend').textContent = b ? '找句子中…' : '找句子';
}
function renderTopic() {
  const cur = topicStore.cur, n = topicItems().length;
  $('#topicNow').classList.toggle('hidden', !cur || !n || !!topicPick);
  if (cur && n) $('#topicNow').innerHTML = `🏷️ 正在練：<b>${esc(cur.name)}</b>（${n} 句）<span class="grow"></span><button class="btn small" data-topic-edit>改選</button><button class="btn small" data-topic-off>✕ 不用主題</button>`;
  $('#topicChips').innerHTML = topicStore.recent.filter(r => !cur || r.name !== cur.name || topicPick).map(r =>
    `<button class="chip-f" data-topic-recent="${esc(r.name)}"${topicBusy ? ' disabled' : ''}>🏷️ ${esc(r.name)}</button>`).join('');
  const p = topicPick, box = $('#topicBox');
  box.classList.toggle('hidden', !p);
  if (!p) { box.innerHTML = ''; return; }
  const ndup = p.groups.reduce((s, g) => s + g.dups.length, 0), nsel = p.groups.filter(g => p.sel.has(g.it.id)).length;
  box.innerHTML = `<h3 class="sub">🏷️ ${esc(p.name)}</h3>
    <p class="muted">${p.said && p.said !== p.name ? `聽到：「${esc(p.said)}」・` : ''}找到 ${p.groups.length + ndup} 句${ndup ? `，重複的 ${ndup} 句已經合併，剩 ${p.groups.length} 句` : ''}。不想練的取消勾選。
      ${p.recent ? '<button class="linkbtn" data-topic-refind>🔄 重新找（課文有新句子時）</button>' : ''}</p>
    <div class="batch"><label><input type="checkbox" data-topic-all${nsel === p.groups.length ? ' checked' : ''}> 全選</label><span class="muted">勾選 ${nsel} 句</span><span class="grow"></span>
      ${ndup ? `<button class="btn small" data-topic-dedupe>🧹 從課文刪掉重複的 ${ndup} 句</button>` : ''}</div>
    ${p.groups.map(g => { const l = lessonOf(g.it), others = g.dups.map(lessonOf).filter(Boolean).map(x => x.title);
      return `<label class="gone tp${p.sel.has(g.it.id) ? '' : ' off'}"><input type="checkbox" data-topic-sel="${g.it.id}"${p.sel.has(g.it.id) ? ' checked' : ''}>
        <span class="grow"><span class="e">${esc(g.it.en)}</span><span class="muted">${esc(g.it.zh)}・${esc(l ? l.title : '')}${g.it.attempts ? `・練過 ${g.it.attempts} 次` : ''}</span>
        ${g.dups.length ? `<span class="flag">重複 ×${g.dups.length + 1}（也在 ${esc([...new Set(others)].join('、'))}）</span>` : ''}</span>
        <button class="speak" data-say="${esc(g.it.en)}" title="聽英文">🔊</button></label>`; }).join('')}
    <div class="actions draft-go"><button class="btn primary" data-topic-ok${nsel ? '' : ' disabled'}>✓ 練這 ${nsel} 句</button><span class="grow"></span><button class="btn" data-topic-cancel>取消</button></div>`;
}

// 錄音：說想練的主題（中文）
const TOPIC_REC = { btn: '#topicMic', label: '🎤 說想練的主題', lock: ['#topicType', '#topicSend', '#topicText'], get auto() { return autoRec(); },
  onBlob: async b => {
    try { topicFind(null, { mime: 'audio/wav', data: await blobToWavBase64(b) }); } catch (e) { toast(e.message); }
  } };
$('#topicMic').onclick = () => {
  if (rec) { stopRecording(); return; }
  if (topicBusy) return;
  unlockVoice(); wakeAudio(); voicePlayer.pause();
  startRecording(TOPIC_REC);
};
$('#topicType').onclick = () => {
  if (rec) cancelRecording();
  ['#topicText', '#topicSend'].forEach(s => $(s).classList.remove('hidden'));
  $('#topicType').classList.add('hidden');
  $('#topicText').focus();
};
$('#topicSend').onclick = () => {
  const t = $('#topicText').value.trim();
  if (!t) { toast('請先輸入想練的主題，例如：樂樂棒球'); return; }
  topicFind(t, null);
};
$('#topicText').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); $('#topicSend').click(); } });

$('#topicArea').addEventListener('click', e => {
  const say = e.target.closest('[data-say]');
  if (say) { e.preventDefault(); playVoice(say, say.dataset.say); return; }
  const b = e.target.closest('button');
  if (!b) return;
  const p = topicPick;
  if (b.dataset.topicRecent) { if (!topicBusy) openRecent(b.dataset.topicRecent); return; }
  if (b.hasAttribute('data-topic-refind')) { topicFind(p.name, null); return; }
  if (b.hasAttribute('data-topic-cancel')) { topicPick = null; renderTopic(); return; }
  if (b.hasAttribute('data-topic-edit')) { openRecent(topicStore.cur.name, topicStore.cur.ids); return; }
  if (b.hasAttribute('data-topic-off')) { topicStore.cur = null; saveTopic(); renderTopic(); renderSetup(); return; }
  if (b.hasAttribute('data-topic-dedupe')) {
    const dups = p.groups.flatMap(g => g.dups);
    if (!confirm(`從課文刪掉重複的 ${dups.length} 句？\n每一組留練得最多的那句，其他課裡一樣的句子拿掉（它們的練習紀錄一起刪掉）。`)) return;
    dups.forEach(it => { const l = lessonOf(it); if (!l) return; forget(l.id, [it]); l.items = l.items.filter(x => x !== it); });
    p.groups.forEach(g => { g.dups = []; });
    save();
    toast(`已從課文刪掉重複的 ${dups.length} 句`);
    renderTopic();
    return;
  }
  if (b.hasAttribute('data-topic-ok')) {
    const ids = p.groups.filter(g => p.sel.has(g.it.id)).map(g => g.it.id);
    if (!ids.length) return;
    topicStore.cur = { name: p.name, ids };
    // 最近的主題：記下這次找到的全部句子，連重複的（下次點一下就能直接挑、不用等 Gemini；重複的也還能從課文刪掉）
    topicStore.recent = [{ name: p.name, ids: p.groups.flatMap(g => [g.it].concat(g.dups)).map(x => x.id), at: Date.now() }].concat(topicStore.recent.filter(r => r.name !== p.name)).slice(0, TOPIC_RECENT);
    saveTopic();
    topicPick = null;
    $('#topicText').value = '';
    renderSetup();
    // 挑好的就是要練的：全部依序、全部題數
    $('#selLesson').value = 'topic'; $('#selMode').value = 'all'; $('#selCount').value = '0';
    updateCounts();
    renderTopic();
    toast(`主題「${p.name}」${ids.length} 句，按「開始」就能練（開車聽、情境對話也是這些句子）`);
    $('#startBtn').scrollIntoView({ block: 'center' });
  }
});
$('#topicArea').addEventListener('change', e => {
  const p = topicPick;
  if (!p) return;
  if (e.target.hasAttribute('data-topic-all')) p.groups.forEach(g => e.target.checked ? p.sel.add(g.it.id) : p.sel.delete(g.it.id));
  else if (e.target.dataset.topicSel) { const id = e.target.dataset.topicSel; e.target.checked ? p.sel.add(id) : p.sel.delete(id); }
  else return;
  renderTopic();
});
