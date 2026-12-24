// 兩台裝置的資料合併（三方合併）。純函式，不碰畫面，tests/run.js 直接測
// base＝上次跟雲端同步時的樣子（syncBase 存下來的摘要），local＝這台裝置現在的，remote＝雲端現在的
// 規則：
// - 句子的練習紀錄：比 lastAt，比較新的那一邊贏
// - 每天的統計：雲端的數字＋這台裝置自上次同步後多練的（兩台同一天都練，句數會加起來）
// - 課文、句子只在一邊有：base 裡有＝另一邊刪掉了（不留）；base 裡沒有＝新加的（留下）
// - 句子文字、課文標題、設定、每日目標：這台改過（跟 base 不同）就用這台的，否則用雲端的
// 合併結果寫回 local 本身、沿用 local 的課文和句子物件：練習到一半的題目還指著同一個物件，之後的答案不會掉
const PRACTICE_FIELDS = ['box', 'due', 'attempts', 'correct', 'last', 'lastAnswer', 'lastAt'];
const DAY_FIELDS = ['n', 'ok', 'car', 'pr', 'prn', 'rt', 'rtn', 'vn', 'vok', 'cn'];
const DAY_MAPS = ['err', 'pe'];   // {類型: 次數}：err 文法錯誤、pe 發音問題
// 句子的文字和檢查標記（checked＝按過「✓ 沒問題」、tr＝中文是 Gemini 翻的）一起算「這台改過沒」
// 沒有標記的句子，字串跟舊版一樣（en\nzh），舊的 base 照樣比得出來
const EDIT_FIELDS = ['en', 'zh', 'checked', 'tr'];
const itemText = it => (it.en || '') + '\n' + (it.zh || '') + (it.checked ? '\n✓' : '') + (it.tr ? '\n譯' : '');
const idsOf = items => items.map(it => it.id).join(' ');

function syncBase(d) {
  const lessons = {};
  (d.lessons || []).forEach(l => {
    const items = {};
    (l.items || []).forEach(it => { items[it.id] = itemText(it); });
    lessons[l.id] = { title: l.title, items, order: idsOf(l.items || []), paused: !!l.paused };
  });
  return {
    lessons,
    order: idsOf(d.lessons || []),   // 課文順序＝新句子的學習順序
    days: JSON.parse(JSON.stringify((d.stats && d.stats.days) || {})),
    settings: JSON.stringify(d.settings || {}),
    goal: d.stats ? d.stats.goal : undefined
  };
}

// 合併後的順序（課文、句子共用）。merged＝照另一台順序合好的；localNew＝這台新加的；local＝這台原本的順序；baseOrder＝上次同步時的順序
// - 這台調過順序（上下移）：照這台的，另一台新加的接在後面
// - 這台沒調：照另一台的；這台新加的（拆開的句子、另成的一課）放回這台原本的位置，不要都擠到最後
function arrange(merged, localNew, local, baseOrder) {
  if (baseOrder != null) {
    const inBase = baseOrder ? baseOrder.split(' ') : [], baseSet = new Set(inBase);
    const have = new Set(merged.map(x => x.id)), mine = new Set(local.map(x => x.id)), both = id => have.has(id) && mine.has(id);
    if (local.map(x => x.id).filter(id => baseSet.has(id) && both(id)).join(' ') !== inBase.filter(both).join(' ')) {
      const pos = new Map(local.map((x, k) => [x.id, k])), at = x => pos.has(x.id) ? pos.get(x.id) : Infinity;
      return merged.concat(localNew).sort((p, q) => at(p) - at(q));
    }
  }
  const out = merged.slice(), isNew = new Set(localNew);
  local.forEach((x, k) => {
    if (!isNew.has(x)) return;
    let j = k - 1;
    while (j >= 0 && !out.includes(local[j])) j--;
    out.splice(j < 0 ? 0 : out.indexOf(local[j]) + 1, 0, x);
  });
  return out;
}

function mergeData(local, remote, base) {
  const b = base || null;
  const bl = b ? b.lessons : {};
  const mine = new Map(local.lessons.map(l => [l.id, l]));
  const theirs = new Set(remote.lessons.map(l => l.id));
  // 整份資料的句子：句子可能從一課移到另一課（同一個 id），合併時找得到另一邊的同一句
  const allL = new Map(), allR = new Map();
  local.lessons.forEach(l => l.items.forEach(it => allL.set(it.id, it)));
  remote.lessons.forEach(l => l.items.forEach(it => allR.set(it.id, it)));
  const merged = [];
  remote.lessons.forEach(r => {
    const l = mine.get(r.id);
    if (l) merged.push(mergeLesson(l, r, bl[r.id], allL, allR));
    else if (!(r.id in bl)) merged.push(mergeLesson(Object.assign({}, r, { items: [] }), r, null, allL, allR));   // 另一台新加的課
  });
  const localNew = local.lessons.filter(l => !theirs.has(l.id) && !(l.id in bl));
  localNew.forEach(l => mergeLesson(l, { items: [] }, null, allL, allR));   // 這台新加的課：句子如果是從別課移來的，另一台比較新的練習紀錄也要
  const lessons = arrange(merged, localNew, local.lessons, b ? b.order : null);
  // 同一句兩邊各移到不同的課：只留第一個
  const seen = new Set();
  lessons.forEach(l => { l.items = l.items.filter(it => !seen.has(it.id) && seen.add(it.id)); });
  local.lessons = lessons;

  const ls = local.stats || (local.stats = {}), rs = remote.stats || {};
  ls.days = mergeDays(ls.days || {}, rs.days || {}, b && b.days);
  // 教練信：同一週兩邊都寫了就用雲端的那封；任一邊看過就算看過
  const letters = Object.assign({}, ls.letters || {});
  Object.entries(rs.letters || {}).forEach(([wk, r]) => {
    const l = letters[wk];
    letters[wk] = l ? Object.assign({}, r, { read: !!(r.read || l.read) }) : r;
  });
  if (Object.keys(letters).length) ls.letters = letters;
  // 本週重點（js/week.js）：用比較晚設定的那邊；取消也算一次設定（off），不會被另一台的舊重點蓋回來
  if (rs.week && (!ls.week || (rs.week.at || 0) > (ls.week.at || 0))) ls.week = rs.week;
  const pw = mergePw(ls.pw, rs.pw);
  if (pw) ls.pw = pw;
  if (!(b && ls.goal !== b.goal) && rs.goal !== undefined) ls.goal = rs.goal;
  if (!(b && JSON.stringify(local.settings || {}) !== b.settings)) local.settings = remote.settings || {};
  return local;
}

// 同一句兩邊都有：練習紀錄比較新的贏；文字和檢查標記這台沒改過（跟 base 一樣）才用另一台的
function mergeItem(x, ri, baseText) {
  const newer = (ri.lastAt || 0) > (x.lastAt || 0);
  if (newer) PRACTICE_FIELDS.forEach(f => { x[f] = ri[f]; });
  if ((ri.heardAt || 0) > (x.heardAt || 0)) x.heardAt = ri.heardAt;   // 開車聽到哪裡：取兩台比較新的
  // 情境題的情境：另一台比較新、或這台還沒有，就用另一台設計的
  if (ri.scene && (newer || !x.scene)) x.scene = ri.scene;
  if (ri.vary && (newer || !x.vary)) x.vary = ri.vary;   // 換句話說的新句子也一樣
  if (baseText !== undefined && itemText(x) === baseText) EDIT_FIELDS.forEach(f => { if (ri[f] === undefined) delete x[f]; else x[f] = ri[f]; });
}
// allL、allR：兩邊整份資料的句子（id → 句子），找從別課移過來的句子
function mergeLesson(l, r, b, allL, allR) {
  const bi = (b && b.items) || {};
  const mine = new Map(l.items.map(it => [it.id, it]));
  const theirs = new Set(r.items.map(it => it.id));
  const items = [];
  r.items.forEach(ri => {
    let x = mine.get(ri.id);
    if (!x) {
      if (ri.id in bi) return;              // 這台刪掉（或移到別課）了
      x = allL && allL.get(ri.id);           // 另一台從別課移過來的：沿用這台的物件，練習中的題目不會脫鉤
      if (!x) { items.push(ri); return; }   // 另一台新加的
    }
    mergeItem(x, ri, bi[ri.id]);
    items.push(x);
  });
  const localNew = l.items.filter(x => !theirs.has(x.id) && !(x.id in bi));
  // 這台從別課移過來的：另一台那邊的同一句如果練得比較新，紀錄也要
  localNew.forEach(x => { const ri = allR && allR.get(x.id); if (ri) mergeItem(x, ri, undefined); });
  l.items = arrange(items, localNew, l.items, b ? b.order : null);
  if (b && l.title === b.title) l.title = r.title;
  // 暫停：這台沒改過就照另一台的
  if (b && !!l.paused === !!b.paused) { if (r.paused) l.paused = true; else delete l.paused; }
  if (r.sourceModified || l.sourceModified) l.sourceModified = Math.max(r.sourceModified || 0, l.sourceModified || 0);
  // 刪掉過的檔案句子（重新匯入時不再加回來）：兩邊的都算
  if (r.dropped || l.dropped) l.dropped = [...new Set((l.dropped || []).concat(r.dropped || []))].slice(-500);
  return l;
}

// 常唸錯的字：同一個字兩邊都有，用最後有動靜（唸錯或唸對）比較新的那邊；唸錯次數取大的
function mergePw(l, r) {
  if (!l && !r) return null;
  const out = Object.assign({}, r || {});
  const last = e => Math.max(e.at || 0, e.okAt || 0);
  Object.entries(l || {}).forEach(([k, e]) => {
    const o = out[k];
    out[k] = !o ? e : Object.assign({}, last(e) >= last(o) ? e : o, { n: Math.max(e.n || 0, o.n || 0) });
  });
  return out;
}

// 沒有 base（舊版留下的資料）時不知道哪些是這台多練的，只能每項取大的，避免重複加
function mergeDays(local, remote, base) {
  const out = {};
  new Set(Object.keys(local).concat(Object.keys(remote))).forEach(k => {
    const l = local[k] || {}, r = remote[k] || {}, bd = base ? base[k] || {} : null;
    const add = (rv, lv, bv) => bd ? (rv || 0) + Math.max(0, (lv || 0) - (bv || 0)) : Math.max(rv || 0, lv || 0);
    const d = { n: 0, ok: 0, err: {}, car: 0 };
    DAY_FIELDS.forEach(f => {
      const v = add(r[f], l[f], bd && bd[f]);
      if (v || f in d) d[f] = v;
    });
    DAY_MAPS.forEach(f => {
      const lm = l[f] || {}, rm = r[f] || {}, bm = bd && (bd[f] || {});
      const keys = new Set(Object.keys(lm).concat(Object.keys(rm)));
      if (!keys.size && f !== 'err') return;
      d[f] = {};
      keys.forEach(t => { d[f][t] = add(rm[t], lm[t], bm && bm[t]); });
    });
    out[k] = d;
  });
  return out;
}
