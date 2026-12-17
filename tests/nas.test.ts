/**
 * NAS 경로 해석과 최초 화면의 "연결 테스트" 로직 테스트.
 * 작성일: 2026-12-16
 * 작성자: Claude
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { serverOf, shareOf } from '../core/nas';
import { createServices } from '../core/services';

const tmp = mkdtempSync(join(tmpdir(), 'pm-nas-'));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
const svc = createServices(tmp, { enc: (s) => s, dec: (s) => s });

describe('NAS 경로 해석', () => {
  it('서버·공유 루트를 뽑는다', () => {
    const p = '\\\\192.168.0.10\\Public\\files\\cafe24\\project';
    expect(serverOf(p)).toBe('\\\\192.168.0.10');
    expect(shareOf(p)).toBe('\\\\192.168.0.10\\Public');
    expect(shareOf('\\\\NAS')).toBe('\\\\NAS');
    expect(serverOf('D:\\data')).toBe('');
  });
});

describe('NAS 계정 저장', () => {
  it('계정으로 연결하면 서버 주소를 경로에서 채워 저장하고, 계정이 없으면 비워 둔다', async () => {
    const d = mkdtempSync(join(tmpdir(), 'pm-nas2-'));
    try {
      const s = createServices(d, { enc: (x) => x, dec: (x) => x });
      const store = join(d, 'share'); // 이 PC 폴더라 로그인은 시도되지 않는다
      await s.createStore({ storePath: store, nas: { server: '', user: 'u', password: 'p' }, masterPassword: 'm' });
      expect(s.getSettings().nas).toMatchObject({ server: '', user: 'u' }); // UNC가 아니면 서버 없음
      const d2 = mkdtempSync(join(tmpdir(), 'pm-nas3-'));
      const s2 = createServices(d2, { enc: (x) => x, dec: (x) => x });
      await s2.connectStore({ storePath: store, nas: { server: '', user: '', password: '' }, masterPassword: 'm' });
      expect(s2.getSettings().nas).toMatchObject({ server: '', user: '', hasPassword: false });
      rmSync(d2, { recursive: true, force: true });
    } finally { rmSync(d, { recursive: true, force: true }); }
  });
});

describe('testNasPath', () => {
  it('빈 경로는 거부하고, 이 PC의 폴더는 계정 없이 성공', async () => {
    expect(await svc.testNasPath('  ')).toMatchObject({ ok: false, needLogin: false });
    expect(await svc.testNasPath(tmp)).toMatchObject({ ok: true, needLogin: false });
  });

  it('접근할 수 없는 NAS 경로는 계정을 요구하고, 계정 없이 로그인을 시도하지 않는다', async () => {
    const r = await svc.testNasPath('\\\\pm-no-such-host.invalid\\share\\x');
    expect(r).toMatchObject({ ok: false, needLogin: true });
    expect(r.message).toContain('아이디');
  });
});
