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
const itemText = it => (it.en || '') + '\n' + (it.zh || '');

function syncBase(d) {
  const lessons = {};
  (d.lessons || []).forEach(l => {
    const items = {};
    (l.items || []).forEach(it => { items[it.id] = itemText(it); });
    lessons[l.id] = { title: l.title, items };
  });
  return {
    lessons,
    days: JSON.parse(JSON.stringify((d.stats && d.stats.days) || {})),
    settings: JSON.stringify(d.settings || {}),
    goal: d.stats ? d.stats.goal : undefined
  };
}

function mergeData(local, remote, base) {
  const b = base || null;
  const bl = b ? b.lessons : {};
  const mine = new Map(local.lessons.map(l => [l.id, l]));
  const theirs = new Set(remote.lessons.map(l => l.id));
  const lessons = [];
  remote.lessons.forEach(r => {
    const l = mine.get(r.id);
    if (l) lessons.push(mergeLesson(l, r, bl[r.id]));
    else if (!(r.id in bl)) lessons.push(r);
  });
  local.lessons.forEach(l => { if (!theirs.has(l.id) && !(l.id in bl)) lessons.push(l); });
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
  const pw = mergePw(ls.pw, rs.pw);
  if (pw) ls.pw = pw;
  if (!(b && ls.goal !== b.goal) && rs.goal !== undefined) ls.goal = rs.goal;
  if (!(b && JSON.stringify(local.settings || {}) !== b.settings)) local.settings = remote.settings || {};
  return local;
}

function mergeLesson(l, r, b) {
  const bi = (b && b.items) || {};
  const mine = new Map(l.items.map(it => [it.id, it]));
  const theirs = new Set(r.items.map(it => it.id));
  const items = [];
  r.items.forEach(ri => {
    const x = mine.get(ri.id);
    if (!x) { if (!(ri.id in bi)) items.push(ri); return; }
    const newer = (ri.lastAt || 0) > (x.lastAt || 0);
    if (newer) PRACTICE_FIELDS.forEach(f => { x[f] = ri[f]; });
    // 情境題的情境：另一台比較新、或這台還沒有，就用另一台設計的
    if (ri.scene && (newer || !x.scene)) x.scene = ri.scene;
    if (ri.vary && (newer || !x.vary)) x.vary = ri.vary;   // 換句話說的新句子也一樣
    if (bi[ri.id] !== undefined && itemText(x) === bi[ri.id]) { x.en = ri.en; x.zh = ri.zh; }
    items.push(x);
  });
  l.items.forEach(x => { if (!theirs.has(x.id) && !(x.id in bi)) items.push(x); });
  l.items = items;
  if (b && l.title === b.title) l.title = r.title;
  if (r.sourceModified || l.sourceModified) l.sourceModified = Math.max(r.sourceModified || 0, l.sourceModified || 0);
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
