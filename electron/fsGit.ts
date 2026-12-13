import fs from 'node:fs';
import path from 'node:path';
import type { FsEntry, GitCommitInfo, GitStatusInfo } from '../shared/types';
import { spawnHidden } from './paths';

function runGit(cwd: string, args: string[], timeoutMs = 8000): Promise<{ code: number; stdout: string }> {
  return new Promise((resolve) => {
    const proc = spawnHidden('git', args, {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let stdout = '';
    const timer = setTimeout(() => {
      try {
        proc.kill();
      } catch {
        // ignore
      }
    }, timeoutMs);
    proc.stdout?.on('data', (d) => (stdout += d.toString('utf8')));
    proc.on('error', () => {
      clearTimeout(timer);
      resolve({ code: -1, stdout: '' });
    });
    proc.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, stdout });
    });
  });
}

export async function getGitStatus(cwd: string): Promise<GitStatusInfo> {
  if (!cwd || !fs.existsSync(cwd)) {
    return { isGitRepo: false, branch: null, ahead: 0, behind: 0, hasUpstream: false, dirtyCount: 0, repoRoot: null };
  }
  const rootRes = await runGit(cwd, ['rev-parse', '--show-toplevel']);
  if (rootRes.code !== 0) {
    return { isGitRepo: false, branch: null, ahead: 0, behind: 0, hasUpstream: false, dirtyCount: 0, repoRoot: null };
  }

  const [branchRes, statusRes, abRes] = await Promise.all([
    runGit(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']),
    runGit(cwd, ['status', '--porcelain']),
    runGit(cwd, ['rev-list', '--left-right', '--count', '@{u}...HEAD'])
  ]);

  let branch = branchRes.stdout.trim() || null;
  if (branch === 'HEAD') {
    const shaRes = await runGit(cwd, ['rev-parse', '--short', 'HEAD']);
    branch = `HEAD (${shaRes.stdout.trim()})`;
  }

  const dirtyCount = statusRes.stdout
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0).length;

  let ahead = 0;
  let behind = 0;
  let hasUpstream = false;
  if (abRes.code === 0) {
    const parts = abRes.stdout.trim().split(/\s+/);
    if (parts.length === 2) {
      hasUpstream = true;
      behind = Number.parseInt(parts[0], 10) || 0;
      ahead = Number.parseInt(parts[1], 10) || 0;
    }
  }

  return {
    isGitRepo: true,
    branch,
    ahead,
    behind,
    hasUpstream,
    dirtyCount,
    repoRoot: rootRes.stdout.trim()
  };
}

export async function getGitCommits(cwd: string, limit = 30): Promise<GitCommitInfo[]> {
  const res = await runGit(cwd, [
    'log',
    `-n${limit}`,
    '--pretty=format:%H%x1f%h%x1f%an%x1f%ad%x1f%s',
    '--date=short'
  ]);
  if (res.code !== 0) return [];
  return res.stdout
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [sha, shortSha, author, date, subject] = line.split('\x1f');
      return { sha, shortSha, author, date, subject };
    });
}

export async function getGitCommitDiff(cwd: string, sha: string): Promise<string> {
  const res = await runGit(cwd, ['show', '--stat', '--patch', sha], 12000);
  if (res.code !== 0) return '';
  return res.stdout.slice(0, 256 * 1024);
}

export async function getGitWorkingDiff(cwd: string): Promise<{
  hasChanges: boolean;
  changedCount: number;
  diff: string;
}> {
  const statusRes = await runGit(cwd, ['status', '--porcelain', '-uall'], 8000);
  if (statusRes.code !== 0) {
    return { hasChanges: false, changedCount: 0, diff: '' };
  }

  const statusLines = statusRes.stdout
    .split(/\r?\n/)
    .filter((l) => l.length >= 4);

  if (statusLines.length === 0) {
    return { hasChanges: false, changedCount: 0, diff: '' };
  }

  // tracked 변경사항 (staged + unstaged 모두 포함)
  let diffOut = '';
  const headDiff = await runGit(cwd, ['diff', 'HEAD'], 12000);
  if (headDiff.code === 0) {
    diffOut = headDiff.stdout;
  } else {
    // 아직 커밋이 없는 초기 저장소
    const [cached, unstaged] = await Promise.all([
      runGit(cwd, ['diff', '--cached'], 10000),
      runGit(cwd, ['diff'], 10000)
    ]);
    diffOut = [cached.stdout, unstaged.stdout].filter(Boolean).join('\n');
  }

  // untracked 신규 파일(??) synthetic unified diff 추가
  const untrackedPaths: string[] = [];
  for (const line of statusLines) {
    if (line.startsWith('?? ')) {
      let rel = line.slice(3).trim();
      if (rel.startsWith('"') && rel.endsWith('"')) {
        rel = rel.slice(1, -1);
      }
      if (rel) untrackedPaths.push(rel);
    }
  }

  const extraDiffs: string[] = [];
  const maxUntracked = 15;
  for (const rel of untrackedPaths.slice(0, maxUntracked)) {
    const abs = path.join(cwd, rel);
    try {
      const st = fs.statSync(abs);
      if (!st.isFile()) continue;
      const maxBytes = 64 * 1024;
      const readLen = Math.min(st.size, maxBytes);
      const fd = fs.openSync(abs, 'r');
      const buf = Buffer.alloc(readLen);
      fs.readSync(fd, buf, 0, readLen, 0);
      fs.closeSync(fd);

      let isBinary = false;
      const checkLen = Math.min(readLen, 4096);
      for (let i = 0; i < checkLen; i++) {
        if (buf[i] === 0) {
          isBinary = true;
          break;
        }
      }

      const normRel = rel.replace(/\\/g, '/');
      if (isBinary) {
        extraDiffs.push(
          `diff --git a/${normRel} b/${normRel}\nnew file mode 100644\nBinary files /dev/null and b/${normRel} differ`
        );
      } else {
        const text = buf.toString('utf8').replace(/\r\n/g, '\n');
        const textLines = text.length === 0 ? [] : text.endsWith('\n') ? text.slice(0, -1).split('\n') : text.split('\n');
        const header = `diff --git a/${normRel} b/${normRel}\nnew file mode 100644\n--- /dev/null\n+++ b/${normRel}\n@@ -0,0 +1,${textLines.length} @@`;
        const body = textLines.map((l) => `+${l}`).join('\n');
        extraDiffs.push(body ? `${header}\n${body}` : header);
      }
    } catch {
      // ignore unreadable file
    }
  }

  const combined = [diffOut.trimEnd(), ...extraDiffs].filter(Boolean).join('\n');
  return {
    hasChanges: true,
    changedCount: statusLines.length,
    diff: combined.slice(0, 256 * 1024)
  };
}

export function listDirectory(dirPath: string, showHidden = false): FsEntry[] {
  if (!dirPath || !fs.existsSync(dirPath)) return [];
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  const result: FsEntry[] = [];

  for (const ent of entries) {
    if (!showHidden && ent.name.startsWith('.')) continue;
    const full = path.join(dirPath, ent.name);
    let size = 0;
    let mtimeMs = 0;
    try {
      const st = fs.statSync(full);
      size = st.size;
      mtimeMs = st.mtimeMs;
    } catch {
      continue;
    }
    result.push({
      name: ent.name,
      path: full,
      isDir: ent.isDirectory(),
      size,
      mtimeMs,
      ext: ent.isDirectory() ? '' : path.extname(ent.name).toLowerCase()
    });
    if (result.length >= 500) break;
  }

  return result.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp']);

export function readFilePreview(filePath: string): {
  kind: 'text' | 'image' | 'binary' | 'directory';
  content: string;
  size: number;
  truncated: boolean;
  mimeType: string;
} {
  const st = fs.statSync(filePath);
  if (st.isDirectory()) {
    const entries = listDirectory(filePath, false);
    const maxItems = 14;
    const lines = entries.slice(0, maxItems).map((e) => `${e.isDir ? '📁' : '📄'} ${e.name}`);
    if (entries.length > maxItems) {
      lines.push(`… 외 ${entries.length - maxItems}개 항목`);
    }
    return {
      kind: 'directory',
      content: lines.length > 0 ? lines.join('\n') : '(비어 있는 폴더)',
      size: entries.length,
      truncated: entries.length > maxItems,
      mimeType: 'inode/directory'
    };
  }
  const ext = path.extname(filePath).toLowerCase();

  if (IMAGE_EXTS.has(ext)) {
    const mime =
      ext === '.svg'
        ? 'image/svg+xml'
        : ext === '.jpg' || ext === '.jpeg'
          ? 'image/jpeg'
          : `image/${ext.slice(1)}`;
    const buf = fs.readFileSync(filePath);
    return {
      kind: 'image',
      content: `data:${mime};base64,${buf.toString('base64')}`,
      size: st.size,
      truncated: false,
      mimeType: mime
    };
  }

  const maxBytes = 512 * 1024;
  const fd = fs.openSync(filePath, 'r');
  const readLen = Math.min(st.size, maxBytes);
  const buf = Buffer.alloc(readLen);
  fs.readSync(fd, buf, 0, readLen, 0);
  fs.closeSync(fd);

  // 간단한 바이너리 감지 (NULL 바이트 포함 여부)
  let isBinary = false;
  const checkLen = Math.min(readLen, 4096);
  for (let i = 0; i < checkLen; i++) {
    if (buf[i] === 0) {
      isBinary = true;
      break;
    }
  }

  if (isBinary) {
    return {
      kind: 'binary',
      content: '',
      size: st.size,
      truncated: false,
      mimeType: 'application/octet-stream'
    };
  }

  return {
    kind: 'text',
    content: buf.toString('utf8'),
    size: st.size,
    truncated: st.size > maxBytes,
    mimeType: 'text/plain'
  };
}
