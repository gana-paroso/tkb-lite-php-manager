/**
 * VSCode 실행. 폴더 또는 파일(php.ini)을 연다.
 * 작성일: 2026-12-15
 * 작성자: Claude
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { log } from './log';

/** VSCode로 두 파일을 비교(diff) 화면으로 연다 */
export function openDiffInVscode(vscodePath: string, left: string, right: string): void {
  if (!vscodePath || !existsSync(vscodePath)) throw new Error('설정에서 VSCode 경로(Code.exe)를 지정하세요.');
  const child = spawn(vscodePath, ['--diff', left, right], { detached: true, stdio: 'ignore' });
  child.on('error', (e) => log.warn('VSCode 실행 실패', { error: e.message }));
  child.unref();
}

/**
 * VSCode(Code.exe)로 대상을 연다. 앱과 분리되어 실행되므로 앱을 닫아도 VSCode는 유지된다.
 * @param vscodePath 설정의 Code.exe 경로
 * @param target 열 폴더 또는 파일
 */
export function openInVscode(vscodePath: string, target: string): void {
  if (!vscodePath || !existsSync(vscodePath)) throw new Error('설정에서 VSCode 경로(Code.exe)를 지정하세요.');
  if (!target || !existsSync(target)) throw new Error(`열 대상이 없습니다: ${target || '(작업폴더 미지정)'}`);
  const child = spawn(vscodePath, [target], { detached: true, stdio: 'ignore' });
  child.on('error', (e) => log.warn('VSCode 실행 실패', { error: e.message }));
  child.unref();
}
