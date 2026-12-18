/**
 * Git 상태 판정과 로그인 창 실행. 명령 실행기를 가짜로 바꿔 상태별 결과를 시험한다.
 * 작성일: 2026-12-18
 * 작성자: Claude
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { gitStatus, loginScript, openCmdWindow, SAFE_REPO, type Run } from '../core/git';

const REPO = 'https://example.com/org/mod.git';
type Reply = { code?: number; stdout?: string } | 'ENOENT';

/** 명령 모양별로 응답을 정해 주는 가짜 실행기. exe 이름은 무시하고 인자로 구분한다 */
function fake(replies: { version?: Reply; list?: Reply; lsRemote?: Reply }, seen: string[][] = []): Run {
  return async (file, args) => {
    seen.push([file, ...args]);
    const key = args[0] === '--version' ? 'version' : args[0] === 'credential-manager' ? 'list' : 'lsRemote';
    const r = replies[key] ?? { code: 1 };
    if (r === 'ENOENT') throw Object.assign(new Error('not found'), { code: 'ENOENT' });
    return { code: r.code ?? 0, stdout: r.stdout ?? '', stderr: '' };
  };
}
const GIT = { version: { stdout: 'git version 2.45.1.windows.1\n' } };

describe('gitStatus', () => {
  it('git이 없으면 no-git', async () => {
    const s = await gitStatus(REPO, fake({ version: 'ENOENT' }), ['C:\\x\\git.exe']);
    expect(s).toMatchObject({ state: 'no-git', version: '', accounts: [] });
  });

  it('PATH에 없어도 기본 설치 위치에서 찾는다', async () => {
    const seen: string[][] = [];
    const run: Run = async (file, args) => {
      seen.push([file, ...args]);
      if (file === 'git') throw Object.assign(new Error('x'), { code: 'ENOENT' });
      return { code: 0, stdout: args[0] === '--version' ? 'git version 2.50.0\n' : args[0] === 'credential-manager' ? 'me\n' : 'sha\tHEAD\n', stderr: '' };
    };
    const s = await gitStatus(REPO, run, ['C:\\Program Files\\Git\\cmd\\git.exe']);
    expect(s).toMatchObject({ state: 'ok', version: '2.50.0', accounts: ['me'] });
    expect(seen.at(-1)![0]).toBe('C:\\Program Files\\Git\\cmd\\git.exe');
  });

  it('로그인 계정과 접근 가능 여부를 함께 돌려준다 (토큰은 다루지 않는다)', async () => {
    const s = await gitStatus(REPO, fake({ ...GIT, list: { stdout: 'alice\r\nbob\r\n\r\n' }, lsRemote: { code: 0 } }));
    expect(s).toMatchObject({ state: 'ok', version: '2.45.1.windows.1', accounts: ['alice', 'bob'] });
  });

  it('공개 저장소는 로그인 계정이 없어도 접근 가능', async () => {
    expect((await gitStatus(REPO, fake({ ...GIT, list: { stdout: '' }, lsRemote: { code: 0 } }))).state).toBe('ok');
  });

  it('접근이 안 될 때: 계정이 없으면 no-account, 있으면 denied', async () => {
    expect((await gitStatus(REPO, fake({ ...GIT, list: { stdout: '' }, lsRemote: { code: 128 } }))).state).toBe('no-account');
    const denied = await gitStatus(REPO, fake({ ...GIT, list: { stdout: 'alice\n' }, lsRemote: { code: 128 } }));
    expect(denied.state).toBe('denied');
    expect(denied.message).toContain('logout');
  });

  it('Git Credential Manager 명령이 없으면 no-gcm', async () => {
    expect((await gitStatus(REPO, fake({ ...GIT, list: { code: 1 }, lsRemote: { code: 128 } }))).state).toBe('no-gcm');
  });

  it('주소가 비어 있거나 형식이 잘못되면 접근 확인을 건너뛴다 (명령에 넘기지 않는다)', async () => {
    const seen: string[][] = [];
    expect((await gitStatus('  ', fake({ ...GIT, list: { stdout: 'a\n' } }, seen))).state).toBe('no-repo');
    expect((await gitStatus('--upload-pack=x', fake({ ...GIT, list: { stdout: 'a\n' } }, seen))).state).toBe('no-repo');
    expect(seen.some((c) => c.includes('ls-remote'))).toBe(false);
  });

  it('조회는 로그인 창이 뜨지 않는 옵션(--)과 함께 ls-remote 한다', async () => {
    const seen: string[][] = [];
    await gitStatus(REPO, fake({ ...GIT, list: { stdout: 'a\n' }, lsRemote: { code: 0 } }, seen));
    expect(seen.find((c) => c.includes('ls-remote'))).toEqual(['git', 'ls-remote', '--exit-code', '--', REPO, 'HEAD']);
  });
});

describe('로그인 창', () => {
  it('스크립트: 로그인 → 접근 확인 순서이고, cmd 특수문자가 든 주소는 거부한다', () => {
    const s = loginScript('C:\\Program Files\\Git\\cmd\\git.exe', REPO);
    expect(s.indexOf('github login --browser')).toBeLessThan(s.indexOf('ls-remote'));
    expect(s).toContain(`ls-remote --exit-code -- ${REPO} HEAD`);
    expect(s).toContain('chcp 65001');
    expect(s).toContain('\r\n');
    for (const bad of ['https://a.com/x&calc', 'https://a.com/x%PATH%', 'https://a.com/x"y', 'http://a.com/x', 'git@a.com:x.git']) {
      expect(SAFE_REPO.test(bad), bad).toBe(false);
      expect(() => loginScript('git', bad)).toThrow('사용할 수 없는 문자');
    }
  });

  // 공백이 든 경로에서 새 cmd 창이 스크립트를 실제로 실행하는지 (최소화·자동 종료로 띄운다)
  it.skipIf(process.platform !== 'win32')('공백이 있는 폴더의 스크립트를 새 창에서 실행한다', async () => {
    const root = mkdtempSync(join(tmpdir(), 'pm-git-'));
    const dir = join(root, 'a b');
    mkdirSync(dir);
    try {
      const marker = join(dir, 'marker.txt');
      const file = openCmdWindow('@echo off\r\necho 한글 확인> "%~dp0marker.txt"\r\n', dir, { keepOpen: false, minimized: true });
      expect(file).toContain('a b');
      for (let i = 0; i < 40 && !existsSync(marker); i++) await new Promise((r) => setTimeout(r, 250));
      expect(existsSync(marker)).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  });
});
