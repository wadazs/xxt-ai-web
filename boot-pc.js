/*
 * 学习通AI助手 · 电脑版（书签版）加载入口
 * 书签（bookmarklet）只是往页面里插入这个 script；它会按顺序加载库、GM 兼容层、题库、主脚本。
 * 不需要篡改猴，不需要安装任何软件。
 */
(function () {
  if (window.__XXT_PC_BOOTED__) {
    try { if (typeof window.__XXT_PC_BOOT__ === 'function') window.__XXT_PC_BOOT__(); } catch (e) {}
    return;
  }
  window.__XXT_PC_BOOTED__ = true;

  var ALLOWED = [
    '/work/doHomeWorkNew',
    '/mooc-ans/work/doHomeWorkNew',
    '/mooc2-ans/work/doHomeWorkNew',
    '/mycourse/studentstudy',
    '/mooc-ans/mycourse/studentstudy',
    '/mooc2-ans/mycourse/studentstudy',
    '/mooc2-ans/mycourse/stu',
    '/mooc-ans/mycourse/stu',
    '/mycourse/stu',
    '/work/selectWorkQuestionYiPiYue',
    '/knowledge/cards',
    '/mooc2/work/dowork',
    '/mooc-ans/mooc2/work/dowork',
    '/mooc2-ans/mooc2/work/dowork',
    '/exam-ans/exam/test/reVersionTestStartNew',
    '/exam-ans/mooc2/exam/preview',
    '/mooc-ans/mooc2/exam/preview',
    '/mooc2/exam/preview'
  ];
  var HOST_RE = /(^|\.)(chaoxing\.com|nbdlib\.cn|hnsyu\.net|gdhkmooc\.com)$/i;

  // 计算静态站根地址（静态资源所在目录）
  function detectBase() {
    try {
      if (window.__XXT_PC_BASE__) return window.__XXT_PC_BASE__;
      var cs = document.currentScript;
      if (cs && cs.src) return cs.src.replace(/[?#].*$/, '').replace(/[^/]*$/, '');
      var list = document.querySelectorAll('script[src*="boot-pc.js"]');
      if (list.length) return list[list.length - 1].src.replace(/[?#].*$/, '').replace(/[^/]*$/, '');
    } catch (e) {}
    return '';
  }

  var BASE = detectBase();
  window.__XXT_PC_BASE__ = BASE;

  var FILES = [
    'lib/01-vue.js',
    'lib/02-vue-demi.js',
    'lib/03-element-plus-icons.js',
    'lib/04-pinia.js',
    'lib/05-element-plus.js',
    'lib/06-md5.js',
    'lib/07-jquery.js',
    'gm-shim-pc.js',
    'element-plus.res.js',
    'bank-pc.js',
    'userscript.js'
  ];

  var loader = window.__XXT_LOADER__ = { loading: false, loaded: false, fails: 0, base: BASE };

  function toast(msg) {
    try {
      var d = document.createElement('div');
      d.textContent = msg;
      d.style.cssText = 'position:fixed;left:50%;bottom:84px;transform:translateX(-50%);z-index:2147483647;background:rgba(0,0,0,.84);color:#fff;padding:10px 16px;border-radius:8px;font:14px/1.45 -apple-system,"Microsoft YaHei",sans-serif;max-width:82vw;text-align:center;box-shadow:0 4px 20px rgba(0,0,0,.3);';
      (document.body || document.documentElement).appendChild(d);
      setTimeout(function () { try { d.parentNode && d.parentNode.removeChild(d); } catch (e) {} }, 6500);
    } catch (e) {}
  }

  function allowed() {
    if (!HOST_RE.test(location.hostname)) return false;
    var p = location.pathname || '';
    for (var i = 0; i < ALLOWED.length; i++) {
      if (p.indexOf(ALLOWED[i]) !== -1) return true;
    }
    return false;
  }

  // 静态资源版本号：站点内容更新时改这里，用户浏览器就会取到新文件；平时走 CDN 缓存，加载又快又稳
  var VER = '20261230a';

  function loadScript(src, retried) {
    return new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = src;
      s.async = false;
      s.onload = function () { resolve(src); };
      s.onerror = function () {
        try { s.parentNode && s.parentNode.removeChild(s); } catch (e) {}
        if (!retried) {
          // 偶发失败（CDN 抖动、503、网络瞬断）自动重试一次，重试时绕过缓存
          setTimeout(function () {
            loadScript(src + (src.indexOf('?') === -1 ? '?' : '&') + 'r=' + Date.now(), true).then(resolve, reject);
          }, 600);
          return;
        }
        reject(new Error('加载失败: ' + src));
      };
      (document.head || document.documentElement).appendChild(s);
    });
  }

  function boot() {
    if (loader.loaded || loader.loading) return Promise.resolve(loader.loaded);
    if (!allowed()) {
      toast('当前页面不是脚本支持的页面：请打开学习通「课程 → 章节 / 作业 / 考试」页，再点一次书签');
      try { console.warn('[XXT-PC] 当前页面不在支持范围：' + location.pathname); } catch (e) {}
      return Promise.resolve(false);
    }
    if (!BASE) {
      toast('没有识别到静态资源地址，请刷新页面后再点一次书签');
      return Promise.resolve(false);
    }
    loader.loading = true;
    var chain = Promise.resolve();
    var failed = null;
    FILES.forEach(function (f) {
      chain = chain.then(function () {
        return loadScript(BASE + f + '?v=' + VER).catch(function (err) {
          failed = failed || err;
          loader.fails++;
        });
      });
    });
    return chain.then(function () {
      loader.loading = false;
      if (failed) {
        try { console.warn('[XXT-PC] 部分文件加载失败：', failed); } catch (e) {}
        toast('脚本文件加载失败，请刷新页面重试，或检查静态站地址是否可以正常打开');
        return false;
      }
      loader.loaded = true;
      try { console.log('[XXT-PC] 学习通AI助手（电脑版）已加载：' + BASE); } catch (e) {}
      return true;
    });
  }

  window.__XXT_PC_BOOT__ = boot;

  // 同步执行：识别 BASE 后立刻开始加载（currentScript 只在同步阶段有效）
  if (!allowed()) {
    toast('当前页面不是脚本支持的页面：请打开学习通「课程 → 章节 / 作业 / 考试」页，再点一次书签');
  } else {
    boot();
  }
})();