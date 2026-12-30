/*
 * 学习通AI助手 · 电脑版（书签版）GM 兼容层
 * 作用：在没有篡改猴（Tampermonkey）的普通浏览器页面里，提供脚本所需的 GM_* 能力。
 *  - 配置存储：localStorage（前缀 xxt_ai_pc:），首次使用自动内置阿里云百炼 qwen-plus
 *  - 请求：浏览器 fetch（跨域直连，仅支持允许 CORS 的接口，百炼 DashScope 已确认支持）
 */
(function () {
  if (window.__XXT_GM__ && window.__XXT_GM__._ready) return;

  var PREFIX = 'xxt_ai_pc:';

  // 内置默认配置：阿里云百炼（DashScope OpenAI 兼容模式）
  var DEFAULT_API_KEY = 'sk-ws-H.XXXEYHE.Hnz0.MEYCIQD0yEJaQgw8LouKOOgrsghYKeIGUVW6dTMcRrF2DfffNwIhAOAdB4iWeYrymIpiVWpn4WEPDPKSuTEfVMEewdHGkhX0';
  var DEFAULT_API_URL = 'https://dashscope.aliyuncs.com/compatible-mode/v1';
  var DEFAULT_MODEL = 'qwen-plus';

  function makeDefaultConfig() {
    return {
      debugger: false,
      autoAnswer: true,
      autoVideo: true,
      autoJump: true,
      autoSubmit: true,
      usePageContext: true,
      contextMaxChars: 6000,
      thtoken: DEFAULT_API_KEY,
      aiApiUrl: DEFAULT_API_URL,
      aiModel: DEFAULT_MODEL,
      maxTokens: 4096,
      interval: 5,
      answerInterval: 5,
      autoExam: true,
      thinkingMode: 'auto',
      thinkingLevel: 'auto'
    };
  }

  function lsGet(key) {
    try {
      var raw = localStorage.getItem(PREFIX + key);
      if (raw === null) return undefined;
      return JSON.parse(raw);
    } catch (e) {
      return undefined;
    }
  }

  function lsSet(key, val) {
    try {
      localStorage.setItem(PREFIX + key, JSON.stringify(val));
      return true;
    } catch (e) {
      try {
        console.warn('[XXT-PC] 本地配置写入失败（可能存储空间不足）: ' + e);
      } catch (e2) {}
      return false;
    }
  }

  var GM = {
    _ready: true,

    getValue: function (key, def) {
      var k = String(key);
      var v = lsGet(k);
      if (k === 'config') {
        // 本地存的配置整块覆盖默认值会让「API Key / 地址 / 模型名」变空（老配置、只存了部分字段都会这样）。
        // 这里改成「默认值打底 + 本地值覆盖」，缺哪个字段就补默认的（内置百炼 qwen-plus 不会丢）。
        var base = makeDefaultConfig();
        if (v && typeof v === 'object') {
          for (var p in v) {
            if (Object.prototype.hasOwnProperty.call(v, p)) base[p] = v[p];
          }
        }
        return base;
      }
      if (v !== undefined) return v;
      return def;
    },

    setValue: function (key, val) {
      return lsSet(String(key), val);
    },

    addStyle: function (css) {
      try {
        var style = document.createElement('style');
        style.textContent = String(css || '');
        (document.head || document.documentElement).appendChild(style);
      } catch (e) {}
    },

    getResourceText: function (name) {
      try {
        var res = window.__XXT_RES__ || {};
        var v = res[String(name)];
        return v == null ? '' : String(v);
      } catch (e) {
        return '';
      }
    },

    // 与 GM_xmlhttpRequest 相同语义的最小实现：回调 {status, statusText, responseText, finalUrl}
    xmlhttpRequest: function (details) {
      details = details || {};
      var url = String(details.url || '');
      var method = String(details.method || 'GET').toUpperCase();
      var timeout = parseInt(details.timeout, 10) || 60000;
      var timedOut = false;
      var done = false;
      var ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;

      var timer = setTimeout(function () {
        if (done) return;
        timedOut = true;
        try { if (ctrl) ctrl.abort(); } catch (e) {}
        done = true;
        if (typeof details.ontimeout === 'function') {
          try { details.ontimeout({}); } catch (e) {}
        }
      }, timeout);

      var headers = {};
      try {
        if (details.headers) {
          for (var k in details.headers) {
            if (Object.prototype.hasOwnProperty.call(details.headers, k)) headers[k] = details.headers[k];
          }
        }
      } catch (e) {}

      var opts = {
        method: method,
        headers: headers,
        credentials: 'omit',
        redirect: 'follow'
      };
      if (ctrl) opts.signal = ctrl.signal;
      if (details.data !== undefined && details.data !== null && method !== 'GET' && method !== 'HEAD') {
        opts.body = String(details.data);
      }

      fetch(url, opts).then(function (res) {
        return res.text().then(function (text) {
          if (done) return;
          done = true;
          clearTimeout(timer);
          if (typeof details.onload === 'function') {
            try {
              details.onload({
                status: res.status,
                statusText: res.statusText || '',
                responseText: text,
                finalUrl: res.url || url,
                responseHeaders: ''
              });
            } catch (e) {
              try { console.warn('[XXT-PC] onload 回调异常:', e); } catch (e2) {}
            }
          }
        });
      }).catch(function (err) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (typeof details.onerror === 'function') {
          try {
            details.onerror({ error: String(err), message: timedOut ? 'timeout' : String(err) });
          } catch (e) {}
        }
      });
    }
  };

  window.__XXT_GM__ = GM;

  // ------------------------------------------------------------------
  // 去重：原脚本里有 2 个 Vue 应用各自渲染一个 id="csbutton" 的悬浮按钮，
  // 位置完全重叠（一个能点、一个是死的）。这里把靠前的重复项隐藏，
  // 只留最后一个（能打开面板的那个），避免出现「点不动」或视觉重影。
  // ------------------------------------------------------------------
  (function dedupeAiButton() {
    function fix() {
      try {
        var list = document.querySelectorAll('#csbutton');
        for (var i = 0; i < list.length - 1; i++) {
          var el = list[i];
          if (!el || el.__xxtHidden) continue;
          el.__xxtHidden = true;
          el.style.setProperty('display', 'none', 'important');
          el.setAttribute('aria-hidden', 'true');
          el.removeAttribute('id'); // 避免同 id 命中让 getElementById 抓到死按钮
        }
      } catch (e) {}
    }
    try {
      var mo = new MutationObserver(function () { fix(); });
      mo.observe(document.documentElement, { childList: true, subtree: true });
      setTimeout(fix, 800);
      setTimeout(fix, 3000);
    } catch (e) {
      setTimeout(fix, 1500);
    }
  })();
})();