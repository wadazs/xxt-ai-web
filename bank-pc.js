/*
 * 学习通AI助手 · 电脑版（书签版）题库模块
 *
 *  功能：
 *   - 左下角「题库」浮标：导入题库文件（.xlsx / .csv / .tsv / .txt / .json）、查看题数、题库优先开关、清空
 *   - 脚本答题前先查题库：题干归一化后精确匹配，找不到再做近似匹配（Dice ≥ 0.88）
 *   - 命中 → 直接返回题库答案（不花 token）；未命中 → 照常走 AI
 *   - 题库存在静态站域名下的 IndexedDB（bank-frame.html）里，所有学习通子域共用一份；
 *     如果 iframe 方式不可用（例如被拦截），退回当前页面 localStorage
 *
 *  文件格式（通用）：
 *   - xlsx / csv / tsv：第 1 列题目、第 2 列答案（第一行是表头「题目/答案」会自动跳过）
 *   - txt：一行「题目||答案」（也支持 Tab、----、###、@@ 分隔），或者「题目」「答案」上下两行
 *   - json：[{"q":"题目","a":"答案"}] 或 {"题目":"答案"}
 *   - 答案写法：选择题写 A / AB / A,B；判断题写 对/错/√/×/正确/错误；填空题多个空用 # 分隔
 */
(function () {
  if (window.__XXT_BANK__ && window.__XXT_BANK__._ready) return;

  var LS_ITEMS = 'xxt_bank_items_v1';
  var LS_ENABLED = 'xxt_bank_enabled_v1';

  var state = {
    loaded: false,
    loading: null,
    entries: [],       // [{ nq, a }]
    map: new Map(),    // nq -> a
    count: 0,
    builtinCount: 0,   // 内置题库题数（随脚本自带）
    enabled: true
  };

  // 内置题库：放在 bank-builtin.js 里（已打进 app.js），打开页面就自带，不用手动导入
  function getBuiltinItems() {
    var out = [];
    try {
      var banks = window.__XXT_BUILTIN_BANKS__;
      if (Array.isArray(banks)) {
        for (var i = 0; i < banks.length; i++) {
          var it = banks[i] && banks[i].items;
          if (Array.isArray(it)) out = out.concat(it);
        }
      } else if (banks && Array.isArray(banks.items)) {
        out = out.concat(banks.items);
      }
    } catch (e) {}
    return out;
  }

  // ------------------------------------------------------------------ 开关

  function isEnabled() {
    try {
      var v = localStorage.getItem(LS_ENABLED);
      if (v === null) return true;
      return v === '1';
    } catch (e) {
      return true;
    }
  }

  function setEnabled(on) {
    state.enabled = !!on;
    try { localStorage.setItem(LS_ENABLED, on ? '1' : '0'); } catch (e) {}
  }

  // ------------------------------------------------------------------ 文本归一化

  function norm(s) {
    var t = String(s == null ? '' : s);
    // 全角 → 半角
    t = t.replace(/[\uFF01-\uFF5E]/g, function (ch) {
      return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0);
    }).replace(/\u3000/g, ' ');
    // 去掉开头的题号：「第5题」「12.」「3、」「(4)」
    t = t.replace(/^\s*第\s*\d+\s*题\s*[.、．:：]?\s*/, '');
    t = t.replace(/^\s*\d+\s*[.、．:：)）]\s*/, '');
    t = t.replace(/^\s*[\(（]\s*\d+\s*[\)）]\s*/, '');
    // 去掉空白和常见标点
    t = t.replace(/\s+/g, '');
    t = t.replace(/[，。、；：！？"'“”‘’（）()【】\[\]《》〈〉<>…—\-–_,.!?:;·~`|/\\]/g, '');
    // 去掉填空横线
    t = t.replace(/_+/g, '');
    return t.toLowerCase();
  }

  // ------------------------------------------------------------------ 答案格式转换

  function convert(raw, qd) {
    var s = String(raw == null ? '' : raw).trim();
    // 去掉「答案：」「正确答案：」前缀
    s = s.replace(/^(?:【?\s*(?:参考答案|正确答案|标准答案|答案)\s*】?)\s*[:：]?\s*/, '').trim();

    var type = parseInt(qd && qd.type, 10);
    var options = (qd && Array.isArray(qd.options)) ? qd.options : [];

    if (type === 0) {
      // 单选：字母 → 选项文本
      var m = /^[（(]?\s*([A-Za-z])\s*[)）.．、:：]?\s*$/.exec(s);
      if (!m) m = /^([A-Za-z])\s*[.．、:：)）\s]/.exec(s);
      if (m) {
        var idx = m[1].toUpperCase().charCodeAt(0) - 65;
        if (idx >= 0 && idx < options.length) return options[idx];
      }
      return s;
    }

    if (type === 1) {
      // 多选：字母串 → 选项文本数组
      if (/^[A-Za-z][A-Za-z\s,，、;；]*$/.test(s)) {
        var seen = {};
        var letters = [];
        var up = s.toUpperCase().replace(/[^A-Z]/g, '');
        for (var i = 0; i < up.length; i++) {
          var c = up[i];
          var ci = c.charCodeAt(0) - 65;
          if (ci < 0 || ci >= options.length) continue;
          if (seen[c]) continue;
          seen[c] = 1;
          letters.push(c);
        }
        if (letters.length) {
          letters.sort();
          return letters.map(function (ch) { return options[ch.charCodeAt(0) - 65]; });
        }
      }
      // 文字答案：按分隔符拆开
      var parts = s.split(/[，,、;；\n]+/).map(function (x) { return x.trim(); }).filter(function (x) { return x.length > 0; });
      return parts.length ? parts : [s];
    }

    if (type === 2) {
      // 填空：多空用 # 分隔
      return s.indexOf('#') !== -1 ? s.split('#') : s;
    }

    if (type === 3) {
      // 判断：统一成「正确」/「错误」
      var n = s.replace(/[\s"'“”‘’。．.，,！!？?：:；;、]/g, '').toLowerCase();
      if (/^(正确|对|是|真|true|t|√|✓|yes|y|1)$/.test(n)) return '正确';
      if (/^(错误|错|否|假|false|f|×|✗|x|no|n|0)$/.test(n)) return '错误';
      return s;
    }

    // 简答 / 名词解释 / 论述 / 计算：原样
    return s;
  }

  // ------------------------------------------------------------------ 近似匹配（Dice 系数，基于 2-gram）

  function dice(a, b) {
    if (a === b) return 1;
    if (a.length < 2 || b.length < 2) return 0;
    var map = {};
    var i, total = 0;
    for (i = 0; i < a.length - 1; i++) {
      var g = a.substr(i, 2);
      map[g] = (map[g] || 0) + 1;
      total++;
    }
    var hit = 0;
    for (i = 0; i < b.length - 1; i++) {
      var g2 = b.substr(i, 2);
      if (map[g2] > 0) { map[g2]--; hit++; }
    }
    return (2 * hit) / (total + (b.length - 1));
  }

  // ------------------------------------------------------------------ 跨子域共享存储（静态站 iframe）

  var frameEl = null;
  var frameReady = false;
  var frameFailed = false;
  var frameSeq = 0;

  var framePromise = null;

  function ensureFrame() {
    // 并发调用共用同一个 Promise：避免同一次加载里重复设置 src（会让 iframe 请求被中断、看起来像报错）
    if (framePromise) return framePromise;
    framePromise = new Promise(function (resolve) {
      var base = window.__XXT_PC_BASE__ || '';
      var frameSrc = window.__XXT_BANK_FRAME_URL__ || (base ? base + 'bank-frame.html' : '');
      if (frameFailed || !frameSrc || window.__XXT_BANK_NO_FRAME__) { resolve(false); return; }
      if (frameReady && frameEl) { resolve(true); return; }
      try {
        var fr = frameEl || document.createElement('iframe');
        frameEl = fr;
        fr.id = 'xxt-bank-frame';
        if (!fr.getAttribute('src')) fr.src = frameSrc;
        fr.style.cssText = 'display:none;width:0;height:0;border:0;position:absolute;left:-9999px';
        var done = false;
        function fin(ok) {
          if (done) return;
          done = true;
          frameReady = !!ok;
          if (!ok) frameFailed = true;
          resolve(!!ok);
        }
        fr.onload = function () { setTimeout(function () { fin(true); }, 30); };
        fr.onerror = function () { fin(false); };
        if (!fr.parentNode) (document.documentElement || document.body).appendChild(fr);
        setTimeout(function () { fin(!!frameReady); }, 8000);
      } catch (e) {
        frameFailed = true;
        resolve(false);
      }
    });
    return framePromise;
  }

  function frameCall(op, payload) {
    return new Promise(function (resolve, reject) {
      if (!frameEl || !frameEl.contentWindow) { reject(new Error('no frame')); return; }
      var id = 'b' + (++frameSeq);
      var settled = false;
      var timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        window.removeEventListener('message', onMsg);
        reject(new Error('frame timeout'));
      }, 8000);
      function onMsg(ev) {
        var d = ev.data;
        if (!d || d.__xxtBank !== 1 || d.id !== id) return;
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        window.removeEventListener('message', onMsg);
        resolve(d.res || null);
      }
      window.addEventListener('message', onMsg);
      try {
        frameEl.contentWindow.postMessage({ __xxtBank: 1, id: id, op: op, payload: payload }, '*');
      } catch (e) {
        settled = true;
        clearTimeout(timer);
        window.removeEventListener('message', onMsg);
        reject(e);
      }
    });
  }

  // ------------------------------------------------------------------ 数据装载 / 保存

  function applyData(data) {
    state.entries = [];
    state.map = new Map();
    var pos = new Map(); // nq -> entries 下标
    function put(q, a, override) {
      var nq = norm(q);
      if (!nq || !a.trim()) return false;
      if (state.map.has(nq)) {
        if (override) {
          var idx = pos.get(nq);
          if (idx !== undefined) state.entries[idx].a = a;
          state.map.set(nq, a);
        }
        return false;
      }
      state.map.set(nq, a);
      pos.set(nq, state.entries.length);
      state.entries.push({ q: q, nq: nq, a: a });
      return true;
    }
    // 1) 内置题库打底
    var builtin = getBuiltinItems();
    var bc = 0;
    for (var bi = 0; bi < builtin.length; bi++) {
      var bit = builtin[bi];
      if (!bit) continue;
      var bq = bit.q == null ? '' : String(bit.q);
      var ba = bit.a == null ? '' : String(bit.a);
      if (put(bq, ba, false)) bc++;
    }
    state.builtinCount = bc;
    // 2) 自己导入的题库叠加（同名题覆盖内置答案）
    var items = (data && Array.isArray(data.items)) ? data.items : [];
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (!it) continue;
      var q = it.q == null ? '' : String(it.q);
      var a = it.a == null ? '' : String(it.a);
      put(q, a, true);
    }
    state.count = state.entries.length;
    updateUi();
  }

  function readLocal() {
    try {
      var raw = localStorage.getItem(LS_ITEMS);
      if (raw) return JSON.parse(raw);
    } catch (e) {}
    return null;
  }

  // 合并两份题库数据（前一份优先，后一份补空缺）
  function mergeData(a, b) {
    var out = { v: 1, time: Date.now(), items: [] };
    var seen = {};
    [a, b].forEach(function (d) {
      var items = (d && Array.isArray(d.items)) ? d.items : [];
      for (var i = 0; i < items.length; i++) {
        var it = items[i];
        if (!it) continue;
        var q = it.q == null ? '' : String(it.q);
        var av = it.a == null ? '' : String(it.a);
        var nq = norm(q);
        if (!nq || !av.trim() || seen[nq]) continue;
        seen[nq] = 1;
        out.items.push({ q: q, a: av });
      }
    });
    return out;
  }

  function lengthOf(d) {
    return (d && Array.isArray(d.items)) ? d.items.length : 0;
  }

  function loadFromStore() {
    if (state.loaded) return Promise.resolve();
    if (state.loading) return state.loading;
    state.loading = ensureFrame().then(function (ok) {
      var p = ok
        ? frameCall('get').catch(function () { return null; })
        : Promise.resolve(null);
      return p.then(function (res) {
        var remote = (res && res.ok && res.data) ? res.data : null;
        var local = readLocal();
        var merged = mergeData(remote, local);
        applyData(merged);
        state.loaded = true;
        // 两边不一致（例如之前某次 iframe 超时只写进了本地）→ 回写补齐，避免「这次有、下次没了」
        var n = merged.items.length;
        if (n !== lengthOf(remote) || n !== lengthOf(local)) {
          try { localStorage.setItem(LS_ITEMS, JSON.stringify(merged)); } catch (e) {}
          if (ok && n !== lengthOf(remote)) frameCall('set', merged).catch(function () {});
        }
      });
    });
    return state.loading;
  }

  function saveItems(items) {
    var data = { v: 1, time: Date.now(), items: items };
    // 本地必写一份（iframe 万一不可用/超时也不会丢数据）
    var lsOk = true;
    try { localStorage.setItem(LS_ITEMS, JSON.stringify(data)); } catch (e) { lsOk = false; }
    return ensureFrame().then(function (ok) {
      var p = ok ? frameCall('set', data).catch(function () { return null; }) : Promise.resolve(null);
      return p.then(function (res) {
        var savedRemote = !!(res && res.ok);
        if (!savedRemote && !lsOk) {
          try { console.warn('[题库] 本地存储写入失败，仅本次页面有效'); } catch (e2) {}
          applyData(data);
          return { saved: false, error: '浏览器存储空间不足，题库仅在本次页面有效' };
        }
        applyData(data);
        return { saved: true, count: state.count };
      });
    });
  }

  // ------------------------------------------------------------------ 查题

  function lookup(qd) {
    if (!isEnabled()) return Promise.resolve(null);
    var qd0 = qd || {};
    var q = norm(qd0.question || '');
    if (!q) return Promise.resolve(null);
    return loadFromStore().then(function () {
      if (!state.count) return null;
      var exact = state.map.get(q);
      if (exact !== undefined) {
        return { answer: convert(exact, qd0), hit: 'exact' };
      }
      // 近似匹配
      var best = null;
      var bestScore = 0;
      var L = q.length;
      var list = state.entries;
      for (var i = 0; i < list.length; i++) {
        var e = list[i];
        if (e.nq.length < L * 0.7 || e.nq.length > L * 1.45) continue;
        var sc = dice(q, e.nq);
        if (sc > bestScore) { bestScore = sc; best = e; }
      }
      if (best && bestScore >= 0.88) {
        return { answer: convert(best.a, qd0), hit: 'fuzzy', score: bestScore };
      }
      // 包含匹配：页面题干带上了背景说明（或反过来题库题干更长），其中一段完整包含另一段时也算命中。
      // 要求短的那段至少 10 个有效字符，避免太短的句子误伤。
      var containBest = null;
      var containScore = 0;
      for (var k = 0; k < list.length; k++) {
        var ek = list[k];
        var shortS = ek.nq.length <= q.length ? ek.nq : q;
        var longS = ek.nq.length <= q.length ? q : ek.nq;
        if (shortS.length < 10) continue;
        if (longS.indexOf(shortS) === -1) continue;
        var sc2 = shortS.length / longS.length;
        if (sc2 > containScore) { containScore = sc2; containBest = ek; }
      }
      if (containBest) {
        return { answer: convert(containBest.a, qd0), hit: 'contains', score: containScore };
      }
      return null;
    }, function () { return null; });
  }

  // ------------------------------------------------------------------ 文件解析

  function isHeaderRow(a, b) {
    var x = String(a || '').toLowerCase();
    var y = String(b || '').toLowerCase();
    if (/^(序号|编号|id|no\.?|#)$/.test(x)) return true;
    return /(题目|题干|问题|试题|question|stem)/.test(x) && /(答案|answer|结果|解析)/.test(y);
  }

  function rowsToItems(rows) {
    var items = [];
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i] || [];
      var a = (r[0] == null ? '' : String(r[0])).trim();
      var b = (r[1] == null ? '' : String(r[1])).trim();
      if (!a && !b) continue;
      if (i === 0 && isHeaderRow(a, b)) continue;
      if (!a || !b) continue;
      items.push({ q: a, a: b });
    }
    return items;
  }

  function parseCSV(text, delim) {
    var rows = [];
    var row = [];
    var cur = '';
    var inQ = false;
    text = String(text || '').replace(/^\uFEFF/, '');
    for (var i = 0; i < text.length; i++) {
      var ch = text[i];
      if (inQ) {
        if (ch === '"') {
          if (text[i + 1] === '"') { cur += '"'; i++; } else inQ = false;
        } else cur += ch;
      } else {
        if (ch === '"' && cur === '') inQ = true;
        else if (ch === delim) { row.push(cur); cur = ''; }
        else if (ch === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; }
        else if (ch === '\r') { /* skip */ }
        else cur += ch;
      }
    }
    if (cur.length || row.length) { row.push(cur); rows.push(row); }
    return rows;
  }

  function parseTxt(text) {
    text = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    var lines = text.split('\n').map(function (s) { return s.trim(); });
    var pairRe = /^(.+?)\s*(?:\|\||\t|----|——|###|@@|==>)\s*(.+)$/;

    var nonEmpty = 0;
    var paired = 0;
    var k;
    for (k = 0; k < lines.length; k++) {
      if (!lines[k]) continue;
      nonEmpty++;
      if (pairRe.test(lines[k])) paired++;
    }

    var items = [];
    if (nonEmpty > 0 && paired >= nonEmpty * 0.6) {
      // 单行成对
      for (k = 0; k < lines.length; k++) {
        var m = pairRe.exec(lines[k] || '');
        if (m) items.push({ q: m[1].trim(), a: m[2].trim() });
      }
      return items;
    }

    // 上下两行成对：「题目」下一行是「答案」或「答案：xxx」
    var curQ = '';
    for (k = 0; k < lines.length; k++) {
      var ln = lines[k];
      if (!ln) continue;
      var am = /^(?:答案|正确答案|参考答案)\s*[:：]\s*(.*)$/.exec(ln);
      if (am && curQ) {
        if (am[1].trim()) items.push({ q: curQ, a: am[1].trim() });
        curQ = '';
        continue;
      }
      if (curQ) {
        items.push({ q: curQ, a: ln });
        curQ = '';
        continue;
      }
      curQ = ln;
    }
    return items;
  }

  function parseJson(text) {
    var j = JSON.parse(String(text || '').replace(/^\uFEFF/, ''));
    var items = [];
    var i;
    if (Array.isArray(j)) {
      for (i = 0; i < j.length; i++) {
        var it = j[i];
        if (it == null) continue;
        if (typeof it === 'string') continue;
        if (Array.isArray(it)) {
          if (it.length >= 2) items.push({ q: String(it[0]), a: String(it[1]) });
          continue;
        }
        if (typeof it !== 'object') continue;
        var q = it.q != null ? it.q : (it.question != null ? it.question : (it['题目'] != null ? it['题目'] : (it['题干'] != null ? it['题干'] : it.stem)));
        var a = it.a != null ? it.a : (it.answer != null ? it.answer : (it['答案'] != null ? it['答案'] : (it.correct != null ? it.correct : it.ans)));
        if (q != null && a != null) {
          items.push({ q: String(q), a: Array.isArray(a) ? a.join('#') : String(a) });
        }
      }
    } else if (j && typeof j === 'object') {
      var ks = Object.keys(j);
      for (i = 0; i < ks.length; i++) {
        var v = j[ks[i]];
        if (v == null) continue;
        if (typeof v === 'object' && v.answer != null) items.push({ q: ks[i], a: String(v.answer) });
        else if (typeof v !== 'object') items.push({ q: ks[i], a: String(v) });
      }
    }
    return items;
  }

  // ---- 极简 xlsx 读取：zip 目录 + sharedStrings + 第一个 sheet ----

  function unzipEntries(buf) {
    var u8 = new Uint8Array(buf);
    var dv = new DataView(buf);
    var eocd = -1;
    var min = Math.max(0, u8.length - 66000);
    for (var i = u8.length - 22; i >= min; i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('不是有效的 xlsx（zip）文件');
    var count = dv.getUint16(eocd + 10, true);
    var off = dv.getUint32(eocd + 16, true);
    var entries = {};
    var dec = new TextDecoder('utf-8');
    for (var n = 0; n < count; n++) {
      if (off + 46 > u8.length || dv.getUint32(off, true) !== 0x02014b50) break;
      var method = dv.getUint16(off + 10, true);
      var csize = dv.getUint32(off + 20, true);
      var nameLen = dv.getUint16(off + 28, true);
      var extraLen = dv.getUint16(off + 30, true);
      var cmtLen = dv.getUint16(off + 32, true);
      var lho = dv.getUint32(off + 42, true);
      var name = dec.decode(u8.subarray(off + 46, off + 46 + nameLen));
      var lnameLen = dv.getUint16(lho + 26, true);
      var lextraLen = dv.getUint16(lho + 28, true);
      var dataStart = lho + 30 + lnameLen + lextraLen;
      entries[name] = { method: method, data: u8.subarray(dataStart, dataStart + csize) };
      off += 46 + nameLen + extraLen + cmtLen;
    }
    return entries;
  }

  function entryText(e) {
    if (!e) return Promise.resolve('');
    if (e.method === 0) return Promise.resolve(new TextDecoder('utf-8').decode(e.data));
    if (e.method === 8) {
      if (typeof DecompressionStream === 'undefined' || typeof Response === 'undefined') {
        return Promise.reject(new Error('当前浏览器太旧，不支持解压 xlsx，请把表格另存为 CSV 再导入'));
      }
      var ds = new DecompressionStream('deflate-raw');
      var writer = ds.writable.getWriter();
      writer.write(e.data);
      writer.close();
      return new Response(ds.readable).text();
    }
    return Promise.reject(new Error('不支持的压缩方式：' + e.method));
  }

  function parseSharedStrings(xml) {
    var out = [];
    if (!xml) return out;
    var doc = new DOMParser().parseFromString(xml, 'application/xml');
    var sis = doc.getElementsByTagName('si');
    for (var i = 0; i < sis.length; i++) {
      var clone = sis[i].cloneNode(true);
      var rphs = clone.getElementsByTagName('rPh');
      for (var j = rphs.length - 1; j >= 0; j--) {
        if (rphs[j].parentNode) rphs[j].parentNode.removeChild(rphs[j]);
      }
      out.push(clone.textContent || '');
    }
    return out;
  }

  function colIndex(cellRef) {
    var m = /^([A-Z]+)/.exec(cellRef || '');
    if (!m) return -1;
    var n = 0;
    for (var i = 0; i < m[1].length; i++) n = n * 26 + (m[1].charCodeAt(i) - 64);
    return n - 1;
  }

  function parseSheet(xml, shared) {
    var rows = [];
    if (!xml) return rows;
    var doc = new DOMParser().parseFromString(xml, 'application/xml');
    var rowEls = doc.getElementsByTagName('row');
    for (var i = 0; i < rowEls.length; i++) {
      var cells = rowEls[i].getElementsByTagName('c');
      var arr = [];
      var nextCol = 0;
      for (var j = 0; j < cells.length; j++) {
        var c = cells[j];
        var ref = c.getAttribute('r');
        var ci = ref ? colIndex(ref) : nextCol;
        if (ci < 0) ci = nextCol;
        nextCol = ci + 1;
        var t = c.getAttribute('t');
        var v = '';
        if (t === 's') {
          var vEl = c.getElementsByTagName('v')[0];
          var idx = vEl ? parseInt(vEl.textContent, 10) : -1;
          v = (idx >= 0 && idx < shared.length) ? shared[idx] : '';
        } else if (t === 'inlineStr') {
          v = c.textContent || '';
        } else {
          var vEl2 = c.getElementsByTagName('v')[0];
          v = vEl2 ? (vEl2.textContent || '') : (c.textContent || '');
        }
        arr[ci] = v;
      }
      rows.push(arr);
    }
    return rows;
  }

  function parseXlsx(buf) {
    var entries = unzipEntries(buf);
    var sharedKey = null;
    var sheetKey = null;
    var bestNum = 1e9;
    Object.keys(entries).forEach(function (n) {
      if (n === 'xl/sharedStrings.xml') sharedKey = n;
      var m = /^xl\/worksheets\/sheet(\d+)\.xml$/.exec(n);
      if (m && parseInt(m[1], 10) < bestNum) { bestNum = parseInt(m[1], 10); sheetKey = n; }
    });
    if (!sheetKey) return Promise.reject(new Error('xlsx 里没有找到工作表'));
    return entryText(entries[sharedKey]).then(function (sharedXml) {
      var shared = parseSharedStrings(sharedXml);
      return entryText(entries[sheetKey]).then(function (sheetXml) {
        return rowsToItems(parseSheet(sheetXml, shared));
      });
    });
  }

  function parseFile(file) {
    var name = String(file && file.name || '').toLowerCase();
    if (/\.xlsx$/.test(name)) {
      if (typeof file.arrayBuffer !== 'function') {
        return Promise.reject(new Error('当前浏览器不支持读取 xlsx，请把表格另存为 CSV 再导入'));
      }
      return file.arrayBuffer().then(parseXlsx);
    }
    if (/\.xls$/.test(name)) {
      return Promise.reject(new Error('不支持旧版 .xls，请在 Excel/WPS 里另存为 .xlsx 或 .csv 再导入'));
    }
    var p = (typeof file.text === 'function') ? file.text() : new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onload = function () { resolve(String(fr.result || '')); };
      fr.onerror = function () { reject(fr.error || new Error('读取失败')); };
      fr.readAsText(file, 'utf-8');
    });
    return p.then(function (text) {
      text = String(text || '').replace(/^\uFEFF/, '');
      if (/\.json$/.test(name)) return parseJson(text);
      if (/\.csv$/.test(name)) return rowsToItems(parseCSV(text, ','));
      if (/\.tsv$/.test(name)) return rowsToItems(parseCSV(text, '\t'));
      if (/\.txt$/.test(name)) {
        if (text.indexOf('\t') !== -1) {
          var tabItems = rowsToItems(parseCSV(text, '\t'));
          if (tabItems.length) return tabItems;
        }
        return parseTxt(text);
      }
      // 未知扩展名：猜一下
      if (/^\s*[\[{]/.test(text)) {
        try { return parseJson(text); } catch (e) {}
      }
      if (text.indexOf('\t') !== -1) {
        var t2 = rowsToItems(parseCSV(text, '\t'));
        if (t2.length) return t2;
      }
      return parseTxt(text);
    });
  }

  // ------------------------------------------------------------------ 导入 / 清空

  function importItems(items) {
    var list = Array.isArray(items) ? items : [];
    var seen = {};
    var fresh = [];
    for (var i = 0; i < list.length; i++) {
      var it = list[i];
      if (!it) continue;
      var q = it.q == null ? '' : String(it.q).trim();
      var a = it.a == null ? '' : String(it.a).trim();
      if (!q || !a) continue;
      var nq = norm(q);
      if (!nq || seen[nq]) continue;
      seen[nq] = 1;
      fresh.push({ q: q, a: a });
    }
    // 合并进已有题库：原有题目保留，新导入的同名题覆盖旧答案
    return loadFromStore().then(function () {
      var merged = new Map();
      var order = [];
      state.entries.forEach(function (e) {
        if (!merged.has(e.nq)) { merged.set(e.nq, { q: e.q, a: e.a }); order.push(e.nq); }
      });
      for (var k = 0; k < fresh.length; k++) {
        var key = norm(fresh[k].q);
        if (!merged.has(key)) order.push(key);
        merged.set(key, fresh[k]);
      }
      var all = [];
      for (var j = 0; j < order.length; j++) {
        var v = merged.get(order[j]);
        if (v) all.push(v);
      }
      return saveItems(all).then(function (r) {
        return { count: state.count, added: fresh.length, saved: r.saved, error: r.error || '' };
      });
    });
  }

  function importFile(file) {
    return parseFile(file).then(function (items) {
      if (!items || !items.length) {
        throw new Error('没有解析出题目：请确认第 1 列是题目、第 2 列是答案（或题目一行、答案一行）');
      }
      return importItems(items);
    });
  }

  function clearBank() {
    return saveItems([]);
  }

  // ------------------------------------------------------------------ 界面

  var els = {};

  function setMsg(text, color) {
    if (!els.msg) return;
    els.msg.textContent = text || '';
    els.msg.style.color = color || '#909399';
  }

  function updateUi() {
    if (!els.status) return;
    if (state.count > 0) {
      var b = state.builtinCount || 0;
      var u = state.count - b;
      var detail = b > 0 ? ('（内置 ' + b + ' 题' + (u > 0 ? ' + 自己导入 ' + u + ' 题' : '') + '；') : '（';
      els.status.textContent = '题库已就绪：共 ' + state.count + ' 题' + detail + '命中题库直接作答，未命中自动问 AI）';
    } else {
      els.status.textContent = '还没有导入题库。点下面「导入题库文件」选择自己的题库文件。';
    }
    els.status.style.color = state.count > 0 ? '#67c23a' : '#909399';
    if (els.enabled) els.enabled.checked = isEnabled();
  }

  function buildUi() {
    if (document.getElementById('xxt-bank-chip')) return;
    try {
      var chip = document.createElement('div');
      chip.id = 'xxt-bank-chip';
      chip.textContent = '题库';
      chip.title = '学习通AI助手 · 题库（点击打开/收起）';
      chip.style.cssText = 'position:fixed;left:12px;bottom:96px;z-index:2147483600;width:46px;height:46px;border-radius:50%;background:rgba(103,194,58,.92);color:#fff;font:700 14px/46px -apple-system,"Microsoft YaHei",sans-serif;text-align:center;cursor:pointer;box-shadow:0 4px 14px rgba(0,0,0,.28);user-select:none;-webkit-user-select:none;';
      (document.body || document.documentElement).appendChild(chip);

      var panel = document.createElement('div');
      panel.id = 'xxt-bank-panel';
      panel.style.cssText = 'position:fixed;left:12px;bottom:150px;z-index:2147483600;width:340px;max-width:92vw;background:#fff;border-radius:12px;box-shadow:0 8px 30px rgba(0,0,0,.28);font:13px/1.55 -apple-system,"Microsoft YaHei",sans-serif;color:#303133;display:none;overflow:hidden;';
      panel.innerHTML = ''
        + '<div style="display:flex;justify-content:space-between;align-items:center;padding:10px 14px;background:#67c23a;color:#fff;font-weight:700;font-size:14px">'
        +   '<span>题库（电脑版）</span><span id="xxt-bank-close" style="cursor:pointer;padding:0 6px;font-size:16px;line-height:1">×</span>'
        + '</div>'
        + '<div style="padding:12px 14px">'
        +   '<div id="xxt-bank-status" style="margin-bottom:10px;font-size:12.5px">加载中…</div>'
        +   '<label style="display:block;margin-bottom:10px;cursor:pointer"><input type="checkbox" id="xxt-bank-enabled" checked style="vertical-align:-2px;margin-right:4px"> 题库优先（命中直接答，未命中再问 AI）</label>'
        +   '<div style="display:flex;gap:8px;flex-wrap:wrap">'
        +     '<button id="xxt-bank-import" style="padding:6px 12px;border:0;border-radius:6px;background:#409eff;color:#fff;cursor:pointer;font-size:13px">导入题库文件</button>'
        +     '<button id="xxt-bank-clear" style="padding:6px 12px;border:0;border-radius:6px;background:#f56c6c;color:#fff;cursor:pointer;font-size:13px">清空题库</button>'
        +     '<input id="xxt-bank-file" type="file" accept=".json,.csv,.tsv,.txt,.xlsx" style="display:none">'
        +   '</div>'
        +   '<div id="xxt-bank-msg" style="margin-top:10px;font-size:12px;word-break:break-all"></div>'
        +   '<div style="margin-top:10px;color:#909399;font-size:12px;border-top:1px dashed #e4e7ed;padding-top:8px">'
        +     '支持 <b>.xlsx / .csv / .tsv / .txt / .json</b>。默认「第 1 列 = 题目，第 2 列 = 答案」，表头（题目/答案）会自动跳过；可多次导入，自动合并去重。'
        +     '<br>选择题答案写 A / AB / A,B；判断题写 对 / 错 / √ / ×；填空题多空用 # 分隔。'
        +     '<br>内置题库随脚本加载；自己导入的题库只存在浏览器里，不上传任何服务器。'
        +   '</div>'
        + '</div>';
      (document.body || document.documentElement).appendChild(panel);

      els.chip = chip;
      els.panel = panel;
      els.status = panel.querySelector('#xxt-bank-status');
      els.enabled = panel.querySelector('#xxt-bank-enabled');
      els.msg = panel.querySelector('#xxt-bank-msg');
      els.file = panel.querySelector('#xxt-bank-file');

      chip.addEventListener('click', function () {
        var show = panel.style.display !== 'block';
        panel.style.display = show ? 'block' : 'none';
        if (show) {
          setMsg('');
          loadFromStore().then(updateUi, updateUi);
          updateUi();
        }
      });
      panel.querySelector('#xxt-bank-close').addEventListener('click', function () {
        panel.style.display = 'none';
      });
      els.enabled.addEventListener('change', function () {
        setEnabled(els.enabled.checked);
        setMsg(els.enabled.checked ? '已开启题库优先' : '已关闭：全部题目都会问 AI', '#909399');
      });
      panel.querySelector('#xxt-bank-import').addEventListener('click', function () {
        try { els.file.value = ''; } catch (e) {}
        els.file.click();
      });
      els.file.addEventListener('change', function () {
        var f = els.file.files && els.file.files[0];
        if (!f) return;
        setMsg('正在解析「' + f.name + '」…', '#409eff');
        importFile(f).then(function (r) {
          setMsg('已导入：' + f.name + ' → 题库共 ' + state.count + ' 题' + (r.saved ? '' : '（' + (r.error || '未持久化') + '）'), '#67c23a');
        }, function (err) {
          setMsg('导入失败：' + (err && err.message ? err.message : err), '#f56c6c');
        });
      });
      panel.querySelector('#xxt-bank-clear').addEventListener('click', function () {
        if (!window.confirm('确定清空自己导入的题库吗？（内置题库会保留，不影响你电脑上的原文件）')) return;
        clearBank().then(function () {
          setMsg(state.builtinCount ? ('已清空自己导入的题库，内置 ' + state.builtinCount + ' 题仍保留') : '题库已清空', '#67c23a');
        });
      });

      updateUi();
    } catch (e) {
      try { console.warn('[题库] 界面创建失败：', e); } catch (e2) {}
    }
  }

  // ------------------------------------------------------------------ 暴露接口

  window.__XXT_BANK__ = {
    _ready: true,
    lookup: lookup,
    isEnabled: isEnabled,
    setEnabled: setEnabled,
    importFile: importFile,
    importItems: importItems,
    clear: clearBank,
    getCount: function () { return state.count; },
    _norm: norm,
    _convert: convert,
    _dice: dice,
    _parseFile: parseFile,
    _loadFromStore: function () { state.loaded = false; state.loading = null; return loadFromStore(); }
  };

  // 启动：建界面 + 预加载题库
  state.enabled = isEnabled();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { buildUi(); });
  } else {
    buildUi();
  }
  setTimeout(function () { loadFromStore(); }, 0);
})();