export const labels = {
  queued: 'Sırada', running: 'Çalışıyor', awaiting_approval: 'Onay bekliyor',
  succeeded: 'Tamamlandı', failed: 'Başarısız', cancelled: 'İptal edildi',
};

export function element(tag, text = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

export function workflowView(root, run, action) {
  const status = element('p');
  status.setAttribute('role', 'status');
  const cancel = element('button', 'İptal et');
  cancel.onclick = () => action('cancel');
  const gate = element('button', 'Onayı incele');
  const dialog = document.getElementById('recipe-confirm');
  root.replaceChildren(element('strong', run.title), element('small', [run.cwd, run.target].filter(Boolean).join(' · ')), status, cancel, gate);
  const rows = new Map();
  for (const step of run.steps) {
    const details = element('details'), summary = element('summary'), log = element('pre', step.log);
    details.append(summary, log);
    root.append(details);
    rows.set(step.id, { details, summary, log });
    update(step.id, step.status, step.exitCode);
  }
  function update(id, state, code) {
    const { summary, details } = rows.get(id);
    summary.textContent = `${id} · ${labels[state]}${code == null ? '' : ` (${code})`}`;
    summary.dataset.status = state;
    details.open = state === 'running' || state === 'failed';
  }
  function show(state, error) {
    status.dataset.status = state;
    status.textContent = [labels[state], error].filter(Boolean).join(' · ');
    gate.hidden = state !== 'awaiting_approval';
    cancel.hidden = ['failed', 'cancelled', 'succeeded'].includes(state);
    if (gate.hidden && dialog.open) dialog.close('later');
  }
  show(run.status, run.error);
  return (type, data) => {
    const id = data.stepId;
    if (type === 'step:start') {
      rows.get(id).log.textContent = '';
      update(id, 'running');
      show('running');
    } else if (type === 'log') {
      const { log } = rows.get(id);
      const follow = log.scrollTop + log.clientHeight >= log.scrollHeight - 10;
      log.textContent = (log.textContent + data.text).slice(-32768);
      if (follow) log.scrollTop = log.scrollHeight;
    } else if (type === 'approval') {
      update(id, 'awaiting_approval');
      show('awaiting_approval');
      gate.onclick = () => {
        document.getElementById('recipe-target').textContent = [run.title, run.cwd, run.target].filter(Boolean).join(' · ');
        document.getElementById('recipe-message').textContent = data.message;
        dialog.returnValue = 'later';
        dialog.onclose = () => {
          if (['approve', 'reject'].includes(dialog.returnValue)) action(dialog.returnValue, id);
        };
        dialog.showModal();
      };
      gate.click();
    } else if (type === 'step:end') {
      update(id, data.status, data.exitCode);
      show('running');
    } else if (type === 'run:end') show(data.status, data.error);
  };
}

// fetch permits the panel's token header without putting credentials in a URL.
export async function watchRun(id, token, signal, receive) {
  const response = await fetch(`/api/runs/${id}/events`, { headers: { 'x-panel-token': token }, signal });
  if (!response.ok) throw new Error('Canlı günlük açılamadı');
  let buffer = '';
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf('\n\n')) >= 0) {
      const [event, data] = buffer.slice(0, end).split('\n');
      buffer = buffer.slice(end + 2);
      if (!event.startsWith('event: ')) continue;
      const type = event.slice(7);
      receive(type, JSON.parse(data.slice(6)));
      if (type === 'run:end') return;
    }
  }
  throw new Error('Bağlantı kesildi');
}
