layui.use(['table', 'form', 'layer'], function () {
    const table = layui.table;
    const form = layui.form;
    const layer = layui.layer;

    const MODULE_ID = 'VirtualFileSystemControl';
    const MODULE_DIR = `/data/adb/modules/${MODULE_ID}`;
    const DATA_DIR = `${MODULE_DIR}/data`;
    const RULES_JSON = `${DATA_DIR}/rules.json`;
    const KPM_PROC = '/proc/VirtualFileSystem';

    const state = {
        kpm: '',
        kpmOk: false,
        rules: [],
        rulesJson: { rules: [] },
        rulesTable: null,
        formLayer: null,
        formRule: null
    };

    // KernelSU 命令执行封装
    function exec(cmd) {
        return new Promise(resolve => {
            const key = `_nc_cb_${Date.now()}_${Math.random().toString(36).slice(2)}`;
            const finish = (errno, stdout, stderr) => {
                delete window[key];
                resolve({ errno, stdout: stdout || '', stderr: stderr || '' });
            };
            window[key] = finish;
            try {
                if (typeof ksu !== 'undefined' && ksu.exec) {
                    ksu.exec(cmd, '{}', key);
                } else {
                    finish(1, '', 'KernelSU 接口不可用');
                }
            } catch (e) {
                finish(1, '', e && e.message ? e.message : '执行失败');
            }
        });
    }

    const shellQuote = value => "'" + String(value).replace(/'/g, "'\\''") + "'";
    const escapeHtml = value => String(value == null ? '' : value).replace(/[&<>"']/g, c => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    }[c]));

    function nullError(output) {
        return /(^|\n)(错误：|error:)/.test(output || '');
    }

    async function nullRun(command) {
        const script = `if ! printf '%s' ${shellQuote(command + '\n')} > ${shellQuote(KPM_PROC)} 2>/dev/null; then echo "KPM 不可用" >&2; exit 1; fi; cat ${shellQuote(KPM_PROC)} 2>/dev/null`;
        const result = await exec(script);
        if (result.errno !== 0) {
            throw new Error(result.stderr.trim() || '写入 KPM 失败');
        }
        return result.stdout;
    }

    async function getKpmStatus() {
        const script = `if [ -e ${shellQuote(KPM_PROC)} ]; then printf 'status\\n' > ${shellQuote(KPM_PROC)} 2>/dev/null; cat ${shellQuote(KPM_PROC)} 2>/dev/null; fi`;
        const result = await exec(script);
        return (result.stdout || '').split('\n')[0].trim();
    }

    function parseRuleLine(raw) {
        let line = raw.trim();
        if (!line) return null;

        let uid = null;
        let uidExcept = null;
        const uidMatch = line.match(/ \[UID：(\d+)(?:-(\d+))?(?: 排除 (\d+)(?:-(\d+))?)?\]$/);
        if (uidMatch) {
            uid = uidMatch[2] ? `${uidMatch[1]}-${uidMatch[2]}` : uidMatch[1];
            if (uidMatch[3]) {
                uidExcept = uidMatch[4] ? `${uidMatch[3]}-${uidMatch[4]}` : uidMatch[3];
            }
            line = line.slice(0, uidMatch.index);
        }

        let mode = 'merge';
        let originalPath;
        let newPath = null;

        if (line.endsWith(' (隐藏)')) {
            mode = 'hide';
            originalPath = line.slice(0, -' (隐藏)'.length);
        } else {
            if (line.endsWith(' (替换)')) {
                mode = 'replace';
                line = line.slice(0, -' (替换)'.length);
            }
            const arrow = line.indexOf(' -> ');
            if (arrow < 0) return null;
            originalPath = line.slice(0, arrow);
            newPath = line.slice(arrow + 4);
        }

        if (!originalPath || !originalPath.startsWith('/')) return null;
        return {
            mode,
            original_path: originalPath,
            new_path: newPath,
            uid,
            uid_except: uidExcept
        };
    }

    async function listRules() {
        const output = await nullRun('list');
        return output.split('\n').map(parseRuleLine).filter(Boolean);
    }

    async function readRulesJson() {
        const result = await exec(`cat ${shellQuote(RULES_JSON)} 2>/dev/null`);
        if (result.errno !== 0) return { rules: [] };
        try {
            const data = JSON.parse(result.stdout);
            const rules = Array.isArray(data.rules) ? data.rules.filter(item => item.action === 'add') : [];
            return { rules };
        } catch {
            layer.msg('rules.json 解析失败', { icon: 2 });
            return { rules: [] };
        }
    }

    function serializeRules(rules) {
        if (!rules.length) return '{\n  "rules": []\n}\n';
        return '{\n  "rules": [\n' + rules.map(rule => '    ' + JSON.stringify(rule)).join(',\n') + '\n  ]\n}\n';
    }

    function base64EncodeUtf8(text) {
        const bytes = new TextEncoder().encode(text);
        let binary = '';
        const chunk = 0x8000;
        for (let i = 0; i < bytes.length; i += chunk) {
            binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
        }
        return btoa(binary);
    }

    async function saveRulesJson(rules) {
        const encoded = base64EncodeUtf8(serializeRules(rules));
        const tmp = `${RULES_JSON}.tmp`;
        const script = `mkdir -p ${shellQuote(DATA_DIR)} && printf '%s' ${shellQuote(encoded)} | base64 -d > ${shellQuote(tmp)} && mv -f ${shellQuote(tmp)} ${shellQuote(RULES_JSON)}`;
        const result = await exec(script);
        if (result.errno !== 0) {
            throw new Error(result.stderr.trim() || '保存 rules.json 失败');
        }
    }

    function normalizeUid(value) {
        const text = String(value == null ? '' : value).trim();
        return text === '' ? null : text;
    }

    function normalizeUidForCompare(value) {
        const text = normalizeUid(value);
        if (!text) return '';
        return text === 'all' || text === '0-4294967295' ? '*' : text;
    }

    function ruleKey(rule) {
        return `${rule.original_path}\u0000${normalizeUidForCompare(rule.uid)}\u0000${normalizeUidForCompare(rule.uid_except)}`;
    }

    function toAddEntry(rule) {
        return {
            action: 'add',
            mode: rule.mode,
            original_path: rule.original_path,
            new_path: rule.mode === 'hide' ? null : rule.new_path,
            uid: normalizeUid(rule.uid),
            uid_except: normalizeUid(rule.uid_except)
        };
    }

    async function addRuleEntry(rule) {
        const key = ruleKey(rule);
        const rules = state.rulesJson.rules.filter(item => !(item.action === 'add' && ruleKey(item) === key));
        rules.push(toAddEntry(rule));
        state.rulesJson.rules = rules;
        await saveRulesJson(rules);
    }

    async function removeRuleEntry(rule) {
        const key = ruleKey(rule);
        const rules = state.rulesJson.rules.filter(item => !(item.action === 'add' && ruleKey(item) === key));
        if (rules.length === state.rulesJson.rules.length) return;
        state.rulesJson.rules = rules;
        await saveRulesJson(rules);
    }

    function addCommand(rule) {
        const flags = { merge: '--merge', replace: '--replace', hide: '--hide' };
        let command = `add ${flags[rule.mode]}`;
        if (rule.uid) command += ` --uid ${rule.uid}`;
        if (rule.uid_except) command += ` --uid-except ${rule.uid_except}`;
        command += ` ${shellQuote(rule.original_path)}`;
        if (rule.mode !== 'hide') command += ` ${shellQuote(rule.new_path)}`;
        return command;
    }

    function deleteCommand(rule) {
        let command = rule.uid ? `del --uid ${rule.uid}` : 'del --uid 0';
        if (rule.uid_except) command += ` --uid-except ${rule.uid_except}`;
        return `${command} ${shellQuote(rule.original_path)}`;
    }

    async function nullAdd(rule) {
        try {
            await nullRun(deleteCommand(rule));
        } catch {}
        const output = await nullRun(addCommand(rule));
        if (nullError(output)) throw new Error(output.trim());
    }

    async function nullDelete(rule) {
        const output = await nullRun(deleteCommand(rule));
        if (nullError(output) && !output.includes('错误：没有这条规则')) {
            throw new Error(output.trim());
        }
    }

    function parseRange(value) {
        const match = /^(\d+)(?:-(\d+))?$/.exec(value || '');
        if (!match) return null;
        let start = Number(match[1]);
        let end = match[2] ? Number(match[2]) : start;
        if (start > end) [start, end] = [end, start];
        return [start, end];
    }

    function validatePath(value, label) {
        const path = String(value || '').trim();
        if (!path.startsWith('/')) throw new Error(`${label} 必须是绝对路径`);
        if (path.length < 2 || path.length >= 1024) throw new Error(`${label} 长度不合法`);
        if (path.endsWith('/')) throw new Error(`${label} 不能以 / 结尾`);
        if (path.includes('//')) throw new Error(`${label} 不能包含连续斜杠`);
        if (/["\\\n\r\t]/.test(path)) throw new Error(`${label} 不能包含双引号、反斜杠或控制字符`);
        if (path.split('/').some(segment => segment === '.' || segment === '..')) {
            throw new Error(`${label} 不能包含 . 或 ..`);
        }
        if (path === '/proc/self' || path.startsWith('/proc/self/')) {
            throw new Error(`${label} 不能指向 /proc/self`);
        }
        return path;
    }

    function validateRule(fields) {
        const mode = fields.mode;
        if (!['merge', 'replace', 'hide'].includes(mode)) throw new Error('模式不合法');

        const originalPath = validatePath(fields.original_path, '原路径');
        const newPath = mode === 'hide' ? null : validatePath(fields.new_path, '新路径');

        let uid = normalizeUid(fields.uid);
        let uidExcept = normalizeUid(fields.uid_except);

        if (uid === 'all') uid = 'all';
        if (uid === '0') throw new Error('uid 0 会被 VFS 当作全部 UID，请留空表示全部');
        if (uidExcept === 'all') throw new Error('uid_except 不支持 all');
        if (uidExcept === '0') throw new Error('uid_except 不能是 0');

        if (uidExcept && !uid) uid = 'all';
        if (uid && uid !== 'all') {
            const range = parseRange(uid);
            if (!range || range[1] > 4294967295) throw new Error('uid 格式不合法');
            uid = range[0] === range[1] ? String(range[0]) : `${range[0]}-${range[1]}`;
        }
        if (uidExcept) {
            const except = parseRange(uidExcept);
            if (!except || except[1] > 4294967295) throw new Error('uid_except 格式不合法');
            if (uid !== 'all') {
                const scope = parseRange(uid);
                if (except[0] < scope[0] || except[1] > scope[1]) {
                    throw new Error('uid_except 必须位于 uid 范围内');
                }
            }
            uidExcept = except[0] === except[1] ? String(except[0]) : `${except[0]}-${except[1]}`;
        }

        return {
            mode,
            original_path: originalPath,
            new_path: newPath,
            uid: uid || null,
            uid_except: uidExcept || null
        };
    }

    function modeBadge(mode) {
        const text = { merge: '合并', replace: '替换', hide: '隐藏' }[mode] || mode;
        const color = { merge: 'layui-bg-blue', replace: 'layui-bg-orange', hide: 'layui-bg-gray' }[mode] || 'layui-bg-gray';
        return `<span class="layui-badge ${color}">${text}</span>`;
    }

    function originalPathCell(data) {
        const cls = data.mode === 'merge' && data.original_path.startsWith('/data/adb/modules/')
            ? 'nc-path nc-path-apm'
            : 'nc-path';
        return `<span class="${cls}">${escapeHtml(data.original_path)}</span>`;
    }

    function ruleColumns() {
        return [
            { field: 'mode', title: '模式', minWidth: 120, templet: data => modeBadge(data.mode) },
            {
                field: 'original_path',
                title: '原路径',
                minWidth: 120,
                templet: data => originalPathCell(data)
            },
            {
                field: 'new_path',
                title: '新路径',
                minWidth: 120,
                templet: data => data.new_path ? `<span class="nc-path">${escapeHtml(data.new_path)}</span>` : '-'
            },
            { field: 'uid', title: 'uid', minWidth: 120, templet: data => data.uid ? escapeHtml(data.uid) : '全部' },
            { field: 'uid_except', title: 'uid_except', minWidth: 120, templet: data => data.uid_except ? escapeHtml(data.uid_except) : '-' },
            {
                title: '操作',
                minWidth: 120,
                templet: () =>
                    '<a class="layui-btn layui-btn-xs" lay-event="edit">编辑</a>' +
                    '<a class="layui-btn layui-btn-xs layui-btn-danger" lay-event="del">删除</a>'
            }
        ];
    }

    function renderRules() {
        if (!state.rulesTable) {
            state.rulesTable = table.render({
                elem: '#rules-table',
                id: 'rules-table',
                data: state.rules,
                cols: [ruleColumns()],
                page: false,
                text: { none: '暂无规则' }
            });
        } else {
            table.reload('rules-table', { data: state.rules });
        }
        document.getElementById('rule-count').textContent = state.rules.length;
    }

    async function refreshStatus() {
        try {
            state.kpm = await getKpmStatus();
        } catch {
            state.kpm = '';
        }
        state.kpmOk = !!state.kpm;
        document.getElementById('kpm-status').textContent = state.kpm || 'KPM 未加载';
        const addButton = document.getElementById('btn-add-rule');
        addButton.classList.toggle('layui-btn-disabled', !state.kpmOk);
    }

    async function refreshRules() {
        if (!state.kpmOk) {
            state.rules = [];
            renderRules();
            return;
        }
        state.rules = await listRules();
        renderRules();
    }

    async function refreshAll() {
        state.rulesJson = await readRulesJson();
        await refreshStatus();
        try {
            await refreshRules();
        } catch (e) {
            layer.msg(e.message, { icon: 2 });
            state.rules = [];
            renderRules();
        }
    }

    function formTemplate(rule) {
        const data = rule || { mode: 'merge', original_path: '', new_path: '', uid: null, uid_except: null };
        return `
            <form class="layui-form nc-form-wrap" lay-filter="rule-form">
                <div class="layui-form-item">
                    <label class="layui-form-label">模式</label>
                    <div class="layui-input-block">
                        <select name="mode" lay-filter="rule-mode">
                            <option value="merge" ${data.mode === 'merge' ? 'selected' : ''}>合并 merge</option>
                            <option value="replace" ${data.mode === 'replace' ? 'selected' : ''}>替换 replace</option>
                            <option value="hide" ${data.mode === 'hide' ? 'selected' : ''}>隐藏 hide</option>
                        </select>
                    </div>
                </div>
                <div class="layui-form-item">
                    <label class="layui-form-label">原路径</label>
                    <div class="layui-input-block">
                        <input type="text" name="original_path" value="${escapeHtml(data.original_path)}" autocomplete="off" class="layui-input" placeholder="/system/app/Foo">
                    </div>
                </div>
                <div class="layui-form-item" id="new-path-item">
                    <label class="layui-form-label">新路径</label>
                    <div class="layui-input-block">
                        <input type="text" name="new_path" value="${escapeHtml(data.new_path || '')}" autocomplete="off" class="layui-input" placeholder="/data/adb/modules/foo/system/app/Foo">
                    </div>
                </div>
                <div class="layui-form-item">
                    <label class="layui-form-label">uid</label>
                    <div class="layui-input-block">
                        <input type="text" name="uid" value="${escapeHtml(data.uid || '')}" autocomplete="off" class="layui-input" placeholder="留空表示全部，如 1000 或 1000-2000">
                        <div class="nc-form-tip">对应 --uid，留空表示所有 UID</div>
                    </div>
                </div>
                <div class="layui-form-item">
                    <label class="layui-form-label">uid_except</label>
                    <div class="layui-input-block">
                        <input type="text" name="uid_except" value="${escapeHtml(data.uid_except || '')}" autocomplete="off" class="layui-input" placeholder="可选，如 10123 或 10000-19999">
                        <div class="nc-form-tip">对应 --uid-except，必须位于 uid 范围内</div>
                    </div>
                </div>
                <div class="nc-form-actions">
                    <button type="button" class="layui-btn layui-btn-primary" id="btn-rule-cancel">取消</button>
                    <button class="layui-btn" lay-submit lay-filter="rule-save">保存</button>
                </div>
            </form>
        `;
    }

    function toggleNewPathField(mode) {
        const item = document.getElementById('new-path-item');
        if (item) item.style.display = mode === 'hide' ? 'none' : '';
    }

    function openRuleForm(rule) {
        if (!state.kpmOk) {
            layer.msg('KPM 未加载，无法修改规则', { icon: 2 });
            return;
        }
        state.formRule = rule || null;
        const title = rule ? '编辑规则' : '新增规则';
        state.formLayer = layer.open({
            type: 1,
            title,
            area: ['min(620px, 94vw)', 'auto'],
            content: formTemplate(rule),
            success: function () {
                form.render(null, 'rule-form');
                toggleNewPathField(rule ? rule.mode : 'merge');
                document.getElementById('btn-rule-cancel').onclick = function () {
                    layer.close(state.formLayer);
                };
            }
        });
    }

    async function saveRule(fields) {
        const rule = validateRule(fields);
        const oldRule = state.formRule;
        if (oldRule) {
            await nullDelete(oldRule);
            await nullAdd(rule);
            const key = ruleKey(oldRule);
            const rules = state.rulesJson.rules.filter(item => !(item.action === 'add' && ruleKey(item) === key));
            rules.push(toAddEntry(rule));
            state.rulesJson.rules = rules;
            await saveRulesJson(rules);
        } else {
            await nullAdd(rule);
            await addRuleEntry(rule);
        }
        return rule;
    }

    async function deleteRule(rule) {
        const message = '删除只影响当前运行规则，APM 自动注入的规则重启后会恢复。';
        layer.confirm(message, { title: '删除规则', btn: ['删除', '取消'] }, async function (index) {
            layer.close(index);
            try {
                await nullDelete(rule);
                await removeRuleEntry(rule);
                await refreshAll();
                layer.msg('已删除', { icon: 1 });
            } catch (e) {
                layer.msg(e.message, { icon: 2 });
            }
        });
    }

    table.on('tool(rules-table)', function (obj) {
        if (obj.event === 'edit') openRuleForm(obj.data);
        if (obj.event === 'del') deleteRule(obj.data);
    });

    form.on('select(rule-mode)', function (data) {
        toggleNewPathField(data.value);
    });

    form.on('submit(rule-save)', async function (data) {
        const fields = data.field;
        try {
            await saveRule(fields);
            layer.close(state.formLayer);
            state.formLayer = null;
            state.formRule = null;
            await refreshAll();
            layer.msg('已保存', { icon: 1 });
        } catch (e) {
            layer.msg(e.message, { icon: 2 });
        }
        return false;
    });

    document.getElementById('btn-refresh-rules').onclick = async function () {
        try {
            await refreshAll();
        } catch (e) {
            layer.msg(e.message, { icon: 2 });
        }
    };

    document.getElementById('btn-add-rule').onclick = function () {
        openRuleForm(null);
    };

    refreshAll().catch(e => layer.msg(e.message, { icon: 2 }));
});
