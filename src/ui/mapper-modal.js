(function (root, factory) {
  root.MapperModal = factory(root.AscendCMapper);
})(typeof globalThis !== 'undefined' ? globalThis : window, function (AscendCMapper) {
  'use strict';

  function escHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function create(host) {
    const dialog = document.getElementById('mapperDialog');
    if (!dialog) return { open() {} };

    const opNameInput = document.getElementById('mapOpName');
    const shapeInput = document.getElementById('mapShape');
    const codeArea = document.getElementById('mapCodeInput');
    const traceArea = document.getElementById('mapTraceInput');
    const previewBody = document.getElementById('mapPreviewBody');
    const previewStats = document.getElementById('mapPreviewStats');

    function loadPreset(key) {
      const tpl = AscendCMapper.ASCENDC_TEMPLATES[key] || AscendCMapper.ASCENDC_TEMPLATES.matmul_v3;
      const trace = AscendCMapper.SAMPLE_TRACES[key] || AscendCMapper.SAMPLE_TRACES.matmul_v3;
      const names = {
        matmul_v3: ['MatMulV3_Custom', 'M=3930, K=5120, N=5120 · BF16'],
        flash_fusion: ['FlashAttention_MixFusion', 'B=2, S=2048, H=32, D=128 · BF16'],
        rmsnorm_vector: ['RmsNorm_AIV', 'M=4096, Hidden=5120 · BF16']
      };
      const [nm, sh] = names[key] || ['CustomOp', 'Custom Shape'];
      opNameInput.value = nm;
      shapeInput.value = sh;
      codeArea.value = tpl.code;
      traceArea.value = trace;
      updatePreview();
    }

    function updatePreview() {
      const parsed = AscendCMapper.parseAscendCSource(codeArea.value, (opNameInput.value || 'custom') + '.cpp');
      const rawInsts = AscendCMapper.parseRawInstructions(traceArea.value, 'auto');
      const annotated = parsed.lines.filter(l => l.pipe);
      previewStats.textContent = `已识别 ${annotated.length} 行 Ascend C 硬件语义代码 · 解析 ${rawInsts.length} 条指令`;
      previewBody.innerHTML = annotated.slice(0, 40).map(l => `
        <tr>
          <td class="mono">L${l.line}</td>
          <td><span class="src-pipe-tag" data-pipe="${l.pipe}">${escHtml(l.pipe)}</span></td>
          <td class="mono">${escHtml(l.pathId || '—')}</td>
          <td>${escHtml(l.desc)}</td>
          <td class="mono" style="max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(l.text.trim())}</td>
        </tr>
      `).join('') || '<tr><td colspan="5" style="text-align:center;color:var(--wb-muted)">未在代码中识别到 Ascend C API（如 DataCopy / LoadData / Mmad / Fixpipe / Exp / Add）</td></tr>';
    }

    dialog.querySelectorAll('[data-preset]').forEach(btn => {
      btn.onclick = () => loadPreset(btn.dataset.preset);
    });
    codeArea.addEventListener('input', updatePreview);
    traceArea.addEventListener('input', updatePreview);

    document.getElementById('mapCloseBtn').onclick = () => dialog.close();
    document.getElementById('mapCancelBtn').onclick = () => dialog.close();

    document.getElementById('mapCodeFile').addEventListener('change', (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      const r = new FileReader();
      r.onload = () => { codeArea.value = String(r.result || ''); updatePreview(); };
      r.readAsText(f);
      e.target.value = '';
    });
    document.getElementById('mapTraceFile').addEventListener('change', (e) => {
      const f = e.target.files?.[0];
      if (!f) return;
      const r = new FileReader();
      r.onload = () => { traceArea.value = String(r.result || ''); updatePreview(); };
      r.readAsText(f);
      e.target.value = '';
    });

    document.getElementById('mapTranslateBtn').onclick = () => {
      try {
        const opName = (opNameInput.value || 'CustomAscendCOp').trim();
        const shape = (shapeInput.value || 'Custom Shape').trim();
        const traceText = traceArea.value.trim();
        let ds = null;
        if (traceText.startsWith('{')) {
          try {
            const parsed = JSON.parse(traceText);
            if (Array.isArray(parsed.traceEvents)) {
              ds = AscendCMapper.translateMsopprof(parsed, {
                operator: opName,
                shape,
                code: codeArea.value,
                fileName: opName.toLowerCase().replace(/[^a-z0-9_]+/g, '_') + '.cpp'
              });
            } else if (parsed.schema_version || parsed.versions) {
              ds = PipelineIR.normalizeIR(Object.assign({ operator: opName, shape }, parsed));
            }
          } catch (_) {}
        }
        if (!ds) {
          ds = AscendCMapper.translate({
            code: codeArea.value,
            fileName: opName.toLowerCase().replace(/[^a-z0-9_]+/g, '_') + '.cpp',
            language: 'ascendc',
            instructions: traceText,
            format: 'auto',
            versionId: 'translated',
            versionLabel: 'Pipeline IR 映射流水',
            shortLabel: 'Mapped',
            meta: {
              id: 'mapped_' + Date.now(),
              name: `${opName} · ${shape} (IR 映射)`,
              shortName: `${opName} · IR 映射`,
              operator: opName,
              shape,
              dtype: 'BF16',
              hardwareNote: `Ascend 950DT · 算子无关 IR 映射层 (${opName})`
            }
          });
        }
        host.registerDataset(ds, true);
        dialog.close();
        const vKey = ds.defaultCand || Object.keys(ds.versions)[0];
        host.toast(`已通过统一 IR 映射层载入 ${opName} (${ds.versions[vKey].events.length} 条指令)`);
      } catch (err) {
        host.toast('映射解析失败: ' + err.message);
      }
    };

    return {
      open(presetKey) {
        if (!codeArea.value.trim()) loadPreset(presetKey || 'flash_fusion');
        else updatePreview();
        dialog.showModal();
      }
    };
  }

  return { create };
});
