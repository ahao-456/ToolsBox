/* =========================================================
 * 工具：JWT 解析
 * ---------------------------------------------------------
 * - 解析 JWT 的 Header / Payload / Signature 三段
 * - Header 与 Payload 以格式化 JSON 展示，支持一键复制
 * - 识别 iss / sub / aud / exp / nbf / iat / jti 标准声明
 * - 依据 exp / nbf 判断令牌是否在有效期内（不校验签名）
 * 结构说明见 js/tools/timestamp.js 文件头注释。
 * ========================================================= */
(function () {
  'use strict';

  /* 工具图标（内联 SVG，随本文件加载，不依赖公共注册表） */
  var ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="7.5" cy="15.5" r="5.5"/><path d="M21 2l-9.6 9.6"/><path d="M15.5 7.5l3 3L22 7l-3-3"/></svg>';

  /* 标准声明（RFC 7519）及中文名 */
  var CLAIMS = [
    { key: 'iss', label: '签发者' },
    { key: 'sub', label: '主题' },
    { key: 'aud', label: '受众' },
    { key: 'exp', label: '过期时间' },
    { key: 'nbf', label: '生效时间' },
    { key: 'iat', label: '签发时间' },
    { key: 'jti', label: 'JWT ID' }
  ];

  var pad = function (n) { return String(n).padStart(2, '0'); };

  function fmtLocal(d) {
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
      ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }

  function relTime(d) {
    var diff = (Date.now() - d.getTime()) / 1000;
    var a = Math.abs(diff);
    var suf = diff >= 0 ? '前' : '后';
    if (a < 10) return '刚刚';
    if (a < 60) return Math.floor(a) + ' 秒' + suf;
    if (a < 3600) return Math.floor(a / 60) + ' 分钟' + suf;
    if (a < 86400) return Math.floor(a / 3600) + ' 小时' + suf;
    if (a < 2592000) return Math.floor(a / 86400) + ' 天' + suf;
    return '约 ' + Math.floor(a / 2592000) + ' 个月' + suf;
  }

  /** 剩余时长（人性化） */
  function fmtRemain(ms) {
    var s = Math.max(0, Math.floor(ms / 1000));
    var d = Math.floor(s / 86400);
    var h = Math.floor((s % 86400) / 3600);
    var m = Math.floor((s % 3600) / 60);
    var sec = s % 60;
    var out = '';
    if (d) out += d + ' 天 ';
    if (h) out += h + ' 小时 ';
    if (m) out += m + ' 分钟 ';
    if (!d && !h) out += sec + ' 秒';
    return out.trim();
  }

  /* ---------- 核心：UTF-8 与 Base64URL 互转 ---------- */

  function utf8ToBytes(str) {
    var out = [];
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      if (c < 0x80) {
        out.push(c);
      } else if (c < 0x800) {
        out.push(0xC0 | (c >> 6), 0x80 | (c & 63));
      } else if (c >= 0xD800 && c <= 0xDBFF) {
        var c2 = str.charCodeAt(++i);
        var cp = 0x10000 + ((c - 0xD800) << 10) + (c2 - 0xDC00);
        out.push(0xF0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
      } else {
        out.push(0xE0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      }
    }
    return out;
  }

  function bytesToUtf8(bytes) {
    var out = '', i = 0;
    while (i < bytes.length) {
      var b = bytes[i++];
      var cp;
      if (b < 0x80) {
        cp = b;
      } else if (b < 0xE0) {
        cp = ((b & 31) << 6) | (bytes[i++] & 63);
      } else if (b < 0xF0) {
        cp = ((b & 15) << 12) | ((bytes[i++] & 63) << 6) | (bytes[i++] & 63);
      } else {
        cp = ((b & 7) << 18) | ((bytes[i++] & 63) << 12) | ((bytes[i++] & 63) << 6) | (bytes[i++] & 63);
        cp -= 0x10000;
        out += String.fromCharCode(0xD800 + (cp >> 10), 0xDC00 + (cp & 1023));
        continue;
      }
      out += String.fromCharCode(cp);
    }
    return out;
  }

  function b64urlDecode(seg) {
    var s = String(seg).replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(s)) throw new Error('包含非法的 Base64URL 字符');
    var bin = atob(s);
    var bytes = new Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytesToUtf8(bytes);
  }

  function b64urlEncode(text) {
    var bytes = utf8ToBytes(text), bin = '';
    for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  /** 解析 JWT 文本 → { header, payload, signature } */
  function parseJwt(raw) {
    var token = String(raw).trim().replace(/^Bearer\s+/i, '').replace(/\s+/g, '');
    if (!token) throw new Error('请输入 JWT');
    var parts = token.split('.');
    if (parts.length !== 3) {
      throw new Error('JWT 应由 3 段组成（header.payload.signature），当前为 ' + parts.length + ' 段');
    }
    if (!parts[0] || !parts[1]) throw new Error('Header 或 Payload 片段为空');
    var header, payload;
    try {
      header = JSON.parse(b64urlDecode(parts[0]));
    } catch (e) {
      throw new Error('Header 解码失败：' + e.message);
    }
    try {
      payload = JSON.parse(b64urlDecode(parts[1]));
    } catch (e) {
      throw new Error('Payload 解码失败：' + e.message);
    }
    return { header: header, payload: payload, signature: parts[2] };
  }

  /** 生成示例令牌（含当前时间，保证演示时未过期） */
  function makeSample() {
    var now = Math.floor(Date.now() / 1000);
    var header = { alg: 'HS256', typ: 'JWT' };
    var payload = { sub: '1234567890', name: '张三', role: 'admin', iat: now, exp: now + 3600 };
    return b64urlEncode(JSON.stringify(header)) + '.' +
      b64urlEncode(JSON.stringify(payload)) + '.' +
      'SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
  }

  ToolBox.register({
    id: 'jwt',
    name: 'JWT 解析',
    category: '编码 / 哈希',
    icon: ICON,
    description: '解析 JWT 的 Header / Payload / 签名，查看标准声明与有效期状态',

    render: function (root) {
      var iconCopy = ToolBox.ui.icon('copy');
      var esc = ToolBox.ui.escape;

      var copyBtn = function (target, label) {
        return '<button class="btn-icon" type="button" data-copy="' + target + '" title="复制' + label + '" aria-label="复制' + label + '">' + iconCopy + '</button>';
      };

      root.innerHTML =
        '<section class="card">' +
          '<div class="card-head"><h2 class="card-title">JWT Token</h2>' +
            '<span class="card-head-actions">' +
              '<button class="btn btn-ghost" id="jwt-sample" type="button">填入示例</button>' +
            '</span>' +
          '</div>' +
          '<textarea id="jwt-input" class="textarea" rows="5" spellcheck="false"' +
            ' placeholder="粘贴 JWT，如 eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.…；支持 Bearer 前缀"></textarea>' +
          '<div class="field-meta">' +
            '<span id="jwt-status">粘贴后自动解析</span>' +
            '<span class="json-btns">' +
              '<button class="btn" id="jwt-parse" type="button">解析 →</button>' +
              '<button class="btn btn-ghost" id="jwt-clear" type="button">清空</button>' +
            '</span>' +
          '</div>' +
        '</section>' +

        '<section class="card" id="jwt-result" hidden>' +
          '<div class="card-head"><h2 class="card-title">Header</h2>' +
            '<span class="card-head-actions">' + copyBtn('#jwt-header', ' Header') + '</span></div>' +
          '<textarea id="jwt-header" class="textarea" rows="6" readonly spellcheck="false"></textarea>' +
        '</section>' +

        '<section class="card" id="jwt-payload-card" hidden>' +
          '<div class="card-head"><h2 class="card-title">Payload</h2>' +
            '<span class="card-head-actions">' + copyBtn('#jwt-payload', ' Payload') + '</span></div>' +
          '<textarea id="jwt-payload" class="textarea" rows="10" readonly spellcheck="false"></textarea>' +
        '</section>' +

        '<section class="card" id="jwt-claims-card" hidden>' +
          '<div class="card-head"><h2 class="card-title">标准声明</h2></div>' +
          '<div class="results" id="jwt-claims"></div>' +
          '<div class="hint" id="jwt-claim-hint"></div>' +
        '</section>' +

        '<section class="card" id="jwt-signature-card" hidden>' +
          '<div class="card-head"><h2 class="card-title">Signature</h2>' +
            '<span class="card-head-actions">' + copyBtn('#jwt-signature', '签名') + '</span></div>' +
          '<textarea id="jwt-signature" class="textarea" rows="3" readonly spellcheck="false"></textarea>' +
          '<div class="hint">仅展示签名原始片段，本工具不校验签名有效性</div>' +
        '</section>';

      var $ = function (sel) { return root.querySelector(sel); };
      var input = $('#jwt-input'), status = $('#jwt-status');
      var result = $('#jwt-result'), payloadCard = $('#jwt-payload-card');
      var claimsCard = $('#jwt-claims-card'), signatureCard = $('#jwt-signature-card');
      var headerOut = $('#jwt-header'), payloadOut = $('#jwt-payload');
      var signatureOut = $('#jwt-signature'), claimsEl = $('#jwt-claims');
      var claimHint = $('#jwt-claim-hint');

      function setStatus(text, isError) {
        status.textContent = text;
        status.style.color = isError ? 'var(--danger)' : '';
      }

      function reset() {
        result.hidden = true;
        payloadCard.hidden = true;
        claimsCard.hidden = true;
        signatureCard.hidden = true;
        headerOut.value = '';
        payloadOut.value = '';
        signatureOut.value = '';
        claimsEl.innerHTML = '';
        claimHint.textContent = '';
        claimHint.className = 'hint';
      }

      function fmtClaim(key, raw) {
        if (key === 'exp' || key === 'nbf' || key === 'iat') {
          if (typeof raw === 'number' && isFinite(raw)) {
            var d = new Date(raw * 1000);
            if (!isNaN(d.getTime())) return fmtLocal(d) + '（' + relTime(d) + '）';
          }
          return String(raw);
        }
        if (raw && typeof raw === 'object') return JSON.stringify(raw);
        return String(raw);
      }

      function renderClaims(payload) {
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
          claimsEl.innerHTML = '';
          claimHint.className = 'hint';
          claimHint.textContent = 'Payload 不是 JSON 对象，未提取标准声明';
          return;
        }
        var rows = [];
        CLAIMS.forEach(function (c, i) {
          if (!Object.prototype.hasOwnProperty.call(payload, c.key)) return;
          var id = 'jwt-claim-' + i;
          rows.push('<div class="result-row">' +
            '<span class="result-label">' + c.label + ' ' + c.key + '</span>' +
            '<span class="result-value" id="' + id + '">' + esc(fmtClaim(c.key, payload[c.key])) + '</span>' +
            copyBtn('#' + id, c.label) +
            '</div>');
        });
        claimsEl.innerHTML = rows.join('');

        var now = Date.now();
        var msgs = [];
        var isError = false;
        if (typeof payload.exp === 'number' && isFinite(payload.exp)) {
          var expMs = payload.exp * 1000;
          if (expMs <= now) {
            msgs.push('令牌已过期：' + fmtLocal(new Date(expMs)) + '（' + relTime(new Date(expMs)) + '）');
            isError = true;
          } else {
            msgs.push('令牌有效：' + fmtLocal(new Date(expMs)) + ' 过期（剩余 ' + fmtRemain(expMs - now) + '）');
          }
        }
        if (typeof payload.nbf === 'number' && isFinite(payload.nbf) && payload.nbf * 1000 > now) {
          msgs.push('令牌尚未生效：' + fmtLocal(new Date(payload.nbf * 1000)) + '（' + relTime(new Date(payload.nbf * 1000)) + '）');
          isError = true;
        }
        claimHint.className = isError ? 'hint error' : 'hint';
        claimHint.textContent = msgs.length ? msgs.join(' · ') : '未包含 exp / nbf，无法判断有效期';
      }

      function parse() {
        var raw = input.value.trim();
        if (!raw) {
          reset();
          setStatus('粘贴后自动解析', false);
          return;
        }
        var data;
        try {
          data = parseJwt(raw);
        } catch (e) {
          reset();
          setStatus(e.message, true);
          return;
        }
        var alg = data.header && data.header.alg ? String(data.header.alg) : '未知';
        var typ = data.header && data.header.typ ? String(data.header.typ) : 'JWT';
        setStatus('已解析 · 算法 ' + alg + ' · 类型 ' + typ, false);

        headerOut.value = JSON.stringify(data.header, null, 2);
        payloadOut.value = JSON.stringify(data.payload, null, 2);
        signatureOut.value = data.signature || '（无签名片段）';
        renderClaims(data.payload);

        result.hidden = false;
        payloadCard.hidden = false;
        claimsCard.hidden = false;
        signatureCard.hidden = false;
      }

      input.addEventListener('input', parse);
      $('#jwt-parse').addEventListener('click', parse);
      $('#jwt-sample').addEventListener('click', function () {
        input.value = makeSample();
        parse();
      });
      $('#jwt-clear').addEventListener('click', function () {
        input.value = '';
        parse();
        input.focus();
      });
    }
  });
})();
