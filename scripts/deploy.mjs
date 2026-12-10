// scripts/deploy.mjs — 배포: 테스트 → 로컬 빌드 → dist를 Vercel CLI로 올린다 (npm run deploy)
// 사용자가 모은 이미지(public/assets)는 git에 올리지 않아서(CLAUDE.md) GitHub 연동 배포에는 빠진다.
// 그래서 이미지가 들어간 로컬 빌드 결과(dist)를 직접 올린다. GitHub 연동 배포는 켜지 않는다(이미지 없는 판으로 덮어쓴다).
// 처음 한 번: npx vercel login 후 실행하면 프로젝트를 만들거나 고르는 질문이 나온다.
// 그 연결 정보(.vercel)를 루트에 보관해 두고 다음부터는 묻지 않는다 (빌드할 때 dist가 비워지므로).
import { execSync } from 'node:child_process';
import { cpSync, existsSync, rmSync } from 'node:fs';

const VERCEL = 'vercel@68.9.0';
const run = (cmd) => execSync(cmd, { stdio: 'inherit' });

run('npm test');
run('npm run build');
if (existsSync('.vercel')) cpSync('.vercel', 'dist/.vercel', { recursive: true });
// vercel link가 dist에 만드는 토큰 파일 등은 올리지 않는다
for (const f of ['dist/.env.local', 'dist/.gitignore']) rmSync(f, { force: true });
run(`npx --yes ${VERCEL} deploy dist --prod`);
if (existsSync('dist/.vercel')) cpSync('dist/.vercel', '.vercel', { recursive: true });
