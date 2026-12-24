// 錄音、音檔轉換、朗讀（Gemini 語音＋瀏覽器語音）
// ---------- 錄音 ----------
// 錄好後轉成 WAV 交給 Gemini 聽寫、批改、評發音
// 自動（預設）：看中文說英文的題目一出現就開始聽，聽到你開口、說完安靜 2 秒就自動送出；隨時也可以按「■ 說完了」
// 同時量「從題目出現到開口」幾秒，練臨場反應
// 錄音鈕不只一個（練習、再說一次、情境對話）：btn＝錄音鈕、label＝平常顯示的字、lock＝錄音時要停用的元素、
// auto＝說完自動停、onOnset＝聽到開口的那一刻、onBlob(blob, { onset, vad })＝錄好後要做什麼
const autoRec = () => db.settings.autoRec !== false;
const PRACTICE_REC = {
  btn: '#micBtn', label: '🎤 錄音', lock: ['#submitBtn', '#answer'], get auto() { return autoRec(); },
  onOnset: at => { if (session && !session.answered && session.onsetAt == null) session.onsetAt = at; },
  onBlob: (b, info) => gradeRecording(b, info)
};
// 看完正確說法，馬上照著再說一次（只看說得對不對，不影響複習排程）
const AGAIN_REC = { btn: '#againBtn', label: '🎤 再說一次', lock: [], get auto() { return autoRec(); }, onBlob: (b, info) => gradeRecording(b, info, true) };
$('#micBtn').onclick = () => { if (rec) stopRecording(); else { wakeAudio(); startRecording(PRACTICE_REC); } };
$('#againBtn').onclick = () => { if (rec) stopRecording(); else { wakeAudio(); voicePlayer.pause(); startRecording(AGAIN_REC); } };

// 聽有沒有在說話：每拿到一小段的音量（rms）就更新一次狀態，回傳這一刻發生的事
// 開口＝連續 0.15 秒比背景聲大；說完＝開口之後安靜 2 秒（句子中間停下來想字不會被切掉）；20 秒都沒開口就停
const VAD = { minLevel: 0.015, ratio: 3, onsetMs: 150, endMs: 2000, noSpeechMs: 20000 };
function vadStep(st, rms, dt, now) {
  st.floor = Math.min(st.floor == null ? Infinity : st.floor, rms);
  st.ms = (st.ms || 0) + dt;
  if (rms > Math.max(VAD.minLevel, st.floor * VAD.ratio)) {
    st.loud = (st.loud || 0) + dt; st.quiet = 0;
    if (st.onset == null && st.loud >= VAD.onsetMs) { st.onset = now - st.loud; return 'onset'; }
  } else {
    st.quiet = (st.quiet || 0) + dt;
    if (st.onset == null) st.loud = 0;
  }
  if (st.onset != null && st.quiet >= VAD.endMs) return 'end';
  if (st.onset == null && st.ms >= VAD.noSpeechMs) return 'nospeech';
  return '';
}
// 分析音量用的 AudioContext：iPhone 規定要在點擊裡叫醒。叫不醒就不量開口時間、不自動停，照舊手動按停止
let vadCtx = null;
function wakeAudio() {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  try {
    if (!vadCtx) vadCtx = new AC();
    if (vadCtx.state === 'suspended') vadCtx.resume().catch(() => {});
  } catch (e) {}
}
function listenLevel(stream) {
  if (!vadCtx || vadCtx.state !== 'running') return null;
  try {
    const src = vadCtx.createMediaStreamSource(stream), an = vadCtx.createAnalyser();
    an.fftSize = 1024;
    src.connect(an);
    const buf = new Float32Array(an.fftSize);
    return {
      level() { an.getFloatTimeDomainData(buf); let s = 0; for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i]; return Math.sqrt(s / buf.length); },
      close() { try { src.disconnect(); } catch (e) {} }
    };
  } catch (e) { return null; }
}

// recGen：每次開始或取消都加一。等麥克風權限的時候換題、或連按兩下，舊的那次拿到麥克風後直接放掉，不會同時開兩個錄音
let recGen = 0;
async function startRecording(t = PRACTICE_REC) {
  if (!canRecord()) { toast('這個瀏覽器不支援錄音，請改用打字'); return; }
  if (rec) return;
  const gen = ++recGen;
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
  catch (e) { if (gen === recGen) toast('沒有麥克風權限，請在瀏覽器網址列旁允許使用麥克風'); return; }
  if (gen !== recGen || rec) { stream.getTracks().forEach(x => x.stop()); return; }
  const chunks = [], recorder = new MediaRecorder(stream), started = performance.now();
  const vad = listenLevel(stream), st = {};
  let last = started;
  const r = rec = { recorder, cancelled: false, noSpeech: false, done: false };
  // 收拾：關麥克風、停計時、把錄音鈕變回原樣。取消時馬上收，不等瀏覽器的 onstop（下一題才能立刻開始錄）
  r.cleanup = () => {
    if (r.done) return;
    r.done = true;
    stream.getTracks().forEach(x => x.stop());
    if (vad) vad.close();
    clearInterval(r.timer);
    if (rec === r) rec = null;
    setRecording(false, t);
  };
  recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
  recorder.onstop = () => {
    r.cleanup();
    if (r.cancelled) return;
    if (r.noSpeech) { toast('沒有聽到聲音。準備好了按 🎤 再說一次'); return; }
    if (performance.now() - started < 600) { toast('錄音太短，說完整句再按停止'); return; }
    t.onBlob(new Blob(chunks, { type: recorder.mimeType || 'audio/webm' }), { onset: st.onset == null ? null : st.onset, vad: !!vad });
  };
  r.timer = setInterval(() => {
    if (r.done || recorder.state === 'inactive') return;
    const now = performance.now(), dt = now - last;
    last = now;
    if (vad) {
      const lv = vad.level(), ev = vadStep(st, lv, dt, now);
      $(t.btn).style.setProperty('--lv', Math.min(1, lv * 12).toFixed(2));   // 按鈕外圈跟著音量變大，看得出有在聽
      if (ev === 'onset' && t.onOnset) t.onOnset(st.onset);
      if (t.auto && ev === 'end') { stopRecording(); return; }
      if (t.auto && ev === 'nospeech') { r.noSpeech = true; stopRecording(); return; }
    }
    const sec = Math.floor((now - started) / 1000);
    const label = st.onset != null ? '■ 說完了' : vad && t.auto ? '● 聽你說…' : `■ 停止 0:${String(sec).padStart(2, '0')}`;
    if ($(t.btn).textContent !== label) $(t.btn).textContent = label;
    if ((st.onset != null ? now - st.onset : now - started) >= MAX_REC_SEC * 1000) stopRecording();
  }, 50);
  recorder.start();
  setRecording(true, t);
}
function stopRecording() { if (rec && rec.recorder.state !== 'inactive') rec.recorder.stop(); }
function cancelRecording() {
  recGen++;
  const r = rec;
  if (!r) return;
  r.cancelled = true;
  stopRecording();
  r.cleanup();
}
function setRecording(on, t = PRACTICE_REC) {
  t.lock.forEach(s => $(s).disabled = on);
  $(t.btn).classList.toggle('on', on);
  $(t.btn).style.removeProperty('--lv');
  $(t.btn).textContent = on ? (t.auto ? '● 聽你說…' : '■ 停止 0:00') : (t.label || '🎤 錄音');
}

// again：「再說一次」的錄音，只顯示這次說得怎樣，不再記一次分數、不影響複習排程
async function gradeRecording(blob, info = {}, again = false) {
  const s = session;
  if (!s || s.answered !== again) return;
  const it = current(), i = s.i, shadow = s.mode === 'shadow', t = target(it, s.mode);
  stopRtClock();
  if (s.recUrl) URL.revokeObjectURL(s.recUrl);
  s.recUrl = URL.createObjectURL(blob);
  const label = db.settings.audioMode === 'fast' ? 'Gemini 聽你說…' : 'Gemini 仔細聽你說…';
  const busy = on => {
    if (!again) { setBusy(on, label); return; }
    $('#againBtn').disabled = on;
    $('#againBtn').textContent = on ? label : AGAIN_REC.label;
  };
  busy(true);
  try {
    const data = await blobToWavBase64(blob);
    const audio = { mime: 'audio/wav', data };
    const r = shadow
      ? await gemini(SHADOW_PROMPT, `學生跟讀的英文：${it.en}\n學生的錄音如下。`, audio, audioModel())
      : s.mode === 'scene'
      ? await gemini(SCENE_AUDIO_PROMPT, sceneInput(it) + '\n學生的錄音如下。', audio, audioModel())
      : await gemini(AUDIO_PROMPT, `中文：${t.zh}\n課文原句：${t.en}\n學生的錄音如下。`, audio, audioModel());
    if (session !== s || s.i !== i) return;   // 等 Gemini 的時候已經換題或結束了
    const heard = String(r.heard || '').trim();
    if (!heard) { busy(false); toast('沒有聽到英文，請再說一次'); return; }
    // 跟讀只看發音：4 分以上算對、3 分算部分對
    if (shadow) {
      const sc = clampScore(r.pronunciation && r.pronunciation.score);
      r.verdict = sc >= 4 ? 'correct' : sc === 3 ? 'partial' : 'wrong';
      r.errors = [];
    }
    if (!VERDICT[r.verdict]) r.verdict = 'partial';
    r.audio = true;
    if (again) { busy(false); renderResult(it, heard, r, false, true); return; }
    $('#answer').value = heard;
    finish(heard, r);
  } catch (e) {
    if (session === s && s.i === i) { busy(false); toast(e.message); }
  }
}

// 手機錄出來的格式各家不同（webm、mp4），統一解碼後轉成 16kHz 單聲道 WAV
async function blobToWavBase64(blob) {
  const AC = window.AudioContext || window.webkitAudioContext;
  const ctx = new AC();
  const ab = await blob.arrayBuffer();
  let buf;
  try {
    buf = await new Promise((resolve, reject) => {
      const p = ctx.decodeAudioData(ab, resolve, reject);
      if (p && p.catch) p.catch(reject);
    });
  } catch (e) {
    throw new Error('錄音解碼失敗，請再試一次');
  } finally {
    if (ctx.close) ctx.close();
  }
  const mono = new Float32Array(buf.length);
  for (let c = 0; c < buf.numberOfChannels; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < d.length; i++) mono[i] += d[i] / buf.numberOfChannels;
  }
  return bytesToBase64(encodeWav(resample(mono, buf.sampleRate, 16000), 16000));
}
function resample(data, from, to) {
  if (from === to) return data;
  const ratio = from / to, n = Math.floor(data.length / ratio), out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const s = Math.floor(i * ratio), e = Math.min(Math.floor((i + 1) * ratio), data.length);
    let sum = 0;
    for (let j = s; j < e; j++) sum += data[j];
    out[i] = e > s ? sum / (e - s) : data[s] || 0;
  }
  return out;
}
function encodeWav(samples, rate) {
  const v = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Uint8Array(v.buffer);
}
function bytesToBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
// 瀏覽器內建語音：Gemini 語音失敗時的備案
function speak(text, slow) {
  if (!window.speechSynthesis) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'en-US'; u.rate = slow ? 0.7 : 0.9;
  speechSynthesis.speak(u);
}

// ---------- 真人語調語音（Gemini） ----------
// 同一個 <audio> 一直重用：iPhone 只允許「使用者點過的」播放器在等待網路後播放，第一次點擊時先用無聲音檔解鎖
const voicePlayer = new Audio();
const voiceCache = new Map();
let voiceUnlocked = false;
function unlockVoice() {
  if (voiceUnlocked) return;
  voiceUnlocked = true;
  voicePlayer.src = 'data:audio/wav;base64,' + bytesToBase64(encodeWav(new Float32Array(160), 16000));
  voicePlayer.play().catch(() => {});
}
async function playVoice(btn, text, slow) {
  unlockVoice();
  if (window.speechSynthesis) speechSynthesis.cancel();
  if (btn) {
    if (btn.classList.contains('loading')) return;
    btn.classList.add('loading');
  }
  let url;
  try {
    url = await loadVoice(text, slow);
  } catch (e) {
    toast(e.message + '（先用瀏覽器語音）');
    speak(text, slow);
    return;
  } finally {
    if (btn) btn.classList.remove('loading');
  }
  voicePlayer.pause();
  voicePlayer.src = url;
  voicePlayer.play().catch(() => toast('語音準備好了，請再按一次'));
}
// 先把語音準備好（例如下一題要聽的句子），按下去就能馬上播；失敗的不留在快取裡，下次再試
function loadVoice(text, slow) {
  const k = (slow ? 'slow|' : 'normal|') + text;
  if (!voiceCache.has(k)) {
    voiceCache.set(k, voiceData(text, slow).then(a => URL.createObjectURL(voiceBlob(a)))
      .catch(e => { voiceCache.delete(k); throw e; }));
  }
  return voiceCache.get(k);
}
// 語音也存在這台裝置（瀏覽器的 Cache Storage）：同一句第二次起直接播，不用再經過 Apps Script
const VOICE_STORE = 'english-tutor-voices';
// 中文用 zh2：2026-12-24 以前存的中文語音可能是別句的（後端檔名算錯，字數一樣就共用一個檔），不再使用、打開時清掉。英文的照用
const voiceKey = (text, slow, lang) => location.origin + '/__voice/' + encodeURIComponent([lang === 'zh' ? 'zh2' : lang || 'en', slow ? 'slow' : 'normal', text].join('|'));
async function dropOldZhVoices() {
  const store = await caches.open(VOICE_STORE);
  const old = (await store.keys()).filter(r => r.url.includes('/__voice/zh%7C'));
  await Promise.all(old.map(r => store.delete(r)));
  return old.length;
}
dropOldZhVoices().catch(() => {});
const voicePending = new Map();
// 這段語音存在這台裝置了嗎（不用網路就能播）
async function voiceHas(text, slow, lang) {
  try { return !!await (await caches.open(VOICE_STORE)).match(voiceKey(text, slow, lang)); } catch (e) { return false; }
}
// fresh：這句唸錯了，不用存好的，重新產生並蓋掉（雲端和這台裝置都換成新的）
async function voiceData(text, slow, lang, fresh) {
  const key = voiceKey(text, slow, lang);
  let store = null;
  try {
    store = await caches.open(VOICE_STORE);
    const hit = fresh ? null : await store.match(key);
    if (hit) { logPerf('tts（這台裝置）', 0); return await hit.json(); }
  } catch (e) {}
  // 同一段正在產生就等同一個，不重複要（先備語音和開車聽可能同時要同一句，重複要會浪費額度）
  if (!voicePending.has(key) || fresh) {
    const p = run('tts', text, !!slow, lang || '', !!fresh), off = () => { if (voicePending.get(key) === p) voicePending.delete(key); };
    voicePending.set(key, p);
    p.then(off, off);
  }
  const a = await voicePending.get(key);
  // 後端還是舊版（沒有 v: 2）時，中文語音可能是別句的，先不存在這台裝置
  if (store && (lang !== 'zh' || a.v >= 2)) store.put(key, new Response(JSON.stringify(a), { headers: { 'Content-Type': 'application/json' } })).catch(() => {});
  return a;
}
// Gemini 回傳 WAV 或原始 PCM（audio/L16;rate=24000），PCM 要自己加上 WAV 檔頭
function voiceBlob(a) {
  const bytes = base64ToBytes(a.data);
  if (/wav/i.test(a.mime)) return new Blob([bytes], { type: 'audio/wav' });
  const rate = +((a.mime || '').match(/rate=(\d+)/) || [])[1] || 24000;
  return new Blob([pcmWavHeader(bytes.length, rate), bytes], { type: 'audio/wav' });
}
function pcmWavHeader(len, rate) {
  const v = new DataView(new ArrayBuffer(44));
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + len, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, len, true);
  return new Uint8Array(v.buffer);
}
function base64ToBytes(b64) {
  const s = atob(b64), out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
