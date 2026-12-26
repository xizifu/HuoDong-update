//推送前检查：HEAD里的js/commit.json是否已经把HEAD记录为最新一条commit
//检查通过返回0，不通过返回1（供 .github/hooks/pre-push 调用）
const { execFileSync } = require('child_process');
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' });
const title = git('log', '-1', '--format=%s').trim();
//自动更新元数据的commit由GitHub工作流生成，无需检查
if (title === 'chore: update extension metadata') process.exit(0);
const parents = git('log', '-1', '--format=%P').trim().split(/\s+/).filter(Boolean);
let latest = null;
try {
    const log = JSON.parse(git('show', 'HEAD:js/commit.json'));
    latest = log && Array.isArray(log.commits) ? log.commits[0] : null;
} catch (e) { }
//post-commit钩子amend之后HEAD哈希会变化，所以这里用标题和父提交来比对
const sameParents = latest && Array.isArray(latest.parents) && latest.parents.length === parents.length && latest.parents.every((hash, i) => hash === parents[i]);
process.exit(latest && latest.title === title && sameParents ? 0 : 1);
