/* ============================================================
   221B 피클 합동 비서실 — app
   - 화면은 연결 없이도 즉시 동작합니다(localStorage + BroadcastChannel).
   - 방 코드를 쓰면 ntfy.sh 공개 릴레이로 다른 피클과 실시간 공유합니다(가입 없음).
   ============================================================ */
(function () {
  'use strict';

  /* ---------------- constants ---------------- */
  const RELAY = 'https://ntfy.sh/';
  const TOPIC_PREFIX = 'pickle221b-';
  const LS = {
    profile: 'po.profile.v1',
    room: 'po.room.v1',
    conn: 'po.conn.v1',
    state: (r) => 'po.state.v1.' + r
  };
  const INITIALS = ['ㄱ', 'ㄴ', 'ㄷ', 'ㄹ', 'ㅁ', 'ㅂ', 'ㅅ', 'ㅇ', 'ㅈ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ'];
  const COLORS = [
    { id: 'lilac', name: '라일락', hex: '#b9a2e0' },
    { id: 'mint', name: '민트', hex: '#8fd0b4' },
    { id: 'coral', name: '코랄', hex: '#e89880' },
    { id: 'sky', name: '하늘', hex: '#8fc0e0' },
    { id: 'butter', name: '버터', hex: '#e8cf8a' },
    { id: 'sage', name: '세이지', hex: '#a8bf8f' },
    { id: 'rose', name: '로즈', hex: '#dfa0b8' },
    { id: 'sand', name: '샌드', hex: '#d8bfa0' }
  ];
  const STATUSES = [
    { id: 'investigating', label: '조사 중', icon: '🔍' },
    { id: 'meeting', label: '회의 중', icon: '🗂️' },
    { id: 'tea', label: '티타임', icon: '☕' },
    { id: 'idle', label: '대기 중', icon: '🕰️' }
  ];
  const CASE_STATES = [
    { id: 'open', label: '접수' },
    { id: 'doing', label: '조사 중' },
    { id: 'done', label: '해결' }
  ];

  /* ---------------- tiny helpers ---------------- */
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.prototype.slice.call(r.querySelectorAll(s));
  const now = () => Date.now();
  const uid = () => Math.random().toString(36).slice(2, 8) + now().toString(36).slice(-4);
  const pad2 = (n) => String(n).padStart(2, '0');
  const timeLabel = (ts) => { const d = new Date(ts); return pad2(d.getHours()) + ':' + pad2(d.getMinutes()); };
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const colorOf = (id) => (COLORS.find((c) => c.id === id) || COLORS[0]);
  const statusOf = (id) => (STATUSES.find((s) => s.id === id) || STATUSES[3]);
  const AWAY_MS = 90000;   // 이 시간 넘게 신호가 없으면 '자리 비움'으로 보여 줍니다(자리는 그대로 유지).
  const isAway = (c) => !!c && c.id !== meId && c.seen && now() - c.seen > AWAY_MS;
  function seenLabel(ts) {
    if (!ts) return '접속 기록 없음';
    const d = now() - ts;
    if (d < AWAY_MS) return '지금 접속 중';
    const m = Math.floor(d / 60000);
    if (m < 60) return m + '분 전 마지막 신호';
    const h = Math.floor(m / 60);
    if (h < 24) return h + '시간 전 마지막 신호';
    return Math.floor(h / 24) + '일 전 마지막 신호';
  }

  function shade(hex, amt) {
    const n = parseInt(hex.slice(1), 16);
    let r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    if (amt < 0) { r = Math.round(r * (1 + amt)); g = Math.round(g * (1 + amt)); b = Math.round(b * (1 + amt)); }
    else { r = Math.round(r + (255 - r) * amt); g = Math.round(g + (255 - g) * amt); b = Math.round(b + (255 - b) * amt); }
    return '#' + ((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1);
  }

  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => t.classList.remove('show'), 2400);
  }

  function readJSON(key, fallback) {
    try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : fallback; }
    catch (e) { return fallback; }
  }
  function writeJSON(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); } catch (e) { /* private mode */ }
  }

  function code6() {
    const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let s = '';
    for (let i = 0; i < 6; i++) s += abc[Math.floor(Math.random() * abc.length)];
    return s;
  }

  /* ---------------- state ---------------- */
  const S = { room: '', chars: {}, gone: {}, chat: [], cases: [], notes: [], tasks: [] };
  const seen = new Set();
  const flashes = new Map();     // charId -> {text, until}
  let meId = null;
  let selectedId = null;
  let lastHelloReply = 0;
  let joinedAt = now();
  let saveTimer = null;

  const conn = {
    mode: 'relay',       // relay | local | custom
    status: 'off',       // on | connecting | off
    url: '',
    es: null,
    bc: null,
    tries: 0,
    pollTimer: null
  };

  /* ---------------- seed ---------------- */
  // 예전 기본 이름('허집사')으로 저장된 방·피클도 새 기본 이름으로 보이게 맞춥니다.
  function fixLegacyChar(c) {
    if (c && c.name === '허집사') {
      c.name = '피치대장';
      if (c.initial === 'ㅇ') c.initial = 'ㅍ';
    }
    return c;
  }

  function mkChar(o) {
    return fixLegacyChar({
      id: o.id, name: o.name, initial: o.initial, color: o.color,
      x: o.x, y: o.y, status: o.status || 'idle',
      owner: o.owner || '', ts: o.ts || now(), seen: now()
    });
  }

  function seedState(room) {
    const t = now();
    // 기본 자리는 '비어 있는 자리'로 시작합니다(ts 0). 그래야 릴레이에 남아 있는
    // 진짜 기록(예: 데이지로 바뀐 이름)이 이 기본값을 덮어씁니다.
    const seedChar = mkChar({ id: 'heojipsa', name: '피치대장', initial: 'ㅍ', color: 'lilac', x: 56, y: 86, status: 'idle' });
    seedChar.ts = 0;
    seedChar.seen = 0;
    return {
      room: room,
      chars: {
        heojipsa: seedChar
      },
      chat: [
        { id: 'seed-hello', from: 'heojipsa', text: '221B 합동 비서실입니다. 사건 보드에 할 일을 꽂아 두면 각자 조사해서 돌아옵니다.', ts: t - 60000 }
      ],
      cases: [
        { id: 'seed-case-1', title: '이번 주 살림 브리핑 한 장으로', owner: 'heojipsa', status: 'doing', note: '장보기·학교 알림·납부할 것을 한 장에 모아 봅니다.', updatedAt: t - 900000 },
        { id: 'seed-case-2', title: '연말 가족여행 항공권 비교', owner: 'heojipsa', status: 'open', note: '출발 시각과 수하물 조건을 같은 기준으로 맞춰 비교.', updatedAt: t - 1800000 },
        { id: 'seed-case-3', title: '집 안 와이파이 음영 지역 점검', owner: 'heojipsa', status: 'open', note: '공유기 자리만 옮겨도 될지 먼저 확인.', updatedAt: t - 2400000 }
      ],
      notes: [
        { id: 'seed-note-1', from: 'heojipsa', text: '오늘의 규칙: 확인한 것만 보고한다.', ts: t - 300000 }
      ],
      tasks: [
        {
          id: 'seed-task-1', owner: 'heojipsa', title: '장보기 목록 정리', updatedAt: t - 600000,
          items: [
            { id: 'i1', text: '냉장고 재고 확인', done: true },
            { id: 'i2', text: '이번 주 반찬 3가지 정하기', done: false },
            { id: 'i3', text: '온라인 장바구니에 담기', done: false }
          ]
        },
        {
          id: 'seed-task-2', owner: 'heojipsa', title: '가족 일정 캘린더에 옮기기', updatedAt: t - 1200000,
          items: [
            { id: 'i1', text: '이번 주 학교 알림 확인', done: true },
            { id: 'i2', text: '주말 일정 시간 확정', done: true },
            { id: 'i3', text: '가족 캘린더에 입력', done: false }
          ]
        }
      ]
    };
  }

  function loadRoom(room) {
    const saved = readJSON(LS.state(room), null);
    const next = saved && saved.chars ? saved : seedState(room);
    S.room = room;
    S.chars = next.chars || {};
    S.gone = next.gone && typeof next.gone === 'object' ? next.gone : {};
    S.chat = Array.isArray(next.chat) ? next.chat : [];
    S.cases = Array.isArray(next.cases) ? next.cases : [];
    S.notes = Array.isArray(next.notes) ? next.notes : [];
    S.tasks = Array.isArray(next.tasks) ? next.tasks : [];
    // 한 번 들어온 피클은 신호가 끊겨도 지우지 않고 자리를 지킵니다.
    // (명부에서 내리는 것은 퇴장 버튼을 눌렀을 때만 — 'bye' 이벤트)
    Object.keys(S.chars).forEach((id) => { const c = S.chars[id]; if (c) fixLegacyChar(c); });
  }

  function saveSoon() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      writeJSON(LS.state(S.room), S);
      writeJSON(LS.room, S.room);
    }, 350);
  }

  /* ---------------- sync ---------------- */
  function topicFor(room) {
    return TOPIC_PREFIX + room.toLowerCase().replace(/[^a-z0-9]/g, '');
  }

  function transmit(ev) {
    const payload = JSON.stringify(ev);
    if (conn.bc) { try { conn.bc.postMessage(ev); } catch (e) { /* noop */ } }
    if (conn.mode === 'relay') {
      fetch(RELAY + topicFor(S.room), {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
        body: payload
      }).catch(() => setConn('off', '끊김'));
    } else if (conn.mode === 'custom' && conn.url) {
      fetch(conn.url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
        body: payload
      }).catch(() => { /* 보고 있지 않음 */ });
    }
  }

  function commit(ev) {
    ev.v = 1;
    ev.id = ev.id || uid();
    ev.ts = ev.ts || now();
    ev.actor = meId || 'anon';
    applyEvent(ev, true);
    seen.add(ev.id);
    transmit(ev);
    saveSoon();
    render();
  }

  function tomb(id, ts) {
    if (!S.gone) S.gone = {};
    S.gone[id] = Math.max(S.gone[id] || 0, ts || now());
  }

  function mergeChar(c) {
    const inc = fixLegacyChar(Object.assign({}, c));
    if (!inc.id) return;
    if (inc.deleted) { tomb(inc.id, inc.ts); delete S.chars[inc.id]; return; }
    // 한 번 내린 자리는 그 뒤에 새 신호가 와야 다시 생깁니다(지난 기록 재생으로 되살아나지 않게).
    const gone = (S.gone || {})[inc.id];
    if (gone && (inc.ts || 0) <= gone) return;
    if (gone) delete S.gone[inc.id];
    const cur = S.chars[inc.id];
    if (!cur) { S.chars[inc.id] = inc; return; }
    if ((inc.ts || 0) >= (cur.ts || 0)) {
      S.chars[inc.id] = Object.assign({}, cur, inc, { seen: Math.max(cur.seen || 0, inc.seen || 0) });
    } else {
      cur.seen = Math.max(cur.seen || 0, inc.seen || 0);
    }
  }

  function upsertById(list, item, tsField) {
    const i = list.findIndex((x) => x.id === item.id);
    if (item.deleted) { if (i >= 0) list.splice(i, 1); return; }
    if (i >= 0) {
      if ((item[tsField] || 0) >= (list[i][tsField] || 0)) list[i] = item;
    } else {
      list.push(item);
    }
  }

  function applyEvent(ev, fromSelf) {
    switch (ev.t) {
      case 'char':
        if (ev.char && ev.char.id) mergeChar(ev.char);
        break;
      case 'bye':
        if (ev.ref) { delete S.chars[ev.ref]; tomb(ev.ref, ev.ts); }
        break;
      case 'chat': {
        const m = ev.msg;
        if (m && !S.chat.some((x) => x.id === m.id)) {
          S.chat.push(m);
          S.chat.sort((a, b) => a.ts - b.ts);
          if (S.chat.length > 300) S.chat = S.chat.slice(-300);
          if (!fromSelf && m.from !== meId) {
            flashes.set(m.from, { text: m.text, until: now() + 7000 });
          }
        }
        break;
      }
      case 'case':
        if (ev.item) upsertById(S.cases, ev.item, 'updatedAt');
        break;
      case 'note':
        if (ev.item) {
          upsertById(S.notes, ev.item, 'ts');
          S.notes.sort((a, b) => a.ts - b.ts);
        }
        break;
      case 'task':
        if (ev.item) upsertById(S.tasks, ev.item, 'updatedAt');
        break;
      case 'snap':
        if (ev.part === 'board') {
          if (Array.isArray(ev.data.cases)) S.cases = ev.data.cases.slice();
          if (Array.isArray(ev.data.notes)) S.notes = ev.data.notes.slice();
        } else if (ev.part === 'tasks') {
          if (Array.isArray(ev.data.tasks)) S.tasks = ev.data.tasks.slice();
        } else if (ev.part === 'chat') {
          if (Array.isArray(ev.data.chat)) {
            const map = new Map(S.chat.map((m) => [m.id, m]));
            ev.data.chat.forEach((m) => { if (!map.has(m.id)) map.set(m.id, m); });
            S.chat = Array.from(map.values()).sort((a, b) => a.ts - b.ts).slice(-300);
          }
        } else if (ev.part === 'chars') {
          (ev.data.chars || []).forEach(mergeChar);
        }
        break;
      case 'hello':
        // 새로 들어온 피클에게만, 이미 자리 잡은 피클이 현재 상태를 보내 줍니다.
        // (지난 기록을 다시 불러올 때 묵은 hello에 답하지 않도록 최근 것만 받습니다)
        if (!fromSelf && ev.ts && now() - ev.ts < 120000 && now() - joinedAt > 2000 && now() - lastHelloReply > 8000) {
          lastHelloReply = now();
          setTimeout(publishSnapshot, 300 + Math.random() * 700);
        }
        break;
      case 'ping':
        break;
      default:
        break;
    }
  }

  function onIncoming(ev) {
    if (!ev || ev.v !== 1 || !ev.id || seen.has(ev.id)) return;
    seen.add(ev.id);
    applyEvent(ev, false);
    saveSoon();
    render();
  }

  function publishSnapshot() {
    const mk = (part, data) => commit({ t: 'snap', part: part, data: data });
    mk('chars', { chars: Object.values(S.chars) });
    mk('board', { cases: S.cases, notes: S.notes });
    mk('tasks', { tasks: S.tasks });
    mk('chat', { chat: S.chat.slice(-60) });
  }

  function setConn(state, text) {
    conn.status = state;
    const dot = $('#connDot');
    if (dot) dot.dataset.state = state;
    const label = state === 'on' ? (text || '실시간 연결됨') : state === 'connecting' ? '연결 중' : (text || '오프라인');
    ['#connText', '#connText2', '#connText3'].forEach((sel) => { const el = $(sel); if (el) el.textContent = label; });
    const lt = $('#liveTag');
    if (lt) lt.style.opacity = state === 'on' ? '1' : '.4';
  }

  function disconnect() {
    if (conn.es) { try { conn.es.close(); } catch (e) {} conn.es = null; }
    if (conn.pollTimer) { clearInterval(conn.pollTimer); conn.pollTimer = null; }
  }

  function connect() {
    disconnect();
    if (!conn.bc) {
      try {
        conn.bc = new BroadcastChannel('po-' + S.room);
        conn.bc.onmessage = (e) => onIncoming(e.data);
      } catch (e) { conn.bc = null; }
    }

    if (conn.mode === 'local') { setConn('on', '이 브라우저에서만'); return; }

    if (conn.mode === 'custom') {
      if (!conn.url) { setConn('off', '주소 필요'); return; }
      setConn('connecting', '연결 확인 중');
      const pull = () => {
        fetch(conn.url, { method: 'GET', headers: { Accept: 'application/json' } })
          .then((r) => r.json())
          .then((data) => {
            if (data && data.chars) {
              Object.values(data.chars).forEach(mergeChar);
              if (Array.isArray(data.cases)) S.cases = data.cases;
              if (Array.isArray(data.notes)) S.notes = data.notes;
              if (Array.isArray(data.tasks)) S.tasks = data.tasks;
              if (Array.isArray(data.chat)) {
                const map = new Map(S.chat.map((m) => [m.id, m]));
                data.chat.forEach((m) => map.set(m.id, m));
                S.chat = Array.from(map.values()).sort((a, b) => a.ts - b.ts).slice(-300);
              }
              render();
            }
            setConn('on', '내 DB 연결됨');
          })
          .catch(() => setConn('off', 'DB 응답 없음'));
      };
      pull();
      conn.pollTimer = setInterval(pull, 5000);
      return;
    }

    // relay
    setConn('connecting', '연결 중');
    // since=all: ntfy.sh에 남아 있는 최근 기록(약 12시간)을 모두 불러와, 창을 닫았던 피클의 자리도 그대로 보이게 합니다.
    const url = RELAY + topicFor(S.room) + '/sse?since=all';
    try {
      const es = new EventSource(url);
      conn.es = es;
      es.onopen = () => {
        setConn('on', '실시간 연결됨');
        conn.tries = 0;
        joinedAt = now();
        if (meId) setTimeout(() => commit({ t: 'hello' }), 500);
      };
      es.onmessage = (e) => {
        if (!e.data) return;
        let msg;
        try { msg = JSON.parse(e.data); } catch (err) { return; }
        // ntfy 봉투: {id,event,message,...}
        if (msg && msg.event && msg.event !== 'message') {
          if (msg.event === 'open') setConn('on', '실시간 연결됨');
          return;
        }
        const body = msg && msg.message ? msg.message : null;
        if (!body) return;
        let ev;
        try { ev = JSON.parse(body); } catch (err) { return; }
        onIncoming(ev);
      };
      es.onerror = () => {
        conn.tries++;
        setConn('connecting', '다시 연결 중');
        if (conn.tries > 6) { setConn('off', '오프라인'); }
      };
    } catch (e) {
      setConn('off', '오프라인');
    }
  }

  /* ---------------- character art ---------------- */
  function charSVG(c) {
    const col = colorOf(c.color);
    const body = col.hex;
    const dark = shade(body, -0.42);
    const scarf = shade(body, -0.3);
    const initial = INITIALS.indexOf(c.initial) >= 0 ? c.initial : 'ㅇ';
    return '' +
      '<svg viewBox="0 0 120 160" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
        '<ellipse cx="60" cy="154" rx="27" ry="5.5" fill="rgba(0,0,0,.45)"/>' +
        '<g class="pickle-body">' +
          // scarf tail (behind body)
          '<path d="M82,104 C90,112 92,132 88,144 L78,146 C82,132 80,116 74,108 Z" fill="' + shade(body, -0.5) + '"/>' +
          // body
          '<path d="M60,12 C84,12 98,34 98,64 C98,96 84,126 60,134 C36,126 22,96 22,64 C22,34 36,12 60,12 Z" fill="' + body + '"/>' +
          '<path d="M60,12 C84,12 98,34 98,64 C98,96 84,126 60,134 C36,126 22,96 22,64 C22,34 36,12 60,12 Z" fill="none" stroke="' + dark + '" stroke-width="1.6" opacity=".55"/>' +
          // bumps
          '<g fill="' + dark + '" opacity=".22">' +
            '<circle cx="38" cy="40" r="4"/><circle cx="48" cy="30" r="3"/><circle cx="74" cy="34" r="3.4"/>' +
            '<circle cx="88" cy="52" r="3.2"/><circle cx="32" cy="70" r="3"/><circle cx="90" cy="86" r="3"/>' +
            '<circle cx="40" cy="104" r="3.4"/><circle cx="72" cy="112" r="3"/>' +
          '</g>' +
          // highlight
          '<ellipse cx="46" cy="46" rx="15" ry="22" fill="#fff" opacity=".2" transform="rotate(-14 46 46)"/>' +
          // initial
          '<text x="60" y="86" text-anchor="middle" font-family="Georgia,\'Noto Serif KR\',serif" font-size="47" font-weight="700" fill="#2a1a12" opacity=".86">' + initial + '</text>' +
          // scarf band
          '<path d="M24,100 C40,110 80,110 96,100 L96,112 C80,122 40,122 24,112 Z" fill="' + scarf + '"/>' +
          '<path d="M24,100 C40,110 80,110 96,100" fill="none" stroke="' + shade(body, -0.55) + '" stroke-width="1.4" opacity=".7"/>' +
          // monocle
          '<g opacity=".95">' +
            '<circle cx="76" cy="60" r="10" fill="rgba(240,246,255,.16)" stroke="#d8b566" stroke-width="2.2"/>' +
            '<path d="M86,64 C94,72 98,84 100,96" fill="none" stroke="#d8b566" stroke-width="1.4" opacity=".8"/>' +
          '</g>' +
          // hat brim + crown
          '<ellipse cx="60" cy="20" rx="40" ry="8.5" fill="#241610"/>' +
          '<path d="M36,20 C36,6 44,-6 60,-6 C76,-6 84,6 84,20 Z" fill="#38241a"/>' +
          '<path d="M36,20 C36,6 44,-6 60,-6 C76,-6 84,6 84,20 Z" fill="none" stroke="#160d08" stroke-width="1.2"/>' +
          '<rect x="37" y="10" width="46" height="6.5" fill="' + shade(body, -0.62) + '"/>' +
          '<ellipse cx="60" cy="17" rx="40" ry="8.5" fill="none" stroke="#4a3122" stroke-width="1.2"/>' +
        '</g>' +
      '</svg>';
  }

  function charEl(id) {
    return $('#charLayer [data-id="' + id + '"]');
  }

  function ensureCharEl(id) {
    let el = charEl(id);
    if (el) return el;
    el = document.createElement('button');
    el.type = 'button';
    el.className = 'char';
    el.dataset.id = id;
    el.innerHTML = '<span class="char-bubble"></span><span class="char-art"></span><span class="char-name"></span>';
    $('#charLayer').appendChild(el);
    return el;
  }

  function renderChars() {
    const layer = $('#charLayer');
    const chars = Object.values(S.chars);
    const ids = new Set(chars.map((c) => c.id));
    $$('.char', layer).forEach((el) => { if (!ids.has(el.dataset.id)) el.remove(); });

    chars.sort((a, b) => a.y - b.y).forEach((c, i) => {
      const el = ensureCharEl(c.id);
      const look = c.initial + '|' + c.color;
      if (el.dataset.look !== look) {
        el.querySelector('.char-art').innerHTML = charSVG(c);
        el.dataset.look = look;
      }
      el.style.left = c.x + '%';
      el.style.top = c.y + '%';
      el.style.zIndex = String(10 + i);
      el.style.setProperty('--c', colorOf(c.color).hex);
      el.classList.toggle('is-me', c.id === meId);
      const away = isAway(c);
      el.classList.toggle('offline', away);
      el.classList.toggle('picked', c.id === selectedId);

      const nameEl = el.querySelector('.char-name');
      if (nameEl.textContent !== c.name) nameEl.textContent = c.name;

      const bubble = el.querySelector('.char-bubble');
      const f = flashes.get(c.id);
      let text = '';
      let flash = false;
      if (f && f.until > now()) { text = f.text; flash = true; }
      else if (c.id === meId) { text = statusOf(c.status).label; }
      else if (c.id === selectedId) { text = away ? statusOf('idle').label : statusOf(c.status).label; }
      bubble.textContent = text;
      bubble.classList.toggle('flash', flash);
      bubble.classList.toggle('show', !!text);
      el.setAttribute('aria-label', c.name + ' · ' + (away ? statusOf('idle').label + ' (자리 비움)' : statusOf(c.status).label) + (c.id === meId ? ' (내 피클)' : ''));
      el.title = c.name + ' — ' + (away ? statusOf('idle').label + ' · ' + seenLabel(c.seen) : statusOf(c.status).label);
    });
  }

  /* ---------------- renders ---------------- */
  function renderRoster() {
    const ul = $('#roster');
    const chars = Object.values(S.chars).sort((a, b) => {
      if (a.id === meId) return -1;
      if (b.id === meId) return 1;
      return (a.name || '').localeCompare(b.name || '');
    });
    ul.innerHTML = chars.map((c) => {
      const away = isAway(c);
      const st = statusOf(away ? 'idle' : c.status);
      return '<li data-id="' + esc(c.id) + '" class="' + (c.id === selectedId ? 'is-sel' : '') + '">' +
        '<span class="r-dot" style="background:' + colorOf(c.color).hex + '">' + esc(c.initial) + '</span>' +
        '<span class="r-main"><span class="r-name">' + esc(c.name) + (c.id === meId ? '<em>나</em>' : '') + '</span>' +
        '<span class="r-status ' + (away ? 'off' : '') + '">' + st.icon + ' ' + st.label + (away ? ' · 자리 비움' : '') + '</span></span>' +
        '</li>';
    }).join('');
    $('#charCount').textContent = String(chars.length);
    $('#peopleCount').textContent = String(chars.filter((c) => c.id === meId || !c.seen || now() - c.seen < AWAY_MS).length);
    $('#footStat').textContent = '피클 ' + chars.length + '명 등록';
  }

  function renderDetail() {
    const body = $('#charDetailBody');
    const empty = $('#charDetailEmpty');
    const c = selectedId ? S.chars[selectedId] : null;
    if (!c) { body.hidden = true; empty.hidden = false; return; }
    empty.hidden = true;
    body.hidden = false;
    const isMe = c.id === meId;
    const away = isAway(c);
    const st = statusOf(away ? 'idle' : c.status);
    body.innerHTML =
      '<div class="detail-top">' +
        '<div class="detail-art">' + charSVG(c) + '</div>' +
        '<div><p class="detail-name">' + esc(c.name) + (isMe ? ' <span style="font-size:10px;color:#c9a24a">나</span>' : '') + '</p>' +
        '<p class="detail-sub">' + st.icon + ' ' + st.label + (away ? ' · 자리 비움' : '') + ' · ' + colorOf(c.color).name + ' · ' + esc(c.initial) + '</p>' +
        '<p class="detail-sub">' + seenLabel(c.seen) + '</p></div>' +
      '</div>' +
      (isMe
        ? '<div class="detail-status-row">' + STATUSES.map((s) =>
            '<button class="sq-btn ' + (s.id === c.status ? 'is-on' : '') + '" data-set-status="' + s.id + '">' + s.icon + ' ' + s.label + '</button>').join('') + '</div>' +
          '<button class="btn ghost wide" data-me-edit="1">내 피클 꾸미기</button>'
        : (meId ? '<button class="btn ghost wide" data-come-to="' + esc(c.id) + '">내 피클을 이 자리로</button>' : '') +
          (away ? '<button class="btn danger wide" data-remove-char="' + esc(c.id) + '">자리 비운 피클 명부에서 내리기</button>' : '') +
          '<p class="hint">다른 피클의 자리와 상태는 그 피클이 직접 바꿉니다.</p>');
  }

  function renderStatusBtns() {
    const box = $('#statusBtns');
    const me = meId ? S.chars[meId] : null;
    if (!me) { box.innerHTML = ''; return; }
    box.innerHTML = STATUSES.map((s) =>
      '<button class="sq-btn ' + (s.id === me.status ? 'is-on' : '') + '" data-set-status="' + s.id + '">' + s.icon + ' ' + s.label + '</button>'
    ).join('');
  }

  function renderCases() {
    const ul = $('#caseList');
    const items = S.cases.slice().sort((a, b) => b.updatedAt - a.updatedAt);
    $('#caseCount').textContent = String(items.length);
    if (!items.length) {
      ul.innerHTML = '<li class="case-empty">아직 꽂힌 사건이 없습니다. 오른쪽 위 <b>+ 사건 접수</b>로 첫 사건을 올려 보세요.</li>';
      return;
    }
    ul.innerHTML = items.map((c) => {
      const owner = S.chars[c.owner];
      const st = CASE_STATES.find((s) => s.id === c.status) || CASE_STATES[0];
      return '<li class="case-item" data-id="' + esc(c.id) + '">' +
        '<div class="ci-top"><h4>' + esc(c.title) + '</h4>' +
          '<button class="ci-del" data-del-case="' + esc(c.id) + '" title="사건 내리기">✕</button></div>' +
        (c.note ? '<p>' + esc(c.note) + '</p>' : '') +
        '<div class="ci-meta">' +
          '<button class="ci-status" data-s="' + st.id + '" data-cycle-case="' + esc(c.id) + '" title="눌러서 상태 바꾸기">' + st.label + '</button>' +
          '<span>' + (owner ? esc(owner.name) : '담당 미정') + '</span>' +
          '<span>' + timeLabel(c.updatedAt) + '</span>' +
        '</div></li>';
    }).join('');
  }

  function renderNotes() {
    const box = $('#noteList');
    if (!S.notes.length) { box.innerHTML = '<p class="empty">아직 브리핑 메모가 없습니다.</p>'; return; }
    box.innerHTML = S.notes.slice(-40).map((n) => {
      const from = S.chars[n.from];
      return '<div class="note"><b>' + esc(from ? from.name : '피클') + '</b><span>' + esc(n.text) + '</span>' +
        '<button class="n-del" data-del-note="' + esc(n.id) + '" title="지우기">✕</button></div>';
    }).join('');
  }

  function renderChat() {
    const log = $('#chatLog');
    const nearBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 90;
    log.innerHTML = S.chat.map((m) => {
      const c = S.chars[m.from];
      const name = c ? c.name : '피클';
      const hex = c ? colorOf(c.color).hex : '#c9a24a';
      const mine = m.from === meId;
      return '<div class="msg ' + (mine ? 'me' : '') + '">' +
        '<span class="avatar" style="background:' + hex + '">' + esc(c ? c.initial : '?') + '</span>' +
        '<div class="msg-body"><div class="msg-who">' + esc(name) + '<span class="msg-time">' + timeLabel(m.ts) + '</span></div>' +
        '<div class="msg-text">' + esc(m.text) + '</div></div></div>';
    }).join('');
    if (nearBottom) log.scrollTop = log.scrollHeight;
  }

  function renderTasks() {
    const grid = $('#taskGrid');
    const items = S.tasks.slice().sort((a, b) => b.updatedAt - a.updatedAt);
    if (!items.length) {
      grid.innerHTML = '<p class="empty">아직 업무 카드가 없습니다. <b>+ 업무 카드</b>로 첫 조사를 열어 보세요.</p>';
      return;
    }
    grid.innerHTML = items.map((t) => {
      const owner = S.chars[t.owner];
      const hex = owner ? colorOf(owner.color).hex : '#c9a24a';
      const done = t.items.filter((i) => i.done).length;
      const pct = t.items.length ? Math.round((done / t.items.length) * 100) : 0;
      return '<article class="task-card" data-id="' + esc(t.id) + '" style="--c:' + hex + '">' +
        '<div class="tc-head">' +
          '<span class="tc-owner"><i style="background:' + hex + '">' + esc(owner ? owner.initial : '·') + '</i>' + esc(owner ? owner.name : '담당 미정') + '</span>' +
          '<button class="tc-del" data-del-task="' + esc(t.id) + '" title="카드 지우기">✕</button>' +
        '</div>' +
        '<h4 class="tc-title">' + esc(t.title) + '</h4>' +
        '<div class="tc-progress"><span style="width:' + pct + '%"></span></div>' +
        '<ul class="tc-items">' + t.items.map((it) =>
          '<li class="' + (it.done ? 'done' : '') + '"><input type="checkbox" ' + (it.done ? 'checked' : '') +
          ' data-toggle="' + esc(t.id) + '|' + esc(it.id) + '"><span data-toggle="' + esc(t.id) + '|' + esc(it.id) + '">' + esc(it.text) + '</span></li>'
        ).join('') + '</ul>' +
        '<form class="tc-add" data-add-item="' + esc(t.id) + '">' +
          '<input type="text" maxlength="80" placeholder="체크리스트 추가" autocomplete="off">' +
          '<button class="btn ghost" type="submit">추가</button>' +
        '</form>' +
        '</article>';
    }).join('');
  }

  function render() {
    renderChars();
    renderRoster();
    renderDetail();
    renderStatusBtns();
    renderCases();
    renderNotes();
    renderChat();
    renderTasks();
    const me = meId ? S.chars[meId] : null;
    if (me) {
      $('#meName').textContent = me.name;
      $('#meDot').style.background = colorOf(me.color).hex;
      const chip = $('#chatMeChip');
      chip.style.background = colorOf(me.color).hex;
      chip.textContent = me.initial;
    }
    $('#roomCode').textContent = S.room;
    $('#roomCode2').textContent = S.room;
  }

  /* ---------------- actions ---------------- */
  function moveMe(x, y) {
    const me = meId ? S.chars[meId] : null;
    if (!me) { toast('먼저 입장하면 내 피클을 옮길 수 있어요.'); return; }
    const c = Object.assign({}, me, { x: clamp(x, 8, 92), y: clamp(y, 72, 90), ts: now(), seen: now() });
    const el = charEl(meId);
    if (el) {
      el.classList.add('walking');
      setTimeout(() => el.classList.remove('walking'), 1150);
    }
    commit({ t: 'char', char: c });
  }

  function setStatus(status) {
    const me = meId ? S.chars[meId] : null;
    if (!me) { toast('먼저 입장해 주세요.'); return; }
    const c = Object.assign({}, me, { status: status, ts: now(), seen: now() });
    commit({ t: 'char', char: c });
    const el = charEl(meId);
    if (el) { el.classList.add('picked'); setTimeout(() => el.classList.remove('picked'), 500); }
  }

  function sendChat(text) {
    const me = meId ? S.chars[meId] : null;
    if (!me) { toast('먼저 입장해 주세요.'); return; }
    const t = text.trim();
    if (!t) return;
    commit({ t: 'chat', msg: { id: uid(), from: meId, text: t, ts: now() } });
  }

  function addNote(text) {
    const me = meId ? S.chars[meId] : null;
    const t = text.trim();
    if (!t) return;
    commit({ t: 'note', item: { id: uid(), from: meId || 'heojipsa', text: t, ts: now() } });
  }

  function cycleCase(id) {
    const c = S.cases.find((x) => x.id === id);
    if (!c) return;
    const order = ['open', 'doing', 'done'];
    const next = order[(order.indexOf(c.status) + 1) % order.length];
    commit({ t: 'case', item: Object.assign({}, c, { status: next, updatedAt: now() }) });
  }

  function deleteItem(kind, id) {
    commit({ t: kind, item: { id: id, deleted: true, updatedAt: now(), ts: now() } });
  }

  function toggleTaskItem(taskId, itemId) {
    const t = S.tasks.find((x) => x.id === taskId);
    if (!t) return;
    const items = t.items.map((i) => (i.id === itemId ? Object.assign({}, i, { done: !i.done }) : i));
    commit({ t: 'task', item: Object.assign({}, t, { items: items, updatedAt: now() }) });
  }

  /* ---------------- 명부 정리 (명시적인 퇴장·초기화) ---------------- */
  // 한 번 들어온 자리는 그대로 두고, 아래 버튼을 누를 때만 명부에서 내립니다.
  function leaveRoom() {
    const me = meId ? S.chars[meId] : null;
    if (!me) { toast('이 방에 내 피클이 없습니다.'); return; }
    if (!window.confirm(me.name + ' 님의 자리를 명부에서 내릴까요?\n나중에 다시 들어오면 새 자리가 생깁니다.')) return;
    const id = me.id;
    commit({ t: 'bye', ref: id });
    delete S.chars[id];
    tomb(id, now());
    meId = null;
    if (selectedId === id) selectedId = null;
    try { localStorage.removeItem(LS.profile); } catch (e) { /* private mode */ }
    saveSoon();
    render();
    toast('방에서 나왔습니다. 다시 들어오려면 오른쪽 위 내 이름을 누르세요.');
  }

  function removeChar(id) {
    const c = S.chars[id];
    if (!c) return;
    if (!window.confirm(c.name + ' 님의 자리를 명부에서 내릴까요?\n명부는 모든 피클에게 함께 적용됩니다.')) return;
    commit({ t: 'bye', ref: id });
    delete S.chars[id];
    tomb(id, now());
    if (selectedId === id) selectedId = null;
    saveSoon();
    render();
    toast(c.name + ' 님의 자리를 내렸습니다.');
  }

  // 하루 넘게 신호가 없는 자리만 골라서 내립니다(실수로 지우지 않도록 하루를 넘깁니다).
  function sweepAway() {
    const old = Object.values(S.chars).filter((c) => c.id !== meId && c.seen && now() - c.seen > 24 * 3600 * 1000);
    if (!old.length) { toast('하루 넘게 신호가 없는 자리가 없습니다.'); return; }
    const names = old.map((c) => c.name).join(', ');
    if (!window.confirm('하루 넘게 신호가 없는 자리 ' + old.length + '개(' + names + ')를 명부에서 내릴까요?')) return;
    old.forEach((c) => { commit({ t: 'bye', ref: c.id }); delete S.chars[c.id]; tomb(c.id, now()); });
    saveSoon();
    render();
    toast(old.length + '자리를 정리했습니다.');
  }

  /* ---------------- dialogs: join ---------------- */
  let joinSel = { initial: 'ㅇ', color: 'lilac' };

  function buildChips(rowEl, selected, onPick) {
    rowEl.innerHTML = INITIALS.map((ch) =>
      '<button type="button" class="chip ' + (ch === selected ? 'is-on' : '') + '" data-chip="' + ch + '">' + ch + '</button>'
    ).join('');
    rowEl.querySelectorAll('[data-chip]').forEach((b) => {
      b.addEventListener('click', () => onPick(b.dataset.chip));
    });
  }
  function buildSwatches(rowEl, selected, onPick) {
    rowEl.innerHTML = COLORS.map((c) =>
      '<button type="button" class="swatch ' + (c.id === selected ? 'is-on' : '') + '" data-sw="' + c.id + '" title="' + c.name + '" style="background:' + c.hex + '"></button>'
    ).join('');
    rowEl.querySelectorAll('[data-sw]').forEach((b) => {
      b.addEventListener('click', () => onPick(b.dataset.sw));
    });
  }

  function updateJoinPreview() {
    const name = ($('#joinName').value || '피치대장').trim() || '피치대장';
    $('#joinPreview').innerHTML = charSVG({ initial: joinSel.initial, color: joinSel.color, name: name });
    $('#joinPreviewText').textContent = name + ' · ' + joinSel.initial + ' · ' + colorOf(joinSel.color).name;
  }

  function suggestIdentity() {
    const hj = S.chars['heojipsa'];
    // 기본 자리(heojipsa)가 비어 있고 이름도 그대로일 때만 '피치대장'을 권합니다.
    // 다른 피클이 이미 '피치대장'을 쓰고 있으면 같은 이름의 자리가 둘 생기지 않게 피클2로 넘어갑니다.
    const taken = new Set(Object.values(S.chars).filter((c) => c.id !== 'heojipsa').map((c) => c.name));
    if (hj && !hj.owner && hj.name === '피치대장' && !taken.has('피치대장')) {
      return { name: '피치대장', initial: hj.initial || 'ㅍ', color: hj.color || 'lilac', claim: 'heojipsa' };
    }
    const used = new Set(Object.values(S.chars).map((c) => c.name));
    const freeInitials = INITIALS.filter((ch) => !Object.values(S.chars).some((c) => c.initial === ch));
    const freeColors = COLORS.filter((c) => !Object.values(S.chars).some((x) => x.color === c.id));
    let n = 2;
    while (used.has('피클' + n)) n++;
    return {
      name: '피클' + n,
      initial: freeInitials.length ? freeInitials[0] : INITIALS[Math.floor(Math.random() * INITIALS.length)],
      color: freeColors.length ? freeColors[0].id : COLORS[Math.floor(Math.random() * COLORS.length)].id,
      claim: null
    };
  }

  function openJoin(prefill) {
    const s = prefill || suggestIdentity();
    $('#joinName').value = s.name;
    joinSel = { initial: s.initial, color: s.color };
    const chipPick = (ch) => { joinSel.initial = ch; buildChips($('#initialRow'), ch, chipPick); updateJoinPreview(); };
    buildChips($('#initialRow'), joinSel.initial, chipPick);
    const swPick = (id) => { joinSel.color = id; buildSwatches($('#colorRow'), id, swPick); updateJoinPreview(); };
    buildSwatches($('#colorRow'), joinSel.color, swPick);
    updateJoinPreview();
    const dlg = $('#joinDlg');
    if (!dlg.open) dlg.showModal();
  }

  function doJoin() {
    const name = ($('#joinName').value || '').trim() || '피치대장';
    const profile = { id: uid(), name: name, initial: joinSel.initial, color: joinSel.color };
    const existing = Object.values(S.chars).find((c) => c.name === name && (!c.owner || c.owner === ''));
    const me = existing
      ? Object.assign({}, existing, { name: name, initial: joinSel.initial, color: joinSel.color, owner: profile.id, ts: now(), seen: now() })
      : mkChar({
          id: profile.id, name: name, initial: joinSel.initial, color: joinSel.color,
          x: 30 + Math.random() * 40, y: 78 + Math.random() * 8, status: 'idle', owner: profile.id
        });
    meId = me.id;
    profile.id = me.id;
    writeJSON(LS.profile, profile);
    S.chars[me.id] = me;
    selectedId = me.id;
    render();
    connect();
    commit({ t: 'char', char: me });
    toast(name + ' 님의 자리가 생겼습니다.');
  }

  /* ---------------- dialogs: me ---------------- */
  let meSel = { initial: 'ㅇ', color: 'lilac' };
  function openMe() {
    const me = meId ? S.chars[meId] : null;
    if (!me) { openJoin(); return; }
    $('#meNameInput').value = me.name;
    meSel = { initial: me.initial, color: me.color };
    const chipPick = (ch) => { meSel.initial = ch; buildChips($('#meInitialRow'), ch, chipPick); };
    const swPick = (id) => { meSel.color = id; buildSwatches($('#meColorRow'), id, swPick); };
    buildChips($('#meInitialRow'), meSel.initial, chipPick);
    buildSwatches($('#meColorRow'), meSel.color, swPick);
    $('#meDlg').showModal();
  }

  function saveMe() {
    const me = meId ? S.chars[meId] : null;
    if (!me) return;
    const name = ($('#meNameInput').value || '').trim() || me.name;
    commit({ t: 'char', char: Object.assign({}, me, { name: name, initial: meSel.initial, color: meSel.color, ts: now(), seen: now() }) });
    writeJSON(LS.profile, { id: meId, name: name, initial: meSel.initial, color: meSel.color });
    toast('내 피클을 저장했습니다.');
  }

  /* ---------------- dialogs: db ---------------- */
  function openDb() {
    $('#roomInput').value = S.room;
    const radios = $$('input[name="mode"]');
    radios.forEach((r) => { r.checked = r.value === conn.mode; });
    $('#customBox').hidden = conn.mode !== 'custom';
    $('#customUrl').value = conn.url || '';
    $('#customTestOut').textContent = '';
    $('#dbDlg').showModal();
  }

  function applyDb() {
    const mode = ($$('input[name="mode"]').find((r) => r.checked) || {}).value || 'relay';
    const url = $('#customUrl').value.trim();
    const room = ($('#roomInput').value || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
    conn.mode = mode;
    conn.url = url;
    writeJSON(LS.conn, { mode: mode, url: url });
    const roomChanged = room && room !== S.room;
    if (roomChanged) {
      S.room = room;
      loadRoom(room);
      if (meId && !S.chars[meId]) {
        const p = readJSON(LS.profile, null);
        S.chars[meId] = mkChar({
          id: meId, name: (p && p.name) || '피클', initial: (p && p.initial) || 'ㅇ',
          color: (p && p.color) || 'lilac', x: 40, y: 82, status: 'idle', owner: meId
        });
      }
      history.replaceState(null, '', location.pathname + '?room=' + encodeURIComponent(room));
    }
    if (conn.bc) { try { conn.bc.close(); } catch (e) {} conn.bc = null; }
    render();
    connect();
    if (meId && S.chars[meId]) commit({ t: 'char', char: S.chars[meId] });
    toast(roomChanged ? '방 ' + room + ' 으로 옮겼습니다.' : '연결 방식을 적용했습니다.');
  }

  function inviteUrl() {
    return location.origin + location.pathname + '?room=' + encodeURIComponent(S.room);
  }

  function copyInvite() {
    const url = inviteUrl();
    const done = () => toast('초대 링크를 복사했습니다 · 방 ' + S.room);
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(done).catch(() => { window.prompt('이 링크를 복사해 보내세요', url); });
    } else {
      window.prompt('이 링크를 복사해 보내세요', url);
    }
  }

  /* ---------------- cases & tasks ---------------- */
  function openCase() {
    $('#caseTitle').value = '';
    $('#caseNote').value = '';
    fillOwnerSelect($('#caseOwner'));
    $('#caseDlg').showModal();
  }
  function addCase() {
    const title = ($('#caseTitle').value || '').trim();
    if (!title) return;
    commit({
      t: 'case',
      item: {
        id: uid(), title: title, owner: $('#caseOwner').value || (meId || 'heojipsa'),
        status: 'open', note: ($('#caseNote').value || '').trim(), updatedAt: now()
      }
    });
    toast('사건을 보드에 꽂았습니다.');
  }
  function openTask() {
    $('#taskTitle').value = '';
    $('#taskItems').value = '';
    fillOwnerSelect($('#taskOwner'));
    $('#taskDlg').showModal();
  }
  function fillOwnerSelect(sel) {
    const chars = Object.values(S.chars);
    sel.innerHTML = chars.map((c) => '<option value="' + esc(c.id) + '">' + esc(c.name) + '</option>').join('');
    if (meId) sel.value = meId;
  }
  function addTask() {
    const title = ($('#taskTitle').value || '').trim();
    if (!title) return;
    const lines = ($('#taskItems').value || '').split('\n').map((s) => s.trim()).filter(Boolean);
    commit({
      t: 'task',
      item: {
        id: uid(), owner: $('#taskOwner').value || (meId || 'heojipsa'), title: title,
        items: lines.map((t) => ({ id: uid(), text: t, done: false })), updatedAt: now()
      }
    });
    toast('업무 카드를 만들었습니다.');
  }

  /* ---------------- events ---------------- */
  function bind() {
    // tabs
    $$('.tab').forEach((t) => t.addEventListener('click', () => go(t.dataset.go)));
    function go(name) {
      document.body.dataset.tab = name;
      $$('.tab').forEach((x) => {
        const on = x.dataset.go === name;
        x.classList.toggle('is-active', on);
        x.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      $$('.view').forEach((v) => v.classList.toggle('is-active', v.id === 'view-' + name));
    }
    window.__go = go;

    // map interactions
    const stage = $('#mapStage');
    stage.addEventListener('click', (e) => {
      if (e.target.closest('.char, .hotspot')) return;
      const r = stage.getBoundingClientRect();
      const x = ((e.clientX - r.left) / r.width) * 100;
      const y = ((e.clientY - r.top) / r.height) * 100;
      if (y < 70) return; // 벽·창문 쪽은 무시
      moveMe(x, y);
    });

    $('#charLayer').addEventListener('click', (e) => {
      const el = e.target.closest('.char');
      if (!el) return;
      selectedId = el.dataset.id;
      render();
    });

    document.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-set-status]');
      if (chip) { setStatus(chip.dataset.setStatus); return; }
      const come = e.target.closest('[data-come-to]');
      if (come) {
        const target = S.chars[come.dataset.comeTo];
        if (target) moveMe(target.x + 4, target.y + 2);
        return;
      }
      if (e.target.closest('[data-me-edit]')) { openMe(); return; }
      if (e.target.closest('[data-me-leave]')) {
        const dlg = $('#meDlg');
        if (dlg.open) dlg.close('close');
        leaveRoom();
        return;
      }
      const rm = e.target.closest('[data-remove-char]');
      if (rm) { removeChar(rm.dataset.removeChar); return; }
      if (e.target.closest('[data-sweep]')) { sweepAway(); return; }
      const cyc = e.target.closest('[data-cycle-case]');
      if (cyc) { cycleCase(cyc.dataset.cycleCase); return; }
      const dc = e.target.closest('[data-del-case]');
      if (dc) { deleteItem('case', dc.dataset.delCase); toast('사건을 내렸습니다.'); return; }
      const dn = e.target.closest('[data-del-note]');
      if (dn) { deleteItem('note', dn.dataset.delNote); return; }
      const dt = e.target.closest('[data-del-task]');
      if (dt) { deleteItem('task', dt.dataset.delTask); toast('업무 카드를 지웠습니다.'); return; }
      const tg = e.target.closest('[data-toggle]');
      if (tg) {
        const parts = tg.dataset.toggle.split('|');
        toggleTaskItem(parts[0], parts[1]);
        return;
      }
    });

    // roster
    $('#roster').addEventListener('click', (e) => {
      const li = e.target.closest('li[data-id]');
      if (!li) return;
      selectedId = li.dataset.id;
      render();
    });

    // chat
    $('#chatForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const input = $('#chatInput');
      sendChat(input.value);
      input.value = '';
    });

    // note
    $('#noteForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const input = $('#noteInput');
      addNote(input.value);
      input.value = '';
    });

    // task add item forms
    $('#taskGrid').addEventListener('submit', (e) => {
      const form = e.target.closest('form[data-add-item]');
      if (!form) return;
      e.preventDefault();
      const id = form.dataset.addItem;
      const t = S.tasks.find((x) => x.id === id);
      const input = form.querySelector('input');
      const text = (input.value || '').trim();
      if (!t || !text) return;
      const items = t.items.concat([{ id: uid(), text: text, done: false }]);
      commit({ t: 'task', item: Object.assign({}, t, { items: items, updatedAt: now() }) });
    });

    // toolbar
    $('#btnInvite').addEventListener('click', copyInvite);
    $('#roomPill').addEventListener('click', copyInvite);
    $('#btnWalk').addEventListener('click', () => {
      if (!meId) { toast('먼저 입장해 주세요.'); return; }
      moveMe(12 + Math.random() * 70, 76 + Math.random() * 12);
    });
    $('#btnMe').addEventListener('click', openMe);
    $('#btnDb').addEventListener('click', openDb);
    $('#btnDb2').addEventListener('click', openDb);
    $('#hsBrief').addEventListener('click', () => go('brief'));
    $('#hsDesk').addEventListener('click', () => go('desk'));
    $('#btnAddCase').addEventListener('click', openCase);
    $('#btnAddTask').addEventListener('click', openTask);

    // dialogs — 어느 버튼으로 닫혀도 입장으로 처리
    $('#joinDlg').addEventListener('close', () => {
      if (meId) return;
      const v = $('#joinDlg').returnValue;
      // 그냥 닫았거나 Esc로 닫았을 때는 자리를 만들지 않습니다(둘러보기만 하는 경우).
      if (v !== 'quick' && v !== 'join') return;
      if (v === 'quick') {
        const s = suggestIdentity();
        $('#joinName').value = s.name;
        joinSel = { initial: s.initial, color: s.color };
      }
      doJoin();
    });

    $('#meDlg').addEventListener('close', () => {
      if ($('#meDlg').returnValue === 'save') saveMe();
    });

    $('#dbDlg').addEventListener('close', () => {
      if ($('#dbDlg').returnValue === 'apply') applyDb();
    });

    $('#caseDlg').addEventListener('close', () => {
      if ($('#caseDlg').returnValue === 'add') addCase();
    });

    $('#taskDlg').addEventListener('close', () => {
      if ($('#taskDlg').returnValue === 'add') addTask();
    });

    $$('input[name="mode"]').forEach((r) => r.addEventListener('change', () => {
      $('#customBox').hidden = r.value !== 'custom' || !r.checked;
    }));

    $('#btnTestCustom').addEventListener('click', () => {
      const out = $('#customTestOut');
      const url = $('#customUrl').value.trim();
      if (!url) { out.textContent = '주소를 입력하세요'; return; }
      out.textContent = '확인 중…';
      fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
        body: JSON.stringify({ v: 1, t: 'ping', id: uid(), ts: now(), actor: meId || 'anon' })
      }).then((r) => {
        out.textContent = r.ok ? '응답 ' + r.status + ' · 보낼 수 있습니다' : '응답 ' + r.status + ' · 거부되었습니다';
      }).catch(() => {
        out.textContent = '연결 실패 · 주소·권한(CORS)을 확인하세요';
      });
    });

    $('#btnCopyInvite').addEventListener('click', copyInvite);

    // keyboard: Esc closes selection
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && selectedId && !document.querySelector('dialog[open]')) {
        selectedId = null; render();
      }
    });

    if (window.matchMedia) {
      window.matchMedia('(prefers-reduced-motion: reduce)');
    }
  }

  /* ---------------- boot ---------------- */
  function init() {
    const savedConn = readJSON(LS.conn, null);
    if (savedConn && savedConn.mode) { conn.mode = savedConn.mode; conn.url = savedConn.url || ''; }

    const qs = new URLSearchParams(location.search);
    let room = (qs.get('room') || readJSON(LS.room, '') || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!room) room = code6();
    loadRoom(room);
    writeJSON(LS.room, room);

    const profile = readJSON(LS.profile, null);
    if (profile && profile.id && S.chars[profile.id]) {
      meId = profile.id;
      S.chars[meId].seen = now();
      selectedId = meId;
    }
    if (!location.search.includes('room=')) {
      history.replaceState(null, '', location.pathname + '?room=' + encodeURIComponent(room));
    }

    bind();
    render();
    connect();

    if (meId) {
      commit({ t: 'char', char: Object.assign({}, S.chars[meId], { seen: now(), ts: now() }) });
    } else {
      setTimeout(() => openJoin(), 260);
    }

    // presence heartbeat
    setInterval(() => {
      if (!meId || !S.chars[meId]) return;
      const c = Object.assign({}, S.chars[meId], { seen: now(), ts: now() });
      commit({ t: 'char', char: c });
    }, 30000);

    // repaint presence freshness (입력 중인 칸을 지우지 않도록 피클 표시만 갱신)
    setInterval(() => { renderChars(); renderRoster(); }, 20000);

    // flush flash bubbles
    setInterval(() => {
      let dirty = false;
      flashes.forEach((v, k) => { if (v.until <= now()) { flashes.delete(k); dirty = true; } });
      if (dirty) renderChars();
    }, 1000);

    window.addEventListener('beforeunload', () => {
      writeJSON(LS.state(S.room), S);
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && conn.mode === 'relay' && (!conn.es || conn.es.readyState === 2)) {
        connect();
      }
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
