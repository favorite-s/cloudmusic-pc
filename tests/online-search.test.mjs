/*!
 * 云盘音乐 · 电脑版
 * 原创作者：栖叶
 * Copyright (c) 2026 栖叶 · MIT License
 *
 * 在线搜索模块的离线测试：只访问本机 127.0.0.1 临时端口上的模拟接口。
 */

import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import * as online from '../electron/onlineSearch.js';

const {
  ONLINE_QUALITY,
  defaultOnlineSources,
  newSourceId,
  normalizeSource,
  normalizeOnlineConfig,
  searchAll,
  testSources,
  resolveTrack,
  resolveCover,
  resetGdRateLimit,
} = online;

const FAST_GD_LIMITS = { shortMax: 1000, longMax: 1000 };

function sendJson(res, status, payload, headers = {}) {
  if (res.writableEnded || res.destroyed) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    ...headers,
  });
  res.end(body);
}

function sendText(res, status, text, headers = {}) {
  if (res.writableEnded || res.destroyed) return;
  res.writeHead(status, {
    'content-type': 'text/plain; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    ...headers,
  });
  res.end(text);
}

async function withMockServer(handler, run) {
  const requests = [];
  const ctx = { baseUrl: '', requests };
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    try {
      for await (const chunk of req) chunks.push(chunk);
    } catch {
      // 客户端超时取消时，请求体可能读不完整。
    }
    const body = Buffer.concat(chunks).toString('utf8');
    const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
    const record = {
      method: req.method,
      pathname: parsedUrl.pathname,
      search: parsedUrl.search,
      query: parsedUrl.searchParams,
      headers: req.headers,
      body,
      form: new URLSearchParams(body),
      at: Date.now(),
    };
    requests.push(record);
    try {
      await handler(record, res, ctx);
    } catch {
      if (!res.headersSent && !res.destroyed) {
        try {
          sendJson(res, 500, { detail: 'mock handler error' });
        } catch {
          // 已断开时忽略。
        }
      } else if (!res.writableEnded && !res.destroyed) {
        try {
          res.end();
        } catch {
          // 已断开时忽略。
        }
      }
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  ctx.baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    return await run(ctx);
  } finally {
    const closed = new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    await closed;
  }
}

function flacTrackFixture(overrides = {}) {
  return {
    id: '1001',
    name: '晴天',
    artist: '周杰伦',
    album_name: '叶惠美',
    pic_url: 'http://img.example.test/flac-cover.jpg',
    pic_id: 'flac-pic',
    duration: '269',
    time: '1712345678',
    sign: 'sig+abc/==',
    minfo: [
      { format: 'mp3', bitrate: '128', size: '4.0 MB', level: '标准' },
      { format: 'flac', bitrate: '2000', size: '17.1 MB', level: '无损' },
      { format: 'wav', bitrate: '1411', size: '40.0 MB', level: '母带' },
      { format: 'mp3', bitrate: '320', size: '10.2 MB', level: '高品' },
    ],
    ...overrides,
  };
}

beforeEach(() => {
  resetGdRateLimit();
});

test('导出契约、默认空源与配置归一化', () => {
  assert.deepEqual(Object.keys(online).sort(), [
    'ONLINE_QUALITY',
    'defaultOnlineSources',
    'newSourceId',
    'normalizeOnlineConfig',
    'normalizeSource',
    'resetGdRateLimit',
    'resolveCover',
    'resolveTrack',
    'searchAll',
    'testSources',
  ]);
  assert.deepEqual(ONLINE_QUALITY, { LOSSLESS: 0, MP3: 1, SMALL: 2 });

  const firstDefaults = defaultOnlineSources();
  const secondDefaults = defaultOnlineSources();
  assert.deepEqual(firstDefaults, []);
  assert.notStrictEqual(firstDefaults, secondDefaults);

  const idOne = newSourceId();
  const idTwo = newSourceId();
  assert.match(idOne, /^src-[0-9a-f]{12}$/);
  assert.match(idTwo, /^src-[0-9a-f]{12}$/);
  assert.notEqual(idOne, idTwo);

  assert.deepEqual(
    normalizeSource({
      id: ' my-source ',
      name: ' 我的源 ',
      type: 'flac',
      baseUrl: ' example.com/// ',
      token: ' token-1 ',
      enabled: false,
    }),
    {
      id: 'my-source',
      name: '我的源',
      type: 'flac',
      baseUrl: 'https://example.com',
      token: 'token-1',
      gdSource: '',
      enabled: false,
    },
  );

  const gdDefaults = normalizeSource({ baseUrl: 'example.com/' });
  assert.match(gdDefaults.id, /^src-[0-9a-f]{12}$/);
  assert.equal(gdDefaults.name, '');
  assert.equal(gdDefaults.type, 'gd');
  assert.equal(gdDefaults.baseUrl, 'https://example.com/api.php');
  assert.equal(gdDefaults.token, '');
  assert.equal(gdDefaults.gdSource, 'netease');
  assert.equal(gdDefaults.enabled, true);

  const notExactlyFlac = normalizeSource({
    id: 'x',
    type: 'FLAC',
    baseUrl: 'http://example.com/api.php/',
    gdSource: ' joox ',
    enabled: 0,
  });
  assert.equal(notExactlyFlac.type, 'gd');
  assert.equal(notExactlyFlac.baseUrl, 'http://example.com/api.php');
  assert.equal(notExactlyFlac.gdSource, 'joox');
  assert.equal(notExactlyFlac.enabled, false);

  const queriedGd = normalizeSource({
    id: 'q',
    baseUrl: 'https://api.example.com/custom?token=abc',
  });
  assert.equal(queriedGd.baseUrl, 'https://api.example.com/custom?token=abc');

  const empty = normalizeSource({ name: ' 空 ' });
  assert.equal(empty.baseUrl, '');
  assert.equal(empty.type, 'gd');
  assert.equal(empty.gdSource, 'netease');
  assert.equal(empty.enabled, true);
  assert.equal(empty.name, '空');
  assert.match(empty.id, /^src-[0-9a-f]{12}$/);
  assert.equal(normalizeSource(null), null);
  assert.equal(normalizeSource('not-an-object'), null);
  assert.equal(normalizeSource([]), null);

  assert.deepEqual(normalizeOnlineConfig(null), {
    enabled: true,
    quality: ONLINE_QUALITY.LOSSLESS,
    sources: [],
  });
  const normalizedConfig = normalizeOnlineConfig({
    enabled: false,
    quality: 2,
    sources: [
      null,
      '坏条目',
      [],
      {
        id: 'a',
        name: ' 甲 ',
        type: 'flac',
        baseUrl: 'flac.example',
      },
      {
        id: 'b',
        baseUrl: 'https://gd.example',
        type: 'gd',
        enabled: false,
      },
    ],
  });
  assert.equal(normalizedConfig.enabled, false);
  assert.equal(normalizedConfig.quality, 2);
  assert.deepEqual(
    normalizedConfig.sources.map((source) => source.id),
    ['a', 'b'],
  );
  assert.equal(normalizedConfig.sources[0].baseUrl, 'https://flac.example');
  assert.equal(normalizedConfig.sources[0].name, '甲');
  assert.equal(normalizedConfig.sources[1].baseUrl, 'https://gd.example/api.php');
  assert.equal(normalizedConfig.sources[1].enabled, false);
  assert.equal(normalizeOnlineConfig({ quality: 99 }).quality, 0);
  assert.equal(normalizeOnlineConfig({ quality: '1' }).quality, 1);
  assert.equal(normalizeOnlineConfig({ enabled: 'false' }).enabled, false);
});

test('flac：首页 Cookie、搜索解析、音质排序与 referer', async () => {
  await withMockServer(
    async (request, res) => {
      if (request.method === 'GET' && request.pathname === '/') {
        sendText(res, 200, '<!doctype html><title>mock flac</title>', {
          'set-cookie': ['sid=abc123; Path=/; HttpOnly', 'theme=dark; Path=/'],
        });
        return;
      }
      if (request.method === 'POST' && request.pathname === '/ajax.php') {
        const act = request.query.get('act');
        if (act === 'search') {
          sendJson(res, 200, {
            code: 0,
            data: {
              list: [
                flacTrackFixture(),
                { id: '', name: '没有 id 的条目' },
                null,
              ],
            },
          });
          return;
        }
        if (act === 'getUrl') {
          const format = request.form.get('format');
          const bitrate = request.form.get('bitrate');
          if (format === 'mp3' && bitrate === '320') {
            sendJson(res, 200, {
              code: 0,
              data: {
                url: '/media/qingtian.mp3?token=a',
                format: 'mp3',
                bitrate: 320,
              },
            });
          } else {
            sendJson(res, 200, { code: 0, data: { url: '' } });
          }
          return;
        }
      }
      sendJson(res, 404, { detail: 'not found' });
    },
    async ({ baseUrl, requests }) => {
      const source = {
        id: 'src-flac',
        name: '',
        type: 'flac',
        baseUrl: `${baseUrl}/`,
        token: 'should-not-be-used',
      };
      const { tracks, errors } = await searchAll([source], ' 晴天 ', {
        quality: ONLINE_QUALITY.LOSSLESS,
        timeoutMs: 5000,
      });
      assert.deepEqual(errors, []);
      assert.equal(tracks.length, 1);
      const track = tracks[0];
      const requiredTrackFields = [
        'key',
        'sourceId',
        'sourceKind',
        'sourceLabel',
        'sourceDetail',
        'id',
        'name',
        'artist',
        'album',
        'picUrl',
        'picId',
        'coverUrl',
        'durationMs',
        'keyword',
        'time',
        'sign',
        'apiBase',
        'apiToken',
        'gdSource',
        'options',
        'qualitySummary',
      ];
      for (const field of requiredTrackFields) {
        assert.ok(Object.hasOwn(track, field), `Track 缺少字段 ${field}`);
      }
      assert.ok(track.key.startsWith('src-flac|flac:1001:'));
      assert.equal(track.sourceId, 'src-flac');
      assert.equal(track.sourceKind, 'flac');
      assert.equal(track.sourceLabel, '酷我聚合兼容');
      assert.equal(track.sourceDetail, '127.0.0.1');
      assert.equal(track.id, '1001');
      assert.equal(track.name, '晴天');
      assert.equal(track.artist, '周杰伦');
      assert.equal(track.album, '叶惠美');
      assert.equal(track.picUrl, 'http://img.example.test/flac-cover.jpg');
      assert.equal(track.picId, 'flac-pic');
      assert.equal(track.coverUrl, 'https://img.example.test/flac-cover.jpg');
      assert.equal(track.durationMs, 269000);
      assert.equal(track.keyword, '晴天');
      assert.equal(track.time, 1712345678);
      assert.equal(track.sign, 'sig+abc/==');
      assert.equal(track.apiBase, baseUrl);
      assert.equal(track.apiToken, '');
      assert.equal(track.gdSource, '');
      assert.equal(track.qualitySummary, 'FLAC 2000k · 17.1 MB');
      assert.deepEqual(track.options[0], {
        format: 'mp3',
        bitrate: 128,
        size: 4 * 1024 * 1024,
        sizeText: '4.0 MB',
        level: '标准',
      });
      assert.deepEqual(track.options[1], {
        format: 'flac',
        bitrate: 2000,
        size: Math.trunc(17.1 * 1024 * 1024),
        sizeText: '17.1 MB',
        level: '无损',
      });
      assert.equal(track.options[2].format, 'wav');
      assert.equal(track.options[2].bitrate, 1411);
      assert.equal(track.options[3].format, 'mp3');
      assert.equal(track.options[3].bitrate, 320);

      const homeRequests = requests.filter(
        (item) => item.method === 'GET' && item.pathname === '/',
      );
      const searchRequests = requests.filter(
        (item) => item.pathname === '/ajax.php' && item.query.get('act') === 'search',
      );
      assert.equal(homeRequests.length, 1);
      assert.equal(searchRequests.length, 1);
      const searchRequest = searchRequests[0];
      assert.equal(homeRequests[0].headers.cookie, undefined);
      assert.match(homeRequests[0].headers.accept, /text\/html/);
      assert.equal(searchRequest.form.get('platform'), 'kuwo');
      assert.equal(searchRequest.form.get('keyword'), '晴天');
      assert.equal(searchRequest.form.get('page'), '1');
      assert.equal(searchRequest.form.get('size'), '20');
      assert.match(searchRequest.headers.cookie, /sid=abc123/);
      assert.match(searchRequest.headers.cookie, /theme=dark/);
      assert.equal(searchRequest.headers.referer, `${baseUrl}/`);
      assert.equal(searchRequest.headers.origin, baseUrl);
      assert.equal(searchRequest.headers['x-requested-with'], 'XMLHttpRequest');
      assert.match(
        searchRequest.headers['content-type'],
        /^application\/x-www-form-urlencoded/,
      );
      assert.match(searchRequest.headers['user-agent'], /Windows NT 10\.0/);
      assert.match(searchRequest.headers['user-agent'], /Chrome\//);

      const beforeResolve = requests.length;
      const resolved = await resolveTrack(track, {
        quality: ONLINE_QUALITY.LOSSLESS,
        timeoutMs: 5000,
      });
      const resolveRequests = requests.slice(beforeResolve);
      assert.equal(resolveRequests.length, 3);
      assert.deepEqual(
        resolveRequests.map((item) => [
          item.form.get('format'),
          item.form.get('bitrate'),
        ]),
        [
          ['flac', '2000'],
          ['wav', '1411'],
          ['mp3', '320'],
        ],
      );
      for (const item of resolveRequests) {
        assert.equal(item.pathname, '/ajax.php');
        assert.equal(item.query.get('act'), 'getUrl');
        assert.equal(item.form.get('platform'), 'kuwo');
        assert.equal(item.form.get('songid'), '1001');
        assert.equal(item.form.get('time'), '1712345678');
        assert.equal(item.form.get('sign'), 'sig+abc/==');
        assert.match(item.headers.cookie, /sid=abc123/);
        assert.equal(item.headers.referer, `${baseUrl}/`);
        assert.equal(item.headers.origin, baseUrl);
      }
      assert.deepEqual(resolved, {
        url: `${baseUrl}/media/qingtian.mp3?token=a`,
        format: 'mp3',
        bitrate: 320,
        sizeBytes: Math.trunc(10.2 * 1024 * 1024),
        qualityLabel: 'MP3 320kbps',
        referer: `${baseUrl}/`,
      });
      assert.equal(
        requests.filter((item) => item.method === 'GET' && item.pathname === '/')
          .length,
        1,
        'Cookie 应按 base 缓存，后续搜索和取链不应重复请求首页',
      );
      const spacing = resolveRequests[0].at - searchRequest.at;
      assert.ok(spacing >= 650, `flac 请求间隔过短：${spacing}ms`);
      assert.ok(spacing < 5000, `flac 请求间隔异常：${spacing}ms`);
    },
  );
});

test('flac：全部音质失败后刷新搜索一次，并使用新 time/sign 取链', async () => {
  let searchCount = 0;
  await withMockServer(
    async (request, res) => {
      if (request.method === 'GET' && request.pathname === '/') {
        sendText(res, 200, '<html>refresh</html>', {
          'set-cookie': 'sid=refresh; Path=/',
        });
        return;
      }
      if (request.method === 'POST' && request.pathname === '/ajax.php') {
        const act = request.query.get('act');
        if (act === 'search') {
          searchCount += 1;
          const fresh = searchCount > 1;
          sendJson(res, 200, {
            code: 0,
            data: {
              list: [
                flacTrackFixture({
                  id: '2001',
                  name: '刷新曲',
                  pic_url: 'https://img.example.test/fresh.jpg',
                  time: fresh ? '2000' : '1000',
                  sign: fresh ? 'new-sign' : 'old-sign',
                  minfo: [
                    { format: 'flac', bitrate: '1000', size: '20.0 MB', level: '无损' },
                  ],
                }),
              ],
            },
          });
          return;
        }
        if (act === 'getUrl') {
          if (request.form.get('sign') === 'new-sign') {
            sendJson(res, 200, {
              code: 0,
              data: {
                url: 'https://cdn.example.test/fresh.flac',
                format: 'flac',
                bitrate: 1000,
              },
            });
          } else {
            sendJson(res, 200, { code: 0, data: { url: '' } });
          }
          return;
        }
      }
      sendJson(res, 404, { detail: 'not found' });
    },
    async ({ baseUrl, requests }) => {
      const source = {
        id: 'src-flac-refresh',
        name: '刷新源',
        type: 'flac',
        baseUrl,
      };
      const { tracks, errors } = await searchAll([source], '晴天', {
        timeoutMs: 5000,
      });
      assert.deepEqual(errors, []);
      assert.equal(tracks.length, 1);

      const resolved = await resolveTrack(tracks[0], { timeoutMs: 5000 });
      assert.deepEqual(resolved, {
        url: 'https://cdn.example.test/fresh.flac',
        format: 'flac',
        bitrate: 1000,
        sizeBytes: 20 * 1024 * 1024,
        qualityLabel: 'FLAC 1000kbps',
        referer: `${baseUrl}/`,
      });

      const ajaxRequests = requests.filter(
        (item) => item.pathname === '/ajax.php',
      );
      assert.deepEqual(
        ajaxRequests.map((item) => item.query.get('act')),
        ['search', 'getUrl', 'search', 'getUrl'],
      );
      assert.deepEqual(
        ajaxRequests
          .filter((item) => item.query.get('act') === 'getUrl')
          .map((item) => [
            item.form.get('sign'),
            item.form.get('time'),
            item.form.get('format'),
            item.form.get('bitrate'),
          ]),
        [
          ['old-sign', '1000', 'flac', '1000'],
          ['new-sign', '2000', 'flac', '1000'],
        ],
      );
      assert.equal(
        requests.filter(
          (item) => item.method === 'GET' && item.pathname === '/',
        ).length,
        1,
        '刷新搜索应复用首页 Cookie，不能重新走首页',
      );
    },
  );
});

test('flac：HTTP 500 按 1 秒退避重试一次后成功；业务错误码不重试', async () => {
  let searchPosts = 0;
  await withMockServer(
    async (request, res) => {
      if (request.method === 'GET' && request.pathname === '/') {
        sendText(res, 200, '<html>retry</html>', {
          'set-cookie': 'sid=retry; Path=/',
        });
        return;
      }
      if (
        request.method === 'POST' &&
        request.pathname === '/ajax.php' &&
        request.query.get('act') === 'search'
      ) {
        searchPosts += 1;
        if (searchPosts === 1) {
          sendJson(res, 500, { detail: '临时故障' });
          return;
        }
        sendJson(res, 200, {
          code: 0,
          data: { list: [flacTrackFixture({ id: 'retry-1', pic_url: '' })] },
        });
        return;
      }
      sendJson(res, 404, { detail: 'not found' });
    },
    async ({ baseUrl, requests }) => {
      const source = {
        id: 'src-flac-retry',
        name: '重试源',
        type: 'flac',
        baseUrl,
      };
      const { tracks, errors } = await searchAll([source], '晴天', {
        timeoutMs: 5000,
      });
      assert.deepEqual(errors, []);
      assert.equal(tracks.length, 1);
      assert.equal(tracks[0].id, 'retry-1');
      assert.equal(searchPosts, 2);
      const posts = requests.filter(
        (item) => item.pathname === '/ajax.php' && item.query.get('act') === 'search',
      );
      const gap = posts[1].at - posts[0].at;
      assert.ok(gap >= 900, `重试退避低于 1 秒：${gap}ms`);
      assert.equal(
        requests.filter(
          (item) => item.method === 'GET' && item.pathname === '/',
        ).length,
        1,
      );
    },
  );

  resetGdRateLimit();
  let businessPosts = 0;
  await withMockServer(
    async (request, res) => {
      if (request.method === 'GET' && request.pathname === '/') {
        sendText(res, 200, '<html>business</html>');
        return;
      }
      if (
        request.method === 'POST' &&
        request.pathname === '/ajax.php' &&
        request.query.get('act') === 'search'
      ) {
        businessPosts += 1;
        sendJson(res, 200, { code: 400, msg: '签到已失效' });
        return;
      }
      sendJson(res, 404, { detail: 'not found' });
    },
    async ({ baseUrl }) => {
      const source = {
        id: 'src-flac-business',
        name: '业务源',
        type: 'flac',
        baseUrl,
      };
      const { tracks, errors } = await searchAll([source], '晴天', {
        timeoutMs: 3000,
      });
      assert.deepEqual(tracks, []);
      assert.deepEqual(errors, ['业务源：签到已失效']);
      assert.equal(businessPosts, 1, 'code=400 不应触发重试');
    },
  );
});

test('GD：搜索解析 artist 数组/字符串、请求头、源信息与 key 唯一性', async () => {
  await withMockServer(
    async (request, res) => {
      if (
        request.method === 'GET' &&
        request.pathname === '/api.php' &&
        request.query.get('types') === 'search'
      ) {
        sendJson(res, 200, [
          {
            id: '186016',
            name: '晴天',
            artist: ['周杰伦'],
            album: '叶惠美',
            pic_url: 'https://img.example.test/cover.jpg',
            pic_id: 'cover-1',
            duration: '269',
          },
          {
            id: '186017',
            name: '七里香',
            artist: ['周杰伦', '方文山'],
            album: '七里香',
            pic_url: 'https://img.example.test/cover2.jpg',
            pic_id: 'cover-2',
            duration: 269000,
          },
          {
            id: 186018,
            name: '无封面',
            artist: '周杰伦',
            album: '',
            pic_url: 'https://img.example.test/cover3.jpg',
            pic_id: '',
            duration: '03:45',
          },
          { id: '' },
          null,
        ]);
        return;
      }
      sendJson(res, 404, { detail: 'not found' });
    },
    async ({ baseUrl, requests }) => {
      const source = {
        id: 'src-gd-1',
        name: ' 我的 GD ',
        type: 'gd',
        baseUrl,
        token: ' secret-token-123 ',
        gdSource: 'netease',
      };
      const { tracks, errors } = await searchAll([source], ' 晴天 ', {
        fetchImpl: fetch,
        timeoutMs: 3000,
        gdLimits: FAST_GD_LIMITS,
      });
      assert.deepEqual(errors, []);
      assert.equal(tracks.length, 3);
      const [first, second, third] = tracks;

      assert.ok(first.key.startsWith('src-gd-1|gd:netease:186016:'));
      assert.equal(first.sourceId, 'src-gd-1');
      assert.equal(first.sourceKind, 'gd');
      assert.equal(first.sourceLabel, '我的 GD');
      assert.equal(first.sourceDetail, 'netease · 127.0.0.1');
      assert.equal(first.id, '186016');
      assert.equal(first.name, '晴天');
      assert.equal(first.artist, '周杰伦');
      assert.equal(first.album, '叶惠美');
      assert.equal(first.picUrl, 'https://img.example.test/cover.jpg');
      assert.equal(first.picId, 'cover-1');
      assert.equal(first.coverUrl, 'https://img.example.test/cover.jpg');
      assert.equal(first.durationMs, 269000);
      assert.equal(first.keyword, '晴天');
      assert.equal(first.time, 0);
      assert.equal(first.sign, '');
      assert.equal(first.apiBase, `${baseUrl}/api.php`);
      assert.equal(first.apiToken, 'secret-token-123');
      assert.equal(first.gdSource, 'netease');
      assert.deepEqual(first.options, []);
      assert.equal(first.qualitySummary, '无损优先 · 取链确认');

      assert.equal(second.artist, '周杰伦 / 方文山');
      assert.equal(second.durationMs, 269000);
      assert.equal(second.id, '186017');
      assert.equal(third.id, '186018');
      assert.equal(third.artist, '周杰伦');
      assert.equal(third.durationMs, 225000);
      assert.equal(third.album, '');
      assert.ok(third.key.startsWith('src-gd-1|gd:netease:186018:'));

      const searchRequests = requests.filter(
        (item) => item.pathname === '/api.php' && item.query.get('types') === 'search',
      );
      assert.equal(searchRequests.length, 1);
      const searchRequest = searchRequests[0];
      assert.equal(searchRequest.query.get('types'), 'search');
      assert.equal(searchRequest.query.get('source'), 'netease');
      assert.equal(searchRequest.query.get('name'), '晴天');
      assert.equal(searchRequest.query.get('count'), '20');
      assert.equal(searchRequest.query.get('pages'), '1');
      assert.equal(searchRequest.headers.authorization, 'Bearer secret-token-123');
      assert.equal(searchRequest.headers.referer, 'https://music.gdstudio.xyz/');
      assert.equal(searchRequest.headers.origin, 'https://music.gdstudio.xyz');
      assert.match(searchRequest.headers['user-agent'], /Windows NT 10\.0/);
      assert.match(searchRequest.headers.accept, /application\/json/);
      assert.ok(!searchRequest.search.includes('secret-token-123'));

      const unnamed = normalizeSource({
        id: 'src-gd-2',
        baseUrl: `${baseUrl}/`,
        type: 'gd',
        gdSource: 'joox',
      });
      const secondResult = await searchAll([unnamed], '晴天', {
        fetchImpl: fetch,
        timeoutMs: 3000,
        gdLimits: FAST_GD_LIMITS,
      });
      assert.deepEqual(secondResult.errors, []);
      assert.equal(secondResult.tracks.length, 3);
      assert.equal(secondResult.tracks[0].sourceLabel, 'GD 兼容接口');
      assert.equal(secondResult.tracks[0].sourceDetail, 'joox · 127.0.0.1');
      assert.ok(secondResult.tracks[0].key.startsWith('src-gd-2|gd:joox:186016:'));
      assert.equal(secondResult.tracks[0].apiToken, '');
      const allKeys = [...tracks, ...secondResult.tracks].map((track) => track.key);
      assert.equal(new Set(allKeys).size, allKeys.length);
      const jooxRequest = requests[requests.length - 1];
      assert.equal(jooxRequest.query.get('source'), 'joox');
      assert.equal(jooxRequest.headers.authorization, undefined);
    },
  );
});

test('GD 取链：三种音质精确 br 回退顺序与统一错误', async () => {
  await withMockServer(
    async (request, res) => {
      if (
        request.method === 'GET' &&
        request.pathname === '/api.php' &&
        request.query.get('types') === 'url'
      ) {
        sendJson(res, 200, { url: '', detail: '没有可用地址' });
        return;
      }
      sendJson(res, 404, { detail: 'not found' });
    },
    async ({ baseUrl, requests }) => {
      const track = {
        sourceKind: 'gd',
        gdSource: 'netease',
        id: 'song-1',
        apiBase: `${baseUrl}/api.php`,
        apiToken: 'tok-url',
        keyword: '晴天',
      };
      const cases = [
        [ONLINE_QUALITY.LOSSLESS, ['999', '740', '320', '128']],
        [ONLINE_QUALITY.MP3, ['320', '128', '999', '740']],
        [ONLINE_QUALITY.SMALL, ['128', '320', '999', '740']],
      ];
      for (const [quality, expectedBrs] of cases) {
        const before = requests.length;
        await assert.rejects(
          resolveTrack(track, {
            quality,
            fetchImpl: fetch,
            timeoutMs: 2000,
            gdLimits: FAST_GD_LIMITS,
          }),
          (error) => {
            assert.equal(error.message, '没有可用音质');
            return true;
          },
        );
        const batch = requests.slice(before);
        assert.deepEqual(
          batch.map((item) => item.query.get('br')),
          expectedBrs,
        );
        for (const item of batch) {
          assert.equal(item.query.get('types'), 'url');
          assert.equal(item.query.get('source'), 'netease');
          assert.equal(item.query.get('id'), 'song-1');
          assert.equal(item.headers.authorization, 'Bearer tok-url');
          assert.equal(item.headers.referer, 'https://music.gdstudio.xyz/');
          assert.equal(item.headers.origin, 'https://music.gdstudio.xyz');
        }
      }
      assert.equal(requests.length, 12);
    },
  );
});

test('GD 取链：协议相对/绝对路径、格式识别与 size', async () => {
  await withMockServer(
    async (request, res) => {
      if (
        request.method === 'GET' &&
        request.pathname === '/api.php' &&
        request.query.get('types') === 'url'
      ) {
        const br = request.query.get('br');
        if (br === '999') {
          sendJson(res, 200, {
            url: '/media/track.flac',
            br: 999,
            size: '30000000',
          });
          return;
        }
        if (br === '320') {
          sendJson(res, 200, {
            url: '//cdn.example.test/song.m4a',
            br: 320,
            size: 8000000,
          });
          return;
        }
        if (br === '128') {
          sendJson(res, 200, {
            url: '/media/tiny.mp3',
            br: 128,
            size: 3000000,
          });
          return;
        }
      }
      sendJson(res, 404, { detail: 'not found' });
    },
    async ({ baseUrl, requests }) => {
      const track = {
        sourceKind: 'gd',
        gdSource: 'netease',
        id: 'song-2',
        apiBase: `${baseUrl}/api.php`,
        apiToken: '',
        keyword: '晴天',
      };
      const options = {
        fetchImpl: fetch,
        timeoutMs: 2000,
        gdLimits: FAST_GD_LIMITS,
      };

      const lossless = await resolveTrack(track, {
        ...options,
        quality: ONLINE_QUALITY.LOSSLESS,
      });
      assert.deepEqual(lossless, {
        url: `${baseUrl}/media/track.flac`,
        format: 'flac',
        bitrate: 999,
        sizeBytes: 30000000,
        qualityLabel: 'FLAC 999kbps',
        referer: '',
      });

      const mp3 = await resolveTrack(track, {
        ...options,
        quality: ONLINE_QUALITY.MP3,
      });
      assert.deepEqual(mp3, {
        url: 'https://cdn.example.test/song.m4a',
        format: 'm4a',
        bitrate: 320,
        sizeBytes: 8000000,
        qualityLabel: 'M4A 320kbps',
        referer: '',
      });

      const small = await resolveTrack(track, {
        ...options,
        quality: ONLINE_QUALITY.SMALL,
      });
      assert.deepEqual(small, {
        url: `${baseUrl}/media/tiny.mp3`,
        format: 'mp3',
        bitrate: 128,
        sizeBytes: 3000000,
        qualityLabel: 'MP3 128kbps',
        referer: '',
      });

      assert.deepEqual(
        requests.map((item) => item.query.get('br')),
        ['999', '320', '128'],
      );
    },
  );
});

test('GD 取链：HTTP 429 返回可读限速错误', async () => {
  await withMockServer(
    async (request, res) => {
      if (request.pathname === '/api.php' && request.query.get('types') === 'url') {
        sendJson(
          res,
          429,
          { detail: 'too many requests' },
          { 'retry-after': '30' },
        );
        return;
      }
      sendJson(res, 404, { detail: 'not found' });
    },
    async ({ baseUrl, requests }) => {
      const track = {
        sourceKind: 'gd',
        gdSource: 'netease',
        id: 'song-429',
        apiBase: `${baseUrl}/api.php`,
        apiToken: 'tok-429',
      };
      await assert.rejects(
        resolveTrack(track, {
          quality: ONLINE_QUALITY.LOSSLESS,
          fetchImpl: fetch,
          timeoutMs: 2000,
          gdLimits: FAST_GD_LIMITS,
        }),
        (error) => {
          assert.equal(
            error.message,
            'GD 兼容接口限速（HTTP 429），请稍后再试',
          );
          return true;
        },
      );
      assert.deepEqual(
        requests.map((item) => item.query.get('br')),
        ['999', '740', '320', '128'],
      );
      assert.equal(requests.length, 4);
    },
  );
});

test('searchAll：并发、配置顺序、部分失败、空地址与禁用跳过', async () => {
  let slowFinished = false;
  let fastArrivedWhileSlowPending = false;
  await withMockServer(
    async (request, res) => {
      if (
        request.method !== 'GET' ||
        request.pathname !== '/api.php' ||
        request.query.get('types') !== 'search'
      ) {
        sendJson(res, 404, { detail: 'not found' });
        return;
      }
      const source = request.query.get('source');
      if (source === 'slow') {
        await new Promise((resolve) => setTimeout(resolve, 100));
        slowFinished = true;
        sendJson(res, 200, [
          {
            id: 'same-id',
            name: '慢歌',
            artist: ['甲'],
            album: '慢专辑',
            pic_url: 'https://img.example.test/slow.jpg',
          },
        ]);
        return;
      }
      if (source === 'fast') {
        fastArrivedWhileSlowPending = !slowFinished;
        sendJson(res, 200, [
          {
            id: 'same-id',
            name: '快歌',
            artist: '乙',
            album: '快专辑',
            pic_url: 'https://img.example.test/fast.jpg',
          },
        ]);
        return;
      }
      if (source === 'bad-detail') {
        sendJson(res, 200, { detail: '上游炸了' });
        return;
      }
      if (source === 'bad-500') {
        sendJson(res, 500, { message: '服务异常' });
        return;
      }
      if (source === 'disabled') {
        sendJson(res, 200, [{ id: 'disabled-id', name: '不应出现' }]);
        return;
      }
      sendJson(res, 404, { detail: 'unknown source' });
    },
    async ({ baseUrl, requests }) => {
      const sources = [
        {
          id: 'src-slow',
          name: ' 慢源 ',
          type: 'gd',
          baseUrl: `${baseUrl}/`,
          token: 'tok-slow-secret',
          gdSource: 'slow',
        },
        {
          id: 'src-bad-detail',
          name: '坏源',
          type: 'gd',
          baseUrl,
          token: 'tok-bad-secret',
          gdSource: 'bad-detail',
        },
        {
          id: 'src-bad-500',
          name: '   ',
          type: 'gd',
          baseUrl,
          token: 'tok-bad500-secret',
          gdSource: 'bad-500',
        },
        {
          id: 'src-fast',
          name: '快源',
          type: 'gd',
          baseUrl,
          token: 'tok-fast-secret',
          gdSource: 'fast',
        },
        {
          id: 'src-disabled',
          name: '禁用源',
          type: 'gd',
          baseUrl,
          token: 'tok-disabled-secret',
          gdSource: 'disabled',
          enabled: false,
        },
        {
          id: 'src-empty',
          name: '空地址源',
          type: 'gd',
          baseUrl: '   ',
          token: 'tok-empty-secret',
          gdSource: 'slow',
        },
      ];
      const logs = [];
      const logger = { warn: (message) => logs.push(String(message)) };
      const { tracks, errors } = await searchAll(sources, ' 晴天 ', {
        fetchImpl: fetch,
        timeoutMs: 3000,
        gdLimits: FAST_GD_LIMITS,
        neteaseApiBase: baseUrl,
        logger,
      });

      assert.deepEqual(errors, [
        '坏源：上游炸了',
        '未命名连接：HTTP 500：服务异常',
        '空地址源：接口地址为空',
      ]);
      assert.deepEqual(
        tracks.map((track) => track.name),
        ['慢歌', '快歌'],
      );
      assert.equal(fastArrivedWhileSlowPending, true, '不同源应并发搜索');
      assert.equal(tracks[0].sourceId, 'src-slow');
      assert.equal(tracks[1].sourceId, 'src-fast');
      assert.equal(tracks[0].sourceLabel, '慢源');
      assert.equal(tracks[0].sourceDetail, 'slow · 127.0.0.1');
      assert.equal(tracks[1].sourceLabel, '快源');
      assert.equal(tracks[1].sourceDetail, 'fast · 127.0.0.1');
      assert.equal(tracks[0].id, 'same-id');
      assert.equal(tracks[1].id, 'same-id');
      assert.notEqual(tracks[0].key, tracks[1].key);
      assert.ok(tracks[0].key.startsWith('src-slow|'));
      assert.ok(tracks[1].key.startsWith('src-fast|'));
      assert.equal(tracks[0].qualitySummary, '无损优先 · 取链确认');

      const searchRequests = requests.filter(
        (item) => item.pathname === '/api.php' && item.query.get('types') === 'search',
      );
      assert.equal(searchRequests.length, 4);
      assert.deepEqual(
        searchRequests.map((item) => item.query.get('source')).sort(),
        ['bad-500', 'bad-detail', 'fast', 'slow'],
      );
      assert.ok(
        searchRequests.every((item) => item.query.get('source') !== 'disabled'),
        '禁用源不应发起请求',
      );
      const sensitive = [
        'tok-slow-secret',
        'tok-bad-secret',
        'tok-bad500-secret',
        'tok-fast-secret',
        'tok-disabled-secret',
        'tok-empty-secret',
      ];
      const logText = logs.join('\n');
      for (const token of sensitive) {
        assert.ok(!logText.includes(token), '日志不应包含令牌');
      }
    },
  );
});

test('searchAll：空关键字、无启用源与全部禁用', async () => {
  let fetchCalls = 0;
  const forbiddenFetch = async () => {
    fetchCalls += 1;
    throw new Error('不应发起网络请求');
  };
  const noEnabled = {
    tracks: [],
    errors: ['还没有启用任何在线连接：请到 设置 → 在线音乐源 添加或启用'],
  };
  const emptyKeyword = { tracks: [], errors: ['请输入歌名或歌手'] };

  assert.deepEqual(
    await searchAll([], '晴天', { fetchImpl: forbiddenFetch }),
    noEnabled,
  );
  assert.deepEqual(
    await searchAll(
      [
        {
          id: 'src-off',
          name: '关掉的源',
          type: 'gd',
          baseUrl: 'https://offline.example',
          enabled: false,
        },
      ],
      '晴天',
      { fetchImpl: forbiddenFetch },
    ),
    noEnabled,
  );
  assert.deepEqual(
    await searchAll(
      [{ id: 'src-empty', name: '空地址', type: 'gd', baseUrl: '   ' }],
      '晴天',
      { fetchImpl: forbiddenFetch },
    ),
    noEnabled,
  );
  assert.deepEqual(
    await searchAll(
      [
        {
          id: 'src-valid',
          name: '有效源',
          type: 'gd',
          baseUrl: 'https://offline.example',
        },
      ],
      '   ',
      { fetchImpl: forbiddenFetch },
    ),
    emptyKeyword,
  );
  assert.deepEqual(
    await searchAll([], '   ', { fetchImpl: forbiddenFetch }),
    emptyKeyword,
  );
  assert.equal(fetchCalls, 0);
});

test('testSources：仅启用项、晴天轻查询、GD count=1 与结果文案', async () => {
  await withMockServer(
    async (request, res) => {
      if (request.method === 'GET' && request.pathname === '/') {
        sendText(res, 200, '<html>test sources</html>', {
          'set-cookie': 'sid=test-source; Path=/',
        });
        return;
      }
      if (
        request.method === 'POST' &&
        request.pathname === '/ajax.php' &&
        request.query.get('act') === 'search'
      ) {
        sendJson(res, 200, {
          code: 0,
          data: { list: [flacTrackFixture({ id: 'test-flac', pic_url: '' })] },
        });
        return;
      }
      if (
        request.method === 'GET' &&
        request.pathname === '/api.php' &&
        request.query.get('types') === 'search'
      ) {
        const source = request.query.get('source');
        if (source === 'good') {
          sendJson(res, 200, [
            {
              id: 'test-gd',
              name: '测试曲',
              artist: ['甲'],
              album: '测试专辑',
              pic_url: 'https://img.example.test/test.jpg',
            },
          ]);
          return;
        }
        if (source === 'bad') {
          sendJson(res, 200, { detail: '测试失败原因' });
          return;
        }
        if (source === 'disabled') {
          sendJson(res, 200, [{ id: 'disabled-id', name: '不应出现' }]);
          return;
        }
      }
      sendJson(res, 404, { detail: 'not found' });
    },
    async ({ baseUrl, requests }) => {
      const sources = [
        {
          id: 'src-test-flac',
          name: '酷我测试',
          type: 'flac',
          baseUrl,
        },
        {
          id: 'src-test-good',
          name: 'GD 测试',
          type: 'gd',
          baseUrl,
          token: ' test-token-gd ',
          gdSource: 'good',
        },
        {
          id: 'src-test-bad',
          name: '坏连接',
          type: 'gd',
          baseUrl,
          gdSource: 'bad',
        },
        {
          id: 'src-test-blank',
          name: '空地址连接',
          type: 'gd',
          baseUrl: '',
        },
        {
          id: 'src-test-disabled',
          name: '禁用测试',
          type: 'gd',
          baseUrl,
          gdSource: 'disabled',
          enabled: false,
        },
      ];
      const options = {
        fetchImpl: fetch,
        timeoutMs: 3000,
        gdLimits: FAST_GD_LIMITS,
      };
      const results = await testSources(sources, options);
      assert.equal(results.length, 4);
      assert.deepEqual(
        results.map((item) => item.id),
        [
          'src-test-flac',
          'src-test-good',
          'src-test-bad',
          'src-test-blank',
        ],
      );
      for (const item of results) {
        assert.deepEqual(Object.keys(item).sort(), [
          'id',
          'message',
          'name',
          'ok',
        ]);
      }
      assert.deepEqual(results[0], {
        id: 'src-test-flac',
        name: '酷我测试',
        ok: true,
        message: '可用（返回 1 条）',
      });
      assert.deepEqual(results[1], {
        id: 'src-test-good',
        name: 'GD 测试',
        ok: true,
        message: '可用（返回 1 条）',
      });
      assert.deepEqual(results[2], {
        id: 'src-test-bad',
        name: '坏连接',
        ok: false,
        message: '失败（测试失败原因）',
      });
      assert.deepEqual(results[3], {
        id: 'src-test-blank',
        name: '空地址连接',
        ok: false,
        message: '失败（接口地址为空）',
      });

      const flacSearchRequests = requests.filter(
        (item) => item.pathname === '/ajax.php' && item.query.get('act') === 'search',
      );
      assert.equal(flacSearchRequests.length, 1);
      assert.equal(flacSearchRequests[0].form.get('keyword'), '晴天');
      assert.equal(flacSearchRequests[0].form.get('platform'), 'kuwo');
      assert.equal(flacSearchRequests[0].form.get('page'), '1');
      assert.equal(flacSearchRequests[0].form.get('size'), '20');
      assert.match(flacSearchRequests[0].headers.cookie, /sid=test-source/);

      const gdSearchRequests = requests.filter(
        (item) => item.pathname === '/api.php' && item.query.get('types') === 'search',
      );
      assert.equal(gdSearchRequests.length, 2);
      const goodRequest = gdSearchRequests.find(
        (item) => item.query.get('source') === 'good',
      );
      const badRequest = gdSearchRequests.find(
        (item) => item.query.get('source') === 'bad',
      );
      assert.equal(goodRequest.query.get('name'), '晴天');
      assert.equal(goodRequest.query.get('count'), '1');
      assert.equal(goodRequest.query.get('pages'), '1');
      assert.equal(goodRequest.headers.authorization, 'Bearer test-token-gd');
      assert.equal(goodRequest.headers.referer, 'https://music.gdstudio.xyz/');
      assert.equal(badRequest.query.get('name'), '晴天');
      assert.equal(badRequest.query.get('count'), '1');
      assert.equal(badRequest.headers.authorization, undefined);
      assert.equal(
        requests.some((item) => item.query.get('source') === 'disabled'),
        false,
        '已禁用的连接不应发起测试请求',
      );
      assert.equal(requests.length, 4);

      assert.deepEqual(await testSources([], options), []);
      assert.deepEqual(await testSources([sources[4]], options), []);
      assert.equal(requests.length, 4, '空列表/全部禁用不应再发请求');
    },
  );
});

test('GD 限速器：小窗口等待所有 GD 请求，但不阻塞 flac 搜索', async () => {
  await withMockServer(
    async (request, res) => {
      if (request.method === 'GET' && request.pathname === '/') {
        sendText(res, 200, '<html>limit</html>', {
          'set-cookie': 'sid=limit; Path=/',
        });
        return;
      }
      if (
        request.method === 'POST' &&
        request.pathname === '/ajax.php' &&
        request.query.get('act') === 'search'
      ) {
        sendJson(res, 200, {
          code: 0,
          data: {
            list: [
              flacTrackFixture({
                id: 'limit-flac',
                name: '旁路 flac',
                pic_url: '',
                minfo: [],
              }),
            ],
          },
        });
        return;
      }
      if (
        request.method === 'GET' &&
        request.pathname === '/api.php' &&
        request.query.get('types') === 'search'
      ) {
        sendJson(res, 200, [
          {
            id: 'limit-song',
            name: '限速曲',
            artist: ['甲'],
            album: '限速专辑',
            pic_url: 'https://img.example.test/limit.jpg',
          },
        ]);
        return;
      }
      sendJson(res, 404, { detail: 'not found' });
    },
    async ({ baseUrl, requests }) => {
      const gdSource = {
        id: 'src-limit',
        name: '限速源',
        type: 'gd',
        baseUrl,
        token: 'limit-secret-token',
        gdSource: 'limit',
      };
      const flacSource = {
        id: 'src-limit-flac',
        name: '旁路 flac 源',
        type: 'flac',
        baseUrl,
      };
      const options = {
        fetchImpl: fetch,
        timeoutMs: 3000,
        gdLimits: {
          shortMax: 2,
          shortWindowMs: 220,
          longMax: 10,
          longWindowMs: 1500,
        },
      };
      for (const keyword of ['第一次', '第二次']) {
        const result = await searchAll([gdSource], keyword, options);
        assert.deepEqual(result.errors, []);
        assert.equal(result.tracks.length, 1);
      }
      const gdRequests = requests.filter(
        (item) => item.pathname === '/api.php' && item.query.get('types') === 'search',
      );
      assert.equal(gdRequests.length, 2);

      const thirdPromise = searchAll([gdSource], '第三次', options);
      const flacPromise = searchAll([flacSource], '晴天', {
        fetchImpl: fetch,
        timeoutMs: 3000,
      });
      const [thirdResult, flacResult] = await Promise.all([thirdPromise, flacPromise]);
      assert.deepEqual(thirdResult.errors, []);
      assert.deepEqual(flacResult.errors, []);
      assert.equal(thirdResult.tracks.length, 1);
      assert.equal(flacResult.tracks.length, 1);
      assert.equal(flacResult.tracks[0].name, '旁路 flac');

      const allGdRequests = requests.filter(
        (item) => item.pathname === '/api.php' && item.query.get('types') === 'search',
      );
      assert.equal(allGdRequests.length, 3);
      const flacSearchRequests = requests.filter(
        (item) => item.pathname === '/ajax.php' && item.query.get('act') === 'search',
      );
      assert.equal(flacSearchRequests.length, 1);
      const gap = allGdRequests[2].at - allGdRequests[0].at;
      assert.ok(gap >= 200, `短窗口限速未生效：${gap}ms`);
      assert.ok(
        flacSearchRequests[0].at < allGdRequests[2].at,
        'flac 搜索不应排在等待 GD 限速窗口的请求之后',
      );
    },
  );
});

test('GD 限速器：长窗口生效，resetGdRateLimit 可清空时间戳', async () => {
  await withMockServer(
    async (request, res) => {
      if (
        request.method === 'GET' &&
        request.pathname === '/api.php' &&
        request.query.get('types') === 'search'
      ) {
        sendJson(res, 200, [
          {
            id: 'long-song',
            name: '长窗曲',
            artist: ['甲'],
            album: '长窗专辑',
            pic_url: 'https://img.example.test/long.jpg',
          },
        ]);
        return;
      }
      sendJson(res, 404, { detail: 'not found' });
    },
    async ({ baseUrl, requests }) => {
      const source = {
        id: 'src-long-limit',
        name: '长窗限速源',
        type: 'gd',
        baseUrl,
        gdSource: 'long',
      };

      const resetLimits = {
        shortMax: 1,
        shortWindowMs: 400,
        longMax: 10,
        longWindowMs: 2000,
      };
      const first = await searchAll([source], '一', {
        fetchImpl: fetch,
        timeoutMs: 2000,
        gdLimits: resetLimits,
      });
      assert.deepEqual(first.errors, []);
      const firstAt = requests[0].at;
      resetGdRateLimit();
      const second = await searchAll([source], '二', {
        fetchImpl: fetch,
        timeoutMs: 2000,
        gdLimits: resetLimits,
      });
      assert.deepEqual(second.errors, []);
      const secondAt = requests[1].at;
      assert.ok(
        secondAt - firstAt < 300,
        `reset 后仍被短窗口阻塞：${secondAt - firstAt}ms`,
      );

      resetGdRateLimit();
      const longLimits = {
        shortMax: 100,
        shortWindowMs: 50,
        longMax: 2,
        longWindowMs: 180,
      };
      const before = requests.length;
      for (const keyword of ['三', '四', '五']) {
        const result = await searchAll([source], keyword, {
          fetchImpl: fetch,
          timeoutMs: 2000,
          gdLimits: longLimits,
        });
        assert.deepEqual(result.errors, []);
        assert.equal(result.tracks.length, 1);
      }
      const batch = requests.slice(before);
      assert.equal(batch.length, 3);
      const gap = batch[2].at - batch[0].at;
      assert.ok(gap >= 160, `长窗口限速未生效：${gap}ms`);
    },
  );
});

test('searchAll 网易云封面：按歌名只补全一次，公开 http 升级、本地保留', async () => {
  await withMockServer(
    async (request, res, ctx) => {
      if (
        request.method === 'GET' &&
        request.pathname === '/api.php' &&
        request.query.get('types') === 'search'
      ) {
        sendJson(res, 200, [
          {
            id: '186016',
            name: '晴天',
            artist: ['周杰伦'],
            album: '叶惠美',
            pic_id: 'pic-1',
          },
          {
            id: '186017',
            name: '七里香',
            artist: ['周杰伦'],
            album: '七里香',
            pic_id: 'pic-2',
          },
        ]);
        return;
      }
      if (request.method === 'GET' && request.pathname === '/api/cloudsearch/pc') {
        sendJson(res, 200, {
          result: {
            songs: [
              {
                id: 186016,
                al: { picUrl: 'http://p1.music.126.net/abc.jpg' },
              },
              {
                id: '186017',
                al: { picUrl: `${ctx.baseUrl}/local-cover.png?x=1` },
              },
              { id: 'unused', al: { picUrl: 'http://img.example.test/unused.jpg' } },
            ],
          },
        });
        return;
      }
      sendJson(res, 404, { detail: 'not found' });
    },
    async ({ baseUrl, requests }) => {
      const options = {
        fetchImpl: fetch,
        timeoutMs: 3000,
        coverTimeoutMs: 1000,
        gdLimits: FAST_GD_LIMITS,
        neteaseApiBase: `${baseUrl}/`,
      };
      const source = {
        id: 'src-net-cover',
        name: '网易云 GD',
        type: 'gd',
        baseUrl,
        token: 'nt-secret',
        gdSource: 'netease',
      };
      const { tracks, errors } = await searchAll([source], ' 晴天 ', options);
      assert.deepEqual(errors, []);
      assert.equal(tracks.length, 2);
      assert.equal(
        tracks[0].coverUrl,
        'https://p1.music.126.net/abc.jpg?param=300y300',
      );
      assert.equal(
        tracks[1].coverUrl,
        `${baseUrl}/local-cover.png?x=1&param=300y300`,
      );

      const cloudRequests = requests.filter(
        (item) => item.pathname === '/api/cloudsearch/pc',
      );
      assert.equal(cloudRequests.length, 1, '同一关键词只应查一次网易云封面');
      const cloudRequest = cloudRequests[0];
      assert.equal(cloudRequest.query.get('s'), '晴天');
      assert.equal(cloudRequest.query.get('type'), '1');
      assert.equal(cloudRequest.query.get('limit'), '30');
      assert.equal(cloudRequest.query.get('offset'), '0');
      assert.equal(cloudRequest.headers.referer, 'https://music.163.com/');
      assert.equal(cloudRequest.headers.authorization, undefined);
      assert.ok(!cloudRequest.search.includes('nt-secret'));

      const gdRequests = requests.filter(
        (item) => item.pathname === '/api.php' && item.query.get('types') === 'search',
      );
      assert.equal(gdRequests.length, 1);
      assert.equal(gdRequests[0].headers.authorization, 'Bearer nt-secret');

      assert.equal(await resolveCover(tracks[0], options), tracks[0].coverUrl);
      assert.equal(
        requests.filter((item) => item.pathname === '/api/cloudsearch/pc').length,
        1,
      );
    },
  );
});

test('resolveCover：JOOX 直拼、已有封面不发请求、网易云按关键词缓存与重置', async () => {
  let forbiddenFetchCalls = 0;
  const forbiddenFetch = async () => {
    forbiddenFetchCalls += 1;
    throw new Error('不应发起封面网络请求');
  };

  const jooxTrack = {
    sourceKind: 'gd',
    gdSource: 'joox',
    id: '1',
    picId: 'AbC123',
    keyword: '',
  };
  assert.equal(
    await resolveCover(jooxTrack, { fetchImpl: forbiddenFetch }),
    'https://image.joox.com/JOOXcover/0/AbC123/300',
  );
  assert.equal(
    jooxTrack.coverUrl,
    'https://image.joox.com/JOOXcover/0/AbC123/300',
  );
  assert.equal(
    await resolveCover(
      { sourceKind: 'gd', gdSource: 'joox', picId: 'bad-id' },
      { fetchImpl: forbiddenFetch },
    ),
    '',
  );
  const localPic = { picUrl: 'http://127.0.0.1:12345/local-cover.jpg' };
  assert.equal(
    await resolveCover(localPic, { fetchImpl: forbiddenFetch }),
    'http://127.0.0.1:12345/local-cover.jpg',
  );
  assert.equal(localPic.coverUrl, 'http://127.0.0.1:12345/local-cover.jpg');
  const publicPic = { picUrl: 'http://img.example.test/public.jpg' };
  assert.equal(
    await resolveCover(publicPic, { fetchImpl: forbiddenFetch }),
    'https://img.example.test/public.jpg',
  );
  const existing = {
    coverUrl: '//cdn.example.test/existing.jpg',
    picUrl: 'http://img.example.test/should-not-win.jpg',
  };
  assert.equal(
    await resolveCover(existing, { fetchImpl: forbiddenFetch }),
    'https://cdn.example.test/existing.jpg',
  );
  assert.equal(existing.coverUrl, 'https://cdn.example.test/existing.jpg');
  assert.equal(forbiddenFetchCalls, 0);

  await withMockServer(
    async (request, res, ctx) => {
      if (request.method === 'GET' && request.pathname === '/api/cloudsearch/pc') {
        sendJson(res, 200, {
          result: {
            songs: [
              {
                id: '77',
                al: { picUrl: 'http://p1.music.126.net/new.jpg' },
              },
              {
                id: 78,
                al: { picUrl: `${ctx.baseUrl}/local.png` },
              },
            ],
          },
        });
        return;
      }
      sendJson(res, 404, { detail: 'not found' });
    },
    async ({ baseUrl, requests }) => {
      const options = {
        fetchImpl: fetch,
        timeoutMs: 2000,
        coverTimeoutMs: 1000,
        neteaseApiBase: baseUrl,
      };
      const makeTrack = (id, picId) => ({
        sourceKind: 'gd',
        gdSource: 'netease',
        id,
        picId,
        keyword: '新歌',
        apiBase: `${baseUrl}/api.php`,
        apiToken: 'cover-secret-token',
      });
      const track77 = makeTrack('77', 'p77');
      const track78 = makeTrack('78', 'p78');
      const [cover77, cover78] = await Promise.all([
        resolveCover(track77, options),
        resolveCover(track78, options),
      ]);
      assert.equal(cover77, 'https://p1.music.126.net/new.jpg?param=300y300');
      assert.equal(cover78, `${baseUrl}/local.png?param=300y300`);
      assert.equal(track77.coverUrl, cover77);
      assert.equal(track78.coverUrl, cover78);
      assert.equal(requests.length, 1, '并发的同关键词请求应共用一次云搜索');
      const cloudRequest = requests[0];
      assert.equal(cloudRequest.pathname, '/api/cloudsearch/pc');
      assert.equal(cloudRequest.query.get('s'), '新歌');
      assert.equal(cloudRequest.query.get('type'), '1');
      assert.equal(cloudRequest.query.get('limit'), '30');
      assert.equal(cloudRequest.query.get('offset'), '0');
      assert.equal(cloudRequest.headers.referer, 'https://music.163.com/');
      assert.equal(cloudRequest.headers.authorization, undefined);
      assert.ok(!cloudRequest.search.includes('cover-secret-token'));

      assert.equal(await resolveCover(track77, options), cover77);
      assert.equal(requests.length, 1, '关键词缓存命中后不应重新请求');

      resetGdRateLimit();
      const refreshed = await resolveCover(makeTrack('77', 'p77'), options);
      assert.equal(refreshed, cover77);
      assert.equal(requests.length, 2, 'reset 应清空网易云封面缓存');
    },
  );
});

test('resolveCover：GD types=pic 回退使用 picId、令牌与官方来源头', async () => {
  await withMockServer(
    async (request, res) => {
      if (
        request.method === 'GET' &&
        request.pathname === '/api.php' &&
        request.query.get('types') === 'pic'
      ) {
        sendJson(res, 200, { url: '/img/fallback-cover.jpg' });
        return;
      }
      sendJson(res, 404, { detail: 'not found' });
    },
    async ({ baseUrl, requests }) => {
      const track = {
        sourceKind: 'gd',
        gdSource: 'custom',
        id: 'song-custom',
        picId: 'pic-9',
        keyword: '晴天',
        apiBase: `${baseUrl}/api.php`,
        apiToken: ' fallback-token ',
      };
      const cover = await resolveCover(track, {
        fetchImpl: fetch,
        timeoutMs: 2000,
        gdLimits: FAST_GD_LIMITS,
      });
      assert.equal(cover, `${baseUrl}/img/fallback-cover.jpg`);
      assert.equal(track.coverUrl, cover);
      assert.equal(requests.length, 1);
      const request = requests[0];
      assert.equal(request.query.get('types'), 'pic');
      assert.equal(request.query.get('source'), 'custom');
      assert.equal(request.query.get('id'), 'pic-9');
      assert.equal(request.query.get('size'), '300');
      assert.equal(request.headers.authorization, 'Bearer fallback-token');
      assert.equal(request.headers.referer, 'https://music.gdstudio.xyz/');
      assert.equal(request.headers.origin, 'https://music.gdstudio.xyz');
    },
  );
});

test('封面失败不抛错：searchAll 保留结果，网易云失败后回退 GD 并吞错', async () => {
  await withMockServer(
    async (request, res) => {
      if (
        request.method === 'GET' &&
        request.pathname === '/api.php' &&
        request.query.get('types') === 'search'
      ) {
        sendJson(res, 200, [
          {
            id: '99',
            name: '无封面',
            artist: ['某'],
            album: '某专辑',
            pic_id: 'bad-pic',
          },
        ]);
        return;
      }
      if (request.method === 'GET' && request.pathname === '/api/cloudsearch/pc') {
        sendJson(res, 500, { detail: 'cloud down' });
        return;
      }
      if (
        request.method === 'GET' &&
        request.pathname === '/api.php' &&
        request.query.get('types') === 'pic'
      ) {
        sendJson(res, 500, { detail: 'pic down' });
        return;
      }
      sendJson(res, 404, { detail: 'not found' });
    },
    async ({ baseUrl, requests }) => {
      const logs = [];
      const logger = { warn: (message) => logs.push(String(message)) };
      const options = {
        fetchImpl: fetch,
        timeoutMs: 2000,
        coverTimeoutMs: 800,
        gdLimits: FAST_GD_LIMITS,
        neteaseApiBase: baseUrl,
        logger,
      };
      const source = {
        id: 'src-cover-fail',
        name: '封面失败源',
        type: 'gd',
        baseUrl,
        token: 'cover-secret-token',
        gdSource: 'netease',
      };
      const { tracks, errors } = await searchAll([source], '阴天', options);
      assert.deepEqual(errors, []);
      assert.equal(tracks.length, 1);
      assert.equal(tracks[0].name, '无封面');
      assert.equal(tracks[0].coverUrl, '');
      assert.equal(
        requests.filter((item) => item.pathname === '/api/cloudsearch/pc').length,
        1,
      );

      const cover = await resolveCover(tracks[0], options);
      assert.equal(cover, '');
      assert.equal(tracks[0].coverUrl, '');
      assert.equal(
        requests.filter((item) => item.pathname === '/api/cloudsearch/pc').length,
        1,
        '失败映射按关键词缓存，不应重复占请求',
      );
      assert.equal(
        requests.filter((item) => item.query.get('types') === 'pic').length,
        1,
      );
      const logText = logs.join('\n');
      assert.match(logText, /在线封面/);
      assert.ok(!logText.includes('cover-secret-token'));

      assert.equal(await resolveCover(null, options), '');
      assert.equal(
        await resolveCover(
          { sourceKind: 'gd', gdSource: 'netease', id: '99', keyword: '阴天' },
          options,
        ),
        '',
      );
    },
  );
});

test('qualitySummary 随音质模式选最优项，track.key 跨次稳定', async () => {
  await withMockServer(
    async (request, res) => {
      if (request.method === 'GET' && request.pathname === '/') {
        sendText(res, 200, '<html>quality</html>', {
          'set-cookie': 'sid=quality; Path=/',
        });
        return;
      }
      if (
        request.method === 'POST' &&
        request.pathname === '/ajax.php' &&
        request.query.get('act') === 'search'
      ) {
        sendJson(res, 200, {
          code: 0,
          data: {
            list: [
              flacTrackFixture({
                id: '3001',
                pic_url: 'https://img.example.test/quality.jpg',
              }),
            ],
          },
        });
        return;
      }
      sendJson(res, 404, { detail: 'not found' });
    },
    async ({ baseUrl, requests }) => {
      const source = {
        id: 'src-quality',
        name: '音质测试源',
        type: 'flac',
        baseUrl,
      };
      const options = { fetchImpl: fetch, timeoutMs: 3000 };
      const lossless = await searchAll([source], '晴天', {
        ...options,
        quality: ONLINE_QUALITY.LOSSLESS,
      });
      const mp3 = await searchAll([source], '晴天', {
        ...options,
        quality: ONLINE_QUALITY.MP3,
      });
      const small = await searchAll([source], '晴天', {
        ...options,
        quality: ONLINE_QUALITY.SMALL,
      });
      for (const result of [lossless, mp3, small]) {
        assert.deepEqual(result.errors, []);
        assert.equal(result.tracks.length, 1);
        assert.equal(result.tracks[0].sourceId, 'src-quality');
      }
      assert.equal(lossless.tracks[0].qualitySummary, 'FLAC 2000k · 17.1 MB');
      assert.equal(mp3.tracks[0].qualitySummary, 'MP3 320k · 10.2 MB');
      assert.equal(small.tracks[0].qualitySummary, 'MP3 128k · 4.0 MB');
      const keys = [lossless, mp3, small].map((result) => result.tracks[0].key);
      assert.ok(keys[0].startsWith('src-quality|flac:3001:'));
      assert.equal(new Set(keys).size, 1, '同一源同一歌曲的 key 应稳定');
      assert.equal(
        requests.filter(
          (item) => item.method === 'GET' && item.pathname === '/',
        ).length,
        1,
        '多次搜索应共享 Cookie',
      );
    },
  );
});

test('HTTP 超时与 6MB 响应保护：返回可读错误且不泄露令牌', async () => {
  await withMockServer(
    async (request, res) => {
      if (
        request.method === 'GET' &&
        request.pathname === '/api.php' &&
        request.query.get('types') === 'search'
      ) {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
        res.write('[');
        return;
      }
      sendJson(res, 404, { detail: 'not found' });
    },
    async ({ baseUrl }) => {
      const logs = [];
      const logger = { warn: (message) => logs.push(String(message)) };
      const source = {
        id: 'src-timeout',
        name: '超时源',
        type: 'gd',
        baseUrl,
        token: 'timeout-secret-token',
        gdSource: 'timeout',
      };
      const startedAt = Date.now();
      const { tracks, errors } = await searchAll([source], '晴天', {
        fetchImpl: fetch,
        timeoutMs: 60,
        gdLimits: FAST_GD_LIMITS,
        logger,
      });
      assert.deepEqual(tracks, []);
      assert.deepEqual(errors, ['超时源：请求超时（60 ms）']);
      assert.ok(Date.now() - startedAt < 1500);
      assert.ok(!logs.join('\n').includes('timeout-secret-token'));
    },
  );

  resetGdRateLimit();
  const hugePayload = `["${'x'.repeat(6 * 1024 * 1024 + 64)}"]`;
  await withMockServer(
    async (request, res) => {
      if (
        request.method === 'GET' &&
        request.pathname === '/api.php' &&
        request.query.get('types') === 'search'
      ) {
        sendText(res, 200, hugePayload, {
          'content-type': 'application/json; charset=utf-8',
        });
        return;
      }
      sendJson(res, 404, { detail: 'not found' });
    },
    async ({ baseUrl }) => {
      const logs = [];
      const logger = { warn: (message) => logs.push(String(message)) };
      const source = {
        id: 'src-big',
        name: '大响应源',
        type: 'gd',
        baseUrl,
        token: 'big-secret-token',
        gdSource: 'big',
      };
      const { tracks, errors } = await searchAll([source], '晴天', {
        fetchImpl: fetch,
        timeoutMs: 3000,
        gdLimits: FAST_GD_LIMITS,
        logger,
      });
      assert.deepEqual(tracks, []);
      assert.deepEqual(errors, ['大响应源：响应内容过大（超过 6 MB）']);
      assert.ok(!logs.join('\n').includes('big-secret-token'));
    },
  );
});
