import { lib, game, ui, get, ai, _status } from '../../../noname.js';

export let config = {
	Huodong_Update: {
		clear: true,
		name: '<button type="button">检查扩展更新</button>',
		async onclick() {
			if (this.textContent !== '检查扩展更新') return;
			const rawBase = `https://raw.githubusercontent.com/xizifu/HuoDong-update/main`;
			const saveState = async state => {
				lib.config['extension_活动武将_update_state'] = state;
				await game.promises.saveConfig('extension_活动武将_update_state', state);
			};
			const ensureDirByFile = async (base, file) => {
				const parts = file.split('/');
				parts.pop();
				if (parts.length) await game.promises.ensureDirectory(`${base}/${parts.join('/')}`);
			};
			const listFiles = async dir => {
				const result = [];
				const walk = async current => {
					const [folders, files] = await game.promises.getFileList(current);
					for (const file of files) result.push(`${current}/${file}`.replace(`${dir}/`, ''));
					for (const folder of folders) await walk(`${current}/${folder}`);
				};
				try {
					await walk(dir);
				}
				catch (e) {
					//目录不存在时认为没有文件，其余错误继续抛出
					if (e && (e.code === 'ENOENT' || /not\s*found/i.test(String(e.message)))) return [];
					throw e;
				}
				return result;
			};
			const copyFiles = async (fromDir, toDir, files) => {
				for (const file of files) {
					const data = await game.promises.readFile(`${fromDir}/${file}`);
					await ensureDirByFile(toDir, file);
					await game.promises.writeFile(data, file.includes('/') ? `${toDir}/${file.split('/').slice(0, -1).join('/')}` : toDir, file.split('/').pop());
				}
			};
			try {
				this.textContent = '检查更新中...';
				const remoteInfo = await fetch(`${rawBase}/info.json?t=${Date.now()}`).then(res => {
					if (!res.ok) throw new Error('获取远程info.json失败');
					return res.json();
				});
				if (typeof remoteInfo !== 'object' || remoteInfo === null || Array.isArray(remoteInfo)) throw new Error('远程info.json数据无效');
				const remoteTime = String(remoteInfo.lastEditTime || '');
				const localTime = String(lib.extensionPack['活动武将'].lastEditTime || '');
				const parseTime = str => {
					if (!str) return 0;
					const match = str.match(/(\d+)\/(\d+)\/(\d+)\s+(\d+):(\d+):(\d+)/);
					if (!match) return 0;
					return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5]), Number(match[6])).getTime();
				};
				//将commit的ISO时间转换为东八区时间文本
				const formatCommitTime = date => {
					const value = new Date(date);
					if (isNaN(value.getTime())) return String(date || '');
					const parts = new Intl.DateTimeFormat('zh-CN', {
						timeZone: 'Asia/Shanghai',
						year: 'numeric',
						month: '2-digit',
						day: '2-digit',
						hour: '2-digit',
						minute: '2-digit',
						second: '2-digit',
						hour12: false,
					}).formatToParts(value);
					const time = Object.fromEntries(parts.filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
					return `${time.year}/${time.month}/${time.day} ${time.hour}:${time.minute}:${time.second}`;
				};
				//按东八区解析info.json中的时间，避免本地时区不同造成偏差
				const parseTimeAsShanghai = str => {
					const match = String(str || '').match(/(\d+)\/(\d+)\/(\d+)\s+(\d+):(\d+):(\d+)/);
					if (!match) return 0;
					return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]) - 8, Number(match[5]), Number(match[6]));
				};
				//归一化 commit.json：保留机器人提交作为图节点，仅在选择展示结果时过滤
				const normalizeCommits = logData => {
					const log = Array.isArray(logData && logData.commits) ? logData.commits : [];
					return log
						.filter(item => item && typeof item === 'object' && item.hash)
						.map(item => ({
							hash: String(item.hash),
							parents: Array.isArray(item.parents) ? item.parents.map(String).filter(Boolean) : [],
							time: Date.parse(item.date) || 0,
							date: String(item.date || ''),
							title: String(item.title || ''),
							body: String(item.body || ''),
							lastEditTime: typeof item.lastEditTime === 'string' ? item.lastEditTime : '',
							isBot: String(item.title || '') === 'chore: update extension metadata',
						}))
						.sort((a, b) => b.time - a.time);
				};
				//沿所有 parents 收集祖先（包含起点自身），不只处理第一父提交
				const collectAncestors = (start, commitMap) => {
					const result = new Set();
					const stack = [start];
					while (stack.length) {
						const hash = stack.pop();
						if (!hash || result.has(hash) || !commitMap.has(hash)) continue;
						result.add(hash);
						for (const parent of commitMap.get(hash).parents) stack.push(parent);
					}
					return result;
				};
				//确定图起点：优先 logData.head；否则取“未被任何节点引用为父提交”的最新节点
				const resolveHeadHash = (logData, commits, commitMap) => {
					const head = String((logData && logData.head) || '');
					if (commitMap.has(head)) return head;
					const referenced = new Set();
					for (const item of commits) {
						for (const parent of item.parents) {
							if (parent !== item.hash) referenced.add(parent);
						}
					}
					const roots = commits.filter(item => !referenced.has(item.hash));
					const candidates = roots.length ? roots : commits;
					return candidates.reduce((best, item) => (!best || item.time > best.time ? item : best), null).hash;
				};
				const intersectSets = sets => {
					const [first, ...rest] = sets;
					if (!first) return new Set();
					const result = new Set(first);
					for (const set of rest) {
						for (const value of result) {
							if (!set.has(value)) result.delete(value);
						}
					}
					return result;
				};
				//计算待更新 Commit 列表，并返回识别模式（便于降级判断）
				//返回：{ commits, mode, exact, degraded }
				const resolveNewCommits = (logData, localEditTime) => {
					const commits = normalizeCommits(logData);
					if (!commits.length) {
						return { commits: [], mode: 'empty-log', exact: false, degraded: false };
					}
					const boundaryTime = parseTimeAsShanghai(localEditTime);
					const display = commits.filter(item => !item.isBot);
					if (!boundaryTime) {
						//本地时间缺失或格式异常：无法确认边界，明确降级为展示当前窗口内全部提交
						return { commits: display, mode: 'no-local-time', exact: false, degraded: true };
					}
					const commitMap = new Map(commits.map(item => [item.hash, item]));
					const headHash = resolveHeadHash(logData, commits, commitMap);
					const newSet = collectAncestors(headHash, commitMap);
					const finish = (mode, exact, degraded, selected) => ({
						commits: selected.filter(item => !item.isBot),
						mode,
						exact,
						degraded,
					});

					//1. 新结构：按每个提交树内 info.json 的 lastEditTime 精确匹配本地版本
					const matchedMap = new Map();
					for (const item of commits) {
						if (item.lastEditTime && parseTimeAsShanghai(item.lastEditTime) === boundaryTime && newSet.has(item.hash) && !matchedMap.has(item.hash)) {
							matchedMap.set(item.hash, item);
						}
					}
					const matched = [...matchedMap.values()];
					if (matched.length) {
						const ancestorSets = matched.map(item => collectAncestors(item.hash, commitMap));
						//匹配节点间存在祖先关系时（例如 merge 提交与其第一父提交继承同一 lastEditTime），
						//只保留最靠后的、不是其他匹配节点祖先的唯一节点
						const newest = matched.filter((item, index) => !ancestorSets.some((set, otherIndex) => otherIndex !== index && set.has(item.hash)));
						if (newest.length === 1) {
							const oldSet = collectAncestors(newest[0].hash, commitMap);
							if (oldSet.has(headHash)) return finish('exact-head', true, false, []);
							const result = commits.filter(item => newSet.has(item.hash) && !oldSet.has(item.hash));
							return finish('exact-lastEditTime', true, false, result);
						}
						//多个互不为祖先的匹配节点：不能随意挑选，只排除它们共同的祖先（任何解释下都必已安装），
						//可能多展示已安装提交，但不会漏掉真正新增的提交
						const commonOld = intersectSets(ancestorSets);
						const result = commits.filter(item => newSet.has(item.hash) && !commonOld.has(item.hash));
						return finish('ambiguous-lastEditTime', false, true, result);
					}
					//新结构（存在 lastEditTime 字段）却没有任何提交匹配本地版本：
					//说明本地版本不在当前已知提交中或元数据不完整，不猜测边界，明确降级为按时间筛选
					if (commits.some(item => item.lastEditTime)) {
						return finish('unmatched-version', false, true, display.filter(item => item.time > boundaryTime));
					}

					//2. 旧结构（无 lastEditTime）或未匹配到 lastEditTime：沿第一父链修正时间边界
					const chain = [];
					let current = headHash;
					while (commitMap.has(current) && !chain.includes(current)) {
						chain.push(current);
						current = commitMap.get(current).parents[0] || '';
					}
					const boundaryIndex = chain.findIndex(hash => commitMap.get(hash).time <= boundaryTime);
					if (boundaryIndex === -1) {
						//找不到任何不晚于本地时间的提交（窗口截断、历史断链等），按时间降级筛选
						return finish('time-filter', false, true, display.filter(item => item.time > boundaryTime));
					}
					if (boundaryIndex === 0) return finish('head-installed', false, false, []);
					//本地 info.json 的时间在提交生成前写入，已安装提交 D 自身时间晚于 boundaryTime，
					//因此边界取“<= localTime 的最新链节点 P”的下一跳（更靠后的子提交 D），
					//并排除 D 及其全部祖先（包含所有 parents 的合并历史）
					const localCandidate = chain[boundaryIndex - 1];
					const oldSet = collectAncestors(localCandidate, commitMap);
					if (oldSet.has(headHash)) return finish('time-boundary-head', false, false, []);
					const result = commits.filter(item => newSet.has(item.hash) && !oldSet.has(item.hash));
					return finish('time-boundary', false, false, result);
				};
				//带commit列表的更新确认框
				const confirmUpdateWithCommits = (title, commits) => new Promise(resolve => {
					const mask = ui.create.div(ui.window);
					mask.style.position = 'absolute';
					mask.style.left = '0';
					mask.style.top = '0';
					mask.style.width = '100%';
					mask.style.height = '100%';
					mask.style.background = 'rgba(0,0,0,0.5)';
					mask.style.zIndex = 1145141919809;
					const dialog = ui.create.div(mask);
					dialog.style.position = 'absolute';
					dialog.style.left = '50%';
					dialog.style.top = '50%';
					dialog.style.transform = 'translate(-50%, -50%)';
					dialog.style.width = 'min(720px, 90%)';
					dialog.style.maxHeight = '80%';
					dialog.style.display = 'flex';
					dialog.style.flexDirection = 'column';
					dialog.style.gap = '12px';
					dialog.style.padding = '16px';
					dialog.style.boxSizing = 'border-box';
					dialog.style.background = 'rgba(0,0,0,0.85)';
					dialog.style.borderRadius = '12px';
					dialog.style.color = 'white';
					const titleDiv = ui.create.div(dialog);
					titleDiv.style.position = 'relative';
					titleDiv.style.textAlign = 'center';
					titleDiv.style.fontSize = '22px';
					titleDiv.innerHTML = title;
					const infoDiv = ui.create.div(dialog);
					infoDiv.style.position = 'relative';
					infoDiv.style.textAlign = 'center';
					infoDiv.style.fontSize = '15px';
					infoDiv.style.opacity = '0.8';
					infoDiv.textContent = `本次更新包含 ${commits.length} 条commit（按时间从新到旧排列）`;
					const listDiv = ui.create.div(dialog);
					listDiv.style.position = 'relative';
					listDiv.style.flex = '1';
					listDiv.style.minHeight = '0';
					listDiv.style.overflowY = 'auto';
					listDiv.style.display = 'flex';
					listDiv.style.flexDirection = 'column';
					listDiv.style.gap = '10px';
					listDiv.style.padding = '8px 4px';
					listDiv.style.borderTop = '1px solid rgba(255,255,255,0.25)';
					listDiv.style.borderBottom = '1px solid rgba(255,255,255,0.25)';
					commits.forEach(commit => {
						const item = ui.create.div(listDiv);
						item.style.position = 'relative';
						item.style.padding = '8px 12px';
						item.style.border = '1px solid #999';
						item.style.borderRadius = '8px';
						item.style.background = 'rgba(0,0,0,0.35)';
						const head = ui.create.div(item);
						head.style.position = 'relative';
						head.style.display = 'flex';
						head.style.flexWrap = 'wrap';
						head.style.alignItems = 'baseline';
						head.style.gap = '8px';
						const time = ui.create.div(head);
						time.style.position = 'relative';
						time.style.fontSize = '14px';
						time.style.opacity = '0.75';
						time.style.whiteSpace = 'nowrap';
						time.textContent = formatCommitTime(commit.date);
						const name = ui.create.div(head);
						name.style.position = 'relative';
						name.style.fontSize = '17px';
						name.style.fontWeight = 'bold';
						name.style.wordBreak = 'break-word';
						name.textContent = commit.title || '（无标题）';
						if (commit.body) {
							const body = ui.create.div(item);
							body.style.position = 'relative';
							body.style.marginTop = '6px';
							body.style.fontSize = '14px';
							body.style.whiteSpace = 'pre-wrap';
							body.style.wordBreak = 'break-word';
							body.style.opacity = '0.9';
							body.textContent = commit.body;
						}
					});
					const buttons = ui.create.div(dialog);
					buttons.style.position = 'relative';
					buttons.style.display = 'flex';
					buttons.style.justifyContent = 'center';
					buttons.style.gap = '16px';
					const createButton = (text, background) => {
						const button = ui.create.div(buttons);
						button.style.position = 'relative';
						button.style.padding = '8px 24px';
						button.style.borderRadius = '8px';
						button.style.background = background;
						button.style.color = 'white';
						button.style.fontSize = '18px';
						button.style.cursor = 'pointer';
						button.style.userSelect = 'none';
						button.innerHTML = text;
						return button;
					};
					const close = result => {
						document.removeEventListener('keydown', onKeyDown);
						dialog.remove();
						mask.remove();
						resolve(result);
					};
					const onKeyDown = e => {
						if (e.key === 'Escape') close(false);
					};
					createButton('安装仓库版本', '#4caf50').onclick = () => close(true);
					createButton('取消', '#777').onclick = () => close(false);
					document.addEventListener('keydown', onKeyDown);
					mask.onclick = () => close(false);
					dialog.onclick = e => e.stopPropagation();
				});
				const remoteValue = parseTime(remoteTime);
				const localValue = parseTime(localTime);
				const updateType = remoteValue === localValue ? 0 : remoteValue > localValue ? 1 : 2;
				//检测到仓库有更新时，获取新增commit信息并展示在确认框中
				let newCommits = [];
				if (updateType === 1) {
					this.textContent = '获取更新内容中...';
					try {
						const commitLog = await fetch(`${rawBase}/js/commit.json?t=${Date.now()}`).then(res => {
							if (!res.ok) throw new Error('获取commit.json失败');
							return res.json();
						});
						const resolved = resolveNewCommits(commitLog, localTime);
						if (resolved.degraded) console.warn(`commit 列表识别进入降级模式：${resolved.mode}`);
						newCommits = resolved.commits;
					}
					catch (e) {
						//获取不到commit信息时退化为原有确认框，不影响正常更新
						console.warn(e);
					}
				}
				let confirmed;
				if (updateType === 1 && newCommits.length) {
					confirmed = await confirmUpdateWithCommits('检测到仓库有更新，是否安装仓库版本？', newCommits);
				}
				else {
					confirmed = confirm([
						'当前扩展已是最新版本，是否重新安装扩展？',
						'检测到仓库有更新，是否安装仓库版本？',
						'本地扩展比仓库版本更新，是否仍然安装仓库版本？',
					][updateType]);
				}
				if (!confirmed) {
					this.innerHTML = '<button type="button">检查扩展更新</button>';
					return;
				}
				this.textContent = '检查更新中...';
				const fileData = await fetch(`${rawBase}/js/file.json?t=${Date.now()}`).then(res => {
					if (!res.ok) throw new Error('获取file.json失败');
					return res.json();
				});
				const remoteFiles = fileData.files;
				if (!Array.isArray(remoteFiles)) throw new Error('file.json格式错误');
				const remotePaths = remoteFiles.map(item => item.path);
				let localFileData = { files: [] };
				try {
					const localFileText = await game.promises.readFileAsText('extension/活动武将/js/file.json');
					localFileData = JSON.parse(localFileText);
				}
				catch (e) { }
				const localFilesInfo = Array.isArray(localFileData.files) ? localFileData.files : [];
				const localMap = new Map(localFilesInfo.map(item => [item.path, item.size]));
				let needDownload = [];
				if (updateType === 1) {
					for (const item of remoteFiles) {
						if (!localMap.has(item.path) || localMap.get(item.path) !== item.size) needDownload.push(item.path);
					}
					//info.json和file.json保存更新时间，哪怕size一样也必须更新
					if (!needDownload.includes('info.json')) needDownload.push('info.json');
					if (!needDownload.includes('js/file.json')) needDownload.push('js/file.json');
				}
				else {
					//版本一致重装，或者本地比仓库新但仍安装仓库版本：直接全量覆盖
					needDownload = remotePaths.slice();
				}
				await saveState({
					stage: 'downloading',
					time: Date.now(),
					lastEditTime: remoteTime,
				});
				await game.promises.removeDir('extension/活动武将/update_temp').catch(() => { });
				await game.promises.removeDir('extension/活动武将/update_backup').catch(() => { });
				await game.promises.createDir('extension/活动武将/update_temp');
				//先下载到临时目录
				for (let i = 0; i < needDownload.length; i++) {
					const file = needDownload[i];
					const dir = file.split('/').slice(0, -1).join('/');
					const targetDir = dir ? `extension/活动武将/update_temp/${dir}` : 'extension/活动武将/update_temp';
					await ensureDirByFile('extension/活动武将/update_temp', file);
					this.textContent = `正在下载：${file} (${i + 1}/${needDownload.length})`;
					const res = await fetch(`${rawBase}/${file}?t=${Date.now()}`);
					if (!res.ok) throw new Error(`下载失败：${rawBase}/${file}`);
					const data = await res.arrayBuffer();
					await game.promises.writeFile(data, targetDir, file.split('/').pop());
				}
				//校验临时目录
				this.textContent = '下载完毕，校验临时目录中...';
				const tempInfoText = await game.promises.readFileAsText('extension/活动武将/update_temp/info.json');
				const tempInfo = JSON.parse(tempInfoText);
				if (String(tempInfo.lastEditTime || '') !== remoteTime) throw new Error('临时目录info.json时间校验失败');
				await saveState({
					stage: 'installing',
					time: Date.now(),
					lastEditTime: remoteTime,
				});
				//备份旧扩展
				this.textContent = '校验完毕，备份旧扩展中...';
				await game.promises.createDir('extension/活动武将/update_backup');
				const localFiles = await listFiles('extension/活动武将');
				const remoteSet = new Set(remotePaths);
				const deletedFiles = localFiles.filter(file => !remoteSet.has(file));
				for (const file of [...new Set([...needDownload, ...deletedFiles])]) {
					try {
						const data = await game.promises.readFile(`extension/活动武将/${file}`);
						await ensureDirByFile('extension/活动武将/update_backup', file);
						await game.promises.writeFile(data, file.includes('/') ? `extension/活动武将/update_backup/${file.split('/').slice(0, -1).join('/')}` : 'extension/活动武将/update_backup', file.split('/').pop());
					}
					catch (e) { }
				}
				//安装新文件，删除仓库已经不存在的多余文件
				this.textContent = '备份完毕，载入新内容中...';
				await copyFiles('extension/活动武将/update_temp', 'extension/活动武将', needDownload);
				for (const file of localFiles) {
					if (new Set(['info.json', 'js/file.json']).has(file)) continue;
					if (!remoteSet.has(file)) await game.promises.removeFile(`extension/活动武将/${file}`).catch(() => { });
				}
				//清理缓存
				this.textContent = '载入完毕，缓存清理中...';
				await game.promises.removeDir('extension/活动武将/update_temp').catch(() => { });
				await game.promises.removeDir('extension/活动武将/update_backup').catch(() => { });
				//安装完成
				this.textContent = '扩展更新完成';
				alert(`扩展更新完成！\n\n即将重启游戏`);
				delete lib.config['extension_活动武将_update_state'];
				await game.promises.saveConfig('extension_活动武将_update_state');
				game.reload();
			}
			catch (e) {
				console.error(e);
				this.textContent = '扩展更新失败';
				const state = lib.config['extension_活动武将_update_state'];
				if (state && state.stage === 'installing') {
					try {
						const backupFiles = await listFiles('extension/活动武将/update_backup');
						await copyFiles('extension/活动武将/update_backup', 'extension/活动武将', backupFiles);
					}
					catch (restoreError) {
						console.error(restoreError);
					}
				}
				await game.promises.removeDir('extension/活动武将/update_temp').catch(() => { });
				alert(`更新失败：\n${e.message || e}`);
				this.innerHTML = '<button type="button">检查扩展更新</button>';
			}
		},
	},
	HDcheckNew: {
		name: (() => {
			//孩子们，牢大在天上化为彩虹看着你们（bushi）
			const text = '点击查看更新公告';
			if (!document.getElementById('hd-rainbow-style')) {
				const style = document.createElement('style');
				style.id = 'hd-rainbow-style';
				let css = '';
				for (let i = 0; i < text.length; i++) {
					const animName = `hd_bol_author_${i}`;
					css += `@keyframes ${animName}{`;
					for (let j = 0; j <= 20; j++) {
						const r = Math.floor(Math.random() * 255);
						const g = Math.floor(Math.random() * 255);
						const b = Math.floor(Math.random() * 255);
						css += `${j * 5}%{color:rgb(${r},${g},${b});text-shadow:0 0 5px rgba(${r},${g},${b},0.8);}`;
					}
					css += `}`;
				}
				style.innerHTML = css;
				document.head.appendChild(style);
			}
			return [...text].map((ch, i) => {
				const delay = (i * 0.3).toFixed(1);
				return `<span style="display:inline-block; animation:hd_bol_author_${i} 3s linear ${delay}s infinite; font-weight:bold; transition:color 0.5s;">${ch}</span>`;
			}).join('');
		})(),
		clear: true,
		onclick() {
			game.closeMenu();
			const extname = '活动武将', dialog = ui.create.dialog();
			dialog.classList.add('fullwidth');
			dialog.classList.add('fullheight');
			dialog.add(ui.create.div('.placeholder'));
			const controls = ui.controls.slice();
			if (controls.length > 0) controls.forEach(i => i.hide());
			const closeButton = ui.create.div('.menubutton.round', '<span style="font-size:22px;">×</span>', dialog, () => {
				dialog.close();
				if (controls.length > 0) controls.forEach(i => i.show());
			});
			closeButton.style.top = `40px`;
			closeButton.style.left = `calc(100% - 155px)`;
			dialog.add(`${extname} ${lib.extensionPack[extname].version} 更新内容`);
			dialog.add(ui.create.div('.placeholder'));
			const changeLogList = _status.HDWJ_ChangeLog;
			changeLogList.forEach(item => {
				switch (item.type) {
					case 'text':
						const list = Array.isArray(item.data) ? item.data : [item.data];
						if (item.addText) list.forEach(value => dialog.addText(value));
						else {
							list.forEach(value => {
								const li = document.createElement('li');
								li.innerHTML = value;
								li.style.textAlign = item.textAlign || 'center';
								dialog.content.appendChild(li);
							});
						}
						break;
					case 'players':
						dialog.addSmall([item.data, 'character']);
						dialog.classList.add('forcebutton');
						dialog.classList.add('withbg');
						break;
					case 'cards':
						dialog.addSmall([item.data.map(value => [get.translation(get.type(value)), '', value]), 'vcard']);
						dialog.classList.add('forcebutton');
						dialog.classList.add('withbg');
						break;
					default:
						return;
				}
			});
			dialog.open();
		},
	},
	FenJieXianA: {
		clear: true,
		name: '·功能杂项（点击折叠）',
		onclick() {
			const innerHTML = get.plainText(this.innerHTML);
			const goon = innerHTML.endsWith('（点击折叠）'), config = `hdwj_config_${innerHTML.slice(0, -6)}}`;
			this.innerHTML = `<li>${this.textContent.slice(0, -6)}${goon ? '（点击展开）' : '（点击折叠）'}`;
			if (goon) {
				_status[config] ??= [];
				let item = this.nextSibling;
				while (item && ['（点击折叠）', '（点击展开）', '删除此扩展'].every(i => !item.innerHTML.includes(i))) {
					item.hide();
					_status[config].add(item);
					item = item.nextSibling;
				}
			}
			else {
				for (const item of _status[config]) item.show();
				delete _status[config];
			}
		},
	},
	showDerivation: {
		name: '技能翻译优化',
		intro: '结合get.poptip方法优化有衍生技的技能翻译',
		init: false,
	},
	HD_shanshan: {
		name: '牌堆加入【闪闪】',
		intro: '将牌堆中的一张方片5，一张方片6，一张方片7的【闪】替换为【闪闪】',
		init: false,
	},
	ShenZhangJiao: {
		name: '神张角184彩蛋',
		intro: '打开此选项后，神张角【异兆】“黄”标记上限为184',
		init: true,
	},
	XvXiang: {
		name: '偶像の虚拟',
		intro: '开启此选项后，线下包的五个虚拟偶像将获得【虚像】',
		init: false,
	},
	ShenSunQuan: {
		name: '神孙权全扩技能池',
		intro: '打开此选项后，神孙权【驭衡】获得的技能池扩大为全扩（实时生效）',
		init: false,
		onclick(bool) {
			game.saveConfig('extension_活动武将_ShenSunQuan', bool);
			game.uncheck();
			game.check();
		},
	},
	ShenJiaXu: {
		name: '神贾诩限定技能池',
		intro: '打开此选项后，神贾诩【络殊】获得的技能池缩小为玄蝶初版（实时生效）',
		init: false,
		onclick(bool) {
			game.saveConfig('extension_活动武将_ShenJiaXu', bool);
			game.uncheck();
			game.check();
		},
	},
	edit_PingJianName: {
		name: '编辑欢杀将池',
		clear: true,
		intro: "编辑欢杀将池，此将池仅影响欢乐三国杀武将包中的角色发动技能的武将筛选范围，不会涉及禁将层面",
		onclick() {
			var map = game.getExtensionConfig('活动武将', 'PingJianName') || lib.skill.minipingjian.getList();
			ui.create.editor({
				language: 'json',
				value: JSON.stringify(map),
				saveInput: result => {
					const PingJianName = JSON.parse(result);
					if (!Array.isArray(PingJianName)) {
						throw new Error("代码格式有错误，请对比示例代码仔细检查");
					}
					game.saveExtensionConfig('活动武将', 'PingJianName', PingJianName);
				},
			});
		},
	},
	reset_PingJianName: {
		name: '重置欢杀将池',
		clear: true,
		onclick() {
			if (confirm('是否重置已编辑的欢杀将池？')) {
				if (confirm('该操作不可撤销！是否确认重置？')) {
					game.saveConfig('extension_活动武将_PingJianName', null);
					alert('自定义欢杀将池已重置');
				}
			}
		},
	},
	HD_zhengsu: {
		name: '整肃优化',
		intro: '开启此选项后，吕范，皇甫嵩，朱儁整肃技能会获得优化（重启生效）',
		init: true,
	},
	HD_renku: {
		name: '仁库优化',
		intro: '开启此选项后，仁库展示会获得优化（重启生效）',
		init: true,
	},
	ShowSeatNum: {
		name: '座位号显示',
		intro: '开启此选项后，游戏开始时，所有角色显示号位（实时生效）',
		init: true,
	},
	HD_REname: {
		name: '名称还原',
		intro: '开启此选项后，游戏内部分武将的名称翻译将调整为和官服一致（实时生效）',
		init: false,
	},
	Boss_TZ_level: {
		name: '挑战模式玩家等阶',
		intro: '设置玩家在挑战模式中的等阶（重启生效）' +
			'<br><li>一阶：无特权。' +
			'<br><li>二阶：起始手牌+1。' +
			'<br><li>三阶：体力上限+1，起始手牌+1，出【杀】次数+1。' +
			'<br><li>四阶：体力上限+1，起始手牌+2，出【杀】次数+1，摸牌阶段摸牌数+1。' +
			'<br><li>五阶：体力上限+2，起始手牌+2，出【杀】次数+1，摸牌阶段摸牌数+1，获得【重生】。',
		init: '1',
		item: {
			'1': '一阶',
			'2': '二阶',
			'3': '三阶',
			'4': '四阶',
			'5': '五阶',
		},
	},
	Boss_YZ_level: {
		name: '挑战模式敌方等阶',
		intro: '设置挑战模式中敌方的等阶（重启生效）' +
			'<br><li>一阶：无特权。' +
			'<br><li>二阶：体力上限+1，起始手牌+1，登场时随机使用一张装备牌。' +
			'<br><li>三阶：体力上限+2，起始手牌+1，出【杀】次数+1。' +
			'<br><li>四阶：体力上限+3，起始手牌+2，出【杀】次数+1，摸牌阶段摸牌数+1。' +
			'<br><li>五阶：体力上限+5，起始手牌+2，出【杀】次数+1，神武再世模式敌方获得【困兽】。',
		init: '1',
		item: {
			'1': '一阶',
			'2': '二阶',
			'3': '三阶',
			'4': '四阶',
			'5': '五阶',
		},
	},
	KQShiJian: {
		name: '抗秦事件（点击选择）',
		intro: '选择不同事件，于游戏开始时令本局游戏进行本事件（挑战模式无效）',
		clear: true,
		onclick() {
			const mask = ui.create.div(ui.window);
			mask.style.position = 'absolute';
			mask.style.left = '0';
			mask.style.top = '0';
			mask.style.width = '100%';
			mask.style.height = '100%';
			mask.style.zIndex = 1145141919809;
			const dialog = ui.create.div(mask);
			dialog.style.position = 'absolute';
			dialog.style.left = '50%';
			dialog.style.top = '50%';
			dialog.style.transform = 'translate(-50%, -50%)';
			dialog.style.background = 'rgba(0,0,0,0.72)';
			dialog.style.padding = '12px';
			dialog.style.borderRadius = '12px';
			dialog.style.width = 'fit-content';
			dialog.style.height = 'fit-content';
			const title = ui.create.div(dialog);
			title.style.position = 'relative';
			title.style.width = '100%';
			title.style.textAlign = 'center';
			title.style.fontSize = '24px';
			title.style.marginBottom = '12px';
			title.innerHTML = '抗秦事件';
			const content = ui.create.div(dialog);
			content.style.display = 'grid';
			content.style.position = 'relative';
			content.style.gridTemplateColumns = 'repeat(3, auto)';
			content.style.gap = '12px';
			if (!Array.isArray(lib.config.extension_活动武将_KQShiJian)) game.saveConfig('extension_活动武将_KQShiJian', []);
			const list = ['qin_bianfatuqiang', 'qin_hezonglianheng', 'qin_changpingzhizhan', 'qin_hengsaoliuhe', 'qin_lvshichunqiu', 'qin_shaqiuzhibian', 'qin_zhaojizhiluan', 'qin_shichengtaihou'];
			list.forEach(name => {
				const item = ui.create.div(content);
				item.style.display = 'flex';
				item.style.position = 'relative';
				item.style.alignItems = 'center';
				item.style.justifyContent = 'space-between';
				item.style.padding = '8px 12px';
				item.style.border = '1px solid #999';
				item.style.borderRadius = '8px';
				item.style.background = 'rgba(0,0,0,0.35)';
				item.style.color = 'white';
				item.style.fontSize = '18px';
				item.style.cursor = 'pointer';
				item.style.minHeight = '48px';
				item.style.boxSizing = 'border-box';
				item.style.gap = '5px';
				const text = ui.create.div(item);
				text.style.position = 'relative';
				text.style.whiteSpace = 'nowrap';
				text.innerHTML = lib.translate[name];
				const check = ui.create.div(item);
				check.style.position = 'relative';
				check.style.flexShrink = '0';
				check.style.width = '22px';
				check.style.height = '22px';
				check.style.border = '2px solid white';
				check.style.borderRadius = '6px';
				check.style.display = 'flex';
				check.style.alignItems = 'center';
				check.style.justifyContent = 'center';
				check.style.fontSize = '18px';
				check.style.transition = 'all 0.2s';
				if (lib.config.extension_活动武将_KQShiJian.includes(name)) {
					check.innerHTML = '✓';
					check.style.background = '#4caf50';
				}
				else {
					check.innerHTML = '';
					check.style.background = 'transparent';
				}
				item.onclick = () => {
					if (lib.config.extension_活动武将_KQShiJian.includes(name)) {
						check.innerHTML = '';
						check.style.background = 'transparent';
						lib.config.extension_活动武将_KQShiJian.remove(name);
					}
					else {
						check.innerHTML = '✓';
						check.style.background = '#4caf50';
						lib.config.extension_活动武将_KQShiJian.push(name);
					}
					game.saveConfig('extension_活动武将_KQShiJian', lib.config.extension_活动武将_KQShiJian);
				};
			});
			//关闭逻辑，点击dialog外的区域关闭dialog
			mask.onclick = () => {
				dialog?.remove();
				mask?.remove();
			};
			dialog.onclick = e => e.stopPropagation();
		},
	},
	GDShiJian: {
		name: '官渡事件（点击选择）',
		intro: '选择不同事件，于游戏开始时令本局游戏进行本事件（挑战模式无效）',
		clear: true,
		onclick() {
			const mask = ui.create.div(ui.window);
			mask.style.position = 'absolute';
			mask.style.left = '0';
			mask.style.top = '0';
			mask.style.width = '100%';
			mask.style.height = '100%';
			mask.style.zIndex = 1145141919809;
			const dialog = ui.create.div(mask);
			dialog.style.position = 'absolute';
			dialog.style.left = '50%';
			dialog.style.top = '50%';
			dialog.style.transform = 'translate(-50%, -50%)';
			dialog.style.background = 'rgba(0,0,0,0.72)';
			dialog.style.padding = '12px';
			dialog.style.borderRadius = '12px';
			dialog.style.width = 'fit-content';
			dialog.style.height = 'fit-content';
			const title = ui.create.div(dialog);
			title.style.position = 'relative';
			title.style.width = '100%';
			title.style.textAlign = 'center';
			title.style.fontSize = '24px';
			title.style.marginBottom = '12px';
			title.innerHTML = '官渡事件';
			const content = ui.create.div(dialog);
			content.style.display = 'grid';
			content.style.position = 'relative';
			content.style.gridTemplateColumns = 'repeat(3, auto)';
			content.style.gap = '12px';
			if (!Array.isArray(lib.config.extension_活动武将_GDShiJian)) game.saveConfig('extension_活动武将_GDShiJian', []);
			const list = ['bilibili_liangjunxiangchi', 'bilibili_xutuhuanjin', 'bilibili_jianshoudaiyuan', 'bilibili_huoshaowuchao', 'bilibili_liangcaokuifa', 'bilibili_zhanzhuyanwen', 'bilibili_shishengshibai', 'bilibili_yiruoshengqiang', 'bilibili_shichongerjiao'];
			list.forEach(name => {
				const item = ui.create.div(content);
				item.style.display = 'flex';
				item.style.position = 'relative';
				item.style.alignItems = 'center';
				item.style.justifyContent = 'space-between';
				item.style.padding = '8px 12px';
				item.style.border = '1px solid #999';
				item.style.borderRadius = '8px';
				item.style.background = 'rgba(0,0,0,0.35)';
				item.style.color = 'white';
				item.style.fontSize = '18px';
				item.style.cursor = 'pointer';
				item.style.minHeight = '48px';
				item.style.boxSizing = 'border-box';
				item.style.gap = '5px';
				const text = ui.create.div(item);
				text.style.position = 'relative';
				text.style.whiteSpace = 'nowrap';
				text.innerHTML = lib.translate[name];
				const check = ui.create.div(item);
				check.style.position = 'relative';
				check.style.flexShrink = '0';
				check.style.width = '22px';
				check.style.height = '22px';
				check.style.border = '2px solid white';
				check.style.borderRadius = '6px';
				check.style.display = 'flex';
				check.style.alignItems = 'center';
				check.style.justifyContent = 'center';
				check.style.fontSize = '18px';
				check.style.transition = 'all 0.2s';
				if (lib.config.extension_活动武将_GDShiJian.includes(name)) {
					check.innerHTML = '✓';
					check.style.background = '#4caf50';
				}
				else {
					check.innerHTML = '';
					check.style.background = 'transparent';
				}
				item.onclick = () => {
					if (lib.config.extension_活动武将_GDShiJian.includes(name)) {
						check.innerHTML = '';
						check.style.background = 'transparent';
						lib.config.extension_活动武将_GDShiJian.remove(name);
					}
					else {
						check.innerHTML = '✓';
						check.style.background = '#4caf50';
						lib.config.extension_活动武将_GDShiJian.push(name);
					}
					game.saveConfig('extension_活动武将_GDShiJian', lib.config.extension_活动武将_GDShiJian);
				};
			});
			//关闭逻辑，点击dialog外的区域关闭dialog
			mask.onclick = () => {
				dialog?.remove();
				mask?.remove();
			};
			dialog.onclick = e => e.stopPropagation();
		},
	},
	FenJieXianB: {
		clear: true,
		name: '·关于特效（点击折叠）',
		onclick() {
			const innerHTML = get.plainText(this.innerHTML);
			const goon = innerHTML.endsWith('（点击折叠）'), config = `hdwj_config_${innerHTML.slice(0, -6)}}`;
			this.innerHTML = `<li>${this.textContent.slice(0, -6)}${goon ? '（点击展开）' : '（点击折叠）'}`;
			if (goon) {
				_status[config] ??= [];
				let item = this.nextSibling;
				while (item && ['（点击折叠）', '（点击展开）', '删除此扩展'].every(i => !item.innerHTML.includes(i))) {
					item.hide();
					_status[config].add(item);
					item = item.nextSibling;
				}
			}
			else {
				for (const item of _status[config]) item.show();
				delete _status[config];
			}
		},
	},
	HDfightAudio: {
		name: '各项游戏播报',
		intro: [
			'游戏播报包括以下内容：',
			'游戏开始播报（让步十周年UI）',
			'癫狂屠戮，万军取首播报',
			'击杀角色，回复体力播报',
		].join('<br><li>'),
		init: 'default',
		item: {
			off: '关闭',
			default: '手杀',
			ol: 'OL',
			decade: '十周年',
		},
	},
	HDkillAudio: {
		name: '手杀击杀播报选择',
		intro: '使用手杀游戏播报时，选择新旧版本',
		init: 'default',
		item: {
			default: '旧版',
			new: '新版',
		},
	},
	HDskillAnimateAudio: {
		name: 'skillAnimation音效',
		intro: '打开此选项后，含skillAnimation标签的技能发动时将会播放对应的音效',
		init: true,
	},
	HD_bgmPlay: {
		name: 'OL互通版专属BGM',
		intro: '打开此选项后，普通身份局将会播放OL互通版专属BGM' +
			'<br>具体如下：' +
			'<br><li>游戏选将专属BGM' +
			'<br><li>初始主公势力bgm' +
			'<br><li>游戏正常对局bgm' +
			'<br><li>进入残局激昂bgm',
		init: false,
	},
}