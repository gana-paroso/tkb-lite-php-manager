/**
 * Claude용 MCP 서버(stdio). 비밀정보가 없는 얇은 브리지로, 실행 중인 PHP Manager 앱의 로컬 API로 요청을 넘긴다.
 * 앱이 꺼져 있으면 "앱을 먼저 실행하세요"를 돌려준다.
 * 작성일: 2026-12-16
 * 작성자: Claude
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const dataDir = process.env.PM_DATA_DIR ?? join(process.env.APPDATA ?? '', 'php-manager');
const NOT_RUNNING = 'PHP Manager 앱이 실행 중이 아닙니다. 앱을 먼저 실행한 뒤 다시 시도하세요.';

/** 앱 API 호출. 실패하면 사람이 읽을 수 있는 문구의 Error를 던진다 */
async function callApp(tool: string, args: Record<string, unknown>): Promise<unknown> {
  let info: { port: number; token: string };
  try { info = JSON.parse(readFileSync(join(dataDir, 'api.json'), 'utf8')); } catch { throw new Error(NOT_RUNNING); }
  let res: Response;
  try {
    res = await fetch(`http://127.0.0.1:${info.port}/call`, {
      method: 'POST', headers: { Authorization: `Bearer ${info.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ tool, args }), signal: AbortSignal.timeout(180_000),
    });
  } catch (e) {
    if ((e as Error).name === 'TimeoutError') throw new Error('앱의 응답이 없습니다(시간 초과).');
    throw new Error(NOT_RUNNING); // api.json이 남아 있지만 앱이 종료된 경우
  }
  const body = (await res.json()) as { ok?: boolean; data?: unknown; error?: string };
  if (!res.ok || !body.ok) throw new Error(body.error ?? `앱 오류(${res.status})`);
  return body.data;
}

const server = new McpServer({ name: 'php-manager', version: '0.1.0' });
const projectId = z.string().describe('list_projects가 돌려준 프로젝트 id');
const paths = z.array(z.string()).min(1).max(500).describe('작업폴더 기준 상대 경로(예: "inc/db.php"). sync_status의 path를 그대로 사용');

/** 도구 하나를 등록한다. 오류는 isError 결과로 돌려준다 */
function tool(name: string, description: string, shape: z.ZodRawShape): void {
  server.registerTool(name, { description, inputSchema: shape }, async (args: Record<string, unknown>) => {
    try {
      return { content: [{ type: 'text' as const, text: JSON.stringify(await callApp(name, args), null, 2) }] };
    } catch (e) {
      return { isError: true, content: [{ type: 'text' as const, text: (e as Error).message }] };
    }
  });
}

tool('list_projects', '이 PC에 연결된 프로젝트 목록(id, 이름, 도메인, PHP 버전)을 돌려준다.', {});
tool('get_project', '프로젝트 상세: 작업폴더(localPath), 원격 루트, Claude가 다루는 DB 1개(개발DB가 있으면 개발DB, 없으면 운영DB), 이 PC의 자동승인 설정. 비밀번호는 제공되지 않는다.', { projectId });
tool('sync_status', '로컬과 서버의 변경 파일 목록. kind: mine(내가 수정), new-local(내 PC에 새 파일), theirs(서버에서 수정), new-remote(서버에 새 파일), conflict(양쪽 수정). 읽기 전용.', { projectId });
tool('sftp_upload', '파일을 서버에 업로드한다. mine/new-local 상태의 파일만 허용되며, 서버에서 수정됐거나 충돌인 파일은 거부된다(앱에서 담당자가 해결). 운영 서버에 바로 반영되므로 수정이 끝난 파일만 올린다.', { projectId, paths });
tool('sftp_download', '서버의 파일을 내려받는다. theirs/new-remote 상태의 파일만 허용되며, 내 PC에 변경이 있는 파일은 덮어쓰지 않는다.', { projectId, paths });
tool('db_execute', 'SQL을 실행한다(대상 DB는 get_project의 db). 종류(조회/데이터 변경/스키마 변경)는 앱이 판정한다. 자동승인이 꺼진 종류는 담당자가 앱에서 실행 버튼을 눌러야 하며 최대 60초 기다린 뒤 status:"pending"과 requestId를 돌려준다.', { projectId, sql: z.string().min(1).describe('실행할 SQL. 여러 문장은 ;로 구분') });
tool('db_result', 'db_execute가 pending으로 돌려준 요청의 처리 결과를 확인한다(done/rejected/expired/pending).', { projectId, requestId: z.string() });

server.connect(new StdioServerTransport()).catch((e: Error) => { process.stderr.write(`MCP 서버 시작 실패: ${e.message}\n`); process.exit(1); });
