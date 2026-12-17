/**
 * 앱 안의 로컬 API 서버. MCP 브리지(mcp/server.ts)가 이 서버로 요청을 넘긴다.
 * 127.0.0.1 임의 포트 + 매번 새로 만드는 토큰. 포트·토큰은 사용자 폴더의 api.json에만 기록한다.
 * 작성일: 2026-12-16
 * 작성자: Claude
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { join } from 'node:path';
import { log } from './log';
import { TOOL_NAMES, type ToolFn, type ToolName } from './tools';

export interface ApiHandle {
  port: number;
  token: string;
  stop(): Promise<void>;
}

const MAX_BODY = 1_000_000;

/**
 * API 서버를 시작한다.
 * @param dataDir 앱 데이터 폴더 (api.json을 여기에 쓴다)
 * @param tools 도구 구현
 */
export function startApi(dataDir: string, tools: Record<ToolName, ToolFn>): Promise<ApiHandle> {
  const token = randomBytes(32).toString('hex');
  const tokenBuf = Buffer.from(token);
  const file = join(dataDir, 'api.json');
  let port = 0;

  const send = (res: import('node:http').ServerResponse, code: number, body: unknown) => {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(body));
  };

  const server: Server = createServer((req, res) => {
    // 브라우저 페이지(Origin 있음)나 다른 호스트 이름(DNS 리바인딩)으로 들어온 요청은 거부한다
    if (req.headers.origin || req.headers.host !== `127.0.0.1:${port}`) return send(res, 403, { error: '허용되지 않은 요청입니다.' });
    const given = Buffer.from((req.headers.authorization ?? '').replace(/^Bearer /, ''));
    if (given.length !== tokenBuf.length || !timingSafeEqual(given, tokenBuf)) return send(res, 401, { error: '인증에 실패했습니다.' });
    if (req.method !== 'POST' || req.url !== '/call') return send(res, 404, { error: '알 수 없는 요청입니다.' });

    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) { send(res, 413, { error: '요청이 너무 큽니다.' }); req.destroy(); } else chunks.push(c);
    });
    req.on('end', async () => {
      if (res.writableEnded) return;
      try {
        const { tool, args } = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { tool: string; args?: Record<string, unknown> };
        if (!TOOL_NAMES.includes(tool as ToolName)) return send(res, 400, { error: `알 수 없는 도구: ${tool}` });
        send(res, 200, { ok: true, data: await tools[tool as ToolName](args ?? {}) });
      } catch (e) {
        // 도구가 던진 오류는 그대로 안내 문구로 돌려준다 (Claude가 원인을 알 수 있게)
        send(res, 200, { ok: false, error: (e as Error).message });
      }
    });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      port = (server.address() as { port: number }).port;
      writeFileSync(file, JSON.stringify({ port, token, pid: process.pid }));
      log.info('API 서버 시작', { port });
      resolve({
        port, token,
        stop: () => new Promise((r) => { rmSync(file, { force: true }); server.close(() => r()); server.closeAllConnections(); }),
      });
    });
  });
}
