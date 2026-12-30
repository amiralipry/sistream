const net = require('net');
const tls = require('tls');
const { execFile } = require('child_process');
const { appendLog } = require('./logger');

function parseProxyUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) {
    throw new Error('آدرس پروکسی خالی است.');
  }
  const normalized = /^[a-z0-9+.-]+:\/\//i.test(trimmed) ? trimmed : `socks5://${trimmed}`;
  let parsed;
  try {
    parsed = new URL(normalized);
  } catch (_) {
    throw new Error('فرمت آدرس پروکسی نامعتبر است (مثال: socks5://127.0.0.1:10808).');
  }

  const proto = parsed.protocol.replace(':', '').toLowerCase();
  let type = null;
  if (proto === 'socks5' || proto === 'socks5h' || proto === 'socks') {
    type = 'socks5';
  } else if (proto === 'http' || proto === 'https') {
    type = 'http';
  } else {
    throw new Error(`پروتکل پروکسی پشتیبانی نمی‌شود: ${proto} (فقط socks5 یا http).`);
  }

  const host = parsed.hostname;
  const defaultPort = type === 'socks5' ? 1080 : 8080;
  const port = parseInt(parsed.port, 10) || defaultPort;
  if (!host || port <= 0 || port > 65535) {
    throw new Error('هاست یا پورت پروکسی نامعتبر است.');
  }

  return {
    type,
    host,
    port,
    username: parsed.username ? decodeURIComponent(parsed.username) : '',
    password: parsed.password ? decodeURIComponent(parsed.password) : '',
    normalized: `${type}://${host}:${port}`
  };
}

function createBufferedReader(socket) {
  let buffer = Buffer.alloc(0);
  let ended = false;
  let lastError = null;
  let waiter = null;

  const notify = () => {
    if (!waiter) return;
    const fn = waiter;
    fn();
  };

  const onData = (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    notify();
  };
  const onError = (err) => {
    lastError = err;
    ended = true;
    notify();
  };
  const onClose = () => {
    ended = true;
    notify();
  };

  socket.on('data', onData);
  socket.on('error', onError);
  socket.on('close', onClose);

  const waitForMore = (timeoutMs) =>
    new Promise((resolve, reject) => {
      let timer = setTimeout(() => {
        waiter = null;
        reject(new Error('زمان انتظار پاسخ پروکسی به پایان رسید.'));
      }, timeoutMs);
      waiter = () => {
        clearTimeout(timer);
        waiter = null;
        resolve();
      };
    });

  return {
    async readExact(length, timeoutMs = 10000) {
      while (buffer.length < length) {
        if (lastError) throw lastError;
        if (ended) throw new Error('اتصال به پروکسی بسته شد.');
        await waitForMore(timeoutMs);
      }
      const out = buffer.subarray(0, length);
      buffer = buffer.subarray(length);
      return out;
    },
    async readUntil(markerBuf, timeoutMs = 10000, maxBytes = 16384) {
      while (true) {
        const idx = buffer.indexOf(markerBuf);
        if (idx !== -1) {
          const out = buffer.subarray(0, idx);
          buffer = buffer.subarray(idx + markerBuf.length);
          return out;
        }
        if (buffer.length > maxBytes) {
          throw new Error('پاسخ پروکسی بیش از حد بزرگ است.');
        }
        if (lastError) throw lastError;
        if (ended) throw new Error('اتصال به پروکسی بسته شد.');
        await waitForMore(timeoutMs);
      }
    },
    detach() {
      socket.removeListener('data', onData);
      socket.removeListener('error', onError);
      socket.removeListener('close', onClose);
      const leftover = buffer;
      buffer = Buffer.alloc(0);
      return leftover;
    }
  };
}

async function openSocks5Tunnel(proxyCfg, targetHost, targetPort, timeoutMs = 12000) {
  const socket = await new Promise((resolve, reject) => {
    const s = net.connect({ host: proxyCfg.host, port: proxyCfg.port });
    const timer = setTimeout(() => {
      s.destroy();
      reject(new Error(`عدم پاسخ از پروکسی SOCKS5 (${proxyCfg.host}:${proxyCfg.port})`));
    }, timeoutMs);
    s.once('connect', () => {
      clearTimeout(timer);
      s.setNoDelay(true);
      resolve(s);
    });
    s.once('error', (err) => {
      clearTimeout(timer);
      reject(new Error(`خطا در اتصال به پروکسی SOCKS5: ${err.message}`));
    });
  });

  const reader = createBufferedReader(socket);
  try {
    const hasAuth = Boolean(proxyCfg.username || proxyCfg.password);
    const methods = hasAuth ? Buffer.from([0x05, 0x02, 0x00, 0x02]) : Buffer.from([0x05, 0x01, 0x00]);
    socket.write(methods);

    const greeting = await reader.readExact(2, timeoutMs);
    if (greeting[0] !== 0x05) {
      throw new Error('پاسخ نامعتبر از سرور SOCKS5.');
    }
    if (greeting[1] === 0x02) {
      const userBuf = Buffer.from(proxyCfg.username || '', 'utf8');
      const passBuf = Buffer.from(proxyCfg.password || '', 'utf8');
      const authReq = Buffer.concat([
        Buffer.from([0x01, userBuf.length]),
        userBuf,
        Buffer.from([passBuf.length]),
        passBuf
      ]);
      socket.write(authReq);
      const authRes = await reader.readExact(2, timeoutMs);
      if (authRes[1] !== 0x00) {
        throw new Error('نام کاربری یا رمز عبور پروکسی SOCKS5 رد شد.');
      }
    } else if (greeting[1] !== 0x00) {
      throw new Error('پروکسی SOCKS5 روش احراز هویت را نپذیرفت.');
    }

    const hostBuf = Buffer.from(targetHost, 'utf8');
    if (hostBuf.length > 255) {
      throw new Error('طول نام هاست مقصد بیش از حد مجاز است.');
    }
    const portBuf = Buffer.alloc(2);
    portBuf.writeUInt16BE(targetPort, 0);

    const connectReq = Buffer.concat([
      Buffer.from([0x05, 0x01, 0x00, 0x03, hostBuf.length]),
      hostBuf,
      portBuf
    ]);
    socket.write(connectReq);

    const repHead = await reader.readExact(4, timeoutMs);
    if (repHead[0] !== 0x05 || repHead[1] !== 0x00) {
      throw new Error(`پروکسی SOCKS5 اتصال به ${targetHost}:${targetPort} را رد کرد (کد: ${repHead[1]}).`);
    }

    const atyp = repHead[3];
    if (atyp === 0x01) {
      await reader.readExact(6, timeoutMs);
    } else if (atyp === 0x03) {
      const lenBuf = await reader.readExact(1, timeoutMs);
      await reader.readExact(lenBuf[0] + 2, timeoutMs);
    } else if (atyp === 0x04) {
      await reader.readExact(18, timeoutMs);
    }

    const leftover = reader.detach();
    if (leftover.length > 0) socket.unshift(leftover);
    return socket;
  } catch (err) {
    reader.detach();
    try { socket.destroy(); } catch (_) {}
    throw err;
  }
}

async function openHttpConnectTunnel(proxyCfg, targetHost, targetPort, timeoutMs = 12000) {
  const socket = await new Promise((resolve, reject) => {
    const s = net.connect({ host: proxyCfg.host, port: proxyCfg.port });
    const timer = setTimeout(() => {
      s.destroy();
      reject(new Error(`عدم پاسخ از پروکسی HTTP (${proxyCfg.host}:${proxyCfg.port})`));
    }, timeoutMs);
    s.once('connect', () => {
      clearTimeout(timer);
      s.setNoDelay(true);
      resolve(s);
    });
    s.once('error', (err) => {
      clearTimeout(timer);
      reject(new Error(`خطا در اتصال به پروکسی HTTP: ${err.message}`));
    });
  });

  const reader = createBufferedReader(socket);
  try {
    let req = `CONNECT ${targetHost}:${targetPort} HTTP/1.1\r\nHost: ${targetHost}:${targetPort}\r\n`;
    if (proxyCfg.username || proxyCfg.password) {
      const token = Buffer.from(`${proxyCfg.username}:${proxyCfg.password}`, 'utf8').toString('base64');
      req += `Proxy-Authorization: Basic ${token}\r\n`;
    }
    req += 'Proxy-Connection: keep-alive\r\n\r\n';
    socket.write(req);

    const header = (await reader.readUntil(Buffer.from('\r\n\r\n'), timeoutMs)).toString('latin1');
    const statusLine = header.split('\r\n')[0] || '';
    if (!/HTTP\/1\.[01]\s+200\b/i.test(statusLine)) {
      throw new Error(`پروکسی HTTP اتصال به ${targetHost}:${targetPort} را رد کرد (${statusLine || 'پاسخ نامعتبر'}).`);
    }
    const leftover = reader.detach();
    if (leftover.length > 0) socket.unshift(leftover);
    return socket;
  } catch (err) {
    reader.detach();
    try { socket.destroy(); } catch (_) {}
    throw err;
  }
}

async function openUpstreamViaProxy(proxyCfg, targetHost, targetPort, useTls, timeoutMs = 12000) {
  const rawSocket = proxyCfg.type === 'socks5'
    ? await openSocks5Tunnel(proxyCfg, targetHost, targetPort, timeoutMs)
    : await openHttpConnectTunnel(proxyCfg, targetHost, targetPort, timeoutMs);

  if (!useTls) {
    return rawSocket;
  }

  return new Promise((resolve, reject) => {
    const tlsSocket = tls.connect({
      socket: rawSocket,
      servername: targetHost,
      rejectUnauthorized: false
    });
    const timer = setTimeout(() => {
      tlsSocket.destroy();
      reject(new Error(`زمان انتظار TLS Handshake با ${targetHost}:${targetPort} به پایان رسید.`));
    }, timeoutMs);
    tlsSocket.once('secureConnect', () => {
      clearTimeout(timer);
      resolve(tlsSocket);
    });
    tlsSocket.once('error', (err) => {
      clearTimeout(timer);
      reject(new Error(`خطای TLS از طریق پروکسی به ${targetHost}: ${err.message}`));
    });
  });
}

async function createRtmpProxyBridge(targetRtmpUrl, rawProxyUrl, label = 'RTMP') {
  const proxyCfg = parseProxyUrl(rawProxyUrl);
  let target;
  try {
    target = new URL(targetRtmpUrl);
  } catch (_) {
    throw new Error(`آدرس مقصد ${label} برای ایجاد تونل نامعتبر است.`);
  }

  const proto = target.protocol.replace(':', '').toLowerCase();
  if (proto !== 'rtmp' && proto !== 'rtmps') {
    throw new Error(`پروتکل ${proto} برای تونل پروکسی پشتیبانی نمی‌شود.`);
  }

  const useTls = proto === 'rtmps';
  const targetHost = target.hostname;
  const targetPort = parseInt(target.port, 10) || (useTls ? 443 : 1935);
  const pathAndQuery = `${target.pathname}${target.search}`;

  const activeSockets = new Set();
  const server = net.createServer((clientSocket) => {
    clientSocket.setNoDelay(true);
    activeSockets.add(clientSocket);
    clientSocket.on('error', () => {});
    clientSocket.once('close', () => activeSockets.delete(clientSocket));

    openUpstreamViaProxy(proxyCfg, targetHost, targetPort, useTls)
      .then((upstreamSocket) => {
        activeSockets.add(upstreamSocket);
        upstreamSocket.on('error', () => {});
        upstreamSocket.once('close', () => activeSockets.delete(upstreamSocket));

        if (clientSocket.destroyed) {
          upstreamSocket.destroy();
          return;
        }
        clientSocket.pipe(upstreamSocket);
        upstreamSocket.pipe(clientSocket);
        clientSocket.once('close', () => {
          try { upstreamSocket.destroy(); } catch (_) {}
        });
        upstreamSocket.once('close', () => {
          try { clientSocket.destroy(); } catch (_) {}
        });
      })
      .catch((err) => {
        appendLog(`[تونل پروکسی ${label}] ${err.message}`);
        try { clientSocket.destroy(); } catch (_) {}
      });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  const localUrl = `rtmp://127.0.0.1:${addr.port}${pathAndQuery}`;

  return {
    label,
    targetHost,
    targetPort,
    useTls,
    proxyUrl: proxyCfg.normalized,
    localUrl,
    close: () => {
      for (const s of activeSockets) {
        try { s.destroy(); } catch (_) {}
      }
      activeSockets.clear();
      try { server.close(); } catch (_) {}
    }
  };
}

async function testProxyConnection(rawProxyUrl, testHost = 'www.instagram.com', testPort = 443) {
  const proxyCfg = parseProxyUrl(rawProxyUrl);
  const startedAt = Date.now();
  const socket = await openUpstreamViaProxy(proxyCfg, testHost, testPort, false, 8000);
  const latencyMs = Date.now() - startedAt;
  try { socket.destroy(); } catch (_) {}
  return {
    ok: true,
    proxy: proxyCfg.normalized,
    type: proxyCfg.type,
    testTarget: `${testHost}:${testPort}`,
    latencyMs
  };
}

function parseWindowsProxyServer(rawProxyServer) {
  const candidates = [];
  const text = String(rawProxyServer || '').trim();
  if (!text) return candidates;

  // Format can be "127.0.0.1:20808" or "http=127.0.0.1:10809;https=127.0.0.1:10809;socks=127.0.0.1:10808"
  if (!text.includes('=')) {
    const cleaned = text.replace(/^https?:\/\//i, '').replace(/^socks5?:\/\//i, '');
    const m = cleaned.match(/^(\[[^\]]+\]|[^:\s]+):(\d{1,5})$/);
    if (m) {
      const host = m[1];
      const port = parseInt(m[2], 10);
      candidates.push({ type: 'http', host, port, source: 'windows-registry' });
      candidates.push({ type: 'socks5', host, port, source: 'windows-registry' });
    }
    return candidates;
  }

  const parts = text.split(';');
  const map = {};
  for (const part of parts) {
    const [k, v] = part.split('=').map((s) => (s || '').trim());
    if (k && v) map[k.toLowerCase()] = v;
  }
  const pushFrom = (val, preferredType) => {
    if (!val) return;
    const cleaned = val.replace(/^https?:\/\//i, '').replace(/^socks5?:\/\//i, '');
    const m = cleaned.match(/^(\[[^\]]+\]|[^:\s]+):(\d{1,5})$/);
    if (!m) return;
    candidates.push({ type: preferredType, host: m[1], port: parseInt(m[2], 10), source: 'windows-registry' });
  };
  pushFrom(map.socks || map.socks5, 'socks5');
  pushFrom(map.https, 'http');
  pushFrom(map.http, 'http');
  return candidates;
}

function readWindowsSystemProxy() {
  if (process.platform !== 'win32') return Promise.resolve([]);
  return new Promise((resolve) => {
    execFile(
      'reg',
      ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'],
      { timeout: 3000, windowsHide: true },
      (err, stdout) => {
        if (err || !stdout) return resolve([]);
        const enableMatch = stdout.match(/ProxyEnable\s+REG_DWORD\s+0x([0-9a-f]+)/i);
        const serverMatch = stdout.match(/ProxyServer\s+REG_SZ\s+(.+)/i);
        const enabled = enableMatch ? parseInt(enableMatch[1], 16) === 1 : false;
        if (!enabled || !serverMatch) return resolve([]);
        resolve(parseWindowsProxyServer(serverMatch[1].trim()));
      }
    );
  });
}

function readEnvProxies() {
  const keys = ['ALL_PROXY', 'all_proxy', 'HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'SOCKS_PROXY', 'socks_proxy'];
  const out = [];
  for (const k of keys) {
    const val = (process.env[k] || '').trim();
    if (!val) continue;
    try {
      const cfg = parseProxyUrl(val);
      out.push({ type: cfg.type, host: cfg.host, port: cfg.port, username: cfg.username, password: cfg.password, source: `env:${k}` });
    } catch (_) {}
  }
  return out;
}

function isLocalPortOpen(host, port, timeoutMs = 450) {
  return new Promise((resolve) => {
    const s = net.connect({ host, port });
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      try { s.destroy(); } catch (_) {}
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    s.once('connect', () => { clearTimeout(timer); finish(true); });
    s.once('error', () => { clearTimeout(timer); finish(false); });
  });
}

async function detectSystemProxy({ testHost = 'www.instagram.com', testPort = 443, includePortScan = true } = {}) {
  const seen = new Set();
  const candidates = [];

  const pushUnique = (c) => {
    if (!c || !c.host || !c.port) return;
    const key = `${c.type}://${c.host}:${c.port}`;
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push(c);
  };

  (await readWindowsSystemProxy()).forEach(pushUnique);
  readEnvProxies().forEach(pushUnique);

  if (includePortScan && candidates.length === 0) {
    const commonPorts = [20808, 10808, 10809, 2080, 2081, 7890, 7891, 12334];
    const checks = await Promise.all(
      commonPorts.map(async (port) => ({ port, open: await isLocalPortOpen('127.0.0.1', port) }))
    );
    for (const c of checks) {
      if (!c.open) continue;
      pushUnique({ type: 'http', host: '127.0.0.1', port: c.port, source: 'port-scan' });
      pushUnique({ type: 'socks5', host: '127.0.0.1', port: c.port, source: 'port-scan' });
    }
  }

  for (const c of candidates) {
    const open = await isLocalPortOpen(c.host, c.port, 600);
    if (!open) continue;
    const rawUrl = `${c.type}://${c.host}:${c.port}`;
    try {
      const proxyCfg = {
        type: c.type,
        host: c.host,
        port: c.port,
        username: c.username || '',
        password: c.password || '',
        normalized: rawUrl
      };
      const startedAt = Date.now();
      const sock = await openUpstreamViaProxy(proxyCfg, testHost, testPort, false, 4500);
      const latencyMs = Date.now() - startedAt;
      try { sock.destroy(); } catch (_) {}
      return {
        found: true,
        url: rawUrl,
        type: c.type,
        host: c.host,
        port: c.port,
        source: c.source,
        latencyMs
      };
    } catch (_) {
      // Try next candidate/protocol
    }
  }

  return {
    found: false,
    url: null,
    type: null,
    host: null,
    port: null,
    source: null,
    latencyMs: null
  };
}

module.exports = {
  parseProxyUrl,
  createRtmpProxyBridge,
  testProxyConnection,
  detectSystemProxy
};
