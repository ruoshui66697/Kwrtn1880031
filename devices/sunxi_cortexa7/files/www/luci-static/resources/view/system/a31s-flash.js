'use strict';
'require view';
'require rpc';
'require ui';

const callPrecheck = rpc.declare({
	object: 'a31s-flash', method: 'precheck', params: []
});
const callStatus = rpc.declare({
	object: 'a31s-flash', method: 'status', params: []
});
const callFlashFirmware = rpc.declare({
	object: 'a31s-flash', method: 'flash_firmware', params: [ 'nonce', 'confirm' ]
});
const callFlashDtb = rpc.declare({
	object: 'a31s-flash', method: 'flash_dtb', params: [ 'nonce', 'confirm' ]
});

const CHECK_LABEL = {
	live:         '启动形态：U 盘 / SD Live 启动（脚本要求 root=/dev/）',
	mtd3:         '/proc/mtd 恰好 3 个分区',
	parts:        '分区名齐全：dtb / kernel / data',
	dtbsize:      'dtb 分区 = 2 MiB',
	ubi0:         'UBI0 已 detach（刷 DTB 的前置条件）',
	tools:        'mtd / ubi 工具齐全',
	payload:      'payload.bin 存在且大于 20 MiB',
	payload_sha:  'payload.sha256 校验（可选）',
	dtbfile:      'DTB 文件存在、头 d00dfeed、不大于 1 MiB',
	bootrw:       '启动 FAT 分区可写（备份旧 DTB 用）'
};

const STAGE_LABEL_FW = [
	'校验载荷', '擦写 kernel 分区', '格式化 data 区', '清除旧数据卷',
	'建立 rootfs_data 卷', '完成'
];
const STAGE_LABEL_DTB = [
	'读取分区信息', '备份旧 DTB', '擦除 dtb 分区', '写入新 DTB',
	'回读比对', '完成'
];

let curNonce = '';
let pollTimer = null;
let busy = false;

function cmdHint(cmd, note) {
	return E('div', { 'class': 'cbi-section', 'style': 'margin-top:10px' }, [
		E('div', { 'style': 'font-size:12px;opacity:.8' }, _('SSH 命令行等效操作（仅作提示，效果与页面按钮相同）')),
		E('pre', {
			'style': 'background:#f4f4f4;color:#222;padding:8px 10px;border-radius:4px;overflow:auto;margin:6px 0 0 0'
		}, cmd),
		E('div', { 'style': 'font-size:12px;opacity:.8;margin-top:4px' }, note || '')
	]);
}

function renderChecks(checks) {
	let rows = [];
	(checks || []).forEach(function(c) {
		rows.push(E('tr', {}, [
			E('td', { 'style': 'padding:4px 10px 4px 0' }, CHECK_LABEL[c.k] || c.k),
			E('td', { 'style': 'padding:4px 10px;color:' + (c.ok ? '#0a0' : '#c00') }, c.ok ? _('通过') : _('未通过')),
			E('td', { 'style': 'padding:4px 0;font-size:12px;opacity:.75' }, c.d || '')
		]));
	});
	return E('table', { 'style': 'width:100%;border-collapse:collapse;font-size:13px' }, rows);
}

function renderStages(action, idx, total) {
	let names = action === 'dtb' ? STAGE_LABEL_DTB : STAGE_LABEL_FW;
	let cells = [];
	for (let i = 0; i < total; i++) {
		let on = (i + 1) <= idx;
		cells.push(E('span', {
			'style': 'display:inline-block;padding:4px 8px;margin:2px;border-radius:3px;font-size:12px;' +
				(on ? 'background:#2b7;color:#fff' : 'background:#ddd;color:#666')
		}, (i + 1) + '. ' + (names[i] || '')));
	}
	return E('div', {}, [
		E('div', { 'style': 'font-size:12px;opacity:.8;margin-bottom:6px' },
			_('阶段进度（按脚本日志关键字映射，不是百分比）')),
		E('div', {}, cells)
	]);
}

function confirmDialog(title, body, onYes) {
	let input = E('input', {
		'type': 'text', 'class': 'cbi-input-text',
		'placeholder': _('输入 FLASH 确认'), 'style': 'width:100%'
	});
	let yes = E('button', { 'class': 'btn cbi-button cbi-button-apply', 'disabled': 'disabled' }, _('确认执行'));
	let no  = E('button', { 'class': 'btn cbi-button' }, _('取消'));
	ui.showModal(title, [
		E('div', { 'style': 'color:#c00;font-weight:bold;margin-bottom:8px' }, _('刷写期间勿断电、勿刷新其它页面、勿重复操作')),
		E('div', { 'style': 'margin-bottom:8px' }, body),
		E('div', { 'style': 'margin-bottom:8px;font-size:13px' }, _('请输入 FLASH 以确认：')),
		input,
		E('div', { 'style': 'margin-top:12px;text-align:right' }, [ no, ' ', yes ])
	]);
	input.addEventListener('input', function() {
		if (input.value === 'FLASH') yes.removeAttribute('disabled');
		else yes.setAttribute('disabled', 'disabled');
	});
	no.addEventListener('click', function() { ui.hideModal(); });
	yes.addEventListener('click', function() {
		if (input.value !== 'FLASH') return;
		ui.hideModal();
		onYes();
	});
	input.focus();
}

function flashCard(opts) {
	let btnAttrs = { 'class': 'btn cbi-button cbi-button-apply', 'id': opts.btnId };
	if (!opts.enabled) btnAttrs.disabled = 'disabled';
	return E('div', { 'class': 'cbi-section', 'style': 'flex:1;min-width:300px' }, [
		E('h3', {}, opts.title),
		E('p', { 'style': 'font-size:13px;opacity:.9' }, opts.desc),
		opts.cmdHint,
		E('div', { 'style': 'margin-top:12px' }, [
			E('button', btnAttrs, opts.btnText)
		]),
		E('div', { 'style': 'font-size:12px;color:#c00;margin-top:8px' }, opts.reason || '')
	]);
}

return view.extend({
	load() {
		return Promise.all([
			L.resolveDefault(callPrecheck(), {}),
			L.resolveDefault(callStatus(), {})
		]);
	},

	render(data) {
		const pre = data[0] || {};
		const st  = data[1] || {};
		// 一次性确认码只由 status 发；precheck 不发码，避免并发请求互相覆盖
		curNonce = st.nonce || '';
		busy = !!st.running;

		const live = !!pre.live;
		let why = '';
		if (!live) why = _('当前是 NAND 冷启：data 卷就是根，刷写脚本会直接拒绝。请改用 U 盘 / SD Live 启动后再来。');
		else if (busy) why = _('已有刷写任务在执行中。');

		const root = E('div', { 'id': 'a31s-flash-root' });

		root.appendChild(E('div', {
			'style': 'background:#fff3f3;border:1px solid #e0b4b4;color:#a00;padding:10px;border-radius:4px;margin-bottom:12px;font-weight:bold'
		}, _('危险操作：刷写期间切勿断电、切勿拔 U 盘、切勿刷新其它页面。失败时脚本不会自动重试或重擦，请按日志提示人工处理。')));

		root.appendChild(E('div', {
			'style': 'background:#fffbe6;border:1px solid #e8d9a0;color:#755;padding:8px 10px;border-radius:4px;margin-bottom:12px;font-size:13px'
		}, _('同时刷 DTB 和固件：先刷 DTB，再刷固件；中途刷新或重进本页即可继续，不用重启；两个都刷完再断电重启。')));

		root.appendChild(E('div', { 'class': 'cbi-section' }, [
			E('h3', {}, _('启动形态与预检')),
			E('div', { 'style': 'font-size:13px;margin-bottom:8px' },
				live ? _('当前：U 盘 / SD Live 启动（可以刷写）') : _('当前：NAND 冷启（按钮已置灰）')),
			renderChecks(pre.checks)
		]));

		const cards = E('div', { 'style': 'display:flex;gap:12px;flex-wrap:wrap' }, [
			flashCard({
				title: _('刷写固件到 NAND'),
				desc: _('把启动分区里的 payload.bin 写进 kernel 分区，并重建 data 卷为出厂空白。不碰启动逻辑、不碰 dtb 分区。'),
				cmdHint: cmdHint('install-to-nand', _('在 U 盘 / SD Live 启动的 SSH 里直接敲这条即可，效果相同。')),
				btnId: 'a31s-fw-btn',
				btnText: _('刷写固件'),
				enabled: live && !!pre.fw_ok && !busy,
				reason: (live && !pre.fw_ok) ? _('预检未全过，按钮已禁用，详见上表。') : why
			}),
			flashCard({
				title: _('刷写 DTB 到 NAND'),
				desc: _('把启动分区里的 sun6i-a31s-sina31s.dtb 写进 dtb 分区，先备份旧表、再擦写、最后回读比对。'),
				cmdHint: cmdHint('flash-dtb-to-nand', _('可选覆盖启动分区位置：BOOT=/mnt/xxx flash-dtb-to-nand；效果与按钮相同。')),
				btnId: 'a31s-dtb-btn',
				btnText: _('刷写 DTB'),
				enabled: live && !!pre.dtb_ok && !busy,
				reason: (live && !pre.dtb_ok) ? _('预检未全过，按钮已禁用，详见上表。') : why
			})
		]);
		root.appendChild(cards);

		const stages = E('div', { 'id': 'a31s-stages' });
		const logbox = E('pre', {
			'id': 'a31s-log',
			'style': 'background:#111;color:#ddd;padding:10px;border-radius:4px;max-height:320px;overflow:auto;font-size:12px;white-space:pre-wrap'
		});
		const result = E('div', { 'id': 'a31s-result', 'style': 'margin-top:10px;font-weight:bold' });
		root.appendChild(E('div', { 'class': 'cbi-section', 'style': 'margin-top:12px' }, [
			E('h3', {}, _('执行进度与日志')),
			stages, logbox, result
		]));

		function paint(s) {
			if (!s || !s.ok) return;
			if (s.nonce) curNonce = s.nonce;
			stages.textContent = '';
			stages.appendChild(
				renderStages(s.action, parseInt(s.stage_index, 10) || 0, parseInt(s.stage_total, 10) || 6)
			);
			logbox.textContent = s.log || _('（暂无日志）');
			logbox.scrollTop = logbox.scrollHeight;
			let msg = '';
			if (s.running) {
				msg = _('执行中：') + (s.action === 'dtb' ? _('刷写 DTB') : _('刷写固件'));
				result.style.color = '#333';
			} else if (s.result === 'ok') {
				msg = _('成功。请断电、拔掉 U 盘，再从 NAND 冷启。');
				result.style.color = '#0a0';
			} else if (s.result === 'fail') {
				msg = '失败（返回码 ' + (s.rc || '?') + '）。脚本不会自动重试或重擦，请按上方日志提示处理，必要时进串口 / U 盘 Live 排查。';
				result.style.color = '#c00';
			}
			if (s.timeout && s.timeout !== '0') msg += _('（已超过 10 分钟，仅提示，不会中断写入）');
			result.textContent = msg;
			let b1 = document.getElementById('a31s-fw-btn');
			let b2 = document.getElementById('a31s-dtb-btn');
			if (s.running) {
				if (b1) b1.setAttribute('disabled', 'disabled');
				if (b2) b2.setAttribute('disabled', 'disabled');
			} else if (s.result === 'ok' || s.result === 'fail') {
				// 任务结束：重新预检再放开按钮。刷完固件后 UBI0 已 attach，
				// dtb 按钮必须保持禁用，避免"亮着但一点就被 UBI0 still attached 拒"。
				L.resolveDefault(callPrecheck(), {}).then(function(p) {
					let live = !!(p && p.live);
					let f = document.getElementById('a31s-fw-btn');
					let d = document.getElementById('a31s-dtb-btn');
					if (f) {
						if (live && p.fw_ok) f.removeAttribute('disabled');
						else f.setAttribute('disabled', 'disabled');
					}
					if (d) {
						if (live && p.dtb_ok) d.removeAttribute('disabled');
						else d.setAttribute('disabled', 'disabled');
					}
				});
			}
		}

		function poll() {
			return L.resolveDefault(callStatus(), {}).then(function(s) {
				paint(s);
				if (!s.running && pollTimer) { clearInterval(pollTimer); pollTimer = null; }
			});
		}

		function startPoll() {
			if (pollTimer) return;
			pollTimer = setInterval(function() {
				if (!document.getElementById('a31s-flash-root')) {
					clearInterval(pollTimer); pollTimer = null; return;
				}
				poll();
			}, 2000);
			poll();
		}

		function doFlash(action, call, name) {
			confirmDialog(_('确认') + '：' + name,
				E('div', {}, _('即将执行 ') + (action === 'dtb' ? 'flash-dtb-to-nand' : 'install-to-nand') + _('，期间请勿断电。')),
				function() {
					L.resolveDefault(call(curNonce, 'FLASH'), {}).then(function(r) {
						if (!r || !r.ok) {
							let why = _('未能启动：') + ((r && r.err) || _('未知错误')) + _('。请刷新本页后重试。');
							let res = document.getElementById('a31s-result');
							if (res) { res.style.color = '#c00'; res.textContent = why; }
							ui.addNotification(_('提示'), E('p', {}, why), 'error');
							// 被拒多半是确认码过期：顺手取回当前有效码，刷新页面也能直接重试
							L.resolveDefault(callStatus(), {}).then(function(s) {
								if (s && s.nonce) curNonce = s.nonce;
							});
							return;
						}
						curNonce = '';
						let b1 = document.getElementById('a31s-fw-btn');
						let b2 = document.getElementById('a31s-dtb-btn');
						if (b1) b1.setAttribute('disabled', 'disabled');
						if (b2) b2.setAttribute('disabled', 'disabled');
						startPoll();
					});
				});
		}

		root.addEventListener('click', function(ev) {
			let t = ev.target;
			if (t && t.id === 'a31s-fw-btn' && !t.hasAttribute('disabled'))
				doFlash('firmware', callFlashFirmware, _('刷写固件'));
			if (t && t.id === 'a31s-dtb-btn' && !t.hasAttribute('disabled'))
				doFlash('dtb', callFlashDtb, _('刷写 DTB'));
		});

		paint(st);
		if (st.running) startPoll();

		return root;
	}
});
