//每次提交commit后自动更新
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { execFileSync } from 'child_process';
//仓库根目录
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.join(__dirname, '..');

//自动更新info.json中的lastEditTime
const infoPath = path.join(rootDir, 'info.json');
const info = JSON.parse(fs.readFileSync(infoPath, 'utf8'));
const now = new Date();
const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
}).formatToParts(now);
const time = Object.fromEntries(parts.filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
info.lastEditTime = `${time.year}/${time.month}/${time.day} ${time.hour}:${time.minute}:${time.second}`;
fs.writeFileSync(infoPath, JSON.stringify(info, null, 4), 'utf8');
//终端输出，给鸟鸟看的
console.log(`本次commit提交时间: ${info.lastEditTime}`);

//自动更新commit日志，供扩展在线更新时展示新增commit信息
const commitLogPath = path.join(rootDir, 'js', 'commit.json');
//记录的最大commit数量，客户端会从中找出比本地版本更新的commit
const MAX_COMMIT_COUNT = 200;
const getCommitLog = () => {
    const format = '%H%x1f%P%x1f%cI%x1f%s%x1f%b%x1e';
    const output = execFileSync('git', ['log', `-n${MAX_COMMIT_COUNT}`, `--format=${format}`], {
        cwd: rootDir,
        encoding: 'utf8',
        maxBuffer: 10 * 1024 * 1024,
    });
    const head = execFileSync('git', ['rev-parse', 'HEAD'], {
        cwd: rootDir,
        encoding: 'utf8',
    }).trim();
    const commits = output
        .split('\x1e')
        .map(record => record.replace(/^[\r\n]+|[\r\n]+$/g, ''))
        .filter(Boolean)
        .map(record => {
            const [hash, parents, date, title, body] = record.split('\x1f');
            return {
                hash: hash.trim(),
                parents: parents.trim() ? parents.trim().split(/\s+/) : [],
                date: date.trim(),
                title: title.trim(),
                body: (body || '').trim(),
            };
        })
        //过滤掉自动更新元数据产生的commit
        .filter(commit => commit.hash && commit.title !== 'chore: update extension metadata');
    return { head, commits };
};
try {
    const commitLog = getCommitLog();
    fs.writeFileSync(
        commitLogPath,
        JSON.stringify({ generatedAt: info.lastEditTime, head: commitLog.head, commits: commitLog.commits }, null, 4),
        'utf8'
    );
    //终端输出，给鸟鸟看的
    console.log(`已更新commit.json，共${commitLog.commits.length}条commit记录`);
}
catch (e) {
    //不在git环境或缺少git命令时保留原有的commit.json，不阻塞info.json和file.json的更新
    console.log(`跳过commit.json更新：${e.message}`);
}

//自动更新file.json
//二进制文件直接使用实际字节数，文本文件统一按照Windows CRLF计算，以此统一不同环境下生成的file.json里面的可编辑文件的size计算
const getFileSize = filePath => {
    const buffer = fs.readFileSync(filePath);
    if (buffer.includes(0)) return buffer.length;
    const content = buffer.toString('utf8');
    return Buffer.byteLength(content.replace(/\r?\n/g, '\r\n'), 'utf8');
};
const walkFiles = dir => {
    let result = [];
    //排除目录/文件
    const ignoreNames = new Set(['.git', '.github', 'node_modules', 'update_temp', 'update_backup']);
    const ignoreFiles = new Set(['info.json', 'js/file.json', '.gitattributes']);
    for (const name of fs.readdirSync(dir)) {
        if (ignoreNames.has(name)) continue;
        const fullPath = path.join(dir, name);
        const stat = fs.statSync(fullPath);
        if (stat.isDirectory()) result.push(...walkFiles(fullPath));
        else if (stat.isFile()) {
            const relativePath = path.relative(rootDir, fullPath).replace(/\\/g, '/');
            if (ignoreFiles.has(relativePath)) continue;
            result.push({
                path: relativePath,
                size: getFileSize(fullPath),
            });
        }
    }
    return result;
};
const files = walkFiles(rootDir).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
const fileJsonPath = path.join(rootDir, 'js', 'file.json');
fs.writeFileSync(fileJsonPath, JSON.stringify({ files }, null, 4), 'utf8');
//终端输出，给鸟鸟看的
console.log(`已更新file.json，共${files.length}个文件`);
